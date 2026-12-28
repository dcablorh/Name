# Tagnym web

Original, dependency-free static web frontend for the Full Orbit social-handle payment prototype. The parent API is the only source of payment state. The workspace is clearly labeled simulation. The separate reviewed live Testnet fixture executes genuine native test-XLM escrow transactions using synthetic identities; a distinct real social-account path requires provider verification and user wallet authorization.

## Run

At the project root: `npm --prefix web run build` then `node api/server.mjs` (port 4173). Open that address. Production deployment requires a backend; serving HTML directly will not create payments and shows a connection error.

## Verify

- `npm --prefix web run check` validates JS syntax.
- `npm --prefix web run test:static` builds and verifies actual API static hosting, entry page, CSS, JavaScript, mark, route fallback and session bootstrap.
- `npm --prefix web test` uses Playwright to start an isolated sandbox with a controllable clock, open it in Chromium and verify desktop and 390px mobile flows through the real API. Install Playwright and Chromium locally, or use `CHROMIUM_PATH` with a compatible executable. Set `SCREENSHOTS` for evidence directory. Automated browser test requires Chromium. The supplied cloud executable was missing, and the official Playwright download returned HTTP 403; a separately installed pinned npm test-only `@sparticuz/chromium@158.0.1` binary was used successfully. It is not a runtime dependency or included in the delivery.

## State and workflows

Landing page, overview, send, confirm/edit, claim, refund, activity search/filter/details, fixture identity selection, security disclosure. Sending uses an idempotency key. Claim uses matching sample identity and backend-generated challenge/proof. Refund controls depend on reported eligibility, and the backend remains authoritative. Refresh updates expiry. Form errors preserve values and inputs are escaped before rendering. Mobile navigation is a two-row grid with every destination visible and accessible current states. The read-only Testnet verification panel is populated only from GET /api/evidence and clearly distinguishes historical verified native test-XLM activity from simulated current USDC payments.

See DESIGN.md for art direction, architecture and boundaries.

## Actual verification

Passed JS syntax check, static real API hosting smoke, and actual Playwright Chromium end-to-end tests on 1440px desktop and 390px mobile: validation/review/edit, sandbox escrow create, wrong identity blocked, matching challenge claim, activity search, unknown identity cannot claim, expiration/refund and accurate balance recovery, verified testnet evidence links and negative-check labels, mobile no document overflow, zero JavaScript page errors. Actual captures in `evidence/`. The Slush-inspired redesign retains sandbox behavior and adds an explicitly separate enabled live Testnet route. The latest visual screenshots reflect the Tagnym sticker and prism palette, original generated assets, and accessible scroll interactions. This is not proof of live OAuth, wallet signing, mainnet settlement, production security, or real device behavior.

## Live Testnet interface

`#app/testnet` is a separate explicitly reviewed live route when the backend is enabled. The UI never submits on load or review/cancel. Each confirmation is bound to a server-issued one-time review; the UI polls status via GET and shows actual reported receipts and checks. `npm run test:live-ui` tests the interface with an injected non-network test runner; it must not be described as a live on-chain execution. `testnet-injected-fixture-ready-*` screenshots capture only the empty enabled UI. Real Testnet operator evidence is separate from browser tests. Default deployment remains disabled unless configured at the server, and no private preview key is committed in the frontend.
