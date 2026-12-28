import { createServer as httpServer } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { readFile, stat, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname, sep } from 'node:path';
import {
  ApiError, bad, FIXTURES, normalizeIdentity, fixtureByTarget, fixtureByClaimant,
  identityCommitment, stellarPublicKey, walletChallengeMessage, checkStellarWalletProof
} from './identity.mjs';
import { getGithubOAuthConfig, createGithubAuthorization, exchangeGithubCode } from './github-oauth.mjs';
import { previewAccessConfig, checkPreviewAccess, isLoopback, createLiveDemoService } from './live-testnet.mjs';
import { realProviderConfig } from './real-payment-service.mjs';
import { createRealPaymentRouter } from './real-payment-candidate-server.mjs';
import { createRealProvisionService,provisionPage } from './real-provision.mjs';
import { createDirectoryProvisionService,directoryProvisionPage } from './real-directory-provision.mjs';

const TOKEN_SCALE = 10_000_000n;
const STARTING_BALANCE = 250n * TOKEN_SCALE;
const COOKIE = 'relayname_sandbox';
const SESSION_LIFE = 24*60*60_000;
const MAX_SESSIONS = 1_000;
const MAX_PAYMENTS = 200;
const MAX_CHALLENGES = 200;
const MAX_BODY = 16_384;
const CHALLENGE_LIFE = 5*60_000;

function randomToken() {return randomBytes(32).toString('base64url');}
function iso(ts) {return new Date(ts).toISOString();}
function fail(status,code,message) {throw new ApiError(status,code,message);}

export function parseAmount(value) {
  if (!['string','number'].includes(typeof value)) throw bad('INVALID_AMOUNT','Enter a positive amount.');
  const str = String(value).trim();
  if (!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,7})?$/.test(str)) {
    throw bad('INVALID_AMOUNT','Use a positive amount with up to seven decimals.');
  }
  const [whole, fraction=''] = str.split('.');
  const amount = BigInt(whole)*TOKEN_SCALE + BigInt(fraction.padEnd(7,'0'));
  if (amount <= 0n || amount > STARTING_BALANCE) throw bad('INVALID_AMOUNT','Enter an amount between 0 and 250 USDC.');
  return amount;
}
export function formatAmount(units) {
  const whole = units / TOKEN_SCALE;
  let fraction = (units % TOKEN_SCALE).toString().padStart(7,'0');
  fraction = fraction.replace(/0+$/,'').padEnd(2,'0');
  return whole.toString()+'.'+fraction;
}

function eqToken(a,b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  const ab=Buffer.from(a,'utf8'), bb=Buffer.from(b,'utf8');
  return ab.length===bb.length && timingSafeEqual(ab,bb);
}

function publicPayment(p, now) {
  return {
    id:p.id,platform:p.platform,handle:p.handle,recipientId:p.recipientId,
    amount:formatAmount(p.units),asset:p.asset,status:p.status,state:p.status,
    sender:'Sandbox sender',claimant:p.claimant ?? null,recipientLinked:p.recipientLinked,
    createdAt:iso(p.createdAt),expiresAt:iso(p.expiresAt),settledAt:p.settledAt?iso(p.settledAt):null,
    refundable:p.status==='pending' && now>=p.expiresAt,
    simulated:true, transactionHash:null
  };
}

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

function newSession(id, now) {
  return {id,lastSeen:now,balance:STARTING_BALANCE,payments:new Map(),challenges:new Map(),idempotency:new Map()};
}

function expirySeconds(env) {
  const raw=env.SANDBOX_TTL_SECONDS;
  if (raw===undefined) return 30*24*60*60;
  const n=Number(raw);
  if (!Number.isInteger(n)||n<1||n>30*24*60*60) throw new Error('SANDBOX_TTL_SECONDS must be an integer from 1 to 2592000.');
  return n;
}
function newPayment(session, body, timestamp, ttl) {
  const {platform,handle,key}=normalizeIdentity(body.platform,body.handle);
  if (body.asset!=='USDC') throw bad('INVALID_ASSET','Only simulated USDC is supported.');
  const units=parseAmount(body.amount);
  if (units>session.balance) fail(409,'INSUFFICIENT_BALANCE','Not enough simulated USDC.');
  if (session.payments.size>=MAX_PAYMENTS) fail(429,'LIMIT','Sandbox payment limit reached. Start a new sandbox session.');
  const fixture=fixtureByTarget({platform,handle});
  const recipientLinked=fixture?.recipientLinked===true;
  const payment={
    id:randomUUID(),platform,handle,key,
    recipientId:fixture?fixture.claimant:'unresolved:'+createHash('sha256').update(key+':'+randomToken()).digest('hex'),
    units,asset:'USDC',recipientLinked,
    status:recipientLinked?'claimed':'pending',createdAt:timestamp,expiresAt:timestamp+ttl*1000,
    ...(recipientLinked?{claimant:fixture.claimant,settledAt:timestamp}:{})
  };
  session.balance-=units;
  session.payments.set(payment.id,payment);
  return payment;
}

function getPending(session,id,now,{allowExpired=false}={}) {
  const payment=session.payments.get(id);
  if (!payment) fail(404,'PAYMENT_NOT_FOUND','This payment is not in your sandbox session.');
  if (payment.status!=='pending') fail(409,'ALREADY_SETTLED','This payment has already been settled.');
  if (!allowExpired && now>=payment.expiresAt) fail(409,'EXPIRED','This payment has expired. The sender can reclaim it.');
  return payment;
}

function assertFixture(payment,claimant,wallet) {
  const fixture=fixtureByClaimant(claimant);
  if (!fixture || fixture.claimant!==payment.recipientId ||
      fixture.platform!==payment.platform ||
      (wallet!==undefined && wallet!==fixture.wallet)) {
    fail(403,'NOT_RECIPIENT','Choose the matching sandbox fixture identity.');
  }
  return fixture;
}

function createFixtureChallenge(session,payment,fixture,now) {
  for (const [id,ch] of session.challenges) if(ch.expiresAt<=now||ch.used) session.challenges.delete(id);
  if(session.challenges.size>=MAX_CHALLENGES) fail(429,'LIMIT','Too many verification attempts.');
  const ch={id:randomUUID(),nonce:randomToken(),proof:randomToken(),claimant:fixture.claimant,
    wallet:fixture.wallet,recipientId:payment.recipientId,platform:payment.platform,
    handle:payment.handle,paymentId:payment.id,expiresAt:Math.min(payment.expiresAt,now+CHALLENGE_LIFE),
    sessionId:session.id,used:false,mode:'fixture-only'};
  session.challenges.set(ch.id,ch);
  return ch;
}

function publicChallenge(ch) {
  return {id:ch.id,nonce:ch.nonce,claimant:ch.claimant,wallet:ch.wallet,recipientId:ch.recipientId,
    platform:ch.platform,handle:ch.handle,paymentId:ch.paymentId,expiresAt:iso(ch.expiresAt),proof:ch.proof,mode:ch.mode};
}

function consumeClaim(session,payment,body,now) {
  const fixture=assertFixture(payment,body.claimant,body.wallet);
  const anyProof=body.challengeId!==undefined || body.proof!==undefined || body.wallet!==undefined;
  // A clearly labeled fixture-only convenience route. It is NEVER used for real provider verification.
  const ch=anyProof?session.challenges.get(body.challengeId):createFixtureChallenge(session,payment,fixture,now);
  if (!ch||ch.used||ch.expiresAt<=now||ch.sessionId!==session.id||ch.paymentId!==payment.id||
      ch.recipientId!==payment.recipientId||ch.claimant!==fixture.claimant||ch.wallet!==fixture.wallet||
      (anyProof && (body.wallet!==fixture.wallet||!eqToken(body.proof,ch.proof)))) {
    fail(403,'INVALID_CHALLENGE','The verification challenge is invalid, expired or already used.');
  }
  ch.used=true;
  payment.status='claimed';
  payment.claimant=fixture.claimant;
  payment.settledAt=now;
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
  const ttl=expirySeconds(env);
  const fetchImpl=options.fetchImpl??fetch;
  const oauthConfig=getGithubOAuthConfig(env);
  const preview=previewAccessConfig(env);
  const testnetOnly=env.TESTNET_ONLY_UI==='1'||(env.NODE_ENV==='production'&&env.TESTNET_ONLY_UI!=='0');
  const publicReal=testnetOnly&&env.PUBLIC_REAL_TESTNET==='1';
  const realLocalOnly=!publicReal&&!preview.digest&&env.ALLOW_UNAUTHENTICATED_LOCAL_REAL_TESTNET==='1'&&['127.0.0.1','::1','localhost'].includes(env.HOST);
  const realConfig=preview.digest||realLocalOnly||publicReal?realProviderConfig(env):null;
  const realRouterPromise=(async()=>{
    let adapter=options.realAdapter;
    if(realConfig&&!adapter)try{
      const mod=await import('../stellar/real-identity-claim.mjs');adapter=mod.realTestnetAdapterFromEnv(env);
    }catch{/* fail closed without reporting secret config */}
    return createRealPaymentRouter({config:realConfig,adapter,fetchImpl:options.realFetchImpl??fetchImpl,directoryFactory:options.realDirectoryFactory,now});
  })();
  const provision=createRealProvisionService({env,now,provisioner:options.realProvisioner,logger:options.provisionLogger});
  const directoryProvision=createDirectoryProvisionService({env,now,provisioner:options.directoryProvisioner,realmBinder:options.directoryRealmBinder,logger:options.directoryProvisionLogger});
  const cookieName=testnetOnly?'tagnym_testnet':COOKIE;
  const publicReads=[],publicWrites=[];
  let activePublic=0;
  function publicQuota(method,t) {
    const bucket=method==='POST'?publicWrites:publicReads,cap=method==='POST'?24:90;
    while(bucket.length&&bucket[0]<=t-60_000)bucket.shift();
    if(bucket.length>=cap||activePublic>=8)fail(429,'PUBLIC_RATE_LIMIT','Public Testnet preview is busy. Please wait briefly and try again.');
    bucket.push(t);activePublic++;
  }
  const liveDemo=createLiveDemoService({enabled:!testnetOnly&&preview.enabled,now,runnerFactory:options.liveRunnerFactory});
  const identitySalt=env.IDENTITY_COMMITMENT_SECRET_HEX??randomBytes(32).toString('hex');
  if(!/^[a-f0-9]{64}$/.test(identitySalt)) throw new Error('IDENTITY_COMMITMENT_SECRET_HEX must be 32 bytes in lowercase hex.');
  const sessions=new Map(),oauthFlows=new Map(),walletProofs=new Map();
  const webRoot=options.webRoot??process.env.WEB_ROOT??fileURLToPath(new URL('../web/dist/',import.meta.url));
  const secureCookie=env.SECURE_COOKIE==='1'||realConfig?.appOrigin.startsWith('https:')||oauthConfig?.redirectUri.startsWith('https:')||
    (preview.digest&&!['127.0.0.1','::1','localhost'].includes(env.HOST));

  function clean(nowMs) {
    for(const [id,s] of sessions) if (nowMs-s.lastSeen>SESSION_LIFE) sessions.delete(id);
    for(const [id,f] of oauthFlows) if(nowMs>=f.expiresAt||!sessions.has(f.sessionId)) oauthFlows.delete(id);
    for(const [id,f] of walletProofs) if(nowMs>=f.expiresAtMs||!sessions.has(f.sessionId)) walletProofs.delete(id);
  }
  function sessionFor(req,res,t) {
    clean(t);
    let s=sessions.get(cookieValue(req,cookieName));
    if (!s) {
      if(sessions.size>=MAX_SESSIONS) fail(503,'SESSION_LIMIT','Too many active review sessions. Please try again later.');
      const id=randomToken();
      s=testnetOnly?{id,lastSeen:t}:newSession(id,t);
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
      const directoryProvisioningRoute=path==='/admin/social-directory-provision'||path.startsWith('/api/admin/social-directory-provision/');
      if(directoryProvisioningRoute&&!directoryProvision.enabled)fail(404,'DIRECTORY_PROVISION_DISABLED','Directory initialization is not enabled.');
      if(provisioningRoute&&!provision.enabled)fail(404,'PROVISION_DISABLED','Provisioning is not enabled.');
      const isPublic=publicReal&&((!path.startsWith('/api/')&&['GET','HEAD'].includes(method))||path.startsWith('/api/real/')||
        (method==='GET'&&['/api/status','/api/evidence'].includes(path)));
      if(!provisioningRoute&&!directoryProvisioningRoute&&!isPublic&&!checkPreviewAccess(req,preview)) {
        res.setHeader('WWW-Authenticate','Basic realm="Tagnym private preview", charset="UTF-8"');
        return json(res,401,{error:{code:'PRIVATE_PREVIEW',message:'Preview access required.'}});
      }
      const liveAllowed=!preview.localOnly||isLoopback(req.socket.remoteAddress);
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
        if (path==='/' && method==='GET') return json(res,200,{name:testnetOnly?'Tagnym Testnet API':'Tagnym sandbox API',docs:'/api/status'});
        fail(404,'NOT_FOUND','Route not found.');
      }
      if (!['GET','POST'].includes(method)) fail(405,'METHOD_NOT_ALLOWED','Use GET or POST.');
      if (method==='POST') requireSameOrigin(req);
      if(method==='GET'&&path==='/api/evidence') {
        // Historical public testnet receipts only, never the visitor's funds.
        try {
          const [receipt, transfers, duplicate]=await Promise.all([
            readFile(new URL('../evidence/testnet-demo.json',import.meta.url),'utf8').then(JSON.parse),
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
            identity:receipt.identityProof,scope:'historical testnet evidence; not the current visitor’s wallet or settlement'});
        } catch {return json(res,503,{verified:false,error:{code:'EVIDENCE_UNAVAILABLE',message:'Verified testnet evidence is unavailable.'}});}
      }
      if(path.startsWith('/api/real/')) {
        if(publicReal){publicQuota(method,t);res.once('finish',()=>{activePublic--;});res.once('close',()=>{if(!res.writableFinished)activePublic--;});}
        if(realLocalOnly&&!isLoopback(req.socket.remoteAddress))fail(403,'LOCAL_ONLY','Local real Testnet access required.');
        if(method==='POST'&&req.headers.origin&&req.headers.origin!==realConfig?.appOrigin)fail(403,'CROSS_ORIGIN','Request origin does not match configured Testnet app.');
        const router=await realRouterPromise;
        const s=sessionFor(req,res,t);
        if(await router.handle({req,res,url,sessionId:s.id,ip:req.socket.remoteAddress??'unknown',readBody:r=>readJson(r,48*1024),send:json}))return;
      }
      if(testnetOnly) {
        if(method==='GET'&&path==='/api/status') {
          const real=await (await realRouterPromise).status();
          return json(res,200,{mode:'testnet',network:'Stellar Testnet',simulated:false,currency:'XLM',
            developerSandboxEnabled:false,canFixtureVerification:false,publicRealTestnet:publicReal,
            features:{onchain:real.canReadRefund,realIdentity:true,liveTestnetFixture:false},real});
        }
        fail(403,'LEGACY_SANDBOX_DISABLED','Only real Stellar Testnet routes and historical chain evidence are enabled in this release.');
      }
      const s=sessionFor(req,res,t);
      if(method==='GET'&&path==='/api/testnet/demo') return json(res,200,liveDemo.view(s.id,liveAllowed));
      if(method==='POST'&&path==='/api/testnet/demo/review') return json(res,200,liveDemo.review(s.id,await readJson(req),liveAllowed));
      if(method==='POST'&&path==='/api/testnet/demo/confirm') return json(res,202,liveDemo.confirm(s.id,req.socket.remoteAddress??'unknown',await readJson(req),liveAllowed));
      if(method==='GET'&&path==='/api/status') {
        return json(res,200,{
          mode:'sandbox',developerSandboxEnabled:true,canFixtureVerification:liveDemo.view(s.id,liveAllowed).enabled,network:'none',simulated:true,balance:formatAmount(s.balance),currency:'USDC',
          session:{id:'sandbox-sender'},fixtures:FIXTURES,
          features:{fixtureIdentity:true,escrow:'simulated',githubOAuth:oauthConfig?'configured-not-verified':'disabled',
            walletProof:'prepare-only',postQuantum:'not-integrated',passkeys:'not-integrated',x402:'not-integrated',onchain:false,
            liveTestnetFixture:liveDemo.view(s.id,liveAllowed).enabled},
          paymentTtlSeconds:ttl
        });
      }
      if(method==='GET'&&path==='/api/payments') return json(res,200,{
        payments:[...s.payments.values()].reverse().map(p=>publicPayment(p,t)),balance:formatAmount(s.balance)
      });
      if(method==='POST'&&path==='/api/payments') {
        const body=await readJson(req); t=now();
        const idempotency=req.headers['idempotency-key'];
        if(idempotency!==undefined && (typeof idempotency!=='string'||!/^[A-Za-z0-9_-]{8,100}$/.test(idempotency))) throw bad('INVALID_IDEMPOTENCY_KEY','Invalid idempotency key.');
        const canonical=normalizeIdentity(body.platform,body.handle);
        const fingerprint=JSON.stringify([canonical.key,parseAmount(body.amount).toString(),body.asset]);
        if(idempotency && s.idempotency.has(idempotency)) {
          const old=s.idempotency.get(idempotency);
          if(old.fingerprint!==fingerprint) fail(409,'IDEMPOTENCY_CONFLICT','That key was already used for a different payment.');
          return json(res,200,{payment:publicPayment(s.payments.get(old.id),t),balance:formatAmount(s.balance),idempotent:true});
        }
        const payment=newPayment(s,body,t,ttl);
        if(idempotency) s.idempotency.set(idempotency,{fingerprint,id:payment.id});
        return json(res,201,{payment:publicPayment(payment,t),balance:formatAmount(s.balance)});
      }
      const paymentRoute=/^\/api\/payments\/([0-9a-f-]{36})\/(challenge|claim|refund)$/.exec(path);
      if(method==='POST'&&paymentRoute) {
        const [,id,action]=paymentRoute;
        const body=await readJson(req); t=now();
        const p=getPending(s,id,t,{allowExpired:action==='refund'});
        if(action==='refund') {
          if(t<p.expiresAt) fail(409,'NOT_EXPIRED','A pending payment is refundable only after it expires.');
          p.status='refunded'; p.settledAt=t; s.balance+=p.units;
          return json(res,200,{payment:publicPayment(p,t),balance:formatAmount(s.balance)});
        }
        if(action==='challenge') {
          const fixture=assertFixture(p,body.claimant,body.wallet);
          return json(res,201,{challenge:publicChallenge(createFixtureChallenge(s,p,fixture,t))});
        }
        consumeClaim(s,p,body,t);
        return json(res,200,{payment:publicPayment(p,t),balance:formatAmount(s.balance)});
      }
      // Real GitHub proof adapter is isolated from simulated payment endpoints. It only
      // proves a provider account and a classic wallet; no token transfer or identity binding.
      if(method==='POST'&&path==='/api/oauth/github/start') {
        if(!oauthConfig) fail(503,'OAUTH_DISABLED','Real GitHub OAuth is not configured.');
        const body=await readJson(req); t=now();
        const target=normalizeIdentity('github',body.handle);
        stellarPublicKey(body.wallet);
        if(oauthFlows.size>=MAX_SESSIONS) fail(429,'LIMIT','Too many authorization attempts.');
        const flow=createGithubAuthorization(oauthConfig,{handle:target.handle,wallet:body.wallet,sessionId:s.id},t);
        oauthFlows.set(flow.state,flow);
        return json(res,200,{authorizationUrl:flow.url,expiresAt:iso(flow.expiresAt),mode:'prepare-only'});
      }
      if(method==='GET'&&path==='/api/oauth/github/callback') {
        if(!oauthConfig) fail(503,'OAUTH_DISABLED','Real GitHub OAuth is not configured.');
        const state=url.searchParams.get('state');
        const flow=oauthFlows.get(state);
        if(!flow||flow.sessionId!==s.id||flow.expiresAt<=t) fail(403,'INVALID_OAUTH_STATE','GitHub authorization expired or does not match this session.');
        oauthFlows.delete(state);
        if(url.searchParams.has('error')) fail(400,'OAUTH_CANCELLED','GitHub authorization was not approved.');
        const identity=await exchangeGithubCode(oauthConfig,flow,url.searchParams.get('code'),fetchImpl);
        if(now()>=flow.expiresAt) fail(403,'INVALID_OAUTH_STATE','GitHub authorization expired.');
        if(walletProofs.size>=MAX_SESSIONS) fail(429,'LIMIT','Too many wallet verification attempts.');
        const expiresAtMs=now()+CHALLENGE_LIFE;
        const ch={id:randomUUID(),...identity,wallet:flow.wallet,nonce:randomToken(),expiresAt:iso(expiresAtMs),expiresAtMs,sessionId:s.id};
        walletProofs.set(ch.id,ch);
        return json(res,200,{verification:'github-account-verified',mode:'prepare-only',walletChallenge:{
          id:ch.id,nonce:ch.nonce,platform:ch.platform,handle:ch.handle,wallet:ch.wallet,expiresAt:ch.expiresAt,message:walletChallengeMessage(ch)
        },note:'A separate wallet signature is required; no on-chain identity link or payment was performed.'});
      }
      if(method==='POST'&&path==='/api/oauth/github/wallet-proof') {
        if(!oauthConfig) fail(503,'OAUTH_DISABLED','Real GitHub OAuth is not configured.');
        const body=await readJson(req); t=now();
        const ch=walletProofs.get(body.challengeId);
        if(!ch||ch.sessionId!==s.id||ch.expiresAtMs<=t) fail(403,'INVALID_CHALLENGE','The wallet challenge is invalid or expired.');
        // Each signing attempt is single-use (including invalid signatures).
        walletProofs.delete(ch.id);
        if(!checkStellarWalletProof(ch,body.signature)) fail(403,'INVALID_WALLET_PROOF','Wallet signature did not match this challenge.');
        const commitment=identityCommitment(ch.platform,ch.stableId,identitySalt);
        return json(res,200,{mode:'prepare-only',verification:'github-and-wallet-proof-verified',identityCommitment:commitment,
          wallet:ch.wallet,note:'Proof only; no smart contract attestation, identity link or payment was submitted.'});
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
  server.once('close',()=>{liveDemo.close();void realRouterPromise.then(r=>r.close()).catch(()=>{});});
  return server;
}

const entry=process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(entry) {
  const port=Number(process.env.PORT??4173);
  const host=process.env.HOST??'0.0.0.0';
  createRelayServer().listen(port,host,()=>console.log('Tagnym listening on '+host+':'+port));
}
