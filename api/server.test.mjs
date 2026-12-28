import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createRelayServer,parseAmount,formatAmount } from './server.mjs';
import { exchangeGithubCode, createGithubAuthorization } from './github-oauth.mjs';
import { normalizeIdentity, identityCommitment, stellarPublicKey, walletChallengeMessage, checkStellarWalletProof } from './identity.mjs';

async function setup(t,options={}) {
  let time=Date.UTC(2026,11,28,18,0);
  const server=createRelayServer({env:{SANDBOX_TTL_SECONDS:'10'},now:()=>time,...options});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  function client() {
    let cookie='';
    return async function call(path,body,headers={}) {
      const response=await fetch(base+path,body===undefined?{
        headers:{cookie,...headers},redirect:'manual'
      }:{
        method:'POST',headers:{'Content-Type':'application/json',cookie,...headers},body:JSON.stringify(body),redirect:'manual'
      });
      const setCookie=response.headers.get('set-cookie');
      if(setCookie)cookie=setCookie.split(';')[0];
      return {status:response.status,body:await response.json(),setCookie};
    };
  }
  return {client,tick:ms=>{time+=ms;},base};
}

const send=(call,handle='alice',amount='15.00',platform='github',extra={})=>call('/api/payments',{platform,handle,amount,asset:'USDC'},extra);
const claim=(call,id,body={claimant:'fixture:github:1001'})=>call('/api/payments/'+id+'/claim',body);
const challenge=(call,id,body={claimant:'fixture:github:1001'})=>call('/api/payments/'+id+'/challenge',body);
const refund=(call,id)=>call('/api/payments/'+id+'/refund',{});

test('normalization is platform-specific, rejects malformed usernames and preserves non-Gmail email case',()=>{
  assert.deepEqual(normalizeIdentity('github',' @Alice '),{platform:'github',handle:'alice',key:'github:alice'});
  assert.equal(normalizeIdentity('x','ALICE').key,'x:alice');
  assert.equal(normalizeIdentity('google','Alice+Tag@GMAIL.COM').handle,'alice+tag@gmail.com');
  assert.equal(normalizeIdentity('google','Alice@EXAMPLE.TEST').handle,'Alice@example.test');
  for(const v of ['@alice--bob','-alice','alice@then','álice','https://github.com/alice','<script>','']) {
    assert.throws(()=>normalizeIdentity('github',v));
  }
  assert.throws(()=>normalizeIdentity('telegram','abc'));
  assert.throws(()=>normalizeIdentity('linkedin','alice'));
});
test('exact decimal amounts use integer stroop-scale arithmetic',()=>{
  assert.equal(parseAmount('1.0000001'),10_000_001n);
  assert.equal(formatAmount(10_000_001n),'1.0000001');
  assert.equal(formatAmount(25n*10_000_000n),'25.00');
  for(const v of ['0','-1','NaN','1e2','1.00000001','251','0.0000000',null,true]) assert.throws(()=>parseAmount(v));
});
test('identity commitments are bound to stable account, namespace and salt',()=>{
  const salt='01'.repeat(32);
  const x=identityCommitment('github','123456',salt);
  assert.equal(x,identityCommitment('github','123456',salt));
  assert.notEqual(x,identityCommitment('x','123456',salt));
  assert.notEqual(x,identityCommitment('github','123457',salt));
  assert.notEqual(x,identityCommitment('github','123456','10'.repeat(32)));
});
test('sandbox exposes honest mode, fixtures and 250.00 balance; no initial payment history',async t=>{
  const {client}=await setup(t);const a=client();
  const r=await a('/api/status');
  assert.equal(r.status,200);assert.equal(r.body.mode,'sandbox');assert.equal(r.body.network,'none');
  assert.equal(r.body.features.onchain,false);assert.equal(r.body.features.githubOAuth,'disabled');assert.equal(r.body.balance,'250.00');
  assert.match(r.setCookie,/HttpOnly; SameSite=Lax/);
  assert.deepEqual((await a('/api/payments')).body.payments,[]);
});
test('send to eligible unlinked fixture, challenge then claim; exact state transition with no double claim',async t=>{
  const {client}=await setup(t);const a=client();
  const s=await send(a,'@Alice','15.1234567');
  assert.equal(s.status,201);assert.equal(s.body.payment.status,'pending');assert.equal(s.body.payment.recipientId,'fixture:github:1001');
  assert.equal(s.body.payment.simulated,true);assert.equal(s.body.payment.transactionHash,null);
  assert.equal(s.body.balance,'234.8765433');
  const id=s.body.payment.id;
  const ch=(await challenge(a,id)).body.challenge;
  assert.equal(ch.paymentId,id);assert.equal(ch.wallet,'fixture-wallet:github:1001');
  const body={claimant:ch.claimant,challengeId:ch.id,proof:ch.proof,wallet:ch.wallet};
  const done=await claim(a,id,body);
  assert.equal(done.status,200);assert.equal(done.body.payment.status,'claimed');assert.equal(done.body.balance,'234.8765433');
  assert.equal((await claim(a,id,body)).status,409);
  assert.equal((await refund(a,id)).status,409);
  assert.equal((await a('/api/payments')).body.payments[0].status,'claimed');
});
test('linked fixture direct payment is modeled; unknown account is not claimable by bare assertion',async t=>{
  const {client}=await setup(t);const a=client();
  const s=await send(a,'bob','4');
  assert.equal(s.body.payment.status,'claimed');assert.equal(s.body.payment.recipientLinked,true);
  const u=await send(a,'not-yet','5');
  assert.equal(u.body.payment.status,'pending');
  assert.match(u.body.payment.recipientId,/^unresolved:/);
  assert.equal((await claim(a,u.body.payment.id,{claimant:'fixture:github:1001'})).status,403);
});
test('claims are bound to platform, wallet, payment and exact proof; cross-session access fails',async t=>{
  const {client}=await setup(t);const a=client(),b=client();
  const p=(await send(a,'alice')).body.payment;
  const p2=(await send(a,'alice','10')).body.payment;
  const x=(await send(a,'alice','1','x')).body.payment;
  assert.equal((await challenge(a,p.id,{claimant:'fixture:github:1002'})).status,403);
  assert.equal((await challenge(a,x.id,{claimant:'fixture:github:1001'})).status,403);
  assert.equal((await claim(b,p.id)).status,404);
  assert.equal((await refund(b,p.id)).status,404);
  const ch=(await challenge(a,p.id)).body.challenge;
  const proof={claimant:ch.claimant,challengeId:ch.id,proof:ch.proof,wallet:ch.wallet};
  assert.equal((await claim(a,p2.id,proof)).status,403);
  assert.equal((await claim(a,p.id,{...proof,wallet:'fixture-wallet:github:1002'})).status,403);
  assert.equal((await claim(a,p.id,{...proof,proof:'é'.repeat(ch.proof.length)})).status,403);
  assert.equal((await claim(a,p.id,{...proof,proof:'wrong'})).status,403);
  assert.equal((await claim(a,p.id,proof)).status,200);
});
test('expiry denies claims and allows original-session refunds exactly once',async t=>{
  const {client,tick}=await setup(t);const a=client();
  const p=(await send(a)).body.payment;
  const ch=(await challenge(a,p.id)).body.challenge;
  assert.equal((await refund(a,p.id)).status,409);
  tick(10_000);
  assert.equal((await claim(a,p.id,{claimant:ch.claimant,challengeId:ch.id,proof:ch.proof,wallet:ch.wallet})).body.error.code,'EXPIRED');
  assert.equal((await a('/api/payments')).body.payments[0].refundable,true);
  const r=await refund(a,p.id);
  assert.equal(r.status,200);assert.equal(r.body.payment.status,'refunded');assert.equal(r.body.balance,'250.00');
  assert.equal((await refund(a,p.id)).status,409);
});
test('insufficient balances, invalid assets and amounts and replay conflict fail, no double-debit',async t=>{
  const {client}=await setup(t);const a=client();
  const key={'Idempotency-Key':'pay-12345678'};
  const s=await send(a,'alice','200','github',key);
  assert.equal(s.status,201);
  const again=await send(a,'@Alice','200.00','github',key);
  assert.equal(again.status,200);assert.equal(again.body.payment.id,s.body.payment.id);assert.equal(again.body.balance,'50.00');
  assert.equal((await send(a,'alice','201','github',key)).body.error.code,'IDEMPOTENCY_CONFLICT');
  assert.equal((await send(a,'alice','51')).body.error.code,'INSUFFICIENT_BALANCE');
  for(const amount of ['0','-1','0.00000001']) assert.equal((await send(a,'alice',amount)).status,400);
  assert.equal((await a('/api/payments',{platform:'github',handle:'alice',amount:'1',asset:'XLM'})).status,400);
  assert.equal((await a('/api/payments')).body.payments.length,1);
});
test('fixture-only convenience path is explicit and cross-site POST is blocked',async t=>{
  const {client}=await setup(t);const a=client();
  assert.equal((await send(a,'alice','1','github',{origin:'https://evil.example'})).status,403);
  const p=(await send(a)).body.payment;
  assert.equal((await claim(a,p.id)).body.payment.status,'claimed');
});
test('real GitHub endpoints fail closed without explicit configured OAuth',async t=>{
  const {client}=await setup(t);const a=client();
  assert.equal((await a('/api/oauth/github/start',{handle:'alice'})).status,503);
  assert.equal((await a('/api/oauth/github/callback?state=anything&code=anything')).status,503);
  assert.equal((await a('/api/oauth/github/wallet-proof',{challengeId:'x',signature:'x'})).status,503);
});

// Generate a test-owned G address in-process, without any external account or keys.
function encodeStrKey(publicKey) {
  const key=Buffer.concat([Buffer.from([48]),publicKey]);
  let crc=0;
  for(const b of key){crc^=b<<8;for(let n=0;n<8;n++) crc=(crc&0x8000)?((crc<<1)^0x1021)&0xffff:(crc<<1)&0xffff;}
  const suffix=Buffer.alloc(2);suffix.writeUInt16LE(crc);
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let out='',buffer=0,bits=0;
  for(const byte of Buffer.concat([key,suffix])){
    buffer=((buffer<<8)|byte)&0xffff;bits+=8;
    while(bits>=5){bits-=5;out+=alphabet[(buffer>>bits)&31];}
  }
  if(bits)out+=alphabet[(buffer<<(5-bits))&31];
  return out;
}
test('wallet challenge checks real Ed25519 signature and rejects changed wallet or message',()=>{
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const address=encodeStrKey(publicKey.export({format:'der',type:'spki'}).subarray(-32));
  assert.equal(stellarPublicKey(address).export({format:'der',type:'spki'}).equals(publicKey.export({format:'der',type:'spki'})),true);
  const req={id:'id',platform:'github',stableId:'123',handle:'alice',wallet:address,nonce:'one',expiresAt:'2026-12-29T00:00:00Z'};
  const signature=sign(null,Buffer.from(walletChallengeMessage(req)),privateKey).toString('base64');
  assert.equal(checkStellarWalletProof(req,signature),true);
  assert.equal(checkStellarWalletProof({...req,nonce:'two'},signature),false);
  assert.equal(checkStellarWalletProof(req,'bad'),false);
});
test('configured OAuth uses PKCE, one-time state, stable verified ID and separate signed wallet proof (mock provider transport)',async t=>{
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const address=encodeStrKey(publicKey.export({format:'der',type:'spki'}).subarray(-32));
  let calls=[];
  const fakeFetch=async (url,opt)=>{
    calls.push({url,opt});
    if(url.includes('access_token')) return new Response(JSON.stringify({access_token:'fake-only'}),{status:200});
    if(url==='https://api.github.com/user') return new Response(JSON.stringify({login:'Alice',id:123456,type:'User'}),{status:200});
    throw new Error('unexpected URL');
  };
  const env={ENABLE_GITHUB_OAUTH:'1',GITHUB_CLIENT_ID:'test-client',GITHUB_CLIENT_SECRET:'test-secret',GITHUB_REDIRECT_URI:'http://localhost/api/oauth/github/callback'};
  const {client}=await setup(t,{env,fetchImpl:fakeFetch});const a=client(),b=client();
  const start=await a('/api/oauth/github/start',{handle:'alice',wallet:address});
  assert.equal(start.status,200);
  const url=new URL(start.body.authorizationUrl);
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  const state=url.searchParams.get('state');
  assert.equal((await b('/api/oauth/github/callback?state='+state+'&code=code')).status,403);
  const cb=await a('/api/oauth/github/callback?state='+state+'&code=code');
  assert.equal(cb.status,200);assert.equal(cb.body.verification,'github-account-verified');
  assert.equal(calls.length,2);
  assert.ok(calls[0].opt.body.get('code_verifier'));
  assert.equal(calls[1].opt.headers.Authorization,'Bearer fake-only');
  assert.equal((await a('/api/oauth/github/callback?state='+state+'&code=code')).status,403);
  const ch=cb.body.walletChallenge;
  const signature=sign(null,Buffer.from(ch.message),privateKey).toString('base64');
  const proof=await a('/api/oauth/github/wallet-proof',{challengeId:ch.id,signature});
  assert.equal(proof.status,200);assert.equal(proof.body.mode,'prepare-only');assert.equal(proof.body.verification,'github-and-wallet-proof-verified');
  assert.equal(proof.body.wallet,address);
  assert.equal((await a('/api/oauth/github/wallet-proof',{challengeId:ch.id,signature})).status,403);
  assert.deepEqual((await a('/api/payments')).body.payments,[]);
});
test('OAuth callback does not verify the wrong provider username or organization',async t=>{
  const {publicKey}=generateKeyPairSync('ed25519');
  const address=encodeStrKey(publicKey.export({format:'der',type:'spki'}).subarray(-32));
  let user={login:'mallory',id:999,type:'User'};
  const fakeFetch=async url=>new Response(JSON.stringify(url.includes('access_token')?{access_token:'fake'}:user),{status:200});
  const env={ENABLE_GITHUB_OAUTH:'1',GITHUB_CLIENT_ID:'test-client',GITHUB_CLIENT_SECRET:'test-secret',GITHUB_REDIRECT_URI:'http://localhost/api/oauth/github/callback'};
  const {client}=await setup(t,{env,fetchImpl:fakeFetch});const a=client();
  const attempt=async()=>{
    const s=await a('/api/oauth/github/start',{handle:'alice',wallet:address});
    return a('/api/oauth/github/callback?state='+new URL(s.body.authorizationUrl).searchParams.get('state')+'&code=code');
  };
  assert.equal((await attempt()).body.error.code,'IDENTITY_MISMATCH');
  user={login:'alice',id:123,type:'Organization'};
  assert.equal((await attempt()).status,502);
});

test('server-bound stable ID rejects recycled usernames and allows an original recipient who changed login',async()=>{
  const cfg={clientId:'test',clientSecret:'test',redirectUri:'http://localhost/api/oauth/github/callback'};
  const flow=createGithubAuthorization(cfg,{handle:'alice',wallet:'unused-fixture',sessionId:'test-server-only',expectedStableId:'123'});
  let user={login:'Alice',id:999,type:'User'};
  const transport=async url=>new Response(JSON.stringify(url.includes('access_token')?{access_token:'fake'}:user),{status:200});
  await assert.rejects(()=>exchangeGithubCode(cfg,flow,'code',transport),{code:'STABLE_ID_MISMATCH'});
  user={login:'Alice-Renamed',id:123,type:'User'};
  const proof=await exchangeGithubCode(cfg,flow,'code',transport);
  assert.deepEqual(proof,{platform:'github',stableId:'123',handle:'alice-renamed'});
});
