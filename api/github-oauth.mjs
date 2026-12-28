import { randomBytes, createHash } from 'node:crypto';
import { ApiError, normalizeIdentity } from './identity.mjs';

// Explicit opt-in. This adapter never turns fixture accounts into verified real accounts.
export function getGithubOAuthConfig(env=process.env) {
  if (env.ENABLE_GITHUB_OAUTH !== '1') return null;
  const { GITHUB_CLIENT_ID:clientId, GITHUB_CLIENT_SECRET:clientSecret, GITHUB_REDIRECT_URI:redirectUri } = env;
  if (!clientId || !clientSecret || !redirectUri) return null;
  let url;
  try {url = new URL(redirectUri);} catch { return null; }
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/api/oauth/github/callback' || url.search || url.hash) return null;
  return {clientId,clientSecret,redirectUri};
}

export function createGithubAuthorization(config, {handle,wallet,sessionId,expectedStableId}, now=Date.now()) {
  // expectedStableId is supplied only from a trusted server-side payment snapshot.
  // Never take it from a caller's request body.
  const state = randomBytes(32).toString('base64url');
  const codeVerifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const url = new URL('https://github.com/login/oauth/authorize');
  url.search = new URLSearchParams({
    client_id:config.clientId,
    redirect_uri:config.redirectUri,
    state,
    code_challenge:challenge,
    code_challenge_method:'S256',
    login:handle,
    scope:'',
    prompt:'select_account'
  }).toString();
  return {url:url.toString(), state, codeVerifier, handle,wallet,sessionId, expectedStableId, expiresAt:now+5*60_000};
}

export async function exchangeGithubCode(config, flow, code, fetchImpl=fetch) {
  if (typeof code !== 'string' || code.length < 1 || code.length > 1024) {
    throw new ApiError(400,'INVALID_OAUTH_CODE','GitHub did not return a valid authorization code.');
  }
  try {
    const tokenResponse = await fetchImpl('https://github.com/login/oauth/access_token',{
      method:'POST', redirect:'error',
      headers:{Accept:'application/json', 'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({
        client_id:config.clientId, client_secret:config.clientSecret,
        redirect_uri:config.redirectUri, code, code_verifier:flow.codeVerifier
      }),signal:AbortSignal.timeout(10_000)
    });
    if (!tokenResponse.ok) throw new Error('token exchange failed');
    const token = await tokenResponse.json();
    if (!token.access_token || token.error) throw new Error('token missing');
    const userResponse = await fetchImpl('https://api.github.com/user',{
      redirect:'error',headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+token.access_token,
        'X-GitHub-Api-Version':'2022-11-28','User-Agent':'relayname-identity-proof'},signal:AbortSignal.timeout(10_000)
    });
    if (!userResponse.ok) throw new Error('user lookup failed');
    const user = await userResponse.json();
    // Never retain the access token, email, profile details, or provider response.
    if (!Number.isSafeInteger(user.id) || user.id < 1 || typeof user.login !== 'string' || user.type !== 'User') {
      throw new Error('missing personal account identity');
    }
    const normalized = normalizeIdentity('github',user.login);
    if(flow.expectedStableId!==undefined && String(user.id)!==flow.expectedStableId) {
      throw new ApiError(403,'STABLE_ID_MISMATCH','The GitHub account is not the originally verified recipient.');
    }
    if (flow.expectedStableId===undefined && normalized.handle !== flow.handle) {
      throw new ApiError(403,'IDENTITY_MISMATCH','The selected GitHub account does not own the requested username.');
    }
    return {platform:'github',stableId:String(user.id),handle:normalized.handle};
  } catch(error) {
    if (error instanceof ApiError) throw error;
    // Never echo provider errors or response contents which can include confidential values.
    throw new ApiError(502,'OAUTH_PROVIDER_ERROR','GitHub verification could not be completed.');
  }
}
