# Solana Devnet to Stellar Testnet CCTP V2 candidate

This is a separately gated **native test USDC wallet-to-wallet route**, not a
social-handle escrow deposit. Test tokens only. Source domain 5, destination
domain 27, hard finality threshold 2000, zero protocol fee only. On-chain
destination forwarding uses the official Stellar Testnet CctpForwarder
contract as BOTH mintRecipient and destinationCaller, with exact 24 zero
magic bytes + four zero version bytes + 4-byte big-endian UTF-8 G-address
length + G-address bytes. No extra forwarder service frames or recipient
substitutions. USDC has 6 decimal source units; Stellar credit is ×10 integer
units (7 decimals).

## Flow

1. Browser/user generates a separate fresh locally held Solana event-account
   Ed25519 key; send only its public address plus source public wallet,
   destination G-address, reviewed amount and zero max fee. Keep the key
   client-side until signing; do not transmit Recovery phrases or secrets.
2. `prepareSolanaBurn` rechecks exact Devnet genesis, executable V2 program
   IDs, Devnet USDC SPL mint and remote-domain PDA; verifies Circle zero
   Standard fee, live Stellar CCTP instances, destination authorized USDC
   trustline capacity, source ATA balance, funded source SOL and fresh event
   account. It simulates the one exact source burn instruction and returns an
   unsigned legacy transaction with required source+event signers, blockhash,
   expiry-height, exact network fee and event-rent estimate bounded to 0.01
   test SOL combined. It does not fund, sign or send.
3. Inspect the exact transaction, sign using your Devnet wallet plus local
   event key, and submit only to Devnet using user-controlled tools. No
   automatic burn retries; preserve the source transaction signature and
   event public key. Pending or missing source receipt is not a failed burn.
4. `readSolanaCctpAttestation` reads finalized source receipt, verifies the two
   Ed25519 signatures, exact compiled message, source ATA token balance
   delta and event-account rent, and queries Circle Iris sandbox. Shared
   validator binds source domain/program/token/wallet, amount, both forwarder
   fields, hook recipient, zero fees and hard finality.
5. `prepareSolanaCctpMint` revalidates the actual source/attestation, destination
   trustline, and simulates the official Stellar mint-and-forward invocation.
   User reviews unsigned Testnet envelope and signs/submits from their own
   Stellar wallet. Do not treat an attestation or XDR as settlement. Router
   verifies exact confirmed destination receipt and USDC transfer.

## Actual verification and limitations

Official RPC live read-only verification returned ready: exact full Solana
Devnet genesis hash, live Circle V2 program IDs, official six-decimal Devnet
USDC mint, Solana remote domain-27 PDA matching official Stellar
TokenMessengerMinter, zero Standard fee on Iris and live Stellar Testnet
CctpForwarder/TokenMessengerMinter. Intermittent RPC timeouts returned
not-ready as intended.

Three focused tests pass: exact ABI/PDA/hook, synthetic funded simulation and
trustline/network/fee gates, actual local ephemeral Ed25519 signatures on a
synthetic receipt + altered recipient/amount refusal. No live source burn or
destination mint has been submitted or verified. A funded actual Devnet USDC
wallet plus Devnet SOL and a funded Stellar Testnet account with the exact
USDC trustline are required for a real end-to-end demonstration. Circle
faucet: https://faucet.circle.com/ (availability and wallet funding not
assumed). The web application must not collect the event account private key
or wallet seed; a client-generated event account is required by Circle
onchain code.

## Primary sources

- https://developers.circle.com/cctp/references/solana-programs
- https://developers.circle.com/cctp/references/stellar
- https://developers.circle.com/cctp/references/stellar-contracts
- https://developers.circle.com/cctp/references/technical-guide
- https://github.com/circlefin/solana-cctp-contracts/tree/master/programs/v2
- https://github.com/circlefin/circle-cctp-crosschain-transfer/blob/master/src/lib/solana-utils.ts
