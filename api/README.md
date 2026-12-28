# Relayname API — Sandbox and identity-proof boundary

A dependency-free sandbox HTTP backend with an optional Stellar SDK prepare tool for the Full Orbit social-handle payment prototype.
All payment balances, settlement, identity fixtures and transaction history under
`/api/payments` are **simulation only**. The separately gated
`/api/testnet/demo` creates an actual Testnet fixture escrow (described below). The sandbox never reads or controls a real wallet balance, signs or sends a transaction,
asks for a wallet seed, or claims that simulated identity ownership was verified
by an external service. Only the separately gated live demonstration signs fixed
Testnet transactions using ephemeral demo-owned keys.

## Local start

From the project root (Node.js 22+):
```sh
npm --prefix api ci --ignore-scripts
npm --prefix api test
node api/server.mjs
```
The default port is 4173 (`PORT`/ `HOST` override).
Build the web app into `web/dist` before starting; the same server will serve the
built SPA. `WEB_ROOT` overrides that static directory. Payment API and UI are same-origin;
no CORS or external service is needed for the simulated path.

To exercise refunds quickly in a local sandbox:
```sh
SANDBOX_TTL_SECONDS=10 node api/server.mjs
```
Default simulated escrow expiry is 30 days. A server-issued, HttpOnly SameSite=Lax
session cookie scopes each simulated sender's balance and payments. Writes reject
cross-site requests. Data lives in process memory, expires after 24 hours without
use and is reset on restart. This is not persistent production storage or a
multi-user authentication system.

## API

All amounts are strings in USDC decimal notation. The server stores integer units
at seven decimal places and rejects nonpositive amounts, excessive precision,
unsupported assets and insufficient balance. Each new sandbox session begins
with 250.00 simulated USDC.

| Method and route | Request | Response |
|---|---|---|
| GET /api/status | — | mode, network, honest feature flags, balance, fixture identities, TTL |
| GET /api/payments | — | `{payments,balance}` for the sender's sandbox session |
| POST /api/payments | `{platform,handle,amount,asset:"USDC"}` | `{payment,balance}`; optional idempotency key |
| POST /api/payments/:id/challenge | `{claimant}` | `{challenge:{id,nonce,proof,wallet,claimant,paymentId,expiresAt,...}}` |
| POST /api/payments/:id/claim | `{claimant,challengeId,proof,wallet}` | `{payment,balance}` |
| POST /api/payments/:id/refund | `{}` | `{payment,balance}`; only pending and expired payments |

Payment record shape:
```json
{
  "id": "UUID",
  "platform": "github",
  "handle": "alice",
  "recipientId": "fixture:github:1001",
  "amount": "15.00",
  "asset": "USDC",
  "status": "pending",
  "state": "pending",
  "sender": "Sandbox sender",
  "claimant": null,
  "recipientLinked": false,
  "createdAt": "ISO timestamp",
  "expiresAt": "ISO timestamp",
  "settledAt": null,
  "refundable": false,
  "simulated": true,
  "transactionHash": null
}
```

`Idempotency-Key` on send is optional and scoped to the sender session. A retry
with equivalent normalized details returns the same payment without another
debit; changing the intent returns 409.

The built-in fictional fixtures are listed by status; use GitHub Alice
(`fixture:github:1001`) to demonstrate escrow and GitHub Bob
(`fixture:github:1002`) to demonstrate a modeled already-linked recipient.
X Alice is a different identity even though its handle is the same. Unknown
handles are eligible for a simulated pending draft but cannot be claimed with
self-asserted names. Any unclaimed expired simulated payment is refunded to
its original sender session exactly once.

The challenge binds its one-time proof and nonce to the sandbox session, exact
payment, stable fixture ID, wallet alias and expiry. A two-step claim rejects
wrong wallet, wrong fixture, wrong payment, stale challenge, duplicate settlement
and tampered proof. The short form `{claimant:"fixture:github:1001"}` is a convenience
fixture-only route for the demo: it explicitly selects a built-in fictional
identity, never a real provider account. It is not an authentication method and
must not exist in a live transaction path.

All API failures have `{error:{code,message}}`.

## Real GitHub adapter: prepare-only, off by default

Separately from fixtures, this server implements a GitHub OAuth browser ceremony
and a real classic Stellar public-key challenge. It is not connected to a
payment mutation nor an on-chain registry.

To enable for a separately authorized test with your own OAuth application:
```
ENABLE_GITHUB_OAUTH=1
GITHUB_CLIENT_ID=<app-client-id>
GITHUB_CLIENT_SECRET=<server-only-secret>
GITHUB_REDIRECT_URI=https://your-owned-host.example/api/oauth/github/callback
SECURE_COOKIE=1
IDENTITY_COMMITMENT_SECRET_HEX=<64 lowercase hex digits, private per deployment>
```
The callback URL must exactly match the configured route and provider app.
HTTP is permitted only for localhost callbacks. HTTPS is needed elsewhere.
Do not commit credentials. No OAuth credentials are provided in this project.
Omit `ENABLE_GITHUB_OAUTH` to keep all real-provider endpoints disabled.
Omission of the commitment secret makes the commitment stable only until server
restart, inappropriate for production. Never publish this secret.

1. POST `/api/oauth/github/start` with `{handle,wallet}` where wallet is a valid
   classic Stellar G-address. The server verifies its StrKey checksum, returns
   a short-lived authorization URL, and stores one-time server state plus PKCE
   verifier scoped to this browser session.
2. The user visits that URL and explicitly authorizes their GitHub account.
   The fixed callback `/api/oauth/github/callback` consumes the state before
   exchanging the authorization code at GitHub. It calls authenticated `GET
   /user` and checks the actual account type, login and stable numeric ID. For a future
   payment-linked verification flow, the internal adapter also accepts a server-
   stored expected immutable ID; an account rename then remains valid, but a
   recycled username with a different ID is rejected. Never read the expected ID
   from the browser request.
   It rejects a different account or expired/mismatched state and does not
   retain the provider access token, email or profile payload.
3. Callback returns `walletChallenge` with exact message bytes to sign using
   the G-address's Ed25519 key. POST `/api/oauth/github/wallet-proof` with
   `{challengeId,signature}` (canonical standard base64 of 64-byte raw signature).
   The message domain-separates and binds the account ID, verified login,
   wallet, nonce, challenge ID and expiry. It is single-use, including
   invalid signature attempts. The server uses Node crypto for verification,
   returns a deployment-secret-bound identity commitment upon success, and
   does not write any transaction.

This adapter uses raw UTF-8 challenge signing, not SEP-53 prefixed signing.
Wallets exposing only SEP-53 need a compatible proof adapter; contract wallets
and ML-DSA signers use their own contract authorization interfaces.
Passkey, ML-DSA, x402 and blockchain flags are false/not integrated here until
actual code and network evidence are wired by the project. The provider adapter's
automated integration tests inject a fake HTTP transport; they do **not** verify
a real GitHub login. The Ed25519 test uses an ephemeral, locally generated
keypair and verifies a real signature with no account funded or submitted.

## Real testnet integration boundary

A live demo must use a **separate** mode and chain adapter, never reuse the fixture
authorization or place real funds into the simulated ledger:

- Resolve social handles to a provider-verified immutable account ID **before
  accepting a real deposit**. The handle is a display alias, not the ownership
  key. A missing or ambiguous provider identity must be reported rather than
  binding real funds to an unverified mutable username. Use an authenticated
  provider attestation and a signed claimant-wallet proof bound to the specific
  escrow record, network, asset, amount and expiry.
- A registry should preserve the stable provider ID mapping across username
  changes and require newly verified authorization for wallet changes. A
  recycled username cannot claim funds locked for an older account ID.
  The opaque commitment is pseudonymous, not a zero-knowledge proof or
  guaranteed anonymity. Keep private mapping data, raw email and provider
  tokens off-chain; document attester trust and recovery/key rotation.
- The Rust Soroban escrow should own balance effects: require sender authorization,
  transfer a separately validated Stellar asset contract, enforce unique claims,
  expiration and sender refunds atomically. Store claim challenges/nonces and
  attestation expiry in the signed intent. Test unauthorized claims, duplicate
  settlement, wrong token, recipient, amount, wallet and network.
- A high-value authorization path using Protocol 30 CAP-87 ML-DSA-65 must verify
  the signature over the same exact action explicitly authorized by its owner.
  Post-quantum smart-account authorization does not make OAuth, the fee-paying
  envelope, classic wallets, provider transport, or other recovery keys
  automatically quantum-resistant.
- For genuine testnet integration, prepare unsigned transactions from the contract
  binding and simulate using Stellar RPC. Show the actual chain, escrow contract,
  asset/issuer, amount, recipient and fee before wallet approval. The user
  independently signs on a testnet wallet; after submission show verified RPC
  confirmation and transaction hash, never a generated hash.
- Do not retain signing keys on the backend. Production needs durable shared
  state, real user authentication, rate limits, provider quotas, replay-safe
  nonce storage, recovery and monitoring; testnet success is not a production
  audit. This API is intentionally restricted to demonstration state.

Provider docs:
- https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
- https://developers.stellar.org/docs/learn/fundamentals/contract-development/authorization
- https://stellar.org/quantum-readiness

## Unsigned Testnet transaction preparation tool

The pinned official `@stellar/stellar-sdk 17.3.0` supports Protocol 30. Run
`node api/testnet-prepare.mjs <intent.json>` with the format below **only
when the escrow contract and its dependencies have been deployed to Stellar
Testnet**. The tool exclusively contacts the official Stellar Testnet RPC,
checks the network passphrase and contract's real `config()` against the
expected identity attester and token contract, then simulates the invocation
and prepares the unsigned transaction envelope. It validates the exact
invocation, fee source, sequence, time bounds, empty signatures, and configured
fee ceiling. It cannot submit or sign and has no exposed HTTP route. Simulation
does not verify social ownership or grant permission to spend; independently
obtained sender, claimant and attester authorization are still mandatory.

```json
{
  "config": {
    "escrowContract": "<deployed C-address>",
    "tokenContract": "<exact expected token C-address>",
    "attester": "<expected identity attester G-or-C-address>",
    "maxFeeStroops": "10000000"
  },
  "intent": {
    "action": "open",
    "source": "<fee payer G-address>",
    "sender": "<sender G-or-C-address>",
    "paymentId": "<unique nonzero 32-byte lowercase hex>",
    "commitment": "<properly verified recipient commitment hex>",
    "amountUnits": "10000000",
    "expiresAt": "<unix seconds as integer string>"
  }
}
```

`amountUnits` is the exact integer contract token amount; the caller must
independently verify token metadata/decimals before conversion. For `claim`,
supply `paymentId`, `sender`, `commitment`, and the verified `recipient`
address (G or C); for `refund` supply `paymentId` and `sender`. All calls
still need a funded Testnet fee source G-address. The tests instantiate the
SDK to encode real XDR and decode it back, while injecting simulated RPC
responses; the tool itself does not claim a successful network deployment.

## Real on-chain Testnet fixture demo (private preview)

The independent live demo runs **actual Stellar Testnet transactions**, not the
simulated USDC ledger above. It supports one fixed escrow of **1 test XLM**
per temporary browser session. A faucet funds a newly generated temporary sender;
that sender creates a separate temporary recipient account with 5 test XLM
for reserve/fees. The server deploys fresh dedicated escrow and ML-DSA-65
attester contract instances using the reviewed, SHA-256-pinned WASM artifacts.
The deposit uses test XLM only. The claimant is a synthetic GitHub Alice
fixture, **not a logged-in real social account**; neither recipient nor sender
is a visitor's wallet. The claim uses genuine on-chain Protocol 30 ML-DSA
authorization by the ephemeral fixture attester. After 180 seconds from the
network ledger's timestamp, an unclaimed escrow becomes refundable by its
temporary sender.

The initial Open and later Claim or Refund each require the visitor to review
and separately confirm a short-lived one-time action. The backend accepts
no user-supplied recipient, wallet, asset, amount, key, XDR, operation,
network or RPC endpoint. Network passphrase is checked against Stellar
Testnet, and the fee is capped. Successful state transitions require both
a confirmed transaction and verification of transfer event and escrow state.
No mainnet transaction path exists.

### Hosted private deployment

Build from the project root on Node 24.24+ with dependencies in both api and
stellar subprojects. Serve HTTPS only (for example, via a hosting provider's
TLS proxy) and keep the preview private.

```sh
npm run setup
# Set these in the host's private environment variables (not in git/URL/client):
ENABLE_LIVE_TESTNET_DEMO=1
PREVIEW_ACCESS_TOKEN=<random secret at least 32 characters>
SECURE_COOKIE=1
# Bind the app to the host-provided port; default HOST is 0.0.0.0.
node api/server.mjs
```

If the private access token is configured, **all pages and API routes** prompt
for HTTP Basic auth. The sole unauthenticated liveness route, `GET /healthz`,
returns only `{"ok":true}` and is suitable for host health checks. Username is `preview`; password is the secret configured
on the server. Authentication compares SHA-256 credential digests in constant
time. Never send a credential embedded in the link or JavaScript. Without the
private token, hosted live Testnet is disabled even if the enable flag is set.
The host should be one long-lived instance: in-process sessions, ephemeral
keys, and quotas cannot be shared across replicas. An instance restart or
sleep can lose the temporary Testnet keys. The visitor must open a fresh
session if that happens; only test tokens are ever at risk.

For an explicit **local loopback-only** test (no Basic auth):
```sh
HOST=127.0.0.1 ENABLE_LIVE_TESTNET_DEMO=1 ALLOW_UNAUTHENTICATED_LOCAL_TESTNET_DEMO=1 node api/server.mjs
```
The local bypass requires both the declared loopback bind and a loopback
connection. It does not enable an unauthenticated hosted preview.

| Route | Data |
|---|---|
| GET /api/testnet/demo | Current session-only demo state, public transaction receipts, expiry, allowed actions. No mutation. |
| POST /api/testnet/demo/review | `{"action":"open"}`, `claim` or `refund`; returns exact review and 60-second one-time ID. No mutation. |
| POST /api/testnet/demo/confirm | `{"reviewId":"..."}`; consumes review and starts a bounded background action, returns HTTP 202. Poll GET to view confirmed result. |

The service restricts each browser to one run, two concurrent jobs, at most
eight fresh runs per hour globally, three new runs per source IP per hour,
twenty new runs per process lifetime, twelve review attempts per minute
and five total confirmed actions per session. Quotas are process-local,
not a durable distributed limit. No user secrets, social tokens or real
wallets are collected. Temporary key objects live only in process memory;
they are dropped on successful settlement, uncertain/error exit, server close
or 15 minutes after escrow expiry. Pending/unknown submission hashes remain
visible; there is no automatic rebroadcast or retry. A failed action with no
successful/unknown settlement can be reviewed again. A refund may require
waiting a few seconds after the local countdown for the authoritative ledger
time.

This is a fixture-only hackathon preview, not production custodial wallet
infrastructure. Production requires real provider identity and wallet
ownership verification, independently authorized signing, durable state,
distributed rate limits, robust transaction reconciliation and key-management
review. Live GitHub verification remains disabled until OAuth credentials
and a compatible wallet proof signer are supplied. Passkey onboarding,
x402 and cross-chain USDC are not implied by a successful fixture run.

### Verified live HTTP fixture receipt

The private-gated local HTTP path was executed end-to-end on 2026-12-28.
See `evidence/live-demo-http-claim.json` for the public Testnet-only transaction
hashes and exact transfer and negative-check results. It contains no preview
credential, seed, private key, cookie, or real identity. The earlier second
faucet-indexing issue is avoided by one faucet plus a bounded ephemeral
recipient create-account transaction. The integrated API path claims test
XLM; no real OAuth login or customer balance was involved.

To reproduce the real HTTP flow from a private local instance, explicitly run
one of these commands. They request free Testnet faucet tokens and submit
fixed test-only transactions; they are **not** part of the default offline
tests. The refund variant waits for the real 180-second expiry. Public receipt
JSON appears on stdout; progress appears on stderr.

```sh
node api/live-testnet-smoke.mjs --testnet-only claim
node api/live-testnet-smoke.mjs --testnet-only refund
```

The separate live HTTP refund flow also completed on 2026-12-28.
See `evidence/live-demo-http-refund.json`: early refund review denied,
180-second ledger expiry reached, then confirmed refund with exact transfer
of 1 test XLM from escrow to the original ephemeral sender. The receipt
contains public Testnet metadata only.

### Hosted preview and dependency security verification

The private hosted Render preview was exercised on 2026-12-28. Signed-out
requests received 401; generic liveness returned 200; authenticated HTML,
assets, sandbox status, Secure HttpOnly cookie and verified historical
evidence passed. The visitor's separate reviewed Testnet open and claim
completed with all eight transactions confirmed. See
`evidence/live-demo-hosted-claim.json` for public transaction hashes and
verified checks. No visitor funds or real identity were used.

Both SDK packages pin axios 1.20.0 transitively. We explicitly override it
to exact **1.23.0** in both manifests/locks, without changing the SDK versions.
This fixes the dependency warnings for
[CVE-2026-139876 / GHSA-6746-99mh-37fc](https://github.com/advisories/GHSA-6746-99mh-37fc)
(high: conditional Node denial of service requiring a separate prototype
pollution primitive and fetch/AbortSignal cleanup) and
[CVE-2026-144616 / GHSA-26pv-57r2-4g6r](https://github.com/advisories/GHSA-26pv-57r2-4g6r)
(moderate: attacker-controlled request path redirect/leak through a slash-only
base URL). No such exploit is demonstrated in Relayname; production SDK
imports use the default fetch client, not its optional axios compatibility
client, and the live fixture only contacts fixed verified Testnet endpoints.
The override eliminates the known vulnerable installed version anyway.
The patched locks changed axios only and removed its obsolete proxy-from-env
dependency; both suites and fresh Testnet reads of exact hosted deposit/claim
events passed, and both npm audits found zero known vulnerabilities.
This does not replace a security audit or make real-money use safe.
