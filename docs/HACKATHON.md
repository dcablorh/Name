# Tagnym — Stellar Hacks: Full Orbit

Tagnym lets a sender pay a familiar social username without having to obtain a wallet address first. A Stellar escrow holds test XLM or native test USDC until ownership of the intended social account and the recipient wallet is verified. An unclaimed payment can be recovered by its original sender after expiry.

**[Live Testnet app](https://relayname-testnet.onrender.com/#real/send) · [Cross-chain receive](https://relayname-testnet.onrender.com/#receive) · [Public source](https://github.com/dcablorh/Name) · [Independent verification](../evidence/VERIFY.md) · [Submission material](SUBMISSION.md)**

## Event requirements and scope

The [DoraHacks Details](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail), [Resources](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/resources), [Ideas](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/ideas), and [Rules](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules) were directly reviewed on December 28, 2026. The displayed deadline was December 29 at 20:00 UTC; the Rules text also contained a January 1 date but specified that the visible countdown is authoritative. The [official Rise In program](https://www.risein.com/programs/stellar-hacks-full-orbit), rechecked December 28, confirms the December 14–29 event and its open-theme/open-technology format. DoraHacks pages were inaccessible to the search tool on the subsequent check, so confirm the live countdown before submission and plan around the earlier displayed deadline.

Submission-window work, a public source repository, a working Stellar Testnet or Mainnet integration and clear reproduction instructions were among the reviewed requirements. An optional demo video can show the experience. Tagnym is deliberately Testnet-only; no real money is required.

## What is verified?

| Evidence status | Capability | How to verify |
| --- | --- | --- |
| **Actual public Testnet deposit** | A real GitHub username was resolved by the deployed app; a browser-owned wallet signed and deposited 0.1 native test XLM into the current escrow. The independent verifier checks the exact resulting payment ID, commitment, wallet signature, amount, expiry, fee and transfer/opened events. | [Confirmed transaction](https://stellar.expert/explorer/testnet/tx/0a63d4c49ede5d07dc4205ee3004a51113d2047a918b25afdc3812d2f6b34187), [browser evidence](../evidence/public-real-github-open.json). Username resolution is recorded in the browser evidence; ownership of that real recipient account and subsequent claim have not yet been independently verified. |
| **Actual Testnet USDC deposit and settlement** | The hosted USDC payment flow independently confirmed a real GitHub-directed 4 test USDC deposit on December 29; the recipient has not yet claimed. Separate fixture identity test deposited and claimed exactly 0.01 Circle test USDC using the same reviewed contract code. | [Fixture deposit](https://stellar.expert/explorer/testnet/tx/8272a6de351a826aa7640b7204b51b7a97dd4c16686a80ed95cef74f59f2f817), [fixture claim](https://stellar.expert/explorer/testnet/tx/6b268c14afd1e1be762491ce08003ceeb825fa96e14fd47fbed1589b8f2cef61), [USDC deployment receipts](../evidence/usdc-testnet-provisioned.json). |
| **Actual Testnet settlement, synthetic identity** | External-wallet signed 0.01 XLM deposit, a recipient-wallet signed claim authorized by genuine ML-DSA-65, and a separate expired sender-wallet signed refund of 0.01 XLM. | [Claim](https://stellar.expert/explorer/testnet/tx/94375d2696f471a6c8dfb01c4b4c878d92bb3b5b2ebbbecd8a0f0c9704a1d976), [refund](https://stellar.expert/explorer/testnet/tx/14951731fbe0abf022f15417566d4f348dcb14d39a9da2dc36842489a34a600e), [full evidence](../evidence/real-identity-adapter-testnet.json). These confirm smart-contract settlement, not a real social recipient's ownership proof. |
| **Actual Testnet infrastructure** | Reviewed ML-DSA account and escrow deployment, funding receipt, immutable contract configuration, precise native XLM asset and both WASM hashes. | [Attester deploy](https://stellar.expert/explorer/testnet/tx/caa12de7d95c170a2574aa3511f776a63bc432151114f9cd101b43f1562252dc), [escrow deploy](https://stellar.expert/explorer/testnet/tx/5f9b5774084ca3ec9865846775ba1fac7a30c0a6db63e91f34162de96079b3ea), [contract release gates](../contracts/TESTNET-RELEASE-GATES.md). |
| **Actual synthetic Testnet allowance flow** | Contract-funded grant, bounded delegated open, revoke and refunds. Not the native delegated signer tree. | [Release evidence](../evidence/testnet-release-gates.json). |
| **Funded outbound Testnet USDC transfers** | Three separate 1-USDC sends from a funded Stellar Testnet QA wallet reached pasted Base Sepolia, Monad Testnet and Solana Devnet addresses without connecting any destination wallet. Solana also created the recipient's USDC token account. The live receiving page passed unsigned address and fee reviews for each network. | Base: [0.947371 test USDC](../evidence/outbound-base-testnet.json) · Monad: [0.949516 test USDC](../evidence/outbound-monad-testnet.json) · Solana: [0.879535 test USDC](../evidence/outbound-solana-testnet.json). [Outbound route](OUTBOUND_RECEIVE.md). These are funded wallet-to-wallet proofs, not a complete real social-recipient claim-to-cross-chain browser test. |
| **Separate inbound funding candidate** | Older optional Circle CCTP funding from Base Sepolia, Monad Testnet, Solana Devnet and Sui Testnet into Stellar. Contract checks, fee/trustline preflights and unsigned transaction preparation where supported. | [Inbound route documentation](cctp-testnet-router.md), [Solana adapter](../stellar/CCTP-SOLANA-TESTNET.md). No funded completion of this separate inbound flow is asserted. Sui outbound remains disabled. |

Negative tests (for example tampered ML-DSA, wrong commitment, expired claim, duplicate settlement, revocation and scope limits) are simulations/unit or integration tests with expected failures, not broadcast on-chain failures. No current state, provider-ownership or real recipient claim is asserted by historical receipt verification. No Mainnet/audited production-safety claim.

## Reproduce the evidence

For a quick product walkthrough, open the [public app](https://relayname-testnet.onrender.com/#real/send), use a funded Testnet wallet, resolve a teammate's real GitHub username and review a small test XLM or test USDC deposit. The recipient must open its claim link, prove account ownership through a fresh Gist or configured OAuth method, prove wallet ownership, and separately review/sign the claim. Use your own test account or a consenting teammate; do not publish proof codes, secrets or personal claim links.

If you prefer an entirely read-only review, clone the public project and run:

```sh
npm run setup
npm run verify:testnet
npm test
```

Node 24.24+ is required. At 23:47 UTC on December 28, the independent RPC verifier passed all 14 checks. It checks actual public receipts, signatures, exact transfer amounts, current deployed contract configuration and code hashes. It outputs a readable report and JSON, submits no transactions, and needs no user wallet or API key. Use `npm run verify:testnet -- --json` for machine-readable only. Exit 0 means all checks passed; exit 1 is a discrepancy; exit 2 is missing/unavailable evidence (RPC retention is limited). See [evidence scope](../evidence/VERIFY.md). The command verifies Stellar evidence only. Independently inspect the funded destination receipts for [Base Sepolia](https://sepolia.basescan.org/tx/0xfafc75ebc9b0ffa0a668f2a5fac911f4e45a3f58aa785edcca88234931dbb59c), [Monad Testnet](https://testnet.monadexplorer.com/tx/0xb3d776526bc7e3a7bd0d48b90eb179cd85d56b9198978609783b9b6a9cc365a0), and [Solana Devnet](https://explorer.solana.com/tx/4jcwNe3jDiyAaQXk3RizNhocRkvp53URwCrCM14JVoNJgrcw3pKULRR7V7RY8EsB2p2JcmfXNNUs8JV6WjA5xh58?cluster=devnet). No further burn is needed to reproduce receipt verification.

For local frontend/API, run `npm start` and open `http://localhost:4173`. Real identity actions remain disabled without actual hosted provider/contract configuration; the local UI doesn't substitute mock balances. Interactive browser QA uses separate scripts and needs Playwright and a Chromium binary; ordinary `npm test` runs the crypto, SDK, API, static build and syntax checks. Contract tests use `cargo test --manifest-path contracts/Cargo.toml --locked` with Rust and Stellar CLI tooling specified in [contract docs](../contracts/README.md).

## Scoring alignment (evidence, not predicted scores)

| Criterion | Evidence | Remaining gate |
| --- | --- | --- |
| Working product (30 points) | Real public XLM and USDC deposits, separate actual ML-DSA settlement/refund, public app, review/receipt workflow and three funded outbound transfers. | Record a consenting real recipient completing ownership verification and claim with confirmed receipt. Verify the deployed revision corresponds to the submitted public source. |
| Innovation (25 points) | Protocol 30 native ML-DSA-65 contract-account authorization, CAP-71 V2 address-bound invocation, recoverable identity commitment and scoped contract allowance. | Pay-by-username already exists. The combination with recoverability and native post-quantum claim attestation is the differentiator, not a claim to have invented social payments or made all Stellar cryptography quantum-safe. |
| Market fit (25 points) | Targeted at open-source contributors, creator payouts, freelancers, online communities, friends and teams who know handles but not addresses. | Validate with users; no adoption, conversion, revenue or market size has been measured. Measure time from username entry to confirmed deposit, recipient completion and wrong-address avoidance against direct-address transfers. |
| Code quality (20 points) | Rust/Soroban contracts, pinned dependencies, exact integer units, one-time review and separate wallet signing, explicit recovery, public receipt verification and security docs. | Independent security audit, physical handset QA, Sui delivery and complete real social-claim-to-outbound browser testing remain incomplete. |

## Meaningful Stellar features

- **Bell / CAP-87 ML-DSA-65:** native host verification in custom Soroban account; successful claim with genuine ML-DSA-65 authorization and negative tamper tests. The service attester is a trusted predicate on verified social identity; recipient wallet ownership remains separately required.
- **CAP-71 V2:** address-bound, exactly reviewed authorization invocation; authentic signature confirmed and altered invocation rejected in tests.
- **Soroban SDK 30 / native XLM SAC:** deployed reviewed Rust contract artifacts; escrow/refund and delegated allowance are on-chain. The custom allowance is capped and revocable, not the native Protocol 27 delegated signer tree.
- **Circle CCTP:** independently confirmed funded Stellar-outbound burn-to-mint transfers to Base Sepolia, Monad Testnet and Solana Devnet. [Live receiving](https://relayname-testnet.onrender.com/#receive) supports pasted destination addresses and source-wallet authorization. The separate inbound funding candidate and full real social-claim-to-outbound journey are not claimed as verified.
- Passkeys, Smart Account Kit, fee sponsorship, muxed contract addresses (CAP-84), CAP-88 timestamp integration, x402/MPP, confidential payments/ZK, Axelar, LayerZero, oracles and RWAs are not independently demonstrated features of this submission.

## Submission checklist

- [x] Public repository and MIT license visible on GitHub on December 28; source and README include purpose, audience, run steps and live link.
- [x] Actual confirmed Testnet contract receipts, public real-username deposit, synthetic claim/refund, three funded outbound receipts and reproducible independent evidence.
- [ ] Confirm final public repository revision, matching live deployment, refreshed screenshots and health/readiness; record the final SHA.
- [ ] Verify clean-checkout install and tests against the final submitted revision; scan complete published history, asset licensing and sensitive data.
- [ ] Complete team member details, official eligibility and accepted participation; use the live DoraHacks countdown and submit only with owner/team authorization.
- [ ] Optional: show a complete real recipient claim or clearly label the existing synthetic settlement in a short demo.
