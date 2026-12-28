import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,StrKey} from '@stellar/stellar-sdk';
import {createUsdcProvisionService,usdcProvisionPage} from './real-usdc-provision.mjs';
import {USDC_TESTNET_SAC} from '../stellar/testnet-usdc-policy.mjs';
const C=n=>StrKey.encodeContract(Buffer.alloc(32,n));
const TOKEN='public-test-token-usdc-'.padEnd(40,'u'),PREVIEW='public-test-preview-'.padEnd(40,'p'),XLM='public-test-xlm-token-'.padEnd(40,'x');
const env={ENABLE_USDC_TESTNET_PROVISION:'1',USDC_TESTNET_PROVISION_TOKEN:TOKEN,PREVIEW_ACCESS_TOKEN:PREVIEW,REAL_TESTNET_PROVISION_TOKEN:XLM,
  REAL_IDENTITY_ESCROW_CONTRACT:C(81),REAL_IDENTITY_ATTESTER_CONTRACT:C(82)};
const req=t=>({headers:{authorization:t?'Bearer '+t:undefined}});
const authorized=req(TOKEN);
const receipt={network:'Stellar Testnet',asset:'native test USDC',assetContract:USDC_TESTNET_SAC,escrowContract:C(83),attesterContract:C(84),
  readSource:Keypair.random().publicKey(),configAndOwnerVerified:true,depositSubmitted:false,transferSubmitted:false,
  receipts:['Fund temporary USDC deployer','Deploy separate USDC ML-DSA attester','Deploy separate USDC escrow'].map((step,i)=>({step,status:'SUCCESS',hash:String(i+1).repeat(64),ledger:100+i}))};
const next=()=>new Promise(r=>setImmediate(r));
test('USDC admin is disabled by default, rejects reused credentials and already deployed/active routes',()=>{
  for(const e of [{},{...env,USDC_TESTNET_PROVISION_TOKEN:PREVIEW},{...env,USDC_TESTNET_PROVISION_TOKEN:XLM},
    {...env,ENABLE_REAL_TESTNET_PROVISION:'1'},{...env,ENABLE_USDC_IDENTITY_TESTNET:'1'},
    {...env,USDC_IDENTITY_ESCROW_CONTRACT:C(2)},{...env,USDC_IDENTITY_ATTESTER_CONTRACT:C(3)},
    {...env,REAL_SOCIAL_DIRECTORY_PROVISION_TOKEN:TOKEN}]){
    const s=createUsdcProvisionService({env:e,provisioner:()=>{throw Error('must not run')}});
    assert.equal(s.enabled,false);assert.throws(()=>s.view(authorized),{code:'USDC_PROVISION_DISABLED'});
  }
});
test('USDC admin requires dedicated token, exact same-session review and confirm; no startup action or secret output',async()=>{
  let calls=0,release;const wait=new Promise(r=>release=r),logged=[];
  const s=createUsdcProvisionService({env,logger:v=>logged.push(v),provisioner:async({onProgress})=>{
    calls++;onProgress({step:'Deploy separate USDC escrow',hash:'4'.repeat(64),status:'SUBMITTING',privateKey:'do-not-expose'});
    onProgress({step:TOKEN,privateKey:'do-not-expose'});await wait;return {...receipt,privateKey:'do-not-expose'};
  }});
  assert.equal(s.enabled,true);assert.equal(calls,0);
  assert.throws(()=>s.view(req(PREVIEW)),{code:'USDC_PROVISION_AUTH_REQUIRED'});
  assert.throws(()=>s.view(req(XLM)),{code:'USDC_PROVISION_AUTH_REQUIRED'});
  assert.throws(()=>s.makeReview(authorized,'session-a',{action:'provision-testnet'}),{code:'INVALID_REQUEST'});
  const review=s.makeReview(authorized,'session-a',{action:'provision-usdc-testnet'});
  assert.equal(calls,0);assert.equal(review.assetContract,USDC_TESTNET_SAC);
  assert.throws(()=>s.confirm(authorized,'session-b',{reviewId:review.reviewId}),{code:'INVALID_USDC_PROVISION_REVIEW'});
  assert.throws(()=>s.confirm(authorized,'session-a',{reviewId:review.reviewId,network:'mainnet'}),{code:'INVALID_REQUEST'});
  assert.equal(s.confirm(authorized,'session-a',{reviewId:review.reviewId}).state,'running');
  await next();assert.equal(calls,1);
  assert.throws(()=>s.confirm(authorized,'session-a',{reviewId:review.reviewId}),{code:'INVALID_USDC_PROVISION_REVIEW'});
  assert.throws(()=>s.makeReview(authorized,'session-a',{action:'provision-usdc-testnet'}),{code:'USDC_PROVISION_ALREADY_STARTED'});
  release();await next();
  const result=s.view(authorized);assert.equal(result.state,'complete');assert.deepEqual(result.result,receipt);
  const evidence=JSON.stringify([result,logged]);
  for(const forbidden of [TOKEN,PREVIEW,XLM,'privateKey','do-not-expose'])assert(!evidence.includes(forbidden));
  assert.equal(result.progress.length,1);assert.equal(calls,1);
});
test('expired review and wrong token are blocked; provisioning result cannot reuse XLM contracts',async()=>{
  let now=1000,calls=0;
  const s=createUsdcProvisionService({env,now:()=>now,logger:()=>{},provisioner:async()=>{calls++;return {...receipt,escrowContract:env.REAL_IDENTITY_ESCROW_CONTRACT}}});
  const first=s.makeReview(authorized,'a',{action:'provision-usdc-testnet'});
  now+=120001;assert.throws(()=>s.confirm(authorized,'a',{reviewId:first.reviewId}),{code:'INVALID_USDC_PROVISION_REVIEW'});
  assert.equal(calls,0);
  const nextReview=s.makeReview(authorized,'a',{action:'provision-usdc-testnet'});
  s.confirm(authorized,'a',{reviewId:nextReview.reviewId});await next();
  assert.equal(s.view(authorized).state,'failed');assert.equal(s.view(authorized).result,null);assert.equal(calls,1);
});
test('USDC provisioning page is no-store and has only dedicated route and explicit review-confirm flow',()=>{
  let headers,body;
  usdcProvisionPage({writeHead:(status,h)=>{assert.equal(status,200);headers=h;},end:s=>body=s});
  assert.equal(headers['Cache-Control'],'no-store');assert(headers['Content-Security-Policy'].includes("frame-ancestors 'none'"));
  assert(body.includes('/api/admin/usdc-provision/'));assert(body.includes('type="password"'));assert(body.includes('provision-usdc-testnet'));
  assert(!body.includes(TOKEN));assert(!body.includes(PREVIEW));assert(!body.includes(XLM));
});
