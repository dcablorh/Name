/** TikTok confidential web authorization-code flow; only queried fields are open_id and username. */
import {randomBytes} from 'node:crypto';
import {ApiError} from './identity.mjs';
const LIFE=300000, SCOPES=['user.info.basic','user.info.profile'];
const fail=(s,c,m)=>{throw new ApiError(s,c,m)};
export function normalizeTikTokHandle(s){
  if(typeof s!=='string')fail(400,'INVALID_HANDLE','Enter a TikTok username.');
  const h=s.trim().replace(/^@/,'').toLowerCase();
  if(!/^[a-z0-9_.]{1,24}$/.test(h)||h.endsWith('.'))fail(400,'INVALID_HANDLE','Enter a valid TikTok username.');
  return h;
}
export function tiktokConfigured(c){try{return typeof c.clientId==='string'&&c.clientId.length>0&&typeof c.clientSecret==='string'&&c.clientSecret.length>0&&new URL(c.redirectUri).protocol==='https:'}catch{return false}}
function requireConfig(c){if(!tiktokConfigured(c))fail(503,'TIKTOK_UNAVAILABLE','TikTok Login Kit is not configured.')}
async function json(r){if(!r.ok)throw Error('status');const t=await r.text();if(Buffer.byteLength(t)>131072)throw Error('size');return JSON.parse(t)}
export function createTikTokOAuth(config,context,now=Date.now()){
  requireConfig(config);
  const state=randomBytes(32).toString('base64url'),u=new URL('https://www.tiktok.com/v2/auth/authorize/');
  // The current official confidential web flow does not specify PKCE; desktop/mobile differs.
  u.search=new URLSearchParams({client_key:config.clientId,response_type:'code',scope:SCOPES.join(','),redirect_uri:config.redirectUri,state}).toString();
  return {...context,platform:'tiktok',authorizationUrl:u.toString(),state,issuedAt:now,expiresAt:now+LIFE};
}
const consumedFlows=new WeakSet();
export async function exchangeTikTokOAuth(config,flow,code,{fetchImpl=fetch,now=Date.now}={}){
  requireConfig(config);
  if(!flow||flow.platform!=='tiktok'||flow.expiresAt<=now()||consumedFlows.has(flow)||typeof code!=='string'||!code.length||code.length>2048)fail(400,'TIKTOK_FLOW_INVALID','TikTok authorization expired or was already used.');
  consumedFlows.add(flow);
  try{
    const tokens=await json(await fetchImpl('https://open.tiktokapis.com/v2/oauth/token/',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_key:config.clientId,client_secret:config.clientSecret,code,grant_type:'authorization_code',redirect_uri:config.redirectUri})}));
    if(tokens.error||typeof tokens.access_token!=='string'||!tokens.access_token.length||tokens.access_token.length>4096||/\s/.test(tokens.access_token)||String(tokens.token_type).toLowerCase()!=='bearer'||
       typeof tokens.open_id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(tokens.open_id)||typeof tokens.scope!=='string'||!SCOPES.every(s=>tokens.scope.split(/[,\s]+/).includes(s)))throw Error('token');
    const profile=await json(await fetchImpl('https://open.tiktokapis.com/v2/user/info/?fields=open_id%2Cusername',{redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+tokens.access_token}}));
    const u=profile?.data?.user;
    if(profile?.error?.code!=='ok'||u?.open_id!==tokens.open_id||typeof u.username!=='string')throw Error('identity');
    return {platform:'tiktok',stableId:u.open_id,handle:normalizeTikTokHandle(u.username)};
  }catch{fail(502,'TIKTOK_OAUTH_FAILED','TikTok account and username could not be verified.')}
}
