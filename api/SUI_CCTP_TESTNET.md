# Sui Testnet → Stellar Testnet native USDC candidate

This isolated adapter constructs **unsigned** wallet transactions only. It never requests or uses a private key, signs, broadcasts, funds a wallet, or touches Tagnym social XLM escrow. It is a candidate for the gated bridge router, not a verified live transfer.

## Scope and prerequisites

- Source: Sui Testnet, Circle domain 8. Destination: Stellar Testnet, Circle domain 27.
- Native test USDC only, 0.000001–25 source units of USDC, exactly six decimal places maximum. Stellar uses seven decimals; multiply source subunits by exactly 10.
- Sui USDC must be in the sender's **SIP-58 address balance**, not a wrapped coin or an arbitrary coin object. The sender must have actual SUI gas coin objects totaling at least the reviewed 100,000,000 mist gas budget. No automatic coin conversion or faucet.
- Destination is a valid classic Stellar G-address with authorized Circle Testnet USDC trustline capacity and at least 1 XLM spendable after reserves/liabilities for bounded mint fee.
- Standard Transfer (finality minimum 2000); only an actually quoted zero protocol fee is supported. Any nonzero/new fee, unavailable provider, mismatched chain/contract, invalid trustline/gas balance or failed simulation stops preparation.
- Two external wallet signatures: reviewed exact Sui transaction bytes, then destination Stellar mint XDR. No automatic relay and no Mainnet. A successful source burn is not a completed bridge.

Circle's CCTP documentation identifies the exact V2 packages/state objects and SIP-58 PTB:
1. `0x2::coin::redeem_funds` with native USDC withdrawal of the exact amount.
2. `TokenMessengerMinterV2::deposit_for_burn::deposit_for_burn` with domain 27, both mint recipient and destination caller set to the fixed Stellar Testnet CctpForwarder contract payload, zero max fee, minimum finality 2000, and exact forwarder hook containing the recipient G-strkey.
3. `StablecoinHandler::handler::burn`, using native USDC treasury and deny list.
4. `TokenMessengerMinterV2::deposit_for_burn::complete_burn` emits the CCTP message.

The adapter uses pinned official Mysten SDK `@mysten/sui@3.2.0`, current gRPC API (public JSON-RPC is deprecated), explicit network identity, object types and initial shared versions, unpaused state and verified remote token messenger dynamic field mapping to Circle's Stellar Testnet minter. It checks the actual Circle fee API and destination Stellar contract readiness. SDK BCS serialization and decoding are used rather than accepting arbitrary client instructions.

## Verification and recovery

- Preparation returns exact unsigned base64 BCS `transactionBytes` and `sourceTxHash` computed from those bytes. No signed transaction accepted by the server. Exact source, caller, asset, amount, hook, gas ownership, bound budget and epoch are checked before real-gas source simulation. Do not broadcast a wallet-rewritten envelope.
- Source attestation lookup requires exact BCS digest, correctly structured PTB, verified successful checked-point source transaction and native USDC debit; verifies the official CCTP V2 MessageSent event's BCS bytes with the observed source authenticator and token IDs. A prior server-side prepared digest must match when available. After restart, chain recovery still requires exact PTB and event validation; no claim is inferred from a hash or payment description alone.
- Circle sandbox attestation is requested using the base58 Sui digest. All immutable raw message bytes must match the actual source event; nonce and executed finality are populated by the attester. Reject wrong domain, sender, recipient, hook, token, amount, fee, nonce, finality, length, or multiple messages. Only after actual Soroban simulation verifies Circle signatures/replay constraints is the exact unsigned mint XDR returned. No user-supplied raw attestation is accepted by HTTP.
- `SOURCE_PENDING`, `ATTESTATION_PENDING`, `ATTESTED_NOT_MINTED`, `MINT_READY_UNSIGNED` are distinct states. None constitutes actual destination settlement. The common bridge router must independently verify successful Stellar receipt before declaring completion.

## Real evidence and limitations

On Dec 28 2026, live read-only Sui Testnet gRPC successfully confirmed the fixed chain identifier (genesis prefix `4c78adac`), V2 messenger/transmitter/handler/treasury/deny-list shared objects and domain 27 dynamic remote messenger mapping to the exact Stellar Testnet minter. A real historical Sui Testnet CCTP V2 public transaction (digest `9g47gWGSF9Qs3THoXX9a4Hc2LKn3JwPUoR6FYfVCmjSL`, **different destination domain**, not our bridge) provided the actual source CCTP authenticator, native token ID and raw MessageSent BCS structure. No user wallet, signature, or burn was made during verification.

The actual Circle sandbox fee endpoint in this execution environment returned HTTP 403 for both Sui 8→27 and Base 6→27. The adapter therefore fails closed; a mocked fee response used only for isolating live Sui source checks is not evidence of a complete route. A new real funded source wallet, actual destination trustline, live zero-fee response, successful unsigned real-gas simulation, wallet approval and independently verified source/attestation/destination receipt are necessary before claiming end-to-end success. The four adapter tests use real SDK BCS/XDR serialization with explicit mock transports, including malformed messages, network mismatch, insufficient funds and trustline, changed fee, wrong PTB, mocked gas, source event verification and mint simulation gating.

## Official sources

- [Circle Sui V2 packages and state objects](https://developers.circle.com/cctp/references/sui-packages)
- [Circle Sui burn/attest/mint quickstart](https://developers.circle.com/cctp/quickstarts/transfer-usdc-sui-arc)
- [Circle Stellar CctpForwarder payload](https://developers.circle.com/cctp/references/stellar)
- [Circle CCTP raw message format](https://developers.circle.com/cctp/references/technical-guide)
- [Mysten Sui bridging docs](https://docs.sui.io/onchain-finance/fungible-tokens/sui-bridging)
