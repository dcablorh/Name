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

## Added EVM routes and shared destination verification

The candidate supports two allow-listed EVM Testnet sources, with separate exact wallet chain IDs, Circle domains and native USDC contracts:

| Source | Chain ID | CCTP domain | Native test USDC | Gas |
|---|---:|---:|---|---|
| Base Sepolia | 84532 | 6 | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | Test ETH |
| Monad Testnet | 10143 | 15 | `0x534b2f3A21130d7a60830c2Df862319e593943A3` | Test MON |

The official CCTP Testnet TokenMessengerV2 address on each is `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA`. The ordinary standard burn-and-mint protocol is used; upfront fees are not available on Monad Testnet. The current zero Standard fee prerequisite must be checked again before burn.

Live public probes: Circle's sandbox fee endpoints for domains 6 and 15 to Stellar 27 each returned Standard fee 0; public Base and Monad RPCs returned chain IDs 84532 and 10143, token and messenger bytecode (1798/2175 bytes each) and token decimals 6. Stellar RPC returned Test SDF Network passphrase, protocol 30; both the official forwarder and minter contract instance entries were live at ledger 6495434. Initial concurrent Base probes timed out; sequential retry succeeded. These read-only observations are **not funded transfers**.

The public readiness function checks exact chain identity, deployed USDC and messenger code, six-decimal token precision, live Standard fee, and Stellar destination contract instances on the correct Testnet. The mint preparation and raw attestation checks are shared for source-specific adapters on Solana Devnet (domain 5) and Sui Testnet (domain 8), but these shared methods do not independently verify those source transactions: the route-specific adapter must do that first. Neither source is enabled merely by being in this shared validator.

The official Monad Faucet was opened and a newly generated disposable Testnet-only public address was entered. It displayed human-verification before the request could be submitted. No CAPTCHA bypass, faucet submission, account connection, mainnet funds, or private key sharing took place. The owner can supply already funded public test wallet addresses and sign in their own wallet to complete the funded test.

Six deterministic tests pass, including distinct Monad/Base source identities, mainnet refusals, incorrect source attestation, exact source contracts, missing/dead Stellar contracts and wrong network rejection. Live end-to-end burn, attestation, and destination mint are still unverified.

Additional official references:
- [Monad Testnet in Circle USDC SDK chain reference](https://docs-w3s-node-sdk.circle.com/variables/chains.MONAD_TESTNET.html)
- [Monad Faucet](https://faucet.monad.xyz/)
- [Circle public Testnet Faucet](https://faucet.circle.com/)
