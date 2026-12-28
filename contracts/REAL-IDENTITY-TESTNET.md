# Real-provider-compatible Testnet payment adapter

The existing v1 `orbit_escrow` and `orbit_pq_account` contract source/WASMs are unchanged. They already support a noncustodial real identity claim: sender escrow `open` by a classic G-address, immutable attester authorization plus claimant G-address signature for `claim`, and sender-only `refund` after ledger-time expiry. The account's social identity is verified **off-chain by an authorized provider**, not by the escrow contract. No real provider login, user's wallet secret, or production attestation is implied by the synthetic tests below.

## Server-side integration

`stellar/real-identity-claim.mjs` is an internal server module, not a raw signing endpoint. The identity service must resolve the recipient's immutable provider account ID before opening escrow, derive a secret-bound HMAC identity commitment, and later recompute that exact commitment only after verified OAuth and wallet proof. Never permit a client-supplied commitment to stand in for the identity result. Prefer a domain-separated HMAC including provider ID **and sender/payment ID** to avoid public linkage between payments for the same identity.

- `getPayment({sender,paymentId,source?})` queries authoritative contract state (`Pending`, `Claimed` or `Refunded`) and ledger timestamp. `null` means successfully simulated `get` returned none; archived or unavailable data fails closed, not an apparent absence. The link's original sender G + random 32-byte payment ID suffice to recover state without the original web session.
- `prepareOpen({source,sender,paymentId,commitment,amountUnits,expiresAt})`, `prepareClaim({source,sender,paymentId,commitment,recipient})` and `prepareRefund({source,sender,paymentId})` return an exact unsigned Testnet envelope, transaction hash, wallet source/role, payment identifiers and value, configured contract/asset, fee and bounded envelope expiry. For claim, `source===recipient`, chain payment must be pending/unexpired and its commitment must equal the trusted provider result. The adapter records the exact V2 invocation; it refuses unexpected/duplicate/nested credentials, signs only the reviewed ML-DSA authorization with the existing `orbit-handlepay-auth/v1` context, and enforces the resulting auth in RPC simulation. A recipient wallet signature and actual Testnet submission are still required.
- `submitReviewed({unsignedEnvelopeXdr,signedEnvelopeXdr,expectedSource})`: use only the unsigned envelope retained by a server-side one-time review, never an envelope supplied by the client as approval. Verify the exact reviewed transaction hash, one genuine expected classic G-source signature, immutable contract, source role, state, fee, sequence and deadline. Submit exactly that signed transaction. No server custody of user keys, no fallback signer, no auto rebuilding or retry after ambiguous results. Supported basic wallets have one matching G signature (multisig and custom recipient accounts are not supported by this adapter).
- `getTransaction(hash)` returns public receipt status. `SUCCESS`/`FAILED`/`NOT_FOUND` are actual RPC results; submission result `PENDING` is not settlement. `UNKNOWN` means do not automatically re-submit: persist client-side/server-side the already-reviewed hash before broadcast, poll that exact hash and read the chain record. The per-process cache prevents repeated same-hash send attempts; across restart, callers must resume readback, not re-broadcast an uncertain envelope. Host restart may invalidate short-lived review and OAuth sessions; a fresh proof/review is needed after expiry or known failure. Payment eligibility itself is on-chain and does not depend on those sessions.

Protocol/network, native test XLM SAC, direct immutable WASM code hashes and deployed constructor attester/asset/public key are independently verified. One batched public ledger read verifies both constructor instances. Read-only transient RPC calls may retry once; transaction broadcast never automatically retries. Public Testnet RPC can be slow: UI should show preparation/confirmation separately and report timeouts truthfully. A successful simulation is not payment evidence.

## Provisioning: real GitHub flow, new immutable deployment

The old public fixture attester was ephemeral and its private key was discarded. **Do not enable new real deposits into that fixture**. Provision a new intended service-owned ML-DSA-65 attester key in the host's secret store (never in source, browser, logs, GitHub or ChatGPT messages). Provision a separate persistent random 32-byte identity commitment HMAC key. Keep both keys for the lifetime of in-flight claims; the PQ account has no key-recovery/rotation path. Losing the provider/attester key disables new opens/claims; configured chain reads and sender-signed refunds remain possible independently after expiry.

Server environment (actual names, values held by deployment administrator only):

- `ENABLE_REAL_IDENTITY_TESTNET=1`
- `REAL_IDENTITY_ATTESTER_PKCS8_B64`: privately stored canonical DER PKCS8 base64 encoding of service-owned ML-DSA-65 private key. No generation fallback. Never a user's wallet seed.
- `REAL_IDENTITY_ATTESTER_CONTRACT`, `REAL_IDENTITY_ESCROW_CONTRACT`: exact new deployed Testnet IDs.
- `REAL_IDENTITY_COMMITMENT_SECRET_HEX`: secret HMAC key used by the verified provider service.
- `REAL_TESTNET_APP_ORIGIN`, `REAL_GITHUB_CLIENT_ID`, `REAL_GITHUB_CLIENT_SECRET`, `REAL_GITHUB_REDIRECT_URI`: stable approved HTTPS public/private-beta origin and official GitHub OAuth application (exact `/api/real/github/callback` URL under that origin).
- optional `REAL_IDENTITY_READ_SOURCE`: funded public Testnet G-address for read-only server simulations (no secret needed); `REAL_IDENTITY_MAX_FEE_STROOPS` (default 1,000,000, max 10,000,000).

From the privately configured environment **before setting contract IDs**, execute only with explicit approval for a new testnet deployment:

```sh
node stellar/provision-real-testnet.mjs --testnet-only
```

The helper reuses exact verified WASM bytecode if on-chain, deploys fresh immutable contracts using a throwaway Friendbot-funded deployer, and outputs public IDs/receipts and a funded public `readSource` G-address for `REAL_IDENTITY_READ_SOURCE` (no deployer key is retained). It does not mint or move real assets, create user keys, alter OAuth configuration or execute wallet deposits. It syntax-checks in this checkout; actual provisioning with persistent host-owned key remains unexecuted by design. The service administrator must enter the public IDs into the correct environment and verify startup readiness via the protected API. Live OAuth credentials and exact host callback still need authorization and real end-to-end testing. Testnet may reset; a new deployment then requires a fresh review, and any existing payment IDs must not be silently routed to a new contract.

## Test commands / verification

```sh
npm --prefix stellar ci --ignore-scripts
npm --prefix stellar test
node stellar/real-identity-claim.testnet.mjs --testnet-only  # disposable synthetic fixture only
```

15 deterministic Stellar SDK tests passed (including eleven new adapter tests for exact PQ attestation + wallet signature, wrong identity/owner/network/WASM rejection, bounded signatures, restart chain read and keyless sender refund, and ambiguous broadcast handling). Independent actual RPC recovery read of the original historical claimed payment returned exact sender/recipient, 1.0000000 test XLM and `Claimed` without the attester key. `evidence/real-identity-adapter-testnet-attempt1.json` preserves the initial actual Testnet deployment and read timeout before any deposit submission (no claim or settlement); the second fresh synthetic fixture's public receipts are separately recorded in `evidence/real-identity-adapter-testnet.json`. These are not live GitHub identity or physical phone tests.
