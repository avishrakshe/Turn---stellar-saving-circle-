# Research notes

What each Stellar technology is, the exact API Turn uses, and the caveats found
while building. Checked against the docs and crate sources on **14 Dec 2026**;
where the docs disagreed with the original plan, the docs won and the change
is listed under "Differs from the plan".

## Versions (Protocol 30 "Bell")

Source: <https://developers.stellar.org/docs/networks/software-versions>,
<https://stellar.org/blog/developers/bell-protocol-30-upgrade-guide>

| Piece | Version | Notes |
|---|---|---|
| Network | Protocol 30 on testnet (3 Nov 2026) and mainnet (23 Nov 2026) | |
| Stellar CLI | 30.0.1 | Needed to build against SDK 30 (ML-DSA imports) |
| `soroban-sdk` | 30.0.0 | Stable on crates.io |
| `@stellar/stellar-sdk` | 17.4.0 | 17.x needed for `W…` muxed-contract strkeys (CAP-84) |
| RPC / Horizon | 30.0.1 | |
| Testnet passphrase | `Test SDF Network ; September 2015` | |

## Soroban contracts

* Building: since `soroban-sdk` 28 a plain `cargo build` for a wasm target stops
  with an error; use `stellar contract build` (CLI 30.0.0+ for SDK 30). Native
  `cargo test` is unaffected, but `turn_factory`'s tests embed the circle and
  reputation wasm, so those two have to be built first.
* Ledger time: `env.ledger().timestamp()` returns **whole seconds** (soroban-sdk
  30 `src/ledger.rs`). See "Millisecond timestamps" below.
* TTL control: `storage().persistent().extend_ttl_with_limits(key, extend_to,
  min_extension, max_extension)` and `storage().instance().extend_ttl_with_limits(...)`
  (soroban-sdk 30 `src/storage.rs`). Turn extends circle storage to
  *remaining rounds + 90-day claim window*, capped at `storage().max_ttl()`,
  and only when the extension is at least a day, so repeat calls don't pay for
  tiny bumps. Since Protocol 29 an `extend_to` past the max is clamped to the max
  instead of failing.
* Events: `#[contractevent]` structs with `#[topic]` fields, `.publish(&env)`.
* Contract-to-contract deploys: `env.deployer().with_current_contract(salt)`,
  `.deployed_address()` (address known before deploy), `.deploy_v2(wasm_hash,
  constructor_args)`.
* A contract cannot be re-entered: a circle must never call back into the
  factory while the factory is mid-call. Turn's factory therefore registers the
  circle with reputation *before* deploying it and moves the creator's
  collateral itself after the constructor runs.

## USDC through the Stellar Asset Contract (SAC)

* Circle testnet USDC issuer: `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`,
  code `USDC` (<https://developers.circle.com/stablecoins/quickstarts/transfer-usdc-stellar>).
  Faucet: <https://faucet.circle.com> (Stellar testnet supported).
* The circle contract is token-agnostic: it takes any SEP-41 token address
  (`token::TokenClient`), so the same wasm works with the USDC SAC.
* Testnet SAC contract ID: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
  (Horizon `/assets`, read 20 Dec 2026; the same read showed testnet RPC on
  protocol 30).
* Issuer flags, read the same day: `auth_required = false` (no allowlist),
  `auth_clawback_enabled = false`, **`auth_revocable = true`**. The issuer can
  therefore freeze a holder's balance, including a circle's. No contract rule
  can prevent that; it is a trust assumption of using USDC.
* Circle's testnet faucet is a web page with a captcha and has no API (official
  Stellar skill `agentic-payments`, "Testnet setup"), so an app cannot hand out
  Circle test USDC in one tap. One-tap "Get test funds" needs a Turn-issued test
  asset, which has to be labelled as such in the app and README.
* A classic `G…` account needs a trustline before it can receive either asset.

## OpenZeppelin Contracts for Stellar

Source: <https://github.com/OpenZeppelin/stellar-contracts>

* Used: `stellar-access` (`ownable`), `stellar-contract-utils` (`pausable`,
  `upgradeable`), `stellar-macros` (`#[only_owner]`, `#[when_not_paused]`).
* **Caveat:** the crates.io release v0.8.0 (20 Oct 2026) and the v0.9.0-rc.1
  tag both depend on `soroban-sdk ^28`, which cannot be mixed with SDK 30 in one
  contract. OZ `main` was bumped to soroban-sdk 30.0.0 in commit
  `a3725b841f2209cb686e7597258b71e852c928f1` ("Bump soroban-sdk to 30.0.0
  (#1021)", 14 Dec 2026). Turn pins that exact commit. It is unreleased and
  unaudited at that revision.
* **Caveat (Windows + MinGW only):** OZ crates declare `crate-type = ["lib",
  "cdylib"]`; a native test build of that cdylib exceeds the Windows DLL export
  limit. `.cargo/config.toml` passes `--exclude-all-symbols` for the
  `x86_64-pc-windows-gnu` host only.
* Where OZ is used: the factory (owner, pause of new circles and joins,
  upgrade of the factory only) and reputation (owner sets the factory).
  **Circles deliberately use none of it:** no owner, no pause of payments, no
  upgrade, so no admin path can reach the vault.

## Protocol 30 "Bell"

### Millisecond timestamps (CAP-88)
* **Differs from the plan.** CAP-88 adds millisecond close times to the *ledger
  header* (`TimePointMs`). The upgrade guide states that Soroban
  `ledger_timestamp` keeps whole-second semantics, and soroban-sdk 30 only
  exposes `timestamp()` in seconds. So Turn stores round length and grace in
  **seconds** (`round_secs`, `grace_secs`). 2-minute demo rounds work fine.
* Consequence noted in the guide: two consecutive ledgers can now share the same
  whole-second timestamp. Turn never assumes "next ledger = later second".

### Muxed contract addresses (CAP-84)
* New `SCAddress` variant: contract ID + u64 id, strkey prefix `W`.
* Use: as the `to` of a SAC `transfer`. A contract function must declare
  `MuxedAddress` (not `Address`) to accept one. Transfer events carry the id in
  `to_muxed_id`.
* **Caveat for Turn's plan:** a transfer to `W<circle, id>` credits the circle
  contract's balance but does **not** call the circle, so the contract cannot
  see which id was used. Crediting a muxed deposit to a member needs someone to
  read the event and report it. Planned design (Tier 2): an attester role may
  only assign tokens the circle holds but hasn't accounted for, to the member
  whose id matches; documented as a trust assumption.

### ML-DSA signature verification (CAP-87)
* Host functions `verify_sig_ml_dsa_44/65/87` (FIPS 204, pure variant).
* SDK: `env.crypto().ml_dsa_44_verify(&BytesN<1312>, &Bytes msg, &BytesN<2420>, &Bytes ctx)`,
  `ml_dsa_65_verify` (pk 1952 B, sig 3309 B), `ml_dsa_87_verify`. Panics if invalid.
* The host verifies with RustCrypto `ml-dsa` 0.1.1.
* Turn's contracts do **not** call these. Quantum-safe signing lives in each
  member's smart account, as Stellar's
  [quantum-readiness docs](https://developers.stellar.org/docs/build/quantum-readiness)
  recommend. (This replaces an earlier plan to put it inside `turn_circle`.)

#### Quantum-safe member accounts: design (planned, Tier 3)

Read 20 Dec 2026: the quantum-readiness pages, OpenZeppelin accounts v0.8.0, and
the [Manatee verifier](https://github.com/lightsail-network/manatee-wallet/tree/da10004dd0e0590fab69e99effe3f1b9f1904705/contracts/mldsa-verifier) source.

* **Readiness of Turn's contracts:** they authorize members only with
  `require_auth` and never check a signature themselves, so `C...` accounts with
  any signer type should work unchanged. Tests cover
  contributing and leaving with real signatures (`contracts/turn_guard/src/test.rs`);
  joining and receiving a payout that way are still to be tested.
* **Verifier:** Manatee, testnet `CANJ3PIMAOBUEIJRQN7FZ2MHUISKQH7PDXHU4L5HLRMK6HSUSFTB6J43`,
  MIT, community-maintained, **unaudited**. No storage, admin or upgrade function.
  The live wasm's hash was checked against the published one:
  `041be009d865a6e1358c3b59d48e50348e6684d514b9e60aef4a544101c5249b`.
* **Formats:** key data starts with `sha256(public_key)`; signature data is
  `public_key || signature` (5,261 bytes for ML-DSA-65); context string
  `manatee-wallet/v1`; the message is the account's `auth_digest`. The verifier
  picks the parameter set from the signature's length and ignores bytes after the
  hash, so Turn can record the parameter set there.
* **Client library:** `@noble/post-quantum` (MIT), which Stellar's example lists.

| Account rule | Scope | Needs |
|---|---|---|
| Everyday | `CallContract(circle)` + Turn guard | Passkey, only for `contribute` |
| Payments into the circle | `CallContract(token)` + Turn guard + spending-limit policy | Passkey, only to the circle, up to the limit |
| Everything else, including managing the account | `Default`, no expiry | Passkey **and** ML-DSA |
| Recovery | `CallContract(own account)` + weighted-threshold policy | ML-DSA **and** 2 of 3 guardians |

* Recovery weights: ML-DSA 10, each guardian 1, threshold 12. Guardians alone
  reach 3 and ML-DSA alone reaches 10, so neither is enough.
* **Why a guard is needed.** Account rules cover a whole contract, so a plain
  everyday rule would also allow `join`, `leave` and `claim`. The spending-limit
  policy allows a `transfer` to any address, so a stolen passkey could pay anyone up
  to the limit.
* **`contracts/turn_guard`** closes both. It is a policy that allows only listed
  functions of a circle, or only listed recipients of a token. The recipient check is
  OpenZeppelin's `recipient_guard`, which is on `main` but was not in v0.8.0.
* Each circle gets its own pair of rules, so the limit can match that circle's
  contribution.
* What a stolen passkey can still do: pay the member's own circle, up to the limit.
  Through `contribute` that only pays what the member owes. A plain transfer to the
  circle would be lost to the member, though the thief gains nothing from it.
* The client picks the rule for each action, so any leftover passkey-only
  `Default` rule is a bypass and must be removed, in a separate transaction, after
  the new rule has been tested.
* Not covered: `G...` accounts, including the one that pays fees, still sign with
  Ed25519.

* Network transaction signatures stay Ed25519; this is for in-contract checks.

## Scaffold Stellar

> **Not used in the end.** The app is plain React + Vite with the JS SDK's
> `contract.Client`, which reads each contract's interface from the network. That
> needed no generated packages for the contracts the factory deploys at runtime.

Source: <https://stellarscaffold.org/docs/cli>, <https://developers.stellar.org/docs/tools/scaffold-stellar>

* `stellar scaffold init <path> --template react` creates `contracts/`, `app/`
  and `app-lib/` (wallet, network and generated clients).
* `stellar scaffold upgrade` turns an existing Cargo workspace with
  `contracts/` into a scaffold project; Turn uses this so the contracts stay
  where they are.
* `stellar scaffold build` deploys and generates TypeScript clients per
  `scaffold.yml` (v2) or `environments.toml` (legacy).

## Prior art on Stellar

Searched the Stellar Ecosystem DB (<https://github.com/lumenloop/stellar-ecosystem-db>,
972 project files, 14 Dec 2026) for rosca, savings circle, chama, tanda, susu,
esusu, stokvel, tontine, paluwagan, arisan, "rotating", "collective/group savings":

* No project implements a rotating savings circle (ROSCA) contract.
* Closest: **Clixpesa** (Kenya; transfers, interest-bearing savings, P2P
  loans), **Beans** (non-custodial payments and savings app), and **Amero**
  (an alias mentions "DeFi Collective Savings", but the listing describes an
  exchange/card product). None does rotating pots, default protection or
  reputation-ordered payouts.

## Stellar Wallets Kit

Source: <https://stellarwalletskit.dev>, <https://github.com/creit-tech/stellar-wallets-kit>

* v3 package: `@stellar-wallets-kit/kit` (was `@creit-tech/stellar-wallets-kit`).
  **Turn uses 2.8.0** (`@creit-tech/stellar-wallets-kit`), because smart-account-kit's
  wallet adapter is written for 2.x.
* `StellarWalletsKit.init({ modules: defaultModules() })` with `defaultModules`
  from `@stellar-wallets-kit/kit/modules/utils`; `getAddress()`,
  `signTransaction(xdr, { networkPassphrase, address })`, `signAuthEntry`.
* Stellar SDK v17 uses `toXdr()`.

## Smart Account Kit (passkeys) — Tier 2

Source: <https://github.com/stellar/smart-account-kit>

* `pnpm add smart-account-kit @stellar/stellar-sdk@^17.4.0`, Node >= 22.12.
* `new SmartAccountKit({ rpcUrl, networkPassphrase, accountWasmHash,
  webauthnVerifierAddress, relayerUrl, storage: new IndexedDBStorage() })`;
  `kit.createWallet(appName, userName, { autoSubmit: true })`,
  `kit.connectWallet({ prompt: true })`.
* New wallets: stellar-accounts v0.8.0 account wasm
  `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`; testnet
  verifier and policy IDs in the repo's `docs/deployments-stellar-accounts-0.8-2026-10-25.md`
  and `demo/.env.example`.
* Context rules (`Default`, `CallContract(address)`, ...) + policies
  (threshold, weighted threshold, **spending limit**) — the basis of Turn's
  auto-pay rule scoped to one circle.
* Signers: passkeys (secp256r1 WebAuthn verifier), Ed25519, `Delegated(G…)`.
* **Caveat:** "Unaudited integration software" (SDK, demo, relayer proxy);
  the deployer keypair is public and shared — never fund it.
* The kit's `StellarWalletsKitAdapter` wants `@creit-tech/stellar-wallets-kit`
  2.x, not the v3 package.

Testnet addresses (from the kit's `docs/deployments-stellar-accounts-0.8-2026-10-25.md`
and `demo/.env.example`, read 20 Dec 2026):

| Piece | Testnet value |
|---|---|
| Smart account wasm (v0.8.0) | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| WebAuthn (passkey) verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| Ed25519 verifier | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |
| Spending-limit policy (v0.8.0) | `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5` |
| Fee-sponsoring relayer proxy (SDF demo) | `https://smart-account-relayer-proxy.sdf-ecosystem.workers.dev` |

* Keep the existing verifiers: a verifier address is part of each signer's
  identity, so a new one would not match existing passkeys.
* The relayer proxy is SDF's shared demo service with no uptime promise. It needs
  no key in the browser, unlike calling the Channels API directly.
## OpenZeppelin Relayer / Stellar Channels — Tier 2

Source: <https://developers.stellar.org/docs/tools/openzeppelin-relayer>,
<https://docs.openzeppelin.com/relayer/guides/stellar-channels-guide>

* Managed testnet service: `https://channels.openzeppelin.com/testnet`, API key
  from `https://channels.openzeppelin.com/testnet/gen`.
* Server-side client: `new ChannelsClient({ baseUrl, apiKey })` from
  `@openzeppelin/relayer-plugin-channels`. The key is a secret: it belongs in
  a server function env var, never in the browser bundle.

## Still to research (later tiers)

Delegated auth (Protocol 27), SEP-24 test anchor, Reflector oracle, Stellar
Registry, RPC `getEvents`, CCTP, Blend.
