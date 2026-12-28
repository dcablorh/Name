# Tagnym

**Pay a name, not an address.**

Tagnym is a Stellar-based social-payment prototype. It makes an online identity the starting point for a payment, holds the transfer in a programmable escrow when ownership has not yet been established, and allows the rightful recipient to claim or the sender to recover an expired payment.

Built for [Stellar Hacks: Full Orbit 2026](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail). The product was initially developed under the working name Relayname. This is a **Testnet development prototype**, not a service for real money.

[Try the hosted Testnet preview](https://relayname-testnet.onrender.com/) · [Security model](docs/SECURITY.md) · [Full Orbit technology and verification matrix](docs/HACKATHON.md) · [Design system](web/DESIGN.md)

![Tagnym landing page](web/evidence/poster-hero-1363.webp)

## The problem

Developers, creators and internet communities often know another person by their GitHub, X or Telegram username, not by a blockchain address. Moving funds currently requires finding the right wallet, agreeing on a network, copying an address safely and confirming that an unfamiliar recipient actually controls it. Account renames, recycled handles, lost links, and irreversible misdirected transactions compound that friction.

A bare handle is not evidence of identity ownership. Tagnym separates the familiar way people identify each other from the cryptographic authority required to settle funds. In the proposed production experience, the sender identifies a recipient, the escrow binds the payment to the provider's durable account ID, and the verified owner authorizes settlement to a wallet they control. The sender can recover an expired pending payment under the contract's rules.

## Who it is for

- **Open-source maintainers and contributors:** thank contributors or pay a bounty when the maintainer knows their GitHub login rather than wallet address.
- **Online communities, creators and fans:** start a reward or tip from the identity already used in the community.
- **Freelancers and collaborators:** avoid manual wallet-address coordination for small cross-border transfers; verify the recipient before settlement.
- **Teams and payment agents:** eventually allocate narrowly scoped spending allowances, with budgets, expiry and revocation rather than handing an agent unrestricted signing authority.

## Solution and impact

The interaction is designed around three plain-language steps: **send → hold → claim**. The sender reviews the identity, exact asset, amount and deadline. An identity-bound escrow protects against claiming with the wrong proof; its state is terminal after claim or refund, and every final transfer has a verifiable on-chain receipt.

Our intended impact is fewer address-copying mistakes, lower coordination friction and safer reversible pending payments. These are product hypotheses, not measured business outcomes. The first user study should compare successful recipient setup, time to complete, mistaken-recipient attempts, and successful refunds against a conventional address-based transfer. We would measure successful tasks and actual fees, not just the number of clicks or users. No adoption, volume or financial-return figures are claimed.

## What works today

| Capability | Verified state |
|---|---|
| Responsive payment workspace | Desktop and mobile: send review/edit, simulated USDC, claim, expiry/refund, activity filters, fixture identity selection, accessibility/motion. The workspace is **simulation**. |
| Live Testnet escrow | Separate reviewed browser/API flow using freshly generated test-only accounts, a synthetic identity, and **1 native test XLM**. Confirmed hosted open and claim, with on-chain receipt verification. |
| Post-quantum contract authorization | Genuine ML-DSA-65 signatures verified by a Soroban custom contract account on Bell / Protocol 30. The attester is a contract account, not a claim that all Stellar wallets or OAuth are post-quantum. |
| Expiry and refunds | Rust host tests, direct Testnet refund receipts, separate real HTTP refund flow after ledger expiry. Early and duplicate refund denied. |
| Scoped delegated allowance | Actual Testnet grant funding, delegate allocation, remaining-budget cap, revocation, unused-fund refund and duplicate/expiry rejection. This is a custom pre-funded allowance, **not** native protocol-level delegated signatures. |
| GitHub identity verification | Provider adapter and wallet-proof tests exist; live real-recipient OAuth enrollment and OAuth-bound contract claim require the separate provider and durable attester configuration. Real X, Google and Telegram claims are not proven; existing platform choices are sandbox examples. |
| Real stablecoins, mainnet, passkeys, cross-chain, ZK | Not part of the verified release. Sandbox dollar values are simulated; observed on-chain value is native test XLM. |

## Why Stellar / Full Orbit

Full Orbit invites builders to use the capabilities introduced in 2026. We target a specific advanced capability rather than artificially integrating unrelated protocols.

- **Protocol 30 Bell / CAP-87:** native Soroban ML-DSA-65 verification. The organizer explicitly includes a quantum-resistant smart-account authorization example in its [suggested advanced ideas](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/ideas). Tagnym actually deployed its own verifier account and used it for a successful escrow claim.
- **CAP-71 V2 auth and Soroban accounts:** the real authorization preimage binds network, credential account, invocation, nonce and expiry. A modified signature fails enforce-auth simulation. Wallet/network Ed25519 authorization remains separate.
- **Soroban Rust and native Stellar Asset Contract:** real escrow balance custody, terminal settlement, exact integer stroops, checkable transfer/events and refund logic.
- **Scoped allowance:** actual pre-funding and independent delegate authorization make agent spending demonstrable without treating a generic allowance as native delegated signer-tree support. Protocol-native delegation, passkeys, muxed addresses, confidential transfers and CCTP are sensible next steps, not claims of existing integration.

Compared with social-payment products such as Handles.link and existing Stellar-based PayTag, username-based payment alone is not novel. Our differentiator is combining an identity-bound, recoverable escrow with verifiable post-quantum smart-account **authorization**, a reviewable and scoped allowance, independent recipient wallet authorization, and transparent receipts. Tagnym neither claims to be the first handle-payment product nor to inherit any other project's implementation.

## Try it: judge walkthrough

The hosted preview is currently access-controlled to prevent uncontrolled faucet and signing-service use. Use the preview credentials supplied separately by the team; the repository never contains the password. Render Free may need about a minute to wake.

1. Open the workspace and explore the **simulated** send-by-handle flow. Choose a sample platform, fill an amount, review, and create a payment. Try the wrong sample identity before the right one. Inspect status and activity; after expiry, try a refund.
2. Open **Live Testnet demo**. It should say ready and explain that its recipient is synthetic. Choose `Open Testnet escrow`, inspect the review, and confirm once. Wait for the on-chain deposit receipt. No personal wallet or real funds are involved.
3. Choose `Claim test XLM`, review and confirm once. Observe the genuine ML-DSA authorization and exact transfer receipt. Both actions are disabled after settlement. The wrong-signature and duplicate-claim checks are RPC simulations; they are not fabricated failed transactions.
4. To inspect expiry/refund, use a fresh fixture and wait for its actual expiry; the independent refund records below are available even if the hosted free-instance session has restarted. A fresh demo starts with new temporary accounts and keys.
5. Verify the historical evidence in the Security page and on Stellar Explorer. The public transaction events can be checked independently without any social login.

**Important:** entering a friend's arbitrary GitHub/X handle into the current sandbox does not transfer funds to that person. Real social ownership verification is a separate enabled integration, and only configured, verified providers should be advertised as live.

## How to run

**Requirements:** Node.js **24.24.0** or newer with native ML-DSA support, npm, and optionally Chromium/Playwright for browser QA. Rust and Stellar CLI are required only to rebuild contract WASMs; checked-in WASM and hash files are included for reproducing the Testnet demonstration.

```sh
npm run setup
npm start
# http://localhost:4173
```

`npm run setup` installs locked API and Stellar SDK dependencies and builds the browser UI. `npm start` serves both UI and API from one origin. No OAuth credentials or wallet seeds are necessary to explore the default simulation.

**Explicit local live Testnet fixture** (no mainnet funds):

```sh
HOST=127.0.0.1 ENABLE_LIVE_TESTNET_DEMO=1 ALLOW_UNAUTHENTICATED_LOCAL_TESTNET_DEMO=1 npm start
```

Open the separate live Testnet route. Review and confirm actions deliberately. The unauthenticated setting is intentionally restricted to the loopback host. Do not deploy it to a public server.

| Hosted variable | Purpose |
|---|---|
| `PORT` / `HOST` | Host-supplied port and bind address. |
| `SECURE_COOKIE=1` | Require secure session cookie on HTTPS. |
| `ENABLE_LIVE_TESTNET_DEMO=1` | Enable the bounded synthetic live fixture when the access gate is configured. |
| `PREVIEW_ACCESS_TOKEN` | Private 32+ character access token in the host environment, never committed; Basic auth username `preview`. |
| `ALLOW_UNAUTHENTICATED_LOCAL_TESTNET_DEMO=1` | Local loopback-only exception, not for deployment. |
| `SANDBOX_TTL_SECONDS` | Optional sandbox expiry for deterministic local testing. |

GitHub OAuth and real recipient flows have separate configuration and release gates. New provider credentials belong in Render's environment or another approved secret store, not a Git file. See [API guide](api/README.md), [deployment guide](docs/DEPLOYMENT.md) and [contracts guide](contracts/README.md) for the exact setup and limitations. The included `Dockerfile` pins Node and runs as an unprivileged user; `render.yaml` uses free compute and a generated preview-access token.

## Architecture

```mermaid
flowchart LR
  U[Sender] --> W[Tagnym web: review]
  R[Recipient] --> W
  W --> A[Node HTTP API]
  A --> S[Separate simulation session]
  A --> I[Provider and wallet proof boundary]
  A --> E[Soroban escrow on Stellar Testnet]
  I --> P[ML-DSA-65 contract account]
  P --> E
  E --> T[Native XLM asset contract]
  E --> V[Verified receipts and on-chain events]
  V --> W
```

- `web/`: dependency-free responsive UI; original illustration and motion system. The browser never quietly submits a live mutation when a page loads, when a review opens, or when the user cancels.
- `api/`: session isolation, exact amounts, duplicate-action protection, challenges, expiring one-time review, provider and wallet verification boundaries, bounded Testnet operations. Default server starts without sending a transaction.
- `stellar/`: Stellar SDK V2 auth, actual native test XLM operations, Testnet-only verification and receipt readback.
- `contracts/escrow/`: Rust lifecycle, identity commitment, immutable token/attester, verified settlement, expiry/refund and pre-funded delegation.
- `contracts/pq-account/`: Soroban `__check_auth` custom-account verification of ML-DSA-65 over the exact canonical authorization hash. Test keys are never user wallet keys.
- `evidence/`: checked-in contract artifact checksums, independently decoded receipt events, browser/HTTP test summaries and explicit failures/limitations. This folder contains only synthetic/public Testnet evidence, not real user identities or private keys.

## Actual on-chain evidence

Network: **Stellar Testnet Protocol 30**. Asset: native XLM Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`.

| Scenario | Actual confirmed references |
|---|---|
| Original contract deployment/escrow | Escrow `CDZSODY72ORXCBOIEJPACYKPRDSS7WXKKZFL5P6LLIA4GPPCYLGNLPMF`; ML-DSA account `CAQD2D72JJLXE5ILJ23TFFLA6ZF44BM674NBKI34YDACL4PONTCDMZDP`. [Deposit](https://stellar.expert/explorer/testnet/tx/18ea8eeb5de99e7b15fe59773d9528f0bbce8b7e62218758d1ce7059213dac66) → [claim](https://stellar.expert/explorer/testnet/tx/87e6a03ae8c5d00284934a48b99ade5b5dd24ae0bb2f2d38014bdb4f3aa55c37), 1 native test XLM each leg. |
| Actual hosted Tagnym browser | [Deposit](https://stellar.expert/explorer/testnet/tx/ce37e89cdd83cbb50311180e7408d77b66498787dab4b4b56af048b612f14a9a) → [ML-DSA claim](https://stellar.expert/explorer/testnet/tx/8ff08885e3e67c592122e1c5a5c09edb77e68fca4c02d01da2b73db9fb1b0415); escrow `CDO6OUUQROUFSMJYSLQRK4PCKI5YNDFTCDKREBLHFRF744ZZVO67FLTV`, exact 1 test XLM, 8 successful txs, 1440/390 viewport QA. |
| Actual HTTP expiry/refund | [Deposit](https://stellar.expert/explorer/testnet/tx/55bf561e6d6bce4be034c54eb00fe9627908ec0a570703d537cf287ef9933bf6) → [refund](https://stellar.expert/explorer/testnet/tx/f5e6e8f7cc9a3d8b7b36369e1f234dad42665016428e655d7e52059ea9a230a8), exactly 1 test XLM returned to temporary sender after expiry. |
| Delegate and revoke | `evidence/testnet-release-gates.json`: funded/allocated/revoked grant, early-refund and cap checks, two terminal refunds. 8 new successful transactions and 13 explicit checks; original 8 receipts also independently revalidated. |

Run `npm run evidence:verify` for the original receipts while Testnet retains them. The checked-in WASMs and `evidence/contracts/SHA256SUMS` can be checked independently. See [release gates](contracts/TESTNET-RELEASE-GATES.md), `evidence/tagnym-hosted-browser-testnet-claim.json`, `evidence/live-demo-http-refund.json`, and `evidence/verified-transfers.json` for exact ledger, test amount, account IDs and proof boundaries. Repeated runs may produce different public accounts/receipt hashes because temporary keys are discarded by design.

## Tests and quality

```sh
npm test
cargo test --manifest-path contracts/Cargo.toml --locked
```

- 36 Node automated crypto, SDK and API tests passed, including one-time review, session isolation, finite cap, exact authorization and negative proof cases. 8 Rust contract-host tests passed.
- Actual desktop/mobile browser suites exercised landing navigation/marquee/scroll, reduced motion, sample prefill, forms, review/edit, identity rejection, refund expiry, history, and a non-network injected live-UI flow. A separate real hosted browser run is recorded above. This is not a physical handset certification or external security audit.
- `npm --prefix web run test:poster`, `npm --prefix web test`, `npm --prefix web run test:live-ui` run the browser suites after installing Playwright and a compatible Chromium executable as documented in [web README](web/README.md). `npm test` also checks real static API serving and JavaScript syntax.
- Both Stellar dependency trees override axios to the exact audited 1.23.0 patch; installed dependency audit reported zero known vulnerabilities at the time of the check. An audit result is not a security certification.

For explicit repeatable live HTTP transactions using only temporary test accounts:

```sh
node api/live-testnet-smoke.mjs --testnet-only claim
node api/live-testnet-smoke.mjs --testnet-only refund
```

These commands actually use the public Stellar Testnet. They are not included in the default offline tests. The refund fixture waits for ledger expiry. Do not run them in automatic CI or against Mainnet.

## Security and roadmap

Tagnym is intentionally not a mainnet product: the temporary Testnet prototype uses in-process session/review state, no persistent private wallet data, a small bounded faucet test, exact action scope, and independent receipt verification. Restarts can lose a pre-existing temporary fixture session. The private preview access code does not prove social ownership; it only restricts the demonstration. Real provider authorization, stable account IDs and recipient wallet signatures are distinct from the preview gate.

Before any mainnet launch: independently audit contracts and auth boundaries; deploy a managed provider attester with key rotation, durable records/recovery and abuse controls; implement actual supported provider verification, passkey/wallet recovery, proper token issuer checks, secure storage, threat-model review and measured multi-device QA. Never enter a real wallet seed or send actual money to the prototype.

## Full Orbit submission

Official [details](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail), [resources](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/resources), [ideas](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/ideas) and [rules](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules) were reviewed on Dec 28, 2026. The event countdown displayed **December 29, 2026, 20:00 UTC**. Read the current countdown and rules before submitting; the rules text includes a conflicting later date but designates the countdown as authoritative. Only work completed in the submission window is scored. The repository must be public and include full source and runnable instructions; the owner approved publication with the [MIT license](LICENSE); the deployment/source scan must complete before visibility changes.

See the [judge verification matrix](docs/HACKATHON.md) for evidence mapped to working product, innovation, intended market and quality. The original application code is MIT-licensed. Original marketing illustrations and logo are project-specific; typography is self-hosted under its included SIL OFL licenses in `web/assets/fonts/`. Third-party dependencies and fonts retain their original licenses.
