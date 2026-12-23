extern crate std;

use super::*;
use soroban_sdk::{testutils::Address as _, Address, Env};

fn setup() -> (Env, TurnReputationClient<'static>, Address, Address) {
    let env = Env::default();
    let owner = Address::generate(&env);
    let factory = Address::generate(&env);
    let id = env.register(TurnReputation, (owner.clone(),));
    let client = TurnReputationClient::new(&env, &id);
    env.mock_all_auths();
    client.set_factory(&factory);
    (env, client, owner, factory)
}

#[test]
fn new_address_has_base_score() {
    let (env, client, _, _) = setup();
    let who = Address::generate(&env);
    assert_eq!(client.record(&who), Record::default());
    assert_eq!(client.score(&who), BASE_SCORE);
}

#[test]
fn registered_circle_can_write_records() {
    let (env, client, _, _) = setup();
    let circle = Address::generate(&env);
    let who = Address::generate(&env);
    client.register_circle(&circle);
    assert!(client.is_circle(&circle));

    client.record_join(&circle, &who);
    client.record_payment(&circle, &who, &true);
    client.record_payment(&circle, &who, &false);
    client.record_completion(&circle, &who);
    let r = client.record(&who);
    assert_eq!(r.circles_joined, 1);
    assert_eq!(r.on_time, 1);
    assert_eq!(r.late, 1);
    assert_eq!(r.circles_completed, 1);
    assert_eq!(client.score(&who), 500 + 60 + 2 - 15);

    client.record_default(&circle, &who);
    assert_eq!(client.score(&who), 500 + 60 + 2 - 15 - 250);
}

#[test]
fn unregistered_circle_cannot_write() {
    let (env, client, _, _) = setup();
    let fake = Address::generate(&env);
    let who = Address::generate(&env);
    let res = client.try_record_completion(&fake, &who);
    assert_eq!(res, Err(Ok(ReputationError::NotRegisteredCircle.into())));
}

#[test]
#[should_panic]
fn only_factory_can_register_circles() {
    let env = Env::default();
    let owner = Address::generate(&env);
    let factory = Address::generate(&env);
    let id = env.register(TurnReputation, (owner.clone(),));
    let client = TurnReputationClient::new(&env, &id);
    env.mock_all_auths();
    client.set_factory(&factory);
    // Drop the blanket auth mock: the factory has not signed this call.
    env.set_auths(&[]);
    client.register_circle(&Address::generate(&env));
}

#[test]
fn register_requires_factory_auth() {
    let (env, client, _, factory) = setup();
    let circle = Address::generate(&env);
    client.register_circle(&circle);
    let auths = env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, factory);
}

#[test]
fn score_is_clamped() {
    let bad = Record {
        defaults: 10,
        ..Default::default()
    };
    assert_eq!(score_of(&bad), 0);
    let great = Record {
        circles_completed: 100,
        ..Default::default()
    };
    assert_eq!(score_of(&great), MAX_SCORE);
}
