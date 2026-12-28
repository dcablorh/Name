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
- **Direct secret mode:** `REAL_IDENTITY_ATTESTER_PKCS8_B64`, privately stored canonical DER PKCS8 base64 encoding of a service-owned ML-DSA-65 private key, plus `REAL_IDENTITY_COMMITMENT_SECRET_HEX`, independent random 32-byte HMAC key. Never a user's wallet seed.
- **Host root derivation alternative:** `REAL_IDENTITY_ROOT_SECRET_HEX` (64 lowercase hex characters) or `REAL_IDENTITY_ROOT_A_HEX` and `REAL_IDENTITY_ROOT_B_HEX` (32 lowercase hex characters each, independently generated). Do not set any direct secrets in root mode; mixed, incomplete and malformed input fails closed. Preserve exactly the same root for the lifetime of payments. No generation fallback.
- `REAL_IDENTITY_ATTESTER_CONTRACT`, `REAL_IDENTITY_ESCROW_CONTRACT`: exact new deployed Testnet IDs.
- `REAL_TESTNET_APP_ORIGIN`, `REAL_GITHUB_CLIENT_ID`, `REAL_GITHUB_CLIENT_SECRET`, `REAL_GITHUB_REDIRECT_URI`: stable approved HTTPS public/private-beta origin and official GitHub OAuth application (exact `/api/real/github/callback` URL under that origin).
- optional `REAL_IDENTITY_READ_SOURCE`: funded public Testnet G-address for read-only server simulations (no secret needed); `REAL_IDENTITY_MAX_FEE_STROOPS` (default and maximum 10,000,000 (1 native test XLM); a smaller explicit limit is allowed, and every transaction displays the exact fee before signing).

From the privately configured environment **before setting contract IDs**, execute only with explicit approval for a new testnet deployment:

```sh
node stellar/provision-real-testnet.mjs --testnet-only
```

The underlying `provisionTestnet({signer,onProgress})` is safe to import in the approved admin service and is never invoked on startup. Preserve public progress hashes and contract addresses if interrupted; no blind re-provision. The helper reuses exact verified WASM bytecode if on-chain, deploys fresh immutable contracts using a throwaway Friendbot-funded deployer, and outputs public IDs/receipts and a funded public `readSource` G-address for `REAL_IDENTITY_READ_SOURCE` (no deployer key is retained). It does not mint or move real assets, create user keys, alter OAuth configuration or execute wallet deposits. It syntax-checks in this checkout; actual provisioning with persistent host-owned key remains unexecuted by design. The service administrator must enter the public IDs into the correct environment and verify startup readiness via the protected API. Live OAuth credentials and exact host callback still need authorization and real end-to-end testing. Testnet may reset; a new deployment then requires a fresh review, and any existing payment IDs must not be silently routed to a new contract.

## Test commands / verification

```sh
npm --prefix stellar ci --ignore-scripts
npm --prefix stellar test
node stellar/real-identity-claim.testnet.mjs --testnet-only  # disposable synthetic fixture only
```

22 deterministic Stellar SDK tests passed (including eleven new adapter tests and seven secret-derivation/provisioner checks for exact PQ attestation + wallet signature, wrong identity/owner/network/WASM rejection, bounded signatures, restart chain read and keyless sender refund, and ambiguous broadcast handling). Independent actual RPC recovery read of the original historical claimed payment returned exact sender/recipient, 1.0000000 test XLM and `Claimed` without the attester key. `evidence/real-identity-adapter-testnet-attempt1.json` preserves the initial actual Testnet deployment and read timeout before any deposit submission (no claim or settlement); the second fresh synthetic fixture's public receipts are separately recorded in `evidence/real-identity-adapter-testnet.json`. These are not live GitHub identity or physical phone tests.

## Host-root derivation and actual synthetic integration evidence

The optional root mode uses HKDF-SHA256 with fixed UTF-8 salt `tagnym/real-identity/testnet/v1`. The independent 32-byte expansions use exact info labels `ml-dsa-65/attester-seed` and `github-stable-id/identity-commitment-hmac`. These labels/root formats are immutable for this deployment; changing them changes the public key and commitments, so do not rotate them while funds may be claimable. The seed maps to RFC 9881 §5.1 seed-only PKCS8 with the ML-DSA-65 OID `2.16.840.1.101.3.4.3.18`, native Node 24 import, and unchanged Soroban signature context; see [RFC 9881](https://www.rfc-editor.org/rfc/rfc9881.html#section-5.1). Fixed public synthetic vectors prove equal public keys across the two encodings and process re-instantiation, distinct HMAC/ML-DSA labels, actual native sign/verify, and no fallback. Root halves must come from cryptographically secure host randomness; human-chosen values are not acceptable. Root mode reduces operational secret inputs but both domains depend on the security of the root; do not disclose it. No actual host key was generated or persisted during these tests.

The second disposable integration run **passed** on actual Stellar Testnet. Public receipts in `../evidence/real-identity-adapter-testnet.json`:

| Step | Actual applied transaction (native test XLM) |
|---|---|
| Unsigned preparation, external sender G signature, deposit 0.01 test XLM | `09809ef9af415bfce5bbcd7d1388567f367eeace87936212d98883b3ea879aa7` |
| After recreating adapter from same service key, native ML-DSA auth + recipient external G signature, claim 0.01 | `94375d2696f471a6c8dfb01c4b4c878d92bb3b5b2ebbbecd8a0f0c9704a1d976` |
| Second externally signed refundable 0.01 deposit | `45f9721cd348c3e569b189bf513225cd5d4a14bbd091a8b04b0d49e04f2a0e2d` |
| Actual sender-signed refund after expiry using fresh adapter with **no attester secret** | `14951731fbe0abf022f15417566d4f348dcb14d39a9da2dc36842489a34a600e` |

All four paid operations were independently confirmed by exact SAC transfer/event, contract payment ID and terminal state. Wrong synthetic commitment and duplicate claim were refused before further submission. No outstanding fixture escrow amount. The first attempt timed out before deposit after deployment, preserved separately. These were local disposable test G wallets (mobile-compatible signature shape), synthetic provider commitment, not real GitHub OAuth or phone UI verification. A separate persistent service deployment and real provider callback remain prerequisites for actual social-identity links.

### Hosted Testnet deployment reconciliation (public receipts)

The hosted one-time provisioning run successfully created these immutable
contracts, despite its final unsigned review failing the then-default
1,000,000-stroop fee ceiling. **Do not rerun deployment.** The host's existing
attester root secret must be preserved. No deposit was created or submitted
by the provisioning operation or this read-only reconciliation.

| Step | Ledger | Confirmed public transaction hash |
|---|---:|---|
| Friendbot test account | 6495232 | `9b7194aec07bdd8b06735f419378c87818719b26a4272755e386a7096ada168a` |
| ML-DSA attester deployment | 6495233 | `caa12de7d95c170a2574aa3511f776a63bc432151114f9cd101b43f1562252dc` |
| Escrow deployment | 6495234 | `5f9b5774084ca3ec9865846775ba1fac7a30c0a6db63e91f34162de96079b3ea` |

Public configuration read from Testnet:

- `REAL_IDENTITY_READ_SOURCE=GBW2DFL3Q5SKNGRAYQO6DJJ4Z7Q7UZSMGSW3PZWXNOKJYE35LJOGZP7F`
- `REAL_IDENTITY_ATTESTER_CONTRACT=CALRKM772Z2DDGMJJMAXXYJ2CEYHFRCS2VE4RTSYRC5WNXU7LJ5DKPZO`
- `REAL_IDENTITY_ESCROW_CONTRACT=CAPHFHFRLB3YZGX7P52NCCJOEUWRL5ACTFJATMIV2LBUUGL3EMUSSPBX`
- Escrow immutable token: native Testnet XLM SAC
  `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`.
- On-chain 1,952-byte attester public-key SHA256:
  `ff3bf51481c2431d0bc78249e66eab875dd9004d0a672f44cde963fa182a57c3`.
  This is a public fingerprint, not a secret. Constructor key matched
  immutable owner storage. Matching this to the host-derived key still
  requires the host's private readiness check.
- Independently fetched actual on-chain WASM bytes and compared SHA256 to
  both reviewed artifacts. All three transactions were SUCCESS; the funded
  public G-address exists. A read-only query for a new random payment returned
  no payment. An unsigned one-stroop open simulation succeeded; its actual
  prepared fee was 2,231,713 stroops (0.2231713 native test XLM), beyond the
  old limit. The shared cap now defaults to 10,000,000, never more than 1
  test XLM, and is configurable consistently for the adapter and provisioner.

`adapter.readiness()` checks the Testnet network, protocol, ledger clock,
reviewed WASM instances, immutable recipient attester and token fields, and
configured read-source account where provided. It compares the deployed
attester owner to the host-derived signing public key in process. Only
`{canReadRefund,canAttest}` booleans are returned. Positive results (15s)
and failures (3s) are cached with a single in-flight check, a 12s public
deadline, and fail-closed semantics. A valid keyless or key-mismatched
deployment remains readable/refundable; new opens and claims must remain
disabled. Every prepare/submit independently rechecks actual chain
preconditions. No readiness check calls a faucet, signs, submits, or
prints the private key.

Live public RPC reconciliation proved the keyless configuration
`{canReadRefund:true,canAttest:false}` without the host key; a transient
RPC timeout also correctly returned both flags false. Hosted owner
matching and actual social-account claims must be independently verified
before advertising public readiness.
