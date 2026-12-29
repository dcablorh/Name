# Native Testnet USDC social-identity escrow foundation

**Separate USDC contracts deployed and independently verified on Stellar Testnet on December 29, 2026. Public USDC payments are not enabled.** Current public Tagnym social payments use native test XLM. CCTP funding remains a separate feature. No USDC deposit, claim, refund or cross-chain transfer has been completed. See [deployment receipts](../evidence/usdc-testnet-provisioned.json).

## Exact asset

Circle publishes Stellar Testnet native USDC as [USDC-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 in its official testnet address table](https://developers.circle.com/stablecoins/usdc-contract-addresses). The Stellar SDK derives its Stellar Asset Contract with the exact Testnet passphrase:

```
CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
```

A fresh **read-only** official Stellar Testnet RPC check verified Protocol 30, the expected asset contract executable type and its immutable USDC issuer information and metadata (seven decimals). See [public asset-read evidence](../evidence/usdc-sac-readonly.json). This asset read is separate from the later [confirmed USDC contract deployment](../evidence/usdc-testnet-provisioned.json). Neither proves a funded CCTP transfer.

Cross-chain CCTP amounts use six decimal digits; after the actual Circle mint on Stellar, the same amount uses seven. Example: 1.234567 USDC = 1234567 CCTP base units = 12345670 Stellar base units. All calculations use integers (no floating-point rounding). The new social payment UI cap is 25 native test USDC, but existing externally opened deposits that exceed the UI cap are still readable and refundable within classic Stellar trustline limits.

## How a real cross-chain payment would work

1. The sender explicitly chooses a supported source Testnet and the exact Circle-issued USDC asset, checks source-chain gas and verifies their own Stellar Testnet G-address. They create an authorized native test USDC trustline with capacity if needed. They sign the exact source approval/burn where required in their own wallet.
2. Circle attests the exact burn. For classic Stellar accounts, the correct Stellar CCTP forwarder and hook are required. A verified recipient-controlled wallet signs and submits the reviewed Stellar mint. Do not mark bridge funds available until independent chain evidence confirms the destination credit.
3. The sender selects a real social recipient. Tagnym resolves the current account to an immutable stable provider ID (or a fresh verified enrolled directory identity). The separate USDC commitment includes the escrow ID and fixed SAC; it cannot be used as the XLM payment commitment even for the same identity and payment ID. The sender reviews and signs the separate Stellar USDC escrow deposit from their own funded wallet.
4. The recipient opens the asset-specific claim link, establishes control of the same provider identity and a funded Stellar Testnet wallet with an authorized USDC trustline. The on-chain escrow requires both that recipient wallet's signature and Tagnym's exact invocation-scoped ML-DSA-65 attestation. If expired, the original sender can sign a refund with their original wallet and sufficient USDC trustline capacity, even without the attester private key.

This is deliberately **two reviewed wallet operations** on Stellar, not an atomic cross-chain social claim. Do not treat a CCTP mint into a user's wallet as an escrow deposit or social payment. Network fees require native test XLM separately. No token converts to another asset implicitly.

## Implemented code

- `stellar/testnet-usdc-policy.mjs`: fixed official issuer, SDK-derived SAC, seven-decimal exact parsing, six-to-seven CCTP conversion, immutable on-chain SAC checks and trustline verification through Stellar RPC. Validates both exact account and asset, authorized flags, balance, limit, and outstanding buying/selling liabilities; rechecks before submission. Explicitly distinguishes absent and unauthorized trustline, insufficient sendable balance, insufficient receive capacity, and unavailable RPC.
- `stellar/real-identity-claim.mjs`: a narrowly parameterized, fixed-asset implementation. Existing `createRealTestnetAdapter` remains XLM-only. The explicit `createUsdcTestnetAdapter` selects only the pinned USDC SAC and validates separate reviewed escrow and ML-DSA account WASM/immutable on-chain configuration. The USDC path additionally matches the exact single source authorization and nested transfer in deposit XDR. No arbitrary token ID, Mainnet, fee override above 1 test XLM, private user keys, or automatic transaction submission.
- `api/real-usdc-identity.mjs`: server-only asset/escrow-scoped stable social identity commitment and explicitly opt-in configuration factory. The guarded USDC route remains disabled unless explicitly enabled; calling the factory has no network side effects.
- `stellar/testnet-usdc-identity.test.mjs`: ten deterministic tests, including actual ML-DSA-generated signature verification but **mocked** chain calls and submissions. Existing 13 XLM adapter tests and the full Stellar SDK suite passed.

## Operator setup and verified deployment

The separate, owner-confirmed host provisioner is implemented in `stellar/provision-usdc-testnet.mjs` and `api/real-usdc-provision.mjs`. Reusing the already-deployed XLM escrow or attester is forbidden. Never replace the active XLM deployment. It checks the exact Testnet network, official USDC asset instance and already-installed reviewed WASM hashes before any funding, then (only after authorized confirmation) creates/funds one temporary Testnet deployer, deploys the new PQ account and native USDC escrow, records each exact transaction hash before sending, and uses a read-only readiness check. It does not create a USDC trustline, fund USDC, prepare a user's deposit, or initiate a bridge. The owner-approved operation completed on December 29: the two separate contracts were confirmed, all three receipts were rechecked independently against the official Testnet RPC, and the provisioning endpoint was disabled. The recorded contract IDs are in the deployment evidence; public USDC payments remain off.

Required initial host settings (all secrets stay inside the host):

- `ENABLE_USDC_TESTNET_PROVISION=1` and `USDC_TESTNET_PROVISION_TOKEN` (at least 32 non-whitespace random characters, distinct from preview, XLM and directory tokens). Keep `ENABLE_USDC_IDENTITY_TESTNET` unset and USDC contract IDs unset until the result. Do not enable XLM provisioning concurrently.
- Use an independent `USDC_IDENTITY_ROOT_SECRET_HEX` (64 lower-case hex) or independent `USDC_IDENTITY_ROOT_A_HEX` / `USDC_IDENTITY_ROOT_B_HEX` (32 hex each). HKDF-SHA256 with the distinct USDC domain derives both the native ML-DSA-65 signer and identity HMAC at runtime; neither is returned or logged. An explicit dedicated PKCS8 signer and commitment key is also supported instead of root derivation. Never mix modes.
- Visit the configured host's `/admin/usdc-testnet-provision`, enter the dedicated provisioning token, **Review USDC deployment**, then **Confirm one-time USDC Testnet deployment**. Review alone, page load, GET, expired/wrong-session reviews and token failures never write to chain. Status returns only whitelisted public steps, contract IDs, transaction hashes and verified ledger numbers.
- If it completes, save the public escrow, attester and read-source IDs and reconcile the three public successful receipts. **Do not rerun** if interrupted or final read-only readiness fails; inspect exact previously recorded receipts and configure those immutable deployments only after independent verification. Turn off `ENABLE_USDC_TESTNET_PROVISION` and remove its dedicated token; process-local one-attempt state is not durable across a restart.

After separate operator-authorized deployment and verification, the following remain necessary for the disabled-by-default payment route:

- `ENABLE_USDC_IDENTITY_TESTNET=1` explicitly enables the factory; keep unset until deployment and authorized test.
- `USDC_IDENTITY_ESCROW_CONTRACT` and `USDC_IDENTITY_ATTESTER_CONTRACT` are the independently verified deployment IDs, distinct from one another, the USDC SAC and existing XLM escrow/attester IDs.
- `USDC_IDENTITY_ATTESTER_PKCS8_B64` host-only native ML-DSA-65 service signer; `USDC_IDENTITY_COMMITMENT_SECRET_HEX` an independent persistent nonzero 32-byte HMAC secret (alternatively use the dedicated host root derivation above). Never export or touch visitor wallet secrets. Missing service key permits existing read/refund only; do not create new commitments in the absence of durable secrets.
- Optional `USDC_IDENTITY_READ_SOURCE` public funded Testnet G-address; `USDC_IDENTITY_MAX_FEE_STROOPS` exact bounded native test XLM fee.

Before exposing the route: configure and authorize a real provider; verify readiness and signer match; use explicit operator-approved free Testnet-only deployment; confirm native USDC trustlines and real test balances; demonstrate actual source burn/attestation/mint on each advertised funding chain; perform reviewed USDC escrow deposit, authorized claim with genuine provider ownership and recipient signature, and an expired sender refund. Independently verify actual receipts, token and escrow transfer events and exact amounts. Provision helper tests use mocked RPC and verify both exact constructor arguments, three public receipts, pre-funding rejection on wrong network or SAC or WASM, and no retries after readiness failure. Dedicated admin unit tests verify disabled-default, separate token, same-session review/confirm, no startup writes and secret-free public output. Run phone/desktop wallet integration, ambiguous-broadcast recovery, trustline change/frozen/closed cases, and isolated asset-bound payment routes. Do not advertise USDC escrow as working merely because tests or the SAC read pass.
