# Telegram and TikTok Testnet identity adapters (integration candidate)

These modules are implemented and locally tested with synthetic provider responses. They are **not currently a live payment flow**; they need server routing, configured official credentials, a durable directory, deployment, and successful live account/escrow tests. The existing GitHub/X route must not claim these are enabled merely because the modules exist.

## Why recipient enrollment is required

Telegram's OIDC token describes the consenting signed-in account. TikTok's authenticated user-info endpoint describes the account that granted the access token. Neither of these standard login interfaces provides a dependable arbitrary personal username-to-stable-ID lookup. Telegram Bot API public username lookups are not general personal-account lookups. Scraping, matching display names, SIM ownership, and unverified handle-based escrow are not substitutes.

The directory resolves **recently verified Tagnym recipients**, not necessarily the current social platform owner of a username. A recipient must explicitly enroll, using the official provider authorization code flow. Their authenticated stable subject and canonical username are bound to the payment, and the recipient must reauthenticate and prove their own Stellar wallet on claim. Renaming keeps the same account identity within its original registered OAuth application. A different account receiving the old name can never claim an already-open payment. Once a conflicting owner is observed the alias is permanently quarantined until an authorized, independently designed dispute/reassignment process exists. Expiring or superseded names are not payable. A fresh verification is not a guaranteed real-time platform lookup; before a payment, clearly present the enrollment timestamp, the exact recently verified account, and a recipient-provided out-of-band confirmation or signed enrollment link. Do not market arbitrary username-only sends as implemented.

## Modules and operation

- `real-telegram-provider.mjs`: fixed issuer and endpoints, confidential code exchange, S256 PKCE, per-flow state and nonce, RS256 signing key lookup, strict JWT claims/time checks, identity `sub` and normalized `preferred_username`. BotFather must keep default RS256; optional phone and messaging scopes are not requested. Telegram OIDC subject is opaque and treated as belonging to that OAuth deployment. Nonce must be present and match; if the real authorization endpoint fails to echo it, no claim is accepted.
- `real-tiktok-provider.mjs`: official confidential web flow, fixed endpoints, state, server exchange, minimal profile fields `open_id,username`; the token's open_id and profile's open_id must match, and both required scopes must be granted. Web flow follows the documented confidential client requirements; mobile/desktop PKCE parameters are not assumed to work for web.
- `real-social-directory.mjs`: SQLite file with transactional changes, encrypted stable IDs at rest, keyed owner fingerprints, strict channel/realm separation and 15-minute default verification expiry. No raw OAuth tokens, names, phone numbers, avatars or profile responses persisted. Only canonical public handle, encrypted stable ID, verification time, and keyed pseudonymous owner history retained. This is a **single-instance**, durable-file candidate: do not use ephemeral Render storage or multiple uncoordinated instances. Restrict file permissions and keep database and secret together across backups. Retention/disconnection policy and durable shared database are launch requirements.
- The service must retain state server-side only, bind state to session and chosen provider and operation, reject wrong/expired sessions before exchange, consume state atomically before exchange, rate-limit both enrollment and claim, and re-read the on-chain payment before signing. The adapters add a same-flow object replay guard; it is not a distributed replay database.
- Call registerVerifiedIdentity only with the internal result of successful server-side OAuth, never a requester-supplied identity object. Directory configuration must include immutable configured provider application realms, and the stable commitment namespace must account for provider and realm. Do not rotate OAuth applications or identity commitment keys while older claims remain open without migration/refund design. Do not expose raw stable IDs, tokens or directory dumps to browsers.

## Configuration and live evidence

1. Telegram: create/approve a project bot, choose Login Widget in BotFather, register exact HTTPS origin and callback, obtain client ID and secret; set RS256, and verify official code flow with test accounts.
2. TikTok: create a developer app, configure Login Kit Web and exact HTTPS callback, request/obtain approval for `user.info.basic` and `user.info.profile`, obtain client key/secret for correct sandbox or approved app. Use real consenting test users, not fabricated usernames.
3. Set credentials in host secret management, not repository; persist directory only to a private supported database/volume. Missing configuration disables provider. Run synthetic tests and live testnet-only send/claim between two consenting test accounts; wrong account and replay must fail, including after restart. Record sanitized proof references and screenshots, not login credentials.
4. Run `node --test api/real-social-providers.test.mjs` on Node 22+ (SQLite support required).

Official sources checked 2026-12-28:
- [Telegram Login/OIDC](https://core.telegram.org/bots/telegram-login)
- [Telegram Bot API](https://core.telegram.org/bots/api#getchat)
- [TikTok Login Kit Web](https://developers.tiktok.com/docs/en/login-kit-web)
- [TikTok Login Kit access tokens](https://developers.tiktok.com/docs/en/login-kit-manage-user-access-tokens)
- [TikTok Get User Info](https://developers.tiktok.com/docs/en/tiktok-api-v2-get-user-info)

## Free Render PostgreSQL setup and boundaries

The free Render web filesystem loses files across restarts. Render offers one free 1 GB PostgreSQL database per workspace, with a **30-day lifetime** and a subsequent 14-day upgrade grace period before data deletion. It is adequate for a time-bounded hackathon Testnet evaluation, not permanent production storage. Before expiry, migrate/upgrade or disable new enrollment/payment creation (keep immutable-ID-based claim and sender-signed refund available). Never migrate to a blank directory to avoid paying for storage: that would erase conflicting alias history.

Use the database's private connection URL in the same Render region/workspace, disable external access when feasible, and configure:
- `REAL_SOCIAL_DIRECTORY_DATABASE_URL`: server-only PostgreSQL connection string.
- `REAL_SOCIAL_DIRECTORY_SECRET_HEX`: independently generated 32-byte key as lowercase hex (keep stable and in host secret storage).
- `REAL_SOCIAL_DIRECTORY_EPOCH`: independently generated unguessable deployment ID, 16–128 ASCII alphanumeric/underscore/hyphen characters (keep stable).
- `REAL_TELEGRAM_CLIENT_ID` and/or `REAL_TIKTOK_CLIENT_ID`: official OAuth app identifiers.
- Explicit durable-directory support flag if required by the service.

Run the one-time initialization command against the intended **new empty** database, using these values in an authorized shell with private database access:
```sh
node api/provision-social-directory.mjs --initialize-empty-directory
```
Runtime creates no schema automatically: a missing or mismatched marker means unavailable. Provisioning fails on an existing database schema. The marker is authenticated with the configured secret. Initial provisioning binds only the provider application IDs already configured. Runtime is read-only with respect to realm registration: an unbound or mismatched provider realm disables new enrollment and sends. Subsequent provider activation requires explicit additive realm binding; existing application IDs are immutable. PostgreSQL writes serialize within each provider realm and use transaction rollback on error; only intentionally quarantined conflicting records commit. No private tokens or raw stable IDs are persisted. The local SQLite adapter is developer-only and not a Render fallback.

The PostgreSQL test uses an isolated PostgreSQL engine (PGlite, test dependency), checking missing schema, initialization, persistence across recreated directory clients, renames, conflicts, realm rotation, expiration and DB-marker loss. This verifies SQL behavior locally; a managed Render database connection, true concurrent client load and live OAuth have not been exercised here.

### Free provider order

1. Telegram is the first candidate: Bot platform and website login are officially free; the owner creates a bot with BotFather, registers the website + HTTPS callback and obtains OIDC credentials. Keep the default RS256 configuration and request only `openid profile`. The bot is not required to message users.
2. TikTok sandbox is for selected authorized target accounts, and offers Login Kit testing before review. Request `user.info.basic` and `user.info.profile`, register the HTTPS callback and obtain sandbox credentials from the developer portal. The app must pass TikTok review for arbitrary public users to log in; real judges outside the sandbox cannot be promised access. Review requires visible active Privacy Policy and Terms links, a complete real site, use-case explanation and a matching-domain demo video.
3. No external accounts, paid plan, credentials or live login requests were created during implementation.

Primary sources checked 2026-12-28:
- [Render free services and Postgres](https://render.com/docs/free)
- [Render database connection](https://render.com/docs/postgresql-creating-connecting)
- [Telegram free bot platform](https://core.telegram.org/bots)
- [TikTok Sandbox](https://developers.tiktok.com/docs/en/add-a-sandbox)
- [TikTok App Review](https://developers.tiktok.com/docs/en/app-review-guidelines)

### Owner-only hosted initialization (Render free without shell)

When the host has no private shell, configure the above database URL, independent secret and epoch, plus `REAL_SOCIAL_DIRECTORY_DURABLE=1`, `ENABLE_SOCIAL_DIRECTORY_PROVISION=1` and a dedicated random `REAL_SOCIAL_DIRECTORY_PROVISION_TOKEN` (32–256 non-whitespace characters, distinct from both the shared preview access token and Testnet escrow provisioning token). Visit `/admin/social-directory-provision` on the exact HTTPS host, enter that dedicated token in the password field, choose “Initialize new empty directory”, review the explicit empty-directory initialization, then confirm once. Nothing is created on page load, startup, review, or an unauthenticated request. The authorized operation uses the existing configured private PostgreSQL URL only, never accepts a DB URL or key from the browser, and runs in a transaction; an existing directory rejects initialization without replacement. Output contains only a generic completion state, no connection URL, database metadata, raw key or epoch. Disable the flag/remove the dedicated token and restart the web service after confirmed initialization so runtime checks readiness. The one-attempt review state is process-local; a restart cannot overwrite previously initialized schema, but never repeat a failed operation blindly. This is separate from the escrow infrastructure provisioner and never touches Stellar funds.

### Adding a provider after initialization

It is safe to initialize before obtaining any provider credentials: both provider realms then remain unbound, and no provider-based sends are enabled. After obtaining an official app client ID and its secret, configure them on the same host with exact registered callback. Use the same independent directory secret and stable epoch. Re-enable the owner-only provisioning flag and a dedicated token, select **Bind newly configured provider realms**, review then confirm. The operation authenticates the existing marker and inserts only absent app realms transactionally. Rebinding the same ID is idempotent; a different ID for any already-bound provider fails the entire operation, with no overwrite, deletion or partially committed new realm. Existing recipient rows are not read or changed. Run the equivalent explicit CLI if shell access is available:

```sh
node api/provision-social-directory.mjs --bind-provider-realms
```

Disable provisioning/remove the token and restart after completion. Runtime startup never binds an unknown provider realm or creates missing database schema. Do not rotate an existing provider app ID without a separate migration and claim/refund preservation design.
