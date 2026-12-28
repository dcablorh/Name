# Tagnym

**Send money to the people you know, using the names you already know.**

Tagnym is a payment app built on Stellar. Instead of asking someone for a long wallet address, you start with their online username. Funds can then wait in a smart contract until the right person proves that the account belongs to them and claims the payment. If the recipient does not claim before the deadline, the sender can recover the funds.

[Open Tagnym on Stellar Testnet](https://relayname-testnet.onrender.com/) · [Full Orbit technical guide](docs/HACKATHON.md) · [Security](docs/SECURITY.md)

![Tagnym landing page](web/evidence/poster-hero-1363.webp)

## The problem

Sending money online should be simple. But when you want to pay a GitHub contributor, a creator, a friend or a community member, you often know their social username rather than their wallet address.

You have to ask for an address, check the network, copy it without mistakes and trust that it belongs to the right person. If the recipient has not created a wallet yet, you may not be able to pay them at all. Crypto transfers can also be difficult to recover when you make a mistake.

## Our solution

Tagnym aims to make a username the starting point for a payment, not the final proof of ownership.

1. **Choose a name.** Select a supported social platform, enter the recipient's username and review the amount.
2. **Send test XLM.** A Stellar smart contract holds the payment, together with an identity commitment and a deadline.
3. **Claim it.** The recipient proves that they control the same social account and authorizes settlement to their own Testnet wallet.
4. **Recover it if needed.** If the claim window ends, the sender can request a refund under the contract's rules.

Every successful on-chain action produces a transaction receipt. A verified social account and the recipient's wallet signature are separate checks. A typed username alone is never enough to claim a payment.

## Who Tagnym is for

- **Friends and families** who know each other by their social names.
- **Open-source developers** who want to reward GitHub contributors without exchanging wallet addresses first.
- **Creators and communities** who want to pay members, run rewards or receive tips more easily.
- **Freelancers and online teams** who need a simple way to start a payment and track whether it has been claimed.

The intended impact is fewer address-copying mistakes, less time spent coordinating payments and a simpler path for first-time crypto users. We will measure payment completion time, incorrect-recipient attempts, successful claims and refunds against a normal wallet-address transfer. We have not yet measured adoption or business outcomes.

## What is working

All confirmed blockchain operations below used **native test XLM on Stellar Testnet**. No real money was used. The contract and wallet-signed payment operations have been verified on-chain. The new website uses these Testnet operations with real identity verification; provider readiness is shown in the app, and unavailable providers cannot send.

| Feature | Status |
| --- | --- |
| On-chain escrow | Confirmed deposit, claim and refund transactions on Stellar Testnet. |
| Post-quantum authorization | Real Soroban smart account verifying ML-DSA-65 signatures on Protocol 30. |
| Payment safety | Reviews, expiry rules, duplicate-claim rejection, wrong-signature rejection and sender refunds tested. |
| Scoped spending | An on-chain prepaid allowance, cap, delegate allocation, revocation and refund all verified on Testnet. |
| Website | Responsive Tagnym site, original stickers and artwork, accessible animations and real Testnet review/receipt UI. |
| GitHub account | Resolves a real GitHub username to its stable account ID. Claim with a fresh Gist ownership proof, or configured GitHub OAuth, plus a wallet signature. Final hosted recipient verification is pending. |
| X, Telegram, TikTok | Official verification code is implemented. X requires approved API access; Telegram/TikTok require approved login credentials and a durable recipient directory. They remain disabled until configured and verified. |

The judging-facing app has no simulated balance or payment mode. All successful payments use Stellar Testnet. Local test harnesses are separate from the deployed app.

## Why Stellar?

Stellar lets us keep the payment rules on a smart contract rather than depend on a central spreadsheet or a payment message. We use Soroban, Rust and Stellar's native XLM asset contract to hold and settle Testnet funds. The amount, recipient, expiry and final state can be independently checked.

Our innovation is not just paying a username. Other social-payment ideas exist. Tagnym combines this interaction with a recoverable escrow, durable identity checks, recipient wallet authorization and **post-quantum smart-account authorization**. Protocol 30 introduced native ML-DSA verification, and we have deployed and exercised that feature rather than simply listing it as future work.

### Full Orbit features used

- **Protocol 30 (Bell / CAP-87):** ML-DSA-65 signature verification inside a custom Soroban contract account.
- **Address-bound V2 authorization:** the authorization is tied to the exact network, account, invocation, nonce and expiry.
- **Soroban and native Stellar Asset Contract:** actual XLM escrow, settlement, expiry, refund and public transaction events.
- **Scoped spending:** tested on-chain, pre-funded delegate allowances with an amount cap and revocation. This is our own allowance implementation, not a claim of native protocol delegated signer trees.

Passkeys, native delegated signatures, cross-chain stablecoin transfers, x402 and zero-knowledge proofs are possible future extensions. They are not claimed as working today. Tagnym does not claim that the entire Stellar network or a normal social login is quantum-resistant.

## Verify our Testnet transactions

The transactions below are real and independently viewable on Stellar Testnet. They used temporary accounts and synthetic identities, never personal bank funds or wallet keys.

- **Hosted website deposit:** [1 test XLM into escrow](https://stellar.expert/explorer/testnet/tx/ce37e89cdd83cbb50311180e7408d77b66498787dab4b4b56af048b612f14a9a).
- **Hosted website claim:** [1 test XLM claimed with genuine ML-DSA-65 authorisation](https://stellar.expert/explorer/testnet/tx/8ff08885e3e67c592122e1c5a5c09edb77e68fca4c02d01da2b73db9fb1b0415).
- **Wallet-signed Testnet route:** [deposit](https://stellar.expert/explorer/testnet/tx/09809ef9af415bfce5bbcd7d1388567f367eeace87936212d98883b3ea879aa7), [ML-DSA claim](https://stellar.expert/explorer/testnet/tx/94375d2696f471a6c8dfb01c4b4c878d92bb3b5b2ebbbecd8a0f0c9704a1d976), and [separate sender refund](https://stellar.expert/explorer/testnet/tx/14951731fbe0abf022f15417566d4f348dcb14d39a9da2dc36842489a34a600e). These used temporary test wallets and a test identity, not a live social login.
- **Expiry recovery:** [deposit](https://stellar.expert/explorer/testnet/tx/55bf561e6d6bce4be034c54eb00fe9627908ec0a570703d537cf287ef9933bf6) and [refund after expiry](https://stellar.expert/explorer/testnet/tx/f5e6e8f7cc9a3d8b7b36369e1f234dad42665016428e655d7e52059ea9a230a8).
- **Original deployed escrow:** `CDZSODY72ORXCBOIEJPACYKPRDSS7WXKKZFL5P6LLIA4GPPCYLGNLPMF`.
- **Original deployed ML-DSA account:** `CAQD2D72JJLXE5ILJ23TFFLA6ZF44BM674NBKI34YDACL4PONTCDMZDP`.
- **Native test XLM asset contract:** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`.

`evidence/tagnym-hosted-browser-testnet-claim.json`, `evidence/live-demo-http-refund.json` and `evidence/testnet-release-gates.json` contain the exact receipts, contract addresses, ledger numbers and test results. Wrong-signature and duplicate-claim negatives are explicitly recorded as RPC simulations; positive settlements are confirmed transactions. No transaction hashes are invented.

## How to run

Requires Node.js 24.24 or newer and npm. Rust and Stellar CLI 30+ are needed only for rebuilding the Rust contracts.

```sh
npm run setup
npm start
```

Open `http://localhost:4173`. The production-shaped web host uses a single Node API and frontend on the same HTTPS origin. The installed provider connections and the live Testnet capabilities are controlled by explicit environment settings. Never enter a real seed phrase. A real social-account claim requires a configured Testnet escrow and attester. GitHub Gist verification works without OAuth credentials; the other providers require their official credentials. See [real identity setup](api/REAL_IDENTITY_CANDIDATE.md).

The hosted app may require a private access code during release verification. The Render free instance may take a minute to wake. See [deployment setup](docs/DEPLOYMENT.md), [API guide](api/README.md) and [contracts](contracts/README.md). No access token, provider secret or wallet key is stored in this repository.

### Test the code

```sh
npm test
cargo test --manifest-path contracts/Cargo.toml --locked
```

The verified baseline passed Node, Rust and desktop/mobile browser checks. The real payment release adds 52 API tests, 22 Stellar adapter tests and wallet review browser checks. A real hosted browser transaction was also verified at 1440px and 390px, with no page script errors. The latest code may add further tests; the [Full Orbit verification guide](docs/HACKATHON.md) explains the evidence boundaries. Use `npm --prefix web run test:poster`, `npm --prefix web test`, and `npm --prefix web run test:live-ui` with Playwright/Chromium for visual and state regression tests; explicit live Testnet tests are kept separate to avoid unexpected transactions.

## How it is built

| Part | Purpose |
| --- | --- |
| Web | Responsive Tagnym interface, payment review, identity/wallet step, receipt and recovery UX. |
| Node API | Verified provider-account identity and one-time review, validation, rate limits, prepared transaction authorization and receipt status. |
| Stellar SDK | Exact Testnet transaction preparation, signing boundaries and receipt verification. |
| Rust / Soroban | Escrow contract and ML-DSA signature-verifying contract account. |
| Evidence | Public Testnet hashes, WASM checksums, browser and API verification records. |

## Full Orbit judging

We built Tagnym for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail). Our focus is a working product first, innovation through an actual Protocol 30 smart account, a clear market of people who pay others online, and maintainable code other developers can run and verify. The official scoring is working product (30%), innovation (25%), market fit (25%) and code quality (20%). [Read the verification matrix](docs/HACKATHON.md).

Tagnym is a Testnet project, not a mainnet payment service or an independently audited wallet. Real social-provider onboarding, operational key recovery, compliance and production security need further verification before real-money use. The repository is under the [MIT license](LICENSE). Third-party fonts and libraries retain their own licenses; font license files are included with the self-hosted assets.
