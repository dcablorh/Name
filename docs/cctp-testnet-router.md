# Cross-chain Testnet wallet funding (gated candidate)

This is a separate wallet-funding workflow, **not a social-name USDC payment**. The existing XLM escrow remains unchanged. No funded burn and destination mint has been witnessed by this router. The client must use native Testnet USDC on the supported source chain; arbitrary tokens and Mainnet assets are rejected.

## Supported route adapters

- Base Sepolia → Stellar Testnet (Circle CCTP domain 6 → 27)
- Monad Testnet → Stellar Testnet (15 → 27)
- Solana Devnet → Stellar Testnet (5 → 27)
- Sui Testnet → Stellar Testnet (8 → 27)

Only Standard Transfer with verified zero protocol fees is supported. Gas is separate. Source and destination account balances and token-specific requirements are checked by adapters. Stellar recipient must be a classic G address with an authorized Circle-issued Testnet USDC trustline and sufficient XLM for gas. No source swap, automatic cross-chain social escrow, or real-money route is enabled.

## Gate and security

The default is **disabled**. Set these only after the corresponding adapter and actual funded end-to-end tests are satisfactory:

- `TESTNET_ONLY_UI=1`
- `REAL_TESTNET_APP_ORIGIN`: exact HTTPS app origin (existing Testnet origin).
- `ENABLE_REAL_CCTP_TESTNET=1`
- `REAL_CCTP_TESTNET_ENABLED_CHAINS`: exact comma-separated subset of `base-sepolia,monad-testnet,solana-devnet,sui-testnet`; no wildcard/default.
- Private preview authentication is required unless separately setting `PUBLIC_REAL_TESTNET=1` and `PUBLIC_REAL_CCTP_TESTNET=1`.

No user secret, wallet seed, private key, OAuth token, arbitrary URL, custom RPC, or client-supplied attestation is accepted. The server never signs, broadcasts, claims, or holds funds. Adapter modules load lazily only after enabling a supported route. Live readiness checks are cached briefly and fail closed on provider errors. Global, session, and concurrent request limits protect fixed provider endpoints. A temporarily unavailable new-transfer preflight does not prevent recovery and verification of an already-burned transaction on an enabled route.

## API

`GET /api/bridge/status`: per-network configuration and actual readiness, with the explicit fact that funded burn/mint has **not** been verified.

All POSTs require exact configured Origin and JSON content. Every body accepts public fields only:

- `network`: exact source chain identifier above.
- `sourceAddress`: full public source wallet address.
- `stellarRecipient`: classic Stellar G address.
- `amount`: positive decimal string 0.000001–25 Testnet USDC, up to six fractional digits (Stellar USDC has seven subunit digits).
- Solana only: `eventAccount` is a distinct client-generated event-account public key. The client—not this server—must securely retain its corresponding signer.

Endpoints:

1. `POST /api/bridge/prepare` adds `confirmation:"exact-testnet-route"`. Returns exact unsigned source transaction data and a short review expiry. EVM approval (if needed) is deliberately separate from the reviewed burn. Solana/Sui transaction bytes are exported for the user-controlled compatible source signer. No chain action has occurred.
2. `POST /api/bridge/attestation` adds `transactionHash` (public source transaction reference). It independently reads the source transaction and Circle testnet Iris attestation, returning SOURCE_PENDING, ATTESTATION_PENDING, or ATTESTED_NOT_MINTED. The last contains verified public raw message and attestation bytes for client verification. A verified attestation alone is **not** a Stellar mint receipt.
3. `POST /api/bridge/mint` adds the source reference and exact confirmation. Revalidates the source and prepares/simulates an unsigned exact Stellar Testnet forwarder call. Returns MINT_READY_UNSIGNED with XDR, hash and network passphrase for independent wallet validation and external user approval.
4. `POST /api/bridge/receipt` adds public source and `stellarTransactionHash` destination references. It independently reads successful Stellar receipt on official Testnet RPC, validates exact hash/forwarder invocation and Circle attested bytes and derives USDC amount from integer units. A unique native Testnet USDC transfer from the forwarder to the exact recipient must be present; absent/mismatched events fail closed, never showing success. A same-session prepared mint is hash-bound; after restart the exact verified on-chain invocation and source intent still support receipt reconciliation. Missing receipt is pending, not confirmed. Network availability and historical RPC retention can limit verification.

The candidate requires compatible user-controlled source and Stellar wallet signing; a local browser key is not a universal cross-chain wallet. Copy/export alone is not a transfer. Never sign on Mainnet, never send test funds to unverified addresses, and do not use this candidate for real funds.

## Automated checks

`node --test api/real-bridge-router.test.mjs` exercises default denial, configured routes, readiness mismatch and outage, strict origin/fields/amounts, pending/attested/mint states, exact unsigned-XDR hash, independent destination receipt matching and rejection of a missing event. Synthetic provider responses and mocked receipt fixtures are used. Live funded cross-chain testing is a distinct gate, not implied by those checks.

[Circle CCTP supported chains](https://developers.circle.com/crosschain-transfers/supported-blockchains) · [Circle Stellar contracts](https://developers.circle.com/cctp/references/stellar-contracts) · [Circle Stellar address and decimal handling](https://developers.circle.com/cctp/references/stellar)
