/**
 * Real GitHub identity-bound Testnet payment orchestration candidate.
 * Provider identity is off-chain attested, money/status live in the escrow
 * contract. No user's wallet secret, OAuth token or signed envelope is persisted.
 */
import { randomBytes,createHmac } from 'node:crypto';
import { recipientProfile } from './recipient-profile.mjs';
import { isAbsolute } from 'node:path';
import { identityCommitmentSecretFromEnv } from '../stellar/service-identity-secrets.mjs';
import * as usdcIdentity from './real-usdc-identity.mjs';
const {USDC_TESTNET_SAC,USDC_TESTNET_ISSUER}=usdcIdentity;
import { Asset, Networks, StrKey } from '@stellar/stellar-sdk';
import { ApiError, stellarPublicKey } from './identity.mjs';
import { identityPaymentCommitment, matchCommitment, resolveGithubHandle, createClaimOAuth,
  exchangeClaimOAuth, sep53Message, verifySep53, SESSION_PROOF_LIFE, verifyGithubGist, GIST_FILENAME, validGithubPublicReadToken } from './real-github-provider.mjs';

import { resolveXHandle, createXClaimOAuth, exchangeXClaimOAuth } from './real-x-provider.mjs';
import { telegramConfigured,createTelegramOAuth,exchangeTelegramOAuth } from './real-telegram-provider.mjs';
import { tiktokConfigured,createTikTokOAuth,exchangeTikTokOAuth } from './real-tiktok-provider.mjs';
const PROVIDERS=['github','x','telegram','tiktok'];
const DIRECTORY_PROVIDERS=['telegram','tiktok'];
const DIRECTORY_TTL=15*60_000;
const authorizationFactories={github:createClaimOAuth,x:createXClaimOAuth,telegram:createTelegramOAuth,tiktok:createTikTokOAuth};
const exchangeFactories={github:exchangeClaimOAuth,x:exchangeXClaimOAuth,telegram:exchangeTelegramOAuth,tiktok:exchangeTikTokOAuth};

const PREFIX='/api/real';
const NETWORK=Networks.TESTNET;
const NATIVE=Asset.native().contractId(NETWORK);
const SCALE=10_000_000n;
const MAX_AMOUNT=25n*SCALE;
const PAYMENT_LIFE=7*24*60*60;
const REVIEW_LIFE=90_000;
const RECIPIENT_PREVIEW_LIFE=120_000;
const HOUR=60*60_000;
const MAX_SESSIONS=1000;
const fail=(status,code,message)=>{throw new ApiError(status,code,message);};
const opaque=()=>randomBytes(32).toString('base64url');
const iso=t=>new Date(t).toISOString();

export function realProviderConfig(env,{asset='XLM'}={}) {
  if(!['XLM','USDC'].includes(asset))return null;
  const usdc=asset==='USDC',prefix=usdc?'/api/real-usdc':PREFIX,sharePath=usdc?'#real-usdc':'#real';
  if((usdc?env.ENABLE_USDC_IDENTITY_TESTNET:env.ENABLE_REAL_IDENTITY_TESTNET)!=='1')return null;
  const appOrigin=usdc?(env.USDC_REAL_TESTNET_APP_ORIGIN??env.REAL_TESTNET_APP_ORIGIN):env.REAL_TESTNET_APP_ORIGIN;
  const escrowContract=usdc?env.USDC_IDENTITY_ESCROW_CONTRACT:env.REAL_IDENTITY_ESCROW_CONTRACT;
  const attesterContract=usdc?env.USDC_IDENTITY_ATTESTER_CONTRACT:env.REAL_IDENTITY_ATTESTER_CONTRACT;
  if([appOrigin,escrowContract,attesterContract].some(v=>typeof v!=='string'||!v))return null;
  if(usdc&&(escrowContract===attesterContract||[env.REAL_IDENTITY_ESCROW_CONTRACT,env.REAL_IDENTITY_ATTESTER_CONTRACT,USDC_TESTNET_SAC].some(c=>c===escrowContract||c===attesterContract)))return null;
  let origin;try{origin=new URL(appOrigin);}catch{return null;}
  const local=['localhost','127.0.0.1','[::1]'].includes(origin.hostname);
  if((origin.protocol!=='https:'&&!(local&&origin.protocol==='http:'))||origin.username||origin.password||
      origin.pathname!=='/'||origin.search||origin.hash||
      !StrKey.isValidContract(escrowContract)||!StrKey.isValidContract(attesterContract))return null;
  const validCredential=v=>typeof v==='string'&&v.length>0&&v.length<1024&&!/\s/.test(v);
  let identitySecret=null;try{identitySecret=usdc?usdcIdentity.usdcIdentityCommitmentSecretFromEnv(env):identityCommitmentSecretFromEnv(env);}catch{/* invalid/mixed secret config disables identity actions; chain refund/read may recover */}
  function provider(platform,credentialPrefix) {
    // Existing XLM callback remains unchanged; USDC requires explicitly
    // registered per-asset callback, even when approved provider app IDs match.
    const callbackVar=(usdc?'USDC_':'')+credentialPrefix+'_REDIRECT_URI';
    const clientId=usdc?(env['USDC_'+credentialPrefix+'_CLIENT_ID']??env[credentialPrefix+'_CLIENT_ID']):env[credentialPrefix+'_CLIENT_ID'];
    const clientSecret=usdc?(env['USDC_'+credentialPrefix+'_CLIENT_SECRET']??env[credentialPrefix+'_CLIENT_SECRET']):env[credentialPrefix+'_CLIENT_SECRET'];
    let callback;try{callback=new URL(env[callbackVar]);}catch{return null;}
    if(!identitySecret||callback.origin!==origin.origin||callback.pathname!==prefix+'/'+platform+'/callback'||
      callback.search||callback.hash||callback.username||callback.password||
      !validCredential(clientId)||!validCredential(clientSecret))return null;
    return {clientId,clientSecret,redirectUri:callback.href};
  }
  const githubOAuth=provider('github','REAL_GITHUB'),rawPublicReadToken=env.REAL_GITHUB_PUBLIC_READ_TOKEN;
  const publicReadTokenInvalid=rawPublicReadToken!==undefined&&rawPublicReadToken!==''&&!validGithubPublicReadToken(rawPublicReadToken);
  const publicReadToken=validGithubPublicReadToken(rawPublicReadToken)?rawPublicReadToken:null;
  const gistEnabled=env.ENABLE_REAL_GITHUB_GIST==='1'&&!!identitySecret&&!publicReadTokenInvalid;
  const github=githubOAuth||gistEnabled?{...githubOAuth,oauthEnabled:!!githubOAuth,gistEnabled,publicReadToken,publicReadTokenInvalid}:null,x=env.ENABLE_REAL_X_PROVIDER==='1'&&validCredential(env.REAL_X_APP_BEARER_TOKEN)?provider('x','REAL_X'):null;
  if(x)x.appBearer=env.REAL_X_APP_BEARER_TOKEN;
  const telegramRaw=provider('telegram','REAL_TELEGRAM'),tiktokRaw=provider('tiktok','REAL_TIKTOK');
  const telegram=telegramConfigured(telegramRaw)?telegramRaw:null,tiktok=tiktokConfigured(tiktokRaw)?tiktokRaw:null;
  const dirSecret=env.REAL_SOCIAL_DIRECTORY_SECRET_HEX;
  const durable=env.REAL_SOCIAL_DIRECTORY_DURABLE==='1'&&/^[a-f0-9]{64}$/.test(dirSecret??'')&&!/^0+$/.test(dirSecret)&&dirSecret!==identitySecret;
  const realms={telegram:telegram?.clientId??'disabled',tiktok:tiktok?.clientId??'disabled'};
  let directoryConfig=null;
  const databaseUrl=env.REAL_SOCIAL_DIRECTORY_DATABASE_URL;
  // Never use an ephemeral fallback when PostgreSQL configuration is absent or invalid.
  if(durable&&(telegram||tiktok)) {
    let postgres;
    try{postgres=new URL(databaseUrl);}catch{/* invalid DB configuration */}
    if(postgres&&['postgres:','postgresql:'].includes(postgres.protocol)&&postgres.hostname&&postgres.username&&postgres.password&&
      /^[A-Za-z0-9_-]{16,128}$/.test(env.REAL_SOCIAL_DIRECTORY_EPOCH??'')) {
      directoryConfig={kind:'postgres',databaseUrl,secretHex:dirSecret,epoch:env.REAL_SOCIAL_DIRECTORY_EPOCH,realms,ttlMs:DIRECTORY_TTL};
    } else if(!databaseUrl&&env.NODE_ENV!=='production'&&env.ALLOW_LOCAL_SQLITE_SOCIAL_DIRECTORY==='1'&&
      ['127.0.0.1','::1','localhost'].includes(env.HOST)&&typeof env.REAL_SOCIAL_DIRECTORY_PATH==='string'&&isAbsolute(env.REAL_SOCIAL_DIRECTORY_PATH)) {
      directoryConfig={kind:'sqlite',path:env.REAL_SOCIAL_DIRECTORY_PATH,secretHex:dirSecret,realms,ttlMs:DIRECTORY_TTL};
    }
  }
  return {
    providerConfigured:!!(github||x||telegram||tiktok),providers:{github,x,telegram,tiktok},directoryConfig,appOrigin:origin.origin,identitySecret,
    githubPublicReadMode:publicReadTokenInvalid?'invalid-configuration':publicReadToken?'authenticated-public-read':'anonymous-public-read',
    escrowContract,attesterContract,assetContract:usdc?USDC_TESTNET_SAC:NATIVE,asset,assetLabel:usdc?'native test USDC':'native test XLM',
    ...(usdc?{assetIssuer:USDC_TESTNET_ISSUER}:{}),prefix,sharePath
  };
}

export async function adapterReadiness(adapter) {
  // A configured contract address or locally present key is not evidence that
  // the current Testnet deployment matches. Never infer readiness from presence.
  try{
    const result=await adapter?.readiness?.();
    const canReadRefund=result?.canReadRefund===true;
    return {canReadRefund,canAttest:canReadRefund&&result?.canAttest===true};
  }catch{return {canReadRefund:false,canAttest:false};}
}
export function realProviderPublicStatus(config,ready,canAttest=false,directoryReady=false,{asset='XLM'}={}) {
  const canReadRefund=!!config&&ready===true,claimReady=p=>!!config?.providers?.[p]&&canReadRefund&&canAttest===true;
  const sendReady=p=>claimReady(p)&&(!DIRECTORY_PROVIDERS.includes(p)||directoryReady)&&!(p==='github'&&config.providers.github.publicReadTokenInvalid);
  const claimProviders=PROVIDERS.filter(claimReady),supportedProviders=PROVIDERS.filter(sendReady),enabled=claimProviders.length>0;
  return {enabled,canReadRefund,canOpen:supportedProviders.length>0,canOpenClaim:enabled,providerConfigured:config?.providerConfigured===true,network:'Stellar Testnet',
    asset:config?.assetLabel??(asset==='USDC'?'native test USDC':'native test XLM'),assetContract:config?.assetContract??(asset==='USDC'?USDC_TESTNET_SAC:NATIVE),
    ...(asset==='USDC'?{assetIssuer:USDC_TESTNET_ISSUER}:{}),supportedProviders,claimProviders,providerReadiness:Object.fromEntries(PROVIDERS.map(p=>[p,sendReady(p)])),
    providerClaimReadiness:Object.fromEntries(PROVIDERS.map(p=>[p,claimReady(p)])),
    githubPublicReadMode:config?.githubPublicReadMode??'anonymous-public-read',
    directoryReady:!!directoryReady,directoryMode:directoryReady?config?.directoryConfig?.kind??null:null,
    providerMethods:Object.fromEntries(PROVIDERS.map(p=>[p,!claimReady(p)?[]:p==='github'?[...(config.providers.github.gistEnabled?['gist']:[]),...(config.providers.github.oauthEnabled?['oauth']:[])]:['oauth']])),
    providerModes:{github:'public-handle-resolution',x:'public-handle-resolution',telegram:'verified-directory',tiktok:'verified-directory'},
    identityMode:'verified social account ownership required',walletMode:'user-controlled G-address; SEP-53 proof and signed Testnet envelope',
    escrowContract:config?.escrowContract??null,attesterContract:config?.attesterContract??null,
    minAmount:'0.0000001',maxAmount:'25.00',paymentExpirySeconds:PAYMENT_LIFE,
    note:'GitHub supports Gist ownership proof without OAuth credentials. Shared anonymous GitHub API quotas may be temporarily exhausted; an optional operator-managed public-read token avoids the shared anonymous quota, but does not guarantee unlimited access. X requires official credentials and explicit metered access. Telegram and TikTok require recent recipient enrollment in a private verified directory before sending. Existing identity-bound claims do not depend on that directory. Missing credentials do not disable configured chain reads and sender-signed refunds.'};
}

function requireBody(body,keys) {
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==keys.length||keys.some(k=>!Object.hasOwn(body,k))) {
    fail(400,'INVALID_REQUEST','Only the documented review inputs are accepted.');
  }
}

function gAddress(value) {stellarPublicKey(value);return value;}
function paymentId(value) {
  if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value)||/^0+$/.test(value))fail(400,'INVALID_PAYMENT_ID','Invalid payment identifier.');
  return value;
}
function keyFor(sender,id) {return gAddress(sender)+':'+paymentId(id);}
function parseSeconds(value) {
  if(typeof value!=='string'||!/^[1-9][0-9]{0,14}$/.test(value))throw new Error('Invalid ledger timestamp.');
  return BigInt(value);
}
function parseUnits(value) {
  if(typeof value!=='string'||!/^[1-9][0-9]{0,38}$/.test(value))throw new Error('Invalid token units.');
  return BigInt(value);
}
export function parseRealAmount(input,asset='XLM') {
  if(typeof input!=='string'||!/^(?:0|[1-9][0-9]?)(?:\.[0-9]{1,7})?$/.test(input))fail(400,'INVALID_AMOUNT','Use a positive Testnet XLM amount with up to seven decimal places.');
  const [whole,fraction='']=input.split('.');
  const units=BigInt(whole)*SCALE+BigInt(fraction.padEnd(7,'0'));
  if(units<=0n||units>MAX_AMOUNT)fail(400,'INVALID_AMOUNT','This preview allows up to 25 test '+asset+' per payment.');
  return units;
}
export function formatRealAmount(units) {
  const value=typeof units==='bigint'?units:parseUnits(units);
  return (value/SCALE).toString()+'.'+(value%SCALE).toString().padStart(7,'0');
}

function verifyPaymentShape(p,config,sender,id) {
  if(!p||p.sender!==sender||p.paymentId!==id||p.escrowContract!==config.escrowContract||
      p.assetContract!==config.assetContract||!/^[a-f0-9]{64}$/.test(p.commitment??'')||
      !['Pending','Claimed','Refunded'].includes(p.status))throw new Error('Unexpected payment from Testnet contract.');
  parseUnits(p.amountUnits);parseSeconds(p.expiresAt);parseSeconds(p.ledgerTime);
  if(p.recipient!==null&&p.recipient!==undefined)gAddress(p.recipient);
  if(p.status==='Claimed'&&!p.recipient)throw new Error('Claimed payment recipient missing.');
  return p;
}
function chainSnapshot(p) {
  return {sender:p.sender,paymentId:p.paymentId,commitment:p.commitment,amountUnits:p.amountUnits,
    expiresAt:p.expiresAt,escrowContract:p.escrowContract,assetContract:p.assetContract};
}
function samePayment(snapshot,p) {
  return snapshot.sender===p.sender&&snapshot.paymentId===p.paymentId&&matchCommitment(snapshot.commitment,p.commitment)&&
    snapshot.amountUnits===p.amountUnits&&snapshot.expiresAt===p.expiresAt&&snapshot.escrowContract===p.escrowContract&&snapshot.assetContract===p.assetContract;
}
function isClaimable(p){return p.status==='Pending'&&parseSeconds(p.ledgerTime)<parseSeconds(p.expiresAt);}
function isRefundable(p){return p.status==='Pending'&&parseSeconds(p.ledgerTime)>=parseSeconds(p.expiresAt);}

export const createRealProviderQuota=()=>({providerHistory:[],xHistory:[],ipHistory:new Map()});
export function createRealPaymentService({config,adapter,directory,providerQuota=createRealProviderQuota(),now=Date.now,fetchImpl=fetch}) {
  if(!config||!adapter)throw new Error('Real Testnet candidate is not configured.');
  const sessions=new Map(),flows=new Map();
  const {providerHistory,xHistory,ipHistory}=providerQuota;
  const origin=config.appOrigin;
  const share=(sender,id)=>origin+'/'+(config.sharePath??'#real')+'/claim/'+sender+'/'+id;
  const commitmentFor=(platform,stableId,sender,id,realm)=>config.asset==='USDC'?
    usdcIdentity.usdcIdentityPaymentCommitment(config.identitySecret,config.escrowContract,platform,stableId,sender,id,realm):
    identityPaymentCommitment(config.identitySecret,platform,stableId,sender,id,realm);
  async function requireProvider(platform,{needsDirectory=false}={}) {
    if(!PROVIDERS.includes(platform))fail(400,'UNSUPPORTED_PROVIDER','Select a supported social identity provider.');
    const provider=config.providers[platform];
    if(!provider||!(await adapterReadiness(adapter)).canAttest)fail(503,'REAL_CLAIMS_UNAVAILABLE','Real identity payments require a verified Testnet deployment, configured provider, and matching attester credentials.');
    if(needsDirectory&&DIRECTORY_PROVIDERS.includes(platform)&&!directory)fail(503,'DIRECTORY_UNAVAILABLE','The verified recipient directory is unavailable; new enrollment and sending are paused.');
    return provider;
  }
  async function requireReadiness({attest=false}={}) {
    const r=await adapterReadiness(adapter);
    if(!r.canReadRefund||(attest&&!r.canAttest))fail(503,'TESTNET_UNAVAILABLE','The configured Stellar Testnet deployment is not currently verified for this action.');
  }

  function clean(t=now()) {
    while(providerHistory.length&&providerHistory[0]<=t-HOUR)providerHistory.shift();
    while(xHistory.length&&xHistory[0]<=t-HOUR)xHistory.shift();
    for(const [ip,history] of ipHistory){while(history.length&&history[0]<=t-HOUR)history.shift();if(!history.length)ipHistory.delete(ip);}
    for(const [state,f] of flows)if(f.expiresAt<=t||!sessions.has(f.sessionId))flows.delete(state);
    for(const [id,s] of sessions) {
      for(const [k,proof] of s.proofs)if(proof.expiresAt<=t)s.proofs.delete(k);
      for(const [k,r] of s.reviews)if(r.expiresAtMs<=t)s.reviews.delete(k);
      for(const [k,g] of s.claimEpoch)if(g.expiresAt<=t)s.claimEpoch.delete(k);
      if(s.recipientPreview?.expiresAt<=t)s.recipientPreview=null;
      if(t-s.lastSeen>24*HOUR)sessions.delete(id);
    }
  }
  function session(id) {
    clean();
    let s=sessions.get(id);
    if(!s) {
      if(sessions.size>=MAX_SESSIONS)fail(503,'REAL_TESTNET_BUSY','Too many temporary real-payment review sessions.');
      s={lastSeen:now(),reads:[],attempts:[],proofs:new Map(),reviews:new Map(),claimEpoch:new Map(),enrollments:new Map(),enrollEpoch:new Map()};sessions.set(id,s);
    }
    s.lastSeen=now();return s;
  }
  function rate(s) {
    const t=now();s.attempts=s.attempts.filter(x=>x>t-60_000);
    if(s.attempts.length>=8)fail(429,'RATE_LIMIT','Please wait before preparing another action.');
    s.attempts.push(t);
  }
  function readRate(s) {
    const t=now();s.reads=s.reads.filter(x=>x>t-60_000);
    if(s.reads.length>=30)fail(429,'RATE_LIMIT','Please wait before refreshing Testnet status.');
    s.reads.push(t);
  }
  function providerRate(s,ip,platform) {
    rate(s);
    const t=now();clean(t);
    const history=ipHistory.get(ip)??[];
    if(providerHistory.length>=32||history.length>=12)fail(429,'PROVIDER_QUOTA','Identity provider request quota reached for the private preview.');
    if(platform==='x'&&xHistory.length>=8)fail(429,'PROVIDER_QUOTA','Metered X provider request quota reached.');
    if(platform==='x')xHistory.push(t);
    providerHistory.push(t);history.push(t);ipHistory.set(ip,history);
  }
  async function payment(sender,id) {
    keyFor(sender,id);
    await requireReadiness();
    try {
      const p=await adapter.getPayment({sender,paymentId:id});
      if(!p)fail(404,'PAYMENT_NOT_FOUND','This payment does not exist on the configured Testnet escrow.');
      return verifyPaymentShape(p,config,sender,id);
    }catch(e){if(e instanceof ApiError)throw e;fail(502,'TESTNET_READ_FAILED','The payment could not be verified on Stellar Testnet.');}
  }
  function publicPayment(p) {
    return {sender:p.sender,paymentId:p.paymentId,amount:formatRealAmount(p.amountUnits),amountUnits:p.amountUnits,asset:config.assetLabel??'native test XLM',assetContract:p.assetContract,attesterContract:config.attesterContract,
      ...(config.assetIssuer?{assetIssuer:config.assetIssuer}:{}),network:'Stellar Testnet',status:p.status,recipient:p.recipient??null,escrowContract:p.escrowContract,
      expiresAt:p.expiresAt,ledgerTime:p.ledgerTime,claimable:isClaimable(p),refundable:isRefundable(p),shareUrl:share(p.sender,p.paymentId)};
  }
  function makeReview(s,prepared,expected,publicExtra={}) {
    if(!prepared||prepared.action!==expected.action||prepared.source!==expected.source||
        prepared.sender!==expected.sender||prepared.paymentId!==expected.paymentId||prepared.networkPassphrase!==NETWORK||
        prepared.escrowContract!==config.escrowContract||prepared.tokenContract!==config.assetContract||prepared.identityAttester!==config.attesterContract||
        prepared.amountUnits!==expected.amountUnits||prepared.expiresAt!==expected.paymentExpiresAt||
        (expected.commitment!==undefined&&!matchCommitment(prepared.identityCommitment,expected.commitment))||
        (expected.recipient!==undefined&&prepared.recipient!==expected.recipient)||
        typeof prepared.unsignedEnvelopeXdr!=='string'||prepared.unsignedEnvelopeXdr.length>32000||
        !/^[a-f0-9]{64}$/.test(prepared.transactionHash??'')||!/^[1-9][0-9]*$/.test(String(prepared.feeStroops))) {
      fail(502,'UNSAFE_PREVIEW','Prepared Testnet transaction does not match the reviewed payment.');
    }
    if(s.reviews.size>=10)fail(429,'TOO_MANY_REVIEWS','Finish or expire an existing review first.');
    const expiresAtMs=Math.min(now()+REVIEW_LIFE,Number(parseSeconds(prepared.envelopeExpiresAt))*1000,expected.proofExpiresAt??Infinity);
    if(expiresAtMs<=now())fail(409,'REVIEW_EXPIRED','Prepared transaction expired before review.');
    const id=opaque();
    const r={id,action:expected.action,source:expected.source,sender:expected.sender,paymentId:expected.paymentId,...(expected.directoryCheck?{directoryCheck:expected.directoryCheck}:{}),
      unsignedEnvelopeXdr:prepared.unsignedEnvelopeXdr,transactionHash:prepared.transactionHash,expiresAtMs};
    s.reviews.set(id,r);
    return {review:{id,action:r.action,source:r.source,sender:r.sender,paymentId:r.paymentId,
      unsignedEnvelopeXdr:r.unsignedEnvelopeXdr,transactionHash:r.transactionHash,feeStroops:String(prepared.feeStroops),
      expiresAt:iso(expiresAtMs),network:'Stellar Testnet',networkPassphrase:NETWORK,asset:config.assetLabel??'native test XLM',assetContract:config.assetContract,attesterContract:config.attesterContract,
      ...(config.assetIssuer?{assetIssuer:config.assetIssuer}:{}),shareUrl:share(r.sender,r.paymentId),escrowContract:config.escrowContract,...publicExtra}};
  }
  async function resolveIdentity(platform,handle,provider) {
    if(platform==='github'&&provider.publicReadTokenInvalid)fail(503,'GITHUB_PUBLIC_READ_CONFIG_INVALID','GitHub public-read credentials are not validly configured.');
    return platform==='github'?resolveGithubHandle(handle,{fetchImpl,publicReadToken:provider.publicReadToken}):
      platform==='x'?resolveXHandle(handle,provider,{fetchImpl}):directory.resolveVerifiedHandle(platform,handle);
  }
  const previewFingerprint=(identity,provider)=>createHmac('sha256',Buffer.from(config.identitySecret,'hex')).update(JSON.stringify([
    'tagnym-recipient-preview-v1',config.assetContract,config.escrowContract,identity.platform,identity.stableId,provider.clientId??null
  ])).digest('hex');
  async function previewRecipient(sessionId,ip,body) {
    requireBody(body,['platform','handle']);
    const provider=await requireProvider(body.platform,{needsDirectory:true});
    const s=session(sessionId);providerRate(s,ip,body.platform);
    const generation=opaque();s.recipientPreview=null;s.previewEpoch=generation;
    const identity=await resolveIdentity(body.platform,body.handle,provider);
    if(s.previewEpoch!==generation)fail(409,'RECIPIENT_PREVIEW_REPLACED','A newer recipient lookup replaced this preview.');
    const expiresAt=Math.min(now()+RECIPIENT_PREVIEW_LIFE,identity.expiresAt??Infinity);
    if(expiresAt<=now())fail(409,'RECIPIENT_PREVIEW_EXPIRED','Recipient verification expired. Check the recipient again.');
    const profile=recipientProfile(identity),id=opaque();
    s.recipientPreview={id,expiresAt,platform:identity.platform,handle:identity.handle,generation,fingerprint:previewFingerprint(identity,provider)};
    return {recipientPreviewId:id,expiresAt:iso(expiresAt),recipientProfile:profile};
  }
  async function openReview(sessionId,ip,body) {
    const withPreview=Object.hasOwn(body??{},'recipientPreviewId');
    requireBody(body,['platform','handle','sender','amount',...(withPreview?['recipientPreviewId']:[])]);
    const provider=await requireProvider(body.platform,{needsDirectory:true});
    const s=session(sessionId);
    const sender=gAddress(body.sender),units=parseRealAmount(body.amount,config.asset);
    let preview;
    if(withPreview){
      preview=s.recipientPreview;
      if(typeof body.recipientPreviewId!=='string'||!preview||preview.id!==body.recipientPreviewId||preview.platform!==body.platform||preview.expiresAt<=now())
        fail(409,'RECIPIENT_PREVIEW_EXPIRED','Check the recipient again before creating a payment review.');
      s.recipientPreview=null; // one-use, even if re-resolution fails
    }
    providerRate(s,ip,body.platform);
    const identity=await resolveIdentity(body.platform,body.handle,provider);
    if(preview&&(s.previewEpoch!==preview.generation||preview.expiresAt<=now()||preview.handle!==identity.handle||!matchCommitment(preview.fingerprint,previewFingerprint(identity,provider))))
      fail(409,'RECIPIENT_CHANGED','The recipient account changed after preview. Check and confirm the recipient again before signing.');
    const id=randomBytes(32).toString('hex');
    const commitment=commitmentFor(body.platform,identity.stableId,sender,id,provider.clientId);
    // Seven days from current time; the immutable contract independently
    // validates expiry bounds against actual ledger time.
    const expiresAt=String(Math.floor(now()/1000)+PAYMENT_LIFE);
    const expected={source:sender,sender,paymentId:id,action:'open',amountUnits:units.toString(),paymentExpiresAt:expiresAt,commitment,...(DIRECTORY_PROVIDERS.includes(body.platform)?{proofExpiresAt:identity.expiresAt,directoryCheck:{platform:body.platform,handle:identity.handle,commitment}}:{})};
    let prepared;
    try {prepared=await adapter.prepareOpen({source:sender,sender,paymentId:id,commitment,amountUnits:units.toString(),expiresAt});}
    catch(e) {if(e instanceof ApiError)throw e;fail(502,'TESTNET_PREPARE_FAILED','Could not prepare a valid Testnet payment. Check the funding balance and network.');}
    if(preview&&(s.previewEpoch!==preview.generation||preview.expiresAt<=now()))fail(409,'RECIPIENT_PREVIEW_REPLACED','Check the recipient again before creating a payment review.');
    return makeReview(s,prepared,expected,{
      recipientHandle:identity.handle,recipientProfile:recipientProfile(identity),platform:body.platform,amount:formatRealAmount(units),amountUnits:units.toString(),paymentExpiresAt:expiresAt,
      ...(DIRECTORY_PROVIDERS.includes(body.platform)?{recipientVerifiedAt:iso(identity.verifiedAt),recipientVerificationExpiresAt:iso(identity.expiresAt)}:{}),
      note:DIRECTORY_PROVIDERS.includes(body.platform)?'Recipient recently enrolled this username. This is not a live username lookup. Review the exact account and amount; your wallet must sign.':'Public account resolved to stable identity. Review this exact handle and amount; your wallet must sign before sending.'});
  }
  async function getPayment(sessionId,sender,id) {
    // A GET uses only public Testnet data, not a user wallet or social identity.
    const s=session(sessionId);readRate(s);
    return {payment:publicPayment(await payment(sender,id))};
  }
  async function claimStart(sessionId,ip,body) {
    requireBody(body,['sender','paymentId','wallet',...(Object.hasOwn(body??{},'platform')?['platform']:[]),...(Object.hasOwn(body??{},'method')?['method']:[])]);
    const platform=body.platform??'github',provider=await requireProvider(platform),method=body.method??(platform==='github'&&!provider.oauthEnabled?'gist':'oauth');
    if(!['oauth','gist'].includes(method)||(method==='gist'&&(platform!=='github'||!provider.gistEnabled))||
      (method==='oauth'&&platform==='github'&&!provider.oauthEnabled))fail(503,'VERIFICATION_METHOD_UNAVAILABLE','Choose an enabled account verification method.');
    const s=session(sessionId);providerRate(s,ip,platform);
    const {sender,paymentId:id,wallet}=body;
    const key=keyFor(sender,id);gAddress(wallet);
    const p=await payment(sender,id);
    if(!isClaimable(p))fail(409,'NOT_CLAIMABLE','This Testnet payment is no longer available to claim.');
    if(parseUnits(p.amountUnits)>MAX_AMOUNT)fail(409,'CLAIM_LIMIT','This payment exceeds the private attester claim cap; the sender can refund after expiry.');
    if(flows.size>=MAX_SESSIONS)fail(429,'PROVIDER_QUOTA','Too many pending account authorizations.');
    // Invalidate any existing claim proof/flows for the same session/payment
    // when a new account/wallet is explicitly chosen.
    s.proofs.delete(key);
    for(const [reviewId,r] of s.reviews)if(r.action==='claim'&&r.sender===sender&&r.paymentId===id)s.reviews.delete(reviewId);
    const generation={id:opaque(),expiresAt:now()+SESSION_PROOF_LIFE};s.claimEpoch.set(key,generation);
    for(const [state,f] of flows)if(f.sessionId===sessionId&&f.sender===sender&&f.paymentId===id)flows.delete(state);
    const flow=method==='gist'?{platform,method,sessionId,sender,paymentId:id,wallet,state:opaque(),issuedAt:now(),expiresAt:now()+SESSION_PROOF_LIFE,
      challengeContent:'Tagnym ownership verification: '+opaque()}:authorizationFactories[platform](provider,{sessionId,sender,paymentId:id,wallet},now());
    flow.snapshot=chainSnapshot(p);flow.generation=generation;flows.set(flow.state,flow);
    return method==='gist'?{method:'gist',challenge:{filename:GIST_FILENAME,content:flow.challengeContent,expiresAt:iso(flow.expiresAt)},expiresAt:iso(flow.expiresAt)}:
      {method:'oauth',authorizationUrl:flow.authorizationUrl,expiresAt:iso(flow.expiresAt)};
  }
  async function callback(sessionId,ip,{state,code,error,platform='github'}) {
    const provider=await requireProvider(platform);
    const s=session(sessionId),flow=flows.get(state);
    if(!flow||flow.method==='gist'||flow.platform!==platform||flow.sessionId!==sessionId||flow.expiresAt<=now())fail(403,'INVALID_OAUTH_STATE','Account authorization expired or does not match this browser session.');
    flows.delete(state);
    if(error)fail(400,'OAUTH_CANCELLED','Account authorization was not approved.');
    providerRate(s,ip,platform);
    const identity=await exchangeFactories[platform](provider,flow,code,{fetchImpl,now});
    if(flow.purpose==='enroll'){
      await requireProvider(platform,{needsDirectory:true});
      if(flow.expiresAt<=now()||s.enrollEpoch.get(platform)!==flow.generation)fail(403,'INVALID_OAUTH_STATE','Enrollment authorization was replaced or expired.');
      const result=await directory.registerVerifiedIdentity(identity);
      if(s.enrollEpoch.get(platform)!==flow.generation)fail(403,'INVALID_OAUTH_STATE','Enrollment authorization was replaced.');
      s.enrollments.set(platform,result);
      return {redirect:origin+'/'+(config.sharePath??'#real')+'/enroll/'+platform,verified:true};
    }
    return finishClaimVerification(s,flow,identity,provider);
  }
  async function verifyGist(sessionId,ip,body){
    requireBody(body,['sender','paymentId','gistId']);const provider=await requireProvider('github');
    if(!provider.gistEnabled)fail(503,'VERIFICATION_METHOD_UNAVAILABLE','GitHub gist verification is not enabled.');
    const s=session(sessionId),key=keyFor(body.sender,body.paymentId);
    const found=[...flows.values()].find(f=>f.method==='gist'&&f.sessionId===sessionId&&f.sender===body.sender&&f.paymentId===body.paymentId&&f.generation===s.claimEpoch.get(key));
    if(!found||found.expiresAt<=now())fail(403,'INVALID_GIST_CHALLENGE','Restart GitHub gist verification.');
    flows.delete(found.state);providerRate(s,ip,'github');
    const identity=await verifyGithubGist(found,body.gistId,{fetchImpl,now,publicReadToken:provider.publicReadToken});
    await finishClaimVerification(s,found,identity,provider);
    return claimStatus(sessionId,body.sender,body.paymentId);
  }
  async function finishClaimVerification(s,flow,identity,provider) {
    const platform=flow.platform,key=keyFor(flow.sender,flow.paymentId);
    if(flow.expiresAt<=now()||s.claimEpoch.get(key)!==flow.generation)fail(403,'INVALID_OAUTH_STATE','Account authorization expired or was replaced.');
    const p=await payment(flow.sender,flow.paymentId);
    if(s.claimEpoch.get(key)!==flow.generation)fail(403,'INVALID_OAUTH_STATE','Account authorization was replaced.');
    if(!samePayment(flow.snapshot,p)||!isClaimable(p))fail(409,'NOT_CLAIMABLE','The payment changed or expired during authorization.');
    if(!matchCommitment(p.commitment,commitmentFor(platform,identity.stableId,flow.sender,flow.paymentId,provider.clientId))) {
      fail(403,'WRONG_'+platform.toUpperCase()+'_IDENTITY','This account is not the verified account for the payment.');
    }
    // Raw provider account ID need not remain in the session after commitment matching.
    const expiresAt=Math.min(now()+SESSION_PROOF_LIFE,Number(parseSeconds(p.expiresAt))*1000);
    if(expiresAt<=now())fail(409,'NOT_CLAIMABLE','Payment or verification expired.');
    const nonce=opaque(),snapshot=chainSnapshot(p);
    const message=sep53Message({...snapshot,assetLabel:config.assetLabel,wallet:flow.wallet,nonce,proofExpiresAt:expiresAt});
    s.proofs.set(keyFor(flow.sender,flow.paymentId),{
      snapshot,platform,method:flow.method??'oauth',handle:identity.handle,identityProfile:recipientProfile(identity),wallet:flow.wallet,expiresAt,nonce,message,walletVerified:false,challengeUsed:false,reviewIssued:false
    });
    return {redirect:share(flow.sender,flow.paymentId),verified:true};
  }
  async function enrollStatus(sessionId,platform) {
    if(!DIRECTORY_PROVIDERS.includes(platform))fail(400,'UNSUPPORTED_PROVIDER','Use a directory-enabled provider.');
    await requireProvider(platform,{needsDirectory:true});
    const s=session(sessionId),record=s.enrollments.get(platform);
    return record&&record.expiresAt>now()?{verified:true,platform,handle:record.handle,expiresAt:iso(record.expiresAt)}:{verified:false,platform};
  }
  async function enrollStart(sessionId,ip,body) {
    requireBody(body,['platform','consent']);
    if(!DIRECTORY_PROVIDERS.includes(body.platform)||body.consent!==true)fail(400,'ENROLLMENT_CONSENT_REQUIRED','Select Telegram or TikTok and consent to storing a recent verified username mapping.');
    const platform=body.platform,provider=await requireProvider(platform,{needsDirectory:true}),s=session(sessionId);providerRate(s,ip,platform);
    if(flows.size>=MAX_SESSIONS)fail(429,'PROVIDER_QUOTA','Too many pending authorizations.');
    s.enrollments.delete(platform);
    for(const [state,f] of flows)if(f.sessionId===sessionId&&f.purpose==='enroll'&&f.platform===platform)flows.delete(state);
    const generation=opaque();s.enrollEpoch.set(platform,generation);
    const flow=authorizationFactories[platform](provider,{sessionId,purpose:'enroll'},now());
    flow.generation=generation;flows.set(flow.state,flow);
    return {authorizationUrl:flow.authorizationUrl,expiresAt:iso(flow.expiresAt)};
  }
  function claimStatus(sessionId,sender,id) {
    const s=session(sessionId),key=keyFor(sender,id),proof=s.proofs.get(key);
    if(!proof)return {oauthVerified:false,identityVerified:false,walletVerified:false};
    return {oauthVerified:proof.method==='oauth',identityVerified:true,method:proof.method,platform:proof.platform,handle:proof.handle,identityProfile:proof.identityProfile,wallet:proof.wallet,walletVerified:proof.walletVerified,
      expiresAt:iso(proof.expiresAt),reviewIssued:proof.reviewIssued,
      ...(!proof.walletVerified&&!proof.challengeUsed?{challenge:{message:proof.message,expiresAt:iso(proof.expiresAt),standard:'SEP-53',network:'Stellar Testnet'}}:{})};
  }
  async function walletProof(sessionId,body) {
    requireBody(body,['sender','paymentId','signature']);
    const s=session(sessionId);rate(s);
    const key=keyFor(body.sender,body.paymentId),proof=s.proofs.get(key);
    if(!proof||proof.challengeUsed||proof.expiresAt<=now())fail(403,'INVALID_WALLET_CHALLENGE','Reverify the social account before proving wallet ownership.');
    await requireProvider(proof.platform);
    proof.challengeUsed=true;
    if(!verifySep53(proof.wallet,proof.message,body.signature))fail(403,'WRONG_WALLET_SIGNATURE','The SEP-53 signature is invalid for the selected wallet and payment.');
    const p=await payment(body.sender,body.paymentId);
    if(s.proofs.get(key)!==proof||!samePayment(proof.snapshot,p)||!isClaimable(p)||proof.expiresAt<=now())fail(409,'NOT_CLAIMABLE','The payment changed or expired during wallet verification.');
    proof.walletVerified=true;
    return claimStatus(sessionId,body.sender,body.paymentId);
  }
  async function claimReview(sessionId,body) {
    requireBody(body,['sender','paymentId']);
    const s=session(sessionId);rate(s);
    const key=keyFor(body.sender,body.paymentId),proof=s.proofs.get(key);
    if(!proof||!proof.walletVerified||proof.reviewIssued||proof.expiresAt<=now())fail(403,'CLAIM_VERIFICATION_REQUIRED','Reverify the social account and selected wallet before claiming.');
    await requireProvider(proof.platform);
    proof.reviewIssued=true;
    const p=await payment(body.sender,body.paymentId);
    if(s.proofs.get(key)!==proof||!samePayment(proof.snapshot,p)||!isClaimable(p)||proof.expiresAt<=now())fail(409,'NOT_CLAIMABLE','This payment is no longer claimable.');
    if(parseUnits(p.amountUnits)>MAX_AMOUNT)fail(409,'CLAIM_LIMIT','This payment exceeds the private attester claim cap; the sender can refund after expiry.');
    const expected={action:'claim',source:proof.wallet,sender:p.sender,paymentId:p.paymentId,amountUnits:p.amountUnits,paymentExpiresAt:p.expiresAt,commitment:proof.snapshot.commitment,recipient:proof.wallet,proofExpiresAt:proof.expiresAt};
    let prepared;
    try{prepared=await adapter.prepareClaim({source:proof.wallet,sender:p.sender,paymentId:p.paymentId,
      commitment:proof.snapshot.commitment,recipient:proof.wallet});}
    catch(e){if(e instanceof ApiError)throw e;fail(502,'TESTNET_PREPARE_FAILED','Could not prepare the reviewed Testnet claim. Check wallet funding and network.');}
    if(s.proofs.get(key)!==proof||proof.expiresAt<=now())fail(403,'CLAIM_VERIFICATION_REQUIRED','Identity and wallet verification expired or were replaced during preparation.');
    return makeReview(s,prepared,expected,{recipient:proof.wallet,recipientHandle:proof.handle,platform:proof.platform,
      amount:formatRealAmount(p.amountUnits),amountUnits:p.amountUnits,paymentExpiresAt:p.expiresAt,
      note:'Social account and selected wallet proof were verified. The exact claim requires your separate wallet transaction signature.'});
  }
  async function refundReview(sessionId,body) {
    requireBody(body,['sender','paymentId']);
    const s=session(sessionId);rate(s);
    const p=await payment(body.sender,body.paymentId);
    if(!isRefundable(p))fail(409,'NOT_REFUNDABLE','Only an expired, unclaimed Testnet payment can be refunded.');
    const expected={source:p.sender,sender:p.sender,paymentId:p.paymentId,action:'refund',amountUnits:p.amountUnits,paymentExpiresAt:p.expiresAt};
    let prepared;
    try{prepared=await adapter.prepareRefund({source:p.sender,sender:p.sender,paymentId:p.paymentId});}
    catch(e){if(e instanceof ApiError)throw e;fail(502,'TESTNET_PREPARE_FAILED','Could not prepare the reviewed Testnet refund.');}
    return makeReview(s,prepared,expected,{recipient:p.sender,amount:formatRealAmount(p.amountUnits),amountUnits:p.amountUnits,
      paymentExpiresAt:p.expiresAt,note:'Refund is available only to the original sender; your wallet must authorize the exact envelope.'});
  }
  async function submit(sessionId,body) {
    requireBody(body,['reviewId','signedEnvelopeXdr']);
    const s=session(sessionId);rate(s);
    if(typeof body.reviewId!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.reviewId)||
        typeof body.signedEnvelopeXdr!=='string'||body.signedEnvelopeXdr.length>32000||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(body.signedEnvelopeXdr))fail(400,'INVALID_SIGNED_ENVELOPE','Provide the signed envelope for the current review.');
    const r=s.reviews.get(body.reviewId);
    if(!r||r.expiresAtMs<=now())fail(403,'INVALID_REVIEW','Review expired or already used.');
    // A review can be consumed only once, even if submission fails or is ambiguous.
    s.reviews.delete(body.reviewId);
    await requireReadiness({attest:r.action!=='refund'});
    if(r.directoryCheck){
      const {platform,handle,commitment}=r.directoryCheck;
      const provider=await requireProvider(platform,{needsDirectory:true});
      const identity=await directory.resolveVerifiedHandle(platform,handle);
      if(!matchCommitment(commitment,commitmentFor(platform,identity.stableId,r.sender,r.paymentId,provider.clientId))||r.expiresAtMs<=now()) {
        fail(409,'RECIPIENT_CHANGED','The recent verified recipient mapping changed. Review a new payment before sending.');
      }
    }
    const out={paymentKey:{sender:r.sender,paymentId:r.paymentId},shareUrl:share(r.sender,r.paymentId),hash:r.transactionHash};
    try{
      const result=await adapter.submitReviewed({unsignedEnvelopeXdr:r.unsignedEnvelopeXdr,signedEnvelopeXdr:body.signedEnvelopeXdr,
        expectedSource:r.source});
      if(result?.hash!==r.transactionHash||!['SUCCESS','FAILED','PENDING','UNKNOWN','REJECTED','NOT_FOUND'].includes(result.status))throw new Error('Unexpected Testnet submission response');
      return {...out,status:result.status,...(result.ledger!==undefined?{ledger:result.ledger}:{})};
    }catch(e){
      // The USDC adapter's typed trustline prechecks occur before broadcast.
      // Other failures may be ambiguous and must retain exact expected hash.
      if(e instanceof ApiError&&['USDC_TRUSTLINE_REQUIRED','USDC_INSUFFICIENT_BALANCE','USDC_TRUSTLINE_CAPACITY','USDC_TRUSTLINE_UNAVAILABLE'].includes(e.code))throw e;
      // Don't rebroadcast or ask the caller to retry this same review. The
      // stable public transaction hash and chain payment key survive restarts.
      return {...out,status:'UNKNOWN',note:'The reviewed transaction could not be confirmed. Check its hash and on-chain payment status; do not repeat an uncertain submission.'};
    }
  }
  async function transaction(sessionId,hash) {
    const s=session(sessionId);readRate(s);
    if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))fail(400,'INVALID_TRANSACTION_HASH','Invalid Testnet transaction hash.');
    await requireReadiness();
    try{
      const r=await adapter.getTransaction(hash);
      if(r.hash!==hash||!['SUCCESS','FAILED','NOT_FOUND'].includes(r.status))throw new Error('Malformed Testnet receipt');
      return {hash,status:r.status,...(r.ledger!==undefined?{ledger:r.ledger}:{})};
    }catch{fail(502,'TESTNET_READ_FAILED','The transaction status could not be verified.');}
  }
  return {previewRecipient,openReview,getPayment,claimStart,callback,claimStatus,walletProof,claimReview,refundReview,submit,transaction,enrollStart,enrollStatus,verifyGist};
}
