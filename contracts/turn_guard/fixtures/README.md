# Test fixtures

Contracts already deployed on Stellar testnet, downloaded on 20 Dec 2026 with
`stellar contract fetch`. Turn's tests run against them so that they cover the
code real accounts use. Turn does not build or deploy these files.

| File | Source | Testnet | SHA-256 |
|---|---|---|---|
| `oz_smart_account.wasm` | OpenZeppelin stellar-contracts v0.8.0 (MIT) | uploaded wasm, one instance per account | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| `oz_spending_limit_policy.wasm` | OpenZeppelin stellar-contracts v0.8.0 (MIT) | `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5` | `9bc17db0a804d6c82231a268c43bac1413650ea92cac0022e0d0a3b66ddc8189` |
| `oz_ed25519_verifier.wasm` | OpenZeppelin stellar-contracts 1e513890 (MIT) | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` | `60e8798db610bdaf3370d39ebda56ee1dc2c15ce1c3a9e28b528bfa24a06b477` |
| `manatee_mldsa_verifier.wasm` | Manatee Wallet (MIT, unaudited) | `CANJ3PIMAOBUEIJRQN7FZ2MHUISKQH7PDXHU4L5HLRMK6HSUSFTB6J43` | `041be009d865a6e1358c3b59d48e50348e6684d514b9e60aef4a544101c5249b` |
