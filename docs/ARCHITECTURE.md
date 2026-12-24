# Architecture

Turn is four Soroban contracts on Stellar, plus a faucet for its test token. This page describes what the
contracts do today; the README's status table says which parts of the product
around them are working.

```mermaid
flowchart LR
  M["Members"] -->|"join, contribute, leave, claim"| C["turn_circle<br/>one per savings circle"]
  A["Anyone (a member, a bot)"] -->|"payout, cover_shortfall,<br/>slash, release_holdback"| C
  M -->|"create_circle"| F["turn_factory"]
  F -->|"deploys"| C
  F -->|"registers each circle"| R["turn_reputation<br/>Turn score"]
  C -->|"payments, defaults, completions"| R
  C <-->|"holds and sends tokens"| T["Stellar Asset Contract"]
```

| Contract | Job | Who controls it |
|---|---|---|
| `turn_circle` | Holds one circle's money and applies its rules | **Nobody.** No owner, no upgrade, no withdraw function |
| `turn_factory` | Deploys circles, lists each member's circles | Owner can pause new circles and joins, choose the wasm for future circles, and upgrade the factory |
| `turn_reputation` | Non-transferable record per address | Owner can only choose which factory may register circles; only registered circles write records |
| `turn_guard` | Optional policy for a member's smart account, see below | **Nobody.** Each account sets its own rules |
| `turn_faucet` | Gives out the worthless test token, once an hour per address. Testnet only | **Nobody.** It is the test token's admin and can only mint the fixed amount |

Pausing the factory never stops a payment, payout, refund or claim in a circle.

## Life of a circle

1. **Forming.** The creator and each joiner lock one contribution as collateral.
   Anyone can `leave` and get it back until the last seat fills.
2. **Active.** The last join starts round 1 and fixes the payout order: highest
   Turn score first, ties by join order.
3. **Each round.** Members `contribute` (partial payments add up). After the
   deadline anyone can call `payout`, once every share is paid or covered.
4. **Completed.** After the last round each member in good standing calls `claim`
   for their collateral, any holdback and an equal share of the reserve.

## Default protection

Someone who takes the pot early could stop paying. At payout, the part of their
future payments that their collateral doesn't cover is **held back**.

Example: 5 members, 10 each, so the pot is 50. The first winner still owes 40.

| | Full cover (default) | Holdback capped at 40% of the pot |
|---|---|---|
| Held back | 30 | 20 |
| Paid to the winner now | 20 | 30 |
| Collateral + holdback | 40 | 30 |
| If they walk away, missing | 0 | 10, shared by the other members |

(Before the reserve cut, which is returned to members at the end.)

With full cover, members who keep paying end with at least what they would have
had if nobody defaulted. With a capped holdback that is **not** guaranteed, which
is why full cover is the default.

What happens when someone doesn't pay:

* **Before their turn:** the reserve fronts the payment. They owe it back plus a
  late fee, taken from their own pot.
* **After their turn:** once the grace period ends, anyone can `slash`. Everything
  they still have locked goes to the reserve, which pays their remaining rounds,
  and the default is written to their Turn record.

## Why a circle can't freeze

* Every unpaid share can be settled by a call that anyone can make.
* The reserve may go below zero while it fronts late payers. With full cover the
  cash is still there, because everyone already paid out has at least what they
  owe locked.
* If a winner can't receive the money (no trustline, or frozen by the token's
  issuer), it stays in their name and the circle moves on. They collect it with
  `release_holdback` or `claim`.
* Late fee plus reserve cut, times the number of members, can't exceed one
  contribution, so a late payer's pot and collateral always repay their debt.

## Limiting the everyday key

Members can use an OpenZeppelin smart account, where a passkey signs everyday
payments and bigger actions need a second, quantum-safe ML-DSA key. Two gaps in the
standard building blocks would let a stolen passkey do more than pay a share, so
Turn adds `turn_guard`:

| With a stolen passkey | Standard rules | With `turn_guard` |
|---|---|---|
| Pay the member's share | Yes | Yes |
| Send money to the thief | Yes, up to the spending limit | No |
| `join`, `leave` or `claim` | Yes | No, needs both keys |
| Change the account's keys or rules | No, needs both keys | No, needs both keys |

One gap remains: the passkey can transfer tokens straight to the circle, up to the
spending limit. The member would lose that money, but the thief gains nothing.

The contract tests check this with real signatures against the account, spending
limit and verifier contracts that are live on testnet. The app uses `turn_guard` for
[auto-pay](#auto-pay), where the limited key is the Circle Agent's; limiting the
passkey itself with a second ML-DSA key is not in the app yet.

## Passkey accounts and fees

A member can sign up with a passkey: their fingerprint, face or device PIN. The app
uses Stellar's [smart-account-kit](https://github.com/stellar/smart-account-kit) 0.11.1
to create an OpenZeppelin smart account (code `c514d35e…`, stellar-accounts v0.8.0)
whose only signer is that passkey, checked on chain by the WebAuthn verifier
`CC7EKIHQ…`. The account's address starts with `C`, needs no trustline and holds TUSD
directly.

A smart account can't pay fees, so `api/relay.ts`, a Vercel function, sends its
transactions through OpenZeppelin's managed
[Stellar Channels](https://docs.openzeppelin.com/relayer/guides/stellar-channels-guide)
service on testnet, which pays the fee. The browser sends the call and the member's
signed authorization. The function never sees a key that can move money. It holds only
the Channels API key, and it refuses anything Turn doesn't need:

| Sponsored | Checked how |
|---|---|
| Creating a passkey account | Its code must be the v0.8.0 account |
| The faucet's `claim`, the factory's `create_circle` | Exact contract and function |
| Circle steps (`join`, `contribute`, `payout`, …) | The factory confirms it is a real Turn circle |
| A passkey account changing its own rules | Its code must be the v0.8.0 account |

It also checks that the request comes from Turn's own site and limits each address to
60 requests in 10 minutes. The limit is kept per server instance, so it slows abuse
rather than stopping it; Channels' own fair-use limits apply on top.

## Auto-pay

A passkey member can let Turn's **Circle Agent** pay their share each round. The
agent is an Ed25519 key held by `api/relay.ts` (`CIRCLE_AGENT_SECRET`; its address is
`circleAgent` in `deployments/testnet.json`). On its own the key can do nothing: its
power comes from two rules the member adds to their own account, each signed with
the passkey:

| Rule | Context | Signer | Policies |
|---|---|---|---|
| `autopay:<circle>` | Calls to this circle | The agent | `turn_guard` `OnlyFunctions(["contribute"])` |
| `autocap:<circle>` | Calls to the token | The agent | `turn_guard` `OnlyRecipients([circle])`, OpenZeppelin spending limit |

The limit is one share plus the largest late fee, within half a round. Both rules
expire on their own soon after the circle ends: at least a round and a day after its
last deadline, counted in ledgers. Turning auto-pay off removes
them.

The agent pays when someone has the circle open (the page asks once per round,
and again at most once a minute), and a Vercel schedule runs every 15 minutes for the
circles nobody is looking at. For each member who owes, the agent checks that the
account runs the v0.8.0 code and has both rules, simulates `contribute(member,
owed)`, signs only the member's authorization of that call with the two rule IDs,
and sends it through Channels. The account then checks everything again on chain.

| With the agent's key | Allowed? |
|---|---|
| Pay the member's share in that circle | Yes, up to the limit |
| Call any other function of the circle (`leave`, `claim`, …) | No: `turn_guard` |
| Send the token anywhere but the circle | No: `turn_guard` |
| Send more than the limit | No: spending limit |
| Use any other circle, or change the account | No: no rule matches |

The same gap as with a passkey remains: someone with the agent's key could make an
extra transfer to that circle, up to the limit. The member would lose it; the thief
gains nothing. The rules come from OpenZeppelin's account and `turn_guard`, and are
tested in `contracts/turn_guard/src/test.rs` with real signatures.

**Signing in on another device.** The kit only trusts an account once it has checked,
on chain, the transaction that created it: the deployer, the salt (the hash of the
passkey's ID), the code and the first signer. The public testnet indexer often doesn't
have that transaction, so the app looks it up on Horizon in the ledger the indexer
reports, and hands it to the kit as a hint. A wrong hint fails the kit's checks;
it can't make the app trust a different account.

## Trust assumptions

* **Token issuer.** The issuer of testnet USDC can freeze balances, including a
  circle's. No contract rule can prevent that.
* **Token choice.** A circle works with any token its creator picks. Members should
  check which token it is before joining, and the app should show it. Circles
  using a worthless token can still raise a Turn score.
* **Factory owner.** Controls future circles, and can pause joining, so a circle that isn't
  full yet can be stopped from filling. Its members can still leave with their deposit. A
  running circle can't be paused by anyone.
* **Round length.** The contract sets no maximum. The app won't join a circle with rounds
  longer than three months.
* **Not audited.** Testnet only. See our own [security review](SECURITY.md).
