<div align="center">

<img src="brand/png/turn-app-icon.png" alt="" width="96" />

# Turn

**Save together, take turns.**<br />
A savings circle on Stellar where a smart contract holds the pot, not a person.

[![CI](https://github.com/avishrakshe/Turn---stellar-saving-circle-/actions/workflows/ci.yml/badge.svg)](https://github.com/avishrakshe/Turn---stellar-saving-circle-/actions/workflows/ci.yml)
![Stellar testnet only](https://img.shields.io/badge/Stellar-testnet%20only-946251)
![Not audited](https://img.shields.io/badge/audit-none-9A3B26)
[![MIT license](https://img.shields.io/badge/license-MIT-4B6A55)](LICENSE)

[**Open the app**](https://turn-stellar.vercel.app/app/) ·
[Website](https://turn-stellar.vercel.app) ·
[Android APK](https://github.com/avishrakshe/Turn---stellar-saving-circle-/releases/tag/android-v0.1.0) ·
[Architecture](docs/ARCHITECTURE.md) ·
[Evidence](docs/EVIDENCE.md) ·
[Security review](docs/SECURITY.md)

[![Watch the demo video](docs/demo-poster.jpg)](https://turn-stellar.vercel.app/demo/turn-demo.mp4)

**[Watch the demo video](https://turn-stellar.vercel.app/demo/turn-demo.mp4)** (66 seconds, with sound). The app screens in it come from a real run on testnet.

</div>

> Built for **Stellar Hacks: Full Orbit** (14–29 Dec 2026). **Testnet only, no real money.**
> [Status](#status) says exactly what works and what doesn't yet.

## The problem

Hundreds of millions of people save in rotating circles: a *chama* in Kenya, a *tanda* in
Mexico, a *committee* in India, a *susu* in Ghana. Everyone pays in the same amount each round,
and each round one member takes the whole pot.

It breaks when members live in different countries, when the person holding the cash disappears,
or when **someone takes the pot early and stops paying**. Turn is for families, friends and
coworkers who want the circle without having to trust one person with the cash.

## How Turn solves it

Five members pay 10 each, so the pot is 50. The first winner still owes 40 for the rounds to come:

| | Amount |
|---|---|
| Collateral they locked when joining | 10 |
| Held back from their pot | 30 |
| Paid to them now | 20 |
| **Still locked if they walk away** | **40, exactly what they owe** |

If they stop paying, anyone can trigger the contract, and what they left behind pays their share.
The others are paid in full. (The small reserve cut, returned at the end, is left out here.
Circles can choose to hold back less, and then a loss is possible.)

### What's new for Stellar

* **A circle with no admin.** Nobody can withdraw a circle's money, stop a running circle or
  upgrade it, including us. Anyone can trigger the steps that aren't a member's own payment, so
  a circle can't get stuck waiting for an organizer.
* **A default-proof payout.** Collateral, holdback and a shared reserve are worked out on chain
  from what each member still owes.
* **No wallet, no seed phrase, no fees.** A passkey creates an OpenZeppelin smart account, and
  Turn pays its testnet fees through OpenZeppelin's Stellar Channels. A member never needs XLM.
* **Auto-pay on a leash.** Turn's Circle Agent can pay your share each round. Your own account
  enforces the limits: only `contribute`, only that circle, capped, until the circle ends.
* **A guard for limited keys.** `turn_guard` is a policy for OpenZeppelin smart accounts. It lets
  a key pay your share of your circle and nothing else.
* **Ready for quantum-safe accounts.** Turn never checks signatures itself, so an account can
  protect bigger actions with an ML-DSA key (Protocol 30). Contract tests do this with real
  ML-DSA-65 signatures.
* **A savings record you keep.** The Turn score is tied to an address, can't be transferred, and
  only real circles can write to it.

## Architecture

```mermaid
flowchart LR
  U["Member<br/>passkey, on web or Android"] --> W["Web app<br/>React, Vite"]
  W -->|"signed calls"| R["api/relay.ts<br/>fee sponsor, Circle Agent"]
  R -->|"through OpenZeppelin Channels"| C["turn_circle<br/>one per circle, no admin"]
  R --> F["turn_factory"]
  F -->|"deploys"| C
  C -->|"payments, defaults, completions"| P["turn_reputation<br/>Turn score"]
  G["turn_guard<br/>limits the agent's key"] -.->|"policy on the member's account"| R
```

| Contract | Job | On testnet |
|---|---|---|
| `turn_circle` | Holds one circle's money and applies its rules. No owner, no upgrade | [A finished circle](https://stellar.expert/explorer/testnet/contract/CBEJSWV7335QK3XRFYKGWOHHTZWISBFRWLUKIK547UMB46GG2T4NINE3) |
| `turn_factory` | Deploys circles and lists each member's | [`CBSKPIVP…IIQS`](https://stellar.expert/explorer/testnet/contract/CBSKPIVPZQQQ34OSGRPQQVLMQC3LJOF7SAHSOMNOZUMNELGQMMC3IIQS) |
| `turn_reputation` | The Turn score | [`CDQ7O2ZR…SDLN`](https://stellar.expert/explorer/testnet/contract/CDQ7O2ZRCYUVTQESSNJMOCQICH3VKIPGC4BOP7XIRBD45RYKKS6USDLN) |
| `turn_guard` | Limits what a key can do with a member's account | [`CA6XKYDO…6MQU`](https://stellar.expert/explorer/testnet/contract/CA6XKYDOMNC5OX75HUTCIT2GPOMZMCXQGER545UDD2BEODLPRDWQ6MQU) |
| `turn_faucet` | Gives out TUSD, the worthless test token | [`CDFUWQCI…QWGP`](https://stellar.expert/explorer/testnet/contract/CDFUWQCIMJSX25UAB2OHYEYUP7ANPETT3DEXZXFY6YFLXCY2R6U2QWGP) |

The [architecture page](docs/ARCHITECTURE.md) covers the life of a circle, default protection,
auto-pay and trust assumptions.

## How to run

**In the browser.** [Open the app](https://turn-stellar.vercel.app/app/), create an account with a
passkey (or choose *Try it without a passkey*), get test funds and choose *Start a demo circle*.
You play a whole circle with three bots in about 10 minutes, and one of them walks away with the
pot. Here is the [walkthrough](docs/DEMO.md).

**On your machine.** You need Node 22.12 or later.

```sh
git clone https://github.com/avishrakshe/Turn---stellar-saving-circle-.git turn
cd turn
npm run app      # the website and the app; open the address it prints
npm run demo     # the same story on the command line, with four bots
```

The test-account route needs no setup. Passkey accounts need a free testnet Channels key in
`.env`, because someone has to pay their fees: see [.env.example](.env.example).

`npm run demo` prints a link for every transaction, then checks on chain that everyone who kept
paying got back at least what they put in, and fails if they didn't. In the
[latest recorded run](docs/EVIDENCE.md#the-walk-away-demo) the member who walked away lost 0.80
TUSD, each member who kept paying gained 0.27, and the circle ended with a balance of 0.

## Status

| Part | Status |
|---|---|
| Circle, factory and reputation contracts | **Working** on testnet |
| Walk-away demo | **Working** on testnet, in the app and from the command line |
| Web app: get test funds, create, join, pay, run and finish a circle | **Working** on testnet |
| Passkey accounts with sponsored fees: sign up, sign in on another device, join, pay, receive the pot | **Working** on testnet. Tested in Chrome with a virtual passkey ([hashes](docs/EVIDENCE.md#passkey-account-on-testnet)); not yet tried on a real phone |
| Auto-pay by the Circle Agent, limited on chain by `turn_guard` and a spending limit | **Working** on testnet. Tested in Chrome with a virtual passkey ([hashes](docs/EVIDENCE.md#auto-pay-on-testnet)). Checked on the open circle page; the 15-minute schedule runs only on Vercel |
| Account guard (`turn_guard`) | **Working** on testnet for auto-pay. Limiting the passkey itself with an ML-DSA key is not in the app yet |
| Android app (Trusted Web Activity: the web app full screen in Chrome) | **Partial:** built, signed and [released](https://github.com/avishrakshe/Turn---stellar-saving-circle-/releases/tag/android-v0.1.0); not yet installed on a real phone |
| Connecting a wallet (Stellar Wallets Kit) | **Partial:** the wallet picker works; signing with each wallet is not tested yet |
| Quantum-safe (ML-DSA) member accounts | **Partial:** contract tests only, no app and no testnet transaction yet |
| Test money | **Mocked:** everything uses `TUSD`, a worthless test token. It is not USDC |
| Recovery with help from your circle | Roadmap, [designed](docs/RESEARCH.md) |
| Cash in and out, local currency display | Roadmap |

## Security

**Not audited. Testnet only.** Our own [security review](docs/SECURITY.md) lists what was checked,
what was found and what is still open. In short:

* 57 contract tests, including a property test that plays random circles and checks that no money
  is lost or created, plus 21 tests of the app's rules and 16 of what the fee sponsor must refuse.
* The largest circle (20 members, 19 of them walking away) is tested under Stellar's
  per-transaction limits.
* The app checks with the factory that a link leads to a real Turn circle before showing it. It
  won't join one that uses an unknown token or has rounds longer than three months.
* The fee sponsor pays only for Turn's own contracts and for passkey accounts. The agent's key can
  only do what members' own accounts allow.

### Verify the deployed contracts

The contracts on testnet are built from this repository, byte for byte. CI checks this on every
push. Check it yourself with the tools in [AGENTS.md](AGENTS.md):

```sh
stellar contract build --package turn-circle   # and the other four, in the order in AGENTS.md
sha256sum target/wasm32v1-none/release/*.wasm
stellar contract fetch --id CBSKPIVPZQQQ34OSGRPQQVLMQC3LJOF7SAHSOMNOZUMNELGQMMC3IIQS --network testnet -o factory.wasm
sha256sum factory.wasm
```

| Contract | SHA-256 of the wasm (built here = deployed) |
|---|---|
| turn_circle (every circle; `circleWasmHash`) | `0fbb0d229bfdb6acbb10251e3c51899189b6f06b6b11316339144ac2a510fcfc` |
| turn_factory | `0eb928c762e5ddd68b67ce13415d3e7a6c1f701f66ee5d2bbc079789f4ffc68b` |
| turn_reputation | `14deebb82f166e0c0ed4b17dd32f946267ce00f2bebca5c496aec47cad34e95b` |
| turn_guard | `e565742937ab63e9b622e6bdaf811912e97aab5a7ef37c377b0023716fdf6775` |
| turn_faucet | `6ad6d0ae09f254a51a03518e1a72419365cb6a65862b8cd4db82173c82cf3c81` |

## Repository

| Path | What it is |
|---|---|
| [app/](app) | The website (`/`) and the web app (`/app/`): React, Vite, smart-account-kit, Stellar Wallets Kit |
| [api/](api) | The function that pays fees for passkey accounts and runs auto-pay |
| [contracts/](contracts) | The Soroban contracts and their tests |
| [android/](android) | The Android app: a Trusted Web Activity that opens the web app |
| [scripts/](scripts) | Testnet deploy and demo |
| [deployments/](deployments) | Contract IDs and transaction hashes |
| [brand/](brand) | Logos, colours and type |
| [video/](video) | The demo video's source: one HTML timeline, one music script and a renderer |
| [docs/](docs) | [Architecture](docs/ARCHITECTURE.md), [demo](docs/DEMO.md), [evidence](docs/EVIDENCE.md), [security review](docs/SECURITY.md), [research](docs/RESEARCH.md) |

To build and test everything, see [AGENTS.md](AGENTS.md).

## Credits

Turn first existed as a [Solana app](https://github.com/avishrakshe/Turn---Saving-Circle)
by the same author. That is prior work: this repository reuses its idea, product rules,
logo, colours and some wording, and none of its program or app code. Everything here was written
for Stellar during the hackathon.

The web app's look (warm monochrome, capsule shapes, a floating nav) takes inspiration from Ronas IT's
[“Glimpse” concept on Dribbble](https://dribbble.com/shots/26181216-Social-Media-Communication-Mobile-App-Design-Concept).
No image, icon or other asset of it is used. The app's type is [Hanken Grotesk](https://fonts.google.com/specimen/Hanken+Grotesk)
(SIL Open Font License). The home page uses the same look; its scroll effects use
[Motion](https://motion.dev) (MIT), and its 3D is plain CSS. It follows common patterns of
Framer-built sites (scroll-linked 3D hero, sticky step-by-step section, word-by-word text
reveal, bento grid) without using any Framer template or asset. Logos, icons and colours
are in the [brand kit](brand/README.md).

Built with [OpenZeppelin Contracts for Stellar](https://github.com/OpenZeppelin/stellar-contracts),
the [Stellar JavaScript SDK](https://github.com/stellar/js-stellar-sdk),
[smart-account-kit](https://github.com/stellar/smart-account-kit), OpenZeppelin
[Stellar Channels](https://docs.openzeppelin.com/relayer/guides/stellar-channels-guide) and
[Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit). Tests also
use the [Manatee Wallet](https://github.com/lightsail-network/manatee-wallet) ML-DSA
verifier.

[MIT license](LICENSE)
