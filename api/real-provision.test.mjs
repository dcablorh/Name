import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair,StrKey } from '@stellar/stellar-sdk';
import { createRelayServer } from './server.mjs';
const TOKEN='fixture-only-provision-token-not-a-live-secret';
const PREVIEW='fixture-preview-token-different-value-0123456789';
const env={NODE_ENV:'production',HOST:'127.0.0.1',ENABLE_REAL_TESTNET_PROVISION:'1',REAL_TESTNET_PROVISION_TOKEN:TOKEN,PREVIEW_ACCESS_TOKEN:PREVIEW,PUBLIC_REAL_TESTNET:'1'};
const contract=n=>StrKey.encodeContract(Buffer.alloc(32,n));
const publicResult={network:'Stellar Testnet',asset:'native test XLM',assetContract:contract(1),attesterContract:contract(2),escrowContract:contract(3),
 readSource:Keypair.random().publicKey(),configAndOwnerVerified:true,depositSubmitted:false,receipts:[{step:'Provision fixture',hash:'ab'.repeat(32),status:'SUCCESS',ledger:1,privateKey:'ignored'}],secret:'ignored'};
async function start(t,options={}) {
 const server=createRelayServer({env,...options});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 function client(auth='Bearer '+TOKEN){let cookie='';return async(path,body)=>{
   const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie,...(auth?{Authorization:auth}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const set=r.headers.get('set-cookie');if(set)cookie=set.split(';')[0];return {status:r.status,body:await r.json()};
 };}
 return {client,base};
}
const R='/api/admin/provision/';
test('private one-time explicit provisioning route uses dedicated token, not shared preview token, no secrets in output',async t=>{
 let count=0,release;
 const waiter=new Promise(r=>{release=r;});const logged=[];
 const {client,base}=await start(t,{provisionLogger:v=>logged.push(v),realProvisioner:async({onProgress})=>{
   count++;onProgress({step:'Deploy fixture',hash:'ab'.repeat(32),status:'SUBMITTING',privateKey:'never-return'});await waiter;return publicResult;
 }});
 const page=await fetch(base+'/admin/testnet-provision');assert.equal(page.status,200);
 const html=await page.text();assert(!html.includes(TOKEN));assert(html.includes('type="password"'));
 const a=client(),b=client(),wrong=client('Basic '+Buffer.from('preview:'+PREVIEW).toString('base64'));
 assert.equal((await wrong(R+'status')).status,401);
 assert.equal((await client(false)(R+'review',{action:'provision-testnet'})).status,401);
 assert.equal(count,0);
 const reviewed=await a(R+'review',{action:'provision-testnet'});
 assert.equal(reviewed.status,200);assert.equal(count,0);
 assert.equal((await b(R+'confirm',{reviewId:reviewed.body.reviewId})).status,403);
 assert.equal((await a(R+'confirm',{reviewId:reviewed.body.reviewId,privateKey:'not accepted'})).status,400);
 assert.equal((await a(R+'confirm',{reviewId:reviewed.body.reviewId})).status,202);
 assert.equal(count,1);assert.equal((await a(R+'status')).body.state,'running');
 assert.equal((await a(R+'review',{action:'provision-testnet'})).status,409);
 assert.equal((await a(R+'confirm',{reviewId:reviewed.body.reviewId})).status,403);
 release();await new Promise(r=>setImmediate(r));
 const done=await a(R+'status');assert.equal(done.body.state,'complete');assert.equal(done.body.result.escrowContract,publicResult.escrowContract);
 assert.equal(count,1);
 const publicText=JSON.stringify([done.body,logged]);for(const sensitive of [TOKEN,PREVIEW,'privateKey','never-return','ignored'])assert(!publicText.includes(sensitive));
});
test('provisioning defaults disabled and remains disabled if token equals preview token or contracts already configured',async t=>{
 for(const opts of [{ENABLE_REAL_TESTNET_PROVISION:'0'},{REAL_TESTNET_PROVISION_TOKEN:PREVIEW},{REAL_IDENTITY_ESCROW_CONTRACT:contract(1)}]){
   const {client,base}=await start(t,{env:{...env,...opts},realProvisioner:()=>{throw Error('must not run')}});
   assert.equal((await fetch(base+'/admin/testnet-provision')).status,404);assert.equal((await client()(R+'status')).status,404);
 }
});
