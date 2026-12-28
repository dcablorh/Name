# Tagnym — Full Orbit judge verification

Official [Details](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail), [Resources](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/resources), [Ideas](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/ideas), and [Rules](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules) were directly reviewed in DoraHacks on December 28, 2026. The page's official countdown was Dec 29 at 20:00 UTC, consistent with its Details tab. The Rules text contains a January 1 date but explicitly identifies the visible countdown as authoritative; plan around the earlier Dec 29 displayed deadline. Only submission-window work is scored. Public source repository, a working Stellar integration and run instructions/working link are mandatory; an optional demo video is useful evidence.

## Scoring alignment

| Criterion | Evidence the judges can verify | Boundaries / remaining gate |
|---|---|---|
| Working product (30 points) | Hosted browser reviewed native test-XLM deposit and claim with fresh Testnet receipts; real HTTP expiry/refund; actual verified delegated grants/revocation; simulation navigation and forms work independently. | Actual real-user social verification is separately gated; verify the deployed provider before claiming a real account path. |
| Innovation (25 points) | Bell/Protocol 30 ML-DSA-65 contract-account authorization (the organizer specifically highlights this in its advanced ideas), exact address-bound authorization, recoverable identity commitments and scoped allowance. | Pay-by-username itself already exists. No blanket quantum-safe network, native delegated signer tree, ZK or confidential amount claims. |
| Market fit (25 points) | Clearly defined online communities, open-source bounties, contributors, creators and collaborators; address/identity coordination problem; planned quantitative user study. | No market sizing, conversion metrics or adopter numbers invented. |
| Code quality (20 points) | Rust contracts, pinned Node/SDK, exact stroops, one-time review, review/confirm separation, isolated sessions, source/receipt evidence, Docker and run commands, responsive tests, dependency audit. | Not audited for mainnet; testnet fixture ephemeral. |

## Stellar feature evidence map

| 2026 capability | Current verified product role |
|---|---|
| Bell / CAP-87 ML-DSA-65 | Rust custom contract account deployed on Testnet; actual valid claim plus tampered authorization rejection in enforce-auth simulation. |
| CAP-71 V2 address-bound authorization | Exact SDK sign/verify; established inside successful claim, replay/altered preimage rejected. |
| Soroban SDK 30 / native XLM SAC / CLI 30.0.1 | Compiled deployable WASMs + exact artifact checksums; on-chain deposit, claim, refunds and delegated spend/revocation. |
| Bounded delegated authority | Implemented contract-funded grant; onchain cap, expiry and revoke tested. This is a custom allowance, not Protocol 27 delegated signer tree. |
| Stable identity, wallet authorization | Fixture identity and tested proof boundary; real GitHub/X provider connections must be verified independently. |
| Passkeys / Smart Account Kit / fee sponsorship | Roadmap, not integrated; no audit claim. |
| CAP-84 muxed contract addresses | Roadmap; internal payment IDs are not muxed addresses. |
| CAP-88 subsecond ledger timestamp | Not an independently verified integration; do not count as implemented. |
| x402 / MPP, Confidential Tokens / ZK, CCTP / Axelar / LayerZero, oracles, RWAs | Not implemented; no borrowed or invented demo receipts. Prioritize a sharp identity-to-claim product. |

## Evidence and reproduction

The [root README](../README.md) includes judge walkthrough, exact contract IDs and explorer links; `evidence/` holds verified public Testnet receipts. The test fixture uses native test XLM, not a simulated native transaction or real USDC. Contract negatives are explicit simulations with expected rejection codes; positive settlements are confirmed transactions with decoded transfer events. Source WASMs and checksums are included. See [contract release gates](../contracts/TESTNET-RELEASE-GATES.md).

The evidence record for each real social provider must show actual sender login resolution, recipient proof of the same immutable account ID, recipient wallet signature, a real deposited transaction and a matching claim. Mock OAuth transport tests only show control logic, not real provider authentication.

Final pre-submission: verify current countdown, repository visibility, source license, no secrets in entire published history, exact deployed SHA, HTTPS link and evidence links, run steps on clean checkout, accurate limitations and team eligibility. Owner approved public visibility with the MIT license; publish only after the final history and asset-license checks. Do not submit the project without the team’s authorization.
