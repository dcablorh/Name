# Testnet contract release gates — verified 2026-12-28

This evidence is independent of the earlier deployment/claim demo and the hosted browser path. It verifies the currently deployed immutable Protocol 30 escrow (`CDZSODY72ORXCBOIEJPACYKPRDSS7WXKKZFL5P6LLIA4GPPCYLGNLPMF`) against the official testnet RPC `https://soroban-testnet.stellar.org`.

## Results

- Existing deployment: all **8 original transaction hashes** independently re-queried SUCCESS; escrow constructor `config()` matched the earlier ML-DSA attester and native XLM SAC. Original open/claim events were independently checked for the exact original payment ID and one 1.0000000 test XLM transfer each, out of sender into escrow, then out of escrow into intended recipient.
- Fresh integration verification: **8 SUCCESS receipts**, including funding two temporary test-only accounts and six explicit escrow operations; **13 checks passed**. Deposited 0.06 XLM in total; all 0.06 XLM returned to the owner (excluding fees; all assets are test XLM, not USDC or real money).
- Local Rust host suite: `cargo test --workspace --locked --offline`, **8 passed**, 0 failed.

| Verified live operation | Test XLM / result | Transaction hash |
|---|---:|---|
| Direct escrow funding | 0.01 | `93dae14bae48e9d4bc069c09ee226b8055ba56061f53ed23fa23b7cf77e7fde0` |
| Bounded grant pre-funding | 0.05 | `566b2e6499f29ee6194a5228ded1aa82553293ccd9957c5a34f554dad068ee43` |
| Delegate allocation | 0.02 of 0.05 | `5aa7e6c9267291ebeacc15598baa2f46e955419207f869fa5d7a15461aa1abb3` |
| Owner revocation and return of unused budget | 0.03 | `9d586d4a163176f1761c54266bd75dc9b2b6111c13c322c2af4d502055b8cd7c` |
| Direct refund after expiry | 0.01, state `Refunded` | `173718df33dd202c4edd76a5c80f9aa86cc6119ad83b4d61ee43ec8b0a33eac9` |
| Delegated payment refund after expiry | 0.02, state `Refunded` | `f2eb25a86db8b60757b6ef6b485b834646e0f64c7a15348997ebc8c182134166` |

The checks also assert actual token transfer events and exact recipient/amount, on-chain payment and grant reads, and explicit rejection of early refund (#8), over-budget delegate (#10), revoked delegate (#9), expired claim (#7), and repeat refund (#5, both records). These negative assertions were RPC simulations of the contract state (not submitted rejected transactions, not proof of live OAuth). Genuine ML-DSA successful claim and signature-tampering rejection are covered separately in `../evidence/testnet-contract-proof.json` (the tampering and replay refusals were simulated, not submitted). All public transaction proof and test metadata for this second run is stored in `../evidence/testnet-release-gates.json`.

Reproduce with existing Node 24 and pinned SDK:

```sh
npm --prefix stellar ci --ignore-scripts
node stellar/testnet-release-gates.mjs --testnet-only
```

This creates two fresh Friendbot accounts, executes explicitly testnet-only fixture transactions, and overwrites the release-gate evidence file with the new run. Do not rerun automatically after an ambiguous timeout: inspect the last transaction hash first. It accepts no user wallet or private keys, persists only public receipts, and cannot submit to Mainnet. The Rust source and deployed WASM artifacts were not changed for these tests.

## Remaining release gates

- This exact escrow's attester is an immutable PQ account deployed with a temporary test key, discarded after the claim demonstration. An independent user's **live identity claim requires a fresh verified deployment configured with an authorized attester**; no new browser-facing self-asserted identity should be accepted as equivalent to OAuth ownership. The public contract can still accept payments and refund them after expiry, and its delegated grant paths do not rely on the attester. For public testing, disclose the fixed escrow's claim limitation and use temporary test balances only.
- Native test XLM is the configured asset. USDC-specific trustlines and transfers must be tested against a separate escrow configured with the intended SAC/issuer; don't label native test XLM as USDC.
- No long-term PQ signer recovery, attester rotation, mainnet deployment, production OAuth, ZK privacy, CAP-84 routing, or CAP-71 native delegate signatures are implied. The pre-funded grant is an application-level allowance. No wallet extension/device coverage is asserted by this script.
