/** Separate owner-only, explicitly reviewed Testnet USDC infrastructure.
 * No user deposit, bridge, USDC transfer, startup writes, or browser-supplied
 * network/code/asset/contracts/keys. Dedicated token and flags.
 */
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {StrKey} from '@stellar/stellar-sdk';
import {ApiError} from './identity.mjs';
import {USDC_TESTNET_SAC} from '../stellar/testnet-usdc-policy.mjs';
const digest=v=>createHash('sha256').update(v).digest();
const fail=(status,code,message)=>{throw new ApiError(status,code,message)};
const validG=v=>typeof v==='string'&&StrKey.isValidEd25519PublicKey(v);
const validC=v=>typeof v==='string'&&StrKey.isValidContract(v);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const steps=new Set(['Temporary USDC deployer created','Fund temporary USDC deployer','Deploy separate USDC ML-DSA attester',
  'USDC attester address confirmed','Deploy separate USDC escrow','USDC escrow address confirmed','Verified deployed USDC configuration and attester owner']);
const expectedReceipts=['Fund temporary USDC deployer','Deploy separate USDC ML-DSA attester','Deploy separate USDC escrow'];
function publicStep(value){
  if(!value||!steps.has(value.step))return null;
  const clean={step:value.step};
  if(hash(value.hash))clean.hash=value.hash;
  if(['REQUESTING','SUBMITTING','PENDING','SUCCESS','FAILED','UNKNOWN'].includes(value.status))clean.status=value.status;
  if(Number.isSafeInteger(value.ledger)&&value.ledger>0)clean.ledger=value.ledger;
  for(const field of ['attesterContract','escrowContract'])if(validC(value[field]))clean[field]=value[field];
  if(value.assetContract===USDC_TESTNET_SAC)clean.assetContract=value.assetContract;
  if(validG(value.readSource))clean.readSource=value.readSource;
  return clean;
}
function exactBody(body,fields){
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==fields.length||fields.some(k=>!Object.hasOwn(body,k)))
    fail(400,'INVALID_REQUEST','Only the reviewed USDC provisioning inputs are accepted.');
}
function publicResult(value,excluded){
  if(value?.network!=='Stellar Testnet'||value.asset!=='native test USDC'||value.assetContract!==USDC_TESTNET_SAC||
    !validC(value.escrowContract)||!validC(value.attesterContract)||!validG(value.readSource)||
    new Set([value.escrowContract,value.attesterContract,USDC_TESTNET_SAC]).size!==3||
    excluded.includes(value.escrowContract)||excluded.includes(value.attesterContract)||
    value.depositSubmitted!==false||value.transferSubmitted!==false||value.configAndOwnerVerified!==true||!Array.isArray(value.receipts)||
    value.receipts.length!==expectedReceipts.length)throw Error('Unexpected USDC deployment result');
  const receipts=value.receipts.map(publicStep);
  if(receipts.some((r,i)=>!r||r.step!==expectedReceipts[i]||r.status!=='SUCCESS'||!r.hash||!r.ledger)||
    new Set(receipts.map(r=>r.hash)).size!==3)throw Error('Incomplete USDC deployment receipts');
  return {network:value.network,asset:value.asset,assetContract:USDC_TESTNET_SAC,escrowContract:value.escrowContract,attesterContract:value.attesterContract,
    readSource:value.readSource,configAndOwnerVerified:true,depositSubmitted:false,transferSubmitted:false,receipts};
}
export function createUsdcProvisionService({env,now=Date.now,provisioner,logger=info=>console.log('Tagnym USDC Testnet provision',JSON.stringify(info))}){
  const secret=env.USDC_TESTNET_PROVISION_TOKEN;
  const excluded=[env.REAL_IDENTITY_ATTESTER_CONTRACT,env.REAL_IDENTITY_ESCROW_CONTRACT].filter(Boolean);
  const enabled=env.ENABLE_USDC_TESTNET_PROVISION==='1'&&typeof secret==='string'&&secret.length>=32&&secret.length<=256&&!/[\s\x00-\x1f\x7f]/.test(secret)&&
    ![env.PREVIEW_ACCESS_TOKEN,env.REAL_TESTNET_PROVISION_TOKEN,env.REAL_SOCIAL_DIRECTORY_PROVISION_TOKEN].includes(secret)&&
    env.ENABLE_REAL_TESTNET_PROVISION!=='1'&&env.ENABLE_USDC_IDENTITY_TESTNET!=='1'&&
    !env.USDC_IDENTITY_ESCROW_CONTRACT&&!env.USDC_IDENTITY_ATTESTER_CONTRACT&&excluded.every(validC);
  const expected=enabled?digest(secret):null;
  let state='idle',result=null,review=null;const progress=[],attempts=[];
  const snapshot=()=>({state,network:'Stellar Testnet',asset:'native test USDC',assetContract:USDC_TESTNET_SAC,progress:[...progress],result,
    oneAttemptPerProcess:true,note:'Reconcile all recorded deployment hashes before any retry. Disable the provisioning flag and remove the dedicated token after completion.'});
  function authenticate(req){
    if(!enabled)fail(404,'USDC_PROVISION_DISABLED','USDC provisioning is not enabled.');
    const t=now(),raw=req.headers.authorization;
    while(attempts.length&&attempts[0]<=t-60_000)attempts.shift();
    if(attempts.length>=12)fail(429,'USDC_PROVISION_RATE_LIMIT','Wait before trying the dedicated USDC provisioning token again.');
    if(typeof raw!=='string'||raw.length>263||!raw.startsWith('Bearer ')||!timingSafeEqual(digest(raw.slice(7)),expected)){
      attempts.push(t);fail(401,'USDC_PROVISION_AUTH_REQUIRED','Dedicated USDC provisioning token required.');
    }
  }
  async function defaultProvisioner({onProgress}){
    const {usdcAttesterSignerFromEnv,usdcIdentityCommitmentSecretFromEnv}=await import('../stellar/usdc-identity-secrets.mjs');
    const {provisionUsdcTestnet}=await import('../stellar/provision-usdc-testnet.mjs');
    // Require persistent dedicated commitment key before deploying anything,
    // keep all inputs inside host-only configuration.
    const secret=usdcIdentityCommitmentSecretFromEnv(env),signer=usdcAttesterSignerFromEnv(env);
    if(!signer||!secret)throw Error('Dedicated persistent USDC signer and commitment secret required');
    return provisionUsdcTestnet({signer,onProgress,excludedContracts:excluded,maxFeeStroops:env.USDC_IDENTITY_MAX_FEE_STROOPS});
  }
  function view(req){authenticate(req);return snapshot();}
  function makeReview(req,sessionId,body){
    authenticate(req);exactBody(body,['action']);
    if(body.action!=='provision-usdc-testnet')fail(400,'INVALID_REQUEST','Choose the exact separate USDC Testnet provisioning operation.');
    if(state!=='idle')fail(409,'USDC_PROVISION_ALREADY_STARTED','This process has already started USDC provisioning.');
    review={id:randomBytes(32).toString('base64url'),sessionId,expiresAt:now()+120_000};
    return {reviewId:review.id,expiresAt:new Date(review.expiresAt).toISOString(),network:'Stellar Testnet',asset:'native test USDC',assetContract:USDC_TESTNET_SAC,
      summary:'Create one temporary Testnet deployer using free test XLM for fees; deploy a separate reviewed ML-DSA attester and escrow bound to the official Circle USDC Testnet SAC. Verify immutable config. No user deposit, USDC transfer, bridge, OAuth, Mainnet, or change to the current XLM escrow.'};
  }
  function confirm(req,sessionId,body){
    authenticate(req);exactBody(body,['reviewId']);
    if(state!=='idle'||!review||review.sessionId!==sessionId||review.expiresAt<=now()||typeof body.reviewId!=='string'||
      !timingSafeEqual(digest(body.reviewId),digest(review.id)))fail(403,'INVALID_USDC_PROVISION_REVIEW','The reviewed deployment expired, was replaced, used, or is from another session.');
    review=null;state='running';
    const onProgress=value=>{
      const safe=publicStep(value);if(!safe)return;
      if(progress.length<64)progress.push(safe);logger(safe);
    };
    // No chain action until the explicit authenticated same-session confirmation.
    void Promise.resolve().then(()=>(provisioner??defaultProvisioner)({onProgress})).then(value=>{
      result=publicResult(value,excluded);state='complete';logger({state,result});
    }).catch(()=>{state='failed';logger({state,note:'USDC deployment incomplete. Inspect the public transaction hashes; do not automatically redeploy.'});});
    return snapshot();
  }
  return {enabled,authenticate,view,makeReview,confirm};
}

export function usdcProvisionPage(res){
  const nonce=randomBytes(16).toString('base64');
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
    'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"});
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tagnym separate USDC Testnet provisioning</title>
<style nonce="${nonce}">body{font:16px system-ui;max-width:720px;margin:48px auto;padding:20px;color:#17212b}label,input,button{display:block;margin:12px 0}input{width:min(100%,360px);padding:12px}button{padding:12px 16px;border:1px solid #17212b;background:#17212b;color:white;border-radius:6px}button:disabled{opacity:.45}pre,code{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f5f5;padding:12px}</style>
<h1>Separate USDC escrow · Stellar Testnet</h1><p>Owner-only infrastructure provisioning. Official Circle Testnet USDC SAC: <code>${USDC_TESTNET_SAC}</code>. Only free Testnet XLM fees, no deposit or USDC transfer. Current XLM escrow is unaffected. Never retry interrupted deployment until its receipts have been reconciled.</p>
<label>Dedicated USDC provisioning token<input id="token" type="password" autocomplete="off"></label><button id="review">Review USDC deployment</button><button id="confirm" disabled>Confirm one-time USDC Testnet deployment</button><button id="refresh">Check status</button><pre id="out" aria-live="polite"></pre>
<script nonce="${nonce}">let reviewId=null,running=false;const input=document.querySelector('#token'),out=document.querySelector('#out'),confirm=document.querySelector('#confirm');
async function call(path,body){let r=await fetch('/api/admin/usdc-provision/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+input.value,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});let v=await r.json();out.textContent=JSON.stringify(v,null,2);if(!r.ok)throw Error('Request failed');return v}
document.querySelector('#review').onclick=async()=>{try{let v=await call('review',{action:'provision-usdc-testnet'});reviewId=v.reviewId;confirm.disabled=false}catch{confirm.disabled=true}};
async function poll(){try{let v=await call('status');if(v.state==='running'){running=true;setTimeout(poll,3000)}else if(v.state==='complete'||v.state==='failed'){running=false;input.value='';confirm.disabled=true}}catch{running=false}}
confirm.onclick=async()=>{confirm.disabled=true;try{await call('confirm',{reviewId});reviewId=null;poll()}catch{}};
document.querySelector('#refresh').onclick=()=>{if(!running)poll()};</script>`);
}
