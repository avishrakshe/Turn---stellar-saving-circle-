//! Runs a real circle with a member whose account is the OpenZeppelin smart
//! account deployed on testnet. After setup nothing is mocked: every call is
//! signed, and the account, verifiers and policies check it.
//!
//! The everyday key is Ed25519 here. In the app it is a passkey, which only
//! swaps the verifier contract.
extern crate std;

use super::*;
use core::cell::Cell;
use ed25519_dalek::{Signer as _, SigningKey};
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::{
    map,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        Hash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
        SorobanAuthorizedInvocation, SorobanCredentials, ToXdr, WriteXdr,
    },
    Address, Bytes, BytesN, Env, Error, IntoVal, Map, String, TryFromVal, Val,
};
use stellar_accounts::{
    policies::spending_limit::SpendingLimitAccountParams,
    smart_account::{AuthDigestPreimage, AuthPayload},
};
use turn_factory::{CircleConfig, PayoutMode, TurnFactory, TurnFactoryClient};

mod circle {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/turn_circle.wasm");
}
mod reputation {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/turn_reputation.wasm");
}

const ACCOUNT: &[u8] = include_bytes!("../fixtures/oz_smart_account.wasm");
const SPENDING_LIMIT: &[u8] = include_bytes!("../fixtures/oz_spending_limit_policy.wasm");
const ED25519_VERIFIER: &[u8] = include_bytes!("../fixtures/oz_ed25519_verifier.wasm");
const MLDSA_VERIFIER: &[u8] = include_bytes!("../fixtures/manatee_mldsa_verifier.wasm");

const MLDSA_CONTEXT: &[u8] = b"manatee-wallet/v1";
const SHARE: i128 = 10_000_000;
const START: i128 = 1_000_000_000;
const LIMIT_WINDOW: u32 = 1_000;
/// The account's first rule: everyday key and ML-DSA key, for anything.
const STRICT: u32 = 0;

type MlDsaKey = ExpandedSigningKey<MlDsa65>;

struct T {
    env: Env,
    token: TokenClient<'static>,
    circle: circle::Client<'static>,
    account: Address,
    everyday: Signer,
    everyday_key: SigningKey,
    quantum: Signer,
    quantum_key: MlDsaKey,
    /// Rule for calls to the circle, guarded to `contribute`.
    circle_rule: u32,
    /// Rule for the token, guarded to the circle and capped at one share.
    pay_rule: u32,
    nonce: Cell<i64>,
}

fn mldsa_key(seed: u8) -> MlDsaKey {
    ExpandedSigningKey::from_seed(&[seed; 32].into())
}

fn mldsa_public(key: &MlDsaKey) -> [u8; 1952] {
    key.verifying_key().encode().into()
}

/// `public_key || signature`, the verifier's format.
fn mldsa_sign(env: &Env, key: &MlDsaKey, digest: &BytesN<32>, context: &[u8]) -> Bytes {
    let signature: [u8; 3309] = key
        .sign_deterministic(&digest.to_array(), context)
        .unwrap()
        .encode()
        .into();
    let mut out = Bytes::from_slice(env, &mldsa_public(key));
    out.extend_from_slice(&signature);
    out
}

/// A three-seat circle the smart account has joined. `full` starts round 1.
fn setup(full: bool) -> T {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);
    // At ledger 0 the spending limit's rolling window would forget new payments.
    env.ledger().set_sequence_number(1_000_000);

    let owner = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(owner.clone());
    let token = TokenClient::new(&env, &sac.address());
    let minter = StellarAssetClient::new(&env, &sac.address());
    let rep_id = env.register(reputation::WASM, (owner.clone(),));
    let circle_hash = env.deployer().upload_contract_wasm(circle::WASM);
    let factory_id = env.register(TurnFactory, (owner, rep_id.clone(), circle_hash));
    reputation::Client::new(&env, &rep_id).set_factory(&factory_id);
    let factory = TurnFactoryClient::new(&env, &factory_id);

    let everyday_key = SigningKey::from_bytes(&[7; 32]);
    let everyday = Signer::External(
        env.register(ED25519_VERIFIER, ()),
        Bytes::from_array(&env, everyday_key.verifying_key().as_bytes()),
    );
    let quantum_key = mldsa_key(1);
    let public = Bytes::from_slice(&env, &mldsa_public(&quantum_key));
    let quantum = Signer::External(
        env.register(MLDSA_VERIFIER, ()),
        env.crypto().sha256(&public).to_bytes().into(),
    );
    let account = env.register(
        ACCOUNT,
        (
            vec![&env, everyday.clone(), quantum.clone()],
            Map::<Address, Val>::new(&env),
        ),
    );

    let creator = Address::generate(&env);
    for a in [&creator, &account] {
        minter.mint(a, &START);
    }
    let circle_id = factory.create_circle(
        &creator,
        &CircleConfig {
            token: token.address.clone(),
            contribution: SHARE,
            max_members: 3,
            round_secs: 120,
            grace_secs: 30,
            holdback_bps: 10_000,
            reserve_bps: 200,
            late_fee_bps: 1_000,
            payout_mode: PayoutMode::Fixed,
            local_name: String::from_str(&env, "tanda"),
            demo: true,
        },
    );
    let circle = circle::Client::new(&env, &circle_id);
    circle.join(&account);
    if full {
        let third = Address::generate(&env);
        minter.mint(&third, &START);
        circle.join(&third);
    }

    let guard = env.register(TurnGuard, ());
    let limit = env.register(SPENDING_LIMIT, ());
    let contribute_only = GuardParams::OnlyFunctions(vec![&env, Symbol::new(&env, "contribute")]);
    let circle_only = GuardParams::OnlyRecipients(vec![&env, circle_id.clone().into()]);
    let one_share = SpendingLimitAccountParams {
        spending_limit: SHARE,
        period_ledgers: LIMIT_WINDOW,
    };
    let circle_rule = add_rule(
        &env,
        &account,
        &circle_id,
        &everyday,
        map![&env, (guard.clone(), contribute_only.into_val(&env))],
    );
    let pay_rule = add_rule(
        &env,
        &account,
        &token.address,
        &everyday,
        map![
            &env,
            (guard, circle_only.into_val(&env)),
            (limit, one_share.into_val(&env))
        ],
    );
    // From here on, only real signatures count.
    env.set_auths(&[]);
    T {
        env,
        token,
        circle,
        account,
        everyday,
        everyday_key,
        quantum,
        quantum_key,
        circle_rule,
        pay_rule,
        nonce: Cell::new(1),
    }
}

fn add_rule(
    env: &Env,
    account: &Address,
    target: &Address,
    signer: &Signer,
    policies: Map<Address, Val>,
) -> u32 {
    let rule: ContextRule = env.invoke_contract(
        account,
        &Symbol::new(env, "add_context_rule"),
        (
            ContextRuleType::CallContract(target.clone()),
            String::from_str(env, "everyday"),
            None::<u32>,
            vec![env, signer.clone()],
            policies,
        )
            .into_val(env),
    );
    rule.id
}

fn scval<V: IntoVal<Env, Val>>(env: &Env, v: V) -> ScVal {
    ScVal::try_from_val(env, &v.into_val(env)).unwrap()
}

impl T {
    fn call(
        &self,
        contract: &Address,
        name: &str,
        args: Vec<Val>,
        subs: std::vec::Vec<SorobanAuthorizedInvocation>,
    ) -> SorobanAuthorizedInvocation {
        let args: std::vec::Vec<ScVal> = args.iter().map(|v| scval(&self.env, v)).collect();
        SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: contract.into(),
                function_name: name.try_into().unwrap(),
                args: args.try_into().unwrap(),
            }),
            sub_invocations: subs.try_into().unwrap(),
        }
    }

    fn transfer_call(&self, to: &Address, amount: i128) -> SorobanAuthorizedInvocation {
        let args = (self.account.clone(), to.clone(), amount).into_val(&self.env);
        self.call(&self.token.address, "transfer", args, std::vec![])
    }

    /// Signs `root` with the everyday key, plus whatever `quantum` returns for
    /// the digest, and makes it the only authorization available.
    fn sign_with(
        &self,
        root: SorobanAuthorizedInvocation,
        rules: &[u32],
        quantum: impl FnOnce(&BytesN<32>) -> Option<Bytes>,
    ) {
        let env = &self.env;
        let nonce = self.nonce.replace(self.nonce.get() + 1);
        let expires = env.ledger().sequence() + 100;
        let host_preimage =
            HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
                network_id: Hash(env.ledger().network_id().to_array()),
                nonce,
                signature_expiration_ledger: expires,
                invocation: root.clone(),
            })
            .to_xdr(Limits::none())
            .unwrap();
        let context_rule_ids = Vec::from_slice(env, rules);
        let preimage = AuthDigestPreimage {
            account: self.account.clone(),
            signature_payload: env
                .crypto()
                .sha256(&Bytes::from_slice(env, &host_preimage))
                .to_bytes(),
            context_rule_ids: context_rule_ids.clone(),
        };
        let digest = env.crypto().sha256(&preimage.to_xdr(env)).to_bytes();

        let everyday_sig = self.everyday_key.sign(&digest.to_array()).to_bytes();
        let mut signers = map![
            env,
            (self.everyday.clone(), Bytes::from_array(env, &everyday_sig))
        ];
        if let Some(sig) = quantum(&digest) {
            signers.set(self.quantum.clone(), sig);
        }
        let payload = AuthPayload {
            signers,
            context_rule_ids,
        };
        env.set_auths(&[SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: (&self.account).into(),
                nonce,
                signature_expiration_ledger: expires,
                signature: scval(env, payload),
            }),
            root_invocation: root,
        }]);
    }

    fn sign_everyday(&self, root: SorobanAuthorizedInvocation, rules: &[u32]) {
        self.sign_with(root, rules, |_| None);
    }

    fn sign_both(&self, root: SorobanAuthorizedInvocation, rules: &[u32]) {
        self.sign_with(root, rules, |d| {
            Some(mldsa_sign(&self.env, &self.quantum_key, d, MLDSA_CONTEXT))
        });
    }

    fn contribute_call(&self) -> SorobanAuthorizedInvocation {
        let args = (self.account.clone(), SHARE).into_val(&self.env);
        let pay = self.transfer_call(&self.circle.address, SHARE);
        self.call(&self.circle.address, "contribute", args, std::vec![pay])
    }

    fn contribute_with_everyday_key(&self) {
        self.sign_everyday(self.contribute_call(), &[self.circle_rule, self.pay_rule]);
        self.circle.contribute(&self.account, &SHARE);
    }

    fn balance(&self) -> i128 {
        self.token.balance(&self.account)
    }
}

#[test]
fn everyday_key_alone_can_contribute() {
    let t = setup(true);
    t.contribute_with_everyday_key();
    assert_eq!(t.balance(), START - 2 * SHARE); // collateral + first share
    assert_eq!(t.circle.state().pot, SHARE);
}

#[test]
fn everyday_key_alone_cannot_pay_anyone_else() {
    let t = setup(true);
    let thief = Address::generate(&t.env);
    let before = t.balance();
    for rule in [t.pay_rule, t.circle_rule, STRICT] {
        t.sign_everyday(t.transfer_call(&thief, 1), &[rule]);
        assert!(t.token.try_transfer(&t.account, &thief, &1).is_err());
    }
    assert_eq!((t.balance(), t.token.balance(&thief)), (before, 0));
    // The same key and rule do work for the circle, so the guard stopped it.
    t.contribute_with_everyday_key();
}

#[test]
fn everyday_key_alone_cannot_pay_more_than_the_cap() {
    let t = setup(true);
    let circle = t.circle.address.clone();
    t.contribute_with_everyday_key();
    let before = t.balance();
    t.sign_everyday(t.transfer_call(&circle, 1), &[t.pay_rule]);
    assert!(t.token.try_transfer(&t.account, &circle, &1).is_err());
    assert_eq!(t.balance(), before);

    // The cap is per window, so the next round's share can be paid.
    let now = t.env.ledger().sequence();
    t.env.ledger().set_sequence_number(now + LIMIT_WINDOW);
    t.sign_everyday(t.transfer_call(&circle, SHARE), &[t.pay_rule]);
    t.token.transfer(&t.account, &circle, &SHARE);
    assert_eq!(t.balance(), before - SHARE);
}

#[test]
fn everyday_key_alone_cannot_leave_the_circle() {
    let t = setup(false);
    let leave = || {
        let args = (t.account.clone(),).into_val(&t.env);
        t.call(&t.circle.address, "leave", args, std::vec![])
    };
    for rule in [t.circle_rule, STRICT] {
        t.sign_everyday(leave(), &[rule]);
        assert!(t.circle.try_leave(&t.account).is_err());
    }
    assert!(t.circle.is_member(&t.account));

    t.sign_both(leave(), &[STRICT]);
    assert_eq!(t.circle.leave(&t.account), SHARE);
    assert_eq!(t.balance(), START);
}

#[test]
fn everyday_key_alone_cannot_change_the_account() {
    let t = setup(true);
    let name = Symbol::new(&t.env, "remove_context_rule");
    let args: Vec<Val> = (t.pay_rule,).into_val(&t.env);
    let remove = || t.call(&t.account, "remove_context_rule", args.clone(), std::vec![]);
    for rule in [t.circle_rule, t.pay_rule, STRICT] {
        t.sign_everyday(remove(), &[rule]);
        let r = t
            .env
            .try_invoke_contract::<(), Error>(&t.account, &name, args.clone());
        assert!(r.is_err());
    }
    t.contribute_with_everyday_key(); // the rule is still there

    t.sign_both(remove(), &[STRICT]);
    t.env.invoke_contract::<()>(&t.account, &name, args.clone());
    t.sign_everyday(t.transfer_call(&t.circle.address, 1), &[t.pay_rule]);
    assert!(t
        .token
        .try_transfer(&t.account, &t.circle.address, &1)
        .is_err());
}

#[test]
fn other_payments_need_a_valid_mldsa_signature_too() {
    let t = setup(true);
    let friend = Address::generate(&t.env);
    let before = t.balance();
    let pay = || t.transfer_call(&friend, 50 * SHARE);
    let refused = || {
        assert!(t
            .token
            .try_transfer(&t.account, &friend, &(50 * SHARE))
            .is_err());
        assert_eq!(t.balance(), before);
    };

    let wrong_key = mldsa_key(2);
    t.sign_with(pay(), &[STRICT], |d| {
        Some(mldsa_sign(&t.env, &wrong_key, d, MLDSA_CONTEXT))
    });
    refused();

    t.sign_with(pay(), &[STRICT], |d| {
        Some(mldsa_sign(&t.env, &t.quantum_key, d, b""))
    });
    refused();

    t.sign_with(pay(), &[STRICT], |d| {
        let mut sig = mldsa_sign(&t.env, &t.quantum_key, d, MLDSA_CONTEXT);
        let i = 3_000;
        sig.set(i, sig.get_unchecked(i) ^ 1);
        Some(sig)
    });
    refused();

    t.sign_both(pay(), &[STRICT]);
    t.token.transfer(&t.account, &friend, &(50 * SHARE));
    assert_eq!(t.token.balance(&friend), 50 * SHARE);
}

#[test]
fn a_signed_call_cannot_be_replayed() {
    let t = setup(true);
    let friend = Address::generate(&t.env);
    t.sign_both(t.transfer_call(&friend, 5), &[STRICT]);
    t.token.transfer(&t.account, &friend, &5);
    t.nonce.set(t.nonce.get() - 1); // sign the same call with the same nonce
    t.sign_both(t.transfer_call(&friend, 5), &[STRICT]);
    assert!(t.token.try_transfer(&t.account, &friend, &5).is_err());
    assert_eq!(t.token.balance(&friend), 5);
}

// ---- the guard on its own ----

struct G {
    env: Env,
    guard: TurnGuardClient<'static>,
    account: Address,
    target: Address,
}

fn guard_setup() -> G {
    let env = Env::default();
    env.mock_all_auths();
    let guard = TurnGuardClient::new(&env, &env.register(TurnGuard, ()));
    let (account, target) = (Address::generate(&env), Address::generate(&env));
    G {
        env,
        guard,
        account,
        target,
    }
}

impl G {
    fn rule(&self, context_type: ContextRuleType, signers: u32) -> ContextRule {
        let env = &self.env;
        ContextRule {
            id: 3,
            context_type,
            name: String::from_str(env, "everyday"),
            signers: Vec::from_iter(
                env,
                (0..signers).map(|_| Signer::Delegated(Address::generate(env))),
            ),
            signer_ids: Vec::from_iter(env, 0..signers),
            policies: vec![env, self.guard.address.clone()],
            policy_ids: vec![env, 0],
            valid_until: None,
        }
    }

    fn only_contribute(&self) -> GuardParams {
        GuardParams::OnlyFunctions(vec![&self.env, Symbol::new(&self.env, "contribute")])
    }

    fn context(&self, contract: &Address, name: &str) -> Context {
        Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(&self.env, name),
            args: vec![&self.env],
        })
    }
}

#[test]
fn allows_only_listed_functions_of_the_rules_contract() {
    let g = guard_setup();
    let rule = g.rule(ContextRuleType::CallContract(g.target.clone()), 1);
    g.guard.install(&g.only_contribute(), &rule, &g.account);
    assert_eq!(g.guard.allowed(&rule.id, &g.account), g.only_contribute());

    let ok = g.context(&g.target, "contribute");
    g.guard.enforce(&ok, &rule.signers, &rule, &g.account);

    let elsewhere = Address::generate(&g.env);
    for bad in [
        g.context(&g.target, "claim"),
        g.context(&g.target, "leave"),
        g.context(&g.target, "join"),
        g.context(&elsewhere, "contribute"),
    ] {
        assert_eq!(
            g.guard.try_enforce(&bad, &rule.signers, &rule, &g.account),
            Err(Ok(GuardError::FunctionNotAllowed.into()))
        );
    }
}

#[test]
fn every_signer_of_the_rule_must_sign() {
    let g = guard_setup();
    let rule = g.rule(ContextRuleType::CallContract(g.target.clone()), 2);
    g.guard.install(&g.only_contribute(), &rule, &g.account);
    let call = g.context(&g.target, "contribute");
    let one = vec![&g.env, rule.signers.get_unchecked(0)];
    for signed in [Vec::new(&g.env), one] {
        assert_eq!(
            g.guard.try_enforce(&call, &signed, &rule, &g.account),
            Err(Ok(GuardError::MissingSigner.into()))
        );
    }
    g.guard.enforce(&call, &rule.signers, &rule, &g.account);
}

#[test]
fn rejects_unsafe_installs() {
    let g = guard_setup();
    let rule = g.rule(ContextRuleType::CallContract(g.target.clone()), 1);
    let default_rule = g.rule(ContextRuleType::Default, 1);
    assert_eq!(
        g.guard
            .try_install(&g.only_contribute(), &default_rule, &g.account),
        Err(Ok(GuardError::OnlyCallContractAllowed.into()))
    );
    let name = Symbol::new(&g.env, "contribute");
    let too_many = Vec::from_iter(&g.env, (0..=MAX_FUNCTIONS).map(|_| name.clone()));
    for list in [Vec::new(&g.env), too_many] {
        assert_eq!(
            g.guard
                .try_install(&GuardParams::OnlyFunctions(list), &rule, &g.account),
            Err(Ok(GuardError::InvalidFunctions.into()))
        );
    }
    g.guard.install(&g.only_contribute(), &rule, &g.account);
    assert_eq!(
        g.guard.try_install(&g.only_contribute(), &rule, &g.account),
        Err(Ok(GuardError::AlreadyInstalled.into()))
    );
}

#[test]
fn a_rule_without_an_installed_guard_allows_nothing() {
    let g = guard_setup();
    let rule = g.rule(ContextRuleType::CallContract(g.target.clone()), 1);
    let call = g.context(&g.target, "contribute");
    let denied = |g: &G| {
        assert!(g
            .guard
            .try_enforce(&call, &rule.signers, &rule, &g.account)
            .is_err());
    };
    denied(&g);
    g.guard.install(&g.only_contribute(), &rule, &g.account);
    g.guard.enforce(&call, &rule.signers, &rule, &g.account);
    g.guard.uninstall(&rule, &g.account);
    denied(&g);
}

#[test]
fn only_the_account_can_install_or_remove_its_guard() {
    let g = guard_setup();
    let rule = g.rule(ContextRuleType::CallContract(g.target.clone()), 1);
    g.guard.install(&g.only_contribute(), &rule, &g.account);
    g.env.set_auths(&[]);
    assert!(g.guard.try_uninstall(&rule, &g.account).is_err());
    let other = ContextRule {
        id: 4,
        ..rule.clone()
    };
    assert!(g
        .guard
        .try_install(&g.only_contribute(), &other, &g.account)
        .is_err());
    assert_eq!(g.guard.allowed(&rule.id, &g.account), g.only_contribute());
}
