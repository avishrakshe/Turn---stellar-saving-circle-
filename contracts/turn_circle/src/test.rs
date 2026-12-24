extern crate std;

use super::*;
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, IssuerFlags, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, String,
};
use std::vec::Vec as StdVec;
use turn_reputation::{TurnReputation, TurnReputationClient};

const START: u64 = 1_000_000;
/// 1_000 USDC (7 decimals).
const INITIAL: i128 = 10_000_000_000;

/// Stand-in for the Turn factory: a pause flag and a no-op membership index.
#[contract]
pub struct MockFactory;

#[contractimpl]
impl MockFactory {
    pub fn paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&symbol_short!("p"))
            .unwrap_or(false)
    }
    pub fn set_paused(env: Env, p: bool) {
        env.storage().instance().set(&symbol_short!("p"), &p);
    }
    pub fn record_membership(_env: Env, _circle: Address, _member: Address) {}
}

pub struct T {
    pub env: Env,
    pub token: TokenClient<'static>,
    pub rep: TurnReputationClient<'static>,
    pub factory: MockFactoryClient<'static>,
    pub circle: TurnCircleClient<'static>,
    /// In join order.
    pub members: StdVec<Address>,
}

pub fn config(env: &Env, token: &Address, n: u32, contribution: i128) -> Config {
    Config {
        token: token.clone(),
        contribution,
        max_members: n,
        round_secs: 120,
        grace_secs: 30,
        holdback_bps: 10_000,
        reserve_bps: 0,
        late_fee_bps: 1_000,
        payout_mode: PayoutMode::Fixed,
        local_name: String::from_str(env, "chama"),
        demo: true,
    }
}

/// Deploys reputation, a mock factory, a SAC token and a circle, and joins
/// `n` members (all funded with INITIAL). Leaves the circle Active unless
/// `join_all` is false.
pub fn setup(n: u32, edit: impl FnOnce(&mut Config), join_all: bool) -> T {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    env.cost_estimate().budget().reset_unlimited();

    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    // Same as testnet USDC: the issuer can freeze a balance.
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    let token = TokenClient::new(&env, &sac.address());
    let sac_admin = StellarAssetClient::new(&env, &sac.address());

    let factory_id = env.register(MockFactory, ());
    let factory = MockFactoryClient::new(&env, &factory_id);
    let rep_id = env.register(TurnReputation, (Address::generate(&env),));
    let rep = TurnReputationClient::new(&env, &rep_id);
    rep.set_factory(&factory_id);

    let members: StdVec<Address> = (0..n).map(|_| Address::generate(&env)).collect();
    for m in &members {
        sac_admin.mint(m, &INITIAL);
    }

    let mut cfg = config(&env, &sac.address(), n, 1_000);
    edit(&mut cfg);
    let circle_id = Address::generate(&env);
    rep.register_circle(&circle_id);
    env.register_at(
        &circle_id,
        TurnCircle,
        (
            factory_id.clone(),
            rep_id.clone(),
            cfg.clone(),
            members[0].clone(),
        ),
    );
    // What the factory does right after deploying: move the creator's collateral.
    token.transfer(&members[0], &circle_id, &cfg.contribution);
    let circle = TurnCircleClient::new(&env, &circle_id);
    let t = T {
        env,
        token,
        rep,
        factory,
        circle,
        members,
    };
    if join_all {
        for m in t.members.iter().skip(1) {
            t.circle.join(m);
        }
    }
    t
}

impl T {
    pub fn cfg(&self) -> Config {
        self.circle.config()
    }
    pub fn st(&self) -> State {
        self.circle.state()
    }
    pub fn at(&self, secs_after_round_start: u64) {
        let st = self.st();
        self.env
            .ledger()
            .set_timestamp(st.round_start + secs_after_round_start);
    }
    pub fn after_deadline(&self) {
        self.at(self.cfg().round_secs + 1);
    }
    pub fn after_grace(&self) {
        let c = self.cfg();
        self.at(c.round_secs + c.grace_secs + 1);
    }
    pub fn order(&self) -> StdVec<Address> {
        self.circle.payout_order().iter().collect()
    }
    pub fn bal(&self, a: &Address) -> i128 {
        self.token.balance(a)
    }
    /// The contract's token balance always equals its books.
    pub fn assert_books(&self) {
        let st = self.st();
        let held = self.bal(&self.circle.address);
        assert_eq!(
            held,
            st.total_collateral + st.total_holdback + st.reserve + st.pot,
            "books out of balance: {st:?}"
        );
        assert!(st.total_collateral >= 0 && st.total_holdback >= 0 && st.total_debt >= 0);
    }
}

/// How a member behaves in a given round.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Act {
    PayOnTime,
    /// Pays after the deadline but within grace.
    PayInGrace,
    Skip,
}

/// Plays a full circle with a keeper bot. `behave(position, round, received)`
/// decides each member's action. Returns final balances by payout position.
pub fn run(t: &T, behave: impl Fn(usize, u32, bool) -> Act) -> StdVec<i128> {
    let c = t.cfg();
    let order = t.order();
    let n = order.len();
    for r in 0..n as u32 {
        assert_eq!(t.st().current_round, r);
        let mut acts = StdVec::new();
        for (pos, a) in order.iter().enumerate() {
            let m = t.circle.member(a);
            acts.push(if m.defaulted {
                Act::Skip
            } else {
                behave(pos, r, m.received)
            });
        }
        // On time: pay in two halves to exercise partial payments.
        t.at(10);
        for (pos, a) in order.iter().enumerate() {
            if acts[pos] == Act::PayOnTime {
                let half = c.contribution / 2;
                t.circle.contribute(a, &half);
                t.circle.contribute(a, &(c.contribution - half));
            }
        }
        t.assert_books();
        // Deadline passes: late payers within grace pay, the keeper covers
        // members who haven't received yet.
        t.after_deadline();
        for (pos, a) in order.iter().enumerate() {
            if acts[pos] == Act::PayInGrace {
                t.circle.contribute(a, &c.contribution);
            }
        }
        for (pos, a) in order.iter().enumerate() {
            let m = t.circle.member(a);
            if acts[pos] == Act::Skip && !m.received && !m.defaulted {
                t.circle.cover_shortfall(a);
            }
        }
        t.assert_books();
        // Grace passes: anyone who took the pot and still hasn't paid is slashed.
        let needs_slash = order.iter().enumerate().any(|(pos, a)| {
            let m = t.circle.member(a);
            acts[pos] == Act::Skip && m.received && !m.defaulted
        });
        if needs_slash {
            t.after_grace();
            for (pos, a) in order.iter().enumerate() {
                let m = t.circle.member(a);
                if acts[pos] == Act::Skip && m.received && !m.defaulted {
                    t.circle.slash(a);
                }
            }
        }
        t.assert_books();
        t.circle.payout();
        t.assert_books();
        // With full-cover holdback the cash for the pot is always there: only
        // what the winner still owes may stay locked, nothing undelivered.
        if c.holdback_bps == 10_000 {
            let w = t.circle.member(&order[r as usize]);
            let owed = c.contribution * (n as i128 - 1 - r as i128);
            assert!(
                w.held_back + w.collateral <= owed.max(c.contribution),
                "pot not delivered: {w:?}"
            );
        }
        if t.st().status == Status::Active {
            for a in order.iter() {
                let _ = t.circle.try_release_holdback(a);
            }
            t.assert_books();
        }
    }
    assert_eq!(t.st().status, Status::Completed);
    for a in order.iter() {
        if !t.circle.member(a).defaulted {
            t.circle.claim(a);
            t.assert_books();
        }
    }
    order.iter().map(|a| t.bal(a)).collect()
}

fn everyone_pays(_: usize, _: u32, _: bool) -> Act {
    Act::PayOnTime
}

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

#[test]
fn happy_path_five_members_five_rounds() {
    let t = setup(5, |c| c.reserve_bps = 200, true);
    assert_eq!(t.st().status, Status::Active);
    let order = t.order();
    let c = 1_000;

    // Round 1 winner: pot 5_000, reserve cut 100, still owes 4_000 of which
    // collateral covers 1_000 -> holdback 3_000, paid now 1_900.
    t.at(10);
    for a in &order {
        t.circle.contribute(a, &c);
    }
    t.after_deadline();
    let before = t.bal(&order[0]);
    t.circle.payout();
    assert_eq!(t.bal(&order[0]) - before, 1_900);
    let w = t.circle.member(&order[0]);
    assert_eq!(w.held_back, 3_000);
    assert!(w.received);
    assert_eq!(t.st().reserve, 100);
    t.assert_books();

    // Paying round 2 frees 1_000 of the holdback.
    t.at(10);
    t.circle.contribute(&order[0], &c);
    assert_eq!(t.circle.release_holdback(&order[0]), 1_000);
    assert_eq!(
        t.circle.try_release_holdback(&order[0]),
        Err(Ok(CircleError::NothingToRelease.into()))
    );
    for a in order.iter().skip(1) {
        t.circle.contribute(a, &c);
    }
    t.after_deadline();
    t.circle.payout();
    t.assert_books();

    // Rest of the circle.
    for _ in 2..5 {
        t.at(10);
        for a in &order {
            t.circle.contribute(a, &c);
        }
        t.after_deadline();
        t.circle.payout();
        t.assert_books();
    }
    assert_eq!(t.st().status, Status::Completed);
    for a in &order {
        t.circle.claim(a);
        t.assert_books();
    }
    // Everyone paid 5 x 1_000 and received a 5_000 pot; reserve cuts (5 x 100)
    // came back as equal shares, collateral was refunded.
    for a in &order {
        assert_eq!(t.bal(a), INITIAL);
        let r = t.rep.record(a);
        assert_eq!(r.circles_completed, 1);
        assert_eq!(r.on_time, 5);
        assert_eq!(r.defaults, 0);
    }
    assert_eq!(t.bal(&t.circle.address), 0);
}

#[test]
fn runner_happy_path_matches() {
    let t = setup(5, |c| c.reserve_bps = 200, true);
    let fin = run(&t, everyone_pays);
    assert!(fin.iter().all(|b| *b == INITIAL));
}

// ---------------------------------------------------------------------------
// Walk-away default
// ---------------------------------------------------------------------------

/// The round-1 winner takes the pot then stops paying. With full-cover
/// holdback (the default), their own collateral + holdback pay every round
/// they skip, so nobody else ends with less than if they had paid.
#[test]
fn walk_away_default_full_cover() {
    // 5 members x 10 USDC (7 decimals): pot 50.
    let usdc = 10_000_000i128;
    let edit = |c: &mut Config| {
        c.contribution = 10 * usdc;
        c.reserve_bps = 200;
    };

    let cf = setup(5, edit, true);
    let counterfactual = run(&cf, everyone_pays);

    let t = setup(5, edit, true);
    let order = t.order();
    // Watch round 1 by hand.
    t.at(10);
    for a in &order {
        t.circle.contribute(a, &(10 * usdc));
    }
    t.after_deadline();
    let before = t.bal(&order[0]);
    t.circle.payout();
    // Pot 50, reserve cut 1, holdback 30 (owes 40, collateral covers 10).
    assert_eq!(t.bal(&order[0]) - before, 19 * usdc);
    assert_eq!(t.circle.member(&order[0]).held_back, 30 * usdc);

    // Rounds 2-5: the winner walks away.
    let walker = 0usize;
    let rest = |pos: usize, _r: u32, _rec: bool| {
        if pos == walker {
            Act::Skip
        } else {
            Act::PayOnTime
        }
    };
    // Continue the remaining rounds with the runner (it starts from round 2).
    let c = t.cfg();
    for _ in 1..5u32 {
        t.at(10);
        for (pos, a) in order.iter().enumerate() {
            if rest(pos, 0, true) == Act::PayOnTime {
                t.circle.contribute(a, &c.contribution);
            }
        }
        if !t.circle.member(&order[walker]).defaulted {
            // Payout is blocked until the walker is dealt with...
            t.after_deadline();
            assert_eq!(
                t.circle.try_payout(),
                Err(Ok(CircleError::RoundNotSettled.into()))
            );
            // ...and they can't be slashed before grace ends.
            assert_eq!(
                t.circle.try_slash(&order[walker]),
                Err(Ok(CircleError::GraceNotOver.into()))
            );
            t.after_grace();
            t.circle.slash(&order[walker]);
            let w = t.circle.member(&order[walker]);
            assert!(w.defaulted);
            assert_eq!(w.collateral + w.held_back, 0);
        } else {
            t.after_deadline();
        }
        t.circle.payout();
        t.assert_books();
    }
    assert_eq!(t.st().status, Status::Completed);
    for a in order.iter().skip(1) {
        t.circle.claim(a);
    }
    t.assert_books();
    assert_eq!(
        t.circle.try_claim(&order[walker]),
        Err(Ok(CircleError::Defaulted.into()))
    );

    for pos in 1..5 {
        let got = t.bal(&order[pos]);
        assert!(
            got >= counterfactual[pos],
            "member {pos} ended with {got}, would have had {} if the defaulter paid",
            counterfactual[pos]
        );
    }
    // The walker gained nothing: paid collateral 10 + round 1 10, received 19.
    assert_eq!(t.bal(&order[walker]), INITIAL - usdc);
    assert_eq!(t.rep.record(&order[walker]).defaults, 1);
    assert!(t.rep.score(&order[walker]) < turn_reputation::BASE_SCORE);
}

/// Half the circle stops paying before their turn, so the reserve fronts far
/// more than all collateral together. The circle must still run to the end.
#[test]
fn many_late_payers_never_freeze_the_circle() {
    let t = setup(6, |c| c.reserve_bps = 200, true);
    let fin = run(&t, |pos, _, received| {
        if pos >= 3 && !received {
            Act::Skip
        } else {
            Act::PayOnTime
        }
    });
    for (pos, balance) in fin.iter().enumerate().take(3) {
        assert!(*balance >= INITIAL, "member {pos} lost money: {balance}");
    }
    assert_eq!(t.bal(&t.circle.address), 0);
}

/// Nobody pays anything after joining: still no money stuck in the contract.
#[test]
fn circle_where_nobody_pays_still_completes() {
    let t = setup(5, |c| c.reserve_bps = 200, true);
    let fin = run(&t, |_, _, _| Act::Skip);
    assert_eq!(fin.iter().sum::<i128>(), 5 * INITIAL);
    assert_eq!(t.bal(&t.circle.address), 0);
}

/// The worked example from the plan, with holdback capped at 40% of the
/// pot: the winner receives 30 now, 20 held back, still owes 40, then stops
/// paying. Collateral 10 + holdback 20 cover 30; the reserve covers 10.
///
/// With a capped holdback the uncovered 10 has to come from somewhere: it is
/// shared by the honest members through the reserve. Every honest member still
/// receives a full pot and their collateral, but ends 10/4 below the
/// counterfactual. This is why Turn defaults to `holdback_bps = 10_000`.
#[test]
fn walk_away_with_capped_holdback_matches_worked_example() {
    let usdc = 10_000_000i128;
    let edit = |c: &mut Config| {
        c.contribution = 10 * usdc;
        c.holdback_bps = 4_000;
        c.reserve_bps = 0;
    };
    let cf = setup(5, edit, true);
    let counterfactual = run(&cf, everyone_pays);

    let t = setup(5, edit, true);
    let order = t.order();
    t.at(10);
    for a in &order {
        t.circle.contribute(a, &(10 * usdc));
    }
    t.after_deadline();
    let before = t.bal(&order[0]);
    t.circle.payout();
    assert_eq!(t.bal(&order[0]) - before, 30 * usdc, "receives 30 now");
    assert_eq!(
        t.circle.member(&order[0]).held_back,
        20 * usdc,
        "20 held back"
    );
    assert_eq!(t.circle.owed(&order[0]), 40 * usdc, "still owes 40");

    let fin = {
        // Round 2 onwards: walker skips. Reserve fronts what collateral +
        // holdback can't (30 seized vs 40 owed -> reserve covers 10).
        let c = t.cfg();
        for _ in 1..5u32 {
            t.at(10);
            for a in order.iter().skip(1) {
                t.circle.contribute(a, &c.contribution);
            }
            if !t.circle.member(&order[0]).defaulted {
                t.after_grace();
                t.circle.slash(&order[0]);
            } else {
                t.after_deadline();
            }
            t.circle.payout();
            t.assert_books();
        }
        assert_eq!(t.st().reserve, -10 * usdc, "reserve covered 10");
        for a in order.iter().skip(1) {
            t.circle.claim(a);
        }
        order.iter().map(|a| t.bal(a)).collect::<StdVec<_>>()
    };
    for pos in 1..5 {
        assert_eq!(fin[pos], counterfactual[pos] - 10 * usdc / 4);
    }
    assert_eq!(t.bal(&t.circle.address), 0);
}

// ---------------------------------------------------------------------------
// Late payers, partial payments, payout guards
// ---------------------------------------------------------------------------

#[test]
fn late_payer_before_their_turn_repays_from_own_pot() {
    let cf = setup(5, |_| {}, true);
    let counterfactual = run(&cf, everyone_pays);

    let t = setup(5, |_| {}, true);
    let late = 4usize; // last to receive
    let fin = run(&t, |pos, r, _| {
        if pos == late && r < 2 {
            Act::Skip
        } else {
            Act::PayOnTime
        }
    });
    // Covered twice: owes 2 x (1_000 + 10% fee) = 2_200, taken from their pot.
    // Fees (200) land in the reserve and are split among all 5 (40 each).
    assert_eq!(fin[late], INITIAL - 200 + 40);
    for pos in 0..4 {
        assert_eq!(fin[pos], counterfactual[pos] + 40);
    }
    let r = t.rep.record(&t.order()[late]);
    assert_eq!(r.late, 2);
    assert_eq!(r.on_time, 3);
}

#[test]
fn pay_within_grace_is_late_but_free() {
    let t = setup(3, |_| {}, true);
    let fin = run(&t, |pos, r, _| {
        if pos == 1 && r == 0 {
            Act::PayInGrace
        } else {
            Act::PayOnTime
        }
    });
    assert!(fin.iter().all(|b| *b == INITIAL));
    assert_eq!(t.rep.record(&t.order()[1]).late, 1);
}

#[test]
fn late_payment_after_grace_owes_fee() {
    let t = setup(3, |_| {}, true);
    let o = t.order();
    t.at(10);
    t.circle.contribute(&o[0], &1_000);
    t.circle.contribute(&o[1], &1_000);
    t.after_grace();
    t.circle.contribute(&o[2], &1_000);
    assert_eq!(t.circle.member(&o[2]).debt, 100);
    // Extra payment repays the fee into the reserve.
    t.circle.contribute(&o[2], &100);
    assert_eq!(t.circle.member(&o[2]).debt, 0);
    assert_eq!(t.st().reserve, 100);
    assert_eq!(
        t.circle.try_contribute(&o[2], &1),
        Err(Ok(CircleError::AlreadySettled.into()))
    );
    t.assert_books();
}

#[test]
fn partial_payments_accumulate_and_overpay_is_rejected() {
    let t = setup(3, |_| {}, true);
    let a = t.order()[1].clone();
    t.at(10);
    t.circle.contribute(&a, &300);
    t.circle.contribute(&a, &300);
    assert_eq!(t.circle.member(&a).partial, 600);
    assert_eq!(
        t.circle.try_contribute(&a, &500),
        Err(Ok(CircleError::Overpayment.into()))
    );
    t.circle.contribute(&a, &400);
    let m = t.circle.member(&a);
    assert_eq!(m.partial, 0);
    assert_eq!(m.paid_rounds, 1);
    assert_eq!(
        t.circle.try_contribute(&a, &0),
        Err(Ok(CircleError::InvalidAmount.into()))
    );
    assert_eq!(
        t.circle.try_contribute(&a, &-5),
        Err(Ok(CircleError::InvalidAmount.into()))
    );
    t.assert_books();
}

#[test]
fn payout_guards_and_permissionless() {
    let t = setup(3, |_| {}, true);
    let o = t.order();
    t.at(10);
    for a in &o {
        t.circle.contribute(a, &1_000);
    }
    // Not before the deadline, even if everyone paid.
    assert_eq!(
        t.circle.try_payout(),
        Err(Ok(CircleError::RoundNotOver.into()))
    );
    t.after_deadline();
    // Anyone can trigger it: no auth is required.
    t.env.set_auths(&[]);
    t.circle.payout();
    assert!(t.env.auths().is_empty());
    // Not twice: round 2 has just started.
    assert_eq!(
        t.circle.try_payout(),
        Err(Ok(CircleError::RoundNotOver.into()))
    );
    t.env.mock_all_auths();
    t.after_deadline();
    assert_eq!(
        t.circle.try_payout(),
        Err(Ok(CircleError::RoundNotSettled.into()))
    );
}

/// USDC's issuer can freeze balances, and a classic account can drop its
/// trustline. Neither may stop the circle for everyone else.
#[test]
fn winner_who_cannot_receive_does_not_block_the_circle() {
    let t = setup(3, |_| {}, true);
    let o = t.order();
    let sac = StellarAssetClient::new(&t.env, &t.token.address);
    t.at(10);
    for a in &o {
        t.circle.contribute(a, &1_000);
    }
    t.after_deadline();
    sac.set_authorized(&o[0], &false);
    let before = t.bal(&o[0]);
    t.circle.payout();
    // Nothing was delivered: 2_000 payable now + 1_000 holdback stay locked.
    assert_eq!(t.bal(&o[0]), before);
    assert_eq!(t.circle.member(&o[0]).held_back, 3_000);
    assert_eq!(t.st().current_round, 1);
    t.assert_books();
    assert!(t.circle.try_release_holdback(&o[0]).is_err());
    assert_eq!(t.circle.member(&o[0]).held_back, 3_000);

    // Once they can receive again, they collect what they were due.
    sac.set_authorized(&o[0], &true);
    assert_eq!(t.circle.release_holdback(&o[0]), 2_000);
    assert_eq!(t.bal(&o[0]), before + 2_000);
    for _ in 1..3 {
        t.at(10);
        for a in &o {
            t.circle.contribute(a, &1_000);
        }
        t.after_deadline();
        t.circle.payout();
        t.assert_books();
    }
    for a in &o {
        t.circle.claim(a);
        assert_eq!(t.bal(a), INITIAL);
    }
    assert_eq!(t.bal(&t.circle.address), 0);
}

#[test]
fn partial_payer_is_covered_for_the_rest() {
    let t = setup(3, |_| {}, true);
    let o = t.order();
    t.at(10);
    t.circle.contribute(&o[0], &1_000);
    t.circle.contribute(&o[1], &1_000);
    t.circle.contribute(&o[2], &400);
    t.after_deadline();
    t.circle.cover_shortfall(&o[2]);
    // Fronted 600 + 10% fee.
    assert_eq!(t.circle.member(&o[2]).debt, 660);
    t.circle.payout();
    t.assert_books();
}

// ---------------------------------------------------------------------------
// No path out of the vault outside the rules
// ---------------------------------------------------------------------------

#[test]
fn guards_on_every_exit() {
    let t = setup(3, |_| {}, false);
    let o = t.members.clone();
    let stranger = Address::generate(&t.env);
    // Forming: nothing can pay out or be claimed.
    assert_eq!(
        t.circle.try_payout(),
        Err(Ok(CircleError::NotActive.into()))
    );
    assert_eq!(
        t.circle.try_claim(&o[0]),
        Err(Ok(CircleError::NotCompleted.into()))
    );
    assert_eq!(
        t.circle.try_release_holdback(&o[0]),
        Err(Ok(CircleError::NotActive.into()))
    );
    assert_eq!(
        t.circle.try_join(&o[0]),
        Err(Ok(CircleError::AlreadyMember.into()))
    );
    t.circle.join(&o[1]);
    t.circle.join(&o[2]);
    assert_eq!(
        t.circle.try_join(&stranger),
        Err(Ok(CircleError::NotForming.into()))
    );

    let o = t.order();
    t.at(10);
    // Strangers can't pay in or be covered; nobody who hasn't received can be slashed.
    assert_eq!(
        t.circle.try_contribute(&stranger, &1_000),
        Err(Ok(CircleError::NotMember.into()))
    );
    assert_eq!(
        t.circle.try_cover_shortfall(&o[1]),
        Err(Ok(CircleError::RoundNotOver.into()))
    );
    t.after_grace();
    assert_eq!(
        t.circle.try_slash(&o[1]),
        Err(Ok(CircleError::NotSlashable.into()))
    );
    assert_eq!(
        t.circle.try_release_holdback(&o[1]),
        Err(Ok(CircleError::NothingToRelease.into()))
    );
    assert_eq!(
        t.circle.try_claim(&o[1]),
        Err(Ok(CircleError::NotCompleted.into()))
    );
    t.assert_books();
}

#[test]
fn leaving_before_the_start_refunds_and_reopens_the_seat() {
    let t = setup(3, |_| {}, false);
    let (a, b, c) = (&t.members[0], &t.members[1], &t.members[2]);
    t.circle.join(b);
    assert_eq!(
        t.circle.try_leave(c),
        Err(Ok(CircleError::NotMember.into()))
    );

    // A paused factory stops joins, never a refund.
    t.factory.set_paused(&true);
    assert_eq!(t.circle.leave(a), 1_000);
    let auths = t.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(&auths[0].0, a, "only the member can leave for themselves");
    assert_eq!(t.bal(a), INITIAL);
    assert!(!t.circle.is_member(a));
    assert_eq!(t.circle.member(b).join_index, 0);
    assert_eq!(t.st().member_count, 1);
    t.assert_books();
    // Not twice.
    assert_eq!(
        t.circle.try_leave(a),
        Err(Ok(CircleError::NotMember.into()))
    );

    // The seat is open again and the circle runs normally.
    t.factory.set_paused(&false);
    t.circle.join(a);
    assert_eq!(t.circle.member(a).join_index, 1);
    t.circle.join(c);
    assert_eq!(t.st().status, Status::Active);
    assert_eq!(
        t.circle.try_leave(a),
        Err(Ok(CircleError::NotForming.into()))
    );
    let fin = run(&t, everyone_pays);
    assert!(fin.iter().all(|b| *b == INITIAL));
}

#[test]
fn member_actions_need_the_members_signature() {
    let t = setup(3, |_| {}, true);
    let a = t.order()[1].clone();
    t.at(10);
    t.circle.contribute(&a, &1_000);
    let auths = t.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, a);
}

#[test]
fn joins_stop_when_paused_but_money_still_moves() {
    let t = setup(3, |_| {}, false);
    t.factory.set_paused(&true);
    assert_eq!(
        t.circle.try_join(&t.members[1]),
        Err(Ok(CircleError::JoinsPaused.into()))
    );
    t.factory.set_paused(&false);
    t.circle.join(&t.members[1]);
    t.circle.join(&t.members[2]);
    // Pausing again does not stop an active circle.
    t.factory.set_paused(&true);
    let fin = run(&t, everyone_pays);
    assert!(fin.iter().all(|b| *b == INITIAL));
}

#[test]
fn invalid_configs_are_rejected() {
    let bad: [fn(&mut Config); 9] = [
        |c| c.contribution = 0,
        |c| c.max_members = 1,
        |c| c.max_members = MAX_MEMBERS + 1,
        |c| c.round_secs = 30,
        |c| {
            c.demo = false;
            c.round_secs = 3_600;
        },
        |c| c.grace_secs = c.round_secs + 1,
        |c| c.holdback_bps = 10_001,
        |c| c.late_fee_bps = 5_000, // over the fee cap
        |c| {
            c.late_fee_bps = 1_500; // 5 members x (15% + 10%) > 100%
            c.reserve_bps = 1_000;
        },
    ];
    for edit in bad {
        let env = Env::default();
        env.mock_all_auths();
        let token = Address::generate(&env);
        let mut cfg = config(&env, &token, 5, 1_000);
        edit(&mut cfg);
        let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            env.register(
                TurnCircle,
                (
                    Address::generate(&env),
                    Address::generate(&env),
                    cfg.clone(),
                    Address::generate(&env),
                ),
            )
        }));
        assert!(res.is_err(), "config should be rejected: {cfg:?}");
    }
}

// ---------------------------------------------------------------------------
// Position from reputation
// ---------------------------------------------------------------------------

/// A known limit, pinned here so it can't be forgotten: the contract has no
/// longest round. A full circle with a far-off deadline can't pay out, and nobody
/// can leave it. The app refuses to join circles with rounds over three months.
#[test]
fn a_very_long_round_is_allowed_and_locks_deposits() {
    let ten_years = 10 * 365 * 86_400;
    let t = setup(
        3,
        |c| {
            c.demo = false;
            c.round_secs = ten_years;
        },
        true,
    );
    t.at(ten_years - 1);
    assert_eq!(
        t.circle.try_leave(&t.members[1]),
        Err(Ok(CircleError::NotForming.into()))
    );
    assert_eq!(
        t.circle.try_payout(),
        Err(Ok(CircleError::RoundNotOver.into()))
    );
    t.assert_books();
}

#[test]
fn clean_history_moves_earlier_defaulters_last() {
    let t = setup(4, |_| {}, false);
    // Give member 3 a clean completed circle and member 1 a default.
    let rep_writer = Address::generate(&t.env);
    t.rep.register_circle(&rep_writer);
    t.rep.record_completion(&rep_writer, &t.members[3]);
    t.rep.record_default(&rep_writer, &t.members[1]);
    for m in t.members.iter().skip(1) {
        t.circle.join(m);
    }
    let o = t.order();
    assert_eq!(o[0], t.members[3]);
    assert_eq!(o[1], t.members[0]);
    assert_eq!(o[2], t.members[2]);
    assert_eq!(o[3], t.members[1]);
    for (pos, a) in o.iter().enumerate() {
        assert_eq!(t.circle.member(a).position, pos as u32);
    }
}

// ---------------------------------------------------------------------------
// TTL
// ---------------------------------------------------------------------------

#[test]
fn long_circle_storage_outlives_its_rounds() {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    // 12 members, 30-day rounds: about a year.
    let t = setup(
        12,
        |c| {
            c.demo = false;
            c.round_secs = 30 * 86_400;
            c.grace_secs = 3 * 86_400;
            c.late_fee_bps = 500;
        },
        true,
    );
    let ledgers_per_round = (33 * 86_400 / 5) as u32;
    let fin = {
        let o = t.order();
        let c = t.cfg();
        for _ in 0..12 {
            // Jump a full round of ledgers each time.
            t.env
                .ledger()
                .with_mut(|l| l.sequence_number += ledgers_per_round);
            t.at(10);
            for a in &o {
                t.circle.contribute(a, &c.contribution);
            }
            let (inst, mem) = t.env.as_contract(&t.circle.address, || {
                (
                    t.env.storage().instance().get_ttl(),
                    t.env
                        .storage()
                        .persistent()
                        .get_ttl(&DataKey::Member(o[0].clone())),
                )
            });
            // Always at least the rest of the circle (or the network max).
            let st = t.st();
            let left = (12 - st.current_round) * ledgers_per_round;
            let max = t
                .env
                .as_contract(&t.circle.address, || t.env.storage().max_ttl());
            assert!(inst >= left.min(max) - 1, "instance ttl {inst} < {left}");
            assert!(mem >= left.min(max) - 1, "member ttl {mem} < {left}");
            t.after_deadline();
            t.circle.payout();
            for a in &o {
                let _ = t.circle.try_release_holdback(a);
            }
        }
        for a in &o {
            t.circle.claim(a);
        }
        o.iter().map(|a| t.bal(a)).collect::<StdVec<_>>()
    };
    assert!(fin.iter().all(|b| *b == INITIAL));
}

// ---------------------------------------------------------------------------
// Property tests
// ---------------------------------------------------------------------------

mod props {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig { cases: 512, .. ProptestConfig::default() })]

        /// The split always adds up to the pot, never goes negative, never
        /// holds back more than the cap, and when the pot allows it the
        /// winner's locked funds cover what they still owe.
        #[test]
        fn split_payout_is_sound(
            pot in 0i128..1_000_000_000,
            reserve_bps in 0u32..=MAX_RESERVE_BPS,
            debt in 0i128..1_000_000_000,
            collateral in 0i128..10_000_000,
            contribution in 1i128..10_000_000,
            owed_after in 0i128..1_000_000_000,
            cap_bps in 0u32..=10_000,
        ) {
            let cap = math::bps_of(pot, cap_bps);
            let s = math::split_payout(pot, reserve_bps, debt, collateral, contribution, owed_after, cap);
            prop_assert_eq!(s.total(), pot);
            prop_assert!(s.reserve_cut >= 0 && s.debt_repaid >= 0 && s.collateral_topup >= 0);
            prop_assert!(s.holdback >= 0 && s.to_winner >= 0);
            prop_assert!(s.holdback <= cap);
            prop_assert!(s.debt_repaid <= debt);
            let locked = collateral + s.collateral_topup + s.holdback;
            if s.to_winner > 0 {
                prop_assert!(locked >= owed_after.min(collateral + s.collateral_topup + cap));
            }
        }
    }

    proptest! {
        #![proptest_config(ProptestConfig { cases: 24, .. ProptestConfig::default() })]

        /// Whole circles with random members walking away after their turn,
        /// skipping rounds before it, or paying within grace. With full-cover
        /// holdback, every member who paid every round on time ends with at
        /// least what they'd have had if everyone paid, the books always
        /// balance, and the vault ends empty.
        #[test]
        fn honest_members_never_lose(
            n in 3u32..7,
            reserve_bps in 0u32..=500,
            fee_bps in 0u32..=1_000,
            walkers in proptest::collection::vec(any::<bool>(), 7),
            skippers in proptest::collection::vec(0u64..8, 7),
            graceful in proptest::collection::vec(0u64..8, 7),
        ) {
            let fee_bps = fee_bps.min(10_000 / n);
            let edit = |c: &mut Config| {
                c.reserve_bps = reserve_bps;
                c.late_fee_bps = fee_bps;
            };
            let cf = setup(n, edit, true);
            let counterfactual = run(&cf, everyone_pays);

            let t = setup(n, edit, true);
            let last = n as usize - 1;
            // Any number of members may skip before their turn, walk away
            // after it, or both.
            let behave = |pos: usize, r: u32, received: bool| {
                let walks_away = received && walkers[pos];
                let skips_before_turn = !received && skippers[pos] & (1 << (r % 3)) != 0;
                if walks_away || skips_before_turn {
                    Act::Skip
                } else if graceful[pos] & (1 << (r % 3)) != 0 {
                    Act::PayInGrace
                } else {
                    Act::PayOnTime
                }
            };
            let fin = run(&t, behave);
            let n = last + 1;
            for pos in 0..n {
                let honest = (0..n as u32).all(|r| {
                    let received = r > pos as u32;
                    behave(pos, r, received) == Act::PayOnTime
                });
                if honest {
                    prop_assert!(fin[pos] >= counterfactual[pos],
                        "honest member {} ended {} < {}", pos, fin[pos], counterfactual[pos]);
                }
            }
            prop_assert_eq!(t.bal(&t.circle.address), 0);
        }
    }
}
