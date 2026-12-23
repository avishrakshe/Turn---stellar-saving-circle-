extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, String,
};

struct T {
    env: Env,
    owner: Address,
    token: TokenClient<'static>,
    factory: TurnFactoryClient<'static>,
    rep: reputation::Client<'static>,
}

fn setup() -> T {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);
    // No budget override: every call runs the compiled wasm under the network's
    // per-transaction limits (the SDK's default), and fails if it exceeds one.
    let owner = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = TokenClient::new(&env, &sac.address());

    let rep_id = env.register(reputation::WASM, (owner.clone(),));
    let rep = reputation::Client::new(&env, &rep_id);
    let circle_hash = env.deployer().upload_contract_wasm(circle::WASM);
    let factory_id = env.register(TurnFactory, (owner.clone(), rep_id.clone(), circle_hash));
    rep.set_factory(&factory_id);
    let factory = TurnFactoryClient::new(&env, &factory_id);
    T {
        env,
        owner,
        token,
        factory,
        rep,
    }
}

fn cfg(t: &T, n: u32) -> CircleConfig {
    CircleConfig {
        token: t.token.address.clone(),
        contribution: 10_000_000,
        max_members: n,
        round_secs: 120,
        grace_secs: 30,
        holdback_bps: 10_000,
        reserve_bps: 200,
        late_fee_bps: 1_000,
        payout_mode: PayoutMode::Fixed,
        local_name: String::from_str(&t.env, "tanda"),
        demo: true,
    }
}

fn funded(t: &T) -> Address {
    let a = Address::generate(&t.env);
    StellarAssetClient::new(&t.env, &t.token.address).mint(&a, &1_000_000_000);
    a
}

#[test]
fn create_join_and_run_a_whole_circle() {
    let t = setup();
    let members: std::vec::Vec<Address> = (0..3).map(|_| funded(&t)).collect();
    let addr = t.factory.create_circle(&members[0], &cfg(&t, 3));
    let circle = circle::Client::new(&t.env, &addr);

    assert!(t.factory.is_circle(&addr));
    assert!(t.rep.is_circle(&addr));
    assert_eq!(t.token.balance(&addr), 10_000_000);
    assert_eq!(t.factory.circles_of(&members[0]).get(0), Some(addr.clone()));

    circle.join(&members[1]);
    circle.join(&members[2]);
    assert_eq!(t.factory.circles_of(&members[2]).len(), 1);
    assert_eq!(circle.state().status, circle::Status::Active);

    let order = circle.payout_order();
    for _ in 0..3 {
        let st = circle.state();
        t.env.ledger().set_timestamp(st.round_start + 10);
        for m in order.iter() {
            circle.contribute(&m, &10_000_000);
        }
        t.env.ledger().set_timestamp(st.round_start + 121);
        circle.payout();
        for m in order.iter() {
            let _ = circle.try_release_holdback(&m);
        }
    }
    for m in order.iter() {
        circle.claim(&m);
        assert_eq!(t.token.balance(&m), 1_000_000_000);
        assert_eq!(t.rep.record(&m).circles_completed, 1);
    }
    assert_eq!(t.token.balance(&addr), 0);
    assert_eq!(t.factory.circle_count(), 1);
    assert_eq!(t.factory.circles(&0, &10).len(), 1);
}

#[test]
fn leaving_and_rejoining_does_not_duplicate_the_index() {
    let t = setup();
    let (a, b) = (funded(&t), funded(&t));
    let addr = t.factory.create_circle(&a, &cfg(&t, 3));
    let circle = circle::Client::new(&t.env, &addr);
    circle.join(&b);
    assert_eq!(circle.leave(&b), 10_000_000);
    assert_eq!(t.token.balance(&b), 1_000_000_000);
    circle.join(&b);
    assert_eq!(t.factory.circles_of(&b).len(), 1);
}

#[test]
fn pause_stops_new_circles_and_joins_only() {
    let t = setup();
    let a = funded(&t);
    let b = funded(&t);
    let c = funded(&t);
    let addr = t.factory.create_circle(&a, &cfg(&t, 2));
    let circle = circle::Client::new(&t.env, &addr);
    let other = t.factory.create_circle(&b, &cfg(&t, 2));

    t.factory.pause(&t.owner);
    assert!(t.factory.paused());
    assert!(t.factory.try_create_circle(&c, &cfg(&t, 2)).is_err());
    assert!(circle.try_join(&c).is_err());

    t.factory.unpause(&t.owner);
    circle.join(&c);
    // Pausing never blocks money in an active circle.
    t.factory.pause(&t.owner);
    let st = circle.state();
    t.env.ledger().set_timestamp(st.round_start + 10);
    circle.contribute(&a, &10_000_000);
    circle.contribute(&c, &10_000_000);
    t.env.ledger().set_timestamp(st.round_start + 121);
    circle.payout();
    let _ = other;
}

#[test]
fn only_owner_can_pause() {
    let t = setup();
    let stranger = Address::generate(&t.env);
    assert_eq!(
        t.factory.try_pause(&stranger),
        Err(Ok(FactoryError::NotOwner.into()))
    );
}

#[test]
fn fake_circles_cannot_write_reputation_or_index() {
    let t = setup();
    let fake = Address::generate(&t.env);
    let who = Address::generate(&t.env);
    assert!(t.factory.try_record_membership(&fake, &who).is_err());
    assert!(t.rep.try_record_completion(&fake, &who).is_err());
}

#[test]
fn rejects_bad_config_atomically() {
    let t = setup();
    let a = funded(&t);
    let mut bad = cfg(&t, 3);
    bad.contribution = 0;
    assert!(t.factory.try_create_circle(&a, &bad).is_err());
    assert_eq!(t.factory.circle_count(), 0);
    assert_eq!(t.token.balance(&a), 1_000_000_000);
}

/// The largest circle allowed, with everyone walking away after their turn.
/// Covers the two calls that touch every member: the join that starts the
/// circle and a payout that covers all defaulted members at once.
#[test]
fn largest_circle_fits_the_network_limits() {
    let t = setup();
    let report = |what: &str| {
        let r = t.env.cost_estimate().resources();
        std::println!(
            "{what}: instructions={} mem={} write_entries={} write_bytes={} events={}",
            r.instructions,
            r.mem_bytes,
            r.write_entries,
            r.write_bytes,
            r.contract_events_size_bytes
        );
    };
    let mut config = cfg(&t, 20);
    config.late_fee_bps = 300;
    let members: std::vec::Vec<Address> = (0..20).map(|_| funded(&t)).collect();
    let addr = t.factory.create_circle(&members[0], &config);
    report("create_circle");
    let circle = circle::Client::new(&t.env, &addr);
    for m in &members[1..] {
        circle.join(m);
    }
    report("last join (starts the circle)");
    assert_eq!(circle.state().status, circle::Status::Active);

    let order: std::vec::Vec<Address> = circle.payout_order().iter().collect();
    for round in 0..20usize {
        let start = circle.state().round_start;
        t.env.ledger().set_timestamp(start + 10);
        for m in &order[round..] {
            circle.contribute(m, &10_000_000);
        }
        t.env.ledger().set_timestamp(start + 151);
        if round > 0 {
            circle.slash(&order[round - 1]);
            report("slash");
        }
        circle.payout();
        if round >= 17 {
            report("payout");
        }
    }
    assert_eq!(circle.state().status, circle::Status::Completed);
    assert_eq!(circle.state().defaulted_count, 19);
    circle.member_views();
    report("member_views (read only)");
    circle.claim(&order[19]);
    report("claim");
    assert_eq!(t.token.balance(&addr), 0);
    assert!(t.token.balance(&order[19]) >= 1_000_000_000);
}
