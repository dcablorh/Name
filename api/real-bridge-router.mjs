/** Four-chain Circle CCTP Testnet funding router. Explicit opt-in; never signs
 * or broadcasts. All provider modules are loaded lazily; primary XLM payments
 * do not depend on SDK/provider availability. */
import { randomUUID } from 'node:crypto';
import { Address, Asset, Networks, StrKey, TransactionBuilder, rpc, scValToNative } from '@stellar/stellar-sdk';
import { ApiError } from './identity.mjs';

const FAIL=(status,code,message)=>{throw new ApiError(status,code,message)};
const FORWARDER='CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
const USDC_ISSUER='GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const ASSET=new Asset('USDC',USDC_ISSUER).contractId(Networks.TESTNET);
const STELLAR_RPC='https://soroban-testnet.stellar.org';
const ROUTES=Object.freeze([
  {id:'base-sepolia',label:'Base Sepolia',sourceWallet:'evm',sourceDomain:6,confirmation:'BASE_SEPOLIA_TO_STELLAR_TESTNET_USDC'},
  {id:'monad-testnet',label:'Monad Testnet',sourceWallet:'evm',sourceDomain:15,confirmation:'MONAD_TESTNET_TO_STELLAR_TESTNET_USDC'},
  {id:'solana-devnet',label:'Solana Devnet',sourceWallet:'solana',sourceDomain:5,confirmation:'SOLANA_DEVNET_TO_STELLAR_TESTNET_USDC'},
  {id:'sui-testnet',label:'Sui Testnet',sourceWallet:'sui',sourceDomain:8,confirmation:'SUI_TESTNET_TO_STELLAR_TESTNET_USDC'}
]);
const ROUTE_MAP=new Map(ROUTES.map(r=>[r.id,r]));
const CONFIRMATION='exact-testnet-route';
const STATUS_TTL=20_000;
const REVIEW_TTL=60_000;
const MINT_TTL=60*60_000;
const MAX_MINT_REVIEWS=256;
const hex=b=>Buffer.from(b).toString('hex');
const equal=(a,b)=>a instanceof Uint8Array&&b instanceof Uint8Array&&Buffer.from(a).equals(Buffer.from(b));
function exactAmount(s){
  if(typeof s!=='string'||!/^(?:0|[1-9][0-9]?)(?:\.\d{1,6})?$/.test(s))FAIL(400,'CCTP_AMOUNT','Use a positive test USDC amount with up to six decimals.');
  const [whole,fraction='']=s.split('.');
  const n=BigInt(whole)*1_000_000n+BigInt(fraction.padEnd(6,'0'));
  if(n<=0n||n>25_000_000n)FAIL(400,'CCTP_AMOUNT','Use 0.000001 to 25 test USDC.');
  return n.toString();
}
function cleanBody(body,path){
  const fields=new Set(['network','sourceAddress','stellarRecipient','amount']);
  if(path==='prepare'||path==='mint')fields.add('confirmation');
  if(path!=='prepare')fields.add('transactionHash');
  if(path==='receipt')fields.add('stellarTransactionHash');
  if(body?.network==='solana-devnet')fields.add('eventAccount');
  if(!body||Object.getPrototypeOf(body)!==Object.prototype||Object.keys(body).some(k=>!fields.has(k)))FAIL(400,'CCTP_INVALID_INPUT','Only the documented public wallet addresses, amount and transaction references are accepted.');
  const route=ROUTE_MAP.get(body.network);
  if(!route)FAIL(400,'CCTP_NETWORK','Choose a supported Testnet route.');
  if(fields.has('confirmation')&&body.confirmation!==CONFIRMATION)FAIL(400,'CCTP_REVIEW_REQUIRED','Confirm the exact Testnet route before preparing a wallet transaction.');
  const source=body.sourceAddress,recipient=body.stellarRecipient;
  if(!StrKey.isValidEd25519PublicKey(typeof recipient==='string'?recipient:''))FAIL(400,'CCTP_WALLET','Enter a valid Stellar Testnet G-address.');
  const evm=/^0x[0-9a-fA-F]{40}$/,sui=/^0x[0-9a-fA-F]{64}$/,base58=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  if(typeof source!=='string'||!(route.sourceWallet==='evm'?evm:route.sourceWallet==='sui'?sui:base58).test(source)||/^0x0+$/.test(source))FAIL(400,'CCTP_WALLET','Enter the complete public address for the selected source network.');
  if(route.sourceWallet==='solana'&&(typeof body.eventAccount!=='string'||!base58.test(body.eventAccount)||body.eventAccount===source))FAIL(400,'CCTP_EVENT_ACCOUNT','Solana requires a distinct, client-generated event-account public key.');
  if(fields.has('transactionHash')){
    const pat=route.sourceWallet==='evm'?/^0x[0-9a-fA-F]{64}$/:route.sourceWallet==='solana'?/^[1-9A-HJ-NP-Za-km-z]{86,88}$/:base58;
    if(typeof body.transactionHash!=='string'||!pat.test(body.transactionHash))FAIL(400,'CCTP_HASH','Enter the exact source Testnet transaction reference.');
  }
  if(fields.has('stellarTransactionHash')&&(typeof body.stellarTransactionHash!=='string'||! /^[0-9a-fA-F]{64}$/.test(body.stellarTransactionHash)))FAIL(400,'CCTP_HASH','Enter a Stellar Testnet transaction hash.');
  return {route,intent:{sourceChain:route.id,source:route.sourceWallet==='solana'?source:source.toLowerCase(),recipient,amount:body.amount,
    amountUnits:exactAmount(body.amount),maxFeeUnits:'0',confirmation:route.confirmation,...(route.sourceWallet==='solana'?{eventAccount:body.eventAccount}:{})},sourceHash:body.transactionHash,stellarHash:body.stellarTransactionHash?.toLowerCase()};
}

async function loadDefaultAdapter(id){
  if(id==='base-sepolia'||id==='monad-testnet'){
    const m=await import('./real-cctp-testnet.mjs');
    return {readiness:()=>m.readCctpRouteReadiness(id),prepare:i=>m.prepareCctpBurn(i),attestation:(h,i)=>m.readCctpAttestation(h,i),mint:(h,i)=>m.prepareCctpMint(h,i)};
  }
  if(id==='sui-testnet'){
    const m=await import('./real-cctp-sui.mjs');
    return {readiness:()=>m.readSuiCctpRouteReadiness(),prepare:i=>m.prepareSuiCctpBurn(i),attestation:(h,i)=>m.readSuiCctpAttestation(h,i),mint:(h,i)=>m.prepareSuiCctpMint(h,i)};
  }
  const m=await import('../stellar/cctp-solana.mjs');
  return {readiness:()=>m.readSolanaRouteReadiness(),prepare:i=>m.prepareSolanaBurn(i),attestation:(h,i)=>m.readSolanaCctpAttestation(h,i),mint:(h,i)=>m.prepareSolanaCctpMint(h,i)};
}

function safeReadiness(r,route){
  if(!r||typeof r!=='object'||!(r.ready===true||r.status==='TESTNET_PREFLIGHT_AVAILABLE'))return null;
  if(r.sourceDomain!==undefined&&r.sourceDomain!==route.sourceDomain)return null;
  return {status:'TESTNET_PREFLIGHT_AVAILABLE',sourceDomain:route.sourceDomain,destinationDomain:27,protocolFeeUnits:'0',gasIncluded:false,liveBurnMintVerified:false,
    ...(Number.isSafeInteger(r.sourceChainId)?{sourceChainId:r.sourceChainId}:{}),
    ...(typeof r.gasSymbol==='string'&&/^[A-Z]{1,6}$/.test(r.gasSymbol)?{gasSymbol:r.gasSymbol}:{}),
    ...(typeof r.sourceToken==='string'?{sourceToken:r.sourceToken.slice(0,150)}:{})};
}

function bytesFromResult(r,keys){
  for(const key of keys){
    const val=r[key];
    if(typeof val==='string'&&/^[A-Za-z0-9+/]+={0,2}$/.test(val)&&val.length<=65536)return val;
  }
  return null;
}
function normalizePrepare(r,route,intent,now){
  if(!r||typeof r!=='object')FAIL(503,'CCTP_PREPARE_UNAVAILABLE','The source wallet preparation is unavailable.');
  const sourceUnits=intent.amountUnits,destinationUnits=(BigInt(sourceUnits)*10n).toString();
  if(r.sourceAmountUnits!==undefined&&String(r.sourceAmountUnits)!==sourceUnits||
    r.stellarDestinationUnits!==undefined&&String(r.stellarDestinationUnits)!==destinationUnits||
    r.protocolFeeUnits!==undefined&&String(r.protocolFeeUnits)!=='0')FAIL(409,'CCTP_PREPARE_MISMATCH','The prepared amounts did not match the reviewed Testnet route.');
  let preparedTransaction=null,approval=null,burn=null;
  if(route.sourceWallet==='evm'){
    if(!r.burn||typeof r.burn!=='object'||typeof r.burn.data!=='string')FAIL(503,'CCTP_PREPARE_UNAVAILABLE','The source wallet preparation did not return a burn transaction.');
    burn=r.burn;approval=r.approval??null;
  }else{
    const bytes=bytesFromResult(r,['unsignedTransaction','transactionBytes','transactionXdr','unsignedTransactionBase64','transactionBase64']);
    if(!bytes)FAIL(503,'CCTP_PREPARE_UNAVAILABLE','The source wallet preparation did not return unsigned transaction bytes.');
    preparedTransaction={encoding:'base64',transactionBytes:bytes};
    for(const k of ['lastValidBlockHeight','blockhash','feeLamports','eventRentLamports','gasBudget','gasBudgetMist','gasPrice','maxFeeUnits','messageSha256','sourceAta','programId','mint','forwarder','finalityThreshold']){
      if(typeof r[k]==='string'||Number.isSafeInteger(r[k]))preparedTransaction[k]=r[k];
    }
    if(route.sourceWallet==='solana'&&Array.isArray(r.requiresExternalWalletSignatures)&&r.requiresExternalWalletSignatures.length===2&&r.requiresExternalWalletSignatures[0]===intent.source&&r.requiresExternalWalletSignatures[1]===intent.eventAccount)preparedTransaction.requiresExternalWalletSignatures=r.requiresExternalWalletSignatures;
  }
  const sourceTxHash=route.sourceWallet==='sui'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r.sourceTxHash??'')?r.sourceTxHash:null;
  return {id:randomUUID(),network:route.id,sourceAddress:intent.source,stellarRecipient:intent.recipient,amount:intent.amount,
    expiresAt:Math.min(now+REVIEW_TTL,Number.isFinite(r.expiresAt)?r.expiresAt:now+REVIEW_TTL),
    sourceAmountUnits:sourceUnits,stellarDestinationUnits:destinationUnits,protocolFeeUnits:'0',gasIncluded:false,
    approval,burn,preparedTransaction,sourceWallet:route.sourceWallet,...(sourceTxHash?{sourceTxHash}:{}),...(intent.eventAccount?{eventAccount:intent.eventAccount}:{})};
}
function receiptState(r,sourceHash){
  if(!r||!['SOURCE_PENDING','ATTESTATION_PENDING','ATTESTED_NOT_MINTED'].includes(r.status))FAIL(503,'CCTP_ATTESTATION_UNAVAILABLE','The source transaction attestation is unavailable.');
  const attested=r.status==='ATTESTED_NOT_MINTED';
  if(attested&&(!/^0x(?:[a-fA-F0-9]{2}){1,1024}$/.test(r.message??'')||!/^0x(?:[a-fA-F0-9]{2}){65,4096}$/.test(r.attestation??'')||!/^0x[a-fA-F0-9]{64}$/.test(r.nonce??'')||!/^\d{1,10}$/.test(r.stellarDestinationUnits??'')))FAIL(409,'CCTP_ATTESTATION_UNAVAILABLE','Verified source attestation is incomplete.');
  return {status:r.status,sourceTxHash:sourceHash,...(attested?{nonce:r.nonce,stellarDestinationUnits:r.stellarDestinationUnits,message:r.message,attestation:r.attestation}:{})};
}

function verifyMintEnvelope(tx,intent,checked){
  if(tx.toEnvelope().type!=='envelopeTypeTx'||tx.source!==intent.recipient||tx.operations.length!==1)FAIL(409,'CCTP_MINT_MISMATCH','The Stellar transaction does not match the intended recipient and mint.');
  const op=tx.operations[0],call=op?.func?.invokeContract;
  if(op?.type!=='invokeHostFunction'||op.source||op.func.type!=='hostFunctionTypeInvokeContract'||op.auth?.length||!call||
    Address.fromScAddress(call.contractAddress).toString()!==FORWARDER||call.functionName.toString()!=='mint_and_forward'||call.args.length!==2)
    FAIL(409,'CCTP_MINT_MISMATCH','The Stellar transaction is not the expected forwarder invocation.');
  const message=scValToNative(call.args[0]),attestation=scValToNative(call.args[1]);
  if(typeof checked.message!=='string'||!/^0x(?:[a-fA-F0-9]{2})+$/.test(checked.message)||
    typeof checked.attestation!=='string'||!/^0x(?:[a-fA-F0-9]{2})+$/.test(checked.attestation)||
    !equal(message,Buffer.from(checked.message.slice(2),'hex'))||!equal(attestation,Buffer.from(checked.attestation.slice(2),'hex')))
    FAIL(409,'CCTP_MINT_MISMATCH','The Stellar transaction does not carry the exact verified source message and attestation.');
}

/** Read-only exact source receipt, actual destination invocation and USDC transfer
 * check; an absent receipt or missing event never means a mint succeeded. */
export async function verifyCctpStellarReceipt(stellarHash,intent,checked,{server=new rpc.Server(STELLAR_RPC,{timeout:12000}),expectedHash}={}){
  if(checked?.status!=='ATTESTED_NOT_MINTED')return {status:'MINT_PENDING'};
  if(expectedHash&&expectedHash!==stellarHash)FAIL(409,'CCTP_MINT_MISMATCH','The submitted Stellar hash is different from the exact reviewed unsigned transaction hash.');
  let r,n;
  try{[r,n]=await Promise.all([server.getTransaction(stellarHash),server.getNetwork()]);}
  catch{FAIL(503,'CCTP_STELLAR_UNAVAILABLE','Stellar Testnet receipt is unavailable; the transfer is not confirmed.');}
  if(n?.passphrase!==Networks.TESTNET)FAIL(503,'CCTP_WRONG_NETWORK','Stellar Testnet could not be verified.');
  if(r?.status==='NOT_FOUND')return {status:'MINT_PENDING',stellarTransactionHash:stellarHash};
  if(r?.status!=='SUCCESS')FAIL(409,'CCTP_MINT_NOT_CONFIRMED','Stellar has not confirmed a successful mint.');
  try{
    const tx=TransactionBuilder.fromXDR(r.envelopeXdr,Networks.TESTNET);
    if(hex(tx.hash())!==stellarHash)FAIL(409,'CCTP_MINT_MISMATCH','Stellar returned a different transaction hash.');
    verifyMintEnvelope(tx,intent,checked);
    const units=(BigInt(intent.amountUnits)*10n).toString();
    if(String(checked.stellarDestinationUnits)!==units)FAIL(409,'CCTP_MINT_MISMATCH','Attested USDC amount does not match the reviewed zero-fee route.');
    const events=r.events?.contractEventsXdr?.flat().map(e=>JSON.parse(JSON.stringify(e)));
    const transfers=events?.filter(e=>e?.type==='contract'&&e.contract_id===ASSET&&e.body?.v0?.topics?.[0]?.symbol==='transfer'&&
      e.body.v0.topics[1]?.address===FORWARDER&&e.body.v0.topics[2]?.address===intent.recipient)??[];
    if(transfers.length!==1||String(transfers[0].body.v0.data?.i128)!==units)
      FAIL(409,'CCTP_MINT_MISMATCH','No unique exact native Testnet USDC transfer from the Circle forwarder to the recipient was verified.');
    return {status:'MINT_CONFIRMED',sourceTxHash:checked.sourceTxHash,stellarTransactionHash:stellarHash,recipient:intent.recipient,
      stellarDestinationUnits:units,asset:'USDC',assetContract:ASSET,ledger:r.ledger,network:'Stellar Testnet'};
  }catch(e){if(e instanceof ApiError)throw e;FAIL(409,'CCTP_MINT_MISMATCH','The Stellar receipt could not be independently verified.');}
}

export function createBridgeRouter({env=process.env,now=Date.now,adapterLoader=loadDefaultAdapter,receiptVerifier=verifyCctpStellarReceipt,testnetOnly=false,publicReal=false,privatePreview=false,localOnly=false}={}){
  // A separate exact opt-in per route, plus an independent public opt-in. A
  // typo, missing list or Mainnet selection never silently enables anything.
  let appOrigin=null;
  try{const u=new URL(env.REAL_TESTNET_APP_ORIGIN);if(u.username||u.password||u.pathname!=='/'||u.search||u.hash||!(u.protocol==='https:'||localOnly&&u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))throw Error();appOrigin=u.origin;}catch{}
  const requested=(env.REAL_CCTP_TESTNET_ENABLED_CHAINS??'').split(',').map(x=>x.trim()).filter(Boolean);
  const validList=requested.length>0&&new Set(requested).size===requested.length&&requested.every(x=>ROUTE_MAP.has(x));
  const enabled=testnetOnly&&Boolean(appOrigin)&&env.ENABLE_REAL_CCTP_TESTNET==='1'&&validList&&(privatePreview||localOnly||(publicReal&&env.PUBLIC_REAL_CCTP_TESTNET==='1'));
  const publicEnabled=enabled&&publicReal&&env.PUBLIC_REAL_CCTP_TESTNET==='1';
  const allowed=new Set(enabled?requested:[]);
  const adapters=new Map(),cache=new Map(),pending=new Map(),quota=[],sessions=new Map(),mintReviews=new Map(),sourceReviews=new Map();
  let active=0;
  function limit(sessionId,action){
    const t=now(),cost=action==='status'?1:3;
    while(quota.length&&quota[0].t<=t-60_000)quota.shift();
    for(const [k,b] of sessions){while(b.length&&b[0].t<=t-60_000)b.shift();if(!b.length)sessions.delete(k);}
    const b=sessions.get(sessionId)??[],sum=q=>q.reduce((a,x)=>a+x.cost,0);
    if(active>=4||sum(quota)+cost>36||sum(b)+cost>12||sessions.size>=512&&!sessions.has(sessionId))FAIL(429,'CCTP_RATE_LIMIT','Testnet bridge is busy. Please wait before trying again.');
    quota.push({t,cost});b.push({t,cost});sessions.set(sessionId,b);active++;
  }
  async function adapter(id){
    if(!adapters.has(id))adapters.set(id,Promise.resolve().then(()=>adapterLoader(id)).catch(()=>{adapters.delete(id);return null}));
    return adapters.get(id);
  }
  async function readiness(route,force=false){
    if(!allowed.has(route.id))return {ready:false,reason:'Not enabled for this Testnet release.',data:null};
    const previous=cache.get(route.id);
    if(!force&&previous&&previous.expiresAt>now())return previous;
    if(pending.has(route.id))return pending.get(route.id);
    const p=(async()=>{try{
      const a=await adapter(route.id);if(!a||!['readiness','prepare','attestation','mint'].every(k=>typeof a[k]==='function'))throw Error('adapter');
      const data=safeReadiness(await a.readiness(),route);
      return data?{ready:true,data,reason:'Testnet preflight available; wallet signing and funded burn/mint are separate.',expiresAt:now()+STATUS_TTL}:
        {ready:false,data:null,reason:'Source Testnet readiness could not be verified.',expiresAt:now()+5_000};
    }catch{return {ready:false,data:null,reason:'Official Testnet provider data is unavailable.',expiresAt:now()+5_000};}})();
    pending.set(route.id,p);
    try{const r=await p;cache.set(route.id,r);return r;}finally{pending.delete(route.id);}
  }
  async function status(hidePrivate=false){
    // At most two readiness fan-outs per status request; all four adapters
    // share downstream Circle/Stellar endpoints and avoid stampeding them.
    const networks=[];
    for(let i=0;i<ROUTES.length;i+=2){
      networks.push(...await Promise.all(ROUTES.slice(i,i+2).map(async route=>{
        const r=hidePrivate?{ready:false,data:null,reason:'Not enabled for the public Testnet release.'}:await readiness(route);
        return {id:route.id,label:route.label,network:route.label,enabled:r.ready,configured:allowed.has(route.id)&&!hidePrivate,reason:r.reason,sourceWallet:route.sourceWallet,route:route.label+' → Stellar Testnet',asset:'USDC',readiness:r.data};
      })));
    }
    return {enabled:networks.some(r=>r.enabled),configured:enabled&&!hidePrivate,network:'Stellar Testnet',asset:'USDC',networks};
  }
  function mintKey(sessionId,h){return sessionId+':'+h;}
  function sourceKey(sessionId,i){return JSON.stringify([sessionId,i.sourceChain,i.source,i.recipient,i.amountUnits]);}
  async function handle({req,res,url,sessionId,readBody,send,publicRequest=false}){
    if(!url.pathname.startsWith('/api/bridge/'))return false;
    const action=url.pathname.slice('/api/bridge/'.length);
    if(req.method==='GET'&&action==='status'){
      limit(sessionId,action);try{send(res,200,await status(publicRequest));return true;}finally{active--;}
    }
    if(!enabled)FAIL(403,'CCTP_DISABLED','Cross-chain Testnet funding is not enabled.');
    if(req.method!=='POST'||!['prepare','attestation','mint','receipt'].includes(action))FAIL(404,'CCTP_ROUTE','Bridge route not found.');
    if(req.headers.origin!==appOrigin||req.headers['sec-fetch-site']==='cross-site')FAIL(403,'CROSS_ORIGIN','Request must originate from the configured Testnet application.');
    const body=await readBody(req),{route,intent,sourceHash,stellarHash}=cleanBody(body,action);
    if(!allowed.has(route.id))FAIL(403,'CCTP_DISABLED','This source Testnet route is not enabled.');
    limit(sessionId,action);
    try{
      const a=await adapter(route.id);if(!a)FAIL(503,'CCTP_UNAVAILABLE','Source Testnet adapter is unavailable.');
      if(action==='prepare'){
        const current=await readiness(route,true);if(!current.ready)FAIL(503,'CCTP_UNAVAILABLE','Live Testnet route readiness is unavailable.');
        const review=normalizePrepare(await a.prepare(intent),route,intent,now());
        if(route.sourceWallet==='sui'&&review.sourceTxHash){
          for(const [k,v] of sourceReviews)if(v.expiresAt<=now())sourceReviews.delete(k);
          if(sourceReviews.size>=256)FAIL(429,'CCTP_RATE_LIMIT','Too many active source reviews.');
          const key=sourceKey(sessionId,intent);
          const existing=sourceReviews.get(key);
          const digests=existing?.digests??new Set();
          if(digests.size>=8)FAIL(429,'CCTP_RATE_LIMIT','Too many active reviewed source transactions.');
          digests.add(review.sourceTxHash);sourceReviews.set(key,{digests,expiresAt:now()+MINT_TTL});
        }
        send(res,200,{review});return true;
      }
      if(route.sourceWallet==='sui'){const prior=sourceReviews.get(sourceKey(sessionId,intent));
        // A matching reviewed digest binds exact prepared bytes. Recovery from a
        // previous session/restart still requires the adapter's full source
        // transaction structure and intent verification, never raw trust.
        if(prior?.expiresAt>now()&&prior.digests.has(sourceHash))intent.expectedSourceTxHash=sourceHash;
      }
      // Claiming an already-burned transaction must not be denied solely by a
      // transient fee quote or a new-transfer readiness check.
      if(action==='attestation'){send(res,200,receiptState(await a.attestation(sourceHash,intent),sourceHash));return true;}
      if(action==='mint'){
        const r=await a.mint(sourceHash,intent);
        if(r?.status!=='MINT_READY_UNSIGNED'){send(res,200,receiptState(r,sourceHash));return true;}
        if(r.networkPassphrase!==Networks.TESTNET||r.recipient!==intent.recipient||String(r.stellarDestinationUnits)!==(BigInt(intent.amountUnits)*10n).toString()||
          typeof r.transactionXdr!=='string'||r.transactionXdr.length>65536)FAIL(409,'CCTP_MINT_MISMATCH','Unexpected unsigned Stellar mint.');
        const tx=TransactionBuilder.fromXDR(r.transactionXdr,Networks.TESTNET);
        const hash=hex(tx.hash());
        // Verify independently against the source transaction, never a
        // caller-provided attestation or unsigned transaction.
        const checked=await a.attestation(sourceHash,intent);
        if(checked?.status!=='ATTESTED_NOT_MINTED')FAIL(409,'CCTP_ATTESTATION_UNAVAILABLE','The source transaction attestation is no longer available.');
        verifyMintEnvelope(tx,intent,checked);
        if(tx.signatures.length||BigInt(tx.fee)>10_000_000n||String(tx.fee)!==String(r.feeStroops))FAIL(409,'CCTP_MINT_MISMATCH','The unsigned mint contains an unexpected signature or fee.');
        for(const [k,v] of mintReviews)if(v.expiresAt<=now())mintReviews.delete(k);
        if(mintReviews.size>=MAX_MINT_REVIEWS)FAIL(429,'CCTP_RATE_LIMIT','Too many active mint reviews.');
        mintReviews.set(mintKey(sessionId,sourceHash),{hash,expiresAt:now()+MINT_TTL});
        send(res,200,{status:r.status,sourceTxHash:sourceHash,recipient:r.recipient,stellarDestinationUnits:r.stellarDestinationUnits,
          nonce:r.nonce,networkPassphrase:r.networkPassphrase,feeStroops:r.feeStroops,transactionXdr:r.transactionXdr,transactionHash:hash});return true;
      }
      const checked=await a.attestation(sourceHash,intent);
      const prior=mintReviews.get(mintKey(sessionId,sourceHash));
      send(res,200,await receiptVerifier(stellarHash,intent,checked,{expectedHash:prior&&prior.expiresAt>now()?prior.hash:undefined}));return true;
    }finally{active--;}
  }
  return {enabled,publicEnabled,status,handle};
}
