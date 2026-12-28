/**
 * Explicit, standalone end-to-end verification of the actual HTTP route.
 * This performs REAL STELLAR TESTNET transactions using faucet-funded,
 * synthetic, fresh ephemeral accounts and no mainnet assets/user keys.
 * It is intentionally not part of the offline test suite.
 *
 * node api/live-testnet-smoke.mjs --testnet-only claim
 * node api/live-testnet-smoke.mjs --testnet-only refund
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRelayServer } from './server.mjs';

const action=process.argv[3];
if(process.argv.length!==4||process.argv[2]!=='--testnet-only'||!['claim','refund'].includes(action)) {
  console.error('Usage: node api/live-testnet-smoke.mjs --testnet-only claim|refund');
  process.exit(2);
}
const secret=randomBytes(32).toString('base64url');
const authorization='Basic '+Buffer.from('preview:'+secret).toString('base64');
const server=createRelayServer({env:{HOST:'127.0.0.1',ENABLE_LIVE_TESTNET_DEMO:'1',PREVIEW_ACCESS_TOKEN:secret}});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
const base='http://127.0.0.1:'+server.address().port;
const route='/api/testnet/demo';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let cookie='',lastView;

async function request(path,body) {
  const response=await fetch(base+path,{
    method:body===undefined?'GET':'POST',
    headers:{authorization,cookie,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  });
  const setCookie=response.headers.get('set-cookie');
  if(setCookie)cookie=setCookie.split(';')[0];
  return {status:response.status,body:await response.json()};
}
async function ok(path,body) {
  const r=await request(path,body);
  assert(r.status>=200&&r.status<300,'HTTP request was rejected: '+r.body?.error?.code);
  return r.body;
}
async function reviewed(which) {
  const {review}=await ok(route+'/review',{action:which});
  assert.equal(review.action,which);
  return ok(route+'/confirm',{reviewId:review.id});
}
async function poll(target) {
  let stamp='';
  for(let i=0;i<200;i++) {
    const state=lastView=await ok(route);
    const next=[state.state,state.step,state.transactions.length,state.transactions.at(-1)?.status].join(' · ');
    if(next!==stamp){console.error(next);stamp=next;}
    if(state.state===target)return state;
    if(state.state==='error'||(target!=='pending'&&state.state==='pending'))throw new Error('Testnet action did not reach required terminal state');
    await sleep(2000);
  }
  throw new Error('Testnet action timed out; never auto-resubmit');
}

function assertTransfer(value,from,to,kind) {
  assert.deepEqual(value,{amount:'1.0000000',asset:'native test XLM',from,to,escrowEvent:kind});
}
try {
  assert.equal((await fetch(base+route)).status,401);
  const initial=await ok(route);
  assert.equal(initial.enabled,true);
  assert.equal(initial.state,'idle');
  assert.equal(initial.syntheticIdentity,true);
  await reviewed('open');
  const pending=await poll('pending');
  assert.equal(pending.amount,'1.00');
  assert.match(pending.depositHash,/^[a-f0-9]{64}$/);
  assertTransfer(pending.depositTransfer,pending.sender,pending.escrow,'opened');
  const early=await request(route+'/review',{action:'refund'});
  assert.equal(early.status,409);
  if(action==='refund') {
    const remaining=Math.max(0,Date.parse(pending.expiresAt)-Date.now()+8000);
    console.error('Waiting for Testnet ledger expiry:',Math.ceil(remaining/1000),'s');
    await sleep(remaining);
    assert.equal((await request(route+'/review',{action:'claim'})).status,409);
  }
  await reviewed(action);
  const settled=await poll(action==='claim'?'claimed':'refunded');
  assertTransfer(settled.settleTransfer,settled.escrow,action==='claim'?settled.recipient:settled.sender,'settled');
  assert.match(settled.settleHash,/^[a-f0-9]{64}$/);
  assert(settled.transactions.every(tx=>tx.status==='SUCCESS'));
  assert.equal(settled.postQuantumVerified,action==='claim');
  if(action==='claim')assert(settled.checks.filter(check=>check.passed).length>=3);
  assert.equal((await request(route+'/review',{action})).status,409);
  assert.deepEqual((await ok('/api/payments')).payments,[]);
  console.log(JSON.stringify({...settled,earlyRefundReviewDenied:true,
    repeatSettlementReviewDenied:true,sandboxPaymentHistoryUnchanged:true},null,2));
} catch(error) {
  // Last view includes only public ephemeral Testnet addresses and receipts.
  if(lastView)console.log(JSON.stringify(lastView,null,2));
  console.error('Live Testnet smoke failed:',error.message);
  process.exitCode=1;
} finally {
  server.close();
}
