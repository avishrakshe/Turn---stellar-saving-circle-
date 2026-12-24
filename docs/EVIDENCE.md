# Evidence on testnet

Each row is a real transaction on Stellar testnet. Open any of them to check it.

## The walk-away demo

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
[deployments/demo-latest.json](../deployments/demo-latest.json). The same result came out of the
first run on 20 Dec 2026.

## Passkey account on testnet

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

## Auto-pay on testnet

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
