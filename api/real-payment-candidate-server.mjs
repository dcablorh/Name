/**
 * Shared real Testnet router plus isolated private development entrypoint.
 * The main application mounts this same route after access and origin checks.
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError } from './identity.mjs';
import { previewAccessConfig, checkPreviewAccess, isLoopback } from './preview-access.mjs';
import { realProviderConfig, realProviderPublicStatus, createRealPaymentService, adapterReadiness } from './real-payment-service.mjs';
import { createSocialDirectory } from './real-social-directory.mjs';
import { createPostgresSocialDirectory } from './real-social-directory-postgres.mjs';

const COOKIE='tagnym_real_session';
const SESSION_LIFE=24*60*60_000;
const MAX_BODY=48*1024;
const fail=(status,code,message)=>{throw new ApiError(status,code,message);};
function json(res,status,body) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if(!req.headers['content-type']?.toLowerCase().startsWith('application/json'))fail(415,'CONTENT_TYPE','Use JSON.');
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)fail(413,'BODY_TOO_LARGE','Request is too large.');chunks.push(chunk);}
  let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail(400,'INVALID_JSON','Invalid JSON.');}
  if(!value||typeof value!=='object'||Array.isArray(value))fail(400,'INVALID_JSON','Send a JSON object.');
  return value;
}

function singleQuery(url,key) {
  const values=url.searchParams.getAll(key);
  if(values.length>1)fail(400,'INVALID_QUERY','Unexpected repeated query parameter.');
  return values[0]??null;
}

export async function createRealPaymentRouter({config,adapter,fetchImpl,directoryFactory,providerQuota,now=Date.now,prefix='/api/real',asset='XLM'}={}) {
  if(!['/api/real','/api/real-usdc'].includes(prefix)||!['XLM','USDC'].includes(asset)||((prefix==='/api/real-usdc')!==(asset==='USDC')))throw new Error('Invalid real payment route scope');
  let directory;
  if(config?.directoryConfig)try{
    const factory=directoryFactory??(config.directoryConfig.kind==='postgres'?createPostgresSocialDirectory:createSocialDirectory);
    directory=await factory({...config.directoryConfig,now});
  }catch{/* Never initialize missing schema or fall back to SQLite; existing claims do not require the directory. */}
  const service=config&&adapter?createRealPaymentService({config,adapter,directory,providerQuota,fetchImpl,now}):null;
  const status=async()=>{const r=await adapterReadiness(service?adapter:null);return realProviderPublicStatus(config,r.canReadRefund,r.canAttest,!!directory,{asset});};
  async function handle({req,res,url,sessionId,ip,readBody=readJson,send=json}) {
    const path=url.pathname,method=req.method;
    if(!path.startsWith(prefix+'/'))return false;
    const route=path.slice(prefix.length);
    if(method==='GET'&&route==='/status'){send(res,200,await status());return true;}
    if(!service)fail(503,'REAL_TESTNET_DISABLED','The real identity Testnet route is not configured.');
    const body=()=>readBody(req);
    const matchPayment=route.match(/^\/payment\/(G[A-Z2-7]{55})\/([a-f0-9]{64})$/);
    const matchClaim=route.match(/^\/claim\/status\/(G[A-Z2-7]{55})\/([a-f0-9]{64})$/);
    const matchHash=route.match(/^\/transaction\/([a-f0-9]{64})$/);
    let output;
    const matchEnrollment=route.match(/^\/directory\/enroll\/status\/(telegram|tiktok)$/);
    if(method==='GET'&&matchEnrollment)output=await service.enrollStatus(sessionId,matchEnrollment[1]);
    else if(method==='POST'&&route==='/directory/enroll/start')output=await service.enrollStart(sessionId,ip,await body());
    else if(method==='GET'&&matchPayment) output=await service.getPayment(sessionId,matchPayment[1],matchPayment[2]);
    else if(method==='GET'&&matchClaim)output=service.claimStatus(sessionId,matchClaim[1],matchClaim[2]);
    else if(method==='GET'&&matchHash)output=await service.transaction(sessionId,matchHash[1]);
    else if(method==='POST'&&route==='/recipient/resolve')output=await service.previewRecipient(sessionId,ip,await body());
    else if(method==='POST'&&route==='/open/review')output=await service.openReview(sessionId,ip,await body());
    else if(method==='POST'&&route==='/claim/start')output=await service.claimStart(sessionId,ip,await body());
    else if(method==='POST'&&route==='/claim/gist/verify')output=await service.verifyGist(sessionId,ip,await body());
    else if(method==='POST'&&route==='/claim/wallet-proof')output=await service.walletProof(sessionId,await body());
    else if(method==='POST'&&route==='/claim/review')output=await service.claimReview(sessionId,await body());
    else if(method==='POST'&&route==='/refund/review')output=await service.refundReview(sessionId,await body());
    else if(method==='POST'&&route==='/submit') {
      output=await service.submit(sessionId,await body());send(res,202,output);return true;
    } else if(method==='GET'&&['/github/callback','/x/callback','/telegram/callback','/tiktok/callback'].includes(route)) {
      output=await service.callback(sessionId,ip,{platform:route.split('/')[1],state:singleQuery(url,'state'),code:singleQuery(url,'code'),error:singleQuery(url,'error')});
      // No OAuth authorization code, token, stable ID or proof nonce in redirect.
      if(!req.headers.accept?.includes('application/json')) {
        res.writeHead(303,{Location:output.redirect,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
        res.end();return true;
      }
    } else fail(404,'REAL_ROUTE_NOT_FOUND','Real Testnet route not found.');
    send(res,200,output);return true;
  }
  return {status,handle,close:()=>directory?.close()};
}

export async function createRealPaymentCandidateServer({env=process.env,adapter,fetchImpl,directoryFactory,now=Date.now}={}) {
  const preview=previewAccessConfig(env);
  const localOnly=!preview.digest&&env.ALLOW_UNAUTHENTICATED_LOCAL_REAL_TESTNET==='1'&&['127.0.0.1','::1','localhost'].includes(env.HOST);
  // Real provider path is separately gated, regardless of fixture gate.
  let config=preview.digest||localOnly?realProviderConfig(env):null;
  if(config&&!adapter) {
    try {const mod=await import('../stellar/real-identity-claim.mjs');adapter=mod.realTestnetAdapterFromEnv(env);}
    catch{/* Fail closed without exposing key or config details */}
  }
  const router=await createRealPaymentRouter({config,adapter,fetchImpl,directoryFactory,now});
  const sessions=new Map();
  const secure=env.SECURE_COOKIE==='1'||config?.appOrigin.startsWith('https:')===true;
  function session(req,res) {
    const t=now();
    for(const [id,lastSeen] of sessions)if(t-lastSeen>SESSION_LIFE)sessions.delete(id);
    const cookies=(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(COOKIE+'='));
    const id=cookies.length===1?cookies[0].slice(COOKIE.length+1):null;
    if(id&&sessions.has(id)){sessions.set(id,t);return id;}
    if(sessions.size>=1000)fail(503,'REAL_TESTNET_BUSY','Too many temporary review sessions.');
    const fresh=randomBytes(32).toString('base64url');sessions.set(fresh,t);
    res.setHeader('Set-Cookie',COOKIE+'='+fresh+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400'+(secure?'; Secure':''));
    return fresh;
  }
  const server=createServer({requestTimeout:30000,headersTimeout:10000},async(req,res)=>{
    try {
      if(req.method==='GET'&&req.url==='/healthz')return json(res,200,{ok:true});
      if(!checkPreviewAccess(req,preview)){
        res.setHeader('WWW-Authenticate','Basic realm="Tagnym private identity candidate", charset="UTF-8"');
        return json(res,401,{error:{code:'PRIVATE_PREVIEW',message:'Private preview access required.'}});
      }
      if(localOnly&&!isLoopback(req.socket.remoteAddress))fail(403,'LOCAL_ONLY','Local candidate access required.');
      const url=new URL(req.url,'http://candidate.local');
      if(req.method==='POST') {
        if(req.headers['sec-fetch-site']==='cross-site')fail(403,'CROSS_ORIGIN','Cross-site actions are denied.');
        if(req.headers.origin&&req.headers.origin!==config?.appOrigin)fail(403,'CROSS_ORIGIN','Request origin does not match the candidate.');
      }
      if(req.method==='GET'&&url.pathname==='/')return json(res,200,{name:'Tagnym real Testnet candidate API',ready:await router.status()});
      if(await router.handle({req,res,url,sessionId:session(req,res),ip:req.socket.remoteAddress??'unknown'}))return;
      fail(404,'NOT_FOUND','Candidate route not found.');
    }catch(e){
      if(res.headersSent){res.end();return;}
      if(e instanceof ApiError)return json(res,e.status,{error:{code:e.code,message:e.message}});
      return json(res,500,{error:{code:'INTERNAL_ERROR',message:'The candidate could not complete this request.'}});
    }
  });
  server.once('close',()=>{void Promise.resolve(router.close()).catch(()=>{});});
  return server;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const server=await createRealPaymentCandidateServer();
  const port=Number(process.env.PORT??4174),host=process.env.HOST??'127.0.0.1';
  server.listen(port,host,()=>console.log('Tagnym real identity candidate listening on '+host+':'+port));
}
