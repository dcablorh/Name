# Receive USDC on another network (implementation candidate)

Goal: a recipient signs in with the social identity named in the escrow, chooses their receiving test network, pastes their public address, reviews the exact destination and amount, and confirms. They never need to connect their destination wallet or share a private key.

The existing bridge is inbound-only. This candidate implements address review and exact outbound CCTP message matching, not a live payout. Existing escrow claims require recipient authorization; that requirement must remain intact.

## Intended flow

1. Verify the actual social identity and bind the verified session to the exact existing payment. Claim to the existing browser-held Stellar device wallet, not an operator custody address. The wallet signs the existing ownership proof and claim.
2. The recipient chooses Base Sepolia, Monad Testnet, Solana Devnet, or Sui Testnet and pastes the destination public address. Base and Monad share address format, so the network must always be explicit. Solana requires canonical owner and the correct Circle USDC associated token account; it is not valid to mint to an arbitrary public key.
3. Before claiming for outbound delivery, verify the actual destination route, fee quote, source asset and spendable wallet balance. CCTP handles six decimals on destination; reject amounts with additional Stellar precision, never silently truncate. Review exact gross amount, fee ceiling, minimum delivered amount, chain, full destination, and expiry.
4. After explicit approval, the device wallet signs exact bounded Stellar approval and burn transactions. Do not ask for a destination wallet connection. Use Circle forwarding on supported and actually quoted routes (Base, Monad, Solana); for Sui a funded destination relayer is required. No outbound burn is allowed without a verified delivery mechanism and durable recovery state.
5. Verify the official Stellar Testnet burn and Circle attestation, including destination domain, address bytes, amount, fee, exact source signer, expected messenger and exact hook. Track nonce, source hash and destination receipt durably; verify the exact destination USDC mint before reporting payment delivered. If the browser closes, recovery must not repeat an uncertain burn or mint.

## Implementation and verification status

- Address review for all four networks, EIP-55 when using mixed-case EVM addresses, strict Solana owner and derived official Devnet USDC ATA, full Sui address; explicit network and six-decimal quantities. No destination wallet connection.
- Exact CCTP message matcher with tamper rejection; matching a message never counts as receipt validation.
- No payout API or UI has been enabled. On Dec 29, a separately funded Stellar Testnet QA wallet approved and burned 1 native test USDC, then Circle forwarded 0.947371 test USDC to a fresh Base Sepolia public address (0.052629 USDC fee). The source burn, exact attestation and destination mint log were independently confirmed without connecting the destination wallet. See [transaction evidence](../evidence/outbound-base-testnet.json). Monad, Solana and Sui delivery are not yet verified. Durable application recovery and device wallet signing still need implementation. A failed quote or unavailable relayer must block burning.
- XLM is not covered by native USDC CCTP; do not claim automatic conversion.
- Current candidate is Testnet only and has no seed handling, signing or broadcasting.

Official references:
- https://developers.circle.com/cctp/references/stellar
- https://developers.circle.com/cctp/references/stellar-contracts
- https://developers.circle.com/cctp/quickstarts/transfer-usdc-stellar-arc
- https://developers.circle.com/crosschain-transfers/supported-blockchains
- https://developers.circle.com/crosschain-transfers/forwarding-service
- https://developers.circle.com/cctp/references/technical-guide
