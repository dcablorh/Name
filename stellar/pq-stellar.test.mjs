import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Address, Networks, StrKey, xdr, nativeToScVal } from '@stellar/stellar-sdk';
import { generateSigner } from '../scripts/pq-auth.mjs';
import { authorizeReviewedTestnet, verifySignedEntry } from './pq-stellar.mjs';

const contract = (n) => StrKey.encodeContract(Buffer.alloc(32,n));
const invocation = (n) => new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(contract(2)).toScAddress(),
      functionName: 'open',
      args: [nativeToScVal(BigInt(n),{type:'i128'})]
    })
  ),
  subInvocations: [],
});
function entry(fn,account=contract(1),nonce=9n) {
  return new xdr.SorobanAuthorizationEntry({
    rootInvocation: fn,
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(account).toScAddress(), nonce,
        signatureExpirationLedger: 0, signature:xdr.ScVal.scvBytes(Buffer.alloc(0))
      })
    ),
  });
}
test('SDK encodes actual CAP-71 V2 authorization entry signed by ML-DSA-65', async () => {
  const signer=generateSigner(), reviewedInvocation=invocation(10000000);
  const unsigned=entry(reviewedInvocation);
  const signed=await authorizeReviewedTestnet({entry:unsigned,reviewedInvocation,account:contract(1),latestLedger:100,expiresLedger:110,signer});
  const serialized=signed.toXdr('base64');
  const restored=xdr.SorobanAuthorizationEntry.fromXdr(serialized,'base64');
  assert.equal(restored.credentials.addressV2.signature.bytes.toXdrObject().length,3309);
  assert.equal(verifySignedEntry(restored,signer.publicKey),true);
  assert.equal(verifySignedEntry(restored,signer.publicKey,Networks.PUBLIC),false);
  const changed=new xdr.SorobanAuthorizationEntry({
    credentials: restored.credentials,
    rootInvocation: invocation(20000000)
  });
  assert.equal(verifySignedEntry(changed,signer.publicKey),false);
  const changedAccount = new xdr.SorobanAuthorizationEntry({
    rootInvocation: restored.rootInvocation,
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({...restored.credentials.addressV2,address:Address.fromString(contract(3)).toScAddress()})
    )
  });
  assert.equal(verifySignedEntry(changedAccount,signer.publicKey),false);
});
test('signer refuses changed invocation, credential address, and excessive expiry', async () => {
  const signer=generateSigner(),reviewedInvocation=invocation(1);
  const params={entry:entry(reviewedInvocation),reviewedInvocation,account:contract(1),latestLedger:100,expiresLedger:110,signer};
  await assert.rejects(authorizeReviewedTestnet({...params,entry:entry(invocation(2))}),/Invocation no longer/);
  await assert.rejects(authorizeReviewedTestnet({...params,entry:entry(reviewedInvocation,contract(3))}),/Wrong credential/);
  await assert.rejects(authorizeReviewedTestnet({...params,expiresLedger:221}),/expiration/);
});
