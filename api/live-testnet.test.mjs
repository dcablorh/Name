import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRelayServer } from './server.mjs';
import { createLiveDemoService, previewAccessConfig, checkPreviewAccess } from './live-testnet.mjs';

const longToken='local-test-only-credential-0123456789abcdefghijklmnopqrstuvwxyz';
const auth='Basic '+Buffer.from('preview:'+longToken).toString('base64');
const wait=ms=>new Promise(r=>setTimeout(r,ms));

function fakeRunner(now,stats) {
  return async ({onProgress})=>{
    stats.created++;
    onProgress({sender:'test-only-sender',recipient:'test-only-recipient',paymentId:'1'.repeat(64),protocolVersion:30});
    return {
      async open() {
        stats.open++;
        const hash='a'.repeat(64);
        onProgress({transaction:{step:'Deposit fixture',hash,status:'SUCCESS',ledger:100}});
        return {escrow:'test-only-escrow',pqAccount:'test-only-pq',depositHash:hash,expiresAt:new Date(now()+180_000).toISOString(),
          transfer:{amount:'1.0000000',asset:'native test XLM'}};
      },
      async claim() {
        stats.claim++;
        const hash='b'.repeat(64);
        onProgress({transaction:{step:'Claim fixture',hash,status:'SUCCESS',ledger:101}});
        return {settleHash:hash,transfer:{amount:'1.0000000',asset:'native test XLM'},postQuantumVerified:true};
      },
      async refund() {
        stats.refund++;
        const hash='c'.repeat(64);
        onProgress({transaction:{step:'Refund fixture',hash,status:'SUCCESS',ledger:101}});
        return {settleHash:hash,transfer:{amount:'1.0000000',asset:'native test XLM'},postQuantumVerified:false};
      }
    };
  };
}

async function setup(t,{env={},runnerFactory,config=true}={}) {
  let time=Date.UTC(2026,11,28,22,0);
  const stats={created:0,open:0,claim:0,refund:0};
  const now=()=>time;
  const server=createRelayServer({env:config?{ENABLE_LIVE_TESTNET_DEMO:'1',PREVIEW_ACCESS_TOKEN:longToken,...env}:env,
    now,liveRunnerFactory:runnerFactory??fakeRunner(now,stats)});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port;
  function client(credential=config?auth:undefined) {
    let cookie='';
    return async (path,body,headers={})=>{
      const response=await fetch(base+path,{method:body===undefined?'GET':'POST',
        headers:{cookie,...(credential?{Authorization:credential}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},
        ...(body===undefined?{}:{body:JSON.stringify(body)})});
      const setCookie=response.headers.get('set-cookie');
      if(setCookie)cookie=setCookie.split(';')[0];
      return {status:response.status,body:await response.json(),headers:response.headers};
    };
  }
  return {client,tick:ms=>{time+=ms;},stats,now};
}
const route='/api/testnet/demo';
const review=(a,action)=>a(route+'/review',{action});
const confirm=(a,id)=>a(route+'/confirm',{reviewId:id});
async function getState(a,state) {
  for(let n=0;n<20;n++){const response=await a(route);if(response.body.state===state)return response.body;await wait(5);}
  throw new Error('Expected state '+state);
}
async function open(a) {
  const r=await review(a,'open');
  assert.equal(r.status,200);
  const c=await confirm(a,r.body.review.id);
  assert.equal(c.status,202);
  return getState(a,'pending');
}

test('live mutation fails closed without a private gate or explicit loopback setup',async t=>{
  const {client,stats}=await setup(t,{config:false,env:{ENABLE_LIVE_TESTNET_DEMO:'1'}});
  const a=client();
  const d=await a(route);
  assert.equal(d.status,200);assert.equal(d.body.enabled,false);assert.equal(d.body.actions.open,false);
  assert.equal((await review(a,'open')).status,503);
  assert.equal(stats.created,0);
  assert.equal(previewAccessConfig({ENABLE_LIVE_TESTNET_DEMO:'1',HOST:'0.0.0.0',ALLOW_UNAUTHENTICATED_LOCAL_TESTNET_DEMO:'1'}).enabled,false);
  assert.equal(previewAccessConfig({ENABLE_LIVE_TESTNET_DEMO:'1',HOST:'127.0.0.1',ALLOW_UNAUTHENTICATED_LOCAL_TESTNET_DEMO:'1'}).enabled,true);
  assert.throws(()=>previewAccessConfig({PREVIEW_ACCESS_TOKEN:'weak'}));
});

test('private preview gate covers static and API routes; secret not echoed',async t=>{
  const {client}=await setup(t);
  const unauthorized=client('Basic '+Buffer.from('preview:wrong').toString('base64'));
  for(const path of ['/',route,'/api/status','/api/evidence']) {
    const r=await unauthorized(path);assert.equal(r.status,401);assert.match(r.headers.get('www-authenticate'),/Basic realm/);
    assert.equal(JSON.stringify(r.body).includes(longToken),false);
  }
  const health=await unauthorized('/healthz');assert.equal(health.status,200);assert.deepEqual(health.body,{ok:true});
  const authorized=client();
  const r=await authorized(route);assert.equal(r.status,200);assert.equal(r.body.enabled,true);
  assert.equal(JSON.stringify(r.body).includes(longToken),false);
  const cfg=previewAccessConfig({PREVIEW_ACCESS_TOKEN:longToken});
  assert.equal(checkPreviewAccess({headers:{authorization:auth}},cfg),true);
  assert.equal(checkPreviewAccess({headers:{authorization:'Basic '+Buffer.from('other:'+longToken).toString('base64')}},cfg),false);
});

test('open requires current one-time same-session review; unreviewed and arbitrary operands are rejected',async t=>{
  const {client,stats}=await setup(t);
  const a=client(),b=client();
  assert.equal((await confirm(a,'A'.repeat(43))).status,403);
  assert.equal((await a(route+'/review',{action:'open',wallet:'victim'})).status,400);
  const first=await review(a,'open');const second=await review(a,'open');
  assert.equal(stats.created,0);
  assert.equal((await confirm(a,first.body.review.id)).status,403);
  assert.equal((await confirm(b,second.body.review.id)).status,403);
  assert.equal((await a(route+'/confirm',{reviewId:second.body.review.id,amount:1000})).status,400);
  assert.equal((await a(route+'/confirm',{reviewId:second.body.review.id},{origin:'https://evil.example'})).status,403);
  assert.equal((await confirm(a,second.body.review.id)).status,202);
  const p=await getState(a,'pending');
  assert.equal(p.asset,'test XLM');assert.equal(p.syntheticIdentity,true);assert.equal(p.amount,'1.00');
  assert.equal(p.actions.claim,true);assert.equal(stats.open,1);
  assert.equal((await confirm(a,second.body.review.id)).status,403);
  assert.equal((await b(route)).body.state,'idle');assert.equal((await b(route)).body.depositHash,null);
  // User's original sandbox ledger is isolated from the Testnet demo.
  assert.deepEqual((await a('/api/payments')).body.payments,[]);
});

test('claim confirmation binds review to pending state; duplicate and early refunds blocked',async t=>{
  const {client,stats}=await setup(t);const a=client();
  await open(a);
  assert.equal((await review(a,'refund')).status,409);
  const r=await review(a,'claim');assert.equal(stats.claim,0);
  assert.equal((await confirm(a,r.body.review.id)).status,202);
  const result=await getState(a,'claimed');
  assert.equal(result.postQuantumVerified,true);assert.equal(result.settleHash,'b'.repeat(64));assert.equal(stats.claim,1);
  assert.equal((await confirm(a,r.body.review.id)).status,403);
  assert.equal((await review(a,'claim')).status,409);
});

test('one-time review expires and pending payment allows refund only after deadline',async t=>{
  const {client,tick,stats}=await setup(t);const a=client();
  const old=await review(a,'open');tick(60_000);
  assert.equal((await confirm(a,old.body.review.id)).status,403);
  await open(a);
  tick(180_000);
  const d=await a(route);assert.equal(d.body.actions.claim,false);assert.equal(d.body.actions.refund,true);
  assert.equal((await review(a,'claim')).status,409);
  const r=await review(a,'refund');
  assert.equal((await confirm(a,r.body.review.id)).status,202);
  const result=await getState(a,'refunded');
  assert.equal(result.postQuantumVerified,false);assert.equal(result.settleHash,'c'.repeat(64));assert.equal(stats.refund,1);
  assert.equal((await confirm(a,r.body.review.id)).status,403);
});

test('three new live runs per source IP per hour; new sessions cannot bypass limit',async t=>{
  const {client,stats}=await setup(t);
  for(let n=0;n<3;n++) {
    const a=client();await open(a);
    const r=await review(a,'claim');await confirm(a,r.body.review.id);await getState(a,'claimed');
  }
  const next=client(),r=await review(next,'open');
  assert.equal((await confirm(next,r.body.review.id)).status,429);
  assert.equal(stats.created,3);
});

test('bounded active jobs and no settlement retry after unknown transaction',async()=>{
  let time=Date.UTC(2026,11,28,22,0),resolveOpen;
  const blocker=new Promise(r=>{resolveOpen=r;});
  const runnerFactory=async({onProgress})=>({
    async open(){await blocker;return {expiresAt:new Date(time+180_000).toISOString()};},
    async claim(){onProgress({transaction:{step:'claim',hash:'e'.repeat(64),status:'UNKNOWN'}});throw new Error('transport timeout');}
  });
  const service=createLiveDemoService({enabled:true,now:()=>time,runnerFactory});
  try {
    for(const id of ['a','b']){const r=service.review(id,{action:'open'});service.confirm(id,id,{reviewId:r.review.id});}
    const third=service.review('c',{action:'open'});
    assert.throws(()=>service.confirm('c','c',{reviewId:third.review.id}),{code:'TESTNET_BUSY'});
    resolveOpen();await wait(10);
    const r=service.review('a',{action:'claim'});service.confirm('a','a',{reviewId:r.review.id});await wait(10);
    const d=service.view('a');assert.equal(d.state,'error');assert.equal(d.transactions.at(-1).status,'UNKNOWN');
    assert.equal(d.actions.claim,false);assert.throws(()=>service.review('a',{action:'claim'}),{code:'ACTION_UNAVAILABLE'});
  } finally {service.close();}
});
