import {
  Address, Networks, StrKey, xdr, hash, authorizeEntry, buildAuthorizationEntryPreimage,
} from '@stellar/stellar-sdk';
import { signAuthPayload, verifyAuthPayload } from '../scripts/pq-auth.mjs';

// Build only; never submit or broadcast. Sign only an exact reviewed, address-bound
// Testnet invocation, rather than trusting a provider's unreviewed simulation.
export async function authorizeReviewedTestnet({
  entry, reviewedInvocation, account, latestLedger, expiresLedger, signer,
}) {
  if (!StrKey.isValidContract(account)) throw new Error('Expected base contract account');
  if (entry.credentials.type !== 'sorobanCredentialsAddressV2') {
    throw new Error('Address-bound V2 credentials required');
  }
  const address = Address.fromScAddress(entry.credentials.addressV2.address).toString();
  if (address !== account) throw new Error('Wrong credential account');
  if (!Buffer.from(entry.rootInvocation.toXdr()).equals(Buffer.from(reviewedInvocation.toXdr()))) {
    throw new Error('Invocation no longer matches approval');
  }
  if (!Number.isSafeInteger(latestLedger) || latestLedger < 0 ||
      !Number.isSafeInteger(expiresLedger) || expiresLedger <= latestLedger ||
      expiresLedger - latestLedger > 120 || expiresLedger > 0xffffffff) {
    throw new Error('Invalid signature expiration ledger');
  }
  return authorizeEntry(
    entry,
    async (_preimage, payload) => ({
      signatureScVal: xdr.ScVal.scvBytes(signAuthPayload(signer.privateKey, payload)),
      address: account,
    }),
    expiresLedger,
    Networks.TESTNET,
    account,
  );
}

export function verifySignedEntry(entry, publicKey, network = Networks.TESTNET) {
  if (entry.credentials.type !== 'sorobanCredentialsAddressV2') return false;
  const { signature, signatureExpirationLedger } = entry.credentials.addressV2;
  if (signature.type !== 'scvBytes') return false;
  const preimage = buildAuthorizationEntryPreimage(entry, signatureExpirationLedger, network);
  return verifyAuthPayload(publicKey, hash(preimage.toXdr()), signature.bytes.toXdrObject());
}
