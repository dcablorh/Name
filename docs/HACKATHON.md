# Full Orbit integration blueprint

The official [Rise In event brief](https://www.risein.com/programs/stellar-hacks-full-orbit) describes an open-theme hackathon, December 14–29, 2026, highlighting 2026 releases rather than mandating a single technology. Direct DoraHacks rules and exact submission time still require confirmation before submission. The product should privilege working code and demonstrable on-chain behavior rather than a large roadmap.

## Technology selection

| 2026 capability or foundation | Product role | Evidence required before claiming integration |
|---|---|---|
| Bell / CAP-87: ML-DSA-65 | A cryptographically stronger owner/approver; authorize an actual payment or identity binding using a Soroban contract account | Compile SDK 30 WASM, deploy to Testnet, submit valid signature, reject wrong key/context/altered payload; record transaction IDs |
| Smart Account Kit / WebAuthn | Onboard walletless recipients via passkey and sponsor fee | Real browser create + authorize + reconnect passkey on Testnet. Never use a real user credential in fixtures |
| Delegated authorization | Agent or organization payment permissions scoped by token, amount, destination and expiry; revoke immediately | Show exact authorized action succeeds and exceeding scope/cap/expiry or revoked action fails on-chain. A custom allowance is not automatically the protocol-level delegation primitive |
| Soroban escrow + Stellar asset contracts (USDC/XLM) | Deposit, verified claim, expiration recovery | Actual test token deposit; wrong claim fails; correct claimant receives; duplicate fails; expired sender refund; balances reconcile |
| Bell / CAP-84 muxed contract address | Optional per-payment identifiers on compatible SAC transfers | Demonstrate W-address accepted by relevant contract transfer; correlate events; do not claim ordinary internal IDs are muxed addresses |
| CAP-88 subsecond ledger timestamps | Receipt event ordering and reconciliation | Read actual ledger time fields; never infer confirmation from a client timer |
| x402 / MPP | Future paid resolution/verification API, not a replacement for payment user approval | Real HTTP 402 payment challenge + signed payment + facilitator settlement + authorized response; cap/rate limit/replay protection |
| Confidential Tokens / Stellar Private Payments preview; Noir / RISC Zero | Later selective-disclosure ownership verification or private payout, only if trust and data boundaries are explicit | Valid ZK proof on contract and rejected forged/replayed proof; no plain hash-as-private-identity claim |
| Circle CCTP / Axelar / LayerZero | Later cross-chain stablecoin settlement | Actual test network bridge receipts and failure/recovery handling |
| OpenZeppelin contracts, Stellar Scaffold, Registry, Wallets Kit | Established development/account/wallet primitives | Integrate and verify one appropriate component; if using plain SDK code, don't advertise an unrelated kit |
| New stablecoins, oracles, RWA, DeFi | Not essential to the first social payment product | Defer until a real user need; avoid tokenized asset or yield claims |

### Priority
1. Escrow + genuine owner verification and claim, no real funds.
2. Real ML-DSA-65 contract authorization.
3. Passkey smart account and scoped agent authority.
4. Optional protocol-native transaction routing/reconciliation.
5. Stretch: privacy and agent paid API. Cross-chain is not necessary for the MVP.

### Demo storyboard
Use synthetic accounts and test tokens only, with evidence linked to the exact deployment:
1. Sender finds a GitHub identity that has not linked a wallet.
2. Review token issuer, network, amount, claim window and destination identity before signing.
3. Deposit test USDC into escrow; show confirmed transaction receipt.
4. Recipient proves ownership and binds a wallet. Correct proof claims once; a wrong identity or replay fails.
5. Reclaim an expired payment in a separate fixture.
6. Submit a real ML-DSA-65-authorized contract action; modify the payload and demonstrate failure.
7. Show cap/expiry/revocation for a delegated authority, if actually integrated.

### Submission readiness checklist
- Public repo with reproducible install/run/build/test commands; no passwords, OAuth secrets, wallet seeds, proprietary assets or private user data.
- Clear distinction between sandbox, local cryptography, local contract-host tests and on-chain tests.
- Testnet contract addresses, transaction hashes, network and specific asset IDs; no invented receipts.
- Live demo URL, desktop/mobile QA, short video if time permits, architecture and transparent limitations.
- Verify rules, deadline and team's eligibility on DoraHacks before public submission.

## Current evidence ledger — 2026-12-28

| Feature | Actual implementation status |
|---|---|
| CAP-87, ML-DSA-65 contract account | Built, local host tests and **confirmed Testnet claim**. |
| CAP-71 V2 address-bound auth preimage | Real SDK encoding/signing and rejection tests; used for confirmed ML-DSA claim. Native delegated signer tree not implemented. |
| Escrow | Rust contract, 6 local SAC lifecycle tests, real native-test-XLM deposit and claim; expiry/refund and pre-funded grant tests are local host only. |
| Identity proof | Fixture sender/recipient in Testnet demonstration; separate GitHub OAuth + wallet-signature adapter with mock provider tests. No real GitHub login or link verified. |
| Transaction preparation | Actual read-only RPC checked expected contract configuration and produced unsigned Testnet envelope; no additional transaction submitted. |
| Web | User review workspace and explicit sandbox, distinct read-only historical evidence. |
| Passkeys, x402, ZK, CCTP, CAP-84 | Not integrated; do not list them as working features in the submission. |

See repository README and evidence directory for exact hashes, contract IDs,
amounts, build and verification commands. The signature rejection is an
enforce-auth RPC simulation, not a published failing transaction; fresh duplicate
simulation returned the contract's NotPending error. 
