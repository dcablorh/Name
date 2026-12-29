# Tagnym

**Pay people by the names you know.**

Tagnym makes sending money as easy as knowing someone's online username. Send test XLM or USDC to a GitHub name, share a payment link, and let the owner claim it into their own Stellar wallet. Move claimed test USDC from Stellar to a pasted receiving address on Base, Monad or Solana.

[**Try Tagnym →**](https://relayname-testnet.onrender.com/#real/send) · [Cross-chain receive](https://relayname-testnet.onrender.com/#receive) · [Source code](https://github.com/dcablorh/Name) · [Stellar Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail)

![Tagnym](web/evidence/poster-hero-1363.webp)

## Why we built it

You know your friend's name, a creator's handle or a developer's GitHub username. You probably don't know their wallet address. Long addresses, wrong networks and irreversible transfers make paying people unnecessarily hard.

Tagnym holds funds in a Stellar smart contract until the recipient proves they own the intended social account. They can claim with their own wallet. If the payment expires, the sender can recover it. The blockchain records the payment rather than relying on a message or screenshot.

**Who it's for:** friends and families, creators, open-source contributors, online communities, freelancers and teams. Our goal is to reduce address mistakes, make first-time payments easier and give both people a clear record of what happened.

## Try it yourself

All social payments currently use **Stellar Testnet, test XLM and Circle-issued test USDC**. No real money is needed. The free hosting service may take a moment to wake up.

### 1. Get a Testnet wallet

- Open [Tagnym](https://relayname-testnet.onrender.com/#real/send).
- Connect a funded Varial/Freighter wallet set to Testnet, or use **Use a wallet on this device** and create a device Testnet wallet.
- Open the official **Friendbot** funding link if your account needs test XLM. Return to Tagnym.

For USDC, select **Test USDC**, use a compatible external Testnet wallet, add the [official USDC trustline](https://lab.stellar.org/account/fund), and fund it at the [Circle Testnet faucet](https://faucet.circle.com/). Keep test XLM for fees. The device wallet supports XLM only.

The device wallet stays in your current browser. Keep access to it until your payments settle; clearing browser data can lose it. Don't use it for real money.

### 2. Send to a GitHub username

1. Select GitHub and enter a real username, such as your teammate's.
2. Choose **Check recipient** to see the actual public account profile, then confirm it is the person you intend to pay. Enter a small amount, such as **0.1 test XLM** or **0.1 test USDC**.
3. Select your wallet, then choose **Review payment**.
4. Check the resolved name, amount, expiry and network fee.
5. Sign the reviewed transaction and submit it to Testnet.
6. When it confirms, save or share the receipt and send the claim link to the recipient. The receipt distinguishes funds awaiting a claim from funds that have reached the recipient.

### 3. Claim your payment

1. Open the claim link. Select GitHub and choose **Sign in with GitHub** if available. Authorize access to your basic public profile; Tagnym checks the stable GitHub account ID. If sign-in is unavailable, choose the GitHub Gist fallback.
2. For the Gist fallback only, Tagnym shows a fresh proof text and filename. Sign in to [GitHub Gist](https://gist.github.com/), create a new Gist named `tagnym-claim.txt` containing only that proof text, and paste its link back into Tagnym. Do not include personal information or wallet secrets.
3. Finish GitHub ownership verification, select a funded Testnet wallet and sign the wallet-ownership proof.
4. Review and sign the claim transaction. Confirm the result in your wallet or the linked Stellar explorer.

For a payment that expires unclaimed, open the same link with the original sending wallet to review and sign the refund. The contract enforces the deadline.

The app shows which social providers are enabled. Choose an available provider; ownership checks and wallet signatures must both succeed before a claim can be paid.

### 4. Receive USDC on another network

Open [Cross-chain receive](https://relayname-testnet.onrender.com/#receive). Use your funded Stellar Testnet USDC wallet as the source. Select Base Sepolia, Monad Testnet or Solana Devnet, paste the recipient's public address, and enter an amount. Review the fee and minimum amount the recipient will receive. Sign the USDC approval and then the separate transfer on Stellar. You do not need to connect the destination wallet. Circle CCTP forwards the transfer, and Tagnym checks the destination receipt.

Three real 1-USDC Testnet transfers were confirmed on December 29. These were funded cross-chain tests from an isolated Stellar wallet; the new live page also passed unsigned reviews on all three networks. The complete social-claim-to-cross-chain browser sequence has not yet been independently tested.

| Destination | Test USDC received | Confirmed transaction |
| --- | ---: | --- |
| Base Sepolia | 0.947371 | [Explorer](https://sepolia.basescan.org/tx/0xfafc75ebc9b0ffa0a668f2a5fac911f4e45a3f58aa785edcca88234931dbb59c) · [Evidence](evidence/outbound-base-testnet.json) |
| Monad Testnet | 0.949516 | [Explorer](https://testnet.monadexplorer.com/tx/0xb3d776526bc7e3a7bd0d48b90eb179cd85d56b9198978609783b9b6a9cc365a0) · [Evidence](evidence/outbound-monad-testnet.json) |
| Solana Devnet | 0.879535 | [Explorer](https://explorer.solana.com/tx/4jcwNe3jDiyAaQXk3RizNhocRkvp53URwCrCM14JVoNJgrcw3pKULRR7V7RY8EsB2p2JcmfXNNUs8JV6WjA5xh58?cluster=devnet) · [Evidence](evidence/outbound-solana-testnet.json) |

All amounts are after forwarding fees. Solana's transfer also created the recipient's USDC token account. [Technical flow](docs/OUTBOUND_RECEIVE.md).

## What makes Tagnym different?

- **Pay by name:** GitHub account resolution uses a stable account ID, not just the visible name.
- **Recoverable payments:** Separate Stellar escrows hold native test XLM and Circle-issued test USDC, enforces the claim deadline and supports sender refunds.
- **Post-quantum authorization:** on Stellar Protocol 30, our Rust Soroban smart account uses native ML-DSA-65 verification to authorize a claim. The recipient also signs with their own wallet.
- **Scoped spending:** a separate on-chain allowance can be capped, allocated to a delegate, revoked and refunded.
- **Public receipts:** confirmed transaction hashes let anyone independently verify deposits, claims and refunds on Testnet.

## Verify on Stellar

These are actual confirmed Testnet transactions. The public GitHub payment flow supports XLM and USDC. A real 4 test USDC deposit was independently confirmed on December 29; the recipient has not yet claimed. Separate contract integration tests used temporary Testnet accounts.

| Operation | Testnet receipt |
| --- | --- |
| Deployed ML-DSA smart account | [View transaction](https://stellar.expert/explorer/testnet/tx/caa12de7d95c170a2574aa3511f776a63bc432151114f9cd101b43f1562252dc) |
| Deployed escrow | [View transaction](https://stellar.expert/explorer/testnet/tx/5f9b5774084ca3ec9865846775ba1fac7a30c0a6db63e91f34162de96079b3ea) |
| Public website: real GitHub username deposit | [View confirmed transaction](https://stellar.expert/explorer/testnet/tx/0a63d4c49ede5d07dc4205ee3004a51113d2047a918b25afdc3812d2f6b34187) · [Evidence](evidence/public-real-github-open.json) |
| USDC test fixture deposit | [Confirmed transaction](https://stellar.expert/explorer/testnet/tx/8272a6de351a826aa7640b7204b51b7a97dd4c16686a80ed95cef74f59f2f817) |
| USDC test fixture claim (ML-DSA-65) | [Confirmed transaction](https://stellar.expert/explorer/testnet/tx/6b268c14afd1e1be762491ce08003ceeb825fa96e14fd47fbed1589b8f2cef61) |
| Wallet-signed escrow deposit | [View transaction](https://stellar.expert/explorer/testnet/tx/09809ef9af415bfce5bbcd7d1388567f367eeace87936212d98883b3ea879aa7) |
| ML-DSA-authorized claim | [View transaction](https://stellar.expert/explorer/testnet/tx/94375d2696f471a6c8dfb01c4b4c878d92bb3b5b2ebbbecd8a0f0c9704a1d976) |
| Refund after expiry | [View transaction](https://stellar.expert/explorer/testnet/tx/14951731fbe0abf022f15417566d4f348dcb14d39a9da2dc36842489a34a600e) |

Current deployed escrow: `CAPHFHFRLB3YZGX7P52NCCJOEUWRL5ACTFJATMIV2LBUUGL3EMUSSPBX`

Current deployed ML-DSA account: `CALRKM772Z2DDGMJJMAXXYJ2CEYHFRCS2VE4RTSYRC5WNXU7LJ5DKPZO`

[Full transaction evidence](evidence/real-identity-adapter-testnet.json) · [Protocol 30 verification and judging guide](docs/HACKATHON.md)

### Verify the evidence in one command

Run this after installing the project. It checks the actual Testnet transaction envelopes, signatures, contract code, transfer amounts, claim and refund events against Stellar's official RPC. It does not need a wallet, API key or test funds, and does not send transactions.

```bash
npm run verify:testnet
```

For automated evaluation: `npm run verify:testnet -- --json`. The [machine-readable evidence manifest](evidence/judges-testnet-manifest.json) identifies each check and its expected result. The latest live run passed all **14 checks**, including the public GitHub-name deposit.

## Run the code

Tagnym uses a web frontend, a Node.js API, Stellar SDK and Rust/Soroban smart contracts.

Requires Node 24.24+; Rust and Stellar CLI are required to rebuild contracts.

```bash
npm run setup
npm test
npm start
```

Visit `http://localhost:4173`. For real Testnet configuration see [deployment instructions](docs/DEPLOYMENT.md) and [social identity setup](api/REAL_IDENTITY_CANDIDATE.md).

Run the contract tests:

```bash
cargo test --manifest-path contracts/Cargo.toml --locked
```

The automated suite tests payment authorization, identity checks, signing, refunds, validation and browser interactions. [Security notes](docs/SECURITY.md) explain the trust and signing boundaries.

Built for **Stellar Hacks: Full Orbit**. We combine a familiar payment experience with actual Stellar Testnet infrastructure and post-quantum contract authorization.

[Submission summary](docs/SUBMISSION.md) · [MIT License](LICENSE)
