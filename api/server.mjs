import { createServer as httpServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, stat, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname, sep } from 'node:path';
import { ApiError,bad } from './identity.mjs';
import { previewAccessConfig,checkPreviewAccess,isLoopback } from './preview-access.mjs';
import { realProviderConfig,realProviderPublicStatus,createRealProviderQuota } from './real-payment-service.mjs';
import { realUsdcTestnetAdapterFromEnv } from './real-usdc-identity.mjs';
import { createRealPaymentRouter } from './real-payment-candidate-server.mjs';
import { createBridgeRouter } from './real-bridge-router.mjs';
import { createRealProvisionService,provisionPage } from './real-provision.mjs';
import { createDirectoryProvisionService,directoryProvisionPage } from './real-directory-provision.mjs';

const COOKIE='tagnym_testnet';
const SESSION_LIFE=24*60*60_000;
const MAX_SESSIONS=1000;
const MAX_BODY=16_384;
function randomToken(){return randomBytes(32).toString('base64url');}
function fail(status,code,message){throw new ApiError(status,code,message);}

function json(res,status,body) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
  res.end(JSON.stringify(body));
}

async function readJson(req,maxBody=MAX_BODY) {
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    throw new ApiError(415,'CONTENT_TYPE','Use application/json.');
  }
  const chunks=[];
  let size=0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size>maxBody) throw new ApiError(413,'BODY_TOO_LARGE','Request is too large.');
    chunks.push(chunk);
  }
  let body;
  try {body = JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {throw bad('INVALID_JSON','Invalid JSON request.');}
  if (!body || typeof body!=='object' || Array.isArray(body)) throw bad('INVALID_JSON','Send a JSON object.');
  return body;
}

function requireSameOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') fail(403,'CROSS_ORIGIN','Cross-site actions are not allowed.');
  const origin=req.headers.origin;
  if (origin) {
    let host;
    try {host = new URL(origin).host;} catch { fail(403,'CROSS_ORIGIN','Invalid request origin.'); }
    if (host!==req.headers.host) fail(403,'CROSS_ORIGIN','Cross-site actions are not allowed.');
  }
}

function cookieValue(req,name=COOKIE) {
  const pair=(req.headers.cookie??'').split(';').map(part=>part.trim()).find(part=>part.startsWith(name+'='));
  const id=pair?.slice(name.length+1);
  return /^[A-Za-z0-9_-]{43}$/.test(id??'')?id:null;
}

const MIME = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff2':'font/woff2','.ttf':'font/ttf'};

async function serveStatic(req,res,path,webRoot) {
  try {
    const root=await realpath(webRoot);
    let pathname=decodeURIComponent(path);
    let target=resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
    if (!target.startsWith(root+sep)) return false;
    try {
      if (!(await stat(target)).isFile()) throw new Error('not file');
    } catch {
      // History fallback only for extensionless frontend routes.
      if (extname(pathname)) return false;
      target=resolve(root,'index.html');
    }
    target=await realpath(target);
    if (!target.startsWith(root+sep)) return false;
    const bytes=await readFile(target);
    res.writeHead(200,{'Content-Type':MIME[extname(target)]??'application/octet-stream','Cache-Control':'no-cache',
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    res.end(req.method==='HEAD'?undefined:bytes);
    return true;
  } catch {return false;}
}

export function createRelayServer(options={}) {
  const env=options.env??process.env;
  const now=options.now??Date.now;
  const fetchImpl=options.fetchImpl??fetch;
  const preview=previewAccessConfig(env);
  const testnetOnly=true; // Canonical real Testnet-only server in every environment.
  const publicReal=testnetOnly&&env.PUBLIC_REAL_TESTNET==='1';
  const realLocalOnly=!publicReal&&!preview.digest&&env.ALLOW_UNAUTHENTICATED_LOCAL_REAL_TESTNET==='1'&&['127.0.0.1','::1','localhost'].includes(env.HOST);
  const realProviderQuota=createRealProviderQuota();
  const realConfig=preview.digest||realLocalOnly||publicReal?realProviderConfig(env):null;
  // Separate opt-in: activating public XLM must not expose the new USDC escrow.
  const publicUsdc=publicReal&&env.PUBLIC_REAL_USDC_TESTNET==='1';
  const realUsdcConfig=preview.digest||realLocalOnly||publicUsdc?realProviderConfig(env,{asset:'USDC'}):null;
  const realUsdcRouterPromise=(async()=>{
    let adapter=options.realUsdcAdapter;
    if(realUsdcConfig&&!adapter)try{adapter=realUsdcTestnetAdapterFromEnv(env);}catch{/* no secret or config logging */}
    return createRealPaymentRouter({config:realUsdcConfig,adapter,fetchImpl:options.realUsdcFetchImpl??options.realFetchImpl??fetchImpl,
      directoryFactory:options.realUsdcDirectoryFactory??options.realDirectoryFactory,providerQuota:realProviderQuota,now,prefix:'/api/real-usdc',asset:'USDC'});
  })();
  const usdcProvisionModulePromise=env.ENABLE_USDC_TESTNET_PROVISION==='1'?import('./real-usdc-provision.mjs').then(mod=>({
    service:mod.createUsdcProvisionService({env,now,provisioner:options.usdcProvisioner??options.realUsdcProvisioner,logger:options.usdcProvisionLogger}),page:mod.usdcProvisionPage
  })).catch(()=>null):Promise.resolve(null);
  const disabledUsdcStatus=()=>realProviderPublicStatus(null,false,false,false,{asset:'USDC'});
  const realRouterPromise=(async()=>{
    let adapter=options.realAdapter;
    if(realConfig&&!adapter)try{
      const mod=await import('../stellar/real-identity-claim.mjs');adapter=mod.realTestnetAdapterFromEnv(env);
    }catch{/* fail closed without reporting secret config */}
    return createRealPaymentRouter({config:realConfig,adapter,fetchImpl:options.realFetchImpl??fetchImpl,directoryFactory:options.realDirectoryFactory,providerQuota:realProviderQuota,now});
  })();
  const outboundEnabled=(env.ENABLE_OUTBOUND_TESTNET==='1'||(publicUsdc&&env.ENABLE_OUTBOUND_TESTNET!=='0'))&&(publicUsdc||realLocalOnly||Boolean(preview.digest));
  const outboundPromise=outboundEnabled?import('../stellar/outbound-transfer.mjs').then(m=>m.createOutboundService()):Promise.resolve(null);
  const bridgeRouter=createBridgeRouter({env,now,testnetOnly,publicReal,privatePreview:Boolean(preview.digest),
    localOnly:realLocalOnly,adapterLoader:options.bridgeAdapterLoader,receiptVerifier:options.bridgeReceiptVerifier});
  const provision=createRealProvisionService({env,now,provisioner:options.realProvisioner,logger:options.provisionLogger});
  const directoryProvision=createDirectoryProvisionService({env,now,provisioner:options.directoryProvisioner,realmBinder:options.directoryRealmBinder,logger:options.directoryProvisionLogger});
  const cookieName=COOKIE;
  const publicReads=[],publicWrites=[];
  let activePublic=0;
  function publicQuota(method,t) {
    const bucket=method==='POST'?publicWrites:publicReads,cap=method==='POST'?24:90;
    while(bucket.length&&bucket[0]<=t-60_000)bucket.shift();
    if(bucket.length>=cap||activePublic>=8)fail(429,'PUBLIC_RATE_LIMIT','Public Testnet preview is busy. Please wait briefly and try again.');
    bucket.push(t);activePublic++;
  }
  const sessions=new Map();
  const webRoot=options.webRoot??process.env.WEB_ROOT??fileURLToPath(new URL('../web/dist/',import.meta.url));
  const secureCookie=env.SECURE_COOKIE==='1'||realConfig?.appOrigin.startsWith('https:')||realUsdcConfig?.appOrigin.startsWith('https:')||
    (preview.digest&&!['127.0.0.1','::1','localhost'].includes(env.HOST));

  function clean(nowMs) {
    for(const [id,s] of sessions) if (nowMs-s.lastSeen>SESSION_LIFE) sessions.delete(id);
  }
  function sessionFor(req,res,t) {
    clean(t);
    let s=sessions.get(cookieValue(req,cookieName));
    if (!s) {
      if(sessions.size>=MAX_SESSIONS) fail(503,'SESSION_LIMIT','Too many active review sessions. Please try again later.');
      const id=randomToken();
      s={id,lastSeen:t};
      sessions.set(id,s);
      // Lax permits the user-authorized top-level GitHub OAuth callback; all writes check origins.
      res.setHeader('Set-Cookie',cookieName+'='+id+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400'+(secureCookie?'; Secure':''));
    }
    s.lastSeen=t;
    return s;
  }

  const server=httpServer({requestTimeout:15_000,headersTimeout:10_000},async(req,res)=>{
    try {
      // A generic process liveness endpoint supports private-host health checks.
      // It reveals no session, network, balances, credentials or live feature state.
      if(req.method==='GET'&&req.url==='/healthz') return json(res,200,{ok:true});
      const url=new URL(req.url,'http://relayname.local');
      const path=url.pathname,method=req.method;
      const provisioningRoute=path==='/admin/testnet-provision'||path.startsWith('/api/admin/provision/');
      const usdcProvisioningRoute=path==='/admin/usdc-testnet-provision'||path.startsWith('/api/admin/usdc-provision/');
      const usdcProvisioning=usdcProvisioningRoute?await usdcProvisionModulePromise:null;
      if(usdcProvisioningRoute&&!usdcProvisioning?.service.enabled)fail(404,'USDC_PROVISION_DISABLED','USDC provisioning is not enabled.');
      const usdcAllowed=publicUsdc||Boolean(preview.digest&&checkPreviewAccess(req,preview))||(realLocalOnly&&isLoopback(req.socket.remoteAddress));
      const directoryProvisioningRoute=path==='/admin/social-directory-provision'||path.startsWith('/api/admin/social-directory-provision/');
      if(directoryProvisioningRoute&&!directoryProvision.enabled)fail(404,'DIRECTORY_PROVISION_DISABLED','Directory initialization is not enabled.');
      if(provisioningRoute&&!provision.enabled)fail(404,'PROVISION_DISABLED','Provisioning is not enabled.');
      const isPublic=publicReal&&((!path.startsWith('/api/')&&['GET','HEAD'].includes(method))||path.startsWith('/api/real/')||(publicUsdc&&path.startsWith('/api/real-usdc/'))||
        (method==='GET'&&['/api/status','/api/evidence','/api/bridge/status','/api/real-usdc/status'].includes(path))||
        (bridgeRouter.publicEnabled&&path.startsWith('/api/bridge/'))||(publicUsdc&&outboundEnabled&&path.startsWith('/api/outbound/')));
      if(!provisioningRoute&&!usdcProvisioningRoute&&!directoryProvisioningRoute&&!isPublic&&!checkPreviewAccess(req,preview)) {
        res.setHeader('WWW-Authenticate','Basic realm="Tagnym private preview", charset="UTF-8"');
        return json(res,401,{error:{code:'PRIVATE_PREVIEW',message:'Preview access required.'}});
      }
      let t=now();
      if(directoryProvisioningRoute) {
        if(method==='GET'&&path==='/admin/social-directory-provision')return directoryProvisionPage(res);
        if(method==='POST')requireSameOrigin(req);
        directoryProvision.authenticate(req);
        const s=sessionFor(req,res,t);
        if(method==='GET'&&path==='/api/admin/social-directory-provision/status')return json(res,200,directoryProvision.view(req));
        if(method==='POST'&&path==='/api/admin/social-directory-provision/review')return json(res,200,directoryProvision.makeReview(req,s.id,await readJson(req)));
        if(method==='POST'&&path==='/api/admin/social-directory-provision/confirm')return json(res,202,directoryProvision.confirm(req,s.id,await readJson(req)));
        fail(404,'NOT_FOUND','Directory provisioning route not found.');
      }
      if(usdcProvisioningRoute) {
        const service=usdcProvisioning.service;
        if(method==='GET'&&path==='/admin/usdc-testnet-provision')return usdcProvisioning.page(res);
        if(method==='POST')requireSameOrigin(req);
        service.authenticate(req);
        const s=sessionFor(req,res,t);
        if(method==='GET'&&path==='/api/admin/usdc-provision/status')return json(res,200,service.view(req));
        if(method==='POST'&&path==='/api/admin/usdc-provision/review')return json(res,200,service.makeReview(req,s.id,await readJson(req)));
        if(method==='POST'&&path==='/api/admin/usdc-provision/confirm')return json(res,202,service.confirm(req,s.id,await readJson(req)));
        fail(404,'NOT_FOUND','USDC provisioning route not found.');
      }
      if(provisioningRoute) {
        if(method==='GET'&&path==='/admin/testnet-provision')return provisionPage(res);
        if(method==='POST')requireSameOrigin(req);
        provision.authenticate(req);
        const s=sessionFor(req,res,t);
        if(method==='GET'&&path==='/api/admin/provision/status')return json(res,200,provision.view(req));
        if(method==='POST'&&path==='/api/admin/provision/review')return json(res,200,provision.makeReview(req,s.id,await readJson(req)));
        if(method==='POST'&&path==='/api/admin/provision/confirm')return json(res,202,provision.confirm(req,s.id,await readJson(req)));
        fail(404,'NOT_FOUND','Provisioning route not found.');
      }
      if (!path.startsWith('/api/')) {
        if ((method==='GET'||method==='HEAD') && await serveStatic(req,res,path,webRoot)) return;
        if (path==='/' && method==='GET') return json(res,200,{name:'Tagnym Testnet API',docs:'/api/status'});
        fail(404,'NOT_FOUND','Route not found.');
      }
      if (!['GET','POST'].includes(method)) fail(405,'METHOD_NOT_ALLOWED','Use GET or POST.');
      if (method==='POST') requireSameOrigin(req);
      if(method==='GET'&&path==='/api/evidence') {
        // Historical public testnet receipts only, never the visitor's funds.
        try {
          const [receipt, transfers, duplicate]=await Promise.all([
            readFile(new URL('../evidence/testnet-contract-proof.json',import.meta.url),'utf8').then(JSON.parse),
            readFile(new URL('../evidence/verified-transfers.json',import.meta.url),'utf8').then(JSON.parse),
            readFile(new URL('../evidence/fresh-duplicate-claim.json',import.meta.url),'utf8').then(JSON.parse),
          ]);
          const claim=receipt.transactions.find(x=>x.step.startsWith('Claim with genuine'));
          const deposit=transfers.transfers.find(x=>x.escrowEvent==='opened');
          const payout=transfers.transfers.find(x=>x.escrowEvent==='settled');
          const tampered=receipt.checks.find(x=>x.step==='Tampered ML-DSA signature rejected');
          if(receipt.network!=='Stellar Testnet'||receipt.protocolVersion!==30||!receipt.completedAt||
            claim?.status!=='SUCCESS'||payout?.hash!==claim.hash||deposit?.amount!=='1.0000000'||
            payout?.amount!==deposit.amount||deposit?.to!==receipt.escrow||payout?.from!==receipt.escrow||
            tampered?.passed!==true||duplicate.result!=='Contract #5 NotPending'||duplicate.paymentId!==receipt.paymentId) {
            throw new Error('Incomplete verification evidence');
          }
          return json(res,200,{network:receipt.network,protocolVersion:receipt.protocolVersion,
            asset:payout.asset,amount:payout.amount,claimHash:claim.hash,depositHash:deposit.hash,
            escrow:receipt.escrow,pqAccount:receipt.pqAccount,verified:true,checkedAt:transfers.checkedAt,
            negativeChecks:['Tampered signature rejected','Duplicate claim rejected'],
            identity:'Temporary Testnet identity; no social-account ownership proof in this receipt.',scope:'historical testnet evidence; not the current visitor’s wallet or settlement'});
        } catch {return json(res,503,{verified:false,error:{code:'EVIDENCE_UNAVAILABLE',message:'Verified testnet evidence is unavailable.'}});}
      }
      if(path.startsWith('/api/outbound/')) {
        if(!outboundEnabled||!usdcAllowed)fail(403,'OUTBOUND_DISABLED','Outbound Testnet transfers are unavailable.');
        if(method!=='POST')fail(405,'METHOD_NOT_ALLOWED','Use POST.');
        publicQuota(method,t);res.once('finish',()=>{activePublic--;});res.once('close',()=>{if(!res.writableFinished)activePublic--;});
        const service=await outboundPromise,s=sessionFor(req,res,t),body=await readJson(req,48*1024),action=path.slice('/api/outbound/'.length);
        if(!['prepare','submit','status'].includes(action))fail(404,'NOT_FOUND','Outbound route not found.');
        return json(res,200,await service[action](body,s.id));
      }
      if(path.startsWith('/api/bridge/')) {
        const statusRoute=method==='GET'&&path==='/api/bridge/status';
        if(!statusRoute&&!bridgeRouter.publicEnabled&&!preview.digest&&!(realLocalOnly&&isLoopback(req.socket.remoteAddress)))fail(403,'CCTP_DISABLED','Private Testnet bridge access required.');
        const s=sessionFor(req,res,t);
        if(await bridgeRouter.handle({req,res,url,sessionId:s.id,readBody:r=>readJson(r,4096),send:json,
          publicRequest:publicReal&&!bridgeRouter.publicEnabled&&statusRoute&&!(preview.digest&&checkPreviewAccess(req,preview))}))return;
      }
      if(path.startsWith('/api/real-usdc/')) {
        if(!usdcAllowed){
          if(method==='GET'&&path==='/api/real-usdc/status')return json(res,200,disabledUsdcStatus());
          fail(403,'USDC_TESTNET_DISABLED','USDC identity settlement is not enabled for this preview.');
        }
        if(publicUsdc){publicQuota(method,t);res.once('finish',()=>{activePublic--;});res.once('close',()=>{if(!res.writableFinished)activePublic--;});}
        if(method==='POST'&&req.headers.origin&&req.headers.origin!==realUsdcConfig?.appOrigin)fail(403,'CROSS_ORIGIN','Request origin does not match configured USDC Testnet app.');
        const router=await realUsdcRouterPromise;
        const s=sessionFor(req,res,t);
        if(await router.handle({req,res,url,sessionId:s.id,ip:req.socket.remoteAddress??'unknown',readBody:r=>readJson(r,48*1024),send:json}))return;
      }
      if(path.startsWith('/api/real/')) {
        if(publicReal){publicQuota(method,t);res.once('finish',()=>{activePublic--;});res.once('close',()=>{if(!res.writableFinished)activePublic--;});}
        if(realLocalOnly&&!isLoopback(req.socket.remoteAddress))fail(403,'LOCAL_ONLY','Local real Testnet access required.');
        if(method==='POST'&&req.headers.origin&&req.headers.origin!==realConfig?.appOrigin)fail(403,'CROSS_ORIGIN','Request origin does not match configured Testnet app.');
        const router=await realRouterPromise;
        const s=sessionFor(req,res,t);
        if(await router.handle({req,res,url,sessionId:s.id,ip:req.socket.remoteAddress??'unknown',readBody:r=>readJson(r,48*1024),send:json}))return;
      }
      if(method==='GET'&&path==='/api/status') {
        const [real,realUsdc]=await Promise.all([(await realRouterPromise).status(),usdcAllowed?(await realUsdcRouterPromise).status():disabledUsdcStatus()]);
        return json(res,200,{mode:'testnet',network:'Stellar Testnet',simulated:false,currency:'XLM',
          developerSandboxEnabled:false,canFixtureVerification:false,publicRealTestnet:publicReal,
          features:{onchain:real.canReadRefund,realIdentity:true,realUsdcIdentity:realUsdc.canOpenClaim,liveTestnetFixture:false,outbound:outboundEnabled&&usdcAllowed,bridge:bridgeRouter.publicEnabled||(bridgeRouter.enabled&&Boolean(preview.digest)&&checkPreviewAccess(req,preview))||(bridgeRouter.enabled&&realLocalOnly&&isLoopback(req.socket.remoteAddress))},real,realUsdc,publicRealUsdcTestnet:publicUsdc});
      }
      fail(404,'NOT_FOUND','API route not found.');
    } catch(error) {
      if(res.headersSent) {res.end();return;}
      if(error instanceof ApiError) return json(res,error.status,{error:{code:error.code,message:error.message}});
      // No request contents or provider details in generic errors.
      console.error('Tagnym: unexpected request error',error?.name??'Error');
      return json(res,500,{error:{code:'INTERNAL_ERROR',message:'Tagnym could not complete that request.'}});
    }
  });
  server.once('close',()=>{void realRouterPromise.then(r=>r.close()).catch(()=>{});void realUsdcRouterPromise.then(r=>r.close()).catch(()=>{});});
  return server;
}

const entry=process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(entry) {
  const port=Number(process.env.PORT??4173);
  const host=process.env.HOST??'0.0.0.0';
  createRelayServer().listen(port,host,()=>console.log('Tagnym listening on '+host+':'+port));
}
