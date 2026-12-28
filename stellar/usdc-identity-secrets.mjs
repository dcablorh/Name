/** Dedicated USDC Testnet host-only secret domain. No credential reads outside
 * explicit passed environment, no startup writes, generated fallback or output. */
import { hkdfSync } from 'node:crypto';
import { signerFromMlDsaSeed,signerFromPkcs8Base64 } from './service-identity-secrets.mjs';
const salt=Buffer.from('tagnym/usdc-identity/testnet/v1','utf8');
const present=v=>v!==undefined&&v!==null&&v!=='';
const assert=(ok,message)=>{if(!ok)throw Error(message)};
const nonzeroHex=(v,n)=>typeof v==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(v)&&!/^0+$/.test(v);
function rootFromEnv(env){
  const root=env.USDC_IDENTITY_ROOT_SECRET_HEX,a=env.USDC_IDENTITY_ROOT_A_HEX,b=env.USDC_IDENTITY_ROOT_B_HEX;
  const direct=present(root),halves=present(a)||present(b);
  if(!direct&&!halves)return null;
  assert(!present(env.USDC_IDENTITY_ATTESTER_PKCS8_B64)&&!present(env.USDC_IDENTITY_COMMITMENT_SECRET_HEX),
    'USDC secret configuration must use either dedicated root or dedicated direct keys');
  assert(!(direct&&halves),'USDC root must use one full value or two halves, not both');
  if(direct)assert(nonzeroHex(root,64),'USDC root must be nonzero 64 lowercase hex');
  else assert(nonzeroHex(a,32)&&nonzeroHex(b,32)&&a!==b,'USDC root requires two independent nonzero 32-hex halves');
  const joined=direct?root:a+b;
  const nativeRoot=env.REAL_IDENTITY_ROOT_SECRET_HEX;
  const nativeHalves=nonzeroHex(env.REAL_IDENTITY_ROOT_A_HEX,32)&&nonzeroHex(env.REAL_IDENTITY_ROOT_B_HEX,32)?
    env.REAL_IDENTITY_ROOT_A_HEX+env.REAL_IDENTITY_ROOT_B_HEX:null;
  assert(joined!==nativeRoot&&joined!==nativeHalves,'USDC must use a separate host root');
  return Buffer.from(joined,'hex');
}
function derive(root,label){return Buffer.from(hkdfSync('sha256',root,salt,Buffer.from(label,'utf8'),32));}
export function usdcAttesterSignerFromEnv(env=process.env){
  const root=rootFromEnv(env);
  if(root){
    let seed;
    try{seed=derive(root,'ml-dsa-65/usdc-attester-seed');return signerFromMlDsaSeed(seed);}
    finally{seed?.fill(0);root.fill(0);}
  }
  const direct=env.USDC_IDENTITY_ATTESTER_PKCS8_B64;
  if(!present(direct))return null;
  assert(direct!==env.REAL_IDENTITY_ATTESTER_PKCS8_B64,'USDC requires a separate attester key');
  return signerFromPkcs8Base64(direct);
}
export function usdcIdentityCommitmentSecretFromEnv(env=process.env){
  const root=rootFromEnv(env);
  if(root){
    let key;
    try{key=derive(root,'social-identity/usdc-commitment-hmac');return key.toString('hex');}
    finally{key?.fill(0);root.fill(0);}
  }
  const direct=env.USDC_IDENTITY_COMMITMENT_SECRET_HEX;
  if(!present(direct))return null;
  assert(nonzeroHex(direct,64)&&direct!==env.REAL_IDENTITY_COMMITMENT_SECRET_HEX,'USDC requires a separate nonzero 32-byte commitment secret');
  return direct;
}
