//! # Turn factory
//!
//! Deploys one `turn_circle` contract per savings circle, registers it with
//! the reputation contract (so only real circles can write Turn scores), and
//! keeps an index of each member's circles for the app.
//!
//! The owner can pause **new circles and new joins** (circles check
//! `paused()` in `join`), point future circles at a new circle wasm, and
//! upgrade the factory itself. None of that touches money already in a
//! circle: circles have no admin and cannot be upgraded.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, Bytes, BytesN, Env, Vec,
};
use stellar_access::ownable::{self as ownable, Ownable};
use stellar_contract_utils::pausable::{self as pausable, Pausable};
use stellar_contract_utils::upgradeable::{self as upgradeable, Upgradeable};
use stellar_macros::{only_owner, when_not_paused};

mod circle {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/turn_circle.wasm");
}
pub use circle::{Config as CircleConfig, PayoutMode};

mod reputation {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/turn_reputation.wasm");
}

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 180 * DAY_LEDGERS;
/// Most circles listed per member (keeps the index entry small).
pub const MAX_CIRCLES_PER_MEMBER: u32 = 50;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FactoryError {
    NotACircle = 1,
    TooManyCircles = 2,
    NotOwner = 3,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Reputation,
    CircleWasm,
    Count,
    Circle(u32),
    IsCircle(Address),
    MemberCircles(Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CircleCreated {
    #[topic]
    pub circle: Address,
    #[topic]
    pub creator: Address,
    pub index: u32,
}

#[contract]
pub struct TurnFactory;

#[contractimpl]
impl TurnFactory {
    pub fn __constructor(
        env: &Env,
        owner: Address,
        reputation: Address,
        circle_wasm_hash: BytesN<32>,
    ) {
        ownable::set_owner(env, &owner);
        let inst = env.storage().instance();
        inst.set(&DataKey::Reputation, &reputation);
        inst.set(&DataKey::CircleWasm, &circle_wasm_hash);
        inst.set(&DataKey::Count, &0u32);
    }

    /// Deploys a new circle with `creator` as member #1 and moves the
    /// creator's collateral (one contribution) into it.
    #[when_not_paused]
    pub fn create_circle(env: &Env, creator: Address, config: CircleConfig) -> Address {
        creator.require_auth();
        let inst = env.storage().instance();
        let index: u32 = inst.get(&DataKey::Count).unwrap_or(0);
        let wasm: BytesN<32> = inst.get(&DataKey::CircleWasm).unwrap();
        let rep_addr: Address = inst.get(&DataKey::Reputation).unwrap();

        let salt: BytesN<32> = env
            .crypto()
            .sha256(&Bytes::from_array(env, &index.to_be_bytes()))
            .into();
        let deployer = env.deployer().with_current_contract(salt);
        let addr = deployer.deployed_address();

        // Register first: the circle's constructor already writes to reputation.
        reputation::Client::new(env, &rep_addr).register_circle(&addr);
        // Deprecated in soroban-sdk 30 in favour of `deploy_contract`. Kept so this
        // source still builds the exact wasm deployed on testnet (see README,
        // "Verify the deployed contracts").
        #[allow(deprecated)]
        deployer.deploy_v2(
            wasm,
            (
                env.current_contract_address(),
                rep_addr,
                config.clone(),
                creator.clone(),
            ),
        );
        token::TokenClient::new(env, &config.token).transfer(&creator, &addr, &config.contribution);

        inst.set(&DataKey::Count, &(index + 1));
        set_persistent(env, &DataKey::Circle(index), &addr);
        set_persistent(env, &DataKey::IsCircle(addr.clone()), &true);
        add_member_circle(env, &creator, &addr);
        bump_instance(env);
        CircleCreated {
            circle: addr.clone(),
            creator,
            index,
        }
        .publish(env);
        addr
    }

    /// Called by a circle when someone joins, to keep the member index.
    pub fn record_membership(env: &Env, circle: Address, member: Address) {
        circle.require_auth();
        if !Self::is_circle(env, circle.clone()) {
            panic_with_error!(env, FactoryError::NotACircle);
        }
        add_member_circle(env, &member, &circle);
    }

    /// Wasm used for circles created from now on. Existing circles keep theirs.
    #[only_owner]
    pub fn set_circle_wasm(env: &Env, circle_wasm_hash: BytesN<32>) {
        env.storage()
            .instance()
            .set(&DataKey::CircleWasm, &circle_wasm_hash);
    }

    pub fn circle_wasm(env: &Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::CircleWasm).unwrap()
    }

    pub fn reputation(env: &Env) -> Address {
        env.storage().instance().get(&DataKey::Reputation).unwrap()
    }

    pub fn is_circle(env: &Env, circle: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::IsCircle(circle))
            .unwrap_or(false)
    }

    pub fn circle_count(env: &Env) -> u32 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }

    /// Circles by creation index, newest first, `limit` at most 50.
    pub fn circles(env: &Env, start: u32, limit: u32) -> Vec<Address> {
        let count = Self::circle_count(env);
        let mut out = Vec::new(env);
        let mut i = start;
        while i < count && out.len() < limit.min(50) {
            let idx = count - 1 - i;
            if let Some(a) = env.storage().persistent().get(&DataKey::Circle(idx)) {
                out.push_back(a);
            }
            i += 1;
        }
        out
    }

    /// Circles `member` created or joined. May include one they left before it
    /// started; `circle.is_member(member)` is the source of truth.
    pub fn circles_of(env: &Env, member: Address) -> Vec<Address> {
        env.storage()
            .persistent()
            .get(&DataKey::MemberCircles(member))
            .unwrap_or_else(|| Vec::new(env))
    }
}

fn add_member_circle(env: &Env, member: &Address, circle: &Address) {
    let key = DataKey::MemberCircles(member.clone());
    let mut list: Vec<Address> = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| Vec::new(env));
    // Already listed: the member left while the circle was forming and rejoined.
    if list.contains(circle) {
        return;
    }
    if list.len() >= MAX_CIRCLES_PER_MEMBER {
        panic_with_error!(env, FactoryError::TooManyCircles);
    }
    list.push_back(circle.clone());
    set_persistent(env, &key, &list);
}

fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, v: &V) {
    env.storage().persistent().set(key, v);
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

#[contractimpl(contracttrait)]
impl Ownable for TurnFactory {}

#[contractimpl]
impl Pausable for TurnFactory {
    fn paused(e: &Env) -> bool {
        pausable::paused(e)
    }

    fn pause(e: &Env, caller: Address) {
        require_owner(e, &caller);
        pausable::pause(e);
    }

    fn unpause(e: &Env, caller: Address) {
        require_owner(e, &caller);
        pausable::unpause(e);
    }
}

#[contractimpl]
impl Upgradeable for TurnFactory {
    fn upgrade(e: &Env, new_wasm_hash: BytesN<32>, operator: Address) {
        require_owner(e, &operator);
        upgradeable::upgrade(e, &new_wasm_hash);
    }
}

fn require_owner(e: &Env, caller: &Address) {
    let owner = ownable::enforce_owner_auth(e);
    if &owner != caller {
        panic_with_error!(e, FactoryError::NotOwner);
    }
}

#[cfg(test)]
mod test;
