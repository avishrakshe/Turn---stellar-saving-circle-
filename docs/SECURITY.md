# Security review

An internal review by the project itself, last updated 24 Dec 2026. **It is not an audit**:
nobody independent has checked this code. Turn runs on testnet with a worthless token.

## Scope

The five contracts in `contracts/`, the fee sponsor and Circle Agent in `api/relay.ts`, and the
web app's handling of links, keys and transactions. The OpenZeppelin contracts, smart-account-kit
and the wallets kit were not reviewed.

## What was checked

| Area | Result |
|---|---|
| Who can move a circle's money | Only `payout`, `release_holdback`, `claim` and `leave` send tokens out, each to an address the rules decide. No owner and no upgrade function |
| Authorization | Every action on a member's behalf calls `require_auth`. The others are meant for anyone and take no destination |
| Arithmetic | Release builds keep overflow checks. The parts of a payout always add up to the pot |
| Accounting | A property test plays random circles and checks the contract's balance against its books |
| A stuck circle | A winner who can't receive tokens doesn't stop the others. Anyone can settle an unpaid share after the deadline (plus grace, for a member who already had the pot) |
| Forged reputation | Only circles the factory registered can write to a record |
| Resource limits | 20 members with 19 walking away stays inside the network's limits |
| Fee sponsor | Refuses other sites, other contracts and other functions (16 tests) |
| Circle Agent | Signs one `contribute` authorization and nothing else. The member's account checks it again on chain |

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | Medium | `turn_circle` sets no longest round. A creator could open a circle with rounds of many years. Once it fills nobody can leave, so every deposit is locked, the creator's too | **Reduced in the app**, which refuses to join rounds over three months. The contract is unchanged, and a test records its behaviour. To fix in the next deployment: a maximum in `validate` |
| 2 | Low | An address can be in at most 50 circles over its lifetime, because the factory's list never shrinks, not even after `leave` | **Open.** The app now explains the error. To fix in the next deployment: remove finished or left circles from the list |
| 3 | Low | The app read the factory's error 2 (too many circles) as the circle's error 2 (already started) | **Fixed**, with a test |
| 4 | Low | The invite didn't show the late fee or the reserve cut before someone joined | **Fixed** |
| 5 | Low | The site could be shown inside another site's frame, which helps clickjacking | **Fixed** with response headers in `vercel.json` |
| 6 | Low | The scheduler secret was compared in a way whose timing depends on the input | **Fixed** |
| 7 | Low | A Turn score can be raised with cheap circles among one person's own addresses, or in a worthless token | **Open, by design for now.** The score only sets the payout order. Full-cover holdback protects members whatever the score |
| 8 | Info | Known advisories in npm packages | **Partly fixed.** `axios` is pinned to a patched version, so the sponsor and the scripts report none. The rest come with the wallets kit, which has no compatible patched release and loads only when someone connects a wallet |

Findings 1 and 2 need new contracts. They were not redeployed for the hackathon because that would
replace the contract IDs that the [evidence](EVIDENCE.md) and the byte-for-byte check refer to.

## Known limits

* The OpenZeppelin contracts are pinned to an unreleased revision, and the ML-DSA verifier is a
  community contract that is also unaudited.
* smart-account-kit is unaudited. Signing in on another device relies on the public testnet
  indexer and Horizon to find the account; the kit checks what they return on chain first.
* A leaked agent key could make an extra capped payment into a member's own circle. The member
  would lose it, and the thief would gain nothing.
* The sponsor's rate limit is kept per server instance, so it slows abuse rather than stopping it.
* *Try it without a passkey* keeps a throwaway testnet key in the browser's storage. That is fine
  for worthless tokens and for nothing else.
* A token's issuer can freeze balances if the token allows it, as testnet USDC does. No contract
  rule can prevent that.
* Accounts starting with `G`, including any that pay fees, sign with Ed25519 and are not
  quantum-safe.

More in [trust assumptions](ARCHITECTURE.md#trust-assumptions).
