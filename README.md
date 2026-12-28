# Tagnym — social payment identity on Stellar

Tagnym is the approved product name for Stellar Hacks: Full Orbit (formerly the Relayname working name). Pay a person using a familiar account name. If the owner has not yet linked a wallet, the transfer is reserved in a programmable escrow until they prove ownership and claim it, or the sender recovers it after expiry.

**This is a development prototype, not a payment service.** The browser and API sandbox use fictional identities and simulated funds. Separately, both Soroban contracts were compiled and deployed to Stellar Testnet: 1 native test XLM was deposited and claimed with a genuine ML-DSA-65 authorization. The separate private live Testnet demo now performs a reviewed deposit, claim or expiry refund through the HTTP API, using newly generated temporary accounts and synthetic identity. Real provider OAuth and passkey onboarding are not connected to that on-chain flow. Never enter a wallet seed or private key in this application.

## Architecture

- `web/` — responsive landing page and payment workspace.
- `api/` — session-isolated sandbox, identity verification boundary, payment lifecycle endpoints.
- `contracts/` — Soroban Rust escrow and contract-account authorization.
- `scripts/pq-auth.mjs` — Node 24 ML-DSA-65 interoperability harness; no transaction submission and no persistent keys.
- `docs/HACKATHON.md` — Full Orbit feature mapping and evidence gates.
- `docs/SECURITY.md` — threat model and production-readiness requirements.

## Local sandbox

Requires Node.js 24.24 or later with ML-DSA support for the crypto harness.

```sh
npm --prefix web run build
npm --prefix api ci --ignore-scripts
node api/server.mjs
# Open http://127.0.0.1:4173
node scripts/pq-auth.mjs
node --test scripts/pq-auth.test.mjs
```

See the individual subdirectories for their actual commands and limitations. See the contract guide for Rust/SDK 30 and testnet build instructions. Only fictional/test assets may be used in development.

## What is different?

Handles.link demonstrates a useful social-address UX. On Stellar, PayTag and Bullet show that address-free payments alone are not novel. Tagnym focuses on **verified, programmable payment identity** with an explicit claim/refund lifecycle and a real post-quantum smart-account authorization path. It aims to protect payment authority, not claim the entire Stellar network or conventional OAuth is post-quantum.

## References

- [Full Orbit official event](https://www.risein.com/programs/stellar-hacks-full-orbit)
- [Protocol 30 Bell / CAP-84, CAP-87, CAP-88](https://stellar.org/blog/developers/introducing-bell-protocol-30-on-stellar)
- [Stellar quantum readiness](https://stellar.org/quantum-readiness)
- [Soroban examples](https://github.com/stellar/soroban-examples)
- [Contract accounts and delegated authorization](https://developers.stellar.org/docs/build/guides/contract-accounts)
- [Smart account passkey example](https://developers.stellar.org/docs/build/apps/guestbook)
- [x402 on Stellar](https://developers.stellar.org/docs/build/agentic-payments/x402)
- [Handles.link and libID](https://github.com/libid-org/libid), inspiration only; not a dependency or claim of affiliation.

### Address-bound authorization tests

```sh
npm --prefix stellar ci --ignore-scripts
npm --prefix stellar test
```

The JavaScript suite encodes real Stellar V2 authorization XDR, signs its canonical testnet preimage, and rejects changes to the invocation, credential account and network. These unit tests are separate from the actual confirmed Testnet transaction below.

### Ephemeral testnet demo

After the contract's Wasm files have been built using Stellar CLI 30+ (see
`contracts/README.md`), run:

```sh
node stellar/testnet-demo.mjs --testnet-only /path/to/orbit_pq_account.wasm /path/to/orbit_escrow.wasm
```

This command explicitly uses the public Testnet, generates throwaway keys in
memory, funds them through Friendbot, and uses only test XLM. It does not use a
real social profile or wallet. A receipt file is written as confirmations happen.
Do not call the script from hosted production endpoints.

## Confirmed Testnet evidence (December 28, 2026)

- Protocol 30, native test XLM (not USDC), synthetic account ownership fixture.
- Escrow: `CDZSODY72ORXCBOIEJPACYKPRDSS7WXKKZFL5P6LLIA4GPPCYLGNLPMF`.
- ML-DSA account: `CAQD2D72JJLXE5ILJ23TFFLA6ZF44BM674NBKI34YDACL4PONTCDMZDP`.
- [Funded escrow (1 test XLM)](https://stellar.expert/explorer/testnet/tx/18ea8eeb5de99e7b15fe59773d9528f0bbce8b7e62218758d1ce7059213dac66).
- [Claim with genuine ML-DSA authorization](https://stellar.expert/explorer/testnet/tx/87e6a03ae8c5d00284934a48b99ade5b5dd24ae0bb2f2d38014bdb4f3aa55c37).
- Both transfer events independently decoded from RPC. Sender→escrow→recipient transferred exactly 10,000,000 stroops each. Tampered signature failed enforce-auth simulation; a fresh duplicate claim failed contract error #5 (NotPending).
- `evidence/testnet-demo.json`, `evidence/verified-transfers.json`, `evidence/fresh-duplicate-claim.json`, exact Wasm binaries and SHA-256 checksums are retained.
- `node stellar/verify-receipt.mjs` rechecks historical transfer events while the public Testnet retains them.
- `evidence/testnet-prepare-verification.json` separately records successful unsigned RPC preparation; no additional payment was sent.

**Still pending:** real OAuth-bound production attester and stable identifier lookup before deposit, actual on-chain USDC fixture, Smart Account Kit/passkey recipient flow, native CAP-71 delegated signatures (current contract delegation uses an escrow-funded allowance), CAP-84 muxed transfers, ZK, x402, and CCTP. Testnet keys were generated in memory and discarded after the run; no live account or recovery promise is made. The web/API sandbox is intentionally separate from these historical receipts.

## Private live Testnet beta

The separately confirmed HTTP flow performs actual Testnet operations for a fixed synthetic recipient and exactly 1 native test XLM. See [deployment](docs/DEPLOYMENT.md), [API operations](api/README.md), [release gates](contracts/TESTNET-RELEASE-GATES.md), and `evidence/live-demo-http-claim.json` / `evidence/live-demo-http-refund.json` for independently verifiable public receipts. This preview never processes real money or uses personal wallet private keys.

- [Actual HTTP deposit](https://stellar.expert/explorer/testnet/tx/17b082da28d1cfdb601016bcbaa53540ec55ca76fe4852546d26904d32cc0cd0) and [ML-DSA claim](https://stellar.expert/explorer/testnet/tx/bf13b72bb0e3995584a8db6d456bc608ae97f0a29f7dc92edce6f1c0c7ca3106).
- [Actual HTTP refund fixture deposit](https://stellar.expert/explorer/testnet/tx/55bf561e6d6bce4be034c54eb00fe9627908ec0a570703d537cf287ef9933bf6) and [refund](https://stellar.expert/explorer/testnet/tx/f5e6e8f7cc9a3d8b7b36369e1f234dad42665016428e655d7e52059ea9a230a8).
- Distinct on-chain allowance, delegated spending, revocation and refund evidence: `evidence/testnet-release-gates.json`.

The password-protected free Render preview uses the existing service URL `https://relayname-testnet.onrender.com`. The service URL is retained intentionally; the product name is Tagnym. The hosted private preview independently completed a reviewed Testnet deposit and ML-DSA claim; see `evidence/live-demo-hosted-claim.json`. Real account ownership, wallet providers, and mainnet settlement remain separate release gates.

**Hosted Tagnym browser verification (2026-12-28 22:52 UTC):** both 1440px desktop and 390px touch/mobile, actual protected hosted browser open/claim, no script errors. All 8 Testnet transactions confirmed. [Deposit](https://stellar.expert/explorer/testnet/tx/ce37e89cdd83cbb50311180e7408d77b66498787dab4b4b56af048b612f14a9a) and [ML-DSA claim](https://stellar.expert/explorer/testnet/tx/8ff08885e3e67c592122e1c5a5c09edb77e68fca4c02d01da2b73db9fb1b0415) moved exactly 1 native test XLM using the synthetic identity fixture. See `evidence/tagnym-hosted-browser-testnet-claim.json`. This does not establish real social account ownership or deliver funds to a real social handle: those integrations require independent verification and wallet authorization.
