# Relayname API — Sandbox and identity-proof boundary

A dependency-free sandbox HTTP backend with an optional Stellar SDK prepare tool for the Full Orbit social-handle payment prototype.
All payment balances, settlement, identity fixtures and transaction history under
`/api/payments` are **simulation only**. The server never reads or controls a real
wallet balance, signs or sends a transaction, asks for a wallet seed, or claims that
simulated identity ownership was verified by an external service.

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
