# Security boundaries

This prototype is not audited. Keep live network activity disabled until independent review and testnet evidence are complete.

## Identity
Display names and social handles may be renamed or recycled. A real binding must be derived from a verified provider's immutable subject identifier, not username text or a self-declared wallet. Resolve the intended provider identity before escrow deposit, display platform and name, and freeze the identity commitment for that payment. Avoid raw email or social identifier on-chain. An HMAC-derived opaque commitment limits casual guessing but is not a zero-knowledge proof or full privacy guarantee; the attester and sender may know the identity. Do not publish a user's contact identifiers without an explicit choice.

An OAuth code exchange must validate state, exact redirect, nonce where applicable, short expiry and provider response. Never accept a browser-supplied profile as a verified identity. The attester is trusted to make accurate bindings and must authorize the actual escrow claim with payment ID, commitment and claimant wallet. Claimant must authenticate the wallet too. An attester can deny service or mis-attribute identity, so document key management, audit, rotation and independent controls before custody of valuable assets.

## Escrow
Constrain accepted token identifiers, verify issuer/network, enforce positive bounded integer amounts, reject duplicate IDs in sender scope, transfer actual token units, and compare authoritative ledger time to expiry. Define claim and refund boundary unambiguously. All state changes and transfers must be atomic. Repeated claim/refund and callback races must not duplicate payout. Reconcile total received/paid/refunded/remaining amounts against token balances. Contract storage TTL/archival maintenance and recovery must be tested before a longer claim window. No unsupported automatic refund claims.

## Payment authorization
Protocol 30 supports FIPS 204 ML-DSA checks **inside contracts**. It does not turn all classic-account signatures, OAuth, passkeys or the entire network into post-quantum systems. Use the actual Soroban host authorization hash, not a client-chosen message. Apply domain separation and bind network, contract, invocation, nonce and expiry using the canonical authorization preimage. Never store production private keys in server source, browsers or logs. A standard fee-paying envelope still has its own signature rules. Use separate signer lifecycle/recovery and test changes before claiming post-quantum protection. Test valid/tampered/wrong-key/wrong-context signatures, expired and replayed authorizations.

## Delegation
Limit asset, recipient or operation type, per-transaction and cumulative amount, validity period and revocation. Never accept an agent-supplied limit as authorization. Prevent agent from creating new authority or approving its own elevated permission. Redact secrets, cap retries and show what will happen before consequential actions. No live money transfers, connected real credentials or seed collection in sandbox.

## API and web
Sandbox sessions isolate fictional transfers. Use same-origin requests and explicit mode indication; simulated balances must never look like actual wallet balances. Production needs authenticated sessions, CSRF and request-rate protection, idempotency keys, authorization on each resource, durable storage, webhook verification, and transaction reconciliation. Private keys, access tokens and email must not flow into analytics. Reject broken or unavailable integrations rather than silently faking success.
