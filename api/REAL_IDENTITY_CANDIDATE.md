# Real identity-bound Stellar Testnet candidate

**Status:** real provider routes are now mounted on the primary API server as well as the private standalone candidate. The deployed fixture preview does not represent real recipients. The provider orchestration is tested with explicit mock transport; no developer application credentials have been supplied and no actual social OAuth sign-in has been exercised. GitHub Gist verification can work without developer credentials, but its end-to-end social proof remains to be exercised against an actual user-created gist. Do not advertise a live provider until the real sender/recipient journey is independently verified.

## Start and configuration

Run `node api/server.mjs` for integrated web/API, default port 4173. `TESTNET_ONLY_UI=1` (also the production default unless explicitly disabled) exposes only actual chain routes and historical chain evidence; `/api/status` returns `mode: "testnet"`, no synthetic balance or fixture list, and legacy simulated payment, fixture and proof-only routes are disabled. Development-only legacy tests use the nonproduction default or explicit `TESTNET_ONLY_UI=0`. Standalone API development entry remains `node api/real-payment-candidate-server.mjs` on 4174.

Set the following in the host's secret environment manager; never commit values. A private local development mode is also supported only on loopback (`HOST=127.0.0.1`, `ALLOW_UNAUTHENTICATED_LOCAL_REAL_TESTNET=1`).

| Environment | Requirement |
|---|---|
| `TESTNET_ONLY_UI=1` | Judge release gate; simulated payment APIs disabled (production default) |
| `ENABLE_REAL_IDENTITY_TESTNET=1` | Explicit real provider-chain candidate gate |
| `PREVIEW_ACCESS_TOKEN` | Strong private Basic access credential; remains required outside explicitly public surfaces when configured |
| `PUBLIC_REAL_TESTNET=1` | Optional owner-approved public release mode, only with Testnet-only UI. Public landing/status/evidence/real routes. No faucet or user-key signing endpoints. |
| `REAL_TESTNET_APP_ORIGIN` | Exact HTTPS same-origin base URL (HTTP only localhost). Set actual deployment URL. |
| `REAL_IDENTITY_ESCROW_CONTRACT` | Deployed Stellar Testnet escrow contract address |
| `REAL_IDENTITY_ATTESTER_CONTRACT` | Its configured Protocol 30 ML-DSA attester contract address |
| `REAL_IDENTITY_ATTESTER_PKCS8_B64` | Persistent server-owned ML-DSA-65 signing key matching the configured attester. Provision securely in environment manager; never a user's wallet key. |
| `REAL_IDENTITY_COMMITMENT_SECRET_HEX` | Persistent 32-byte CSPRNG secret encoded as 64 lowercase hex characters; direct secret mode only. Loss/rotation makes old commitments unclaimable; keep secure backup. |
| `REAL_IDENTITY_ROOT_SECRET_HEX` | Alternative direct-mode replacement: one persistent 32-byte random lowercase hex root (64 chars), from which independent attester seed and commitment HMAC secret derive with HKDF. |
| `REAL_IDENTITY_ROOT_A_HEX`, `REAL_IDENTITY_ROOT_B_HEX` | Alternative root input: two independent 16-byte random lowercase hex halves (32 chars each); never mix root and direct credentials. |
| `REAL_IDENTITY_READ_SOURCE` | Optional public funded Testnet G-address for contract read simulations |
| `REAL_IDENTITY_MAX_FEE_STROOPS` | Optional bounded network fee configuration; consult chain adapter |
| `ENABLE_REAL_GITHUB_GIST=1` | Real public GitHub Gist ownership challenge; no OAuth app credentials required for this method |
| `REAL_GITHUB_CLIENT_ID`, `REAL_GITHUB_CLIENT_SECRET` | Official GitHub OAuth App credentials; OAuth app owner must authorize setup |
| `REAL_GITHUB_REDIRECT_URI` | Exactly `https://<host>/api/real/github/callback` registered in app |
| `ENABLE_REAL_X_PROVIDER=1` | Explicit metered X API approval gate; do not enable without budget/owner approval |
| `REAL_X_CLIENT_ID`, `REAL_X_CLIENT_SECRET` | Official X confidential OAuth2 client credentials |
| `REAL_X_APP_BEARER_TOKEN` | X app-only public username lookup bearer token |
| `REAL_X_REDIRECT_URI` | Exactly `https://<host>/api/real/x/callback` registered in X developer project |
| `REAL_SOCIAL_DIRECTORY_DURABLE=1` | Operator attests actual persistent private disk/database; no ephemeral free-host filesystem |
| `REAL_SOCIAL_DIRECTORY_PATH` | Absolute path on persistent private disk to SQLite directory; no in-memory implementation |
| `REAL_SOCIAL_DIRECTORY_SECRET_HEX` | Independent persistent 32-byte secret encrypting stable IDs and keyed fingerprints |
| `REAL_TELEGRAM_CLIENT_ID`, `REAL_TELEGRAM_CLIENT_SECRET`, `REAL_TELEGRAM_REDIRECT_URI` | Approved Telegram OIDC application, exact HTTPS callback `/api/real/telegram/callback` |
| `REAL_TIKTOK_CLIENT_ID`, `REAL_TIKTOK_CLIENT_SECRET`, `REAL_TIKTOK_REDIRECT_URI` | Approved TikTok Login Kit, exact HTTPS callback `/api/real/tiktok/callback`, user.info.profile approval |

Use **Stellar Testnet only** and native test XLM. No Mainnet address/network switch and no fiat or real funds. X API access may be metered, restricted by plan or credit, and requires separate approval and credentials. GitHub Gist, GitHub OAuth and X OAuth are independently gated. Missing credentials do not silently fall back to fixture OAuth. If chain and read source are configured but attester or provider credentials are absent, read and eligible sender-signed refund remain available. A status result showing configured provider is not a successful OAuth live verification.

## Security and lifecycle

1. Sender supplies exact social platform/username, own public G-address, and decimal amount (up to 25 test XLM). Provider's fixed public endpoint resolves canonical username to an immutable stable provider user ID. Strict normalization rejects malformed handles, organizations on GitHub, and unexpected canonical login responses. X IDs remain strings, not JavaScript numbers.
2. Server generates random payment ID, computes HMAC-SHA256 over domain/version, platform, stable ID, original sender, and payment ID. Each payment commitment is unlinkable to another payment commitment from the same recipient using public chain data alone; this is not a general anonymity guarantee because chain addresses and social-provider requests are observable to their respective parties. The sender reviews exact amount and recipient handle and signs exact prepared Testnet XDR with their own wallet.
3. Server accepts one same-session, unexpired review and exact signed envelope; adapter validates expected source/exact transaction hash, chain/token/network, and sends once. Server never requests a seed, stores a user wallet secret, signs arbitrary user transactions or holds user funds. Deposit becomes claimable only after on-chain confirmation.
4. Share URL is `/#real/claim/<sender G>/<payment ID hex>`. The immutable escrow record, not an ephemeral database, identifies the payment across restarts. The recipient chooses the correct provider and a wallet public G-address, completes actual provider OAuth, and proves ownership of the committed stable identity. Claim OAuth state, PKCE and session are short-lived, one-use, provider-specific, and bound to the exact payment, wallet, and snapshot. The personal account may have renamed; same recycled username but different immutable account ID is denied. GitHub Gist alternative requires the recipient to manually create a new accessible gist with one file named `tagnym-claim.txt`, comprising only the random opaque challenge (no address or social identifiers); it verifies official GitHub API owner ID, exact content, creation timestamp, one file, no truncated result, no arbitrary URL or raw redirect. A single trailing line feed from the editor is accepted. Public or secret/unlisted gist is visible to anyone with the URL. User may delete it after verification; gist content does not authorize payment alone. One failed proof consumes challenge; restart before trying again. OAuth access tokens and stable IDs are not retained in session after matching.
5. Wallet owner signs the exact SEP-53 challenge (purpose, Testnet, escrow, token, sender, payment ID, recipient wallet, amount, expiry, nonce). The server independently verifies Ed25519. A second explicit reviewed transaction signature is needed to claim; the server-managed ML-DSA attester signs only the validated commitment/recipient invocation. No wallet secret leaves the signing wallet.
6. Seven-day expiry uses contract ledger time to gate claim/refund. The original sender can sign an eligible refund, independent of social OAuth and attester key. Public payment reads omit the identifier commitment and private social ID. Confirmed terminal state and exact transaction status come from chain; no blind retry after ambiguous submission.

Public mode is opt-in only. It enables public landing, status, actual chain read/review/submit routes, not sandbox. It bounds actual real API requests globally (90 reads/minute, 24 writes/minute, max 8 simultaneous requests), and preserves per-session/provider request limits; no server-funded user account or automatic faucet. Provider quota currently aggregates socket IP, so a reverse proxy may combine users (conservative throttling rather than trusting spoofable headers). Paid X requires separate opt-in. Public deployment should be treated as a limited hackathon preview; the in-memory caps are not robust across multiple instances/restarts.

Temporary review, OAuth, and wallet proof sessions are single-instance, in-memory and invalidate on restart; restart the verification from stable link. The app needs shared session/consumption and durable attempt record storage for multiple instances, and secure secrets rotation/backups. Before submitting, client should retain exact public transaction hash/payment key and envelope expiration locally, poll after ambiguity, never automatically resubmit or generate a replacement payment. Only after confirmed failure/expiration and chain read-back should it offer a fresh human-reviewed action. A previous pending signed transaction may still settle. On-chain same-key claim/refund remains single-use. Current quota caps are process-local; deployment restart resets them. The private gate, application origin, bounded request/session/provider caps (32/provider actions per process/hour, 12/IP/hour, X 8/hour), short-lived state and one-time review are required, but not public-abuse protection. An internet-scale beta needs authenticated per-user quotas, shared persistent rate limits, bounded RPC traffic, monitoring and a provider privacy policy.

If a browser-local wallet is added, use nonexportable WebCrypto Ed25519 private CryptoKey stored on that origin with explicit recovery/loss warning, or an independently tested wallet extension. Never ask for recovery phrases, seeds or private keys. Signing with browser keys requires domain-bound message hashing per SEP-53, exact XDR hash signature and adding only that signature to the reviewed envelope. The wallet requires funded Testnet XLM for network fees and account setup; a faucet must be explicit, capped, and only Testnet. Mobile hardware/extension support must be verified.

## One-time private host provisioning

When the immutable Testnet contract configuration has not been set, an operator can provision from the host-owned attester key without ever seeing/exporting that key. This is disabled by default. Set `ENABLE_REAL_TESTNET_PROVISION=1` and a distinct random `REAL_TESTNET_PROVISION_TOKEN` (32–256 non-whitespace characters, **not** the shared preview token). Configure the root secret or direct attester secret inside host secret manager. Open `/admin/testnet-provision` on the exact HTTPS deployment, enter the dedicated token in its password field, review the explicit Testnet-only action, then confirm once. The browser does not persist the token, the API compares its digest in constant time, and server logs are limited to whitelisted public transaction hashes, addresses and status. No provider token, user key, attester secret, or authorization material is returned. The page sends no transaction before confirm. The operator action creates/funds one disposable Testnet deployer and deploys the reviewed contracts; it creates no user payment.

After completion, copy only the returned public attester contract, escrow contract, and read source into `REAL_IDENTITY_ATTESTER_CONTRACT`, `REAL_IDENTITY_ESCROW_CONTRACT` and `REAL_IDENTITY_READ_SOURCE`, disable the provisioning flag and remove its dedicated token. If the job is interrupted, inspect exact public logs and chain hashes before any further action; do not resubmit blindly. One-attempt state and reviews are process-local; a host restart loses these guards. Ensure provisioning flag is off after the approved run; retain the protected root secret across deploys and never rotate it casually. Existing configured contracts disable provisioning route regardless of flag. No startup automatic deployment.

## Directory providers

Telegram and TikTok do not have a dependable arbitrary public username-to-stable-ID lookup in these official integrations. Instead, a recipient explicitly consents to enrolling their verified handle through official OAuth. A protected durable directory stores the handle, app-specific encrypted stable ID, fingerprint, verification time and conflict history; a recipient mapping expires after 15 minutes. Sending requires a recent exact mapping. It is not a live username lookup, so a username change can occur within that short window. Renaming deactivates the previous mapping on re-enrollment; a previously verified conflicting identity quarantines the handle. Claim always independently verifies the same stable account and app realm against the on-chain commitment, not the handle or directory row. Old payments remain recoverable via wallet-signed refund when provider access is lost. Without configured durable storage/secret or approved app credentials, these providers are disabled rather than simulated. Do not enable directory providers on an ephemeral instance. The private directory requires a data retention/deletion policy before a public launch.

## HTTP surface

- GET `/api/real/status`: enabled/configured provider readiness and chain metadata.
- GET `/api/real/payment/:sender/:paymentId`: public chain payment state, claimable/refundable.
- POST `/api/real/open/review`: `{platform,handle,sender,amount}`. Returns `{review}` with exact XDR, expected source/action/amount, hash, fee, and expiry.
- POST `/api/real/claim/start`: `{platform,sender,paymentId,wallet,method?}` returns official OAuth authorization URL (`method:'oauth'`) or GitHub Gist challenge (`method:'gist'`).
- POST `/api/real/claim/gist/verify`: `{sender,paymentId,gistId}` verifies actual gist owner and nonce.
- POST `/api/real/directory/enroll/start`: `{platform,consent:true}` returns provider authorization URL. Enrollment callback redirects to `/#real/enroll/:platform`.
- GET `/api/real/directory/enroll/status/:platform`: verification status for the same browser session.
- GET `/api/real/github/callback`, `/api/real/x/callback`, `/api/real/telegram/callback`, `/api/real/tiktok/callback`: consumes provider OAuth state and redirects to share URL on verification (no OAuth tokens/codes in redirect).
- GET `/api/real/claim/status/:sender/:paymentId`: only same-session verification/wallet challenge details.
- POST `/api/real/claim/wallet-proof`: `{sender,paymentId,signature}`, SEP-53 proof.
- POST `/api/real/claim/review`, `/api/real/refund/review`: `{sender,paymentId}` returns reviewed transaction.
- POST `/api/real/submit`: `{reviewId,signedEnvelopeXdr}`, no arbitrary XDR/secret/token inputs. Returns exact expected transaction hash and status (including UNKNOWN).
- GET `/api/real/transaction/:hash`: chain receipt lookup.

## References and verification

- GitHub OAuth App authorization: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
- GitHub user lookup: https://docs.github.com/en/rest/users/users
- GitHub Gist lookup and truncation: https://docs.github.com/en/rest/gists/gists
- X public lookup: https://docs.x.com/x-api/users/get-user-by-username
- X API access and billing: https://docs.x.com/x-api/introduction
- X OAuth2 authorization code with PKCE: https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token
- Stellar SEP-53: https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md

Run `npm --prefix api test`. Tests cover official SEP-53 vector, stable-ID ownership, per-payment commitment isolation, provider scope, X metered opt-in, X integer ID precision, cross-provider replay, same-session OAuth, stale callback race, exact wallet challenge, review replay/expiry, wrong identity and wrong signatures, restart recovery, early refund refusal, recovery when provider or attester unavailable, exact reviewed input, ambiguous submission and strict HTTP gate. Includes integrated release mode, no-OAuth Gist ownership, and directory enrollment with app-realm ID binding. These are **mock provider/chain transport integration checks** plus genuine SEP-53 cryptography. Separate Stellar SDK and Testnet adapter evidence must be reported separately. Before inviting actual recipients, complete official live provider sign-in and real Testnet wallet open/claim/refund through the integrated UI. No live social provider outcomes are claimed here.
