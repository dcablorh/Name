import test from 'node:test';
import assert from 'node:assert/strict';
import {createRelayServer} from './server.mjs';
import {normalizeIdentity} from './identity.mjs';
import {parseRealAmount,formatRealAmount} from './real-payment-service.mjs';
import {previewAccessConfig,checkPreviewAccess} from './preview-access.mjs';
const token='test-only-preview-credential-0123456789';
async function setup(t,env={}){
 const server=createRelayServer({env});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 return async(path,body,headers={})=>{
   const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
   return {status:r.status,body:await r.json(),headers:r.headers};
 };
}
test('normalization is platform-specific and rejects malformed usernames',()=>{
 assert.deepEqual(normalizeIdentity('github',' @Alice '),{platform:'github',handle:'alice',key:'github:alice'});
 for(const v of ['@alice--bob','-alice','alice@then','álice','https://github.com/alice','<script>',''])assert.throws(()=>normalizeIdentity('github',v));
 assert.throws(()=>normalizeIdentity('telegram','abc'));assert.throws(()=>normalizeIdentity('linkedin','alice'));
});
test('real amounts are exact 7-decimal base units; no floating-point or over-cap input',()=>{
 assert.equal(parseRealAmount('1.0000001'),10_000_001n);assert.equal(formatRealAmount(10_000_001n),'1.0000001');
 assert.equal(formatRealAmount(25n*10_000_000n),'25.0000000');
 for(const v of ['0','-1','NaN','1e2','1.00000001','26','0.0000000',null,true])assert.throws(()=>parseRealAmount(v));
});
test('server always real Testnet only, including local and old flag values; retired endpoints not found',async t=>{
 const call=await setup(t,{TESTNET_ONLY_UI:'0',ENABLE_LIVE_TESTNET_DEMO:'1',SANDBOX_TTL_SECONDS:'10'});
 const health=await call('/healthz');assert.deepEqual(health.body,{ok:true});
 const status=await call('/api/status');assert.equal(status.body.mode,'testnet');assert.equal(status.body.network,'Stellar Testnet');
 assert.equal(status.body.simulated,false);assert.equal(status.body.real.enabled,false);assert.equal(status.body.realUsdc.enabled,false);
 for(const field of ['balance','fixtures','payments','session'])assert.equal(Object.hasOwn(status.body,field),false);
 for(const [path,body] of [['/api/payments',undefined],['/api/payments',{}],['/api/payments/00000000-0000-0000-0000-000000000001/claim',{}],['/api/testnet/demo',undefined],['/api/testnet/demo/review',{}],['/api/testnet/demo/confirm',{}],['/api/oauth/github/start',{}]])
   assert.equal((await call(path,body)).status,404);
 const evidence=await call('/api/evidence');assert.equal(evidence.status,200);assert.equal(evidence.body.verified,true);assert.equal(evidence.body.network,'Stellar Testnet');
 assert.match(evidence.body.scope,/historical testnet evidence/);
});
test('private gate timing-safe canonical Basic auth; health is public, no status leak',async t=>{
 const call=await setup(t,{PREVIEW_ACCESS_TOKEN:token});assert.equal((await call('/healthz')).status,200);
 assert.equal((await call('/api/status')).status,401);
 const auth='Basic '+Buffer.from('preview:'+token).toString('base64');
 assert.equal((await call('/api/status',undefined,{Authorization:auth})).status,200);
 const gate=previewAccessConfig({PREVIEW_ACCESS_TOKEN:token});
 assert(checkPreviewAccess({headers:{authorization:auth}},gate));assert(!checkPreviewAccess({headers:{authorization:auth+'='}},gate));
 assert.throws(()=>previewAccessConfig({PREVIEW_ACCESS_TOKEN:'short'}));
});
