/** Separate owner-only, one-shot deployment tool for the Testnet infrastructure.
 * No secret is returned, persisted in browser, logged, or accepted as body data. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';
import { ApiError } from './identity.mjs';
const token=()=>randomBytes(32).toString('base64url');
const fail=(status,code,message)=>{throw new ApiError(status,code,message)};
const digest=v=>createHash('sha256').update(v).digest();
const AUTH_ATTEMPTS=12,REVIEW_LIFE=120_000;
const isHexHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const validContract=v=>typeof v==='string'&&StrKey.isValidContract(v);
const validAccount=v=>typeof v==='string'&&StrKey.isValidEd25519PublicKey(v);
function publicStep(value) {
  if(!value||typeof value!=='object')return null;
  const clean={};
  if(typeof value.step==='string'&&/^[A-Za-z0-9 ._-]{1,90}$/.test(value.step))clean.step=value.step;
  if(isHexHash(value.hash))clean.hash=value.hash;
  if(['REQUESTING','SUBMITTING','PENDING','SUCCESS','FAILED','UNKNOWN'].includes(value.status))clean.status=value.status;
  if(Number.isSafeInteger(value.ledger)&&value.ledger>0)clean.ledger=value.ledger;
  for(const field of ['attesterContract','escrowContract','assetContract'])if(validContract(value[field]))clean[field]=value[field];
  if(validAccount(value.readSource))clean.readSource=value.readSource;
  return Object.keys(clean).length?clean:null;
}
function publicResult(value) {
  if(value?.network!=='Stellar Testnet'||value?.asset!=='native test XLM'||!validContract(value.assetContract)||
    !validContract(value.attesterContract)||!validContract(value.escrowContract)||!validAccount(value.readSource)||
    value.configAndOwnerVerified!==true||value.depositSubmitted!==false||!Array.isArray(value.receipts))throw Error('Invalid deployment result');
  return {network:value.network,asset:value.asset,assetContract:value.assetContract,attesterContract:value.attesterContract,
    escrowContract:value.escrowContract,readSource:value.readSource,configAndOwnerVerified:true,depositSubmitted:false,
    receipts:value.receipts.map(publicStep).filter(Boolean)};
}
function exactBody(body,fields) {
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==fields.length||fields.some(f=>!Object.hasOwn(body,f)))fail(400,'INVALID_REQUEST','Only reviewed provisioning inputs are accepted.');
}
export function createRealProvisionService({env,now=Date.now,provisioner,logger=info=>console.log('Tagnym Testnet provision',JSON.stringify(info))}) {
  const secret=env.REAL_TESTNET_PROVISION_TOKEN;
  const enabled=env.ENABLE_REAL_TESTNET_PROVISION==='1'&&typeof secret==='string'&&secret.length>=32&&secret.length<=256&&!/\s|[\x00-\x1f\x7f]/.test(secret)&&
    secret!==env.PREVIEW_ACCESS_TOKEN&&!env.REAL_IDENTITY_ESCROW_CONTRACT&&!env.REAL_IDENTITY_ATTESTER_CONTRACT;
  const expected=enabled?digest(secret):null;
  let state='idle',result=null,review=null;const progress=[],attempts=[];
  const snapshot=()=>({state,network:'Stellar Testnet',progress:[...progress],result,oneAttemptPerProcess:true,
    note:'Never rerun an interrupted deployment until its public receipt hashes have been checked. Disable the provisioning flag after completion.'});
  function authenticate(req) {
    if(!enabled)fail(404,'PROVISION_DISABLED','Provisioning is not enabled.');
    const raw=req.headers.authorization,t=now();
    while(attempts.length&&attempts[0]<=t-60_000)attempts.shift();
    if(attempts.length>=AUTH_ATTEMPTS)fail(429,'PROVISION_RATE_LIMIT','Wait before trying the provisioning token again.');
    if(typeof raw!=='string'||raw.length>263||!raw.startsWith('Bearer ')||!timingSafeEqual(digest(raw.slice(7)),expected)) {
      attempts.push(t);fail(401,'PROVISION_AUTH_REQUIRED','Dedicated provisioning token required.');
    }
  }
  async function defaultProvisioner({onProgress}) {
    const {attesterSignerFromEnv}=await import('../stellar/service-identity-secrets.mjs');
    const {provisionTestnet}=await import('../stellar/provision-real-testnet.mjs');
    const {realTestnetMaxFeeFromEnv}=await import('../stellar/real-identity-claim.mjs');
    // Derive trusted signer only inside the authorized host. Neither key nor config reaches browser.
    const signer=attesterSignerFromEnv(env);
    return provisionTestnet({signer,onProgress,maxFeeStroops:realTestnetMaxFeeFromEnv(env)});
  }
  function view(req) {authenticate(req);return snapshot();}
  function makeReview(req,sessionId,body) {
    authenticate(req);exactBody(body,['action']);
    if(body.action!=='provision-testnet')fail(400,'INVALID_REQUEST','Choose the Testnet-only infrastructure deployment.');
    if(state!=='idle')fail(409,'PROVISION_ALREADY_STARTED','This process already started provisioning.');
    review={id:token(),sessionId,expiresAt:now()+REVIEW_LIFE};
    return {reviewId:review.id,expiresAt:new Date(review.expiresAt).toISOString(),network:'Stellar Testnet',
      summary:'Create and fund a temporary Testnet deployer using free test tokens, deploy the reviewed immutable ML-DSA attester and native XLM escrow, verify their configuration. No deposit, user wallet, real funds, OAuth or Mainnet operation.'};
  }
  function confirm(req,sessionId,body) {
    authenticate(req);exactBody(body,['reviewId']);
    if(state!=='idle'||!review||review.sessionId!==sessionId||review.expiresAt<=now()||typeof body.reviewId!=='string'||
      !timingSafeEqual(digest(body.reviewId),digest(review.id)))fail(403,'INVALID_PROVISION_REVIEW','The one-time deployment review expired, was replaced, or does not match this session.');
    review=null;state='running';
    const onProgress=value=>{
      const p=publicStep(value);if(!p)return;
      if(progress.length<64)progress.push(p);
      logger(p); // exclusively whitelisted public chain fields
    };
    // Network work begins only after this exact human-reviewed confirmation.
    void Promise.resolve().then(()=> (provisioner??defaultProvisioner)({onProgress})).then(v=>{
      result=publicResult(v);state='complete';logger({state,result});
    }).catch(()=>{state='failed';logger({state,note:'Deployment interrupted. Inspect public step hashes before any further attempt.'});});
    return snapshot();
  }
  return {enabled,authenticate,view,makeReview,confirm};
}
export function provisionPage(res) {
  const nonce=randomBytes(16).toString('base64');
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
    'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"});
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tagnym owner-only Testnet provisioning</title>
<style nonce="${nonce}">body{font:16px system-ui;max-width:700px;margin:48px auto;padding:20px;color:#17212b}label,input,button{display:block;margin:12px 0}input{width:min(100%,360px);padding:12px}button{padding:12px 16px;border:1px solid #17212b;background:#17212b;color:white;border-radius:6px}button:disabled{opacity:.45}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f5f5;padding:12px}</style>
<h1>Owner-only Stellar Testnet deployment</h1><p>This provisions infrastructure once; it does not send a payment. Only free Testnet tokens are used. Do not retry interrupted deployment without checking receipts. Disable the flag after completion.</p>
<label>Dedicated provisioning token<input id="token" type="password" autocomplete="off"></label><button id="review">Review deployment</button><button id="confirm" disabled>Confirm one-time Testnet deployment</button><button id="refresh">Check status</button><pre id="out" aria-live="polite"></pre>
<script nonce="${nonce}">let reviewId=null;const out=document.querySelector('#out'),input=document.querySelector('#token'),confirm=document.querySelector('#confirm');let running=false;
async function call(path,body){let r=await fetch('/api/admin/provision/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+input.value,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});let v=await r.json();out.textContent=JSON.stringify(v,null,2);if(!r.ok)throw Error('request failed');return v}
document.querySelector('#review').onclick=async()=>{try{let v=await call('review',{action:'provision-testnet'});reviewId=v.reviewId;confirm.disabled=false}catch{confirm.disabled=true}};
async function poll(){try{let v=await call('status');if(v.state==='running'){running=true;setTimeout(poll,3000)}else if(v.state==='complete'||v.state==='failed'){running=false;input.value='';confirm.disabled=true}}catch{running=false}}
confirm.onclick=async()=>{confirm.disabled=true;try{await call('confirm',{reviewId});reviewId=null;poll()}catch{}};
document.querySelector('#refresh').onclick=()=>{if(!running)poll()};</script>`);
}
