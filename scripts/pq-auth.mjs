import { createPublicKey, generateKeyPairSync, sign, verify, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

// A local interoperability harness for the Soroban contract account. Not a wallet,
// not a transaction submission path. No key is written to disk.
export const CONTEXT = 'orbit-handlepay-auth/v1';
export const KEY_LENGTH = 1952;
export const SIGNATURE_LENGTH = 3309;
const SPKI_PREFIX = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

function exactBytes(value, length, label) {
  if (!(value instanceof Uint8Array) || value.byteLength !== length) {
    throw new TypeError(`${label} must be ${length} bytes`);
  }
  return Buffer.from(value);
}

export function generateSigner() {
  const { publicKey, privateKey } = generateKeyPairSync('ml-dsa-65');
  const encoded = publicKey.export({ type: 'spki', format: 'der' });
  if (encoded.length !== SPKI_PREFIX.length + KEY_LENGTH ||
      !encoded.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX)) {
    throw new Error('Unexpected ML-DSA-65 public-key encoding');
  }
  return { publicKey: Buffer.from(encoded.subarray(SPKI_PREFIX.length)), privateKey };
}

export function signAuthPayload(privateKey, payload) {
  if (privateKey?.asymmetricKeyType !== 'ml-dsa-65' || privateKey.type !== 'private') {
    throw new TypeError('ML-DSA-65 private key required');
  }
  const message = exactBytes(payload, 32, 'Soroban authorization payload');
  return exactBytes(sign(null, message, {
    key: privateKey, context: Buffer.from(CONTEXT)
  }), SIGNATURE_LENGTH, 'ML-DSA signature');
}

export function verifyAuthPayload(publicKey, payload, signature, context = CONTEXT) {
  const raw = exactBytes(publicKey, KEY_LENGTH, 'ML-DSA public key');
  const msg = exactBytes(payload, 32, 'Soroban authorization payload');
  const sig = exactBytes(signature, SIGNATURE_LENGTH, 'ML-DSA signature');
  const key = createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, raw]), type: 'spki', format: 'der'
  });
  return verify(null, msg, { key, context: Buffer.from(context) }, sig);
}

export function demo() {
  const signer = generateSigner();
  const payload = randomBytes(32);
  const signature = signAuthPayload(signer.privateKey, payload);
  const tampered = Buffer.from(payload);
  tampered[0] ^= 1;
  const corrupt = Buffer.from(signature);
  corrupt[0] ^= 1;
  return {
    algorithm: 'ML-DSA-65', context: CONTEXT, verification: 'local-node-crypto',
    publicKeyBytes: signer.publicKey.length, signatureBytes: signature.length,
    originalAccepted: verifyAuthPayload(signer.publicKey, payload, signature),
    modifiedPayloadRejected: !verifyAuthPayload(signer.publicKey, tampered, signature),
    corruptedSignatureRejected: !verifyAuthPayload(signer.publicKey, payload, corrupt),
    wrongContextRejected: !verifyAuthPayload(signer.publicKey, payload, signature, 'different-context'),
    transactionSubmitted: false
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(demo(), null, 2));
}
