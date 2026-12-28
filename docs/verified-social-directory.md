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
