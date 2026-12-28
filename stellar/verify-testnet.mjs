// Independent, read-only Testnet evidence verifier. Never loads service env,
// signs, funds, broadcasts or uses a private key. Historical receipt retention
// is bounded by the provider; absence is not a confirmed failed transaction.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Address,Asset,Contract,Keypair,Networks,TransactionBuilder,rpc,scValToNative} from '@stellar/stellar-sdk';
import {verifySignedEntry} from './pq-stellar.mjs';
const ROOT=new URL('../',import.meta.url);
const RPC='https://soroban-testnet.stellar.org';
const NATIVE=Asset.native().contractId(Networks.TESTNET);
const hex=x=>Buffer.from(x).toString('hex');
const sha=x=>createHash('sha256').update(x).digest('hex');
const same=(a,b)=>Buffer.from(a).equals(Buffer.from(b));
class EvidenceMismatch extends Error {}
class EvidenceUnavailable extends Error {}
const need=(ok,msg)=>{if(!ok)throw new EvidenceMismatch(msg);};
const absent=msg=>{throw new EvidenceUnavailable(msg);};
function eq(a,b,msg){need(a===b,msg);}
const jsonEqual=(a,b,msg)=>need(JSON.stringify(a)===JSON.stringify(b),msg);
const listEq=(a,b,msg)=>need(Array.isArray(a)&&a.length===b.length&&a.every((v,i)=>v===b[i]),msg);
const XLM=units=>{const x=BigInt(units);return (x/10000000n)+'.'+(x%10000000n).toString().padStart(7,'0');};
function native(v){const x=scValToNative(v);return x instanceof Uint8Array?hex(x):typeof x==='bigint'?String(x):x;}
function checkWallet(tx,source){eq(tx.source,source,'wrong transaction source');eq(tx.signatures.length,1,'expected one outer wallet signature');const k=Keypair.fromPublicKey(source),sig=tx.signatures[0];need(same(sig.hint.value,k.signatureHint())&&k.verify(tx.hash(),sig.signature.value),'invalid Ed25519 source signature');}
function onlyOp(tx,kind){eq(tx.operations.length,1,'not exactly one operation');const op=tx.operations[0];eq(op.type,kind,'unexpected operation type');need(!op.source,'operation source override');return op;}
function verifyDeploy(tx,r,{source,contract,wasm,args}){
 checkWallet(tx,source);const op=onlyOp(tx,'invokeHostFunction');eq(op.func.type,'hostFunctionTypeCreateContractV2','wrong deployment function');const d=op.func.createContractV2;eq(hex(d.executable.wasmHash.value),wasm,'deployed WASM hash mismatch');eq(scValToNative(r.returnValue),contract,'wrong deployed contract return value');eq(d.contractIdPreimage.type,'contractIdPreimageFromAddress','unexpected deployment preimage');eq(Address.fromScAddress(d.contractIdPreimage.fromAddress.address).toString(),source,'wrong deployer preimage');const actual=d.constructorArgs.map(native);if(args)listEq(actual,args,'constructor args mismatch');return d.constructorArgs;
}
function callMatches(fn,contract,method,args){need(fn.type==='sorobanAuthorizedFunctionTypeContractFn','unexpected authorization function');const c=fn.contractFn;eq(Address.fromScAddress(c.contractAddress).toString(),contract,'auth contract mismatch');eq(c.functionName.toString(),method,'auth action mismatch');need(c.args.length===args.length&&c.args.every((v,i)=>same(v.toXdr(),args[i].toXdr())),'authorization invocation arguments differ');}
function eventMap(event){const rows=event.data?.map;need(Array.isArray(rows),'missing escrow event data map');const out={};for(const row of rows){const k=row.key?.symbol;need(typeof k==='string'&&!Object.hasOwn(out,k),'duplicate/malformed event data field');out[k]=row.val;}return out;}
function verifyPayment(tx,r,fixture,p,action,owner){
 const open=action==='open',claim=action==='claim',recipient=claim?fixture.recipient:fixture.sender,source=open?fixture.sender:recipient;
 checkWallet(tx,source);
 const op=onlyOp(tx,'invokeHostFunction');eq(op.func.type,'hostFunctionTypeInvokeContract','not contract invocation');
 const call=op.func.invokeContract;eq(Address.fromScAddress(call.contractAddress).toString(),fixture.escrow,'wrong escrow contract');eq(call.functionName.toString(),action,'wrong invoked action');
 const args=open?[fixture.sender,p.paymentId,p.commitment,p.amountStroops,p.expiresAtUnix]:claim?[fixture.sender,p.paymentId,p.commitment,fixture.recipient]:[fixture.sender,p.paymentId];
 listEq(call.args.map(native),args,'invoice/payment invocation args mismatch');
 const auth=op.auth;eq(auth.length,claim?2:1,'wrong auth count');let sources=0,pq=0;
 for(const entry of auth){
  const root=entry.rootInvocation;callMatches(root.function,fixture.escrow,action,call.args);
  const children=root.subInvocations;
  if(entry.credentials.type==='sorobanCredentialsSourceAccount'){
   sources++;eq(children.length,open?1:0,'wrong source auth child count');
   if(open){const child=children[0];eq(child.subInvocations.length,0,'unexpected nested transfer child');eq(child.function.type,'sorobanAuthorizedFunctionTypeContractFn','non-contract auth transfer');const c=child.function.contractFn;eq(Address.fromScAddress(c.contractAddress).toString(),NATIVE,'transfer authorization not native XLM');eq(c.functionName.toString(),'transfer','unexpected child function');listEq(c.args.map(native),[fixture.sender,fixture.escrow,p.amountStroops],'authorized native transfer differs');}
  }else{
   need(claim&&entry.credentials.type==='sorobanCredentialsAddressV2','unexpected attester credential');
   eq(children.length,0,'unexpected attester child invocation');pq++;const cred=entry.credentials.addressV2;
   eq(Address.fromScAddress(cred.address).toString(),fixture.attester,'wrong attester credential address');need(cred.signatureExpirationLedger>=r.ledger,'ML-DSA authorization expired before settlement');need(verifySignedEntry(entry,owner),'CAP-71 V2 ML-DSA-65 authorization cryptographic verification failed');
  }
 }
 eq(sources,1,'wrong source auth count');eq(pq,claim?1:0,'wrong ML-DSA auth count');
 const events=r.events?.contractEventsXdr?.flat().map(e=>JSON.parse(JSON.stringify(e)));need(Array.isArray(events),'missing transaction contract events');
 const nativeTransfers=events.filter(e=>e.type==='contract'&&e.contract_id===NATIVE&&e.body?.v0?.topics?.[0]?.symbol==='transfer');
 const escrowEvents=events.filter(e=>e.type==='contract'&&e.contract_id===fixture.escrow&&['opened','settled'].includes(e.body?.v0?.topics?.[0]?.symbol));
 eq(nativeTransfers.length,1,'expected exactly one native asset transfer');eq(escrowEvents.length,1,'expected exactly one escrow payment event');
 const transfer=nativeTransfers[0].body.v0, event=escrowEvents[0].body.v0,from=open?fixture.sender:fixture.escrow,to=open?fixture.escrow:recipient;
 eq(transfer.topics[1]?.address,from,'transfer source mismatch');eq(transfer.topics[2]?.address,to,'transfer destination mismatch');eq(transfer.topics[3]?.string,'native','wrong native asset event');eq(transfer.data?.i128,p.amountStroops,'transfer amount mismatch');
 eq(event.topics[0]?.symbol,open?'opened':'settled','escrow event action mismatch');eq(event.topics[1]?.address,fixture.sender,'escrow event sender mismatch');eq(event.topics[2]?.bytes,p.paymentId,'escrow payment ID mismatch');const data=eventMap(event);
 eq(data.amount?.i128,p.amountStroops,'escrow event amount mismatch');
 const time=BigInt(r.createdAt),expiry=BigInt(p.expiresAtUnix);
 if(open){eq(data.commitment?.bytes,p.commitment,'escrow commitment mismatch');eq(data.expires_at?.u64,p.expiresAtUnix,'escrow expiry mismatch');need(time<expiry,'deposit recorded after expiry');}
 else{eq(data.recipient?.address,recipient,'settled recipient mismatch');jsonEqual(data.state?.vec,[{symbol:p.settlementStatus}],'escrow settlement state mismatch');need(claim?time<expiry:time>=expiry,'settlement violates expiry rule');}
 return {hash:hex(tx.hash()),ledger:r.ledger,paymentId:p.paymentId,amountXlm:XLM(p.amountStroops),from,to,walletSignature:'verified',escrowEvent:open?'opened':p.settlementStatus,...(claim?{mlDsa65:'verified'}:{})};
}
export async function verifyTestnet({server=new rpc.Server(RPC,{timeout:20_000}),manifest,log=console.log}={}){
 const m=manifest??JSON.parse(await readFile(new URL('evidence/judges-testnet-manifest.json',ROOT),'utf8'));
 const result={schemaVersion:1,checkedAt:new Date().toISOString(),network:'Stellar Testnet',rpc:RPC,checks:[],scope:m.scope};
 let errors=0,unavailable=0;
 async function check(label,fn){try{const detail=await fn();result.checks.push({label,status:'PASS',detail});log('PASS  '+label);return detail;}catch(e){const status=e instanceof EvidenceUnavailable?'UNAVAILABLE':'MISMATCH';if(status==='MISMATCH')errors++;else unavailable++;result.checks.push({label,status,reason:String(e.message??e)});log(status+'  '+label+' — '+e.message);return null;}}
 async function readRpc(fn){try{return await fn();}catch(e){if(![429,502,503,504].includes(e?.response?.status)&&!['ECONNRESET','ETIMEDOUT','ECONNABORTED','EAI_AGAIN','ERR_NETWORK'].includes(e?.code))throw new EvidenceUnavailable('RPC read unavailable: '+String(e?.code??e?.response?.status??'transport error'));await new Promise(r=>setTimeout(r,300));try{return await fn();}catch{throw new EvidenceUnavailable('RPC read unavailable after one retry');}}}
 const receiptReads=new Map();
 async function receipt(expected){const outcome=receiptReads.get(expected.hash);need(outcome,'missing scheduled receipt');if(outcome.status==='rejected')throw outcome.reason;const r=outcome.value;if(r.status==='NOT_FOUND')absent('Receipt not found in RPC retention window; recorded ledger '+expected.ledger+', oldest available '+(r.oldestLedger??'unknown')+'. No conclusion on historical success.');eq(r.status,'SUCCESS','recorded transaction is not successful');eq(r.ledger,expected.ledger,'receipt ledger mismatch');const tx=TransactionBuilder.fromXDR(r.envelopeXdr,Networks.TESTNET);eq(hex(tx.hash()),expected.hash,'returned signed transaction hash differs');eq(tx.toEnvelope().type,'envelopeTypeTx','unexpected envelope format');return {tx,r};}
 const network=await check('Official RPC network and native Testnet asset',async()=>{eq(m.officialRpc,RPC,'manifest RPC differs');eq(m.networkPassphrase,Networks.TESTNET,'manifest network differs');eq(m.asset.contract,NATIVE,'manifest native SAC mismatch');const n=await readRpc(()=>server.getNetwork());eq(n.passphrase,Networks.TESTNET,'RPC not Stellar Testnet');need(n.protocolVersion>=m.minimumProtocolVersion,'Protocol 30 required');return {protocolVersion:n.protocolVersion,assetContract:NATIVE};});
 if(network){
  // Fetch receipts with at most three concurrent reads. Store settled promises,
  // preserving per-receipt outage/retention results and deterministic reporting.
  const receiptPlans=[m.historicalWalletFixture.attesterDeployment,m.historicalWalletFixture.escrowDeployment,m.hostedDeployment.attesterDeployment,m.hostedDeployment.escrowDeployment,m.hostedDeployment.funding,...(m.hostedRealIdentityDeposit?[m.hostedRealIdentityDeposit.deposit]:[]),...m.historicalWalletFixture.payments.flatMap(p=>[p.deposit,p.settlement])];
  for(let offset=0;offset<receiptPlans.length;offset+=3){
   const batch=receiptPlans.slice(offset,offset+3);
   const outcomes=await Promise.allSettled(batch.map(p=>readRpc(()=>server.getTransaction(p.hash))));
   outcomes.forEach((o,i)=>receiptReads.set(batch[i].hash,o));
  }
  await Promise.all(Object.entries(m.artifacts).map(([label,a])=>check('Reviewed '+label+' local and on-chain WASM',async()=>{const local=await readFile(new URL(a.path,ROOT));eq(local.length,a.bytes,'local WASM length differs');eq(sha(local),a.sha256,'local WASM digest differs');const remote=await readRpc(()=>server.getContractWasmByHash(a.sha256,'hex'));eq(remote.length,a.bytes,'on-chain WASM length differs');eq(sha(remote),a.sha256,'on-chain WASM digest differs');return {sha256:a.sha256,bytes:a.bytes};})));
  let fixtureOwner;
  for(const [kind,deployment,source] of [['historical synthetic fixture',m.historicalWalletFixture,m.historicalWalletFixture.sender],['hosted infrastructure',m.hostedDeployment,m.hostedDeployment.readSource]]){
   await check(kind+' ML-DSA account deployment',async()=>{const {tx,r}=await receipt(deployment.attesterDeployment);const args=verifyDeploy(tx,r,{source,contract:deployment.attester,wasm:m.artifacts.pqAccount.sha256});eq(args.length,1,'ML-DSA constructor arg count differs');eq(args[0].type,'scvBytes','attester key is not bytes');const key=Buffer.from(scValToNative(args[0]));eq(key.length,1952,'attester public key length differs');const fingerprint=sha(key);if(deployment.ownerPublicKeySha256)eq(fingerprint,deployment.ownerPublicKeySha256,'hosted public key fingerprint differs');if(kind.startsWith('historical'))fixtureOwner=key;return {hash:deployment.attesterDeployment.hash,ledger:r.ledger,contract:deployment.attester,ownerPublicKeySha256:fingerprint};});
   await check(kind+' escrow deployment',async()=>{const {tx,r}=await receipt(deployment.escrowDeployment);verifyDeploy(tx,r,{source,contract:deployment.escrow,wasm:m.artifacts.escrow.sha256,args:[deployment.attester,NATIVE]});return {hash:deployment.escrowDeployment.hash,ledger:r.ledger,contract:deployment.escrow,assetContract:NATIVE};});
   if(!kind.startsWith('historical')){
    await check('Hosted funding receipt and current public account',async()=>{const {tx,r}=await receipt(deployment.funding);eq(tx.operations.length,1,'funding operation count mismatch');const op=tx.operations[0];eq(op.type,'createAccount','funding operation mismatch');eq(tx.source,deployment.funding.transactionSource,'Friendbot transaction source mismatch');eq(op.source,deployment.funding.operationSource,'Friendbot operation source mismatch');eq(tx.signatures.length,2,'Friendbot signature count mismatch');for(const source of [tx.source,op.source]){const k=Keypair.fromPublicKey(source);need(tx.signatures.some(sig=>same(sig.hint.value,k.signatureHint())&&k.verify(tx.hash(),sig.signature.value)),'Friendbot source signature invalid');}eq(op.destination,deployment.readSource,'funded read source differs');eq(op.startingBalance,deployment.funding.startingBalanceXlm,'funding amount differs');const acct=await readRpc(()=>server.getAccount(deployment.readSource));eq(acct.accountId(),deployment.readSource,'current public account mismatch');return {hash:deployment.funding.hash,ledger:r.ledger,address:deployment.readSource,startingBalanceXlm:op.startingBalance};});
    await check('Hosted current immutable on-chain configuration',async()=>{const entries=await readRpc(()=>server.getLedgerEntries(new Contract(deployment.escrow).getFootprint(),new Contract(deployment.attester).getFootprint()));if(entries.entries?.length!==2)absent('One or both contract instances absent/archived');const map=new Map();for(const row of entries.entries){const data=row.val.value;eq(row.val.type,'contractData','unexpected ledger entry');eq(data.key.type,'scvLedgerKeyContractInstance','unexpected storage key');eq(data.val.type,'scvContractInstance','not contract instance');eq(data.durability.name,'persistent','contract instance not persistent');map.set(Address.fromScAddress(data.contract).toString(),data.val.value);}const escrow=map.get(deployment.escrow),attester=map.get(deployment.attester);need(escrow&&attester,'instance addresses mismatch');eq(hex(escrow.executable.value.value),m.artifacts.escrow.sha256,'current escrow code hash mismatch');eq(hex(attester.executable.value.value),m.artifacts.pqAccount.sha256,'current attester code hash mismatch');const field=(i,name)=>{const rows=i.storage.filter(row=>JSON.stringify(scValToNative(row.key))===JSON.stringify([name]));eq(rows.length,1,'immutable field '+name+' missing or duplicated');return scValToNative(rows[0].val);};eq(field(escrow,'Attester'),deployment.attester,'configured attester mismatch');eq(field(escrow,'Token'),NATIVE,'configured token mismatch');const owner=field(attester,'Owner');eq(owner.length,1952,'current ML-DSA key size mismatch');eq(sha(owner),deployment.ownerPublicKeySha256,'current owner fingerprint differs');return {escrow:deployment.escrow,attester:deployment.attester,assetContract:NATIVE,ownerPublicKeySha256:sha(owner),hostPrivateKeyMatch:'NOT CHECKED'};});
   }
  }

  if(m.hostedRealIdentityDeposit){
   await check('Hosted real GitHub resolution flow: browser-wallet deposit 0.1000000 test XLM',async()=>{
    const p=m.hostedRealIdentityDeposit;
    eq(p.escrow,m.hostedDeployment.escrow,'hosted deposit uses different escrow');
    const browser=JSON.parse(await readFile(new URL(p.browserEvidence,ROOT),'utf8'));
    // Browser provenance is a local observation, not proof of account
    // ownership. Only compare public transaction evidence, never output
    // a social handle, claim URL, OAuth details or current payment status.
    eq(browser.network,'Stellar Testnet','browser evidence network mismatch');
    eq(browser.asset,'native test XLM','browser evidence asset mismatch');
    eq(browser.publicRealTestnet,true,'browser evidence not public Testnet mode');
    eq(browser.simulated,false,'browser evidence marked simulated');
    eq(browser.deposit.hash,p.deposit.hash,'browser evidence deposit hash mismatch');
    eq(browser.deposit.ledger,p.deposit.ledger,'browser evidence deposit ledger mismatch');
    eq(browser.deposit.escrowContract,p.escrow,'browser evidence escrow mismatch');
    eq(browser.deposit.status,'SUCCESS','browser evidence deposit not confirmed');
    eq(browser.deposit.amount,XLM(p.amountStroops),'browser evidence deposit amount mismatch');
    eq(browser.deposit.feeStroops,p.feeStroops,'browser evidence fee mismatch');
    const {tx,r}=await receipt(p.deposit);
    eq(tx.fee,p.feeStroops,'hosted deposit fee differs from browser evidence');
    const verified=verifyPayment(tx,r,{sender:p.sender,escrow:p.escrow},p,'open');
    return {...verified,feeStroops:tx.fee,identityResolution:'real GitHub username resolution recorded by browser evidence; not independently authenticated by this verifier',claimOwnershipProof:'NOT CHECKED',currentPaymentStatus:'NOT CHECKED'};
   });
  }
  for(const p of m.historicalWalletFixture.payments){
   for(const [action,expected] of [['open',p.deposit],[p.settlementAction,p.settlement]])await check('Historical synthetic wallet fixture: '+action+' '+XLM(p.amountStroops)+' test XLM',async()=>{if(action==='claim'&&!fixtureOwner)absent('Attester deployment public key unavailable; cannot verify ML-DSA signature');const {tx,r}=await receipt(expected);return verifyPayment(tx,r,m.historicalWalletFixture,p,action,fixtureOwner);});
  }
 }
 result.status=errors?'MISMATCH':unavailable?'UNAVAILABLE':'PASS';result.exitCode=errors?1:unavailable?2:0;return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const result=await verifyTestnet({log:process.argv.includes('--json')?()=>{}:line=>console.error(line)});console.log(JSON.stringify(result,null,2));process.exitCode=result.exitCode;}
 catch(e){console.error('UNAVAILABLE: Could not execute evidence verification:',e.message);process.exitCode=2;}
}
