import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createTelegramOAuth,exchangeTelegramOAuth,verifyTelegramIdToken} from './real-telegram-provider.mjs';
import {createTikTokOAuth,exchangeTikTokOAuth} from './real-tiktok-provider.mjs';
import {createSocialDirectory} from './real-social-directory.mjs';
const config={clientId:'12345',clientSecret:'fixture-secret',redirectUri:'https://example.test/api/callback'};
const now=1900000000000;
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwks={keys:[{...publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256',use:'sig'}]};
const jwt=(flow,overrides={},header={})=>{
  const h=Buffer.from(JSON.stringify({alg:'RS256',kid:'fixture',...header})).toString('base64url'),
    p=Buffer.from(JSON.stringify({iss:'https://oauth.telegram.org',aud:config.clientId,sub:'stable_subject_1',iat:now/1000,exp:now/1000+60,nonce:flow.nonce,preferred_username:'Alice_123',name:'do not retain',phone_number:'secret',...overrides})).toString('base64url');
  return h+'.'+p+'.'+sign('RSA-SHA256',Buffer.from(h+'.'+p),privateKey).toString('base64url');
};
const res=body=>new Response(JSON.stringify(body));
test('Telegram signed exact claims, profile scope, no retained private data',async()=>{
  const flow=createTelegramOAuth(config,{},now);
  const url=new URL(flow.authorizationUrl);assert.equal(url.searchParams.get('scope'),'openid profile');assert.equal(url.searchParams.get('nonce'),flow.nonce);
  const token=jwt(flow);
  const calls=[];
  const fetchImpl=async(url,req)=>{calls.push(url);assert.equal(req.redirect,'error');return res(url.endsWith('/token')?{id_token:token,access_token:'never-store'}:jwks)};
  assert.deepEqual(await exchangeTelegramOAuth(config,flow,'code',{fetchImpl,now:()=>now}),{platform:'telegram',stableId:'stable_subject_1',handle:'alice_123'});
  assert.equal(calls.length,2);
  await assert.rejects(exchangeTelegramOAuth(config,flow,'code',{fetchImpl,now:()=>now}),{code:'TELEGRAM_FLOW_INVALID'});
});
test('Telegram wrong issuer, audience, nonce, algorithm, expiration, subject and signature fail',()=>{
  const flow=createTelegramOAuth(config,{},now);
  for(const claims of [{iss:'https://evil.test'},{aud:'wrong'},{nonce:'other'},{exp:now/1000},{iat:now/1000-120},{sub:''},{preferred_username:''}]){
    assert.throws(()=>verifyTelegramIdToken(config,flow,jwt(flow,claims),jwks,now),{code:'TELEGRAM_IDENTITY_INVALID'});
  }
  assert.throws(()=>verifyTelegramIdToken(config,flow,jwt(flow,{}, {alg:'none'}),jwks,now));
  assert.throws(()=>verifyTelegramIdToken(config,flow,jwt(flow),{keys:[]},now));
  const wrong=jwt(flow).split('.');wrong[2]=(wrong[2][0]==='A'?'B':'A')+wrong[2].slice(1);
  assert.throws(()=>verifyTelegramIdToken(config,flow,wrong.join('.'),jwks,now));
  assert.throws(()=>createTelegramOAuth({},{}),{code:'TELEGRAM_UNAVAILABLE'});
});
const tkToken={access_token:'secret-token',token_type:'Bearer',open_id:'stable_abc',scope:'user.info.basic,user.info.profile',refresh_token:'private'};
const tkProfile={data:{user:{open_id:'stable_abc',username:'Alice.123',display_name:'private'}},error:{code:'ok'}};
test('TikTok token binding, minimum requested fields and replay rejection',async()=>{
  const flow=createTikTokOAuth(config,{},now);
  assert.equal(new URL(flow.authorizationUrl).searchParams.get('scope'),'user.info.basic,user.info.profile');
  const fetchImpl=async(url,req)=>{
    assert.equal(req.redirect,'error');
    if(url.includes('/token/')){assert.equal(req.body.get('grant_type'),'authorization_code');return res(tkToken)}
    assert.equal(new URL(url).searchParams.get('fields'),'open_id,username');assert.equal(req.headers.Authorization,'Bearer secret-token');return res(tkProfile)
  };
  assert.deepEqual(await exchangeTikTokOAuth(config,flow,'code',{fetchImpl,now:()=>now}),{platform:'tiktok',stableId:'stable_abc',handle:'alice.123'});
  await assert.rejects(exchangeTikTokOAuth(config,flow,'code',{fetchImpl,now:()=>now}),{code:'TIKTOK_FLOW_INVALID'});
});
test('TikTok missing profile scope, mismatched IDs, provider error/expired and disabled config fail',async()=>{
  for(const [token,profile] of [[{...tkToken,scope:'user.info.basic'},tkProfile],[tkToken,{...tkProfile,data:{user:{open_id:'other',username:'alice'}}}],[tkToken,{error:{code:'failed'}}],[{...tkToken,error:'invalid_grant'},tkProfile]]){
    const flow=createTikTokOAuth(config,{},now);
    await assert.rejects(exchangeTikTokOAuth(config,flow,'code',{now:()=>now,fetchImpl:async u=>res(u.includes('/token/')?token:profile)}),{code:'TIKTOK_OAUTH_FAILED'});
  }
  assert.throws(()=>createTikTokOAuth({},{}),{code:'TIKTOK_UNAVAILABLE'});
  await assert.rejects(exchangeTikTokOAuth(config,createTikTokOAuth(config,{},now),'code',{now:()=>now+300001}),{code:'TIKTOK_FLOW_INVALID'});
});
test('Durable verified directory: unknown, rename, recycled handle quarantine; no raw IDs on disk',()=>{
  const dir=mkdtempSync(join(tmpdir(),'tagnym-directory-')),path=join(dir,'d.sqlite');
  let clock=now;
  const cfg={path,secretHex:'ab'.repeat(32),realms:{telegram:'bot1',tiktok:'app1'},now:()=>clock};
  let d=createSocialDirectory(cfg);
  try{
    const alice={platform:'tiktok',handle:'alice',stableId:'private_stable_id_123'};
    assert.throws(()=>d.resolveVerifiedHandle('tiktok','alice'),{code:'VERIFIED_RECIPIENT_REQUIRED'});
    d.registerVerifiedIdentity(alice);
    assert.equal(d.resolveVerifiedHandle('tiktok','@Alice').stableId,alice.stableId);
    d.close();d=createSocialDirectory(cfg);assert.equal(d.resolveVerifiedHandle('tiktok','alice').stableId,alice.stableId);
    d.registerVerifiedIdentity({...alice,handle:'alice2'});assert.throws(()=>d.resolveVerifiedHandle('tiktok','alice'));
    assert.equal(d.resolveVerifiedHandle('tiktok','alice2').stableId,alice.stableId);
    assert.throws(()=>d.registerVerifiedIdentity({...alice,stableId:'recycled_account'}),{code:'HANDLE_CONFLICT'});
    assert.throws(()=>d.resolveVerifiedHandle('tiktok','alice'),{code:'HANDLE_CONFLICT'});
    assert.throws(()=>d.registerVerifiedIdentity(alice),{code:'HANDLE_CONFLICT'});
    clock+=15*60000;assert.throws(()=>d.resolveVerifiedHandle('tiktok','alice2'),{code:'VERIFIED_RECIPIENT_REQUIRED'});
    d.close();for(const f of [path]){assert.ok(!readFileSync(f).includes(Buffer.from(alice.stableId)));}
  }finally{try{d.close()}catch{}rmSync(dir,{recursive:true,force:true})}
});
