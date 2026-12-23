//! # Turn guard
//!
//! A policy for OpenZeppelin smart accounts that narrows what a member's
//! everyday key (a passkey) can do on its own. Without it, an account rule
//! covers every function of a contract, and a spending limit alone lets a
//! stolen key pay anyone up to that limit.
//!
//! Each circle gets two rules on the member's account:
//!
//! | Rule scope | Guard | Other policy |
//! |---|---|---|
//! | `CallContract(circle)` | `OnlyFunctions(["contribute"])` | |
//! | `CallContract(token)` | `OnlyRecipients([circle])` | spending limit |
//!
//! Everything else needs the account's stricter `Default` rule.
//!
//! Like a rule without policies, a guarded rule needs **all** of its signers.
//! The recipient check is OpenZeppelin's `recipient_guard`. One deployment
//! serves any number of accounts. No admin and no upgrade function.
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, MuxedAddress, Symbol, Vec,
};
use stellar_accounts::{
    policies::{
        recipient_guard::{self, RecipientGuardAccountParams},
        Policy,
    },
    smart_account::{ContextRule, ContextRuleType, Signer},
};

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 180 * DAY_LEDGERS;
pub const MAX_FUNCTIONS: u32 = 10;

/// Recipient checks fail with OpenZeppelin's `RecipientGuardError` (3240+).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GuardError {
    NotInstalled = 1,
    AlreadyInstalled = 2,
    /// Only rules scoped to one contract can be guarded.
    OnlyCallContractAllowed = 3,
    /// The function list is empty or longer than `MAX_FUNCTIONS`.
    InvalidFunctions = 4,
    /// Not every signer of the rule has signed.
    MissingSigner = 5,
    /// The call is not one of the allowed functions of the rule's contract.
    FunctionNotAllowed = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GuardParams {
    /// Only these functions of the rule's contract.
    OnlyFunctions(Vec<Symbol>),
    /// Only `transfer` of the rule's token, only to these addresses.
    OnlyRecipients(Vec<MuxedAddress>),
}

#[contracttype]
enum DataKey {
    Functions(Address, u32),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FunctionGuardInstalled {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
    pub functions: Vec<Symbol>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FunctionGuardUninstalled {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
}

#[contract]
pub struct TurnGuard;

#[contractimpl]
impl Policy for TurnGuard {
    type AccountParams = GuardParams;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        // The account leaves the signer check to a rule's policies.
        if context_rule.signers.is_empty()
            || context_rule
                .signers
                .iter()
                .any(|s| !authenticated_signers.contains(&s))
        {
            panic_with_error!(e, GuardError::MissingSigner);
        }

        let Some(functions) = functions(e, &smart_account, context_rule.id) else {
            // Fails if no recipient list is installed for this rule either.
            return recipient_guard::enforce(
                e,
                &context,
                &authenticated_signers,
                &context_rule,
                &smart_account,
            );
        };
        smart_account.require_auth();
        match (&context_rule.context_type, &context) {
            (
                ContextRuleType::CallContract(target),
                Context::Contract(ContractContext {
                    contract, fn_name, ..
                }),
            ) if contract == target && functions.contains(fn_name) => {}
            _ => panic_with_error!(e, GuardError::FunctionNotAllowed),
        }
    }

    fn install(
        e: &Env,
        install_params: GuardParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        let allowed = match install_params {
            GuardParams::OnlyRecipients(recipients) => {
                return recipient_guard::install(
                    e,
                    &RecipientGuardAccountParams { recipients },
                    &context_rule,
                    &smart_account,
                )
            }
            GuardParams::OnlyFunctions(list) => list,
        };
        smart_account.require_auth();
        if !matches!(context_rule.context_type, ContextRuleType::CallContract(_)) {
            panic_with_error!(e, GuardError::OnlyCallContractAllowed);
        }
        if allowed.is_empty() || allowed.len() > MAX_FUNCTIONS {
            panic_with_error!(e, GuardError::InvalidFunctions);
        }
        if functions(e, &smart_account, context_rule.id).is_some() {
            panic_with_error!(e, GuardError::AlreadyInstalled);
        }
        let key = DataKey::Functions(smart_account.clone(), context_rule.id);
        e.storage().persistent().set(&key, &allowed);
        FunctionGuardInstalled {
            smart_account,
            context_rule_id: context_rule.id,
            functions: allowed,
        }
        .publish(e);
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        if functions(e, &smart_account, context_rule.id).is_none() {
            return recipient_guard::uninstall(e, &context_rule, &smart_account);
        }
        smart_account.require_auth();
        let key = DataKey::Functions(smart_account.clone(), context_rule.id);
        e.storage().persistent().remove(&key);
        FunctionGuardUninstalled {
            smart_account,
            context_rule_id: context_rule.id,
        }
        .publish(e);
    }
}

#[contractimpl]
impl TurnGuard {
    /// What the guard allows for one rule of an account.
    pub fn allowed(e: &Env, context_rule_id: u32, smart_account: Address) -> GuardParams {
        match functions(e, &smart_account, context_rule_id) {
            Some(list) => GuardParams::OnlyFunctions(list),
            None => GuardParams::OnlyRecipients(recipient_guard::get_recipients(
                e,
                context_rule_id,
                &smart_account,
            )),
        }
    }
}

fn functions(e: &Env, smart_account: &Address, rule_id: u32) -> Option<Vec<Symbol>> {
    let key = DataKey::Functions(smart_account.clone(), rule_id);
    let list = e.storage().persistent().get(&key);
    if list.is_some() {
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
    list
}

#[cfg(test)]
mod test;
