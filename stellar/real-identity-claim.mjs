/** Testnet-only real-identity payment adapter. No browser-supplied provider ID,
 * key, RPC URL, network, or attester authorization is accepted by this module.
 * The caller MUST be a trusted OAuth/payment service: the commitment argument
 * to prepareClaim must be independently recomputed after provider verification.
 * Keep this module server-only. No user's wallet secret is accessed or stored.
 */
import { rpc, Account, Address, Asset, Contract, Keypair, Networks, Operation, StrKey,
  TransactionBuilder, BASE_FEE, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { authorizeReviewedTestnet, verifySignedEntry } from './pq-stellar.mjs';
import { attesterSignerFromEnv } from './service-identity-secrets.mjs';
import { USDC_TESTNET_SAC,usdcTrustlineLedgerKey,UsdcTrustlineError,assertUsdcPaymentAmount,validateUsdcSac,validateUsdcTrustline } from './testnet-usdc-policy.mjs';
export { signerFromPkcs8Base64 } from './service-identity-secrets.mjs';

const TESTNET_RPC='https://soroban-testnet.stellar.org';
export const NATIVE_TESTNET_SAC=Asset.native().contractId(Networks.TESTNET);
export const ESCROW_WASM_HASH='0370ff1272c067d82d114d52e04921d2a964ddf40cf863fe3e0fd54cdcb4bd42';
export const PQ_ACCOUNT_WASM_HASH='9ccd9c9d64ad648dff1b67ea06f4afa2b5e17e83821130d8be421f34a6429548';
const MAX_TX_FEE=10_000_000n; // one native test XLM total ceiling
const DEFAULT_MAX_TX_FEE=String(MAX_TX_FEE);
const READINESS_TTL_MS=15_000, READINESS_FAILURE_TTL_MS=3_000, READINESS_DEADLINE_MS=12_000;
const assert=(ok,message)=>{if(!ok)throw new Error(message);};
const eq=(a,b)=>Buffer.from(a).equals(Buffer.from(b));
const validG=(v,label='Wallet')=>{assert(typeof v==='string'&&StrKey.isValidEd25519PublicKey(v),`${label} must be a classic Stellar G-address`);return v;};
const validC=(v,label='Contract')=>{assert(typeof v==='string'&&StrKey.isValidContract(v),`${label} must be a Stellar C-address`);return v;};
function hex32(v,label){assert(typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)&&!/^0+$/.test(v),`${label} must be nonzero 32-byte lowercase hex`);return v;}
function integer(v,label){assert(typeof v==='string'&&/^(?:0|[1-9][0-9]{0,38})$/.test(v),`${label} must be a canonical base-unit integer string`);return BigInt(v);}
export function realTestnetMaxFeeFromEnv(env=process.env){
  const value=env.REAL_IDENTITY_MAX_FEE_STROOPS??DEFAULT_MAX_TX_FEE;
  const amount=integer(value,'Max fee');
  assert(amount>0n&&amount<=MAX_TX_FEE,'Max fee must be at most one test XLM');
  return value;
}
const addr=v=>Address.fromString(v).toScVal();
const bytes=v=>xdr.ScVal.scvBytes(Buffer.from(v,'hex'));
const i128=v=>nativeToScVal(v,{type:'i128'});
const u64=v=>nativeToScVal(v,{type:'u64'});
const hex=v=>Buffer.from(v).toString('hex');

function invocation(contract,method,args){
  return new xdr.SorobanAuthorizedInvocation({
    function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
      contractAddress:Address.fromString(contract).toScAddress(),functionName:method,args
    })),subInvocations:[]
  });
}
function txFor(account,op,maxTime){
  return new TransactionBuilder(new Account(account.accountId(),account.sequenceNumber()),{
    fee:BASE_FEE,networkPassphrase:Networks.TESTNET,timebounds:{minTime:'0',maxTime:String(maxTime)}
  }).addOperation(op).build();
}
function ensureUnchanged(raw,prepared,maxFee){
  assert(raw.source===prepared.source&&raw.sequence===prepared.sequence&&prepared.networkPassphrase===Networks.TESTNET&&
    raw.operations.length===1&&prepared.operations.length===1&&raw.operations[0].type===prepared.operations[0].type&&
    raw.operations[0].source===prepared.operations[0].source&&eq(raw.operations[0].func.toXdr(),prepared.operations[0].func.toXdr())&&
    JSON.stringify(raw.timeBounds)===JSON.stringify(prepared.timeBounds)&&prepared.signatures.length===0&&
    /^[0-9]+$/.test(prepared.fee)&&BigInt(prepared.fee)<=maxFee,
  'RPC changed the approved Testnet transaction or exceeded fee ceiling');
}
function isFreshSimulation(sim){return rpc.Api.isSimulationSuccess(sim)&&!rpc.Api.isSimulationRestore(sim)&&sim.result?.retval;}

export function createRealTestnetAdapter(config,options={}) {
  return createFixedAssetTestnetAdapter(config,options,false);
}
// Separate explicit entry point, never selected by the existing XLM environment route.
export function createUsdcTestnetAdapter(config,options={}) {
  return createFixedAssetTestnetAdapter(config,options,true);
}
function createFixedAssetTestnetAdapter(config,options,isUsdc) {
  const tokenContract=isUsdc?USDC_TESTNET_SAC:NATIVE_TESTNET_SAC;
  const assetLabel=isUsdc?'native test USDC':'native test XLM';
  const escrowContract=validC(config.escrowContract,'Escrow contract');
  const attesterContract=validC(config.attesterContract,'Attester contract');
  if(isUsdc)assert(escrowContract!==attesterContract&&escrowContract!==tokenContract&&attesterContract!==tokenContract,'USDC escrow, attester and token contract IDs must be distinct');
  const signer=config.attesterSigner;
  if(signer!=null)assert(signer?.privateKey?.type==='private'&&signer.privateKey.asymmetricKeyType==='ml-dsa-65'&&signer.publicKey?.length===1952,'ML-DSA-65 attester required');
  const maxFee=BigInt(realTestnetMaxFeeFromEnv({REAL_IDENTITY_MAX_FEE_STROOPS:config.maxFeeStroops}));
  const readSource=config.readSource?validG(config.readSource,'Read-only fee source'):null;
  const server=options.rpc??new rpc.Server(TESTNET_RPC,{timeout:25_000});
  const escrow=new Contract(escrowContract);
  const attester=new Contract(attesterContract);
  const submissionAttempts=new Map();
  const now=options.now??Date.now;
  let readinessCache=null,readinessPending=null;
  const requireSigner=()=>assert(signer!=null,'Attester unavailable; new opens and claims disabled; refunds remain available');

  async function readRpc(call){
    // Retry only a bounded read-only transport call, never a transaction.
    try{return await call();}catch(error){
      if(!['ECONNABORTED','ETIMEDOUT','ECONNRESET','EAI_AGAIN','ERR_NETWORK'].includes(error?.code)&&![429,502,503,504].includes(error?.response?.status))throw error;
      await new Promise(resolve=>setTimeout(resolve,250));return call();
    }
  }
  async function validateNetwork(){
    const network=await readRpc(()=>server.getNetwork());
    assert(network.passphrase===Networks.TESTNET&&network.protocolVersion>=30,'Protocol 30 Stellar Testnet is required');
  }
  async function clock(){
    const time=Number((await readRpc(()=>server.getHealth())).latestLedgerCloseTime);
    assert(Number.isSafeInteger(time)&&time>0,'Testnet ledger clock unavailable');return time;
  }
  async function sourceAccount(source){
    const account=await readRpc(()=>server.getAccount(validG(source)));
    assert(account.accountId()===source,'RPC returned a different source account');return account;
  }
  async function read(account,operation,ledgerTime){
    const tx=txFor(account,operation,ledgerTime+90);
    const sim=await readRpc(()=>server.simulateTransaction(tx));
    assert(isFreshSimulation(sim),'Cannot verify contract state; absent/archived data or RPC unavailable');
    return scValToNative(sim.result.retval);
  }
  async function checkTrustline(wallet,units,direction){
    if(!isUsdc)return;
    const key=usdcTrustlineLedgerKey(wallet);
    let result;try{result=await readRpc(()=>server.getLedgerEntries(key));}
    catch{throw new UsdcTrustlineError('USDC_TRUSTLINE_UNAVAILABLE','Could not verify USDC trustline on Testnet. Try again after the network recovers.');}
    if(Array.isArray(result?.entries)&&result.entries.length===0)throw new UsdcTrustlineError('USDC_TRUSTLINE_REQUIRED','Trustline missing: create an authorized native test USDC trustline first.');
    if(result?.entries?.length!==1||result.entries[0]?.val?.type!=='trustline')throw new UsdcTrustlineError('USDC_TRUSTLINE_UNAVAILABLE','Testnet returned unexpected USDC trustline data.');
    validateUsdcTrustline(result.entries[0].val.value,wallet,units,direction);
  }
  function checkUsdcSourceAuth(op,method,args){
    if(!isUsdc)return;
    const expected=invocation(escrowContract,method,args);
    if(method==='open'){
      expected.subInvocations.push(invocation(tokenContract,'transfer',[args[0],addr(escrowContract),args[3]]));
    }
    assert(Array.isArray(op.auth)&&op.auth.length===1&&op.auth[0].credentials.type==='sorobanCredentialsSourceAccount'&&
      eq(op.auth[0].rootInvocation.toXdr(),expected.toXdr()),'USDC prepared transaction contains unexpected source or transfer authorization');
  }
  async function validateDeployment(mustAttest){
    // Both reviewed direct-WASM instances and immutable constructor fields in
    // one public ledger read. Validate addresses (never rely on response order).
    const footprints=[escrow.getFootprint(),attester.getFootprint(),...(isUsdc?[new Contract(tokenContract).getFootprint()]:[])];
    const result=await readRpc(()=>server.getLedgerEntries(...footprints));
    assert(result.entries?.length===footprints.length,'Deployed contract instances absent or archived');
    const instances=new Map();
    for(const entry of result.entries){
      const data=entry.val?.value;
      assert(entry.val?.type==='contractData'&&data.key.type==='scvLedgerKeyContractInstance'&&
        data.durability.name==='persistent'&&data.val.type==='scvContractInstance','Malformed deployed contract instance');
      const id=Address.fromScAddress(data.contract).toString();
      assert([escrowContract,attesterContract,...(isUsdc?[tokenContract]:[])].includes(id)&&!instances.has(id),'RPC returned unexpected contract instance');
      instances.set(id,data.val.value);
    }
    const escrowInstance=instances.get(escrowContract),pqInstance=instances.get(attesterContract);
    for(const [instance,digest] of [[escrowInstance,ESCROW_WASM_HASH],[pqInstance,PQ_ACCOUNT_WASM_HASH]]){
      assert(instance?.executable.type==='contractExecutableWasm'&&hex(instance.executable.value.value)===digest,'Contract executable does not match reviewed WASM');
    }
    function field(instance,name){
      const rows=(instance.storage??[]).filter(e=>{
        const k=scValToNative(e.key);return Array.isArray(k)&&k.length===1&&k[0]===name;
      });
      assert(rows.length===1,'Expected immutable contract constructor field missing');
      return scValToNative(rows[0].val);
    }
    assert(field(escrowInstance,'Attester')===attesterContract&&field(escrowInstance,'Token')===tokenContract,'Escrow is not configured for this attester and '+assetLabel);
    if(isUsdc)validateUsdcSac(instances.get(tokenContract));
    const pub=field(pqInstance,'Owner');
    assert(pub instanceof Uint8Array&&pub.length===1952,'Malformed on-chain attester public key');
    if(mustAttest){requireSigner();assert(eq(pub,signer.publicKey),'Configured attester key does not own this deployed account');}
    return pub;
  }

  // Only public readiness flags leave this module; the on-chain public key and
  // host-derived signing key are compared locally. Never cache a stale positive
  // after expiry. Concurrent status requests share one bounded read operation.
  async function readiness(){
    if(readinessCache&&readinessCache.until>now())return readinessCache.value;
    if(readinessPending)return readinessPending;
    const failed={canReadRefund:false,canAttest:false};
    const validation=(async()=>{
      try{
        const checks=await Promise.allSettled([validateNetwork(),validateDeployment(false),clock(),...(readSource?[sourceAccount(readSource)]:[])]);
        if(checks.some(c=>c.status!=='fulfilled'))return failed;
        const pub=checks[1].value;
        return {canReadRefund:true,canAttest:signer!=null&&eq(pub,signer.publicKey)};
      }catch{return failed;}
    })();
    let timer;
    // Even if a read transport needs a retry, public status is bounded. Keep
    // the underlying single flight until it settles so timeouts cannot create
    // a pile-up of concurrent RPC requests.
    readinessPending=Promise.race([validation,new Promise(resolve=>{timer=setTimeout(()=>resolve(failed),READINESS_DEADLINE_MS);})])
      .then(value=>{
        clearTimeout(timer);
        const ttl=value.canReadRefund&&(!signer||value.canAttest)?READINESS_TTL_MS:READINESS_FAILURE_TTL_MS;
        readinessCache={until:now()+ttl,value:Object.freeze(value)};
        return readinessCache.value;
      });
    const pending=readinessPending;
    void Promise.allSettled([validation,pending]).then(()=>{if(readinessPending===pending)readinessPending=null;});
    return readinessPending;
  }

  async function preflight(source,mustAttest=false,networkChecked=false){
    if(!networkChecked)await validateNetwork();
    const [account,ledgerTime,attesterPublicKey]=await Promise.all([sourceAccount(source),clock(),validateDeployment(mustAttest)]);
    return {account,ledgerTime,attesterPublicKey};
  }
  async function readPayment(account,ledgerTime,sender,paymentId){
    const value=await read(account,escrow.call('get',addr(sender),bytes(paymentId)),ledgerTime);
    if(value===null)return null;
    assert(value&&value.sender===sender&&typeof value.amount==='bigint'&&value.amount>0n&&
      typeof value.expires_at==='bigint'&&value.expires_at>0n&&value.expires_at<=BigInt(Number.MAX_SAFE_INTEGER)&&
      value.commitment instanceof Uint8Array&&value.commitment.length===32&&
      Array.isArray(value.status)&&value.status.length===1&&['Pending','Claimed','Refunded'].includes(value.status[0]),'Malformed chain payment record');
    const status=value.status[0];
    assert(status==='Claimed'?typeof value.recipient==='string':value.recipient===null,'Inconsistent settlement record');
    return {sender,paymentId,commitment:hex(value.commitment),amountUnits:value.amount.toString(),
      expiresAt:value.expires_at.toString(),status,recipient:value.recipient,
      escrowContract,assetContract:tokenContract,ledgerTime:String(ledgerTime)};
  }
  function output(prepared,payment,action,details={}){
    return {mode:isUsdc?'real-identity-usdc-testnet':'real-identity-testnet',network:'testnet',networkPassphrase:Networks.TESTNET,asset:assetLabel,
      escrowContract,tokenContract,identityAttester:attesterContract,action,
      source:prepared.source,sender:payment.sender,paymentId:payment.paymentId,
      ...(payment.amountUnits!==undefined?{amountUnits:payment.amountUnits,expiresAt:payment.expiresAt}:{}),
      transactionHash:hex(prepared.hash()),feeStroops:prepared.fee,
      envelopeExpiresAt:prepared.timeBounds.maxTime,unsignedEnvelopeXdr:prepared.toXDR(),
      transactionStatus:'not-submitted',requiresWalletSignature:true,...details};
  }
  function validateSenderAndId(input){
    return {sender:validG(input.sender,'Sender'),paymentId:hex32(input.paymentId,'Payment ID')};
  }
  async function getPayment(input){
    const {sender,paymentId}=validateSenderAndId(input);
    const source=validG(input.source??readSource??sender,'Read-only source');
    const {account,ledgerTime}=await preflight(source);
    return readPayment(account,ledgerTime,sender,paymentId);
  }
  async function prepareOpen(input){
    const {sender,paymentId}=validateSenderAndId(input);
    const source=validG(input.source,'Source');assert(source===sender,'Only sender wallet can open payment');
    const commitment=hex32(input.commitment,'Identity commitment');
    const amountUnits=integer(input.amountUnits,'Amount'),expiresAt=integer(input.expiresAt,'Expiry');
    assert(amountUnits>0n&&amountUnits<2n**127n,'Amount outside positive i128');
    if(isUsdc)assertUsdcPaymentAmount(amountUnits);
    requireSigner();
    const {account,ledgerTime}=await preflight(source,true);
    assert(expiresAt>BigInt(ledgerTime)&&expiresAt<=BigInt(ledgerTime)+90n*86400n,'Expiry must be within next 90 days');
    assert(await readPayment(account,ledgerTime,sender,paymentId)===null,'Payment ID already exists');
    await checkTrustline(sender,amountUnits,'out');
    const args=[addr(sender),bytes(paymentId),bytes(commitment),i128(amountUnits),u64(expiresAt)];
    const raw=txFor(account,escrow.call('open',...args),Math.min(ledgerTime+90,Number(expiresAt)));
    const prepared=await readRpc(()=>server.prepareTransaction(raw));ensureUnchanged(raw,prepared,maxFee);
    checkUsdcSourceAuth(prepared.operations[0],'open',args);
    return output(prepared,{sender,paymentId,amountUnits:String(amountUnits),expiresAt:String(expiresAt)},'open',{identityCommitment:commitment});
  }
  async function prepareClaim(input){
    const {sender,paymentId}=validateSenderAndId(input);
    const source=validG(input.source,'Source'),recipient=validG(input.recipient,'Recipient');
    assert(source===recipient,'Only recipient wallet may be the source of this claim');
    // Trusted server-only OAuth result. The contract commitment must already
    // bind this stable provider ID. Never expose this function as raw HTTP args.
    const commitment=hex32(input.commitment,'Verified identity commitment');
    requireSigner();
    const {account,ledgerTime}=await preflight(source,true);
    const payment=await readPayment(account,ledgerTime,sender,paymentId);
    assert(payment?.status==='Pending','Payment does not exist or is already settled');
    assert(payment.commitment===commitment,'Verified social identity does not match deposited commitment');
    assert(BigInt(payment.expiresAt)>BigInt(ledgerTime),'Payment has expired');
    await checkTrustline(recipient,BigInt(payment.amountUnits),'in');
    const args=[addr(sender),bytes(paymentId),bytes(commitment),addr(recipient)];
    const reviewed=invocation(escrowContract,'claim',args);
    const deadline=Math.min(ledgerTime+90,Number(payment.expiresAt));
    const raw=txFor(account,escrow.call('claim',...args),deadline);
    const sim=await readRpc(()=>server.simulateTransaction(raw,undefined,'record'));
    assert(isFreshSimulation(sim)&&Array.isArray(sim.result.auth),'Could not record claim authorization');
    const latest=Number(sim.latestLedger);
    let pqCount=0,sourceCount=0;const auth=[];
    // Validate ALL entries before signing any. Reject other accounts, delegated
    // signers or unknown nested invocations, rather than signing a partial tree.
    for(const entry of sim.result.auth){
      assert(eq(entry.rootInvocation.toXdr(),reviewed.toXdr()),'Unexpected claim invocation');
      if(entry.credentials.type==='sorobanCredentialsSourceAccount'){sourceCount++;continue;}
      assert(entry.credentials.type==='sorobanCredentialsAddressV2'&&
        Address.fromScAddress(entry.credentials.addressV2.address).toString()===attesterContract,'Unexpected claim credential');
      pqCount++;
    }
    assert(pqCount===1&&sourceCount===1,'Expected exactly one attester and recipient source authorization');
    for(const entry of sim.result.auth){
      if(entry.credentials.type==='sorobanCredentialsSourceAccount'){auth.push(entry);continue;}
      auth.push(await authorizeReviewedTestnet({entry,reviewedInvocation:reviewed,account:attesterContract,latestLedger:latest,expiresLedger:latest+30,signer}));
    }
    const call=txFor(account,Operation.invokeContractFunction({contract:escrowContract,function:'claim',args,auth}),deadline);
    const enforced=await readRpc(()=>server.simulateTransaction(call,undefined,'enforce'));
    assert(isFreshSimulation(enforced),'Testnet rejected exact ML-DSA claim authorization');
    const prepared=rpc.assembleTransaction(call,enforced).build();ensureUnchanged(call,prepared,maxFee);
    const preparedAuth=prepared.operations[0].auth;
    assert(preparedAuth.length===auth.length&&auth.every((entry,i)=>eq(entry.toXdr(),preparedAuth[i].toXdr())),'Prepared claim altered reviewed authorization');
    return output(prepared,payment,'claim',{recipient,identityCommitment:commitment,postQuantumAttestation:'verified-by-testnet-simulation; wallet signature and submission still required'});
  }
  async function prepareRefund(input){
    const {sender,paymentId}=validateSenderAndId(input);
    const source=validG(input.source,'Source');assert(source===sender,'Only original sender wallet can refund payment');
    const {account,ledgerTime}=await preflight(source);
    const payment=await readPayment(account,ledgerTime,sender,paymentId);
    assert(payment?.status==='Pending','Payment does not exist or is already settled');
    assert(BigInt(payment.expiresAt)<=BigInt(ledgerTime),'Payment is not expired');
    await checkTrustline(sender,BigInt(payment.amountUnits),'in');
    const args=[addr(sender),bytes(paymentId)];
    const raw=txFor(account,escrow.call('refund',...args),ledgerTime+90);
    const prepared=await readRpc(()=>server.prepareTransaction(raw));ensureUnchanged(raw,prepared,maxFee);
    checkUsdcSourceAuth(prepared.operations[0],'refund',args);
    return output(prepared,payment,'refund');
  }
  async function getTransaction(hash,networkChecked=false){
    hex32(hash,'Transaction hash');if(!networkChecked)await validateNetwork();
    const result=await readRpc(()=>server.getTransaction(hash));
    assert(['SUCCESS','FAILED','NOT_FOUND'].includes(result.status),'Unknown Testnet transaction status');
    return {hash,status:result.status,...(result.ledger!==undefined?{ledger:result.ledger}:{}),network:'testnet'};
  }
  async function submitReviewed({unsignedEnvelopeXdr,signedEnvelopeXdr,expectedSource}){
    // The unsigned envelope is from server-side one-time review, NOT from the
    // request body. Verify exact immutable envelope hash and actual signature.
    validG(expectedSource,'Expected source');
    for(const value of [unsignedEnvelopeXdr,signedEnvelopeXdr])assert(typeof value==='string'&&value.length<=32768&&/^[A-Za-z0-9+/]+={0,2}$/.test(value),'Invalid reviewed XDR');
    const approved=TransactionBuilder.fromXDR(unsignedEnvelopeXdr,Networks.TESTNET),signed=TransactionBuilder.fromXDR(signedEnvelopeXdr,Networks.TESTNET);
    assert(approved.toEnvelope().type==='envelopeTypeTx'&&signed.toEnvelope().type==='envelopeTypeTx'&&approved.source===expectedSource&&signed.source===expectedSource&&
      approved.signatures.length===0&&signed.signatures.length===1&&eq(approved.hash(),signed.hash()),'Wallet returned a different reviewed transaction');
    const key=Keypair.fromPublicKey(expectedSource),sig=signed.signatures[0];
    assert(eq(sig.hint.value,key.signatureHint())&&key.verify(signed.hash(),sig.signature.value),'Invalid source wallet signature');
    const op=signed.operations[0];
    assert(signed.operations.length===1&&op.type==='invokeHostFunction'&&!op.source&&
      op.func.type==='hostFunctionTypeInvokeContract'&&Address.fromScAddress(op.func.invokeContract.contractAddress).toString()===escrowContract&&
      /^[0-9]+$/.test(signed.fee)&&BigInt(signed.fee)<=maxFee,'Reviewed transaction not a bounded escrow invocation');
    const call=op.func.invokeContract, method=call.functionName.toString(), args=call.args.map(scValToNative);
    assert((method==='open'&&args.length===5&&args[0]===expectedSource)||
      (method==='refund'&&args.length===2&&args[0]===expectedSource)||
      (method==='claim'&&args.length===4&&args[3]===expectedSource),'Reviewed transaction has wrong wallet role or action');
    const sender=validG(args[0],'Sender'),paymentId=hex32(hex(args[1]),'Payment ID');
    const hash=hex(signed.hash());
    // Recheck status by tx hash BEFORE any broadcast. A client retry after an
    // ambiguous HTTP response returns confirmed status if the same hash landed.
    await validateNetwork();
    const previous=await getTransaction(hash,true);
    if(previous.status!=='NOT_FOUND')return previous;
    const {account,ledgerTime,attesterPublicKey}=await preflight(expectedSource,method==='open',true);
    assert(BigInt(signed.timeBounds?.maxTime??0)>BigInt(ledgerTime)&&BigInt(signed.timeBounds.maxTime)<=BigInt(ledgerTime)+90n,'Wallet transaction is expired or unbounded');
    assert(BigInt(account.sequenceNumber())+1n===BigInt(signed.sequence),'Wallet sequence changed; review again');
    const payment=await readPayment(account,ledgerTime,sender,paymentId);
    if(method==='open'){
      assert(payment===null,'Payment already exists; never submit a second deposit');
      hex32(hex(args[2]),'Identity commitment');assert(typeof args[3]==='bigint'&&args[3]>0n&&typeof args[4]==='bigint'&&args[4]>BigInt(ledgerTime)&&args[4]<=BigInt(ledgerTime)+90n*86400n,'Invalid open amount or expiry');
      if(isUsdc)assertUsdcPaymentAmount(args[3]);
      await checkTrustline(sender,args[3],'out');
      checkUsdcSourceAuth(op,'open',call.args);
    }else{
      assert(payment?.status==='Pending','Payment already settled or missing');
      if(method==='claim'){
        assert(payment.commitment===hex(args[2])&&BigInt(payment.expiresAt)>BigInt(ledgerTime),'Claim commitment changed or expired');
        await checkTrustline(expectedSource,BigInt(payment.amountUnits),'in');
        const reviewed=invocation(escrowContract,'claim',call.args);
        const pq=op.auth.filter(entry=>entry.credentials.type==='sorobanCredentialsAddressV2');
        const source=op.auth.filter(entry=>entry.credentials.type==='sorobanCredentialsSourceAccount');
        assert(op.auth.length===2&&pq.length===1&&source.length===1&&op.auth.every(entry=>eq(entry.rootInvocation.toXdr(),reviewed.toXdr()))&&
          Address.fromScAddress(pq[0].credentials.addressV2.address).toString()===attesterContract&&verifySignedEntry(pq[0],attesterPublicKey),'Invalid or altered claim attester authorization');
      } else {assert(BigInt(payment.expiresAt)<=BigInt(ledgerTime),'Refund is not yet available');
        await checkTrustline(sender,BigInt(payment.amountUnits),'in');
        checkUsdcSourceAuth(op,'refund',call.args);}
    }
    // Only this exact wallet-signed envelope, only once per process. No
    // rebuilding or sequence repair. Caller durably records hash before sending
    // and, on restart, polls instead of re-submitting until envelope expires.
    for(const [key,old] of submissionAttempts)if(old.expiresAt<=ledgerTime)submissionAttempts.delete(key);
    if(submissionAttempts.has(hash))return {hash,status:submissionAttempts.get(hash).status,network:'testnet'};
    assert(submissionAttempts.size<2000,'Submission tracking limit reached; inspect receipt later');
    const attempt={status:'UNKNOWN',expiresAt:Number(signed.timeBounds.maxTime)};submissionAttempts.set(hash,attempt);
    let response;
    try{response=await server.sendTransaction(signed);}catch{return {hash,status:'UNKNOWN',network:'testnet'};}
    if(response.hash!==hash)return {hash,status:'UNKNOWN',network:'testnet'};
    attempt.status=['PENDING','DUPLICATE'].includes(response.status)?'PENDING':response.status==='ERROR'?'REJECTED':'UNKNOWN';
    return {hash,status:attempt.status,network:'testnet'};
  }
  return {getPayment,prepareOpen,prepareClaim,prepareRefund,submitReviewed,getTransaction,readiness,canAttest:signer!=null};
}

export function realTestnetAdapterFromEnv(env=process.env){
  if(env.ENABLE_REAL_IDENTITY_TESTNET!=='1')return null;
  // No auto-generated fallback. Without attester key, read/refund only, never
  // silently create a different attester or take new deposits.
  return createRealTestnetAdapter({escrowContract:env.REAL_IDENTITY_ESCROW_CONTRACT,
    attesterContract:env.REAL_IDENTITY_ATTESTER_CONTRACT,
    attesterSigner:attesterSignerFromEnv(env),
    ...(env.REAL_IDENTITY_READ_SOURCE?{readSource:env.REAL_IDENTITY_READ_SOURCE}:{}),
    maxFeeStroops:realTestnetMaxFeeFromEnv(env)});
}
