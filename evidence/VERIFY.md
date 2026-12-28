# Independent Testnet evidence

After installing the locked project dependencies, run:

```sh
npm run verify:testnet
npm run verify:testnet -- --json
```

The command reads public Stellar Testnet RPC only. Exit 0 means every pinned
check passed, exit 1 means a discrepancy, and exit 2 means at least one required
receipt or resource was unavailable (for example an RPC retention boundary).
Receipt unavailability is not proof of failure. The machine-readable expected
values are in `judges-testnet-manifest.json`.

The checks separate these independent kinds of evidence:

- Historical synthetic identity fixture: externally wallet-signed 0.01 native
  test XLM open/claim and open/refund, including actual Ed25519 wallet
  signatures, immutable payment invocation, escrow and token events, expiry
  and CAP-71 V2 ML-DSA-65 claim authorization.
- Current hosted infrastructure: deployed escrow and ML-DSA attester
  constructor arguments, reviewed local/on-chain WASM SHA256 digests, exact
  native Testnet asset, immutable configuration, source account funding.
- Real hosted public browser deposit: 0.1 native test XLM at transaction
  `0a63d4c49ede5d07dc4205ee3004a51113d2047a918b25afdc3812d2f6b34187`,
  ledger 6495489. The corresponding browser observation is stored in
  `public-real-github-open.json`. The verifier checks the exact wallet
  signature, escrow invocation, source authorization, payment identifier,
  opaque commitment, expiry, amount and transfer/escrow-open events. It
  compares public browser evidence transaction fields without exposing any
  social identifier or claim URL. It makes no assertion about current payment
  state (the payment may subsequently be claimed or refunded). Real GitHub
  resolution was recorded by the application; social ownership proof and
  actual recipient claim are not independently verified by this command.

No Mainnet or real-money transaction, recipient social account credentials,
funding, signing, claim submission, or new wallet creation occurs during
verification. A passing historical deposit receipt does not prove recipient
ownership, live availability of the hosted app, or a successful claim. The
separately reported synthetic claim evidence must not be represented as a
real recipient completing a claim.
