//! # Turn reputation ("Turn score")
//!
//! A non-transferable record per address of how someone has behaved in Turn
//! savings circles: circles completed, defaults, on-time and late payments.
//!
//! * There is no transfer function: a record belongs to one address forever.
//! * Only circles registered by the Turn factory can write to it, so a record
//!   can't be forged by deploying a fake circle.
//! * The owner can only point the contract at a factory; it cannot edit records.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env,
};
use stellar_access::ownable::{self as ownable, Ownable};
use stellar_macros::only_owner;

/// About 30 days of ledgers at ~5 s per ledger.
const DAY_LEDGERS: u32 = 17_280;
const RECORD_TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const RECORD_TTL_EXTEND_TO: u32 = 180 * DAY_LEDGERS;

/// Score shown for an address with no history. Clean history moves above it,
/// defaults move below it.
pub const BASE_SCORE: u32 = 500;
pub const MAX_SCORE: u32 = 1000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ReputationError {
    /// The caller is not a circle registered by the Turn factory.
    NotRegisteredCircle = 1,
    /// No factory has been configured yet.
    FactoryNotSet = 2,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Record {
    pub circles_joined: u32,
    pub circles_completed: u32,
    pub defaults: u32,
    pub on_time: u32,
    pub late: u32,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Factory,
    Circle(Address),
    Record(Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CircleRegistered {
    #[topic]
    pub circle: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DefaultRecorded {
    #[topic]
    pub member: Address,
    pub circle: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompletionRecorded {
    #[topic]
    pub member: Address,
    pub circle: Address,
}

#[contract]
pub struct TurnReputation;

#[contractimpl]
impl TurnReputation {
    pub fn __constructor(env: &Env, owner: Address) {
        ownable::set_owner(env, &owner);
    }

    /// Points the registry at the factory allowed to register circles.
    #[only_owner]
    pub fn set_factory(env: &Env, factory: Address) {
        env.storage().instance().set(&DataKey::Factory, &factory);
        bump_instance(env);
    }

    pub fn factory(env: &Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::Factory)
    }

    /// Called by the factory for every circle it deploys.
    pub fn register_circle(env: &Env, circle: Address) {
        let factory: Address = env
            .storage()
            .instance()
            .get(&DataKey::Factory)
            .unwrap_or_else(|| panic_with_error!(env, ReputationError::FactoryNotSet));
        factory.require_auth();
        let key = DataKey::Circle(circle.clone());
        env.storage().persistent().set(&key, &true);
        env.storage()
            .persistent()
            .extend_ttl(&key, RECORD_TTL_THRESHOLD, RECORD_TTL_EXTEND_TO);
        bump_instance(env);
        CircleRegistered { circle }.publish(env);
    }

    pub fn is_circle(env: &Env, circle: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Circle(circle))
            .unwrap_or(false)
    }

    pub fn record_join(env: &Env, circle: Address, member: Address) {
        require_circle(env, &circle);
        update(env, &member, |r| {
            r.circles_joined = r.circles_joined.saturating_add(1)
        });
    }

    pub fn record_payment(env: &Env, circle: Address, member: Address, on_time: bool) {
        require_circle(env, &circle);
        update(env, &member, |r| {
            if on_time {
                r.on_time = r.on_time.saturating_add(1);
            } else {
                r.late = r.late.saturating_add(1);
            }
        });
    }

    pub fn record_default(env: &Env, circle: Address, member: Address) {
        require_circle(env, &circle);
        update(env, &member, |r| r.defaults = r.defaults.saturating_add(1));
        DefaultRecorded { member, circle }.publish(env);
    }

    pub fn record_completion(env: &Env, circle: Address, member: Address) {
        require_circle(env, &circle);
        update(env, &member, |r| {
            r.circles_completed = r.circles_completed.saturating_add(1)
        });
        CompletionRecorded { member, circle }.publish(env);
    }

    pub fn record(env: &Env, member: Address) -> Record {
        env.storage()
            .persistent()
            .get(&DataKey::Record(member))
            .unwrap_or_default()
    }

    /// Turn score, 0..=1000. 500 = no history.
    pub fn score(env: &Env, member: Address) -> u32 {
        score_of(&Self::record(env, member))
    }
}

/// Pure scoring rule, exposed for tests and the UI.
///
/// * +60 per completed circle, +2 per on-time payment
/// * -15 per late payment, -250 per default
pub fn score_of(r: &Record) -> u32 {
    let plus = (r.circles_completed as i64) * 60 + (r.on_time as i64) * 2;
    let minus = (r.late as i64) * 15 + (r.defaults as i64) * 250;
    let s = BASE_SCORE as i64 + plus - minus;
    s.clamp(0, MAX_SCORE as i64) as u32
}

fn require_circle(env: &Env, circle: &Address) {
    circle.require_auth();
    if !TurnReputation::is_circle(env, circle.clone()) {
        panic_with_error!(env, ReputationError::NotRegisteredCircle);
    }
}

fn update(env: &Env, member: &Address, f: impl FnOnce(&mut Record)) {
    let key = DataKey::Record(member.clone());
    let mut r: Record = env.storage().persistent().get(&key).unwrap_or_default();
    f(&mut r);
    env.storage().persistent().set(&key, &r);
    env.storage()
        .persistent()
        .extend_ttl(&key, RECORD_TTL_THRESHOLD, RECORD_TTL_EXTEND_TO);
    bump_instance(env);
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(RECORD_TTL_THRESHOLD, RECORD_TTL_EXTEND_TO);
}

#[contractimpl(contracttrait)]
impl Ownable for TurnReputation {}

#[cfg(test)]
mod test;
