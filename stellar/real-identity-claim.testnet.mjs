/** Explicit native Testnet-only integration. All identities and signing keys are
 * temporary synthetic fixtures; no real provider OAuth or user wallet used. */
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { rpc, Keypair, Networks, Operation, TransactionBuilder, BASE_FEE, Address, scValToNative, xdr } from '@stellar/stellar-sdk';
import { generateSigner } from '../scripts/pq-auth.mjs';
import { createRealTestnetAdapter, signerFromPkcs8Base64, ESCROW_WASM_HASH, PQ_ACCOUNT_WASM_HASH, NATIVE_TESTNET_SAC } from './real-identity-claim.mjs';
if(process.argv.length!==3||process.argv[2]!=='--testnet-only'){
  console.error('Usage: node stellar/real-identity-claim.testnet.mjs --testnet-only');process.exit(2);
}
const server=new rpc.Server('https://soroban-testnet.stellar.org',{timeout:25_000});
const network=await server.getNetwork();assert.equal(network.passphrase,Networks.TESTNET);assert.ok(network.protocolVersion>=30);
const sender=Keypair.random(),recipient=Keypair.random(),signer=generateSigner();
const proof={network:'Stellar Testnet',protocolVersion:network.protocolVersion,asset:'native test XLM',identity:'synthetic provider stable ID only (no live OAuth)',
  wallet:'temporary local G-keypairs emulate mobile signatures; no server-side visitor keys',ephemeralKeys:true,
  accounts:{sender:sender.publicKey(),recipient:recipient.publicKey()},assetContract:NATIVE_TESTNET_SAC,
  startedAt:new Date().toISOString(),transactions:[],checks:[]};
const file=new URL('../evidence/real-identity-adapter-testnet.json',import.meta.url);
const save=()=>writeFile(file,JSON.stringify(proof,null,2));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const log=async(name,detail={})=>{proof.checks.push({name,...detail});await save();console.log(name,detail);};
const latestTime=async()=>Number((await server.getHealth()).latestLedgerCloseTime);
function address(v){return Address.fromString(v).toScVal();}
async function confirm(hash,step){
  for(let i=0;i<30;i++){
    let r;try{r=await server.getTransaction(hash);}catch{await wait(2000);continue;}
    if(['SUCCESS','FAILED'].includes(r.status)){
      const existing=proof.transactions.find(t=>t.hash===hash);
      if(existing)Object.assign(existing,{status:r.status,ledger:r.ledger});else proof.transactions.push({step,hash,status:r.status,ledger:r.ledger});
      await save();assert.equal(r.status,'SUCCESS',step);console.log(step,hash,r.ledger);return r;
    }
    await wait(2000);
  }
  throw new Error('Unknown tx status; do not retry '+hash);
}
async function direct(op,step,classic=false){
  const raw=new TransactionBuilder(await server.getAccount(sender.publicKey()),{fee:BASE_FEE,networkPassphrase:Networks.TESTNET}).addOperation(op).setTimeout(120).build();
  const tx=classic?raw:await server.prepareTransaction(raw);
  tx.sign(sender);const hash=Buffer.from(tx.hash()).toString('hex');
  proof.transactions.push({step,hash,status:'SUBMITTING'});await save();
  let queued;try{queued=await server.sendTransaction(tx);}catch{ /* read exact hash only */ }
  if(queued) {assert.equal(queued.hash,hash);assert.ok(['PENDING','DUPLICATE'].includes(queued.status));}
  return confirm(hash,step);
}
async function deploy(hash,args,step){
  // Reuse only the existing reviewed code already uploaded to Testnet. If it
  // has expired/reset, do not deploy another unreviewed artifact.
  const wasm=await server.getContractWasmByHash(hash,'hex');
  assert.equal(createHash('sha256').update(wasm).digest('hex'),hash);
  return scValToNative((await direct(Operation.createCustomContract({address:Address.fromString(sender.publicKey()),wasmHash:Buffer.from(hash,'hex'),constructorArgs:args}),step)).returnValue);
}
async function walletSubmit(adapter,prepared,key,step){
  const tx=TransactionBuilder.fromXDR(prepared.unsignedEnvelopeXdr,Networks.TESTNET);
  assert.equal(tx.source,key.publicKey());assert.equal(tx.signatures.length,0);
  assert.equal(Buffer.from(tx.hash()).toString('hex'),prepared.transactionHash);
  tx.sign(key); // simulated phone wallet, in-memory only
  const exact={unsignedEnvelopeXdr:prepared.unsignedEnvelopeXdr,signedEnvelopeXdr:tx.toXDR(),expectedSource:key.publicKey()};
  proof.transactions.push({step,hash:prepared.transactionHash,status:'SUBMITTING'});await save();
  const submitted=await adapter.submitReviewed(exact);assert.equal(submitted.hash,prepared.transactionHash);
  assert.ok(['PENDING','UNKNOWN','SUCCESS'].includes(submitted.status),submitted.status);
  return confirm(submitted.hash,step);
}
function exactTransfer(result,from,to,amount,id,event){
  const events=(result.events?.contractEventsXdr??[]).flat().map(x=>JSON.parse(JSON.stringify(x)));
  const all=events.filter(e=>e.contract_id===NATIVE_TESTNET_SAC&&e.body?.v0?.topics?.[0]?.symbol==='transfer');
  assert.equal(all.length,1);const row=all[0].body.v0;
  assert.equal(row.topics[1].address,from);assert.equal(row.topics[2].address,to);assert.equal(row.data.i128,amount);
  assert.ok(events.some(e=>e.contract_id===proof.escrow&&e.body?.v0?.topics?.[0]?.symbol===event&&e.body.v0.topics[2]?.bytes===id));
  return {from,to,amountUnits:amount,event};
}
try{
  await save();
  const funded=await server.fundAddress(sender.publicKey());assert.equal(funded.status,'SUCCESS');
  proof.transactions.push({step:'Fund temporary sender',hash:funded.txHash,status:funded.status,ledger:funded.ledger});await save();
  await direct(Operation.createAccount({destination:recipient.publicKey(),startingBalance:'5'}),'Fund recipient test account reserve/fees',true);
  proof.attester=await deploy(PQ_ACCOUNT_WASM_HASH,[xdr.ScVal.scvBytes(signer.publicKey)],'Deploy reviewed ML-DSA attester');
  proof.escrow=await deploy(ESCROW_WASM_HASH,[address(proof.attester),address(NATIVE_TESTNET_SAC)],'Deploy reviewed escrow');await save();
  const opts={escrowContract:proof.escrow,attesterContract:proof.attester,attesterSigner:signer,maxFeeStroops:'10000000'};
  const adapter=createRealTestnetAdapter(opts,{rpc:server});
  const paymentId=randomBytes(32).toString('hex'),secret=randomBytes(32);
  const commitment=createHmac('sha256',secret).update(JSON.stringify(['real-identity-fixture-v1','github','123456',sender.publicKey(),paymentId])).digest('hex');
  secret.fill(0);const base={sender:sender.publicKey(),paymentId};
  const amountUnits='100000',expiresAt=String((await latestTime())+600);
  proof.paymentId=paymentId;await save();
  const opened=await walletSubmit(adapter,await adapter.prepareOpen({...base,source:sender.publicKey(),commitment,amountUnits,expiresAt}),sender,'Externally signed deposit');
  let record=await adapter.getPayment(base);assert.equal(record.status,'Pending');assert.equal(record.commitment,commitment);
  await log('Pending payment and exact transfer verified',{transfer:exactTransfer(opened,sender.publicKey(),proof.escrow,amountUnits,paymentId,'opened')});
  const claim={...base,source:recipient.publicKey(),recipient:recipient.publicKey(),commitment};
  await assert.rejects(adapter.prepareClaim({...claim,commitment:randomBytes(32).toString('hex')}),/does not match/);
  await log('Wrong synthetic identity commitment refused before attestation',{passed:true});
  // Simulate process restart with the same provisioned service signer loaded
  // from memory-only PKCS8, never written to a filesystem or returned in receipt.
  const reload=signer.privateKey.export({type:'pkcs8',format:'der'});
  const restarted=createRealTestnetAdapter({...opts,attesterSigner:signerFromPkcs8Base64(reload.toString('base64'))},{rpc:server});reload.fill(0);
  assert.equal((await restarted.getPayment(base)).status,'Pending');
  const prepared=await restarted.prepareClaim(claim);
  assert.equal(prepared.requiresWalletSignature,true);
  const claimed=await walletSubmit(restarted,prepared,recipient,'Recipient wallet-signed ML-DSA-authorized claim');
  record=await restarted.getPayment(base);assert.equal(record.status,'Claimed');assert.equal(record.recipient,recipient.publicKey());
  await log('Claim verified after service restart with exact recipient transfer',{transfer:exactTransfer(claimed,proof.escrow,recipient.publicKey(),amountUnits,paymentId,'settled')});
  await assert.rejects(restarted.prepareClaim(claim),/already settled/);
  await log('Duplicate identity claim refused without another submission',{passed:true});
  // Recovery/read/refund remain independent of service attester custody.
  const refundId=randomBytes(32).toString('hex'),refundCommitment=randomBytes(32).toString('hex');
  const refundBase={sender:sender.publicKey(),paymentId:refundId};proof.refundPaymentId=refundId;await save();
  const expiry=(await latestTime())+55;
  const dep=await walletSubmit(adapter,await adapter.prepareOpen({...refundBase,source:sender.publicKey(),commitment:refundCommitment,amountUnits,expiresAt:String(expiry)}),sender,'Externally signed refundable deposit');
  await log('Refundable deposit exact transfer verified',{transfer:exactTransfer(dep,sender.publicKey(),proof.escrow,amountUnits,refundId,'opened')});
  const recovery=createRealTestnetAdapter({...opts,attesterSigner:null},{rpc:server});
  await assert.rejects(recovery.prepareRefund({...refundBase,source:sender.publicKey()}),/not expired/);
  for(let i=0;await latestTime()<expiry;i++){assert.ok(i<45,'Ledger did not reach refund deadline');await wait(2000);}
  const preparedRefund=await recovery.prepareRefund({...refundBase,source:sender.publicKey()});
  const refunded=await walletSubmit(recovery,preparedRefund,sender,'Sender wallet-signed refund after expiry, no attester secret');
  const final=await recovery.getPayment(refundBase);assert.equal(final.status,'Refunded');
  await log('Refund verified without any attester secret',{transfer:exactTransfer(refunded,proof.escrow,sender.publicKey(),amountUnits,refundId,'settled')});
  proof.success=true;proof.completedAt=new Date().toISOString();await save();
}catch(error){proof.success=false;proof.error=String(error.message);await save();console.error(proof.error);process.exitCode=1;}
