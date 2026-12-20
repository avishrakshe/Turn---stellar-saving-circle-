//! Interfaces of the other Turn contracts, as seen from a circle.
//! Declared here (not imported) so the circle wasm doesn't link their code.

use soroban_sdk::{contractclient, Address, Env};

#[allow(dead_code)]
#[contractclient(name = "ReputationClient")]
pub trait ReputationInterface {
    fn score(env: Env, member: Address) -> u32;
    fn record_join(env: Env, circle: Address, member: Address);
    fn record_payment(env: Env, circle: Address, member: Address, on_time: bool);
    fn record_default(env: Env, circle: Address, member: Address);
    fn record_completion(env: Env, circle: Address, member: Address);
}

#[allow(dead_code)]
#[contractclient(name = "FactoryClient")]
pub trait FactoryInterface {
    fn paused(env: Env) -> bool;
    fn record_membership(env: Env, circle: Address, member: Address);
}
