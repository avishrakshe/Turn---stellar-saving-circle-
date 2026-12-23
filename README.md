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

**Live: [turn-stellar.vercel.app](https://turn-stellar.vercel.app)** (testnet): what Turn is, and
[the app](https://turn-stellar.vercel.app/app/). Sign up with a passkey: your fingerprint, face or
device PIN. No wallet, no seed phrase, no fees. **Android:** [download the APK](https://github.com/avishrakshe/Turn---stellar-saving-circle-/releases/tag/android-v0.1.0).

To run it yourself you need Node 22.12 or later. Nothing to configure for the test-account
route. Passkey accounts also need a free testnet Channels key in `.env` (see
[.env.example](.env.example)), because someone has to pay their fees.

**The app.** Choose *Create an account with a passkey* (or *Try it without a passkey*), then
*Start a demo circle*, and play a whole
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
| Circle from the demo below | [`CBEJSWV7335QK3XRFYKGWOHHTZWISBFRWLUKIK547UMB46GG2T4NINE3`](https://stellar.expert/explorer/testnet/contract/CBEJSWV7335QK3XRFYKGWOHHTZWISBFRWLUKIK547UMB46GG2T4NINE3) |

One full demo run (`npm run demo`), finished 23 Dec 2026, 04:38 UTC:

| Step | Transaction |
|---|---|
| Create the circle | [`d3b90ee55574…`](https://stellar.expert/explorer/testnet/tx/d3b90ee555747cf1af38e05d74a09a6756fa617c85c46d74a3314deb26912d53) |
| A member joins | [`6cfd3864a338…`](https://stellar.expert/explorer/testnet/tx/6cfd3864a338c693f82150e6a076aaf97d44a7147f946691c7f40b1022e4c9ae) |
| A member pays | [`d1d155c042c0…`](https://stellar.expert/explorer/testnet/tx/d1d155c042c09947d4105fd759dddfa09cd12e50faae36c12e540663e3948bf5) |
| First payout, with part held back | [`db30e61cf2e3…`](https://stellar.expert/explorer/testnet/tx/db30e61cf2e3b3e66770ade67376a8a8fb64da8e0b1a80759c01faadb565866e) |
| The first winner stops paying and is slashed | [`284c3c1eb502…`](https://stellar.expert/explorer/testnet/tx/284c3c1eb502ba8d9c2342c3ff3d0ae67d7d02712a9414cbbdb731891076fa31) |
| Last payout | [`c95e2df79824…`](https://stellar.expert/explorer/testnet/tx/c95e2df798240e3e4ccc575864cd94f2cedc77b6d3d3bf66fd73b534808ce052) |
| A member claims what is left | [`02b004e9285f…`](https://stellar.expert/explorer/testnet/tx/02b004e9285f5a08a3b21596173b02196b20727eea124854705d6447e127fc74) |

Result: the member who walked away lost 0.80 TUSD, each member who kept paying gained 0.27,
and the circle ended with a balance of 0. All transactions are in
[deployments/demo-latest.json](deployments/demo-latest.json). The same result came out of the
first run on 20 Dec 2026.

### Verify the deployed contracts

The contracts on testnet are built from this repository, byte for byte. CI checks this on
every push. Check it yourself with the tools in [AGENTS.md](AGENTS.md):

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

### Passkey account on testnet

A browser run on 21 Dec 2026 with Chrome's virtual passkey. The member is the smart account
[`CDWQJFLV…CDPJ`](https://stellar.expert/explorer/testnet/contract/CDWQJFLVKWGLQDK5JZNRH7T7JTBQCRNIE5LGB4JVD5ZPPZFNAMHGCDPJ)
in circle [`CDA65PWN…PJSG`](https://stellar.expert/explorer/testnet/contract/CDA65PWNFXSLYUTQM4Q2GICL5AOFSFQUUXX6WURXB2XFDZXHJUGQPJSG).
It never held XLM: every fee was sponsored.

| Step | Transaction |
|---|---|
| Create a passkey account (fee paid by OpenZeppelin Channels) | [`1deda75fa13f…`](https://stellar.expert/explorer/testnet/tx/1deda75fa13f11dc7c9196c4541cfd2fb484b9e81d628b4823d6bdfa131f0f55) |
| Claim test funds from the faucet | [`79add4738552…`](https://stellar.expert/explorer/testnet/tx/79add4738552335f7109d446871d20764ada7c001d637b73fb5bde0c5adcc787) |
| Join a circle | [`db533d4fb5b5…`](https://stellar.expert/explorer/testnet/tx/db533d4fb5b5616c5a3574acbfda176e6a3368871256fdb921ad574bc310017f) |
| Pay round 1 | [`7d10d91fd035…`](https://stellar.expert/explorer/testnet/tx/7d10d91fd0358304aafb2862cc49a8f033b51bd10db7fed809b118897547e3a5) |
| Bot 1 walks away and is slashed | [`f3ed58f0fbdb…`](https://stellar.expert/explorer/testnet/tx/f3ed58f0fbdbc912fd538ead44fb9911a8613c2fa475e5208fe8ea0c6088a2d1) |
| The passkey account receives the pot | [`26dc53ee9214…`](https://stellar.expert/explorer/testnet/tx/26dc53ee9214cd1b2478ce15e98e371e073ad30ff2f9c5ad967cc9a454f7d7a7) |
| It claims its savings back at the end | [`b49b8b568435…`](https://stellar.expert/explorer/testnet/tx/b49b8b568435d818950da1f5fb8c06e2736a9bc7ef34b543193bcb56a9563376) |

It started with 500 TUSD and ended with 500.26.

### Auto-pay on testnet

21 Dec 2026, in Chrome with a virtual passkey. Member
[`CA6J6X3F…STHD`](https://stellar.expert/explorer/testnet/contract/CA6J6X3FXV62DMTYJB2ZLLYJGT2PC433ZHCRHSQPP26F73BVS64QSTHD)
turned on auto-pay in demo circle
[`CCSDC73D…M52N`](https://stellar.expert/explorer/testnet/contract/CCSDC73DYIQPJ7V2VKF7RT6PVLV2W56TNOJDMYGNBL3NA65KBJACM52N)
and never pressed Pay. The Circle Agent
([`GCWFWE6F…IB7M`](https://stellar.expert/explorer/testnet/account/GCWFWE6FDHFIXVI6ZPQT722LUD3JRFOG62O42VLFXSWTQDT76ZZPIB7M))
paid every round, each a `contribute` call authorized by the member's own account under the
two auto-pay rules.

| Step | Transaction |
|---|---|
| Rule 1, signed with the passkey: the agent may call only `contribute` on this circle | [`b836cd264df8…`](https://stellar.expert/explorer/testnet/tx/b836cd264df81eea6215c381f6e14fe0c8f0c112c862ee380af122413fee98b6) |
| Rule 2, signed with the passkey: the agent may pay only this circle, capped | [`e274962129e0…`](https://stellar.expert/explorer/testnet/tx/e274962129e02ff7eb9051c803f83ed186b9bb59967c2dca0f50a76c2c47b82e) |
| The agent pays round 1 | [`9c738f003f91…`](https://stellar.expert/explorer/testnet/tx/9c738f003f9155b8e0c56f198008908a6308ba580e123f4a90f3e69783bd094e) |
| The agent pays round 2 | [`d668025b8e80…`](https://stellar.expert/explorer/testnet/tx/d668025b8e80c18e87a6f9b5635c07bfbd7b5336d695653675303d97745304c4) |
| The member receives the pot | [`8e7c594e89dc…`](https://stellar.expert/explorer/testnet/tx/8e7c594e89dc4670407ba3c5d61518e946745b06657884f5ea7f5c2a4e2b46d6) |
| The agent pays round 3 | [`6c0787f67a15…`](https://stellar.expert/explorer/testnet/tx/6c0787f67a151bb5e4b5b661d0b82425d7bc7dcc411917250cb218f6d2eb47ec) |
| The agent pays round 4 | [`d427b41078fb…`](https://stellar.expert/explorer/testnet/tx/d427b41078fbc8df7d90341f7f4854440e149d1c9714c7c6d4c47096edc4d9c5) |
| The member claims their savings back | [`b3349fceeda9…`](https://stellar.expert/explorer/testnet/tx/b3349fceeda9bd433597765ee6009a5075f235a7b6a8bac397ed3d9d9259fbcd) |

It ended with 500.26 TUSD, as if it had paid by hand.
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
* **Savings without a wallet, a seed phrase or fees.** Members sign up with a passkey, which
  creates an OpenZeppelin smart account on Stellar. Turn pays the testnet fees through
  OpenZeppelin's Stellar Channels, from a server function that sponsors only Turn's own
  contracts, so a member never needs XLM.
* **Auto-pay that can only pay your circle.** A passkey member can let Turn's Circle
  Agent pay their share each round. Their account, not Turn, enforces the limits: the
  agent's key may call only `contribute` on that circle and send it at most one share
  per half round, until the circle ends.
* **A stolen key can't empty your account.** `turn_guard` is a policy for
  OpenZeppelin smart accounts. It lets a limited key pay your share of your circle
  and nothing else. Auto-pay uses it today.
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
| Passkey accounts with sponsored fees: sign up, sign in on another device, get test funds, create, join, pay, receive the pot | **Working** on testnet. Tested in Chrome with a virtual passkey ([hashes below](#passkey-account-on-testnet)); not yet tried on a real phone |
| Android app (Trusted Web Activity: the web app full screen in Chrome) | **Partial:** built, signed and [released](https://github.com/avishrakshe/Turn---stellar-saving-circle-/releases/tag/android-v0.1.0); not yet installed on a real phone |
| Connecting a wallet (Stellar Wallets Kit) | **Partial:** the wallet picker works; signing with each wallet is not tested yet |
| Auto-pay: the Circle Agent pays a passkey member's share, limited on chain by `turn_guard` and a spending limit | **Working** on testnet. Tested in Chrome with a virtual passkey: the agent paid all four rounds ([hashes below](#auto-pay-on-testnet)). Checked on the open circle page; the 15-minute schedule runs only on Vercel |
| Account guard (`turn_guard`) | **Working** on testnet for auto-pay. Limiting the passkey itself with an ML-DSA key is not in the app yet |
| Quantum-safe (ML-DSA) member accounts | **Partial:** contract tests only, no app and no testnet transaction yet |
| Test money | **Mocked:** everything uses `TUSD`, a worthless test token. It is not USDC |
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
* The fee sponsor (`api/relay.ts`) holds the Channels key and the Circle Agent's key. The agent's
  key can only do what members' own accounts allow: pay their share to one circle, capped, until
  it ends. A leaked agent key could at worst make an extra capped payment into that circle.
  The sponsor never holds a key that can move money anywhere else. It pays only for new passkey accounts, the faucet, the factory, real Turn circles
  and a passkey account's changes to itself, only for requests from Turn's own site, and
  rate-limits each address. Its tests (`api/relay.test.ts`) send it everything else and check
  that it refuses.
* smart-account-kit is unaudited, and signing in on another device relies on the public
  testnet indexer and Horizon to find the account. The kit checks what they return on
  chain before trusting it.
* *Try it without a passkey* keeps a throwaway testnet key in the browser's storage. That is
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
| [app/](app) | The website (`/`) and the web app (`/app/`): React, Vite, smart-account-kit, Stellar Wallets Kit |
| [android/](android) | The Android app: a Trusted Web Activity that opens the web app |
| [api/](api) | The function that pays fees for passkey accounts and runs auto-pay |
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
