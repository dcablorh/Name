# Receive USDC on another network

Goal: a recipient signs in with the social identity named in the escrow, chooses their receiving test network, pastes their public address, reviews the exact destination and amount, and confirms. They never need to connect their destination wallet or share a private key.

The outbound payout page is live at https://relayname-testnet.onrender.com/#receive for Base Sepolia, Monad Testnet and Solana Devnet. Existing escrow claims require recipient authorization; that requirement must remain intact.

## Intended flow

1. Verify the actual social identity and bind the verified session to the exact existing payment. Claim to the existing browser-held Stellar device wallet, not an operator custody address. The wallet signs the existing ownership proof and claim.
2. The recipient chooses Base Sepolia, Monad Testnet or Solana Devnet and pastes the destination public address. Base and Monad share address format, so the network must always be explicit. Solana requires canonical owner and the correct Circle USDC associated token account; it is not valid to mint to an arbitrary public key.
3. Before claiming for outbound delivery, verify the actual destination route, fee quote, source asset and spendable wallet balance. CCTP handles six decimals on destination; reject amounts with additional Stellar precision, never silently truncate. Review exact gross amount, fee ceiling, minimum delivered amount, chain, full destination, and expiry.
4. After explicit approval, the source wallet signs exact bounded Stellar approval and burn transactions. Do not ask for a destination wallet connection. Use Circle forwarding on supported and actually quoted routes (Base, Monad, Solana); for Sui a funded destination relayer is required. No outbound burn is allowed without a verified delivery mechanism and durable recovery state.
5. Verify the official Stellar Testnet burn and Circle attestation, including destination domain, address bytes, amount, fee, exact source signer, expected messenger and exact hook. Track nonce, source hash and destination receipt durably; verify the exact destination USDC mint before reporting payment delivered. If the browser closes, recovery must not repeat an uncertain burn or mint.

## Implementation and verification status

- Address review for all four networks, EIP-55 when using mixed-case EVM addresses, strict Solana owner and derived official Devnet USDC ATA, full Sui address; explicit network and six-decimal quantities. No destination wallet connection.
- Exact CCTP message matcher with tamper rejection; matching a message never counts as receipt validation.
- The separately gated payout API and paste-address page are implemented for Base Sepolia, Monad Testnet and Solana Devnet. The outbound route follows the existing public-USDC Testnet opt-in, with ENABLE_OUTBOUND_TESTNET=0 as an emergency disable. The live page passed all three unsigned address and fee reviews. On Dec 29, a separately funded Stellar Testnet QA wallet approved and burned 1 native test USDC, then Circle forwarded 0.947371 test USDC to a fresh Base Sepolia public address (0.052629 USDC fee). The source burn, exact attestation and destination mint log were independently confirmed without connecting the destination wallet. See [transaction evidence](../evidence/outbound-base-testnet.json). Monad was also verified through the new server service: 1 native Testnet USDC burned and 0.949516 minted to the exact address. See [Monad evidence](../evidence/outbound-monad-testnet.json). Solana Devnet also received 0.879535 native test USDC and its new associated token account was created by Circle forwarding. See [Solana evidence](../evidence/outbound-solana-testnet.json). Sui remains disabled: a dedicated Sui Testnet gas sponsor now has 2 SUI and passed a non-broadcast real-gas simulation, but Circle’s sandbox fee API returns HTTP 400 for Stellar→Sui. The [relay candidate and verification notes](https://github.com/dcablorh/Name/blob/feature/sui-outbound-relay/docs/SUI_OUTBOUND_RELAY.md) are isolated on a review branch; no source burn or destination mint has been attempted for Sui. The browser stores an exact pending transaction hash before submission, coordinates concurrent submission using Web Locks, and checks the on-chain receipt after a refresh. Source wallet signing is still required; the destination wallet is never connected. The claim receipt links to the payout page and prefills the claimed source and amount. The full browser flow and new device-wallet USDC trustline setup are not yet verified. Chromium executable is missing and the download was blocked; local HTTP receipt verification and Node exact-envelope checks passed. A failed quote or unavailable relayer must block burning.
- XLM is not covered by native USDC CCTP; do not claim automatic conversion.
- The route is Testnet only. The API prepares and submits exact reviewed, user-signed envelopes; it never receives a seed or private key. Source signing runs in a user-controlled wallet. The destination wallet is not connected.

Official references:
- https://developers.circle.com/cctp/references/stellar
- https://developers.circle.com/cctp/references/stellar-contracts
- https://developers.circle.com/cctp/quickstarts/transfer-usdc-stellar-arc
- https://developers.circle.com/crosschain-transfers/supported-blockchains
- https://developers.circle.com/crosschain-transfers/forwarding-service
- https://developers.circle.com/cctp/references/technical-guide

## Review route

With public USDC Testnet enabled (or ENABLE_OUTBOUND_TESTNET=1 in a permitted private/local Testnet environment), open /#receive. Enter a funded Stellar USDC source, select Base, Monad or Solana, paste the public destination address and amount. Review and sign the bounded approval, check its result, then review and sign the burn. The destination receipt must be verified. Do not retry an uncertain transaction.
