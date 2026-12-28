import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createRelayServer } from './server.mjs';
import { provisionPostgresSocialDirectory,bindPostgresSocialDirectoryRealms } from './real-social-directory-postgres.mjs';
const TOKEN='fixture-directory-provision-token-distinct-012345';
const ESCROW_TOKEN='fixture-escrow-provision-token-distinct-987654';
const PREVIEW='fixture-preview-token-distinct-0123456789';
const URL='postgresql://fixture:secret@localhost/directory';
const SECRET='cd'.repeat(32),EPOCH='private_fixture_epoch_20261228';
const env={NODE_ENV:'production',HOST:'127.0.0.1',ENABLE_SOCIAL_DIRECTORY_PROVISION:'1',REAL_SOCIAL_DIRECTORY_PROVISION_TOKEN:TOKEN,
  REAL_TESTNET_PROVISION_TOKEN:ESCROW_TOKEN,PREVIEW_ACCESS_TOKEN:PREVIEW,PUBLIC_REAL_TESTNET:'1',
  REAL_SOCIAL_DIRECTORY_DURABLE:'1',REAL_SOCIAL_DIRECTORY_DATABASE_URL:URL,REAL_SOCIAL_DIRECTORY_SECRET_HEX:SECRET,REAL_SOCIAL_DIRECTORY_EPOCH:EPOCH};
async function start(t,options={}) {
 const server=createRelayServer({env,...options});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 function client(auth='Bearer '+TOKEN){let cookie='';return async(path,body)=>{
   const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie,...(auth?{Authorization:auth}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const set=r.headers.get('set-cookie');if(set)cookie=set.split(';')[0];return {status:r.status,body:await r.json()};
 };}
 return {client,base};
}
const R='/api/admin/social-directory-provision/';
test('dedicated initialization token, explicit one-time review and atomic empty PostgreSQL schema, no sensitive output',async t=>{
 const db=new PGlite();const pool={connect:async()=>({query:(...args)=>db.query(...args),release(){}})};
 try{
  let count=0;const logs=[];
  const {client,base}=await start(t,{directoryProvisionLogger:v=>logs.push(v),directoryProvisioner:async cfg=>{count++;assert.equal(cfg.databaseUrl,URL);await provisionPostgresSocialDirectory({...cfg,pool});}});
  const page=await fetch(base+'/admin/social-directory-provision');assert.equal(page.status,200);const html=await page.text();assert(!html.includes(TOKEN));assert(!html.includes(URL));
  const a=client(),b=client();assert.equal((await client('Bearer '+ESCROW_TOKEN)(R+'status')).status,401);
  assert.equal((await client('Basic '+Buffer.from('preview:'+PREVIEW).toString('base64'))(R+'status')).status,401);
  await assert.rejects(db.query('SELECT * FROM tagnym_directory_meta'));assert.equal(count,0);
  const reviewed=await a(R+'review',{action:'initialize-empty-directory'});assert.equal(reviewed.status,200);assert.equal(count,0);
  assert.equal((await b(R+'confirm',{reviewId:reviewed.body.reviewId})).status,403);
  assert.equal((await a(R+'confirm',{reviewId:reviewed.body.reviewId,databaseUrl:URL})).status,400);
  assert.equal((await a(R+'confirm',{reviewId:reviewed.body.reviewId})).status,202);assert.equal(count,1);
  let done;for(let i=0;i<120;i++){done=await a(R+'status');if(done.body.state!=='running')break;await new Promise(r=>setTimeout(r,50));}
  assert.equal(done.body.state,'complete');assert.equal((await db.query('SELECT * FROM tagnym_directory_meta')).rows.length,1);
  assert.equal((await a(R+'review',{action:'initialize-empty-directory'})).status,409);assert.equal(count,1);
  const output=JSON.stringify([done.body,logs]);for(const value of [TOKEN,PREVIEW,ESCROW_TOKEN,SECRET,EPOCH,URL])assert(!output.includes(value));
  const previous=(await db.query('SELECT * FROM tagnym_directory_meta')).rows;
  const restarted=await start(t,{directoryProvisionLogger:v=>logs.push(v),directoryProvisioner:cfg=>provisionPostgresSocialDirectory({...cfg,pool})});
  const c=restarted.client(),again=await c(R+'review',{action:'initialize-empty-directory'});
  assert.equal((await c(R+'confirm',{reviewId:again.body.reviewId})).status,202);
  let rejected;for(let i=0;i<120;i++){rejected=await c(R+'status');if(rejected.body.state!=='running')break;await new Promise(r=>setTimeout(r,50));}
  assert.equal(rejected.body.state,'failed');assert.deepEqual((await db.query('SELECT * FROM tagnym_directory_meta')).rows,previous);
 }finally{await db.close()}
});
test('directory initialization disabled on missing/invalid config or shared token; no fallback to filesystem',async t=>{
 for(const patch of [{ENABLE_SOCIAL_DIRECTORY_PROVISION:'0'},{REAL_SOCIAL_DIRECTORY_PROVISION_TOKEN:PREVIEW},{REAL_SOCIAL_DIRECTORY_PROVISION_TOKEN:ESCROW_TOKEN},{REAL_SOCIAL_DIRECTORY_DATABASE_URL:''},{REAL_SOCIAL_DIRECTORY_SECRET_HEX:'invalid'}]){
  const {client,base}=await start(t,{env:{...env,...patch},directoryProvisioner:()=>{throw Error('must not execute')}});
  assert.equal((await fetch(base+'/admin/social-directory-provision')).status,404);assert.equal((await client()(R+'status')).status,404);
 }
});

test('hosted explicit additive realm operation binds later provider without writing user rows or resetting previous realm',async t=>{
 const db=new PGlite();const pool={connect:async()=>({query:(...args)=>db.query(...args),release(){}})};
 try{
  await provisionPostgresSocialDirectory({pool,secretHex:SECRET,epoch:EPOCH,realms:{telegram:'disabled',tiktok:'disabled'}});
  assert.equal((await db.query('SELECT * FROM tagnym_directory_realms')).rows.length,0);
  let count=0;const logs=[];
  const opts={env:{...env,REAL_TELEGRAM_CLIENT_ID:'12345'},directoryProvisionLogger:v=>logs.push(v),
   directoryRealmBinder:cfg=>{count++;return bindPostgresSocialDirectoryRealms({...cfg,pool})}};
  const {client}=await start(t,opts),a=client();
  const reviewed=await a(R+'review',{action:'bind-provider-realms'});assert.equal(reviewed.status,200);assert.equal(count,0);
  assert.equal((await a(R+'confirm',{reviewId:reviewed.body.reviewId})).status,202);
  let ready;for(let i=0;i<120;i++){ready=await a(R+'status');if(ready.body.state!=='running')break;await new Promise(r=>setTimeout(r,50));}
  assert.equal(ready.body.state,'complete');assert.equal(ready.body.action,'bind-provider-realms');
  assert.deepEqual((await db.query('SELECT * FROM tagnym_directory_realms')).rows,[{platform:'telegram',realm:'12345'}]);
  assert.equal((await db.query('SELECT * FROM tagnym_social_directory')).rows.length,0);
  const restarted=await start(t,{...opts,env:{...opts.env,REAL_TELEGRAM_CLIENT_ID:'67890',REAL_TIKTOK_CLIENT_ID:'app2'}});
  const b=restarted.client(),second=await b(R+'review',{action:'bind-provider-realms'});
  assert.equal((await b(R+'confirm',{reviewId:second.body.reviewId})).status,202);
  let failed;for(let i=0;i<120;i++){failed=await b(R+'status');if(failed.body.state!=='running')break;await new Promise(r=>setTimeout(r,50));}
  assert.equal(failed.body.state,'failed');assert.deepEqual((await db.query('SELECT * FROM tagnym_directory_realms')).rows,[{platform:'telegram',realm:'12345'}]);
  assert(!JSON.stringify(logs).includes('12345'));
 }finally{await db.close()}
});
