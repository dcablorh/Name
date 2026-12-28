# Cross-chain USDC: isolated CCTP Testnet investigation

**Not an enabled Tagnym feature. No live funded bridge or social escrow integration has been validated.** The tested social escrow holds native test XLM, unlike this USDC transfer. The two assets and workflows must not be represented as automatically interchangeable.

Circle supports CCTP Standard Transfer between Base Sepolia (domain 6, EVM chain ID 84532) and Stellar Testnet (domain 27). Its Stellar contracts are deployed and published. Stellar destination forwarding by Circle's hosted Forwarding Service is not available, so a user must submit a Stellar transaction after Circle attests the burn. For Stellar account addresses the official CctpForwarder contract must be the encoded mint recipient **and** destination caller. The intended G-address belongs only in the forwarder hook. Wrong encodings can permanently lock funds.

## What is implemented

`api/real-cctp-testnet.mjs` provides an isolated dependency-free (existing Stellar SDK) candidate:
- fixed official Testnet endpoints, source token, messenger, Stellar asset and forwarder; no mainnet configuration option;
- exact six-decimal USDC amount, capped at 25 test USDC; seven-decimal destination conversion;
- fixed direct standard route and a **zero-protocol-fee-only** preflight, checking the current Circle fee and refusing changed/nonzero conditions; source and destination gas are separate;
- destination authorized USDC trustline and capacity checks, source token balance, gas availability and allowance checks; explicit route confirmation;
- exact unsigned Base Sepolia approval/burn transaction data (approval and burn are separate wallet actions);
- fixed public RPC verifies the exact successful source burn transaction; sandbox Iris attestation status, raw message header/body and hook must match source wallet, USDC contracts, amount, fee, standard finality and destination; no trusting null/ambiguous decoded addresses;
- Stellar unsigned mint preparation calls the documented forwarder and simulates on Testnet, requiring no extra Soroban authorization and capping the Stellar network fee. Onchain simulation verifies Circle attestation cryptography/replay rules. "Attested" and "mint ready" are never represented as "minted."

No signing keys, custody, automatic submissions, source token swaps, public route, or front-end controls are added. The module has no access to the existing XLM escrow. To integrate it, store reviewed intent and source hash bound to the browser session, expire quotes, require a fresh route quote before burn, check the actual browser wallet chain ID and account, recheck existing allowance and network preflight after approval, require wallet confirmations for both source and Stellar mint, and verify the successful destination mint transaction onchain before reporting any transfer complete. Never assume completion from an Iris attestation alone. Persist enough reviewed information to recover after a crash; bridge burn/mint is not an escrow and has no automatic sender refund.

## Evidence and remaining blocker

Four deterministic tests pass, using synthetic RPC and Iris fixtures: exact ABI/precision and hook, consent/chain/fee gates, altered message rejection, and exact successful source transaction/attested-versus-minted status. A live read-only Circle sandbox GET to `/v2/burn/USDC/fees/6/27` returned `[{finalityThreshold:1000,minimumFee:1.3},{finalityThreshold:2000,minimumFee:0}]`; public Base Sepolia RPC `eth_chainId` returned `0x14a34`. No test asset burn, signature, mint, public UI, or transfer receipt was performed.

A live funded test needs a consenting source wallet with Circle-issued Base Sepolia USDC and Base Sepolia ETH for gas, a receiving Stellar Testnet G-address with authorized USDC trustline and test XLM. Official Base documentation lists Circle Faucet for USDC, while available free Base ETH faucets can require sign-in, developer credentials or an existing mainnet balance. No eligible funded source wallet or such credentials were present. Do not purchase funds, use a third party's wallet, bypass faucet limits, or assume a faucet request has succeeded. The owner can provide a funded **public** test wallet and do the wallet confirmations; never supply private keys to the server. The route remains disabled pending this funded live verification and receipt.

Primary official references checked 2026-12-28:
- [CCTP supported chains](https://developers.circle.com/crosschain-transfers/supported-blockchains)
- [CCTP EVM contracts](https://developers.circle.com/cctp/references/contract-addresses)
- [CCTP Stellar contracts](https://developers.circle.com/cctp/references/stellar-contracts)
- [CCTP Stellar hook and precision](https://developers.circle.com/cctp/references/stellar)
- [CCTP raw message layout and sandbox Iris API](https://developers.circle.com/cctp/references/technical-guide)
- [Native USDC addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses)
- [Base test funds](https://docs.base.org/get-started/get-funds)
