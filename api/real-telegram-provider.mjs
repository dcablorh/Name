/** Telegram OIDC, server-side only. Never accepts browser-supplied identity data. */
import {createHash,createPublicKey,randomBytes,verify} from 'node:crypto';
import {ApiError,normalizeIdentity} from './identity.mjs';
const ISS='https://oauth.telegram.org', LIFE=300000;
const fail=(s,c,m)=>{throw new ApiError(s,c,m)};
const rand=()=>randomBytes(32).toString('base64url');
export function telegramConfigured(c){
  try {return typeof c.clientId==='string'&&/^\d{1,20}$/.test(c.clientId)&&typeof c.clientSecret==='string'&&c.clientSecret.length>0&&new URL(c.redirectUri).protocol==='https:'} catch{return false}
}
function requireConfig(c){if(!telegramConfigured(c))fail(503,'TELEGRAM_UNAVAILABLE','Telegram login is not configured.')}
async function json(r){if(!r.ok)throw Error('provider status');const t=await r.text();if(Buffer.byteLength(t)>131072)throw Error('size');return JSON.parse(t)}
export function createTelegramOAuth(config,context,now=Date.now()){
  requireConfig(config);
  const state=rand(),nonce=rand(),codeVerifier=randomBytes(48).toString('base64url');
  const u=new URL(ISS+'/auth');
  u.search=new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',scope:'openid profile',state,nonce,code_challenge:createHash('sha256').update(codeVerifier).digest('base64url'),code_challenge_method:'S256'}).toString();
  return {...context,platform:'telegram',authorizationUrl:u.toString(),state,nonce,codeVerifier,issuedAt:now,expiresAt:now+LIFE};
}
function strictSegment(s){if(!/^[A-Za-z0-9_-]+$/.test(s))throw Error('segment');const b=Buffer.from(s,'base64url');if(b.toString('base64url')!==s)throw Error('segment');return b}
export function verifyTelegramIdToken(config,flow,token,jwks,now=Date.now()){
  requireConfig(config);
  try{
    if(typeof token!=='string'||token.length>16384||flow.platform!=='telegram'||flow.expiresAt<=now||typeof flow.nonce!=='string')throw Error('flow');
    const parts=token.split('.');if(parts.length!==3)throw Error('parts');
    const [h,p,s]=parts;const header=JSON.parse(strictSegment(h));const claims=JSON.parse(strictSegment(p));
    if(header.alg!=='RS256'||typeof header.kid!=='string'||header.crit!==undefined)throw Error('algorithm');
    const keys=jwks?.keys?.filter(k=>k.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'));
    if(keys?.length!==1)throw Error('key');
    const key=createPublicKey({key:keys[0],format:'jwk'});
    if(key.asymmetricKeyDetails?.modulusLength<2048||!verify('RSA-SHA256',Buffer.from(h+'.'+p),key,strictSegment(s)))throw Error('signature');
    const t=Math.floor(now/1000);
    if(claims.iss!==ISS||claims.aud!==config.clientId||claims.nonce!==flow.nonce||
       !Number.isSafeInteger(claims.exp)||claims.exp<=t||!Number.isSafeInteger(claims.iat)||claims.iat>t+30||
       claims.iat<Math.floor(flow.issuedAt/1000)-30||(claims.nbf!==undefined&&(!Number.isSafeInteger(claims.nbf)||claims.nbf>t))||
       typeof claims.sub!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(claims.sub)||
       typeof claims.preferred_username!=='string')throw Error('claims');
    const {handle}=normalizeIdentity('telegram',claims.preferred_username);
    return {platform:'telegram',stableId:claims.sub,handle};
  } catch {fail(502,'TELEGRAM_IDENTITY_INVALID','Telegram identity authorization could not be verified.')}
}
const consumedFlows=new WeakSet();
export async function exchangeTelegramOAuth(config,flow,code,{fetchImpl=fetch,now=Date.now}={}){
  requireConfig(config);
  if(!flow||flow.platform!=='telegram'||flow.expiresAt<=now()||consumedFlows.has(flow)||typeof code!=='string'||!code.length||code.length>2048)fail(400,'TELEGRAM_FLOW_INVALID','Telegram authorization expired or was already used.');
  consumedFlows.add(flow);
  try{
    const tokens=await json(await fetchImpl(ISS+'/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Basic '+Buffer.from(config.clientId+':'+config.clientSecret).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:config.redirectUri,client_id:config.clientId,code_verifier:flow.codeVerifier})}));
    const jwks=await json(await fetchImpl(ISS+'/.well-known/jwks.json',{redirect:'error',signal:AbortSignal.timeout(10000)}));
    return verifyTelegramIdToken(config,flow,tokens.id_token,jwks,now());
  }catch(e){if(e instanceof ApiError)throw e;fail(502,'TELEGRAM_OAUTH_FAILED','Telegram account authorization failed.')}
}
