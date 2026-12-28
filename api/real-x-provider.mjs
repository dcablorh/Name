/** X provider is metered and opt-in; official fixed endpoints only.
 * Token and stable ID are never held beyond the current verification. */
import { createHash, randomBytes } from 'node:crypto';
import { ApiError } from './identity.mjs';
import { xPublicProfile } from './recipient-profile.mjs';
const fail=(status,code,message)=>{throw new ApiError(status,code,message);};
const timeout=()=>AbortSignal.timeout(10_000);
export function normalizeXHandle(input) {
  if(typeof input!=='string'||!/^@?[A-Za-z0-9_]{1,20}$/.test(input))fail(400,'INVALID_HANDLE','Use a valid X username.');
  return input.replace(/^@/,'').toLowerCase();
}
export function stableXIdentity(body) {
  if(body?.errors?.length||!body?.data||typeof body.data.id!=='string'||!/^[1-9][0-9]{0,19}$/.test(body.data.id)||
    typeof body.data.username!=='string')fail(502,'PROVIDER_IDENTITY_INVALID','X did not return an unambiguous account.');
  return {platform:'x',stableId:body.data.id,handle:normalizeXHandle(body.data.username)};
}
async function json(r) {
  if([401,402,403,429].includes(r.status))fail(503,'X_PROVIDER_UNAVAILABLE','X identity access or API credits are unavailable.');
  if(!r.ok)throw new Error('X request failed');
  const raw=await r.text();if(Buffer.byteLength(raw,'utf8')>128*1024)throw new Error('X response exceeded limit');return JSON.parse(raw);
}
export async function resolveXHandle(input,config,{fetchImpl=fetch}={}) {
  const handle=normalizeXHandle(input);
  try{
    const r=await fetchImpl('https://api.x.com/2/users/by/username/'+encodeURIComponent(handle),{
      headers:{Accept:'application/json',Authorization:'Bearer '+config.appBearer},redirect:'error',signal:timeout()});
    if(r.status===404)fail(404,'X_ACCOUNT_NOT_FOUND','No current X account matches that username.');
    const body=await json(r),profile=stableXIdentity(body);
    if(profile.handle!==handle)fail(409,'X_HANDLE_CHANGED','X returned a different username. Review the current account before sending.');
    return {...profile,publicProfile:xPublicProfile(profile,body.data)};
  }catch(e){if(e instanceof ApiError)throw e;fail(502,'X_LOOKUP_FAILED','The current X account could not be resolved.');}
}
export function createXClaimOAuth(config,{sessionId,sender,paymentId,wallet},now=Date.now()) {
  const state=randomBytes(32).toString('base64url'),codeVerifier=randomBytes(48).toString('base64url');
  const url=new URL('https://x.com/i/oauth2/authorize');
  url.search=new URLSearchParams({response_type:'code',client_id:config.clientId,redirect_uri:config.redirectUri,state,
    code_challenge:createHash('sha256').update(codeVerifier).digest('base64url'),code_challenge_method:'S256',scope:'tweet.read users.read'}).toString();
  return {platform:'x',authorizationUrl:url.toString(),state,codeVerifier,sessionId,sender,paymentId,wallet,expiresAt:now+300_000};
}
export async function exchangeXClaimOAuth(config,flow,code,{fetchImpl=fetch}={}) {
  if(typeof code!=='string'||!code||code.length>1024)fail(400,'INVALID_OAUTH_CODE','X authorization code was missing.');
  try {
    const token=await json(await fetchImpl('https://api.x.com/2/oauth2/token',{
      method:'POST',redirect:'error',headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded',
      Authorization:'Basic '+Buffer.from(config.clientId+':'+config.clientSecret).toString('base64')},
      body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:config.redirectUri,code_verifier:flow.codeVerifier}),signal:timeout()
    }));
    if(token.error||typeof token.access_token!=='string'||!token.access_token||token.access_token.length>4096||
      /\s/.test(token.access_token)||String(token.token_type).toLowerCase()!=='bearer')throw new Error('Invalid access token');
    return stableXIdentity(await json(await fetchImpl('https://api.x.com/2/users/me',{
      headers:{Accept:'application/json',Authorization:'Bearer '+token.access_token},redirect:'error',signal:timeout()})));
  }catch(e){if(e instanceof ApiError)throw e;fail(502,'X_OAUTH_FAILED','X account authorization could not be verified.');}
}
