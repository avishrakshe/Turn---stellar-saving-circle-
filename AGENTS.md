# Working on Turn

Turn is a savings circle (ROSCA) on Stellar **testnet**. Read
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the money moves and
[docs/RESEARCH.md](docs/RESEARCH.md) for the Stellar APIs and versions in use.

## Layout

| Path | What it is |
|---|---|
| `contracts/turn_circle` | One circle's money and rules. No admin, no upgrade |
| `contracts/turn_factory` | Deploys circles. Embeds the circle and reputation wasm |
| `contracts/turn_reputation` | Turn score per address |
| `contracts/turn_guard` | Smart-account policy that limits a member's everyday key |
| `contracts/turn_faucet` | Gives out the worthless test token. Admin of that token only |
| `app/` | The website (`index.html`, `/`) and the web app (`app/index.html`, `/app/`). React, Vite. Reads contract IDs from `deployments/testnet.json` |
| `android/` | Android app: a Trusted Web Activity that opens `/app/` in Chrome. The site's `/.well-known/assetlinks.json` must list its signing key |
| `api/` | `relay.ts`: pays testnet fees for passkey accounts through OpenZeppelin Channels, and is the Circle Agent that runs auto-pay. A Vercel function; `npm run dev` and `preview` in `app/` serve it too |
| `scripts/` | Testnet deploy and demo (TypeScript) |
| `deployments/` | Public contract IDs and transaction hashes |
| `video/` | Source of the demo video. Render it again after changing screens it shows |

## Tools

Rust 1.100.0 with the `wasm32v1-none` target, Stellar CLI 30.0.1, Node 22.12 or later.

## Build and test

Build order matters: the factory and the tests embed the circle and reputation wasm.

```sh
stellar contract build --package turn-circle
stellar contract build --package turn-reputation
stellar contract build --package turn-factory
stellar contract build --package turn-guard
stellar contract build --package turn-faucet
cargo test --workspace --locked
npm ci --prefix scripts && npm run typecheck --prefix scripts
npm ci --prefix api && npm run typecheck --prefix api && npm test --prefix api
npm ci --prefix app && npm run build --prefix app
# Android (JDK 17, Android SDK). Set TURN_SIGNING_PROPERTIES to sign a release.
cd android && ./gradlew assembleRelease
```

Use `stellar contract build`, not `cargo build`, for wasm: soroban-sdk 28 and
later refuses a plain cargo wasm build. After changing the circle or reputation
contract, rebuild its wasm before running the factory or guard tests, or they
test the old code.

## Testnet

```sh
npm run deploy:testnet   # deploys Turn, writes deployments/testnet.json
npm run demo             # runs a full circle where one member walks away
```

Keys are generated on first use in `.stellar/` (gitignored) and funded by
friendbot. `.env.example` lists the optional overrides.

## Rules

* **Testnet only.** The scripts hard-code testnet. Do not add a mainnet option.
* **Never commit secrets:** `.env`, `.stellar/`, secret keys, seed phrases, the
  `CHANNELS_API_KEY`, `CIRCLE_AGENT_SECRET`, `CRON_SECRET`. They are read only by
  `api/`, never by the app.
* **The fee sponsor pays only for Turn.** `api/relay.ts` accepts new passkey accounts,
  the faucet, the factory, real circles (checked with the factory) and changes to a
  passkey account's own rules. Widen it only with a reason, and keep the refusal tests
  (`api/relay.test.ts`).
* **The Circle Agent signs only `contribute`.** Its key gets power only from the two
  rules a member adds (`turn_guard` plus a spending limit, one circle). Never give the
  agent's signature to any other call.
* **Every contract rule gets a test.** Tests must run under the network's resource
  limits, so do not call `reset_unlimited()` in factory or guard tests.
* **No way to withdraw a circle's money outside its rules,** for anyone,
  including the deployer. Pausing may only stop new circles and joins.
* **Contracts authorize with `require_auth` only.** Signature checks belong in the
  member's account, so that passkeys and ML-DSA keys keep working.
* **Never claim what doesn't run.** Label anything mocked or unfinished in the README.
* Conventional commit messages. Never force-push `main`.
