import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomBytes, createHmac } from 'node:crypto';
import {
  rpc, Keypair, Networks, Asset, Address, Operation, Contract,
  TransactionBuilder, BASE_FEE, nativeToScVal, scValToNative, xdr
} from '@stellar/stellar-sdk';
import { generateSigner } from '../scripts/pq-auth.mjs';
import { authorizeReviewedTestnet } from './pq-stellar.mjs';

// Strictly ephemeral, test-only. Inputs are local, compiled contract files, never
// a user's account, key, real assets, or third-party bearer token.
if (process.argv[2] !== '--testnet-only' || process.argv.length !== 5) {
  console.error('Usage: node testnet-demo.mjs --testnet-only <pq-account.wasm> <escrow.wasm>');
  process.exit(2);
}
const wasmPaths=process.argv.slice(3);
const [pqWasm,escrowWasm]=await Promise.all(wasmPaths.map(p=>readFile(p)));
const server=new rpc.Server('https://soroban-testnet.stellar.org');
const network=await server.getNetwork();
if(network.passphrase!==Networks.TESTNET||network.protocolVersion<30) throw new Error('Protocol 30 Testnet required');
const sender=Keypair.random(), recipient=Keypair.random(), signer=generateSigner();
const evidence={network:'Stellar Testnet',protocolVersion:network.protocolVersion,asset:'test XLM (not USDC)',
  identityProof:'synthetic fixture, no live OAuth', ephemeralKeys:true, startedAt:new Date().toISOString(),
  accounts:{sender:sender.publicKey(),recipient:recipient.publicKey()},transactions:[],checks:[]};
await mkdir(new URL('../evidence/',import.meta.url),{recursive:true});
const evidencePath=new URL('../evidence/testnet-demo.json',import.meta.url);
const save=()=>writeFile(evidencePath,JSON.stringify(evidence,null,2));
const log=async(step,detail)=>{evidence.checks.push({step,...detail});await save();console.log(step,detail)};
const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
async function fund(key,role) {
  const r=await server.fundAddress(key.publicKey());
  evidence.transactions.push({step:'fund '+role,hash:r.txHash,status:r.status,ledger:r.ledger});
  await save();console.log('funded',role,r.txHash);
}
function addr(address){return Address.fromString(address).toScVal();}
function bytes(b){return xdr.ScVal.scvBytes(b);}
function u64(n){return nativeToScVal(BigInt(n),{type:'u64'});}
function i128(n){return nativeToScVal(BigInt(n),{type:'i128'});}
async function rawTx(source, op) {
  return new TransactionBuilder(await server.getAccount(source.publicKey()),{
    fee:BASE_FEE,networkPassphrase:Networks.TESTNET
  }).addOperation(op).setTimeout(120).build();
}
async function submit(tx,source,step){
  tx.sign(source);
  const queued=await server.sendTransaction(tx);
  if(queued.status!=='PENDING'&&queued.status!=='DUPLICATE') throw new Error(step+' not queued: '+queued.status);
  const row={step,hash:queued.hash,status:'PENDING'};evidence.transactions.push(row);await save();
  for(let attempt=0;attempt<30;attempt++){
    const result=await server.getTransaction(queued.hash);
    if(result.status==='SUCCESS'||result.status==='FAILED'){
      row.status=result.status;row.ledger=result.ledger;await save();
      console.log(step,result.status,queued.hash);
      if(result.status!=='SUCCESS') throw new Error(step+' confirmed failed');
      return result;
    }
    await wait(2000);
  }
  throw new Error(step+' not confirmed before timeout; do not automatically resubmit '+queued.hash);
}
async function transact(source,op,step){
  const prepared=await server.prepareTransaction(await rawTx(source,op));
  return submit(prepared,source,step);
}
async function deploy(wasm,args,label){
  const uploaded=await transact(sender,Operation.uploadContractWasm({wasm}),label+' WASM');
  const wasmHash=scValToNative(uploaded.returnValue);
  const deployed=await transact(sender,Operation.createCustomContract({
    address:Address.fromString(sender.publicKey()),wasmHash,constructorArgs:args,
  }),label+' deploy');
  const id=scValToNative(deployed.returnValue);
  if(typeof id!=='string'||!id.startsWith('C'))throw new Error('Unexpected contract return');
  return id;
}
function expectedInvocation(contract,fn,args){
  return new xdr.SorobanAuthorizedInvocation({
    function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({contractAddress:Address.fromString(contract).toScAddress(),functionName:fn,args})
    ),subInvocations:[],
  });
}
async function readPayment(escrow,id){
  const sim=await server.simulateTransaction(await rawTx(sender,new Contract(escrow).call('get',addr(sender.publicKey()),bytes(id))));
  if(!rpc.Api.isSimulationSuccess(sim)) throw new Error('Read payment failed: '+sim.error);
  return scValToNative(sim.result.retval);
}
async function expectReject(source,op,label){
  const sim=await server.simulateTransaction(await rawTx(source,op),undefined,'enforce');
  if(!rpc.Api.isSimulationError(sim)) throw new Error(label+' unexpectedly accepted by simulation');
  await log(label,{passed:true,method:'RPC enforce-auth simulation (not a submitted transaction)'});
}
try {
  await save();
  await fund(sender,'sender');await fund(recipient,'recipient');
  const pq=await deploy(pqWasm,[bytes(signer.publicKey)],'ML-DSA account');
  evidence.pqAccount=pq;await save();
  const asset=Asset.native().contractId(Networks.TESTNET);
  const escrow=await deploy(escrowWasm,[addr(pq),addr(asset)],'Identity escrow');
  evidence.escrow=escrow;evidence.assetContract=asset;await save();
  const id=randomBytes(32), commitment=createHmac('sha256',randomBytes(32)).update('fixture:github:1001').digest();
  evidence.paymentId=id.toString('hex');await save();
  const timestamp=Number((await server.getHealth()).latestLedgerCloseTime);
  const expires=timestamp+1800;
  const amount=10_000_000n;
  await transact(sender,new Contract(escrow).call('open',addr(sender.publicKey()),bytes(id),bytes(commitment),i128(amount),u64(expires)),'Open escrow (1 test XLM)');
  const pending=await readPayment(escrow,id);
  await log('Payment read after funding',{value:JSON.parse(JSON.stringify(pending,(_,v)=>typeof v==='bigint'?v.toString():v))});
  const args=[addr(sender.publicKey()),bytes(id),bytes(commitment),addr(recipient.publicKey())];
  const reviewedInvocation=expectedInvocation(escrow,'claim',args);

  // First record the exact Soroban authorization request. The synthetic fixture
  // attester (an ML-DSA contract account) must sign the recorded invocation.
  const unsigned=await rawTx(recipient,new Contract(escrow).call('claim',...args));
  const sim=await server.simulateTransaction(unsigned,undefined,'record');
  if(!rpc.Api.isSimulationSuccess(sim))throw new Error('Claim auth recording failed: '+sim.error);
  const latest=Number(sim.latestLedger);
  let seenPq=0;
  const auth=[];
  for(const entry of sim.result.auth){
    if(entry.credentials.type==='sorobanCredentialsSourceAccount'){auth.push(entry);continue;}
    if(entry.credentials.type!=='sorobanCredentialsAddressV2')throw new Error('Unexpected credential type '+entry.credentials.type);
    const account=Address.fromScAddress(entry.credentials.addressV2.address).toString();
    if(account!==pq)throw new Error('Unexpected signer '+account);
    auth.push(await authorizeReviewedTestnet({entry,reviewedInvocation,account:pq,latestLedger:latest,expiresLedger:latest+60,signer}));
    seenPq++;
  }
  if(seenPq!==1)throw new Error('Expected one ML-DSA authorization entry');
  const invalidAuth=auth.map(entry=>{
    if(entry.credentials.type!=='sorobanCredentialsAddressV2')return entry;
    const creds=entry.credentials.addressV2;
    const corrupt=Buffer.from(creds.signature.bytes.toXdrObject());
    corrupt[0]^=1;
    return new xdr.SorobanAuthorizationEntry({
      rootInvocation:entry.rootInvocation,
      credentials:xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({
        ...creds,signature:bytes(corrupt)
      }))
    });
  });
  const claimOp=(auth)=>Operation.invokeContractFunction({contract:escrow,function:'claim',args,auth});
  await expectReject(recipient,claimOp(invalidAuth),'Tampered ML-DSA signature rejected');

  const signedCall=await rawTx(recipient,claimOp(auth));
  const valid=await server.simulateTransaction(signedCall,undefined,'enforce');
  if(!rpc.Api.isSimulationSuccess(valid))throw new Error('Valid ML-DSA simulation rejected: '+valid.error);
  await log('Authentic ML-DSA authorization accepted',{passed:true,method:'RPC enforce-auth simulation'});
  await submit(rpc.assembleTransaction(signedCall,valid).build(),recipient,'Claim with genuine ML-DSA authorization');
  const settled=await readPayment(escrow,id);
  await log('Payment read after claim',{value:JSON.parse(JSON.stringify(settled,(_,v)=>typeof v==='bigint'?v.toString():v))});
  await expectReject(recipient,claimOp(auth),'Duplicate claim rejected');
  evidence.completedAt=new Date().toISOString();await save();
} catch(error){
  evidence.error=String(error.message);await save();console.error(evidence.error);process.exitCode=1;
}
