# Turn: the world's oldest savings system, now borderless

**Save together, take turns.** Turn is a savings circle on Stellar where a smart
contract holds the pot, not a person.

> Built for **Stellar Hacks: Full Orbit** (14–29 Dec 2026). **Testnet only, no real
> money.** See [Status](#status) for exactly what works.

## The problem

Hundreds of millions of people save in rotating circles: a *chama* in Kenya, a
*tanda* in Mexico, a *committee* in India, a *susu* in Ghana. Everyone pays in the
same amount each round, and each round one member takes the whole pot.

It breaks when members live in different countries, when the person holding the
cash disappears, or when **someone takes the pot early and stops paying**.

Turn is for families, friends and coworkers spread across borders. The contract
holds the money, pays whoever's turn it is, and covers the members who keep paying
when someone walks away.

## Try it

**Live: [turn-stellar.vercel.app](https://turn-stellar.vercel.app)** (testnet, no wallet needed)

To run it yourself you need Node 22.12 or later. Nothing to configure, no keys.

**The app.** Choose *Try it without a wallet*, then *Start a demo circle*, and play a whole
circle with three bots in about 10 minutes ([walkthrough](docs/DEMO.md)):

```sh
git clone https://github.com/avishrakshe/Turn---stellar-saving-circle-.git turn
cd turn
npm run app      # then open the address it prints
```

**The command line.** The same story with four bots:

```sh
npm run demo
```

Both run a real four-member circle on Stellar testnet with two-minute rounds, where the
first bot to get the pot stops paying and is slashed. At the end, the command-line version
checks on chain that everyone who kept paying got back at least what they put in,
and fails if they didn't. It takes about 10 minutes and prints a link for every
transaction.

To build and test the contracts, see [AGENTS.md](AGENTS.md).

## Live on testnet

| Contract | Testnet ID |
|---|---|
| Factory | [`CBSKPIVPZQQQ34OSGRPQQVLMQC3LJOF7SAHSOMNOZUMNELGQMMC3IIQS`](https://stellar.expert/explorer/testnet/contract/CBSKPIVPZQQQ34OSGRPQQVLMQC3LJOF7SAHSOMNOZUMNELGQMMC3IIQS) |
| Reputation | [`CDQ7O2ZRCYUVTQESSNJMOCQICH3VKIPGC4BOP7XIRBD45RYKKS6USDLN`](https://stellar.expert/explorer/testnet/contract/CDQ7O2ZRCYUVTQESSNJMOCQICH3VKIPGC4BOP7XIRBD45RYKKS6USDLN) |
| Account guard | [`CA6XKYDOMNC5OX75HUTCIT2GPOMZMCXQGER545UDD2BEODLPRDWQ6MQU`](https://stellar.expert/explorer/testnet/contract/CA6XKYDOMNC5OX75HUTCIT2GPOMZMCXQGER545UDD2BEODLPRDWQ6MQU) |
| Test-token faucet | [`CDFUWQCIMJSX25UAB2OHYEYUP7ANPETT3DEXZXFY6YFLXCY2R6U2QWGP`](https://stellar.expert/explorer/testnet/contract/CDFUWQCIMJSX25UAB2OHYEYUP7ANPETT3DEXZXFY6YFLXCY2R6U2QWGP) |
| Circle from the demo below | [`CAHZAIKKNOXWHOGBNIQLKL3CENGH6T7R6SLENNWXKISNHUBJXPFEAVNO`](https://stellar.expert/explorer/testnet/contract/CAHZAIKKNOXWHOGBNIQLKL3CENGH6T7R6SLENNWXKISNHUBJXPFEAVNO) |

One full demo run, finished 20 Dec 2026, 14:29 UTC:

| Step | Transaction |
|---|---|
| Create the circle | [`2b1b9f8de05e…`](https://stellar.expert/explorer/testnet/tx/2b1b9f8de05e88f1fb3724224b98817d8ad630319a7160769cdf4218f37dd8d0) |
| A member joins | [`ad280f148c52…`](https://stellar.expert/explorer/testnet/tx/ad280f148c52329c237559c6350b536228213fb3f6c1fdc12764e4cf9f5211e0) |
| A member pays | [`d2bbe3435723…`](https://stellar.expert/explorer/testnet/tx/d2bbe3435723eebbea358f49749ffa1c651199b6d21ccb6573c51acec1407dc4) |
| First payout, with part held back | [`2d41e88a99f3…`](https://stellar.expert/explorer/testnet/tx/2d41e88a99f36e537445692c21f3685a56b9a6cd37e835184a3d92313dff3627) |
| The first winner stops paying and is slashed | [`ab42f99e2f1f…`](https://stellar.expert/explorer/testnet/tx/ab42f99e2f1f2c5a6d6e57b38b06b0e606238e6dfe384a9dcdc3c62e54d16372) |
| Last payout | [`118b510a1ecc…`](https://stellar.expert/explorer/testnet/tx/118b510a1ecccbc1b6dd8e844a23e876c82a2628234be401fbd445faad836cc4) |
| A member claims what is left | [`299f7f5d02e8…`](https://stellar.expert/explorer/testnet/tx/299f7f5d02e892909f5ea11acddc73b9e59e1f7f4c578558bc1bb3bc962fc4ab) |

Result: the member who walked away lost 0.80 TUSD, each member who kept paying gained 0.27,
and the circle ended with a balance of 0. All transactions are in
[deployments/demo-latest.json](deployments/demo-latest.json).

## What happens when someone walks away

Five members pay 10 each, so the pot is 50. The first winner still owes 40 for the
rounds to come.

| | Amount |
|---|---|
| Collateral they locked when joining | 10 |
| Held back from their pot | 30 |
| Paid to them now | 20 |
| **Still locked if they walk away** | **40, exactly what they owe** |

So the other members are paid in full. (The small reserve cut, returned at the end,
is left out here.) Circles can choose to hold back less, and then a loss is
possible. [How it works in detail](docs/ARCHITECTURE.md).

## What's new for Stellar

* **A circle with no admin.** Nobody can withdraw a circle's money, pause it or
  upgrade it, including us. Every step that isn't a member's own payment can be
  triggered by anyone, so a circle can't get stuck waiting for an organizer.
* **A default-proof payout.** Collateral, holdback and a shared reserve are worked out
  on chain from what each member still owes.
* **A stolen passkey can't empty your account.** `turn_guard` is a policy for
  OpenZeppelin smart accounts. It lets an everyday key pay your share of your circle
  and nothing else.
* **Ready for quantum-safe accounts.** Turn never checks signatures itself, so members
  can protect bigger actions with an ML-DSA key (Protocol 30). Tests do this with real
  ML-DSA-65 signatures against contracts that are live on testnet.
* **A savings record you keep.** The Turn score is tied to an address, can't be
  transferred, and only real circles can write to it.

## Status

| Part | Status |
|---|---|
| Circle, factory and reputation contracts | **Working** on testnet |
| Walk-away demo | **Working** on testnet, in the app and from the command line |
| Web app: get test funds, create, join, pay, run and finish a circle | **Working** on testnet |
| Connecting a wallet (Stellar Wallets Kit) | **Partial:** the wallet picker works; signing with each wallet is not tested yet |
| Account guard (`turn_guard`) | **Partial:** deployed and tested, not yet used by an app |
| Quantum-safe (ML-DSA) member accounts | **Partial:** contract tests only, no app and no testnet transaction yet |
| Test money | **Mocked:** everything uses `TUSD`, a worthless test token. It is not USDC |
| Passkeys, sponsored fees, auto-pay | Roadmap |
| Recovery with help from your circle | Roadmap, [designed](docs/RESEARCH.md) |
| Cash in and out, local currency display | Roadmap |

## Security

* **Not audited. Testnet only.** The OpenZeppelin contracts are pinned to an unreleased
  revision, and the ML-DSA verifier is a community contract that is also unaudited.
* 54 contract tests, including a property test that plays random circles and checks
  that no money is lost or created. Run them with `cargo test --workspace --locked`
  after building (see [AGENTS.md](AGENTS.md)).
* The app checks with the factory that a link leads to a real Turn circle before showing
  it, and refuses anything else.
* *Try it without a wallet* keeps a throwaway testnet key in the browser's storage. That is
  fine for worthless tokens and for nothing else.
* The largest circle (20 members, 19 of them walking away) is tested under Stellar's
  per-transaction limits.
* A token's issuer can still freeze balances if the token allows it, as testnet USDC
  does. No contract rule can prevent that.
* Accounts starting with `G`, including any that pay fees, still sign with Ed25519 and
  are not quantum-safe.

Full list: [trust assumptions](docs/ARCHITECTURE.md#trust-assumptions).

## Repository

| Path | What it is |
|---|---|
| [app/](app) | Web app (React, Vite, Stellar Wallets Kit) |
| [contracts/](contracts) | The Soroban contracts and their tests |
| [scripts/](scripts) | Testnet deploy and demo |
| [deployments/](deployments) | Contract IDs and transaction hashes |
| [docs/DEMO.md](docs/DEMO.md) | Demo walkthrough |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How it works, default protection, trust assumptions |
| [docs/RESEARCH.md](docs/RESEARCH.md) | Stellar APIs and versions used, with sources |

## Credits

Turn first existed as a [Solana app](https://github.com/avishrakshe/Turn---Saving-Circle)
by the same author. That is prior work: this repository reuses its idea, product rules,
logo, colours and some wording, and none of its program or app code. Everything here was written for Stellar during the
hackathon.

Built with [OpenZeppelin Contracts for Stellar](https://github.com/OpenZeppelin/stellar-contracts),
the [Stellar JavaScript SDK](https://github.com/stellar/js-stellar-sdk) and
[Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit). Tests also
use the [Manatee Wallet](https://github.com/lightsail-network/manatee-wallet) ML-DSA
verifier.

[MIT license](LICENSE)
