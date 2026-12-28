# Orbit handle payments — Stellar contract layer

This directory contains two independent Soroban contracts pinned to SDK 30.0.0. It is a testnet prototype, not an audited mainnet wallet or production payments service.

## Build / test

Use `stellar-cli` 30.0.0 or newer (required by SDK 30) and Rust with `wasm32v1-none` installed. From this directory:

```sh
cargo test --workspace --locked
stellar contract build --package orbit_escrow
stellar contract build --package orbit_pq_account
```

Only deploy to Testnet using disposable accounts and test tokens. No private keys or OAuth tokens belong in this repository. Confirm the contract IDs, network, SAC issuer and attester independently first. The app must not silently request payment approval or send to mainnet.

## Contract APIs

`orbit_escrow` constructor `(attester: Address, token: Address)` configures one immutable identity verifier and exact Stellar Asset Contract address. Token amounts use base units (`i128`); USDC and XLM conventionally have 7 decimals on Stellar. Deadlines are Unix seconds (ledger timestamp), 90 days max.

| Method | Required authorization | Effects |
|---|---|---|
| `config() -> (Address, Address)` | None | Attester and token |
| `open(sender, id: BytesN<32>, commitment: BytesN<32>, amount: i128, expires_at: u64)` | Sender, including SAC transfer | Deposits and records one sender-scoped payment |
| `get(sender, id) -> Option<Payment>` | None | Public opaque commitment, amount, deadline and state |
| `claim(sender, id, commitment, recipient: Address)` | Attester **and** recipient | Atomic transfer of committed amount before expiry |
| `refund(sender, id)` | Sender | Atomic refund at/after expiry |
| `fund_grant(owner, delegate, amount, expires_at)` | Owner, including SAC transfer | Pre-funds exactly that bounded allowance |
| `grant(owner, delegate) -> Option<Grant>` | None | Remaining budget and state |
| `delegated_open(owner, delegate, id, commitment, amount, expires_at)` | Delegate | Allocates a payment from that allowance; caps and deadline enforced |
| `revoke_grant(owner, delegate)` | Owner | Revokes future use; refunds unused funds to owner |

`Payment` fields: sender, commitment, amount, expires_at, status (Pending / Claimed / Refunded), recipient (optional Address). `Grant`: available, expires_at, revoked. The tuple `(sender,id)` uniquely identifies a payment. Generate `id` with CSPRNG. The recipient must consent and the verifier must authorize the exact claim arguments; a claimant cannot release funds by merely knowing the public commitment. Terminal records persist to reject replay. Claim/refund boundary is exclusive/inclusive respectively at `expires_at`. An expired or revoked grant may be withdrawn by its owner through `revoke_grant`; already committed claims are unaffected. Liability records are persistent and use TTL extension. Archived storage may require RPC simulation and restoration before invocation; a production version would need monitored rent and recoverability.

The contract does **not** verify social-provider OAuth directly: the immutable attester is a trust boundary. Before a sender opens an escrow, the service should resolve the actual immutable provider user ID and use an opaque keyed commitment (e.g. HMAC-SHA-256 over a canonical provider namespace and stable user ID). The handle text is presentation only; never make it the release credential. If the provider does not support resolving/verifying the intended account, fail closed. Unregistered means no wallet linked, not a nonexistent or unverifiable social account. Before granting an attester signature, verify proof of the same stable provider ID and bind the claimant's exact address. Do not expose raw identity data, OAuth credentials or key material in storage/events. Public commitments and payments can still be correlated; this is not a private/ZK proof system. A compromised attester could authorize impostors who sign their own wallets; an audit, resilient attester governance, key rotation and incident recovery would be required for production.

Delegation here is a narrowly bounded pre-funded application-level allowance, **not** CAP-71 signer delegation. No access to any outside balance; a delegate can select recipients within the amount cap, owner-selected expiry, and subsequent claim gate; revocation only prevents future use, not previously opened payments.

## Protocol 30 post-quantum account

`orbit_pq_account` constructor `(public_key: BytesN<1952>)`; `owner()` reads the FIPS 204 ML-DSA-65 key. There is no alternate signer, reinitialization or key setter. When the escrow or SAC invokes `require_auth` for this contract account address, its `__check_auth` verifies the host-provided 32-byte authorization payload via the CAP-87 native ML-DSA verifier. `signature` is an SCVal Bytes with **3309 raw bytes**. Sign the exact 32-byte Soroban authorization hash with pure ML-DSA-65 and FIPS 204 context ASCII `orbit-handlepay-auth/v1`. Do not sign a text representation or hash again. Prefer CAP-71 address-bound v2 authorization preimages, including the network ID, account address, nonce, expiration ledger, and complete invocation tree. The outer fee-payer transaction envelope still uses Stellar's classic authorization. This does not make the entire network or app quantum-proof: the social verifier, fee payer, existing classic accounts and infrastructure retain their own trust and cryptographic dependencies. No wallet recovery/rotation is included in this minimal custom account; do not deposit real funds.

Reference implementation concepts: [Stellar Soroban examples: ML-DSA account](https://github.com/stellar/soroban-examples/tree/main/ml_dsa_account), [CAP-87](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0087.md), [contract accounts](https://developers.stellar.org/docs/build/guides/contract-accounts). All deployment and transaction submission must remain on testnet with explicit approval for any consequential activity; fixture tests do not imply deployment.
