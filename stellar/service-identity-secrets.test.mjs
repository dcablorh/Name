import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, hkdfSync } from 'node:crypto';
import { Networks, StrKey } from '@stellar/stellar-sdk';
import { generateSigner, signAuthPayload, verifyAuthPayload } from '../scripts/pq-auth.mjs';
import { attesterSignerFromEnv, identityCommitmentSecretFromEnv, signerFromMlDsaSeed } from './service-identity-secrets.mjs';
import { realTestnetAdapterFromEnv } from './real-identity-claim.mjs';
import { provisionTestnet } from './provision-real-testnet.mjs';

// Public synthetic vectors, never production/host key material.
const halves={REAL_IDENTITY_ROOT_A_HEX:'11'.repeat(16),REAL_IDENTITY_ROOT_B_HEX:'22'.repeat(16)};
const root={REAL_IDENTITY_ROOT_SECRET_HEX:halves.REAL_IDENTITY_ROOT_A_HEX+halves.REAL_IDENTITY_ROOT_B_HEX};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
test('RFC9881 seed-only PKCS8 import derives deterministic native ML-DSA-65 key; actual signature verifies',()=>{
  const x=attesterSignerFromEnv(root),y=attesterSignerFromEnv(halves);
  assert.equal(x.privateKey.asymmetricKeyType,'ml-dsa-65');assert.equal(x.publicKey.length,1952);
  assert.deepEqual(x.publicKey,y.publicKey);
  assert.equal(digest(x.publicKey),'e6923857dd9c3cb62dc83bb7fac0fdf5b1a1665a2de844f0cd03d9bcc5d0abcb');
  const wrong=attesterSignerFromEnv({REAL_IDENTITY_ROOT_SECRET_HEX:'22'.repeat(16)+'11'.repeat(16)});
  assert.notDeepEqual(wrong.publicKey,x.publicKey);
  const payload=Buffer.alloc(32,42),sig=signAuthPayload(x.privateKey,payload);
  assert.ok(verifyAuthPayload(y.publicKey,payload,sig));assert.ok(!verifyAuthPayload(wrong.publicKey,payload,sig));
});
test('HKDF labels separate signing seed from HMAC key, invariant across root encoding and restart',()=>{
  const commitment=identityCommitmentSecretFromEnv(root);
  assert.equal(commitment.length,64);assert.equal(commitment,identityCommitmentSecretFromEnv(halves));
  assert.equal(digest(Buffer.from(commitment,'hex')),'5ff6f603de97fbf28c6fa31f15c0f277d495a38cb30c083df080663e1dc92a92');
  const seed=Buffer.from(hkdfSync('sha256',Buffer.from(root.REAL_IDENTITY_ROOT_SECRET_HEX,'hex'),
    Buffer.from('tagnym/real-identity/testnet/v1'),Buffer.from('ml-dsa-65/attester-seed'),32));
  assert.notEqual(seed.toString('hex'),commitment);
  assert.deepEqual(signerFromMlDsaSeed(seed).publicKey,attesterSignerFromEnv(root).publicKey);
});
test('preserves independent direct PKCS8 and commitment secret support; no fallback when missing',()=>{
  const signer=generateSigner(),b64=signer.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
  const env={REAL_IDENTITY_ATTESTER_PKCS8_B64:b64,REAL_IDENTITY_COMMITMENT_SECRET_HEX:'33'.repeat(32)};
  assert.deepEqual(attesterSignerFromEnv(env).publicKey,signer.publicKey);
  assert.equal(identityCommitmentSecretFromEnv(env),env.REAL_IDENTITY_COMMITMENT_SECRET_HEX);
  assert.equal(attesterSignerFromEnv({}),null);assert.equal(identityCommitmentSecretFromEnv({}),null);
});
test('incomplete, malformed, duplicate halves, zero or mixed root/direct rejected without secret echo',()=>{
  const inputs=[{REAL_IDENTITY_ROOT_A_HEX:halves.REAL_IDENTITY_ROOT_A_HEX},
    {...halves,REAL_IDENTITY_ROOT_B_HEX:halves.REAL_IDENTITY_ROOT_A_HEX},
    {...halves,REAL_IDENTITY_ROOT_B_HEX:'xyz'},
    {...halves,...root},
    {REAL_IDENTITY_ROOT_SECRET_HEX:'00'.repeat(32)},
    {REAL_IDENTITY_ROOT_SECRET_HEX:'bad'},
    {...root,REAL_IDENTITY_COMMITMENT_SECRET_HEX:'33'.repeat(32)},
    {...halves,REAL_IDENTITY_ATTESTER_PKCS8_B64:'anything'}];
  for(const env of inputs){
    assert.throws(()=>attesterSignerFromEnv(env),/Root|root|Ambiguous/);
    assert.throws(()=>identityCommitmentSecretFromEnv(env),/Root|root|Ambiguous/);
  }
});
test('adapter consumes derived signer and public contract config without network action',()=>{
  const c=n=>StrKey.encodeContract(Buffer.alloc(32,n));
  const a=realTestnetAdapterFromEnv({...halves,ENABLE_REAL_IDENTITY_TESTNET:'1',REAL_IDENTITY_ESCROW_CONTRACT:c(1),REAL_IDENTITY_ATTESTER_CONTRACT:c(2)});
  assert.equal(a.canAttest,true);
});
test('provisioner is explicit, requires service signer, rejects Mainnet before any funding',async()=>{
  let touched=0;const fake={getNetwork:async()=>{touched++;return {passphrase:Networks.PUBLIC,protocolVersion:30};},fundAddress:async()=>{throw new Error('must not fund mainnet');}};
  await assert.rejects(provisionTestnet({signer:null},{rpc:fake}),/signer required/);assert.equal(touched,0);
  await assert.rejects(provisionTestnet({signer:attesterSignerFromEnv(root)},{rpc:fake}),/Testnet|Expected values/);assert.equal(touched,1);
});
test('explicit provisioning returns only public progress before bounded Friendbot failure; no retry',async()=>{
  let requests=0;const seen=[];const fake={getNetwork:async()=>({passphrase:Networks.TESTNET,protocolVersion:30}),fundAddress:async()=>{requests++;throw new Error('synthetic timeout');}};
  await assert.rejects(provisionTestnet({signer:attesterSignerFromEnv(root),onProgress:p=>seen.push(p)},{rpc:fake}),/timeout/);
  assert.equal(requests,1);assert.equal(seen.length,2);
  for(const row of seen){assert.ok(StrKey.isValidEd25519PublicKey(row.readSource));assert.ok(!Object.hasOwn(row,'privateKey'));}
});
