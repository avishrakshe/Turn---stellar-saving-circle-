//! # Turn savings circle
//!
//! One rotating savings circle (ROSCA: chama, tanda, susu, chit, stokvel, ...).
//! Every member pays `contribution` each round; each round one member takes
//! the pot. The contract holds every token and has **no admin and no upgrade
//! path**: funds leave only through `payout`, `release_holdback`, `claim` and,
//! before the circle starts, `leave` (`slash` only moves a defaulter's funds
//! into the shared reserve).
//!
//! ## Default protection
//! * **Collateral**: one contribution, locked at join.
//! * **Holdback**: when a member takes the pot before they've paid every
//!   round, the part of what they still owe that their collateral doesn't
//!   cover stays locked (`math::required_holdback`), released as they pay.
//!   With `holdback_bps = 10_000` a walk-away is always paid for by the
//!   walker's own money.
//! * **Reserve**: a small cut of each pot. It fronts late payers so the round
//!   can still pay out on time; the debt (+ late fee) comes back from the late
//!   payer's own pot, holdback or collateral.
//! * **Slash**: after the grace period, a member who already received the pot
//!   and stops paying loses collateral + holdback to the reserve, which then
//!   pays their remaining rounds.
//!
//! Every state-changing member action requires that member's auth. `payout`,
//! `cover_shortfall`, `slash`, `release_holdback` and `claim` are
//! permissionless: anyone (a bot, another member) can push the circle forward,
//! and the rules decide where the money goes.
#![no_std]

mod events;
mod external;
pub mod math;
mod types;

pub use types::*;

use events::*;
use external::{FactoryClient, ReputationClient};
use math::{bps_of, required_holdback, split_payout};
use soroban_sdk::{
    contract, contractimpl, contracttype, panic_with_error, token, Address, Env, Vec,
};

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Config,
    State,
    Factory,
    Reputation,
    /// Members in join order.
    Members,
    /// Members in payout order (set at activation).
    Order,
    Member(Address),
}

const DAY_LEDGERS: u32 = 17_280;
const SECS_PER_LEDGER: u64 = 5;
/// How long storage stays alive after the last round, for claims.
const CLAIM_WINDOW_SECS: u64 = 90 * 86_400;

#[contract]
pub struct TurnCircle;

#[contractimpl]
impl TurnCircle {
    /// Deployed by the Turn factory. The creator becomes member #1; the
    /// factory transfers the creator's collateral in the same transaction.
    pub fn __constructor(
        env: Env,
        factory: Address,
        reputation: Address,
        config: Config,
        creator: Address,
    ) {
        validate(&env, &config);
        let inst = env.storage().instance();
        inst.set(&DataKey::Factory, &factory);
        inst.set(&DataKey::Reputation, &reputation);
        inst.set(&DataKey::Config, &config);
        inst.set(&DataKey::Members, &Vec::<Address>::new(&env));
        let mut st = State {
            status: Status::Forming,
            current_round: 0,
            round_start: 0,
            member_count: 0,
            settled_count: 0,
            pot: 0,
            reserve: 0,
            total_collateral: 0,
            total_holdback: 0,
            total_debt: 0,
            defaulted_count: 0,
            claimed_count: 0,
            reserve_share: None,
        };
        add_member(&env, &config, &mut st, &creator);
        save_state(&env, &config, &st);
    }

    // ------------------------------------------------------------------
    // Member actions
    // ------------------------------------------------------------------

    /// Joins the circle, locking one contribution as collateral. The last
    /// join starts round 1; payout order is set from Turn scores (clean
    /// history first, no history after, defaulters last; ties by join order).
    pub fn join(env: Env, member: Address) {
        member.require_auth();
        let cfg = config(&env);
        let mut st = state(&env);
        if st.status != Status::Forming {
            panic_with_error!(&env, CircleError::NotForming);
        }
        if has_member(&env, &member) {
            panic_with_error!(&env, CircleError::AlreadyMember);
        }
        if st.member_count >= cfg.max_members {
            panic_with_error!(&env, CircleError::CircleFull);
        }
        let factory = FactoryClient::new(&env, &factory_addr(&env));
        if factory.paused() {
            panic_with_error!(&env, CircleError::JoinsPaused);
        }
        token(&env, &cfg).transfer(&member, env.current_contract_address(), &cfg.contribution);
        add_member(&env, &cfg, &mut st, &member);
        factory.record_membership(&env.current_contract_address(), &member);
        if st.member_count == cfg.max_members {
            activate(&env, &mut st);
        }
        save_state(&env, &cfg, &st);
    }

    /// Leaves a circle that has not started yet and refunds the collateral, so
    /// a circle that never fills can't trap anyone's money. The seat reopens.
    ///
    /// Deliberately makes no call to the factory: its owner can upgrade it,
    /// and no admin may be able to block a refund.
    pub fn leave(env: Env, member: Address) -> i128 {
        member.require_auth();
        let cfg = config(&env);
        let mut st = state(&env);
        require_status(&env, &st, Status::Forming);
        let refund = member_of(&env, &member).collateral;

        let mut list = members(&env);
        let seat = list.first_index_of(&member).unwrap();
        list.remove(seat);
        env.storage().instance().set(&DataKey::Members, &list);
        env.storage()
            .persistent()
            .remove(&DataKey::Member(member.clone()));
        st.member_count -= 1;
        st.total_collateral -= refund;
        // Close the gap so join order stays 0..member_count.
        for i in seat..list.len() {
            let addr = list.get_unchecked(i);
            let mut m = member_of(&env, &addr);
            m.join_index = i;
            m.position = i;
            save_member(&env, &cfg, &st, &addr, &m);
        }
        save_state(&env, &cfg, &st);

        token(&env, &cfg).transfer(&env.current_contract_address(), &member, &refund);
        Left { member, refund }.publish(&env);
        refund
    }

    /// Pays toward the current round. Partial payments accumulate. Anything
    /// beyond this round's share repays the member's debt to the reserve.
    pub fn contribute(env: Env, member: Address, amount: i128) {
        member.require_auth();
        let cfg = config(&env);
        let mut st = state(&env);
        require_status(&env, &st, Status::Active);
        let mut m = member_of(&env, &member);
        if m.defaulted {
            panic_with_error!(&env, CircleError::Defaulted);
        }
        if amount <= 0 {
            panic_with_error!(&env, CircleError::InvalidAmount);
        }
        token(&env, &cfg).transfer(&member, env.current_contract_address(), &amount);

        let r = st.current_round;
        let mut rest = amount;
        let mut round_complete = false;
        let mut on_time = true;
        if !is_settled(&m, r) {
            let pay = rest.min(cfg.contribution - m.partial);
            m.partial += pay;
            st.pot = st.pot.checked_add(pay).unwrap();
            rest -= pay;
            if m.partial == cfg.contribution {
                m.partial = 0;
                m.paid_rounds |= 1u64 << r;
                st.settled_count += 1;
                round_complete = true;
                let now = env.ledger().timestamp();
                let deadline = deadline_of(&cfg, &st);
                on_time = now <= deadline;
                if now > deadline + cfg.grace_secs {
                    let fee = bps_of(cfg.contribution, cfg.late_fee_bps);
                    m.debt += fee;
                    st.total_debt += fee;
                }
                reputation(&env).record_payment(&env.current_contract_address(), &member, &on_time);
            }
        }
        if rest > 0 {
            if m.debt == 0 && rest == amount {
                panic_with_error!(&env, CircleError::AlreadySettled);
            }
            if rest > m.debt {
                panic_with_error!(&env, CircleError::Overpayment);
            }
            m.debt -= rest;
            st.total_debt -= rest;
            st.reserve += rest;
        }
        save_member(&env, &cfg, &st, &member, &m);
        save_state(&env, &cfg, &st);
        Contributed {
            member,
            round: r,
            amount,
            round_complete,
            on_time,
        }
        .publish(&env);
    }

    // ------------------------------------------------------------------
    // Permissionless actions: anyone can call these, the rules decide.
    // ------------------------------------------------------------------

    /// Pays the current round's pot to its winner. Needs the round deadline
    /// to have passed and every member's share paid or covered.
    pub fn payout(env: Env) {
        let cfg = config(&env);
        let mut st = state(&env);
        require_status(&env, &st, Status::Active);
        if env.ledger().timestamp() < deadline_of(&cfg, &st) {
            panic_with_error!(&env, CircleError::RoundNotOver);
        }
        if st.settled_count != st.member_count {
            panic_with_error!(&env, CircleError::RoundNotSettled);
        }
        let r = st.current_round;
        let n = st.member_count as i128;
        let winner = order(&env).get(r).unwrap();
        let mut m = member_of(&env, &winner);

        let owed_after = cfg.contribution * (n - 1 - r as i128);
        let cap = holdback_cap(&cfg, &st);
        let split = split_payout(
            st.pot,
            cfg.reserve_bps,
            m.debt,
            m.collateral,
            cfg.contribution,
            owed_after,
            cap,
        );
        m.debt -= split.debt_repaid;
        st.total_debt -= split.debt_repaid;
        st.reserve += split.reserve_cut + split.debt_repaid;
        m.collateral += split.collateral_topup;
        st.total_collateral += split.collateral_topup;
        m.held_back += split.holdback;
        st.total_holdback += split.holdback;
        m.received = true;
        save_member(&env, &cfg, &st, &winner, &m);

        // A winner who can't be paid now (no trustline, frozen by the issuer,
        // or a capped-holdback circle short of cash) must not stop everyone
        // else's circle. Their money stays
        // locked in their name until `release_holdback` or `claim` works.
        let (mut to_winner, mut holdback) = (split.to_winner, split.holdback);
        if to_winner > 0 {
            let sent = token(&env, &cfg).try_transfer(
                &env.current_contract_address(),
                &winner,
                &to_winner,
            );
            if !matches!(sent, Ok(Ok(()))) {
                m.held_back += to_winner;
                st.total_holdback += to_winner;
                holdback += to_winner;
                to_winner = 0;
                save_member(&env, &cfg, &st, &winner, &m);
            }
        }
        PaidOut {
            winner,
            round: r,
            pot: st.pot,
            to_winner,
            holdback,
            reserve_cut: split.reserve_cut,
            debt_repaid: split.debt_repaid,
        }
        .publish(&env);

        st.pot = 0;
        st.settled_count = 0;
        if r + 1 == st.member_count {
            st.status = Status::Completed;
            Completed {
                reserve: st.reserve,
            }
            .publish(&env);
        } else {
            st.current_round = r + 1;
            st.round_start = env.ledger().timestamp();
            // Defaulted members' shares are paid by the reserve, which
            // already holds their seized collateral and holdback.
            if st.defaulted_count > 0 {
                for addr in order(&env).iter() {
                    let mut d = member_of(&env, &addr);
                    if d.defaulted {
                        cover(&env, &cfg, &mut st, &addr, &mut d);
                        save_member(&env, &cfg, &st, &addr, &d);
                    }
                }
            }
        }
        save_state(&env, &cfg, &st);
    }

    /// Covers a member's unpaid share so the round can pay out on time.
    ///
    /// * Not yet received the pot: after the deadline. The reserve fronts the
    ///   share; the member owes it back + late fee, taken from their own pot.
    /// * Already received: after deadline + grace. Paid from their own
    ///   holdback, then collateral, then the reserve (as debt).
    pub fn cover_shortfall(env: Env, member: Address) {
        let cfg = config(&env);
        let mut st = state(&env);
        require_status(&env, &st, Status::Active);
        let mut m = member_of(&env, &member);
        if is_settled(&m, st.current_round) {
            panic_with_error!(&env, CircleError::AlreadySettled);
        }
        let now = env.ledger().timestamp();
        let deadline = deadline_of(&cfg, &st);
        if m.received && !m.defaulted {
            if now <= deadline + cfg.grace_secs {
                panic_with_error!(&env, CircleError::GraceNotOver);
            }
        } else if now <= deadline {
            panic_with_error!(&env, CircleError::RoundNotOver);
        }
        cover(&env, &cfg, &mut st, &member, &mut m);
        save_member(&env, &cfg, &st, &member, &m);
        save_state(&env, &cfg, &st);
        if !m.defaulted {
            reputation(&env).record_payment(&env.current_contract_address(), &member, &false);
        }
    }

    /// After deadline + grace: a member who already took the pot and has not
    /// paid this round is in default. Their collateral and holdback move to
    /// the reserve, which pays their share from now on.
    pub fn slash(env: Env, member: Address) {
        let cfg = config(&env);
        let mut st = state(&env);
        require_status(&env, &st, Status::Active);
        let mut m = member_of(&env, &member);
        let r = st.current_round;
        if !m.received || m.defaulted || m.paid_rounds & (1u64 << r) != 0 {
            panic_with_error!(&env, CircleError::NotSlashable);
        }
        if env.ledger().timestamp() <= deadline_of(&cfg, &st) + cfg.grace_secs {
            panic_with_error!(&env, CircleError::GraceNotOver);
        }
        let seized = m.collateral + m.held_back;
        st.reserve += seized;
        st.total_collateral -= m.collateral;
        st.total_holdback -= m.held_back;
        m.collateral = 0;
        m.held_back = 0;
        // Anything the reserve already fronted them is written off.
        let bad_debt = m.debt;
        st.total_debt -= m.debt;
        m.debt = 0;
        m.defaulted = true;
        st.defaulted_count += 1;
        if !is_settled(&m, r) {
            cover(&env, &cfg, &mut st, &member, &mut m);
        }
        save_member(&env, &cfg, &st, &member, &m);
        save_state(&env, &cfg, &st);
        reputation(&env).record_default(&env.current_contract_address(), &member);
        Slashed {
            member,
            round: r,
            seized,
            bad_debt,
        }
        .publish(&env);
    }

    /// Releases whatever part of a member's holdback is no longer needed to
    /// cover what they still owe (after first repaying any debt from it).
    /// Returns the amount sent to the member.
    pub fn release_holdback(env: Env, member: Address) -> i128 {
        let cfg = config(&env);
        let mut st = state(&env);
        require_status(&env, &st, Status::Active);
        let mut m = member_of(&env, &member);
        if m.defaulted {
            panic_with_error!(&env, CircleError::Defaulted);
        }
        let debt_repaid = m.debt.min(m.held_back);
        m.held_back -= debt_repaid;
        m.debt -= debt_repaid;
        st.total_holdback -= debt_repaid;
        st.total_debt -= debt_repaid;
        st.reserve += debt_repaid;

        let owed = owed_remaining(&cfg, &st, &m);
        let required = required_holdback(owed, m.collateral, holdback_cap(&cfg, &st));
        let release = m.held_back - m.held_back.min(required);
        if release == 0 && debt_repaid == 0 {
            panic_with_error!(&env, CircleError::NothingToRelease);
        }
        m.held_back -= release;
        st.total_holdback -= release;
        save_member(&env, &cfg, &st, &member, &m);
        save_state(&env, &cfg, &st);
        if release > 0 {
            token(&env, &cfg).transfer(&env.current_contract_address(), &member, &release);
        }
        HoldbackReleased {
            member,
            amount: release,
            debt_repaid,
        }
        .publish(&env);
        release
    }

    /// After the last round: returns a member's collateral and holdback, minus
    /// any debt, plus an equal share of what is left in the reserve. Writes
    /// the completed circle to the member's Turn record. Returns the amount.
    pub fn claim(env: Env, member: Address) -> i128 {
        let cfg = config(&env);
        let mut st = state(&env);
        require_status(&env, &st, Status::Completed);
        let mut m = member_of(&env, &member);
        if m.claimed {
            panic_with_error!(&env, CircleError::AlreadyClaimed);
        }
        if m.defaulted {
            panic_with_error!(&env, CircleError::Defaulted);
        }
        let share = match st.reserve_share {
            Some(s) => s,
            None => finalize_reserve(&env, &mut st),
        };
        let recovered = m.debt.min(m.collateral + m.held_back);
        st.reserve += recovered;
        let mut amount = m.collateral + m.held_back - recovered + share;
        st.reserve -= share;
        st.claimed_count += 1;
        if st.claimed_count == st.member_count - st.defaulted_count {
            // Last member out takes the rounding dust.
            amount += st.reserve;
            st.reserve = 0;
        }
        st.total_collateral -= m.collateral;
        st.total_holdback -= m.held_back;
        st.total_debt -= m.debt;
        m.collateral = 0;
        m.held_back = 0;
        m.debt = 0;
        m.claimed = true;
        let tok = token(&env, &cfg);
        let amount = amount
            .max(0)
            .min(tok.balance(&env.current_contract_address()));
        save_member(&env, &cfg, &st, &member, &m);
        save_state(&env, &cfg, &st);
        if amount > 0 {
            tok.transfer(&env.current_contract_address(), &member, &amount);
        }
        reputation(&env).record_completion(&env.current_contract_address(), &member);
        Claimed { member, amount }.publish(&env);
        amount
    }

    /// Keeps the circle's storage alive. Anyone can call it.
    pub fn extend_ttl(env: Env) {
        let cfg = config(&env);
        let st = state(&env);
        let target = ttl_target(&env, &cfg, &st);
        for addr in members(&env).iter() {
            let key = DataKey::Member(addr);
            env.storage()
                .persistent()
                .extend_ttl_with_limits(&key, target, DAY_LEDGERS, target);
        }
        save_state(&env, &cfg, &st);
    }

    // ------------------------------------------------------------------
    // Read-only views
    // ------------------------------------------------------------------

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    pub fn state(env: Env) -> State {
        state(&env)
    }

    pub fn factory(env: Env) -> Address {
        factory_addr(&env)
    }

    pub fn members(env: Env) -> Vec<Address> {
        members(&env)
    }

    /// Members in payout order (join order while forming).
    pub fn payout_order(env: Env) -> Vec<Address> {
        if state(&env).status == Status::Forming {
            members(&env)
        } else {
            order(&env)
        }
    }

    pub fn member(env: Env, member: Address) -> Member {
        member_of(&env, &member)
    }

    pub fn is_member(env: Env, member: Address) -> bool {
        has_member(&env, &member)
    }

    /// Every member with this round's status, in payout order.
    pub fn member_views(env: Env) -> Vec<MemberView> {
        let cfg = config(&env);
        let st = state(&env);
        let mut out = Vec::new(&env);
        for addr in Self::payout_order(env.clone()).iter() {
            let m = member_of(&env, &addr);
            let settled = st.status == Status::Active && is_settled(&m, st.current_round);
            let owed = if st.status == Status::Active && !settled {
                cfg.contribution - m.partial
            } else {
                0
            };
            out.push_back(MemberView {
                address: addr,
                info: m,
                settled_this_round: settled,
                owed_this_round: owed,
            });
        }
        out
    }

    /// Unix seconds when the current round can pay out.
    pub fn deadline(env: Env) -> u64 {
        deadline_of(&config(&env), &state(&env))
    }

    /// What the member still has to pay into this and later rounds.
    pub fn owed(env: Env, member: Address) -> i128 {
        let cfg = config(&env);
        let st = state(&env);
        owed_remaining(&cfg, &st, &member_of(&env, &member))
    }
}

// ----------------------------------------------------------------------
// Internals
// ----------------------------------------------------------------------

fn validate(env: &Env, c: &Config) {
    let min_round = if c.demo {
        MIN_DEMO_ROUND_SECS
    } else {
        MIN_ROUND_SECS
    };
    let ok = c.contribution > 0
        && c.max_members >= 2
        && c.max_members <= MAX_MEMBERS
        && c.round_secs >= min_round
        && c.grace_secs <= c.round_secs
        && c.holdback_bps <= BPS as u32
        && c.reserve_bps <= MAX_RESERVE_BPS
        && c.late_fee_bps <= MAX_LATE_FEE_BPS
        // A member covered in every round owes max_members x (contribution +
        // fee). Their pot (after the reserve cut) plus their collateral must
        // repay that, so fees and cut together may not exceed one contribution.
        && (c.late_fee_bps + c.reserve_bps) as i128 * c.max_members as i128 <= BPS
        && c.local_name.len() <= MAX_LOCAL_NAME_LEN
        // pot = contribution x members must not overflow
        && c.contribution.checked_mul(c.max_members as i128 * 2).is_some();
    if !ok {
        panic_with_error!(env, CircleError::InvalidConfig);
    }
}

fn add_member(env: &Env, cfg: &Config, st: &mut State, member: &Address) {
    let rep = reputation(env);
    let m = Member {
        join_index: st.member_count,
        position: st.member_count,
        score_at_join: rep.score(member),
        collateral: cfg.contribution,
        held_back: 0,
        debt: 0,
        partial: 0,
        paid_rounds: 0,
        covered_rounds: 0,
        received: false,
        defaulted: false,
        claimed: false,
    };
    let mut list = members(env);
    list.push_back(member.clone());
    env.storage().instance().set(&DataKey::Members, &list);
    st.member_count += 1;
    st.total_collateral += cfg.contribution;
    save_member(env, cfg, st, member, &m);
    rep.record_join(&env.current_contract_address(), member);
    Joined {
        member: member.clone(),
        join_index: m.join_index,
    }
    .publish(env);
}

/// Sorts members into payout order by Turn score (highest first, stable on
/// join order) and starts round 1.
fn activate(env: &Env, st: &mut State) {
    let mut ordered: Vec<Address> = Vec::new(env);
    let mut scores: Vec<u32> = Vec::new(env);
    for addr in members(env).iter() {
        let s = member_of(env, &addr).score_at_join;
        let mut i = 0;
        while i < scores.len() && scores.get_unchecked(i) >= s {
            i += 1;
        }
        ordered.insert(i, addr);
        scores.insert(i, s);
    }
    let cfg = config(env);
    for (pos, addr) in ordered.iter().enumerate() {
        let mut m = member_of(env, &addr);
        m.position = pos as u32;
        save_member(env, &cfg, st, &addr, &m);
    }
    env.storage().instance().set(&DataKey::Order, &ordered);
    st.status = Status::Active;
    st.current_round = 0;
    st.round_start = env.ledger().timestamp();
    Activated {
        start: st.round_start,
    }
    .publish(env);
}

/// Settles `m`'s unpaid share of the current round (see `cover_shortfall`).
fn cover(env: &Env, cfg: &Config, st: &mut State, addr: &Address, m: &mut Member) {
    let r = st.current_round;
    let amount = cfg.contribution - m.partial;
    let (mut from_hb, mut from_coll, mut fee) = (0i128, 0i128, 0i128);
    if m.defaulted {
        st.reserve -= amount;
    } else {
        fee = bps_of(amount, cfg.late_fee_bps);
        let mut need = amount + fee;
        if m.received {
            from_hb = need.min(m.held_back);
            m.held_back -= from_hb;
            st.total_holdback -= from_hb;
            need -= from_hb;
            from_coll = need.min(m.collateral);
            m.collateral -= from_coll;
            st.total_collateral -= from_coll;
            need -= from_coll;
        } else {
            // Secured by the pot this member has yet to receive (plus their
            // collateral): never front more than can be taken back.
            let recoverable = cfg.contribution * st.member_count as i128 + m.collateral;
            if m.debt + need > recoverable {
                panic_with_error!(env, CircleError::InsufficientCover);
            }
        }
        // Member's own funds pay the share first, then the fee; whatever is
        // still missing is fronted by the reserve and owed back.
        let own = from_hb + from_coll;
        st.reserve += own - amount;
        m.debt += need;
        st.total_debt += need;
    }
    // No floor on the reserve here: refusing to cover would freeze the circle
    // for good. With full-cover holdback the cash is always there, because
    // everyone who was paid still has locked at least what they owe. With a
    // capped holdback, `payout` keeps what it can't send in the winner's name.
    m.partial = 0;
    m.covered_rounds |= 1u64 << r;
    st.pot += amount;
    st.settled_count += 1;
    let from_reserve = (amount - from_hb - from_coll).max(0);
    Covered {
        member: addr.clone(),
        round: r,
        amount,
        from_holdback: from_hb,
        from_collateral: from_coll,
        from_reserve,
        fee,
    }
    .publish(env);
}

/// Splits the final reserve (plus debts recoverable from members' own funds)
/// equally among members in good standing.
fn finalize_reserve(env: &Env, st: &mut State) -> i128 {
    let mut pool = st.reserve;
    for addr in members(env).iter() {
        let m = member_of(env, &addr);
        if !m.defaulted {
            pool += m.debt.min(m.collateral + m.held_back);
        }
    }
    let good = (st.member_count - st.defaulted_count) as i128;
    let share = if good > 0 { pool.div_euclid(good) } else { 0 };
    st.reserve_share = Some(share);
    share
}

fn owed_remaining(cfg: &Config, st: &State, m: &Member) -> i128 {
    if st.status != Status::Active {
        return 0;
    }
    let mut owed = 0i128;
    for r in st.current_round..st.member_count {
        if !is_settled(m, r) {
            owed += cfg.contribution;
        }
    }
    if !is_settled(m, st.current_round) {
        owed -= m.partial;
    }
    owed
}

fn holdback_cap(cfg: &Config, st: &State) -> i128 {
    bps_of(cfg.contribution * st.member_count as i128, cfg.holdback_bps)
}

fn is_settled(m: &Member, round: u32) -> bool {
    (m.paid_rounds | m.covered_rounds) & (1u64 << round) != 0
}

fn deadline_of(cfg: &Config, st: &State) -> u64 {
    st.round_start + cfg.round_secs
}

fn require_status(env: &Env, st: &State, want: Status) {
    if st.status != want {
        let err = match want {
            Status::Forming => CircleError::NotForming,
            Status::Active => CircleError::NotActive,
            Status::Completed => CircleError::NotCompleted,
        };
        panic_with_error!(env, err);
    }
}

fn config(env: &Env) -> Config {
    env.storage().instance().get(&DataKey::Config).unwrap()
}

fn state(env: &Env) -> State {
    env.storage().instance().get(&DataKey::State).unwrap()
}

fn factory_addr(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Factory).unwrap()
}

fn reputation(env: &Env) -> ReputationClient<'_> {
    let addr: Address = env.storage().instance().get(&DataKey::Reputation).unwrap();
    ReputationClient::new(env, &addr)
}

fn token<'a>(env: &'a Env, cfg: &Config) -> token::TokenClient<'a> {
    token::TokenClient::new(env, &cfg.token)
}

fn members(env: &Env) -> Vec<Address> {
    env.storage().instance().get(&DataKey::Members).unwrap()
}

fn order(env: &Env) -> Vec<Address> {
    env.storage().instance().get(&DataKey::Order).unwrap()
}

fn has_member(env: &Env, member: &Address) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::Member(member.clone()))
}

fn member_of(env: &Env, member: &Address) -> Member {
    env.storage()
        .persistent()
        .get(&DataKey::Member(member.clone()))
        .unwrap_or_else(|| panic_with_error!(env, CircleError::NotMember))
}

fn save_member(env: &Env, cfg: &Config, st: &State, addr: &Address, m: &Member) {
    let key = DataKey::Member(addr.clone());
    env.storage().persistent().set(&key, m);
    let target = ttl_target(env, cfg, st);
    env.storage()
        .persistent()
        .extend_ttl_with_limits(&key, target, DAY_LEDGERS, target);
}

fn save_state(env: &Env, cfg: &Config, st: &State) {
    env.storage().instance().set(&DataKey::State, st);
    let target = ttl_target(env, cfg, st);
    env.storage()
        .instance()
        .extend_ttl_with_limits(target, DAY_LEDGERS, target);
}

/// Ledgers the circle's storage must stay alive: every remaining round (with
/// grace) plus the claim window, capped at the network maximum. Extending
/// with limits (Protocol 26) only writes a new TTL when it moves by at least a
/// day, so frequent calls don't pay for tiny extensions.
fn ttl_target(env: &Env, cfg: &Config, st: &State) -> u32 {
    let rounds_left = match st.status {
        Status::Forming => cfg.max_members,
        Status::Active => st.member_count - st.current_round,
        Status::Completed => 0,
    } as u64;
    let secs = rounds_left * (cfg.round_secs + cfg.grace_secs) + CLAIM_WINDOW_SECS;
    let ledgers = secs / SECS_PER_LEDGER + 1;
    let max = env.storage().max_ttl() as u64;
    ledgers.min(max) as u32
}

#[cfg(test)]
mod test;
