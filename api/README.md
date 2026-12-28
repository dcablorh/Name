# Tagnym API — Real Stellar Testnet

The application serves real, wallet-authorized Stellar Testnet escrow routes only, in every environment. No server-created user balances or payment records. On-chain escrow records survive process restart; temporary review and verification sessions do not. A payment is not settled merely because a review or signature was prepared.

## Local start

Use Node.js 24 and the pinned packages:

```sh
npm --prefix api ci --ignore-scripts
npm --prefix stellar ci --ignore-scripts
npm --prefix web run build
npm --prefix api test
node api/server.mjs
```

Default port 4173. `HOST`, `PORT`, `WEB_ROOT` may be set as appropriate. The same server hosts the built web app. Local access to real Testnet routes requires explicit loopback configuration or private preview authorization. Actual contract/attester and provider configuration are required before sending or claiming; missing configuration fails closed.

## Real routes

- `GET /healthz`: generic process health.
- `GET /api/status`: Testnet feature readiness, including separately gated XLM and USDC identity escrows and multi-network wallet funding.
- `GET /api/evidence`: historical independently verifiable on-chain proof, not a visitor payment.
- `/api/real/...`: real XLM social identity open, claim, refund and chain receipts. Links `/#real/claim/<sender G>/<payment ID>` remain valid across releases/restarts.
- `/api/real-usdc/...`: optional separate real Circle Testnet USDC identity escrow. Links `/#real-usdc/claim/<sender G>/<payment ID>`. Separate contract, commitment scope, review state and public opt-in.
- `/api/bridge/...`: optionally enabled protocol-native Testnet wallet funding; separate from social escrow; exact source transaction, Circle attestation, destination signature and chain receipt required.

See [real identity configuration and HTTP schemas](REAL_IDENTITY_CANDIDATE.md), [verified recipient directory](../docs/verified-social-directory.md), [Sui adapter boundaries](SUI_CCTP_TESTNET.md). All actual-payment failures use `{error:{code,message}}`. No account seed/key is required by API. No Mainnet path.

## Security and authorization

Private preview uses a strong server-only access credential. Public Testnet routes require explicit deployment enablement. No credential or provider token belongs in browser source or URL. Temporary HttpOnly SameSite=Lax `tagnym_testnet` cookie scopes one-time review, OAuth state and wallet proof; callbacks and writes are provider/origin/asset specific. Readiness validates live Testnet deployment and attester configuration. Server attests only the exact verified recipient invocation; sender and claimant wallets sign reviewed envelopes independently. No blind retry after unknown transaction.

The owner-only escrow, USDC and recipient-directory provisioning endpoints are disabled by default and each requires a distinct dedicated token, private one-time review and explicit confirmation. They do not create user payment balances. See configuration docs above. Do not activate public USDC/bridge/provider features merely because source modules exist: actual independently verified readiness and end-to-end tests are required. Historical receipt bundles are preserved for read-only independent verification.
