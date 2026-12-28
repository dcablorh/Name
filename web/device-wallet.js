/* Optional origin-bound Testnet-only wallet. Private key is a nonextractable
 * WebCrypto Ed25519 CryptoKey stored in IndexedDB, never serialized/exported.
 * Not an external-wallet replacement, recoverable wallet, or mainnet signer. */
const NETWORK='Test SDF Network ; September 2015';
const NATIVE_SAC='CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const USDC_SAC='CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const DB='tagnym-device-testnet-wallet-v1',STORE='wallets',KEY='testnet';
const G=/^G[A-Z2-7]{55}$/;
const H=/^[a-f0-9]{64}$/;
const C=/^C[A-Z2-7]{55}$/;
const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
const enc=new TextEncoder();
const hex=v=>[...new Uint8Array(v)].map(b=>b.toString(16).padStart(2,'0')).join('');
const base64=v=>btoa(String.fromCharCode(...new Uint8Array(v)));
const equal=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
function checkSignal(signal){if(signal?.aborted)throw new DOMException('Navigation cancelled','AbortError');}
export function deviceWalletSupported(){return Boolean(globalThis.isSecureContext&&globalThis.crypto?.subtle&&globalThis.indexedDB)}
function strkey(raw){
 const v=new Uint8Array(35);v[0]=6<<3;v.set(raw,1);
 let crc=0;for(const n of v.slice(0,33)){crc^=n<<8;for(let i=0;i<8;i++)crc=((crc&0x8000)?(crc<<1)^0x1021:crc<<1)&0xffff;}
 v[33]=crc&255;v[34]=crc>>>8;
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,acc=0,out='';
 for(const n of v){acc=(acc<<8)|n;bits+=8;while(bits>=5){bits-=5;out+=alphabet[(acc>>>bits)&31];}}
 if(bits)out+=alphabet[(acc<<(5-bits))&31];return out;
}
function openDb(){
 assert(deviceWalletSupported(),'This browser does not support protected device wallets. Use Varial or an external Testnet signer.');
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open(DB,1);
  req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE)};
  req.onerror=()=>reject(Error('Device wallet storage is unavailable.'));
  req.onblocked=()=>reject(Error('Device wallet storage is busy in another tab. Close old tabs and retry.'));
  req.onsuccess=()=>resolve(req.result);
 });
}
async function readRecord(){
 const db=await openDb();
 try{return await new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readonly');const req=tx.objectStore(STORE).get(KEY);tx.oncomplete=()=>resolve(req.result||null);tx.onerror=()=>reject(Error('Unable to read device wallet.'));tx.onabort=()=>reject(Error('Device wallet storage read aborted.'));});}finally{db.close()}
}
async function addRecord(record){
 const db=await openDb();
 try{return await new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');const req=tx.objectStore(STORE).add(record,KEY);tx.oncomplete=()=>resolve(true);tx.onabort=()=>req.error?.name==='ConstraintError'?resolve(false):reject(Error('Device wallet could not be safely saved.'));tx.onerror=()=>{};});}finally{db.close()}
}
async function validateRecord(record){
 assert(record?.version===1&&record.network===NETWORK&&record.privateKey instanceof CryptoKey&&record.privateKey.type==='private'&&record.privateKey.extractable===false&&record.privateKey.algorithm.name==='Ed25519'&&record.privateKey.usages.length===1&&record.privateKey.usages[0]==='sign'&&record.publicKey instanceof CryptoKey&&record.publicKey.type==='public'&&record.publicKey.algorithm.name==='Ed25519'&&record.publicKey.usages.includes('verify'),'Stored device wallet is invalid; do not use it.');
 const raw=new Uint8Array(await crypto.subtle.exportKey('raw',record.publicKey));
 assert(raw.length===32&&record.address===strkey(raw)&&G.test(record.address),'Stored wallet address does not match its key.');
 return {record,raw,address:record.address};
}
async function existing(){
 const record=await readRecord();return record?validateRecord(record):null;
}
export async function getDeviceWallet(){
 if(!deviceWalletSupported())return null;
 const v=await existing();return v?{address:v.address}:null;
}
export async function createDeviceWallet(consent,signal){
 assert(consent===true,'Accept the device storage loss and Testnet-only warning first.');checkSignal(signal);
 const found=await existing();if(found)return {address:found.address};
 let pair;try{pair=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])}catch{throw Error('This browser cannot generate a protected Ed25519 wallet. Use Varial or an external Testnet signer.');}
 checkSignal(signal);
 const raw=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));assert(raw.length===32&&!pair.privateKey.extractable,'Browser did not create the expected nonextractable key.');
 const record={version:1,network:NETWORK,address:strkey(raw),privateKey:pair.privateKey,publicKey:pair.publicKey};
 // add, never put: concurrent tabs cannot overwrite one another's device key.
 const added=await addRecord(record);checkSignal(signal);
 const v=await existing();assert(v,'Wallet could not be verified in persistent browser storage.');
 // The winning record may belong to a simultaneous creation in another tab.
 assert(!added||v.address===record.address,'Stored wallet changed unexpectedly.');
 return {address:v.address};
}
let sdkPromise;
async function sdk(){
 if(window.StellarSdk)return window.StellarSdk;
 if(!sdkPromise)sdkPromise=new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='/assets/vendor/stellar-sdk-17.5.0.min.js';s.async=true;s.onload=()=>window.StellarSdk?.TransactionBuilder?resolve(window.StellarSdk):reject(Error('Local transaction parser is unavailable.'));s.onerror=()=>reject(Error('Local transaction parser could not load. Use an external wallet.'));document.head.append(s);}).catch(e=>{sdkPromise=null;throw e});
 return sdkPromise;
}
function bytelike(x){return x instanceof Uint8Array?x:new Uint8Array(x)}
function scFunction(sdk,fn,contract,method,args){
 return fn&&fn.type==='sorobanAuthorizedFunctionTypeContractFn'&&sdk.Address.fromScAddress(fn.contractFn.contractAddress).toString()===contract&&fn.contractFn.functionName.toString()===method&&fn.contractFn.args.length===args.length&&fn.contractFn.args.every((v,i)=>equal(bytelike(v.toXdr()),bytelike(args[i].toXdr())));
}
function verifyAuth(sdk,op,review,status,tokenContract=NATIVE_SAC){
 const auth=op.auth||[],call=op.func.invokeContract;let sources=0,attesters=0;
 for(const entry of auth){
  const root=entry.rootInvocation,credential=entry.credentials;
  assert(scFunction(sdk,root.function,review.escrowContract,review.action,call.args),'Unexpected authorization root in device wallet review.');
  const children=root.subInvocations||[];
  if(credential.type==='sorobanCredentialsSourceAccount'){
   sources++;
   assert(children.length===(review.action==='open'?1:0),'Unexpected nested source authorization count.');
   for(const child of children){
    const fn=child.function;
    assert(fn?.type==='sorobanAuthorizedFunctionTypeContractFn'&&sdk.Address.fromScAddress(fn.contractFn.contractAddress).toString()===tokenContract&&fn.contractFn.functionName.toString()==='transfer'&&(child.subInvocations||[]).length===0,'Unexpected nested Testnet transfer.');
    const args=fn.contractFn.args.map(sdk.scValToNative);
    assert(args.length===3&&args[0]===review.sender&&args[1]===review.escrowContract&&typeof args[2]==='bigint'&&args[2].toString()===String(review.amountUnits),'Nested transfer differs from reviewed amount or destination.');
   }
  }else{
   assert(review.action==='claim'&&credential.type==='sorobanCredentialsAddressV2'&&C.test(status.attesterContract||'')&&sdk.Address.fromScAddress(credential.addressV2.address).toString()===status.attesterContract&&children.length===0&&credential.addressV2.signature.type==='scvBytes'&&credential.addressV2.signature.bytes.value.length===3309,'Unexpected attester, signature or nested authorization.');
   attesters++;
  }
 }
 assert(sources===1&&attesters===(review.action==='claim'?1:0)&&auth.length===(review.action==='claim'?2:1),'Unexpected escrow authorization count.');
}
function checkReview(sdk,review,status,address,asset='native test XLM',tokenContract=NATIVE_SAC){
 assert(review?.network==='Stellar Testnet'&&review.networkPassphrase===NETWORK&&review.asset===asset&&review.source===address&&C.test(status.escrowContract||'')&&review.escrowContract===status.escrowContract&&G.test(review.sender)&&H.test(review.paymentId)&&H.test(review.transactionHash)&&['open','claim','refund'].includes(review.action),'Device wallet only signs the exact reviewed Stellar Testnet native XLM action.');
 if(asset==='native test USDC')assert(status.assetContract===tokenContract&&review.assetContract===tokenContract,'USDC contract does not match the official Stellar Testnet asset.');
 assert(typeof review.unsignedEnvelopeXdr==='string'&&review.unsignedEnvelopeXdr.length<=32000&&Date.parse(review.expiresAt)>Date.now(),'Device wallet review expired or malformed.');
 const tx=sdk.TransactionBuilder.fromXDR(review.unsignedEnvelopeXdr,NETWORK);
 assert(tx.toEnvelope().type==='envelopeTypeTx'&&tx.source===address&&tx.networkPassphrase===NETWORK&&tx.signatures.length===0&&hex(tx.hash())===review.transactionHash,'Reviewed envelope hash, source, signature or network mismatch.');
 assert(/^[1-9][0-9]*$/.test(String(review.feeStroops))&&tx.fee===String(review.feeStroops)&&BigInt(tx.fee)<=10_000_000n,'Unexpected fee; local wallet fee ceiling is one test XLM.');
 const bounds=tx.timeBounds,now=Math.floor(Date.now()/1000);
 assert(bounds&&BigInt(bounds.minTime)===0n&&BigInt(bounds.maxTime)>BigInt(now)&&BigInt(bounds.maxTime)<=BigInt(now)+120n&&tx.memo?.type==='none','Transaction expiry or memo is not the reviewed bounded format.');
 const op=tx.operations[0];
 assert(tx.operations.length===1&&op.type==='invokeHostFunction'&&!op.source&&op.func.type==='hostFunctionTypeInvokeContract','Device wallet signs only one reviewed escrow contract call.');
 const call=op.func.invokeContract,args=call.args.map(sdk.scValToNative);
 assert(sdk.Address.fromScAddress(call.contractAddress).toString()===review.escrowContract&&call.functionName.toString()===review.action&&args[0]===review.sender&&hex(args[1])===review.paymentId,'Transaction contract, action, sender or payment ID differs from review.');
 assert(/^[1-9][0-9]*$/.test(String(review.amountUnits))&&BigInt(review.amountUnits)<=250_000_000n,'Reviewed payment amount exceeds the Testnet-only limit.');
 if(review.action==='open')assert(args.length===5&&review.sender===address&&H.test(hex(args[2]))&&!/^0+$/.test(hex(args[2]))&&typeof args[3]==='bigint'&&args[3].toString()===String(review.amountUnits)&&typeof args[4]==='bigint'&&args[4].toString()===String(review.paymentExpiresAt),'Deposit amount, expiry, commitment or wallet differs from review.');
 if(review.action==='claim')assert(args.length===4&&H.test(hex(args[2]))&&!/^0+$/.test(hex(args[2]))&&args[3]===address&&review.recipient===address,'Claim recipient or commitment differs from review.');
 if(review.action==='refund')assert(args.length===2&&review.sender===address&&review.recipient===address,'Refund must use the original sender wallet.');
 verifyAuth(sdk,op,review,status,tokenContract);return tx;
}
export async function verifyExternalUsdcReview(review,status,expectedAddress,signal){
 checkSignal(signal);const S=await sdk();checkSignal(signal);
 checkReview(S,review,status,expectedAddress,'native test USDC',USDC_SAC);
 checkSignal(signal);return true;
}
async function walletFor(address,signal){
 const v=await existing();checkSignal(signal);assert(v&&v.address===address,'Selected device wallet does not match this review or proof.');return v;
}
export async function signDeviceEnvelope(review,status,signal){
 checkSignal(signal);
 const v=await walletFor(review?.source,signal);
 const S=await sdk();checkSignal(signal);
 const tx=checkReview(S,review,status,v.address);
 checkSignal(signal);
 const hash=bytelike(tx.hash()),sig=new Uint8Array(await crypto.subtle.sign('Ed25519',v.record.privateKey,hash));
 checkSignal(signal);assert(Date.parse(review.expiresAt)>Date.now(),'Review expired before signing completed.');
 assert(sig.length===64&&await crypto.subtle.verify('Ed25519',v.record.publicKey,sig,hash),'Local signature failed verification.');
 checkSignal(signal);
 const unsigned=Uint8Array.from(atob(review.unsignedEnvelopeXdr),c=>c.charCodeAt(0)),body=unsigned.slice(0,-4),dv=new DataView(unsigned.buffer);
 assert(dv.getUint32(0)===2&&dv.getUint32(unsigned.length-4)===0,'Unsupported unsigned envelope.');
 const bytes=new Uint8Array(body.length+76);bytes.set(body);const out=new DataView(bytes.buffer);out.setUint32(body.length,1);bytes.set(v.raw.slice(-4),body.length+4);out.setUint32(body.length+8,64);bytes.set(sig,body.length+12);
 const signed=base64(bytes),reparsed=S.TransactionBuilder.fromXDR(signed,NETWORK);
 assert(reparsed.source===v.address&&reparsed.signatures.length===1&&hex(reparsed.hash())===review.transactionHash&&equal(bytelike(reparsed.signatures[0].hint.value),v.raw.slice(-4))&&equal(bytelike(reparsed.signatures[0].signature.value),sig),'Signed envelope failed local validation.');
 checkSignal(signal);assert(Date.parse(review.expiresAt)>Date.now(),'Review expired before the signature could be used.');
 return {signedTxXdr:signed,signerAddress:v.address};
}
export async function signDeviceProof(proof,payment,status,signal){
 checkSignal(signal);
 const ch=proof?.challenge,message=ch?.message;
 assert((proof.identityVerified===true||proof.oauthVerified===true)&&G.test(proof.wallet||'')&&ch?.standard==='SEP-53'&&ch.network==='Stellar Testnet'&&Date.parse(ch.expiresAt)>Date.now()&&typeof message==='string'&&message.length<4096,'Invalid or expired Testnet wallet proof.');
 const lines=message.split('\n');
 const expected=[
  'Tagnym wallet ownership proof (Stellar Testnet)',
  'Purpose: claim authorization only; this is not a transaction.',
  'Escrow: '+status.escrowContract,
  'Asset: native test XLM ('+NATIVE_SAC+')',
  'Original sender: '+payment?.sender,
  'Payment ID: '+payment?.paymentId,
  'Recipient wallet: '+proof.wallet,
  'Amount in stroops: '+payment?.amountUnits,
  'Payment expires (unix seconds): '+payment?.expiresAt
 ];
 assert(payment?.network==='Stellar Testnet'&&payment.asset==='native test XLM'&&payment.escrowContract===status.escrowContract&&payment.claimable===true&&G.test(payment.sender)&&H.test(payment.paymentId)&&/^[1-9][0-9]*$/.test(String(payment.amountUnits))&&/^\d+$/.test(String(payment.expiresAt))&&Number(payment.expiresAt)*1000>Date.now()&&lines.length===11&&expected.every((v,i)=>v===lines[i])&&/^Proof nonce: [A-Za-z0-9_-]{43}$/.test(lines[9])&&lines[10]==='Proof expiry (UTC): '+new Date(ch.expiresAt).toISOString(),'Wallet proof does not match the exact reviewed Testnet payment.');
 const v=await walletFor(proof.wallet,signal),digest=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Stellar Signed Message:\n'+message)));
 checkSignal(signal);assert(Date.parse(ch.expiresAt)>Date.now(),'Wallet proof expired.');
 const sig=new Uint8Array(await crypto.subtle.sign('Ed25519',v.record.privateKey,digest));
 checkSignal(signal);assert(sig.length===64&&await crypto.subtle.verify('Ed25519',v.record.publicKey,sig,digest)&&Date.parse(ch.expiresAt)>Date.now(),'Local ownership signature invalid or expired.');
 checkSignal(signal);return {signedMessage:base64(sig),signerAddress:v.address};
}
