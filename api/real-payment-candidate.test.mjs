import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { Keypair, Asset, Networks, StrKey } from '@stellar/stellar-sdk';
import { createRealPaymentCandidateServer } from './real-payment-candidate-server.mjs';
import { createRelayServer } from './server.mjs';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError } from './identity.mjs';
import { realProviderConfig, parseRealAmount } from './real-payment-service.mjs';
import { USDC_TESTNET_SAC,USDC_TESTNET_ISSUER,usdcIdentityPaymentCommitment } from './real-usdc-identity.mjs';
import { githubCommitment, identityPaymentCommitment, resolveGithubHandle, verifySep53, exchangeClaimOAuth } from './real-github-provider.mjs';

const sender=Keypair.random(),recipient=Keypair.random(),stranger=Keypair.random();
const ESCROW=StrKey.encodeContract(Buffer.alloc(32,1)),ATTESTER=StrKey.encodeContract(Buffer.alloc(32,2));
const ASSET=Asset.native().contractId(Networks.TESTNET),SECRET='ab'.repeat(32);
const TOKEN='local-candidate-credential-test-only-0123456789abcdef';
const AUTH='Basic '+Buffer.from('preview:'+TOKEN).toString('base64');
const CONFIG={
  HOST:'127.0.0.1',ENABLE_REAL_IDENTITY_TESTNET:'1',PREVIEW_ACCESS_TOKEN:TOKEN,
  REAL_TESTNET_APP_ORIGIN:'http://localhost:4174',
  REAL_GITHUB_REDIRECT_URI:'http://localhost:4174/api/real/github/callback',
  REAL_GITHUB_CLIENT_ID:'mock-gh-client-id',REAL_GITHUB_CLIENT_SECRET:'mock-gh-secret',
  REAL_IDENTITY_COMMITMENT_SECRET_HEX:SECRET,REAL_IDENTITY_ESCROW_CONTRACT:ESCROW,REAL_IDENTITY_ATTESTER_CONTRACT:ATTESTER
};
const X_CONFIG={...CONFIG,ENABLE_REAL_X_PROVIDER:'1',REAL_X_CLIENT_ID:'mock-x-client-id',
  REAL_X_CLIENT_SECRET:'mock-x-secret',REAL_X_APP_BEARER_TOKEN:'mock-x-app-token',
  REAL_X_REDIRECT_URI:'http://localhost:4174/api/real/x/callback'};
const X_ID='12345678901234567890';
const ROUTE='/api/real';
const key=(s,id)=>s+':'+id;
const signMessage=(wallet,message)=>Buffer.from(wallet.sign(createHash('sha256').update('Stellar Signed Message:\n').update(message).digest())).toString('base64');

function mockProvider(observations) {
  return async(url,opts)=>{
    observations.push({url,redirect:opts.redirect,body:opts.body?Object.fromEntries(opts.body):null,auth:opts.headers.Authorization});
    if(url==='https://api.github.com/users/alice')return new Response(JSON.stringify({id:111,login:'Alice',type:'User'}),{status:200});
    if(url==='https://api.github.com/users/renamed')return new Response(JSON.stringify({id:111,login:'renamed',type:'User'}),{status:200});
    if(url==='https://github.com/login/oauth/access_token') {
      return new Response(JSON.stringify({access_token:'mock-token-'+opts.body.get('code'),token_type:'bearer'}),{status:200});
    }
    if(url==='https://api.github.com/user') {
      const profile=opts.headers.Authorization.endsWith('wrong-id')?{id:999,login:'alice',type:'User'}:{id:111,login:'renamed',type:'User'};
      return new Response(JSON.stringify(profile),{status:200});
    }
    if(url==='https://api.x.com/2/users/by/username/alice') {
      assert.equal(opts.headers.Authorization,'Bearer mock-x-app-token');
      return new Response(JSON.stringify({data:{id:X_ID,username:'Alice'}}),{status:200});
    }
    if(url==='https://api.x.com/2/oauth2/token') {
      assert.equal(opts.headers.Authorization,'Basic '+Buffer.from('mock-x-client-id:mock-x-secret').toString('base64'));
      assert.equal(opts.body.get('grant_type'),'authorization_code');
      assert(opts.body.get('code_verifier'));
      return new Response(JSON.stringify({access_token:'mock-x-user-'+opts.body.get('code'),token_type:'bearer'}),{status:200});
    }
    if(url==='https://api.x.com/2/users/me') {
      const wrong=opts.headers.Authorization.endsWith('wrong-id');
      return new Response(JSON.stringify({data:{id:wrong?'111':X_ID,username:wrong?'alice':'renamed_x'}}),{status:200});
    }
    return new Response('{}',{status:404});
  };
}
function mockAdapter(clock,chain=new Map(),observations=[],canAttest=true,scope={asset:ASSET,escrow:ESCROW,attester:ATTESTER}) {
  const prepared=new Map(),transactions=new Map();
  function result(input,action,payment=input) {
    const hash=randomBytes(32).toString('hex'),xdr=Buffer.from(hash).toString('base64');
    const envelope={...input,action,hash};prepared.set(xdr,envelope);
    observations.push({action,...input,unsigned:xdr});
    return {source:input.source,sender:input.sender,paymentId:input.paymentId,action,networkPassphrase:Networks.TESTNET,
      escrowContract:scope.escrow,tokenContract:scope.asset,identityAttester:scope.attester,amountUnits:payment.amountUnits,expiresAt:payment.expiresAt,
      ...(input.commitment?{identityCommitment:input.commitment}:{}),...(input.recipient?{recipient:input.recipient}:{}),
      transactionHash:hash,feeStroops:'1000',envelopeExpiresAt:String(Math.floor(clock()/1000)+90),unsignedEnvelopeXdr:xdr};
  }
  return {
    canAttest,chain,observations,
    async readiness(){return {canReadRefund:true,canAttest};},
    async getPayment({sender,paymentId}){
      const p=chain.get(key(sender,paymentId));return p?{...p,ledgerTime:String(Math.floor(clock()/1000))}:null;
    },
    async prepareOpen(input){return result(input,'open');},
    async prepareClaim(input){return result(input,'claim',chain.get(key(input.sender,input.paymentId)));},
    async prepareRefund(input){return result(input,'refund',chain.get(key(input.sender,input.paymentId)));},
    async submitReviewed({unsignedEnvelopeXdr,signedEnvelopeXdr,expectedSource}){
      const r=prepared.get(unsignedEnvelopeXdr);
      assert(r,'Only server retained prepared XDR may reach adapter');
      assert.equal(expectedSource,r.source);
      observations.push({action:'submit',unsignedEnvelopeXdr,signedEnvelopeXdr,expectedSource});
      const k=key(r.sender,r.paymentId);
      if(r.action==='open')chain.set(k,{sender:r.sender,paymentId:r.paymentId,amountUnits:r.amountUnits,expiresAt:r.expiresAt,
        commitment:r.commitment,status:'Pending',recipient:null,assetContract:scope.asset,escrowContract:scope.escrow});
      else chain.set(k,{...chain.get(k),status:r.action==='claim'?'Claimed':'Refunded',recipient:r.action==='claim'?r.recipient:null});
      const receipt={hash:r.hash,status:'SUCCESS',ledger:101};transactions.set(r.hash,receipt);return receipt;
    },
    async getTransaction(hash){return transactions.get(hash)??{hash,status:'NOT_FOUND'};}
  };
}

async function start(t,{env=CONFIG,clock,adapter,fetchImpl,directoryFactory,usdcAdapter,usdcFetchImpl,mounted=false}={}) {
  const server=mounted?createRelayServer({env,realAdapter:adapter,realFetchImpl:fetchImpl,realDirectoryFactory:directoryFactory,realUsdcAdapter:usdcAdapter,realUsdcFetchImpl:usdcFetchImpl,now:clock}):await createRealPaymentCandidateServer({env,adapter,fetchImpl,directoryFactory,now:clock});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  const close=()=>new Promise(r=>server.close(r));
  t.after(close);
  function client(auth=AUTH) {
    let cookie='';
    return async(path,body,headers={})=>{
      const r=await fetch(base+path,{method:body===undefined?'GET':'POST',redirect:'manual',
        headers:{cookie,Accept:'application/json',...(auth?{Authorization:auth}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},
        ...(body===undefined?{}:{body:JSON.stringify(body)})});
      const set=r.headers.get('set-cookie');if(set)cookie=set.split(';')[0];
      return {status:r.status,body:await r.json(),headers:r.headers};
    };
  }
  return {client,close};
}
const begin=(c,p)=>c(ROUTE+'/claim/start',{sender:p.sender,paymentId:p.paymentId,wallet:recipient.publicKey()});
const stateFrom=r=>new URL(r.body.authorizationUrl).searchParams.get('state');
const callback=(c,state,code='correct-id')=>c(ROUTE+'/github/callback?state='+state+'&code='+code);
const proof=(c,p,signature)=>c(ROUTE+'/claim/wallet-proof',{sender:p.sender,paymentId:p.paymentId,signature});
const submit=(c,r)=>c(ROUTE+'/submit',{reviewId:r.id,signedEnvelopeXdr:Buffer.from('mock-wallet-signed-envelope').toString('base64')});
const claimStatus=(c,p)=>c(ROUTE+'/claim/status/'+p.sender+'/'+p.paymentId);
const read=(c,p)=>c(ROUTE+'/payment/'+p.sender+'/'+p.paymentId);
const open=(c)=>c(ROUTE+'/open/review',{platform:'github',handle:'@Alice',sender:sender.publicKey(),amount:'1.1234567'});

test('provider config is fail-closed while valid chain config preserves recovery',()=>{
  assert.equal(realProviderConfig({}),null);
  const good=realProviderConfig(CONFIG);
  assert.equal(good.providerConfigured,true);
  assert.equal(good.assetContract,ASSET);
  assert.equal(realProviderConfig({...CONFIG,REAL_GITHUB_REDIRECT_URI:'https://evil.example/api/real/github/callback'}).providerConfigured,false);
  assert.equal(realProviderConfig({...CONFIG,REAL_IDENTITY_COMMITMENT_SECRET_HEX:''}).providerConfigured,false);
  assert.equal(realProviderConfig({...CONFIG,REAL_TESTNET_APP_ORIGIN:'http://evil.example'}),null);
  assert.equal(realProviderConfig({...CONFIG,REAL_IDENTITY_ESCROW_CONTRACT:'not-contract'}),null);
});
test('strict GitHub public lookup, stable HMAC and exact amount conversion',async()=>{
  const calls=[],fetchImpl=mockProvider(calls);
  const result=await resolveGithubHandle('@Alice',{fetchImpl});
  assert.deepEqual(result,{platform:'github',stableId:'111',handle:'alice',publicProfile:{platform:'github',handle:'alice'}});
  assert.equal(calls[0].url,'https://api.github.com/users/alice');assert.equal(calls[0].redirect,'error');
  const id='01'.repeat(32),addr=sender.publicKey();
  assert.equal(githubCommitment(SECRET,'111',addr,id),githubCommitment(SECRET,'111',addr,id));
  assert.notEqual(githubCommitment(SECRET,'111',addr,id),githubCommitment(SECRET,'999',addr,id));
  assert.notEqual(githubCommitment(SECRET,'111',addr,id),githubCommitment(SECRET,'111',recipient.publicKey(),id));
  assert.notEqual(githubCommitment(SECRET,'111',addr,id),githubCommitment(SECRET,'111',addr,'02'.repeat(32)));
  assert.notEqual(githubCommitment(SECRET,'111',addr,id),identityPaymentCommitment(SECRET,'x','111',addr,id));
  assert.equal(parseRealAmount('1.1234567'),11234567n);
  for(const x of ['0','-1','26','1.00000001','1e0',1])assert.throws(()=>parseRealAmount(x));
  await assert.rejects(resolveGithubHandle('missing',{fetchImpl}),{code:'GITHUB_ACCOUNT_NOT_FOUND'});
  await assert.rejects(resolveGithubHandle('alice/malicious',{fetchImpl}),{code:'INVALID_HANDLE'});
  assert.equal(calls.length,2);
});
test('SEP-53 proof uses official prefix+SHA256, accepts official public test vector only for exact message',()=>{
  const address='GBXFXNDLV4LSWA4VB7YIL5GBD7BVNR22SGBTDKMO2SBZZHDXSKZYCP7L';
  const signature='fO5dbYhXUhBMhe6kId/cuVq/AfEnHRHEvsP8vXh03M1uLpi5e46yO2Q8rEBzu3feXQewcQE5GArp88u6ePK6BA==';
  assert.equal(verifySep53(address,'Hello, World!',signature),true);
  assert.equal(verifySep53(address,'Hello, world!',signature),false);
  assert.equal(verifySep53(recipient.publicKey(),'Hello, World!',signature),false);
  assert.equal(verifySep53(recipient.publicKey(),'proof',signMessage(recipient,'proof')),true);
  assert.equal(verifySep53(recipient.publicKey(),'proof',Buffer.from(recipient.sign(Buffer.from('proof'))).toString('base64')),false);
});
test('private candidate gate and actual stable-ID open review, no mutation until one-time submit',async t=>{
  let time=Date.UTC(2026,11,28,23);const clock=()=>time;
  const adapter=mockAdapter(clock),providerCalls=[];
  const {client}=await start(t,{clock,adapter,fetchImpl:mockProvider(providerCalls)});
  const rejected=client('Basic '+Buffer.from('preview:wrong-password').toString('base64'));
  assert.equal((await rejected(ROUTE+'/status')).status,401);
  const a=client(),b=client();
  const status=await a(ROUTE+'/status');assert.equal(status.body.enabled,true);assert.equal(status.body.canReadRefund,true);
  const r=await open(a);assert.equal(r.status,200);const review=r.body.review;
  assert.equal(review.amount,'1.1234567');assert.equal(review.recipientHandle,'alice');
  assert.equal(review.shareUrl,'http://localhost:4174/#real/claim/'+sender.publicKey()+'/'+review.paymentId);
  assert.equal(adapter.chain.size,0);
  assert.equal(adapter.observations[0].commitment,githubCommitment(SECRET,'111',sender.publicKey(),review.paymentId));
  assert.equal(Object.hasOwn(review,'identityCommitment'),false);
  assert.equal((await submit(b,review)).status,403);
  assert.equal((await a(ROUTE+'/submit',{reviewId:review.id,signedEnvelopeXdr:'AAAA',unsignedEnvelopeXdr:'other'})).status,400);
  const done=await submit(a,review);assert.equal(done.status,202);assert.equal(done.body.status,'SUCCESS');
  assert.equal((await submit(a,review)).status,403);
  const p=(await read(b,review)).body.payment;assert.equal(p.status,'Pending');assert.equal(p.claimable,true);
  assert.equal(Object.hasOwn(p,'commitment'),false);assert.equal(Object.hasOwn(p,'recipientHandle'),false);
});
test('real share URL recovers chain payment after server restart; renamed correct GitHub ID + wallet proof claim, no stored user key',async t=>{
  let time=Date.UTC(2026,11,28,23);const clock=()=>time,chain=new Map();
  const first=mockAdapter(clock,chain),providerCalls=[];
  const old=await start(t,{clock,adapter:first,fetchImpl:mockProvider(providerCalls)});const a=old.client();
  const opened=(await open(a)).body.review;await submit(a,opened);
  await old.close();
  const freshAdapter=mockAdapter(clock,chain);
  const fresh=await start(t,{clock,adapter:freshAdapter,fetchImpl:mockProvider(providerCalls)});const b=fresh.client(),other=fresh.client();
  const p=(await read(b,opened)).body.payment;
  assert.equal(p.status,'Pending');assert.equal(p.shareUrl,opened.shareUrl);
  const initiated=await begin(b,p);assert.equal(initiated.status,200);
  const state=stateFrom(initiated);
  assert.equal(new URL(initiated.body.authorizationUrl).searchParams.get('code_challenge_method'),'S256');
  assert.equal((await callback(other,state)).status,403);
  const verified=await callback(b,state);assert.equal(verified.status,200);assert.equal(verified.body.redirect,opened.shareUrl);
  assert.equal((await callback(b,state)).status,403);
  const v=await claimStatus(b,p);assert.equal(v.body.oauthVerified,true);assert.equal(v.body.handle,'renamed');
  assert.equal(v.body.wallet,recipient.publicKey());assert.equal(v.body.walletVerified,false);
  assert.equal((await b(ROUTE+'/claim/review',{sender:p.sender,paymentId:p.paymentId})).status,403);
  assert.equal((await proof(other,p,signMessage(recipient,v.body.challenge.message))).status,403);
  const owned=await proof(b,p,signMessage(recipient,v.body.challenge.message));
  assert.equal(owned.body.walletVerified,true);
  const reviewed=await b(ROUTE+'/claim/review',{sender:p.sender,paymentId:p.paymentId});
  assert.equal(reviewed.status,200);
  assert.equal(freshAdapter.observations[0].commitment,githubCommitment(SECRET,'111',sender.publicKey(),opened.paymentId));
  assert.equal(freshAdapter.observations[0].recipient,recipient.publicKey());
  assert.equal(freshAdapter.observations[0].source,recipient.publicKey());
  const submitted=await submit(b,reviewed.body.review);assert.equal(submitted.body.status,'SUCCESS');
  const claimed=(await read(other,p)).body.payment;
  assert.equal(claimed.status,'Claimed');assert.equal(claimed.recipient,recipient.publicKey());
  assert.equal(claimed.refundable,false);
  assert.equal(providerCalls.filter(x=>x.url==='https://github.com/login/oauth/access_token').length,1);
  assert(providerCalls.find(x=>x.url.includes('access_token')).body.code_verifier);
});
test('recycled exact same username with wrong stable ID fails, correct provider but wrong wallet signature fails closed',async t=>{
  let time=Date.UTC(2026,11,28,23);const clock=()=>time,adapter=mockAdapter(clock);
  const {client}=await start(t,{clock,adapter,fetchImpl:mockProvider([])});
  const a=client();const opened=(await open(a)).body.review;await submit(a,opened);
  const recycled=client();const f=await begin(recycled,opened);
  assert.equal((await callback(recycled,stateFrom(f),'wrong-id')).body.error.code,'WRONG_GITHUB_IDENTITY');
  assert.equal((await claimStatus(recycled,opened)).body.oauthVerified,false);
  const legit=client();const g=await begin(legit,opened);await callback(legit,stateFrom(g));
  const v=await claimStatus(legit,opened);
  assert.equal((await proof(legit,opened,signMessage(stranger,v.body.challenge.message))).status,403);
  assert.equal((await proof(legit,opened,signMessage(recipient,v.body.challenge.message))).status,403);
  assert.equal((await legit(ROUTE+'/claim/review',{sender:opened.sender,paymentId:opened.paymentId})).status,403);
  assert.equal(adapter.observations.filter(x=>x.action==='claim').length,0);
});
test('sender can recover expired chain payment without OAuth/attester key; early refund and stale claim denied',async t=>{
  let time=Date.UTC(2026,11,28,23);const clock=()=>time,chain=new Map(),adapter=mockAdapter(clock,chain);
  const old=await start(t,{clock,adapter,fetchImpl:mockProvider([])});const a=old.client();
  const p=(await open(a)).body.review;await submit(a,p);
  assert.equal((await a(ROUTE+'/refund/review',{sender:p.sender,paymentId:p.paymentId})).status,409);
  time+=8*24*60*60_000;
  await old.close();
  const noProvider={...CONFIG,REAL_GITHUB_CLIENT_SECRET:'',REAL_IDENTITY_COMMITMENT_SECRET_HEX:''};
  const recovery=await start(t,{clock,adapter:mockAdapter(clock,chain,[],false),env:noProvider});
  const b=recovery.client();
  const status=await b(ROUTE+'/status');assert.equal(status.body.enabled,false);assert.equal(status.body.canReadRefund,true);
  assert.equal((await open(b)).status,503);
  assert.equal((await read(b,p)).body.payment.refundable,true);
  assert.equal((await begin(b,p)).status,503);
  const r=await b(ROUTE+'/refund/review',{sender:p.sender,paymentId:p.paymentId});assert.equal(r.status,200);
  assert.equal(r.body.review.recipient,p.sender);
  assert.equal((await submit(b,r.body.review)).body.status,'SUCCESS');
  assert.equal((await read(b,p)).body.payment.status,'Refunded');
});
test('stale review, changed amount from adapter, ambiguous submission and extra inputs fail safely',async t=>{
  let time=Date.UTC(2026,11,28,23);const clock=()=>time,adapter=mockAdapter(clock);
  const {client}=await start(t,{clock,adapter,fetchImpl:mockProvider([])});
  const a=client(),r=(await open(a)).body.review;
  time+=90_000;
  assert.equal((await submit(a,r)).status,403);
  const original=adapter.prepareOpen;
  adapter.prepareOpen=async input=>({...await original(input),amountUnits:'99'});
  assert.equal((await open(a)).body.error.code,'UNSAFE_PREVIEW');
  adapter.prepareOpen=original;
  const b=client(),next=(await open(b)).body.review;
  adapter.submitReviewed=async()=>{throw new Error('mock submission transport uncertainty');};
  const unknown=await submit(b,next);assert.equal(unknown.body.status,'UNKNOWN');assert.equal(unknown.body.hash,next.transactionHash);
  assert.equal((await submit(b,next)).status,403);
  assert.equal((await b(ROUTE+'/open/review',{platform:'github',handle:'alice',sender:sender.publicKey(),amount:'1',seed:'secret'})).status,400);
});

test('X requires explicit metered-provider opt-in and official credentials',()=>{
  assert.equal(realProviderConfig({...X_CONFIG,ENABLE_REAL_X_PROVIDER:'0'}).providers.x,null);
  assert.equal(realProviderConfig({...X_CONFIG,REAL_X_APP_BEARER_TOKEN:''}).providers.x,null);
  assert.equal(realProviderConfig({...X_CONFIG,REAL_X_REDIRECT_URI:CONFIG.REAL_GITHUB_REDIRECT_URI}).providers.x,null);
  assert.equal(realProviderConfig(X_CONFIG).providers.x.clientId,'mock-x-client-id');
});
test('X private OAuth candidate verifies exact immutable string ID, rejects cross-provider callback and wrong identity, permits renamed account',async t=>{
  let time=Date.UTC(2026,11,28,23);const clock=()=>time,adapter=mockAdapter(clock),calls=[];
  const {client}=await start(t,{clock,adapter,env:X_CONFIG,fetchImpl:mockProvider(calls)});
  const a=client(),b=client(),wrong=client();
  assert.deepEqual((await a(ROUTE+'/status')).body.supportedProviders,['github','x']);
  const r=await a(ROUTE+'/open/review',{platform:'x',handle:'@Alice',sender:sender.publicKey(),amount:'1'});
  assert.equal(r.status,200);const p=r.body.review;assert.equal(p.platform,'x');
  assert.equal(adapter.observations[0].commitment,identityPaymentCommitment(SECRET,'x',X_ID,p.sender,p.paymentId));
  await submit(a,p);
  const xBegin=c=>c(ROUTE+'/claim/start',{platform:'x',sender:p.sender,paymentId:p.paymentId,wallet:recipient.publicKey()});
  const xCallback=(c,state,code='correct-id')=>c(ROUTE+'/x/callback?state='+state+'&code='+code);
  const bad=await xBegin(wrong);assert.equal((await xCallback(wrong,stateFrom(bad),'wrong-id')).body.error.code,'WRONG_X_IDENTITY');
  const started=await xBegin(b);assert.equal(started.status,200);
  const state=stateFrom(started);const url=new URL(started.body.authorizationUrl);
  assert.equal(url.origin,'https://x.com');assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  assert.equal(url.searchParams.get('scope'),'tweet.read users.read');
  assert.equal((await callback(b,state)).status,403);
  assert.equal((await xCallback(b,state)).status,200);
  const v=await claimStatus(b,p);
  assert.equal(v.body.platform,'x');assert.equal(v.body.handle,'renamed_x');
  assert.equal((await proof(b,p,signMessage(recipient,v.body.challenge.message))).body.walletVerified,true);
  const review=await b(ROUTE+'/claim/review',{sender:p.sender,paymentId:p.paymentId});
  assert.equal(review.status,200);assert.equal(review.body.review.platform,'x');
  assert.equal((await submit(b,review.body.review)).body.status,'SUCCESS');
  assert.equal((await read(a,p)).body.payment.status,'Claimed');
  assert.equal(calls.filter(c=>c.url==='https://api.x.com/2/oauth2/token').length,2);
});
test('new claim start invalidates an OAuth callback racing in the same browser session',async t=>{
  let time=Date.UTC(2026,11,28,23);const clock=()=>time,adapter=mockAdapter(clock);
  let resume,entered;const waiting=new Promise(r=>{entered=r;});const gate=new Promise(r=>{resume=r;});
  const inner=mockProvider([]);
  const fetchImpl=async(url,opts)=>{
    if(url==='https://github.com/login/oauth/access_token'&&opts.body.get('code')==='slow'){entered();await gate;}
    return inner(url,opts);
  };
  const {client}=await start(t,{clock,adapter,fetchImpl});
  const a=client(),opened=(await open(a)).body.review;
  await submit(a,opened);
  const b=client(),first=await begin(b,opened),pending=callback(b,stateFrom(first),'slow');
  await waiting;
  const second=await b(ROUTE+'/claim/start',{sender:opened.sender,paymentId:opened.paymentId,wallet:stranger.publicKey()});
  resume();
  assert.equal((await pending).body.error.code,'INVALID_OAUTH_STATE');
  assert.equal((await claimStatus(b,opened)).body.oauthVerified,false);
  assert.equal((await callback(b,stateFrom(second))).status,200);
  assert.equal((await claimStatus(b,opened)).body.wallet,stranger.publicKey());
});
test('GitHub Gist ownership can be verified without OAuth credentials, binds exact account and nonce and rejects replay',async t=>{
  let time=Date.UTC(2026,11,28,23);const clock=()=>time,adapter=mockAdapter(clock);
  const env={...CONFIG,REAL_GITHUB_CLIENT_ID:'',REAL_GITHUB_CLIENT_SECRET:'',ENABLE_REAL_GITHUB_GIST:'1'};
  const gists=new Map(),inner=mockProvider([]);
  const fetchImpl=async(url,opts)=>{
    if(url.startsWith('https://api.github.com/gists/')) {
      const id=url.split('/').at(-1);assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,undefined);
      const g=gists.get(id);return g?new Response(JSON.stringify(g)):new Response('{}',{status:404});
    }return inner(url,opts);
  };
  const {client}=await start(t,{env,clock,adapter,fetchImpl});
  const a=client(),b=client(),other=client();
  const status=await a(ROUTE+'/status');assert.deepEqual(status.body.providerMethods.github,['gist']);
  const p=(await open(a)).body.review;await submit(a,p);
  const gistBegin=c=>c(ROUTE+'/claim/start',{platform:'github',method:'gist',sender:p.sender,paymentId:p.paymentId,wallet:recipient.publicKey()});
  const verify=(c,gistId)=>c(ROUTE+'/claim/gist/verify',{sender:p.sender,paymentId:p.paymentId,gistId});
  const makeGist=(id,challenge,owner={id:111,login:'renamed',type:'User'})=>({id,public:false,truncated:false,owner,created_at:new Date(time).toISOString(),updated_at:new Date(time).toISOString(),files:{'tagnym-claim.txt':{filename:'tagnym-claim.txt',content:challenge,truncated:false}}});
  const bad=await gistBegin(b);assert.equal(bad.body.method,'gist');assert.equal(bad.body.challenge.filename,'tagnym-claim.txt');
  assert(!bad.body.challenge.content.includes(p.sender));assert(!bad.body.challenge.content.includes(p.paymentId));
  gists.set('a1',makeGist('a1',bad.body.challenge.content,{id:999,login:'alice',type:'User'}));
  assert.equal((await verify(other,'a1')).status,403);
  assert.equal((await verify(b,'a1')).body.error.code,'WRONG_GITHUB_IDENTITY');
  assert.equal((await verify(b,'a1')).status,403);
  const next=await gistBegin(b);
  gists.set('a2',makeGist('a2',next.body.challenge.content+'\n'));
  const v=await verify(b,'a2');assert.equal(v.status,200);assert.equal(v.body.identityVerified,true);assert.equal(v.body.oauthVerified,false);
  assert.equal(v.body.method,'gist');assert.equal(v.body.handle,'renamed');
  assert.equal((await proof(b,p,signMessage(recipient,v.body.challenge.message))).body.walletVerified,true);
  const review=await b(ROUTE+'/claim/review',{sender:p.sender,paymentId:p.paymentId});assert.equal(review.status,200);
  assert.equal((await submit(b,review.body.review)).body.status,'SUCCESS');
  assert.equal((await read(a,p)).body.payment.status,'Claimed');
});
test('Gist proof rejects old, truncated, altered, anonymous or extra-file gists',async()=>{
  const {verifyGithubGist}=await import('./real-github-provider.mjs');
  const time=Date.UTC(2026,11,28,23),flow={platform:'github',method:'gist',issuedAt:time,expiresAt:time+300000,challengeContent:'opaque exact test only'};
  const good={id:'abcd',public:true,truncated:false,owner:{id:111,login:'alice',type:'User'},created_at:new Date(time).toISOString(),updated_at:new Date(time).toISOString(),files:{'tagnym-claim.txt':{filename:'tagnym-claim.txt',content:flow.challengeContent,truncated:false}}};
  const bad=[{...good,created_at:new Date(time-5000).toISOString()},{...good,truncated:true},{...good,owner:null},
    {...good,files:{...good.files,'extra.txt':{}}},{...good,files:{'tagnym-claim.txt':{...good.files['tagnym-claim.txt'],content:'wrong'}}},
    {...good,files:{'tagnym-claim.txt':{...good.files['tagnym-claim.txt'],truncated:true}}}];
  for(const g of bad)await assert.rejects(verifyGithubGist(flow,'abcd',{now:()=>time,fetchImpl:async()=>new Response(JSON.stringify(g))}));
});

test('production server defaults to real Testnet-only, leaves no synthetic balance or mutation surface, fails closed without actual config',async t=>{
  const clock=()=>Date.UTC(2026,11,28,23);
  const {client}=await start(t,{env:{NODE_ENV:'production'},clock,mounted:true});
  const c=client();
  const status=await c('/api/status');
  assert.equal(status.status,200);assert.equal(status.body.mode,'testnet');assert.equal(status.body.simulated,false);
  assert.equal(status.body.developerSandboxEnabled,false);assert.equal(status.body.canFixtureVerification,false);
  assert.equal(Object.hasOwn(status.body,'balance'),false);assert.equal(Object.hasOwn(status.body,'fixtures'),false);
  for(const [path,body] of [['/api/payments',undefined],['/api/payments',{platform:'github',handle:'alice',asset:'USDC',amount:'1'}],
    ['/api/testnet/demo',undefined],['/api/testnet/demo/review',{action:'open'}],['/api/testnet/demo/confirm',{}],['/api/oauth/github/start',{}]])
    assert.equal((await c(path,body)).body.error.code,'NOT_FOUND');
  assert.equal((await c(ROUTE+'/status')).body.enabled,false);
  assert.equal((await open(c)).body.error.code,'REAL_TESTNET_DISABLED');
});
test('actual integrated server mounts real reviewed Testnet path in release mode, uses private gate, keeps evidence distinct',async t=>{
  const clock=()=>Date.UTC(2026,11,28,23),adapter=mockAdapter(clock);
  const {client}=await start(t,{env:{...CONFIG,TESTNET_ONLY_UI:'1',ENABLE_LIVE_TESTNET_DEMO:'1'},clock,adapter,fetchImpl:mockProvider([]),mounted:true});
  const a=client(),b=client(false);
  assert.equal((await b(ROUTE+'/status')).status,401);
  const status=await a('/api/status');
  assert.equal(status.body.mode,'testnet');assert.equal(status.body.real.enabled,true);
  assert.equal(status.body.canFixtureVerification,false);
  assert.match(status.headers.get('set-cookie')??'',/^$/); // status itself requires no review session
  const r=await open(a);assert.equal(r.status,200);assert.match(r.headers.get('set-cookie'),/^tagnym_testnet=/);
  assert.equal((await submit(a,r.body.review)).body.status,'SUCCESS');
  assert.equal((await read(a,r.body.review)).body.payment.status,'Pending');
  assert.equal((await a('/api/testnet/demo')).status,404);
  assert.equal((await a('/api/evidence')).body.verified,true);
});
test('TikTok must enroll into durable directory before sending; claim uses fresh account authorization and app-specific commitment',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'tagnym-candidate-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const clock=()=>Date.UTC(2026,11,28,23),adapter=mockAdapter(clock);
  const env={...CONFIG,REAL_TESTNET_APP_ORIGIN:'https://example.test',REAL_GITHUB_REDIRECT_URI:'https://example.test/api/real/github/callback',
    REAL_SOCIAL_DIRECTORY_DURABLE:'1',ALLOW_LOCAL_SQLITE_SOCIAL_DIRECTORY:'1',REAL_SOCIAL_DIRECTORY_PATH:join(dir,'directory.sqlite'),REAL_SOCIAL_DIRECTORY_SECRET_HEX:'cd'.repeat(32),
    REAL_TIKTOK_CLIENT_ID:'tiktok-app-fixture',REAL_TIKTOK_CLIENT_SECRET:'fixture',REAL_TIKTOK_REDIRECT_URI:'https://example.test/api/real/tiktok/callback'};
  const inner=mockProvider([]);let currentHandle='alice_123';
  const fetchImpl=async(url,opts)=>{
    if(url.includes('open.tiktokapis.com/v2/oauth/token/'))return new Response(JSON.stringify({access_token:'tk',token_type:'Bearer',open_id:'stable_abc',scope:'user.info.basic,user.info.profile'}));
    if(url.includes('open.tiktokapis.com/v2/user/info/'))return new Response(JSON.stringify({data:{user:{open_id:'stable_abc',username:currentHandle}},error:{code:'ok'}}));
    return inner(url,opts);
  };
  const {client}=await start(t,{env,clock,adapter,fetchImpl});
  const a=client(),b=client();
  assert.equal((await a(ROUTE+'/status')).body.providerReadiness.tiktok,true);
  const openTikTok=()=>a(ROUTE+'/open/review',{platform:'tiktok',handle:'alice_123',sender:sender.publicKey(),amount:'1'});
  assert.equal((await openTikTok()).body.error.code,'VERIFIED_RECIPIENT_REQUIRED');
  assert.equal((await b(ROUTE+'/directory/enroll/start',{platform:'tiktok',consent:false})).status,400);
  const enrollment=await b(ROUTE+'/directory/enroll/start',{platform:'tiktok',consent:true});
  const cb=(c,state)=>c(ROUTE+'/tiktok/callback?state='+state+'&code=fixture');
  assert.equal((await cb(a,stateFrom(enrollment))).status,403);
  assert.equal((await cb(b,stateFrom(enrollment))).body.redirect,'https://example.test/#real/enroll/tiktok');
  assert.equal((await b(ROUTE+'/directory/enroll/status/tiktok')).body.verified,true);
  const opened=await openTikTok();assert.equal(opened.status,200);
  const p=opened.body.review;assert.equal(p.platform,'tiktok');
  assert.equal(adapter.observations[0].commitment,identityPaymentCommitment(SECRET,'tiktok','stable_abc',p.sender,p.paymentId,'tiktok-app-fixture'));
  assert.notEqual(adapter.observations[0].commitment,identityPaymentCommitment(SECRET,'tiktok','stable_abc',p.sender,p.paymentId,'other-app'));
  await submit(a,p);
  currentHandle='renamed_123';
  const claim=await b(ROUTE+'/claim/start',{platform:'tiktok',sender:p.sender,paymentId:p.paymentId,wallet:recipient.publicKey()});
  assert.equal((await cb(b,stateFrom(claim))).status,200);
  const v=await claimStatus(b,p);assert.equal(v.body.handle,'renamed_123');assert.equal(v.body.identityVerified,true);
  assert.equal((await proof(b,p,signMessage(recipient,v.body.challenge.message))).body.walletVerified,true);
  const review=await b(ROUTE+'/claim/review',{sender:p.sender,paymentId:p.paymentId});assert.equal(review.status,200);
  assert.equal((await submit(b,review.body.review)).body.status,'SUCCESS');
});
test('public Testnet release permits real routes without fixture access and bounds global requests across sessions',async t=>{
  const clock=()=>Date.UTC(2026,11,28,23),adapter=mockAdapter(clock);
  const {client}=await start(t,{env:{...CONFIG,TESTNET_ONLY_UI:'1',PUBLIC_REAL_TESTNET:'1',ENABLE_LIVE_TESTNET_DEMO:'1'},clock,adapter,fetchImpl:mockProvider([]),mounted:true});
  const a=client(false),status=await a('/api/status');
  assert.equal(status.status,200);assert.equal(status.body.publicRealTestnet,true);assert.equal(status.body.real.enabled,true);
  assert.equal((await a('/api/testnet/demo')).status,401);
  assert.equal((await a('/api/admin/provision/status')).status,404);
  const p=await open(a);assert.equal(p.status,200);
  assert.equal((await submit(a,p.body.review)).body.status,'SUCCESS');
  assert.equal((await read(a,p.body.review)).body.payment.status,'Pending');
  for(let i=0;i<89;i++)assert.equal((await client(false)(ROUTE+'/status')).status,200);
  assert.equal((await client(false)(ROUTE+'/status')).body.error.code,'PUBLIC_RATE_LIMIT');
});

test('production directory requires PostgreSQL config; absent durable DB keeps new Telegram/TikTok sending disabled and legacy claims possible',async t=>{
 const clock=()=>Date.UTC(2026,11,28,23),adapter=mockAdapter(clock);
 const base={...CONFIG,NODE_ENV:'production',REAL_TESTNET_APP_ORIGIN:'https://example.test',
  REAL_GITHUB_REDIRECT_URI:'https://example.test/api/real/github/callback',
  REAL_TIKTOK_CLIENT_ID:'test-app',REAL_TIKTOK_CLIENT_SECRET:'fixture',REAL_TIKTOK_REDIRECT_URI:'https://example.test/api/real/tiktok/callback',
  REAL_SOCIAL_DIRECTORY_DURABLE:'1',ALLOW_LOCAL_SQLITE_SOCIAL_DIRECTORY:'1',REAL_SOCIAL_DIRECTORY_PATH:'/tmp/never-create-directory.sqlite',
  REAL_SOCIAL_DIRECTORY_SECRET_HEX:'cd'.repeat(32)};
 assert.equal(realProviderConfig(base).directoryConfig,null);
 let called=false;
 const {client}=await start(t,{env:base,clock,adapter,fetchImpl:mockProvider([]),mounted:true,directoryFactory:async()=>{called=true;throw Error('not expected')}});
 const c=client(),status=(await c(ROUTE+'/status')).body;
 assert.equal(called,false);assert.equal(status.providerReadiness.tiktok,false);assert.equal(status.providerClaimReadiness.tiktok,true);
 assert.equal(status.providerReadiness.github,true);assert.equal(status.directoryReady,false);
 assert.equal((await c(ROUTE+'/directory/enroll/start',{platform:'tiktok',consent:true})).body.error.code,'DIRECTORY_UNAVAILABLE');
 assert.equal((await c(ROUTE+'/open/review',{platform:'tiktok',handle:'alice',sender:sender.publicKey(),amount:'1'})).body.error.code,'DIRECTORY_UNAVAILABLE');
});
test('PostgreSQL integrated directory explicitly provisioned, persistent mapping, blocked new sends after loss, old on-chain claims recover',async t=>{
 const {PGlite}=await import('@electric-sql/pglite');
 const {createPostgresSocialDirectory,provisionPostgresSocialDirectory}=await import('./real-social-directory-postgres.mjs');
 const db=new PGlite();const pool={connect:async()=>({query:(...args)=>db.query(...args),release(){}})};
 try{
  const clock=()=>Date.UTC(2026,11,28,23),adapter=mockAdapter(clock);
  const env={...CONFIG,NODE_ENV:'production',REAL_TESTNET_APP_ORIGIN:'https://example.test',REAL_GITHUB_REDIRECT_URI:'https://example.test/api/real/github/callback',
    REAL_SOCIAL_DIRECTORY_DURABLE:'1',REAL_SOCIAL_DIRECTORY_DATABASE_URL:'postgresql://fixture:fake@localhost/directory',
    REAL_SOCIAL_DIRECTORY_EPOCH:'isolated_test_epoch_20261228',REAL_SOCIAL_DIRECTORY_SECRET_HEX:'cd'.repeat(32),
    REAL_TIKTOK_CLIENT_ID:'tiktok-app-fixture',REAL_TIKTOK_CLIENT_SECRET:'fixture',REAL_TIKTOK_REDIRECT_URI:'https://example.test/api/real/tiktok/callback'};
  const cfg=realProviderConfig(env);assert.equal(cfg.directoryConfig.kind,'postgres');
  const factory=opts=>createPostgresSocialDirectory({...opts,pool});
  const inner=mockProvider([]),fetchImpl=async(url,opts)=>{
   if(url.includes('open.tiktokapis.com/v2/oauth/token/'))return new Response(JSON.stringify({access_token:'tk',token_type:'Bearer',open_id:'stable_abc',scope:'user.info.basic,user.info.profile'}));
   if(url.includes('open.tiktokapis.com/v2/user/info/'))return new Response(JSON.stringify({data:{user:{open_id:'stable_abc',username:'alice_123'}},error:{code:'ok'}}));
   return inner(url,opts);
  };
  const missing=await start(t,{env,clock,adapter,fetchImpl,directoryFactory:factory,mounted:true});
  const disabled=(await missing.client()(ROUTE+'/status')).body;
  assert.equal(disabled.directoryReady,false);assert.equal(disabled.providerReadiness.tiktok,false);assert.equal(disabled.providerClaimReadiness.tiktok,true);
  // Runtime never silently initialized missing marker.
  await assert.rejects(db.query('SELECT * FROM tagnym_directory_meta'));
  await missing.close();
  await provisionPostgresSocialDirectory({...cfg.directoryConfig,pool,now:clock});
  const first=await start(t,{env,clock,adapter,fetchImpl,directoryFactory:factory,mounted:true}),a=first.client(),b=first.client();
  const status=(await a(ROUTE+'/status')).body;assert.equal(status.directoryMode,'postgres');assert.equal(status.providerReadiness.tiktok,true);
  const e=await b(ROUTE+'/directory/enroll/start',{platform:'tiktok',consent:true});
  const cb=(c,state)=>c(ROUTE+'/tiktok/callback?state='+state+'&code=fixture');
  assert.equal((await cb(b,stateFrom(e))).status,200);
  await first.close();
  const fresh=await start(t,{env,clock,adapter,fetchImpl,directoryFactory:factory,mounted:true}),senderClient=fresh.client();
  const opened=await senderClient(ROUTE+'/open/review',{platform:'tiktok',handle:'alice_123',sender:sender.publicKey(),amount:'1'});
  assert.equal(opened.status,200);
  const p=opened.body.review;assert(p.recipientVerifiedAt);assert(p.recipientVerificationExpiresAt);
  assert.equal((await submit(senderClient,p)).body.status,'SUCCESS');
  // An already reviewed new payment cannot submit after DB integrity loss.
  const pending=(await senderClient(ROUTE+'/open/review',{platform:'tiktok',handle:'alice_123',sender:sender.publicKey(),amount:'1'})).body.review;
  await db.query('DROP TABLE tagnym_directory_meta');
  assert.equal((await submit(senderClient,pending)).body.error.code,'DIRECTORY_UNAVAILABLE');
  assert.equal(adapter.chain.size,1);
  await fresh.close();
  const recovery=await start(t,{env,clock,adapter,fetchImpl,directoryFactory:factory,mounted:true}),recipientClient=recovery.client();
  assert.equal((await recipientClient(ROUTE+'/status')).body.providerReadiness.tiktok,false);
  const begun=await recipientClient(ROUTE+'/claim/start',{platform:'tiktok',sender:p.sender,paymentId:p.paymentId,wallet:recipient.publicKey()});
  assert.equal(begun.status,200);assert.equal((await cb(recipientClient,stateFrom(begun))).status,200);
  const v=await claimStatus(recipientClient,p);assert.equal(v.body.identityVerified,true);
  assert.equal((await proof(recipientClient,p,signMessage(recipient,v.body.challenge.message))).body.walletVerified,true);
  const review=await recipientClient(ROUTE+'/claim/review',{sender:p.sender,paymentId:p.paymentId});assert.equal(review.status,200);
  assert.equal((await submit(recipientClient,review.body.review)).body.status,'SUCCESS');
  assert.equal((await read(recipientClient,p)).body.payment.status,'Claimed');
  await recovery.close();
 }finally{await db.close()}
});
test('configured contract IDs and key presence alone never advertise chain readiness; outage and mismatched owner gate reviewed writes',async t=>{
 const clock=()=>Date.UTC(2026,11,28,23),adapter=mockAdapter(clock);
 let ready={canReadRefund:false,canAttest:false};adapter.readiness=async()=>ready;
 const {client}=await start(t,{env:{...CONFIG,TESTNET_ONLY_UI:'1'},clock,adapter,fetchImpl:mockProvider([]),mounted:true});
 const c=client();let status=(await c('/api/status')).body.real;
 assert.equal(adapter.canAttest,true);assert.equal(status.canReadRefund,false);assert.equal(status.canOpenClaim,false);assert.equal(status.providerReadiness.github,false);
 assert.equal((await open(c)).body.error.code,'REAL_CLAIMS_UNAVAILABLE');assert.equal(adapter.observations.length,0);
 ready={canReadRefund:true,canAttest:false};status=(await c(ROUTE+'/status')).body;
 assert.equal(status.canReadRefund,true);assert.equal(status.canOpenClaim,false);assert.equal((await open(c)).status,503);
 ready={canReadRefund:true,canAttest:true};assert.equal((await c(ROUTE+'/status')).body.enabled,true);
 const review=(await open(c)).body.review;assert(review);
 ready={canReadRefund:true,canAttest:false};
 assert.equal((await submit(c,review)).body.error.code,'TESTNET_UNAVAILABLE');
 assert.equal(adapter.chain.size,0);assert.equal(adapter.observations.filter(x=>x.action==='submit').length,0);
 assert.equal((await submit(c,review)).status,403);
 delete adapter.readiness;
 assert.equal((await c(ROUTE+'/status')).body.enabled,false);
});

test('public-read GitHub token is restricted to fixed account/gist GET; OAuth uses separate user token and public responses never expose service token',async t=>{
 const PUBLIC_TOKEN='github_pat_'+'A'.repeat(45)+'_fixtureOnly';
 const clock=()=>Date.UTC(2026,11,28,23),adapter=mockAdapter(clock);
 const env={...CONFIG,REAL_GITHUB_PUBLIC_READ_TOKEN:PUBLIC_TOKEN,ENABLE_REAL_GITHUB_GIST:'1'};
 let challenge;const calls=[];
 const fetchImpl=async(url,opts)=>{
  calls.push({url,method:opts.method??'GET',authorization:opts.headers.Authorization});
  const r=body=>new Response(JSON.stringify(body),{status:200});
  if(url==='https://api.github.com/users/alice'){assert.equal(opts.redirect,'error');assert.equal(opts.method,'GET');assert.equal(opts.headers.Authorization,'Bearer '+PUBLIC_TOKEN);return r({id:111,login:'alice',type:'User'});}
  if(url==='https://api.github.com/gists/abcd'){assert.equal(opts.redirect,'error');assert.equal(opts.method,'GET');assert.equal(opts.headers.Authorization,'Bearer '+PUBLIC_TOKEN);
   return r({id:'abcd',public:true,truncated:false,owner:{id:111,login:'alice',type:'User'},created_at:new Date(clock()).toISOString(),updated_at:new Date(clock()).toISOString(),
     files:{'tagnym-claim.txt':{filename:'tagnym-claim.txt',content:challenge,truncated:false}}});}
  if(url==='https://github.com/login/oauth/access_token'){assert.equal(opts.method,'POST');assert.equal(opts.headers.Authorization,undefined);assert(!opts.body.toString().includes(PUBLIC_TOKEN));return r({access_token:'oauth-user-fixture',token_type:'bearer'});}
  if(url==='https://api.github.com/user'){assert.equal(opts.headers.Authorization,'Bearer oauth-user-fixture');return r({id:111,login:'alice',type:'User'});}
  throw Error('unexpected URL');
 };
 const {client}=await start(t,{env,clock,adapter,fetchImpl}),a=client(),b=client(),c=client();
 const status=await a(ROUTE+'/status');assert.equal(status.body.githubPublicReadMode,'authenticated-public-read');assert(!JSON.stringify(status).includes(PUBLIC_TOKEN));
 const opened=await open(a);assert.equal(opened.status,200);assert(!JSON.stringify(opened).includes(PUBLIC_TOKEN));
 const p=opened.body.review;await submit(a,p);
 const oauth=await begin(b,p);assert(!oauth.body.authorizationUrl.includes(PUBLIC_TOKEN));assert.equal((await callback(b,stateFrom(oauth))).status,200);
 const started=await c(ROUTE+'/claim/start',{platform:'github',method:'gist',sender:p.sender,paymentId:p.paymentId,wallet:recipient.publicKey()});
 challenge=started.body.challenge.content;assert.equal((await c(ROUTE+'/claim/gist/verify',{sender:p.sender,paymentId:p.paymentId,gistId:'abcd'})).status,200);
 assert.equal(calls.filter(c=>c.authorization==='Bearer '+PUBLIC_TOKEN).length,2);
 assert(calls.filter(c=>c.authorization==='Bearer '+PUBLIC_TOKEN).every(c=>c.method==='GET'&&/^https:\/\/api.github.com\/(users\/alice|gists\/abcd)$/.test(c.url)));
});
test('invalid or refused public-read token never retries anonymously; errors omit credentials',async()=>{
 let calls=0;
 await assert.rejects(resolveGithubHandle('alice',{publicReadToken:'bad-token',fetchImpl:async()=>{calls++;throw Error('must not call')}}),{code:'GITHUB_PUBLIC_READ_CONFIG_INVALID'});
 assert.equal(calls,0);
 const token='github_pat_'+'B'.repeat(50);
 await assert.rejects(resolveGithubHandle('alice',{publicReadToken:token,fetchImpl:async(url,opts)=>{calls++;assert.equal(opts.headers.Authorization,'Bearer '+token);return new Response('{}',{status:401});}}),{code:'GITHUB_PUBLIC_READ_UNAVAILABLE'});
 assert.equal(calls,1);
 await assert.rejects(resolveGithubHandle('alice',{publicReadToken:token,fetchImpl:async()=>{calls++;return new Response('{}',{status:429});}}),{code:'GITHUB_RATE_LIMIT'});
 assert.equal(calls,2);
 const config=realProviderConfig({...CONFIG,REAL_GITHUB_PUBLIC_READ_TOKEN:'invalid token'});
 assert.equal(config.githubPublicReadMode,'invalid-configuration');
});

const USDC_ROUTE='/api/real-usdc';
const USDC_ESCROW=StrKey.encodeContract(Buffer.alloc(32,3)),USDC_ATTESTER=StrKey.encodeContract(Buffer.alloc(32,4)),USDC_SECRET='cd'.repeat(32);
const USDC_CONFIG={...CONFIG,TESTNET_ONLY_UI:'1',ENABLE_USDC_IDENTITY_TESTNET:'1',
  USDC_IDENTITY_ESCROW_CONTRACT:USDC_ESCROW,USDC_IDENTITY_ATTESTER_CONTRACT:USDC_ATTESTER,USDC_IDENTITY_COMMITMENT_SECRET_HEX:USDC_SECRET,
  USDC_REAL_GITHUB_REDIRECT_URI:'http://localhost:4174/api/real-usdc/github/callback'};
const USDC_SCOPE={asset:USDC_TESTNET_SAC,escrow:USDC_ESCROW,attester:USDC_ATTESTER};
test('separate USDC config explicitly enabled, rejects reused XLM contracts and requires distinct OAuth callback; no XLM fallback',()=>{
 assert.equal(realProviderConfig(CONFIG,{asset:'USDC'}),null);
 const c=realProviderConfig(USDC_CONFIG,{asset:'USDC'});
 assert.equal(c.asset,'USDC');assert.equal(c.assetContract,USDC_TESTNET_SAC);assert.equal(c.assetIssuer,USDC_TESTNET_ISSUER);
 assert.equal(c.escrowContract,USDC_ESCROW);assert.equal(c.providers.github.redirectUri,USDC_CONFIG.USDC_REAL_GITHUB_REDIRECT_URI);
 assert.equal(realProviderConfig({...USDC_CONFIG,USDC_IDENTITY_ESCROW_CONTRACT:ESCROW},{asset:'USDC'}),null);
 assert.equal(realProviderConfig({...USDC_CONFIG,USDC_IDENTITY_ATTESTER_CONTRACT:ATTESTER},{asset:'USDC'}),null);
 const noCallback=realProviderConfig({...USDC_CONFIG,USDC_REAL_GITHUB_REDIRECT_URI:CONFIG.REAL_GITHUB_REDIRECT_URI},{asset:'USDC'});
 assert.equal(noCallback.providers.github,null);
 const gist=realProviderConfig({...USDC_CONFIG,USDC_REAL_GITHUB_REDIRECT_URI:'',ENABLE_REAL_GITHUB_GIST:'1'},{asset:'USDC'});
 assert.equal(gist.providers.github.gistEnabled,true);assert.equal(gist.providers.github.oauthEnabled,false);
});
test('USDC route private by default in public XLM preview; disabled status honest and legacy XLM unchanged',async t=>{
 const clock=()=>Date.UTC(2026,11,28,23),xlm=mockAdapter(clock),usdc=mockAdapter(clock,new Map(),[],true,USDC_SCOPE);
 const {client}=await start(t,{env:{...USDC_CONFIG,PUBLIC_REAL_TESTNET:'1'},clock,adapter:xlm,usdcAdapter:usdc,fetchImpl:mockProvider([]),mounted:true});
 const publicClient=client(false),privateClient=client();
 const publicStatus=await publicClient('/api/status');
 assert.equal(publicStatus.body.real.enabled,true);assert.equal(publicStatus.body.realUsdc.enabled,false);
 assert.equal(publicStatus.body.realUsdc.escrowContract,null);assert.equal(publicStatus.body.realUsdc.assetContract,USDC_TESTNET_SAC);
 const hidden=await publicClient(USDC_ROUTE+'/status');assert.equal(hidden.status,200);assert.equal(hidden.body.enabled,false);
 assert.notEqual((await publicClient(USDC_ROUTE+'/open/review',{platform:'github',handle:'alice',sender:sender.publicKey(),amount:'1'})).status,200);
 const privateStatus=await privateClient('/api/status');assert.equal(privateStatus.body.realUsdc.enabled,true);assert.equal(privateStatus.body.realUsdc.escrowContract,USDC_ESCROW);
 assert.equal(privateStatus.body.real.asset,'native test XLM');assert.equal(privateStatus.body.real.assetContract,ASSET);
 assert.equal(usdc.chain.size,0);
});
test('USDC public opt-in: exact separate escrow, asset-bound commitment proof; cross-asset review/callback/link rejected',async t=>{
 const clock=()=>Date.UTC(2026,11,28,23),xlm=mockAdapter(clock),usdc=mockAdapter(clock,new Map(),[],true,USDC_SCOPE),calls=[];
 const {client}=await start(t,{env:{...USDC_CONFIG,PUBLIC_REAL_TESTNET:'1',PUBLIC_REAL_USDC_TESTNET:'1'},clock,adapter:xlm,usdcAdapter:usdc,fetchImpl:mockProvider(calls),mounted:true});
 const a=client(false),b=client(false);
 const status=await a(USDC_ROUTE+'/status');assert.equal(status.body.enabled,true);assert.equal(status.body.asset,'native test USDC');assert.equal(status.body.assetContract,USDC_TESTNET_SAC);
 const amount='1.1234567',body={platform:'github',handle:'alice',sender:sender.publicKey(),amount};
 const res=await a(USDC_ROUTE+'/open/review',body);assert.equal(res.status,200);const p=res.body.review;
 assert.equal(p.asset,'native test USDC');assert.equal(p.amountUnits,'11234567');assert.equal(p.assetContract,USDC_TESTNET_SAC);assert.equal(p.assetIssuer,USDC_TESTNET_ISSUER);
 assert.equal(p.escrowContract,USDC_ESCROW);assert.equal(p.attesterContract,USDC_ATTESTER);assert(p.shareUrl.includes('/#real-usdc/claim/'));
 const commitment=usdcIdentityPaymentCommitment(USDC_SECRET,USDC_ESCROW,'github','111',p.sender,p.paymentId);
 assert.equal(usdc.observations[0].commitment,commitment);
 assert.notEqual(commitment,githubCommitment(USDC_SECRET,'111',p.sender,p.paymentId));
 assert.notEqual(commitment,usdcIdentityPaymentCommitment(USDC_SECRET,ESCROW,'github','111',p.sender,p.paymentId));
 const submitted={reviewId:p.id,signedEnvelopeXdr:'AAAA'};
 assert.equal((await a(ROUTE+'/submit',submitted)).body.error.code,'INVALID_REVIEW');
 assert.equal((await a(USDC_ROUTE+'/submit',submitted)).body.status,'SUCCESS');
 assert.equal((await a(ROUTE+'/payment/'+p.sender+'/'+p.paymentId)).status,404);
 const paid=(await a(USDC_ROUTE+'/payment/'+p.sender+'/'+p.paymentId)).body.payment;
 assert.equal(paid.assetContract,USDC_TESTNET_SAC);assert.equal(paid.status,'Pending');
 const started=await b(USDC_ROUTE+'/claim/start',{platform:'github',sender:p.sender,paymentId:p.paymentId,wallet:recipient.publicKey()});
 assert.equal(started.status,200);const state=stateFrom(started);assert.equal(new URL(started.body.authorizationUrl).searchParams.get('redirect_uri'),USDC_CONFIG.USDC_REAL_GITHUB_REDIRECT_URI);
 assert.equal((await callback(b,state)).body.error.code,'INVALID_OAUTH_STATE');
 assert.equal((await b(USDC_ROUTE+'/github/callback?state='+state+'&code=correct-id')).status,200);
 const proof=(await b(USDC_ROUTE+'/claim/status/'+p.sender+'/'+p.paymentId)).body;
 assert(proof.challenge.message.includes('Asset: native test USDC ('+USDC_TESTNET_SAC+')'));
 assert(proof.challenge.message.includes('Amount in USDC base units: 11234567'));
 assert.equal((await b(USDC_ROUTE+'/claim/wallet-proof',{sender:p.sender,paymentId:p.paymentId,signature:signMessage(recipient,proof.challenge.message.replace('native test USDC','native test XLM'))})).status,403);
 // A failed challenge is consumed; start fresh, same stable account and wallet.
 const retry=await b(USDC_ROUTE+'/claim/start',{platform:'github',sender:p.sender,paymentId:p.paymentId,wallet:recipient.publicKey()});
 assert.equal((await b(USDC_ROUTE+'/github/callback?state='+stateFrom(retry)+'&code=correct-id')).status,200);
 const proof2=(await b(USDC_ROUTE+'/claim/status/'+p.sender+'/'+p.paymentId)).body;
 assert.equal((await b(USDC_ROUTE+'/claim/wallet-proof',{sender:p.sender,paymentId:p.paymentId,signature:signMessage(recipient,proof2.challenge.message)})).body.walletVerified,true);
 const reviewed=await b(USDC_ROUTE+'/claim/review',{sender:p.sender,paymentId:p.paymentId});assert.equal(reviewed.status,200);
 assert.equal(reviewed.body.review.assetContract,USDC_TESTNET_SAC);
 assert.equal((await b(USDC_ROUTE+'/submit',{reviewId:reviewed.body.review.id,signedEnvelopeXdr:'AAAA'})).body.status,'SUCCESS');
 assert.equal((await a(USDC_ROUTE+'/payment/'+p.sender+'/'+p.paymentId)).body.payment.status,'Claimed');
 assert.equal(xlm.chain.size,0);
});

test('USDC wallet trustline failures are explicit, refund uses USDC only and is sender-bound after expiry',async t=>{
 let current=Date.UTC(2026,11,28,23);const clock=()=>current,usdc=mockAdapter(clock,new Map(),[],true,USDC_SCOPE);
 const original=usdc.prepareOpen;usdc.prepareOpen=async()=>{throw new ApiError(409,'USDC_TRUSTLINE_REQUIRED','Wallet needs an authorized native test USDC trustline');};
 const {client}=await start(t,{env:USDC_CONFIG,clock,adapter:mockAdapter(clock),usdcAdapter:usdc,fetchImpl:mockProvider([]),mounted:true});
 const a=client(),b=client(),body={platform:'github',handle:'alice',sender:sender.publicKey(),amount:'0.0000001'};
 const rejected=await a(USDC_ROUTE+'/open/review',body);assert.equal(rejected.status,409);assert.equal(rejected.body.error.code,'USDC_TRUSTLINE_REQUIRED');
 assert.equal(usdc.chain.size,0);
 usdc.prepareOpen=original;
 const p=(await a(USDC_ROUTE+'/open/review',body)).body.review;
 assert.equal(p.amountUnits,'1');assert.equal(p.asset,'native test USDC');
 assert.equal((await a(USDC_ROUTE+'/submit',{reviewId:p.id,signedEnvelopeXdr:'AAAA'})).body.status,'SUCCESS');
 const key={sender:p.sender,paymentId:p.paymentId};
 assert.equal((await b(USDC_ROUTE+'/refund/review',key)).status,409);
 current+=8*24*60*60_000;
 const refund=await b(USDC_ROUTE+'/refund/review',key);assert.equal(refund.status,200);
 assert.equal(refund.body.review.source,sender.publicKey());assert.equal(refund.body.review.recipient,sender.publicKey());assert.equal(refund.body.review.assetContract,USDC_TESTNET_SAC);
 const originalSubmit=usdc.submitReviewed;
 usdc.submitReviewed=async()=>{throw new ApiError(409,'USDC_TRUSTLINE_CAPACITY','Wallet needs more available authorized native test USDC trustline capacity');};
 assert.equal((await b(USDC_ROUTE+'/submit',{reviewId:refund.body.review.id,signedEnvelopeXdr:'AAAA'})).body.error.code,'USDC_TRUSTLINE_CAPACITY');
 assert.equal(usdc.chain.get(key.sender+':'+key.paymentId).status,'Pending');
 usdc.submitReviewed=originalSubmit;
 const second=await b(USDC_ROUTE+'/refund/review',key);
 assert.equal((await b(USDC_ROUTE+'/submit',{reviewId:second.body.review.id,signedEnvelopeXdr:'AAAA'})).body.status,'SUCCESS');
 assert.equal((await a(USDC_ROUTE+'/payment/'+p.sender+'/'+p.paymentId)).body.payment.status,'Refunded');
});

test('canonical real-only server startup recovers existing pending XLM chain payment with old link and new session cookie',async t=>{
 const clock=()=>Date.UTC(2026,11,28,23),chain=new Map(),one=mockAdapter(clock,chain);
 const first=await start(t,{env:{...CONFIG,TESTNET_ONLY_UI:'0'},clock,adapter:one,fetchImpl:mockProvider([]),mounted:true});
 const senderClient=first.client(),opened=(await open(senderClient)).body.review;
 assert(opened.shareUrl.includes('/#real/claim/'));
 assert.equal((await submit(senderClient,opened)).body.status,'SUCCESS');await first.close();
 const second=await start(t,{env:CONFIG,clock,adapter:mockAdapter(clock,chain),fetchImpl:mockProvider([]),mounted:true});
 const restored=await read(second.client(),opened);
 assert.equal(restored.status,200);assert.equal(restored.body.payment.status,'Pending');assert.equal(restored.body.payment.shareUrl,opened.shareUrl);
 assert.equal(restored.body.payment.asset,'native test XLM');assert.match(restored.headers.get('set-cookie'),/^tagnym_testnet=/);
});

test('public profile metadata includes safe canonical display name and official avatar only; markup, malformed URLs and absence fall back',async()=>{
 const good={id:111,login:'Alice',type:'User',name:' Alice Example ',avatar_url:'https://avatars.githubusercontent.com/u/111?v=4',email:'never-expose@example.test',bio:'private'};
 const resolver=user=>resolveGithubHandle('alice',{fetchImpl:async()=>new Response(JSON.stringify(user))});
 const p=await resolver(good);
 assert.deepEqual(p.publicProfile,{platform:'github',handle:'alice',displayName:'Alice Example',avatarUrl:'https://avatars.githubusercontent.com/u/111?v=4&s=96'});
 for(const avatar_url of ['https://evil.example/u/111','http://avatars.githubusercontent.com/u/111','https://avatars.githubusercontent.com/u/999?v=4',
   'https://avatars.githubusercontent.com@evil.example/u/111','https://avatars.githubusercontent.com/u/111?redirect=evil',
   'https://avatars.githubusercontent.com/u/111#x','https://avatars.githubusercontent.com:444/u/111']){
   const x=await resolver({...good,name:'<script>alert(1)</script>',avatar_url});
   assert.deepEqual(x.publicProfile,{platform:'github',handle:'alice'});
 }
 const absent=await resolver({id:111,login:'alice',type:'User'});assert.deepEqual(absent.publicProfile,{platform:'github',handle:'alice'});
 const {resolveXHandle}=await import('./real-x-provider.mjs');
 const x=await resolveXHandle('alice',{appBearer:'fixture'},{fetchImpl:async()=>new Response(JSON.stringify({data:{id:'111',username:'Alice',name:'Alice X',profile_image_url:'https://pbs.twimg.com/profile_images/123/photo_normal.jpg'}}))});
 assert.deepEqual(x.publicProfile,{platform:'x',handle:'alice',displayName:'Alice X',avatarUrl:'https://pbs.twimg.com/profile_images/123/photo_normal.jpg'});
});
test('recipient preview requires no wallet, re-resolves stable ID before review, rejects cross-session, recycled, stale and replayed previews without broadcast',async t=>{
 let time=Date.UTC(2026,11,28,23),accountId=111;const clock=()=>time,adapter=mockAdapter(clock);
 const fetchImpl=async url=>{
  if(url==='https://api.github.com/users/alice')return new Response(JSON.stringify({id:accountId,login:'alice',type:'User',name:'Alice',
    avatar_url:'https://avatars.githubusercontent.com/u/'+accountId+'?v=4',email:'do-not-expose',bio:'no'}));
  throw Error('unexpected provider URL');
 };
 const {client}=await start(t,{clock,adapter,fetchImpl,mounted:true}),a=client(),b=client();
 const resolve=c=>c(ROUTE+'/recipient/resolve',{platform:'github',handle:'@Alice'});
 const openWith=(c,preview)=>c(ROUTE+'/open/review',{platform:'github',handle:'alice',sender:sender.publicKey(),amount:'1.25',recipientPreviewId:preview.recipientPreviewId});
 const first=await resolve(a);assert.equal(first.status,200);const preview=first.body;
 assert.deepEqual(preview.recipientProfile,{platform:'github',handle:'alice',displayName:'Alice',avatarUrl:'https://avatars.githubusercontent.com/u/111?v=4&s=96'});
 assert.equal(Object.hasOwn(preview,'stableId'),false);assert.equal(Object.hasOwn(preview.recipientProfile,'stableId'),false);
 assert(!JSON.stringify(preview).includes('do-not-expose'));
 assert.equal(adapter.observations.length,0);assert.equal(adapter.chain.size,0);
 assert.equal((await openWith(b,preview)).body.error.code,'RECIPIENT_PREVIEW_EXPIRED');
 accountId=999;assert.equal((await openWith(a,preview)).body.error.code,'RECIPIENT_CHANGED');assert.equal(adapter.observations.length,0);
 assert.equal((await openWith(a,preview)).body.error.code,'RECIPIENT_PREVIEW_EXPIRED');
 const second=await resolve(a);time+=121000;assert.equal((await openWith(a,second.body)).body.error.code,'RECIPIENT_PREVIEW_EXPIRED');
 accountId=111;const current=await resolve(a),review=(await openWith(a,current.body)).body.review;
 assert.equal(review.recipientProfile.handle,'alice');assert.equal(review.recipientProfile.displayName,'Alice');
 assert.equal(adapter.observations[0].commitment,githubCommitment(SECRET,'111',review.sender,review.paymentId));
 assert.equal(adapter.chain.size,0);assert.equal((await submit(a,review)).body.status,'SUCCESS');
 const p=(await read(a,review)).body.payment;
 assert.equal(Object.hasOwn(p,'recipientProfile'),false);assert.equal(Object.hasOwn(p,'stableId'),false);
});
test('USDC and XLM profiles use separate one-time recipient preview scopes',async t=>{
 const clock=()=>Date.UTC(2026,11,28,23),xlm=mockAdapter(clock),usdc=mockAdapter(clock,new Map(),[],true,USDC_SCOPE);
 const {client}=await start(t,{clock,env:USDC_CONFIG,adapter:xlm,usdcAdapter:usdc,fetchImpl:mockProvider([]),mounted:true});
 const a=client(),p=(await a(ROUTE+'/recipient/resolve',{platform:'github',handle:'alice'})).body;
 const body={platform:'github',handle:'alice',sender:sender.publicKey(),amount:'1',recipientPreviewId:p.recipientPreviewId};
 assert.equal((await a(USDC_ROUTE+'/open/review',body)).body.error.code,'RECIPIENT_PREVIEW_EXPIRED');
 const u=(await a(USDC_ROUTE+'/recipient/resolve',{platform:'github',handle:'alice'})).body;
 const q=await a(USDC_ROUTE+'/open/review',{...body,recipientPreviewId:u.recipientPreviewId});
 assert.equal(q.status,200);assert.equal(q.body.review.assetContract,USDC_TESTNET_SAC);
 assert.equal(q.body.review.recipientProfile.handle,'alice');assert.equal(xlm.observations.length,0);
});

test('registering a GitHub OAuth client does not change pre-existing Gist-era payment commitments',()=>{
 const addr=sender.publicKey(),id='12'.repeat(32),stable='111',oauthClient='mock-new-github-oauth-app';
 assert.equal(identityPaymentCommitment(SECRET,'github',stable,addr,id),identityPaymentCommitment(SECRET,'github',stable,addr,id,oauthClient));
 assert.equal(usdcIdentityPaymentCommitment(USDC_SECRET,USDC_ESCROW,'github',stable,addr,id),usdcIdentityPaymentCommitment(USDC_SECRET,USDC_ESCROW,'github',stable,addr,id,oauthClient));
 assert.notEqual(usdcIdentityPaymentCommitment(USDC_SECRET,USDC_ESCROW,'github',stable,addr,id,oauthClient),usdcIdentityPaymentCommitment(USDC_SECRET,USDC_ESCROW,'github','112',addr,id,oauthClient));
});

test('GitHub OAuth diagnostics expose only fixed codes, never raw provider responses or credentials', async()=>{
  const config={clientId:'client-id-fixture',clientSecret:'private-secret-fixture',redirectUri:'https://example.test/callback'};
  const flow={codeVerifier:'private-verifier-fixture'};
  for (const [error,expected,status] of [
    ['incorrect_client_credentials','GITHUB_OAUTH_CREDENTIALS_INVALID',503],
    ['redirect_uri_mismatch','GITHUB_OAUTH_CALLBACK_MISMATCH',503],
    ['bad_verification_code','GITHUB_OAUTH_CODE_EXPIRED',400],
    ['unverified_user_email','GITHUB_OAUTH_EMAIL_UNVERIFIED',403],
    ['access_denied','OAUTH_CANCELLED',400],
    ['provider-private-detail-fixture','GITHUB_OAUTH_FAILED',502],
    ['constructor','GITHUB_OAUTH_FAILED',502]
  ]) {
    let calls=0;
    await assert.rejects(exchangeClaimOAuth(config,flow,'private-code-fixture',{fetchImpl:async()=>{
      calls++;
      return new Response(JSON.stringify({error,error_description:'private-provider-detail-fixture',access_token:'private-token-fixture'}),{status:200});
    }}), e=>e.code===expected&&e.status===status&&!e.message.includes('fixture'));
    assert.equal(calls,1);
  }
  for (const [profileStatus,expected] of [[401,'GITHUB_OAUTH_TOKEN_REJECTED'],[403,'GITHUB_OAUTH_PROFILE_UNAVAILABLE'],[429,'GITHUB_OAUTH_PROFILE_UNAVAILABLE']]) {
    await assert.rejects(exchangeClaimOAuth(config,flow,'private-code-fixture',{fetchImpl:async url=>
      url.endsWith('/access_token')?new Response(JSON.stringify({access_token:'private-token-fixture',token_type:'bearer'}),{status:200}):
      new Response('private-profile-detail-fixture',{status:profileStatus})
    }),e=>e.code===expected&&!e.message.includes('fixture'));
  }
});
