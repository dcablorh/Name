# Real identity-bound Stellar Testnet candidate

**Status:** this is a separate, private candidate; the deployed fixture preview does not represent real GitHub/X recipients. The candidate's provider transport is tested with explicit mocks; no developer application credentials have been supplied and no actual social OAuth sign-in has been exercised. Do not advertise a provider as live until its official credentials, callback, and a real sender/recipient journey are independently verified.

## Start and configuration

Run `node api/real-payment-candidate-server.mjs` from the repository. The candidate API defaults to port 4174. It is not a separate public hosted frontend. Integrate the exported `createRealPaymentRouter` with the same-origin web server, session and authorization boundary before hosting.

Set the following in the host's secret environment manager; never commit values. A private local development mode is also supported only on loopback (`HOST=127.0.0.1`, `ALLOW_UNAUTHENTICATED_LOCAL_REAL_TESTNET=1`).

| Environment | Requirement |
|---|---|
| `ENABLE_REAL_IDENTITY_TESTNET=1` | Explicit real provider-chain candidate gate |
| `PREVIEW_ACCESS_TOKEN` | Strong private Basic access credential, same existing preview policy |
| `REAL_TESTNET_APP_ORIGIN` | Exact HTTPS same-origin base URL (HTTP only localhost). Set actual deployment URL. |
| `REAL_IDENTITY_ESCROW_CONTRACT` | Deployed Stellar Testnet escrow contract address |
| `REAL_IDENTITY_ATTESTER_CONTRACT` | Its configured Protocol 30 ML-DSA attester contract address |
| `REAL_IDENTITY_ATTESTER_PKCS8_B64` | Persistent server-owned ML-DSA-65 signing key matching the configured attester. Provision securely in environment manager; never a user's wallet key. |
| `REAL_IDENTITY_COMMITMENT_SECRET_HEX` | Persistent 32-byte CSPRNG secret encoded as 64 lowercase hex characters. Loss/rotation makes old identity commitments unclaimable; keep protected backup/rotation plan. |
| `REAL_IDENTITY_READ_SOURCE` | Optional public funded Testnet G-address for contract read simulations |
| `REAL_IDENTITY_MAX_FEE_STROOPS` | Optional bounded network fee configuration; consult chain adapter |
| `REAL_GITHUB_CLIENT_ID`, `REAL_GITHUB_CLIENT_SECRET` | Official GitHub OAuth App credentials; OAuth app owner must authorize setup |
| `REAL_GITHUB_REDIRECT_URI` | Exactly `https://<host>/api/real/github/callback` registered in app |
| `ENABLE_REAL_X_PROVIDER=1` | Explicit metered X API approval gate; do not enable without budget/owner approval |
| `REAL_X_CLIENT_ID`, `REAL_X_CLIENT_SECRET` | Official X confidential OAuth2 client credentials |
| `REAL_X_APP_BEARER_TOKEN` | X app-only public username lookup bearer token |
| `REAL_X_REDIRECT_URI` | Exactly `https://<host>/api/real/x/callback` registered in X developer project |

Use **Stellar Testnet only** and native test XLM. No Mainnet address/network switch and no fiat or real funds. X API access may be metered, restricted by plan or credit, and requires separate approval and credentials. GitHub and X are independent. Missing credentials do not silently fall back to fixture OAuth. If chain and read source are configured but attester or provider credentials are absent, read and eligible sender-signed refund remain available. A status result showing configured provider is not a successful OAuth live verification.

## Security and lifecycle

1. Sender supplies exact social platform/username, own public G-address, and decimal amount (up to 25 test XLM). Provider's fixed public endpoint resolves canonical username to an immutable stable provider user ID. Strict normalization rejects malformed handles, organizations on GitHub, and unexpected canonical login responses. X IDs remain strings, not JavaScript numbers.
2. Server generates random payment ID, computes HMAC-SHA256 over domain/version, platform, stable ID, original sender, and payment ID. Each payment commitment is unlinkable to another payment commitment from the same recipient using public chain data alone; this is not a general anonymity guarantee because chain addresses and social-provider requests are observable to their respective parties. The sender reviews exact amount and recipient handle and signs exact prepared Testnet XDR with their own wallet.
3. Server accepts one same-session, unexpired review and exact signed envelope; adapter validates expected source/exact transaction hash, chain/token/network, and sends once. Server never requests a seed, stores a user wallet secret, signs arbitrary user transactions or holds user funds. Deposit becomes claimable only after on-chain confirmation.
4. Share URL is `/#real/claim/<sender G>/<payment ID hex>`. The immutable escrow record, not an ephemeral database, identifies the payment across restarts. The recipient chooses the correct provider and a wallet public G-address, completes actual provider OAuth, and proves ownership of the committed stable identity. Claim OAuth state, PKCE and session are short-lived, one-use, provider-specific, and bound to the exact payment, wallet, and snapshot. The personal account may have renamed; same recycled username but different immutable account ID is denied. OAuth access tokens and stable IDs are not retained in session after matching.
5. Wallet owner signs the exact SEP-53 challenge (purpose, Testnet, escrow, token, sender, payment ID, recipient wallet, amount, expiry, nonce). The server independently verifies Ed25519. A second explicit reviewed transaction signature is needed to claim; the server-managed ML-DSA attester signs only the validated commitment/recipient invocation. No wallet secret leaves the signing wallet.
6. Seven-day expiry uses contract ledger time to gate claim/refund. The original sender can sign an eligible refund, independent of social OAuth and attester key. Public payment reads omit the identifier commitment and private social ID. Confirmed terminal state and exact transaction status come from chain; no blind retry after ambiguous submission.

Temporary review, OAuth, and wallet proof sessions are single-instance, in-memory and invalidate on restart; restart the verification from stable link. The app needs shared session/consumption and durable attempt record storage for multiple instances, and secure secrets rotation/backups. Before submitting, client should retain exact public transaction hash/payment key and envelope expiration locally, poll after ambiguity, never automatically resubmit or generate a replacement payment. Only after confirmed failure/expiration and chain read-back should it offer a fresh human-reviewed action. A previous pending signed transaction may still settle. On-chain same-key claim/refund remains single-use. Current quota caps are process-local; deployment restart resets them. The private gate, application origin, bounded request/session/provider caps (32/provider actions per process/hour, 12/IP/hour, X 8/hour), short-lived state and one-time review are required, but not public-abuse protection. An internet-scale beta needs authenticated per-user quotas, shared persistent rate limits, bounded RPC traffic, monitoring and a provider privacy policy.

If a browser-local wallet is added, use nonexportable WebCrypto Ed25519 private CryptoKey stored on that origin with explicit recovery/loss warning, or an independently tested wallet extension. Never ask for recovery phrases, seeds or private keys. Signing with browser keys requires domain-bound message hashing per SEP-53, exact XDR hash signature and adding only that signature to the reviewed envelope. The wallet requires funded Testnet XLM for network fees and account setup; a faucet must be explicit, capped, and only Testnet. Mobile hardware/extension support must be verified.

## HTTP surface

- GET `/api/real/status`: enabled/configured provider readiness and chain metadata.
- GET `/api/real/payment/:sender/:paymentId`: public chain payment state, claimable/refundable.
- POST `/api/real/open/review`: `{platform,handle,sender,amount}`. Returns `{review}` with exact XDR, expected source/action/amount, hash, fee, and expiry.
- POST `/api/real/claim/start`: `{platform,sender,paymentId,wallet}` returns official OAuth authorization URL.
- GET `/api/real/github/callback`, `/api/real/x/callback`: consumes provider OAuth state and redirects to share URL on verification (no OAuth tokens/codes in redirect).
- GET `/api/real/claim/status/:sender/:paymentId`: only same-session verification/wallet challenge details.
- POST `/api/real/claim/wallet-proof`: `{sender,paymentId,signature}`, SEP-53 proof.
- POST `/api/real/claim/review`, `/api/real/refund/review`: `{sender,paymentId}` returns reviewed transaction.
- POST `/api/real/submit`: `{reviewId,signedEnvelopeXdr}`, no arbitrary XDR/secret/token inputs. Returns exact expected transaction hash and status (including UNKNOWN).
- GET `/api/real/transaction/:hash`: chain receipt lookup.

## References and verification

- GitHub OAuth App authorization: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
- GitHub user lookup: https://docs.github.com/en/rest/users/users
- X public lookup: https://docs.x.com/x-api/users/get-user-by-username
- X API access and billing: https://docs.x.com/x-api/introduction
- X OAuth2 authorization code with PKCE: https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token
- Stellar SEP-53: https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md

Run `npm --prefix api test`. Tests cover official SEP-53 vector, stable-ID ownership, per-payment commitment isolation, provider scope, X metered opt-in, X integer ID precision, cross-provider replay, same-session OAuth, stale callback race, exact wallet challenge, review replay/expiry, wrong identity and wrong signatures, restart recovery, early refund refusal, recovery when provider or attester unavailable, exact reviewed input, ambiguous submission and strict HTTP gate. These are **mock provider/chain transport integration checks** plus genuine SEP-53 cryptography. Separate Stellar SDK and Testnet adapter evidence must be reported separately. Before inviting actual recipients, complete official live provider sign-in and real Testnet wallet open/claim/refund through the integrated UI. No live social provider outcomes are claimed here.
