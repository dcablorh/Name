/** Candidate GitHub identity provider for the real Testnet route.
 * Provider data is trusted only from fixed official GitHub endpoints.
 * The GitHub stable numeric account ID, not its changeable login, owns a commitment.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { ApiError, normalizeIdentity, stellarPublicKey } from './identity.mjs';
import { githubPublicProfile } from './recipient-profile.mjs';

const OAUTH_TIMEOUT=10_000;
const JSON_LIMIT=128*1024;
const SESSION_PROOF_LIFE=5*60_000;
const PREFIX='Stellar Signed Message:\n';

const fail=(status,code,message)=>{throw new ApiError(status,code,message);};
const b64url=()=>randomBytes(32).toString('base64url');

export function stableGithubIdentity(user) {
  if(!user||user.type!=='User'||!Number.isSafeInteger(user.id)||user.id<1||typeof user.login!=='string') {
    fail(502,'PROVIDER_IDENTITY_INVALID','GitHub did not return an unambiguous personal account.');
  }
  const {handle}=normalizeIdentity('github',user.login);
  return {platform:'github',stableId:String(user.id),handle};
}

export function identityPaymentCommitment(secretHex,platform,stableId,sender,paymentId,realm) {
  const directoryProvider=['telegram','tiktok'].includes(platform);
  const pattern=platform==='github'?/^[1-9][0-9]{0,15}$/:platform==='x'?/^[1-9][0-9]{0,19}$/:directoryProvider?/^[A-Za-z0-9_-]{1,128}$/:null;
  if(typeof secretHex!=='string'||!/^[a-f0-9]{64}$/.test(secretHex)||!pattern||
    typeof stableId!=='string'||!pattern.test(stableId)||
    typeof paymentId!=='string'||!/^[a-f0-9]{64}$/.test(paymentId)||/^0+$/.test(paymentId)||
    (directoryProvider&&(typeof realm!=='string'||!realm||realm.length>1024))) {
    throw new Error('Invalid server identity commitment configuration.');
  }
  stellarPublicKey(sender);
  return createHmac('sha256',Buffer.from(secretHex,'hex'))
    .update(JSON.stringify(['tagnym-real-testnet-identity-v2',platform,stableId,sender,paymentId,...(directoryProvider?[realm]:[])]))
    .digest('hex');
}
export const githubCommitment=(secretHex,stableId,sender,paymentId)=>identityPaymentCommitment(secretHex,'github',stableId,sender,paymentId);

export function matchCommitment(expected,actual) {
  if(typeof expected!=='string'||typeof actual!=='string'||!/^[a-f0-9]{64}$/.test(expected)||!/^[a-f0-9]{64}$/.test(actual))return false;
  return timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(actual,'hex'));
}

async function boundedJson(response) {
  const raw=await response.text();
  if(Buffer.byteLength(raw,'utf8')>JSON_LIMIT)throw new Error('GitHub response exceeded limit.');
  return JSON.parse(raw);
}

function githubHeaders(token) {
  return {Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'tagnym-testnet-identity',
    ...(token?{Authorization:'Bearer '+token}:{})};
}

// Fine-grained GitHub personal access token; only public resource read access
// should be granted. Format validation does not imply permission validation.
export function validGithubPublicReadToken(token) {
  return typeof token==='string'&&/^github_pat_[A-Za-z0-9_]{30,200}$/.test(token);
}
function publicGithubHeaders(token) {
  if(token!==undefined&&token!==null&&!validGithubPublicReadToken(token))
    fail(503,'GITHUB_PUBLIC_READ_CONFIG_INVALID','GitHub public-read credentials are not validly configured.');
  return githubHeaders(token);
}

export async function resolveGithubHandle(input,{fetchImpl=fetch,publicReadToken=null}={}) {
  const {handle}=normalizeIdentity('github',input);
  try {
    const r=await fetchImpl('https://api.github.com/users/'+encodeURIComponent(handle),{
      method:'GET',redirect:'error',headers:publicGithubHeaders(publicReadToken),signal:AbortSignal.timeout(OAUTH_TIMEOUT)
    });
    if(r.status===404)fail(404,'GITHUB_ACCOUNT_NOT_FOUND','No current GitHub account matches that username.');
    if(r.status===401)fail(503,'GITHUB_PUBLIC_READ_UNAVAILABLE','GitHub public-read credentials are unavailable. Contact the service operator.');
    if(r.status===403||r.status===429)fail(429,'GITHUB_RATE_LIMIT','GitHub public account lookup is rate-limited. Wait for service quota to recover.');
    if(!r.ok)throw new Error('GitHub lookup failed');
    const user=await boundedJson(r),identity=stableGithubIdentity(user);
    if(identity.handle!==handle)fail(409,'GITHUB_HANDLE_CHANGED','GitHub returned a different username. Review the exact current account before sending.');
    return {...identity,publicProfile:githubPublicProfile(identity,user)};
  } catch(e) {
    if(e instanceof ApiError)throw e;
    fail(502,'GITHUB_LOOKUP_FAILED','The current GitHub account identity could not be resolved.');
  }
}

export function createClaimOAuth(config,{sessionId,sender,paymentId,wallet},now=Date.now()) {
  const state=b64url(),codeVerifier=randomBytes(48).toString('base64url');
  const codeChallenge=createHash('sha256').update(codeVerifier).digest('base64url');
  const url=new URL('https://github.com/login/oauth/authorize');
  url.search=new URLSearchParams({
    client_id:config.clientId,redirect_uri:config.redirectUri,state,
    code_challenge:codeChallenge,code_challenge_method:'S256',
    scope:'',prompt:'select_account'
  }).toString();
  // No login hint: the original account may have renamed since payment creation.
  return {authorizationUrl:url.toString(),state,codeVerifier,platform:'github',sessionId,sender,paymentId,wallet,expiresAt:now+SESSION_PROOF_LIFE};
}

// Provider responses may contain sensitive material. Only fixed error codes and
// our own static copy cross the API boundary; never echo the upstream response.
const githubExchangeErrors = Object.freeze({
  incorrect_client_credentials: [503,'GITHUB_OAUTH_CREDENTIALS_INVALID','GitHub rejected the app credentials. Contact the service operator to check the OAuth client ID and secret.'],
  redirect_uri_mismatch: [503,'GITHUB_OAUTH_CALLBACK_MISMATCH','GitHub rejected the callback URL. Contact the service operator to check the app registration.'],
  bad_verification_code: [400,'GITHUB_OAUTH_CODE_EXPIRED','GitHub rejected the authorization code. Open the original claim link and start sign-in again.'],
  unverified_user_email: [403,'GITHUB_OAUTH_EMAIL_UNVERIFIED','Verify your primary email in GitHub settings, then start sign-in again.'],
  access_denied: [400,'OAUTH_CANCELLED','GitHub authorization was not approved. Start sign-in again when ready.']
});
function rejectGithubExchange(error) {
  if(typeof error==='string'&&Object.hasOwn(githubExchangeErrors,error)) {
    fail(...githubExchangeErrors[error]);
  }
}

export async function exchangeClaimOAuth(config,flow,code,{fetchImpl=fetch}={}) {
  if(typeof code!=='string'||code.length===0||code.length>1024)fail(400,'INVALID_OAUTH_CODE','GitHub authorization code was missing.');
  try {
    const tokenRes=await fetchImpl('https://github.com/login/oauth/access_token',{
      method:'POST',redirect:'error',headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({client_id:config.clientId,client_secret:config.clientSecret,redirect_uri:config.redirectUri,code,code_verifier:flow.codeVerifier}),
      signal:AbortSignal.timeout(OAUTH_TIMEOUT)
    });
    if(tokenRes.status===429)fail(429,'GITHUB_OAUTH_RATE_LIMIT','GitHub authorization is rate-limited. Wait briefly and start sign-in again.');
    const body=await boundedJson(tokenRes);
    rejectGithubExchange(body?.error);
    if(!tokenRes.ok||!body||body.error||typeof body.access_token!=='string'||body.access_token.length===0||body.access_token.length>4096||
      /\s/.test(body.access_token)||(body.token_type&&String(body.token_type).toLowerCase()!=='bearer'))throw new Error('No valid OAuth access token');
    const response=await fetchImpl('https://api.github.com/user',{
      redirect:'error',headers:githubHeaders(body.access_token),signal:AbortSignal.timeout(OAUTH_TIMEOUT)
    });
    if(response.status===429||response.status===403)fail(502,'GITHUB_OAUTH_PROFILE_UNAVAILABLE','GitHub could not provide your account profile. Wait briefly and start sign-in again.');
    if(response.status===401)fail(502,'GITHUB_OAUTH_TOKEN_REJECTED','GitHub rejected the account access token. Open the claim link and start sign-in again.');
    if(!response.ok)throw new Error('Authenticated GitHub user lookup failed');
    // Return stable ID and normalized login only. Never persist provider tokens.
    return stableGithubIdentity(await boundedJson(response));
  } catch(e) {
    if(e instanceof ApiError)throw e;
    fail(502,'GITHUB_OAUTH_FAILED','GitHub account authorization could not be verified.');
  }
}

export function sep53Message({sender,paymentId,wallet,escrowContract,assetContract,assetLabel='native test XLM',amountUnits,expiresAt,nonce,proofExpiresAt}) {
  return [
    'Tagnym wallet ownership proof (Stellar Testnet)',
    'Purpose: claim authorization only; this is not a transaction.',
    'Escrow: '+escrowContract,
    'Asset: '+assetLabel+' ('+assetContract+')',
    'Original sender: '+sender,
    'Payment ID: '+paymentId,
    'Recipient wallet: '+wallet,
    (assetLabel==='native test USDC'?'Amount in USDC base units: ':'Amount in stroops: ')+amountUnits,
    'Payment expires (unix seconds): '+expiresAt,
    'Proof nonce: '+nonce,
    'Proof expiry (UTC): '+new Date(proofExpiresAt).toISOString()
  ].join('\n');
}

export function verifySep53(wallet,message,signature) {
  if(typeof message!=='string'||typeof signature!=='string'||signature.length>128)return false;
  let bytes;
  if(/^[0-9a-fA-F]{128}$/.test(signature))bytes=Buffer.from(signature,'hex');
  else if(/^[A-Za-z0-9+/]{86}==$/.test(signature)) {
    bytes=Buffer.from(signature,'base64');
    if(bytes.toString('base64')!==signature)return false;
  } else return false;
  if(bytes.length!==64)return false;
  try {
    const digest=createHash('sha256').update(PREFIX,'utf8').update(message,'utf8').digest();
    return verify(null,digest,stellarPublicKey(wallet),bytes);
  } catch {return false;}
}

export {SESSION_PROOF_LIFE};

/** A user-created gist is an alternate provider ownership proof. The
 * nonce is opaque and deliberately contains no wallet/social/payment data. */
export const GIST_FILENAME='tagnym-claim.txt';
export async function verifyGithubGist(flow,gistId,{fetchImpl=fetch,now=Date.now,publicReadToken=null}={}) {
  if(typeof gistId!=='string'||!/^[a-f0-9]{1,64}$/.test(gistId))fail(400,'INVALID_GIST_ID','Paste the GitHub gist ID.');
  if(!flow||flow.platform!=='github'||flow.method!=='gist'||flow.expiresAt<=now())fail(403,'INVALID_GIST_CHALLENGE','The GitHub gist challenge has expired.');
  try{
    const r=await fetchImpl('https://api.github.com/gists/'+encodeURIComponent(gistId),{
      method:'GET',redirect:'error',headers:publicGithubHeaders(publicReadToken),signal:AbortSignal.timeout(OAUTH_TIMEOUT)});
    if(r.status===404)fail(404,'GIST_NOT_FOUND','GitHub could not find that gist. Check the accessible gist ID.');
    if(r.status===401)fail(503,'GITHUB_PUBLIC_READ_UNAVAILABLE','GitHub public-read credentials are unavailable. Contact the service operator.');
    if(r.status===403||r.status===429)fail(429,'GITHUB_RATE_LIMIT','GitHub gist lookup is rate-limited. Wait for service quota to recover.');
    if(!r.ok)throw Error('gist lookup failed');
    const gist=await boundedJson(r);
    const file=gist?.files?.[GIST_FILENAME],created=Date.parse(gist?.created_at),updated=Date.parse(gist?.updated_at);
    if(gist.id!==gistId||typeof gist.public!=='boolean'||gist.truncated!==false||!gist.files||Object.keys(gist.files).length!==1||
      !file||file.filename!==GIST_FILENAME||file.truncated!==false||![flow.challengeContent,flow.challengeContent+'\n'].includes(file.content)||
      !Number.isFinite(created)||created<Math.floor(flow.issuedAt/1000)*1000||created>now()+30_000||
      !Number.isFinite(updated)||updated<created||updated>now()+30_000) {
      fail(403,'INVALID_GIST_PROOF','Create a new gist containing only the exact challenge file, then verify before it expires.');
    }
    const identity=stableGithubIdentity(gist.owner);
    return {...identity,publicProfile:githubPublicProfile(identity,gist.owner)};
  }catch(e){if(e instanceof ApiError)throw e;fail(502,'GITHUB_GIST_FAILED','GitHub gist ownership could not be verified.');}
}
