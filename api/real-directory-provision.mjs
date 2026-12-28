/** Owner-only explicit one-time initialization of an empty verified-recipient
 * PostgreSQL directory. No automatic schema writes or fallback on startup. */
import { createHash,randomBytes,timingSafeEqual } from 'node:crypto';
import { ApiError } from './identity.mjs';
import { identityCommitmentSecretFromEnv } from '../stellar/service-identity-secrets.mjs';
import { provisionPostgresSocialDirectory,bindPostgresSocialDirectoryRealms } from './real-social-directory-postgres.mjs';

const fail=(status,code,message)=>{throw new ApiError(status,code,message)};
const digest=value=>createHash('sha256').update(value).digest();
const validSecret=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)&&!/^0+$/.test(v);
function exactBody(body,field){
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||!Object.hasOwn(body,field))
    fail(400,'INVALID_REQUEST','Only the reviewed directory initialization input is accepted.');
}
function directoryProvisionConfig(env){
  if(env.ENABLE_SOCIAL_DIRECTORY_PROVISION!=='1'||env.REAL_SOCIAL_DIRECTORY_DURABLE!=='1')return null;
  const token=env.REAL_SOCIAL_DIRECTORY_PROVISION_TOKEN;
  if(typeof token!=='string'||token.length<32||token.length>256||/\s|[\x00-\x1f\x7f]/.test(token)||
    token===env.PREVIEW_ACCESS_TOKEN||token===env.REAL_TESTNET_PROVISION_TOKEN)return null;
  const secretHex=env.REAL_SOCIAL_DIRECTORY_SECRET_HEX,epoch=env.REAL_SOCIAL_DIRECTORY_EPOCH;
  let identitySecret,database;
  try{identitySecret=identityCommitmentSecretFromEnv(env);database=new URL(env.REAL_SOCIAL_DIRECTORY_DATABASE_URL);}catch{return null;}
  if(!validSecret(secretHex)||secretHex===identitySecret||!/^[A-Za-z0-9_-]{16,128}$/.test(epoch??'')||
    !['postgres:','postgresql:'].includes(database.protocol)||!database.hostname||!database.username||!database.password||
    !database.pathname||database.pathname==='/')return null;
  const realms={telegram:env.REAL_TELEGRAM_CLIENT_ID||'disabled',tiktok:env.REAL_TIKTOK_CLIENT_ID||'disabled'};
  if(Object.values(realms).some(v=>typeof v!=='string'||!v||v.length>128||/\s/.test(v)))return null;
  return {tokenDigest:digest(token),databaseConfig:{databaseUrl:env.REAL_SOCIAL_DIRECTORY_DATABASE_URL,secretHex,epoch,realms}};
}
export function createDirectoryProvisionService({env,now=Date.now,provisioner=provisionPostgresSocialDirectory,realmBinder=bindPostgresSocialDirectoryRealms,logger=info=>console.log('Tagnym directory provision',JSON.stringify(info))}) {
  const config=directoryProvisionConfig(env);
  let state='idle',review=null,actionTaken=null;const failedAttempts=[];
  function authenticate(req){
    if(!config)fail(404,'DIRECTORY_PROVISION_DISABLED','Directory initialization is not enabled or validly configured.');
    const t=now();while(failedAttempts.length&&failedAttempts[0]<=t-60_000)failedAttempts.shift();
    if(failedAttempts.length>=12)fail(429,'DIRECTORY_PROVISION_RATE_LIMIT','Wait before trying the directory provisioning token again.');
    const raw=req.headers.authorization;
    if(typeof raw!=='string'||raw.length>263||!raw.startsWith('Bearer ')||!timingSafeEqual(digest(raw.slice(7)),config.tokenDigest)){
      failedAttempts.push(t);fail(401,'DIRECTORY_PROVISION_AUTH_REQUIRED','Dedicated directory provisioning token required.');
    }
  }
  function snapshot(){
    return {state,action:actionTaken,initialization:state==='complete'?(actionTaken==='bind-provider-realms'?'configured provider realms bound':'verified-recipient directory initialized'):null,oneAttemptPerProcess:true,
      note:'Only new empty directory schemas may be initialized. Provider realms may be bound additively, never changed. A failure does not replace or overwrite an existing directory. Disable the flag after completion; restart service to recheck readiness.'};
  }
  function view(req){authenticate(req);return snapshot();}
  function makeReview(req,sessionId,body){
    authenticate(req);exactBody(body,'action');
    if(!['initialize-empty-directory','bind-provider-realms'].includes(body.action))fail(400,'INVALID_REQUEST','Choose explicit empty directory initialization or additive provider realm binding.');
    if(body.action==='bind-provider-realms'&&Object.values(config.databaseConfig.realms).every(r=>r==='disabled'))fail(400,'PROVIDER_REALM_REQUIRED','Configure at least one official provider application ID before binding.');
    if(state!=='idle')fail(409,'DIRECTORY_PROVISION_ALREADY_STARTED','This process already started directory initialization.');
    review={id:randomBytes(32).toString('base64url'),sessionId,action:body.action,expiresAt:now()+120_000};
    return {reviewId:review.id,expiresAt:new Date(review.expiresAt).toISOString(),
      summary:body.action==='bind-provider-realms'?'Add only the configured provider application IDs to the existing authenticated PostgreSQL directory. An existing provider realm cannot be changed or deleted. No user rows are overwritten or Testnet funds moved.':'Initialize only the intended new empty PostgreSQL directory in the configured host environment. Existing directory schema is never replaced. No user records, funds, social OAuth or Testnet transactions are involved.'};
  }
  function confirm(req,sessionId,body){
    authenticate(req);exactBody(body,'reviewId');
    if(state!=='idle'||!review||review.sessionId!==sessionId||review.expiresAt<=now()||
      typeof body.reviewId!=='string'||!timingSafeEqual(digest(body.reviewId),digest(review.id)))
      fail(403,'INVALID_DIRECTORY_PROVISION_REVIEW','The one-time directory review expired, was replaced, or is for another session.');
    actionTaken=review.action;review=null;state='running';
    // No schema writes or network access until the exact owner review is confirmed.
    void Promise.resolve().then(()=>(actionTaken==='bind-provider-realms'?realmBinder:provisioner)(config.databaseConfig)).then(()=>{
      state='complete';logger({state,action:actionTaken});
    }).catch(()=>{state='failed';logger({state,action:actionTaken,note:'Initialization did not complete. No existing directory was overwritten. Inspect the target configuration before any further action.'});});
    return snapshot();
  }
  return {enabled:!!config,authenticate,view,makeReview,confirm};
}
export function directoryProvisionPage(res){
  const nonce=randomBytes(16).toString('base64');
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
    'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"});
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tagnym owner-only directory initialization</title>
<style nonce="${nonce}">body{font:16px system-ui;max-width:700px;margin:48px auto;padding:20px;color:#17212b}label,input,button{display:block;margin:12px 0}input{width:min(100%,360px);padding:12px}button{padding:12px 16px;border:1px solid #17212b;background:#17212b;color:white;border-radius:6px}button:disabled{opacity:.45}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f5f5;padding:12px}</style>
<h1>Owner-only verified directory initialization</h1><p>Initialize the configured new empty PostgreSQL directory, or bind configured provider apps additively to an existing directory. Existing schemas and provider realms are never replaced. No payment, OAuth, or Testnet transaction is submitted. Disable this flag after completion and restart the service to recheck readiness.</p>
<label>Dedicated directory provisioning token<input id="token" type="password" autocomplete="off"></label><label>Operation<select id="action"><option value="initialize-empty-directory">Initialize new empty directory</option><option value="bind-provider-realms">Bind newly configured provider realms</option></select></label><button id="review">Review selected operation</button><button id="confirm" disabled>Confirm one-time initialization</button><button id="refresh">Check status</button><pre id="out" aria-live="polite"></pre>
<script nonce="${nonce}">let reviewId=null;const out=document.querySelector('#out'),input=document.querySelector('#token'),confirm=document.querySelector('#confirm');let running=false;
async function call(path,body){let r=await fetch('/api/admin/social-directory-provision/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+input.value,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});let v=await r.json();out.textContent=JSON.stringify(v,null,2);if(!r.ok)throw Error('request failed');return v}
document.querySelector('#review').onclick=async()=>{try{let v=await call('review',{action:document.querySelector('#action').value});reviewId=v.reviewId;confirm.disabled=false}catch{confirm.disabled=true}};
async function poll(){try{let v=await call('status');if(v.state==='running'){running=true;setTimeout(poll,3000)}else if(v.state==='complete'||v.state==='failed'){running=false;input.value='';confirm.disabled=true}}catch{running=false}}
confirm.onclick=async()=>{confirm.disabled=true;try{await call('confirm',{reviewId});reviewId=null;poll()}catch{}};
document.querySelector('#refresh').onclick=()=>{if(!running)poll()};</script>`);
}
