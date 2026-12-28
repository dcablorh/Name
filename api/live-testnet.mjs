import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { ApiError } from './identity.mjs';

const ASSET='test XLM';
const AMOUNT='1.00';
const IDENTITY='Synthetic GitHub Alice (not OAuth)';
const HOUR=60*60_000;
const REVIEW_LIFE=60_000;
const RECORD_LIFE=24*HOUR;
const MAX_ACTIVE=2;
const MAX_RUNS_PER_HOUR=8;
const MAX_RUNS_PER_IP_HOUR=3;
const MAX_RUNS_PER_PROCESS=20;
const MAX_ACTION_ATTEMPTS=5;
const MAX_REVIEW_ATTEMPTS_PER_MINUTE=12;

const fail=(status,code,message)=>{throw new ApiError(status,code,message);};
const token=()=>randomBytes(32).toString('base64url');
const iso=t=>new Date(t).toISOString();

export function previewAccessConfig(env) {
  const accessToken=env.PREVIEW_ACCESS_TOKEN;
  if(accessToken!==undefined&&(typeof accessToken!=='string'||accessToken.length<32||accessToken.length>256||/[\s\x00-\x1f\x7f]/.test(accessToken))) {
    throw new Error('PREVIEW_ACCESS_TOKEN must be a private random token of 32–256 non-whitespace characters.');
  }
  const loopbackHost=['127.0.0.1','::1','localhost'].includes(env.HOST);
  const localOnly=env.ALLOW_UNAUTHENTICATED_LOCAL_TESTNET_DEMO==='1'&&loopbackHost;
  const enabled=env.ENABLE_LIVE_TESTNET_DEMO==='1'&&Boolean(accessToken||localOnly);
  return {digest:accessToken?createHash('sha256').update('preview:'+accessToken).digest():null,enabled,localOnly:!accessToken&&localOnly};
}

export function checkPreviewAccess(req,config) {
  if(!config.digest)return true;
  const authorization=req.headers.authorization;
  if(typeof authorization!=='string'||authorization.length>1024||!authorization.startsWith('Basic '))return false;
  const encoded=authorization.slice(6);
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return false;
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.toString('base64')!==encoded)return false;
  const actual=createHash('sha256').update(bytes).digest();
  return timingSafeEqual(actual,config.digest);
}

export function isLoopback(ip) {
  return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip);
}

function publicView(record,t,enabled) {
  const state=record?.state??'idle';
  const expiresAt=record?.expiresAt??null;
  const expiry=expiresAt?Date.parse(expiresAt):null;
  const attempts=record?.actionAttempts??0;
  const canSettle=enabled&&state==='pending'&&attempts<MAX_ACTION_ATTEMPTS&&expiry!==null&&Number.isFinite(expiry);
  return {
    enabled,mode:'live-testnet-fixture',state,amount:AMOUNT,asset:ASSET,identity:IDENTITY,syntheticIdentity:true,
    network:'Stellar Testnet',escrow:record?.escrow??null,pqAccount:record?.pqAccount??null,sender:record?.sender??null,
    recipient:record?.recipient??null,paymentId:record?.paymentId??null,assetContract:record?.assetContract??null,
    expiresAt,protocolVersion:record?.protocolVersion??null,transactions:(record?.transactions??[]).map(x=>({...x})),
    checks:(record?.checks??[]).map(x=>({...x})),depositHash:record?.depositHash??null,
    settleHash:record?.settleHash??null,depositTransfer:record?.depositTransfer??null,settleTransfer:record?.settleTransfer??null,
    step:record?.step??null,message:record?.message??(enabled?null:'Live Testnet is disabled on this server. Sandbox remains available.'),
    postQuantumVerified:record?.postQuantumVerified===true,
    actions:{open:enabled&&state==='idle',claim:canSettle&&t<expiry,refund:canSettle&&t>=expiry},
    serverTime:iso(t)
  };
}

function reviewText(action,record) {
  if(action==='open') return {
    title:'Open a real Testnet escrow',
    summary:'Create temporary Testnet-only accounts and contracts, request faucet test tokens and use 5 test XLM for the recipient reserve/fees, then deposit exactly 1 native test XLM for synthetic Alice. No personal wallet, real money or social login is involved.'
  };
  if(action==='claim') return {
    title:'Authorize the fixture claim',
    summary:'Use the temporary synthetic identity attester’s actual ML-DSA-65 contract signature to claim exactly 1 test XLM into the temporary recipient account. This is not verification of a real GitHub account.'
  };
  return {
    title:'Refund expired Testnet escrow',
    summary:'Return exactly 1 test XLM to the original temporary sender once the on-chain expiry is reached. No personal wallet or real money is involved.'
  };
}

function assertBody(body,keys) {
  if(!body||typeof body!=='object'||Array.isArray(body)||
    Object.keys(body).length!==keys.length||keys.some(key=>!Object.hasOwn(body,key))) {
    fail(400,'INVALID_DEMO_REQUEST','Only the reviewed demo action inputs are accepted.');
  }
}

async function defaultRunner(params) {
  const {createLiveTestnetRunner}=await import('../stellar/live-testnet-runner.mjs');
  return createLiveTestnetRunner(params);
}

export function createLiveDemoService({enabled,now=Date.now,runnerFactory=defaultRunner}={}) {
  const records=new Map(),ipHistory=new Map(),globalHistory=[];
  let active=0,started=0,closed=false;
  // No authorization secret, account or key is stored in a persistent place.
  // Runner references are cleared on completion, error, expiration or stop.
  function clean(t=now()) {
    while(globalHistory.length&&globalHistory[0]<=t-HOUR)globalHistory.shift();
    for(const [ip,history] of ipHistory) {
      while(history.length&&history[0]<=t-HOUR)history.shift();
      if(!history.length)ipHistory.delete(ip);
    }
    for(const [id,r] of records) {
      if(r.state==='pending'&&r.expiresAt&&t>=Date.parse(r.expiresAt)+15*60_000) {
        r.state='error';r.runner=null;r.review=null;r.version++;
        r.message='This temporary session expired. Its testnet keys were discarded; no further action is possible.';
        r.updatedAt=t;
      }
      if(!['opening','claiming','refunding','pending'].includes(r.state)&&t-r.updatedAt>RECORD_LIFE)records.delete(id);
    }
  }
  const cleanup=setInterval(clean,60_000);
  cleanup.unref?.();

  function recordFor(sessionId) {
    let r=records.get(sessionId);
    if(!r) {
      if(records.size>=1000)fail(503,'LIVE_DEMO_FULL','Too many temporary demo sessions.');
      r={state:'idle',version:0,transactions:[],checks:[],review:null,runner:null,updatedAt:now(),reviewAttempts:[],actionAttempts:0};
      records.set(sessionId,r);
    }
    return r;
  }

  function view(sessionId,allowed=true) {
    clean();
    return publicView(records.get(sessionId),now(),enabled===true&&allowed&&!closed);
  }

  function assertEnabled(allowed) {
    if(enabled!==true||!allowed||closed)fail(503,'LIVE_TESTNET_DISABLED','Live Testnet demo is disabled.');
  }

  function review(sessionId,body,allowed=true) {
    assertEnabled(allowed);
    assertBody(body,['action']);
    if(!['open','claim','refund'].includes(body.action))fail(400,'INVALID_ACTION','Choose an available Testnet action.');
    clean();
    const t=now(),r=recordFor(sessionId);
    r.reviewAttempts=r.reviewAttempts.filter(x=>x>t-60_000);
    if(r.reviewAttempts.length>=MAX_REVIEW_ATTEMPTS_PER_MINUTE)fail(429,'RATE_LIMIT','Please wait before reviewing again.');
    r.reviewAttempts.push(t);
    if(!publicView(r,t,true).actions[body.action])fail(409,'ACTION_UNAVAILABLE','This Testnet action is not available in the current state.');
    const {title,summary}=reviewText(body.action,r);
    r.review={id:token(),action:body.action,version:r.version,expiresAt:iso(t+REVIEW_LIFE),title,summary};
    r.updatedAt=t;
    const {version,...publicReview}=r.review;
    return {review:publicReview,demo:publicView(r,t,true)};
  }

  function ensureOpenQuota(ip,t) {
    clean(t);
    if(started>=MAX_RUNS_PER_PROCESS||globalHistory.length>=MAX_RUNS_PER_HOUR||
      (ipHistory.get(ip)?.length??0)>=MAX_RUNS_PER_IP_HOUR) {
      fail(429,'TESTNET_DEMO_QUOTA','Temporary Testnet demonstration quota reached. No transaction was made.');
    }
    started++;globalHistory.push(t);
    const history=ipHistory.get(ip)??[];
    history.push(t);ipHistory.set(ip,history);
  }

  function update(r,patch) {
    for(const field of ['sender','recipient','paymentId','assetContract','protocolVersion','pqAccount','escrow','step']) {
      if(Object.hasOwn(patch,field))r[field]=patch[field];
    }
    if(patch.transaction) {
      const transaction=patch.transaction;
      const index=r.transactions.findIndex(x=>x.hash===transaction.hash);
      if(index>=0)r.transactions[index]={...r.transactions[index],...transaction};
      else r.transactions.push({...transaction});
    }
    if(patch.check)r.checks.push({...patch.check});
    r.updatedAt=now();
  }

  async function execute(r,action) {
    const txBaseline=r.transactions.length;
    try {
      if(action==='open')r.runner=await runnerFactory({onProgress:p=>update(r,p),isActive:()=>!closed});
      if(!r.runner)throw new Error('No ephemeral Testnet runner');
      const result=await r.runner[action]();
      if(action==='open') {
        const {transfer,...fields}=result;
        Object.assign(r,fields,{depositTransfer:transfer,state:'pending',message:'Deposit confirmed on Testnet. Review claim or wait for expiry.'});
      } else {
        const {transfer,...fields}=result;
        Object.assign(r,fields,{settleTransfer:transfer,state:action==='claim'?'claimed':'refunded',message:
          action==='claim'?'Claim confirmed on Testnet using actual ML-DSA authorization.':'Refund confirmed on Testnet.'});
        r.runner=null;
      }
    } catch {
      const attempted=r.transactions.slice(txBaseline);
      const hasUncertainOrSuccessful=attempted.some(tx=>['SUBMITTING','UNKNOWN','SUCCESS'].includes(tx.status));
      if(action!=='open'&&!hasUncertainOrSuccessful&&r.runner&&r.actionAttempts<MAX_ACTION_ATTEMPTS) {
        // No submitted successful/unknown state transition; the visitor must
        // review anew. Never silently retry a failed or ambiguous transaction.
        r.state='pending';r.message='This action could not complete. No successful or uncertain settlement was recorded. You may review it again.';
      } else {
        r.state='error';r.runner=null;
        r.message='A Testnet step could not be verified. No automatic resubmission will occur. Any recorded hashes remain visible. This temporary demo cannot continue.';
      }
    } finally {
      r.updatedAt=now();r.version++;active--;
    }
  }

  function confirm(sessionId,ip,body,allowed=true) {
    assertEnabled(allowed);
    assertBody(body,['reviewId']);
    if(typeof body.reviewId!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.reviewId))fail(400,'INVALID_REVIEW','Review the action before confirming.');
    clean();
    const t=now(),r=records.get(sessionId),approval=r?.review;
    if(!approval||approval.id!==body.reviewId||approval.version!==r.version||Date.parse(approval.expiresAt)<=t) {
      fail(403,'INVALID_REVIEW','This one-time review is invalid, expired or no longer current.');
    }
    const action=approval.action;
    if(!publicView(r,t,true).actions[action]) {
      r.review=null;fail(409,'ACTION_UNAVAILABLE','Action changed; review the current available option.');
    }
    if(active>=MAX_ACTIVE)fail(429,'TESTNET_BUSY','Testnet demo is busy; wait and review again.');
    if(action==='open')ensureOpenQuota(ip,t);
    r.review=null;r.version++;r.actionAttempts++;
    r.state=action==='open'?'opening':action==='claim'?'claiming':'refunding';
    r.message=null;r.step='Starting reviewed '+action+' on Stellar Testnet';r.updatedAt=t;
    active++;
    void execute(r,action);
    return {demo:publicView(r,t,true)};
  }

  function close() {
    closed=true;clearInterval(cleanup);
    for(const r of records.values()) {r.runner=null;r.review=null;}
  }
  return {view,review,confirm,close};
}
