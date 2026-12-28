/** Host-only service-secret derivation. No generated fallback, network access,
 * filesystem writes, or secret output. Changing domain labels is a migration. */
import { createPrivateKey, createPublicKey, hkdfSync } from 'node:crypto';

const SPKI_PREFIX=Buffer.from('308207b2300b0609608648016503040312038207a100','hex');
// RFC 9881 §5.1: OneAsymmetricKey v0 with id-ml-dsa-65 OID (no params),
// privateKey OCTET STRING containing seed-only [0] IMPLICIT OCTET STRING.
// The 32-byte seed follows this fixed 22-byte DER header (54 bytes total).
const SEED_PKCS8_PREFIX=Buffer.from('3034020100300b060960864801650304031204228020','hex');
const SALT=Buffer.from('tagnym/real-identity/testnet/v1','utf8');
const present=value=>value!==undefined&&value!==null&&value!=='';
const assert=(ok,message)=>{if(!ok)throw new Error(message);};
const eq=(a,b)=>Buffer.from(a).equals(Buffer.from(b));

function signerFromPrivateKey(privateKey){
  assert(privateKey?.type==='private'&&privateKey.asymmetricKeyType==='ml-dsa-65','Expected ML-DSA-65 attester key');
  const encoded=createPublicKey(privateKey).export({type:'spki',format:'der'});
  assert(encoded.length===SPKI_PREFIX.length+1952&&eq(encoded.subarray(0,SPKI_PREFIX.length),SPKI_PREFIX),'Unexpected attester public-key encoding');
  return {privateKey,publicKey:Buffer.from(encoded.subarray(SPKI_PREFIX.length))};
}
export function signerFromPkcs8Base64(value){
  assert(typeof value==='string'&&value.length>0&&value.length<=16000&&/^[A-Za-z0-9+/]+={0,2}$/.test(value),'Missing or malformed ML-DSA attester key');
  const der=Buffer.from(value,'base64');
  assert(der.toString('base64')===value,'Attester key must be canonical DER base64');
  try{return signerFromPrivateKey(createPrivateKey({key:der,format:'der',type:'pkcs8'}));}
  finally{der.fill(0);}
}
export function signerFromMlDsaSeed(seed){
  assert(seed instanceof Uint8Array&&seed.byteLength===32,'ML-DSA seed must be exactly 32 bytes');
  const der=Buffer.concat([SEED_PKCS8_PREFIX,seed]);
  try{return signerFromPrivateKey(createPrivateKey({key:der,format:'der',type:'pkcs8'}));}
  finally{der.fill(0);}
}
function readRoot(env){
  const root=env.REAL_IDENTITY_ROOT_SECRET_HEX,a=env.REAL_IDENTITY_ROOT_A_HEX,b=env.REAL_IDENTITY_ROOT_B_HEX;
  const direct=present(root),halves=present(a)||present(b),derived=direct||halves;
  if(!derived)return null;
  assert(!present(env.REAL_IDENTITY_ATTESTER_PKCS8_B64)&&!present(env.REAL_IDENTITY_COMMITMENT_SECRET_HEX),
    'Ambiguous real identity secret configuration: choose root derivation or direct secrets, not both');
  assert(!(direct&&halves),'Ambiguous root secret configuration: choose 64-hex root or two 32-hex halves');
  if(direct){
    assert(typeof root==='string'&&/^[a-f0-9]{64}$/.test(root)&&!/^0+$/.test(root),'Root secret must be nonzero 64 lowercase hex characters');
    return Buffer.from(root,'hex');
  }
  assert(typeof a==='string'&&typeof b==='string'&&/^[a-f0-9]{32}$/.test(a)&&/^[a-f0-9]{32}$/.test(b)&&a!==b&&!/^0+$/.test(a)&&!/^0+$/.test(b),
    'Two independent nonzero lowercase 32-hex root halves must both be configured');
  return Buffer.from(a+b,'hex');
}
function derive(root,label){
  return Buffer.from(hkdfSync('sha256',root,SALT,Buffer.from(label,'utf8'),32));
}
export function attesterSignerFromEnv(env=process.env){
  const root=readRoot(env);
  if(root){
    let seed;
    try{seed=derive(root,'ml-dsa-65/attester-seed');return signerFromMlDsaSeed(seed);}
    finally{seed?.fill(0);root.fill(0);}
  }
  return present(env.REAL_IDENTITY_ATTESTER_PKCS8_B64)?signerFromPkcs8Base64(env.REAL_IDENTITY_ATTESTER_PKCS8_B64):null;
}
export function identityCommitmentSecretFromEnv(env=process.env){
  const root=readRoot(env);
  if(root){
    let key;
    try{key=derive(root,'github-stable-id/identity-commitment-hmac');return key.toString('hex');}
    finally{key?.fill(0);root.fill(0);}
  }
  const direct=env.REAL_IDENTITY_COMMITMENT_SECRET_HEX;
  if(!present(direct))return null;
  assert(typeof direct==='string'&&/^[a-f0-9]{64}$/.test(direct)&&!/^0+$/.test(direct),'Identity commitment secret must be nonzero 64 lowercase hex characters');
  return direct;
}
