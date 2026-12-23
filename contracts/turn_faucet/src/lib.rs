//! # Turn faucet
//!
//! Mints a fixed amount of TUSD, Turn's worthless testnet token, to anyone who
//! asks, at most once an hour per address. The faucet is the token's admin, so
//! the web app needs no server and holds no issuer key. Testnet only.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error,
    token::StellarAssetClient, Address, Env,
};

pub const COOLDOWN_SECS: u64 = 3_600;
const DAY_LEDGERS: u32 = 17_280;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FaucetError {
    /// This address already got tokens within the last hour.
    TooSoon = 1,
    InvalidAmount = 2,
}

#[contracttype]
enum DataKey {
    Token,
    Amount,
    Last(Address),
}

#[contract]
pub struct TurnFaucet;

#[contractimpl]
impl TurnFaucet {
    pub fn __constructor(env: &Env, token: Address, amount: i128) {
        if amount <= 0 {
            panic_with_error!(env, FaucetError::InvalidAmount);
        }
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::Amount, &amount);
    }

    /// Mints the fixed amount to `to`. A `G...` account needs a trustline first.
    pub fn claim(env: &Env, to: Address) -> i128 {
        to.require_auth();
        let key = DataKey::Last(to.clone());
        let now = env.ledger().timestamp();
        let last: Option<u64> = env.storage().temporary().get(&key);
        if last.is_some_and(|t| now < t + COOLDOWN_SECS) {
            panic_with_error!(env, FaucetError::TooSoon);
        }
        env.storage().temporary().set(&key, &now);
        env.storage()
            .temporary()
            .extend_ttl(&key, DAY_LEDGERS, DAY_LEDGERS);
        env.storage()
            .instance()
            .extend_ttl(30 * DAY_LEDGERS, 180 * DAY_LEDGERS);

        let amount = Self::amount(env);
        StellarAssetClient::new(env, &Self::token(env)).mint(&to, &amount);
        amount
    }

    pub fn token(env: &Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }

    pub fn amount(env: &Env) -> i128 {
        env.storage().instance().get(&DataKey::Amount).unwrap()
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::TokenClient,
    };

    #[test]
    fn gives_the_fixed_amount_once_an_hour() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let faucet_id = env.register(TurnFaucet, (sac.address(), 500i128));
        StellarAssetClient::new(&env, &sac.address()).set_admin(&faucet_id);
        let faucet = TurnFaucetClient::new(&env, &faucet_id);
        let token = TokenClient::new(&env, &sac.address());
        let (a, b) = (Address::generate(&env), Address::generate(&env));

        assert_eq!(faucet.claim(&a), 500);
        assert_eq!(faucet.try_claim(&a), Err(Ok(FaucetError::TooSoon.into())));
        faucet.claim(&b);
        env.ledger().set_timestamp(1_000_000 + COOLDOWN_SECS);
        faucet.claim(&a);
        assert_eq!((token.balance(&a), token.balance(&b)), (1_000, 500));
    }

    #[test]
    fn only_the_receiver_can_claim() {
        let env = Env::default();
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let faucet =
            TurnFaucetClient::new(&env, &env.register(TurnFaucet, (sac.address(), 500i128)));
        assert!(faucet.try_claim(&Address::generate(&env)).is_err());
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #2)")]
    fn refuses_a_zero_amount() {
        let env = Env::default();
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        env.register(TurnFaucet, (sac.address(), 0i128));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #2)")]
    fn refuses_a_negative_amount() {
        let env = Env::default();
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        env.register(TurnFaucet, (sac.address(), -1i128));
    }
}
