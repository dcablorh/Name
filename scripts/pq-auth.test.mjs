import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSigner, signAuthPayload, verifyAuthPayload, demo } from './pq-auth.mjs';

test('ML-DSA-65 signs exact 32-byte Soroban auth payload and verifies', () => {
 const key = generateSigner();
 const payload = Buffer.alloc(32, 0x42);
 const signature = signAuthPayload(key.privateKey, payload);
 assert.equal(key.publicKey.length, 1952);
 assert.equal(signature.length, 3309);
 assert.equal(verifyAuthPayload(key.publicKey, payload, signature), true);
});
test('wrong public key rejected', () => {
 const a=generateSigner(), b=generateSigner(), payload=Buffer.alloc(32);
 assert.equal(verifyAuthPayload(b.publicKey,payload,signAuthPayload(a.privateKey,payload)),false);
});
test('malformed key, payload and signature rejected', () => {
 const key=generateSigner(), payload=Buffer.alloc(32);
 const signature=signAuthPayload(key.privateKey,payload);
 assert.throws(() => signAuthPayload(key.privateKey,Buffer.alloc(31)));
 assert.throws(() => verifyAuthPayload(Buffer.alloc(1951),payload,signature));
 assert.throws(() => verifyAuthPayload(key.publicKey,payload,Buffer.alloc(3308)));
});
test('modified message, signature and domain fail; no live transaction', () => {
 const result=demo();
 assert.equal(result.originalAccepted,true);
 assert.equal(result.modifiedPayloadRejected,true);
 assert.equal(result.corruptedSignatureRejected,true);
 assert.equal(result.wrongContextRejected,true);
 assert.equal(result.transactionSubmitted,false);
});
