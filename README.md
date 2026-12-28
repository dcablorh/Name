# Relayname — social payment identity on Stellar

Working project name for Stellar Hacks: Full Orbit. Pay a person using a familiar account name. If the owner has not yet linked a wallet, the transfer is reserved in a programmable escrow until they prove ownership and claim it, or the sender recovers it after expiry.

**This is a development prototype, not a payment service.** The browser and API sandbox use fictional identities and simulated funds. Real Stellar contract compilation, deployment, identity attestation, passkey onboarding and wallet integration must each be verified before enabling a live mode. Never enter a real wallet seed or private key in this application. Never treat a local test as an on-chain transaction.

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
node api/server.mjs
# Open http://127.0.0.1:4173
node scripts/pq-auth.mjs
node --test scripts/pq-auth.test.mjs
```

See the individual subdirectories for their actual commands and limitations. See the contract guide for Rust/SDK 30 and testnet build instructions. Only fictional/test assets may be used in development.

## What is different?

Handles.link demonstrates a useful social-address UX. On Stellar, PayTag and Bullet show that address-free payments alone are not novel. Relayname focuses on **verified, programmable payment identity** with an explicit claim/refund lifecycle and a real post-quantum smart-account authorization path. It aims to protect payment authority, not claim the entire Stellar network or conventional OAuth is post-quantum.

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

The JavaScript suite encodes real Stellar V2 authorization XDR, signs its
canonical testnet preimage, and rejects changes to the invocation, credential
account and network. It is not a live Soroban verification result.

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
