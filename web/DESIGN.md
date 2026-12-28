# Relayname / design specification (working identity)

## Product and research
A payment workspace for internet-native businesses, builders, and friends paying an existing social identity instead of copying a wallet address. Core UX: choose a platform, enter a handle and amount, review, then explicitly create a sandbox escrow payment. A listed fixture identity can claim its pending payment; expired payments may be reclaimed only if the API allows it. Backend mode is authoritative. No social logins, real wallet binding, or unverified chain/cryptography claims are implied in the sandbox.

DoItWell greenfield mode. Consulted latest accessible central `dcablorh/doitwell` main MASTER_SKILLS.md, resources #055 Refero Styles (editorial cohesion), #138 Interface Design (dashboard states), #049 Motionin (purposeful choreography), #060 Lucide (consistent line-icon family). Used original CSS/layout and authored outline icons, no copied templates, remote images or runtime icon dependency. Handles.link as product-flow reference only, not visual clone. Original routing-diagram and ledger mock UI, explicit demo labeling. Dependency-free native HTML/CSS/ES modules for deployment ease; real API, no fake frontend persistence. Fonts use platform system fonts with a local serif heading fallback, no remote tracking or font fetches.

## Design system
- Canvas `#f4f3ee` mineral paper; surface `#fff`; text `#172e36` deep marine; quieter ink `#52636a`. Accent `#365fca` cobalt, gold `#f5da83` reserved for route markers and dark CTA. Semantic colors green/amber/red, with text and icons in addition to color. Hairline `#dce2dd`.
- Brand mark: two offset sending/receiving paths. Product UI is first imagery: a routing path, paper ledger, stamped labels, mono identifiers. Never decorate with indistinct gradient blobs.
- Layout: 1120px marketing max-width; app left rail 238px, main max-width 1120px; 4px spacing base, 12–28px section/card pads, 72–112px marketing section rhythm; marketing headline serif with slight tight tracking, compact sans UI. Buttons 44px+, 10px radius. Card 16px radius, calm cool shadows. Navigation uses real anchors (hash), standard form controls and native modal.
- Mobile: 760px break, compact app navigation uses a 3×2 grid with all six links visible, dashboard columns stack, tables allow horizontal scroll, 44px touch targets, actions and options remain visible. Smallest check 360px.
- Motion: 180ms state transitions, subtle hero routing marker, no autoplay video; `prefers-reduced-motion: reduce` disables animation. Native focus rings, accessible labels, modal automatic focus and return.
- Loading, unavailable, empty, confirm, success, errors distinguished. API errors retain form values. Render all remote labels escaped. Sandbox notice visible in dashboard/claim confirmation and marketing.

## Evidence and boundaries
`npm run check` and `npm test` with the actual local sandbox API and pinned bundled Chromium; integration tests should be run with the actual API at the project parent. Feature disclosures distinguish planned/on-chain production execution; no marketing claim of full quantum readiness, private payments, or live social verification. Sandbox wallet page selects fixtures only; no live OAuth or real transactions. Future testnet integration must populate verified on-chain references from backend, not from frontend.

Independent testnet evidence is reported separately from the workspace through GET /api/evidence; its three public explorer links and negative check labels render only if the API returns verified historical native XLM evidence. The mobile and desktop screenshot evidence is actual rendered application, not static imagery.
