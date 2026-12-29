# Tagnym — submission material

This is draft material for the team's review and submission, not a submitted entry. No private recipient data, claim link, wallet seed or real funds are needed.

## Project

**Name:** Tagnym

**One-line pitch:** Pay by the names you know: Stellar escrow holds a payment to a verified social username until its owner claims it, with an expiry-based refund for the sender.

**Problem:** People often know a developer's username, a creator's handle or a friend's online name but not their blockchain address. Asking for an address creates friction, and mistyped addresses or wrong networks can cause irreversible errors. Posting a payment link by itself doesn't prove who should receive the money.

**Solution:** Tagnym resolves a stable social-account identity, creates a time-limited payment commitment, and holds native test XLM or Circle-issued test USDC in separate Stellar Soroban escrows. The recipient opens the shareable link, proves they own the intended social account and signs with their own wallet. A genuine post-quantum account authorizes the claim; the original sender can recover an expired, unclaimed payment. The app shows independently verifiable transaction receipts.

**Target users:** Open-source contributors and maintainers, freelancers, creators, online communities, collaborators and friends paying someone they already know by username. Intended benefits are simpler payment setup, fewer wallet-address mistakes and transparent escrow status. These are product hypotheses; usage, revenue, conversion and adoption numbers have not been measured.

**Innovation:** Social-name payments are not new. Tagnym combines stable-account binding, a recoverable time-limited escrow, and native Stellar Protocol 30 ML-DSA-65 contract-account verification. CAP-71 V2 authorization binds the exact claim invocation. A separately tested on-chain allowance supports capped delegated payment creation and revocation. The service identity attester remains a trust boundary, and recipient wallet authorization is separate. Neither all-network quantum safety nor mainnet readiness is claimed.

**Hackathon fit:** Stellar Hacks: Full Orbit is open-theme. Tagnym uses Bell/Protocol 30 post-quantum signatures and actual Soroban escrow/delegation rather than only mock blockchain calls. Circle CCTP now forwards native test USDC from Stellar to pasted Base Sepolia, Monad Testnet and Solana Devnet addresses without connecting the destination wallet. All three funded transfers and their destination receipts were independently verified. The live Stellar-native USDC deposit is verified; its real social recipient has not claimed.

## Links

- Live Testnet application: https://relayname-testnet.onrender.com/#real/send
- Cross-chain receiving: https://relayname-testnet.onrender.com/#receive
- Public open-source repository: https://github.com/dcablorh/Name
- License: MIT
- [Judge quickstart and feature evidence](HACKATHON.md)
- [Independent verification command](../evidence/VERIFY.md)
- [Security notes](SECURITY.md)

## Actual public on-chain proof

| Demonstration | Evidence |
| --- | --- |
| Hosted real GitHub username resolution + actual browser-wallet signed 0.1 test XLM deposit | [Confirmed Testnet transaction](https://stellar.expert/explorer/testnet/tx/0a63d4c49ede5d07dc4205ee3004a51113d2047a918b25afdc3812d2f6b34187). Recorded real username resolution is application evidence; successful real recipient ownership/claim is not yet independently verified. |
| Genuine ML-DSA-65 recipient-wallet claim (temporary Testnet accounts, synthetic identity) | [Confirmed Testnet transaction](https://stellar.expert/explorer/testnet/tx/94375d2696f471a6c8dfb01c4b4c878d92bb3b5b2ebbbecd8a0f0c9704a1d976) |
| Expiry/refund (temporary Testnet account, synthetic identity) | [Confirmed Testnet transaction](https://stellar.expert/explorer/testnet/tx/14951731fbe0abf022f15417566d4f348dcb14d39a9da2dc36842489a34a600e) |
| Reviewed contract deployment | [ML-DSA attester](https://stellar.expert/explorer/testnet/tx/caa12de7d95c170a2574aa3511f776a63bc432151114f9cd101b43f1562252dc) · [Escrow](https://stellar.expert/explorer/testnet/tx/5f9b5774084ca3ec9865846775ba1fac7a30c0a6db63e91f34162de96079b3ea) |

| Stellar → Base Sepolia (1 USDC gross) | [0.947371 native test USDC received](../evidence/outbound-base-testnet.json) |
| Stellar → Monad Testnet (1 USDC gross) | [0.949516 native test USDC received](../evidence/outbound-monad-testnet.json) |
| Stellar → Solana Devnet (1 USDC gross; new ATA) | [0.879535 native test USDC received](../evidence/outbound-solana-testnet.json) |

Current escrow: `CAPHFHFRLB3YZGX7P52NCCJOEUWRL5ACTFJATMIV2LBUUGL3EMUSSPBX`

Current ML-DSA account: `CALRKM772Z2DDGMJJMAXXYJ2CEYHFRCS2VE4RTSYRC5WNXU7LJ5DKPZO`

Independent `npm run verify:testnet` checked all 14 categories successfully on December 28 at 23:47 UTC. Historical receipt availability depends on the official RPC retention window. The verifier performs read-only checks, not payments. The fresh submitted version must be rerun against these verification steps.

## Run/test

Node.js 24.24+:

```sh
npm run setup
npm test
npm run verify:testnet
npm start
```

Open http://localhost:4173. Real provider/contract configuration is separately required for actual transfers. Use the hosted Testnet app for testing real GitHub resolution. For contracts, use Rust and the Stellar tooling described by [contracts README](../contracts/README.md), then run:

```sh
cargo test --manifest-path contracts/Cargo.toml --locked
```

Known limitations: actual real recipient social ownership and claim are not yet independently evidenced; physical-handset coverage, full social-claim-to-cross-chain browser settlement, USDC recipient claim and refund coverage and independent security review remain incomplete. Three outbound routes have funded transfer evidence and live browser unsigned reviews. Tests use no Mainnet tokens.

## Optional demo outline (about 90 seconds)

| Time | On screen |
| --- | --- |
| 0–12s | Problem: a teammate's GitHub username is familiar, their wallet address is not. Show app home and Testnet disclosure. |
| 12–35s | Live browser: resolve an actual controlled or consenting username and review 0.1 test XLM. Show exact amount, expiry, fees and user signature. |
| 35–50s | Show actual confirmed deposit in explorer and copy/share flow without revealing a private claim link or personal data in the recording. |
| 50–65s | Recipient proof screen, wallet ownership and claim review. If a consenting real recipient actually completes a claim, show its receipt; otherwise label this as the intended flow and show the independently confirmed synthetic claim separately. |
| 65–80s | Show verified contract deployment, Protocol 30 ML-DSA claim and sender refund receipt. |
| 80–90s | Show public source, readable proof command and current limitations. |

## Team fields (owner to supply/verify)

- Team name and member names:
- Each member's role, contact and participant registration:
- Final repository commit SHA and deployment link:
- Demo video URL (optional):
- Eligibility confirmation, required submission fields and final DoraHacks countdown:

Check [official event detail](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail), [rules](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules) and [official Rise In listing](https://www.risein.com/programs/stellar-hacks-full-orbit). The event was dated December 14–29. Confirm the live cutoff and all requirements before the team submits.
