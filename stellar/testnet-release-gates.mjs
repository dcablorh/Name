import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { rpc, Keypair, Networks, Asset, Address, Contract, TransactionBuilder, BASE_FEE, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';

// Intentionally separate from the browser/API and main deploy proof. This
// script never consumes a configured secret, real asset, or external wallet.
if (process.argv.length !== 3 || process.argv[2] !== '--testnet-only') {
  console.error('Usage: node stellar/testnet-release-gates.mjs --testnet-only');
  process.exit(2);
}
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const original = JSON.parse(await readFile(new URL('../evidence/testnet-contract-proof.json', import.meta.url), 'utf8'));
const evidenceFile = new URL('../evidence/testnet-release-gates.json', import.meta.url);
const network = await server.getNetwork();
assert.equal(network.passphrase, Networks.TESTNET, 'never use mainnet');
assert.ok(network.protocolVersion >= 30);
assert.equal(original.network, 'Stellar Testnet');
assert.equal(original.assetContract, Asset.native().contractId(Networks.TESTNET));
const sender = Keypair.random(), delegate = Keypair.random();
const escrow = new Contract(original.escrow), token = new Contract(original.assetContract);
const proof = { schemaVersion: 1, runId:randomUUID(), network:'Stellar Testnet', protocolVersion:network.protocolVersion,
  asset:'native test XLM (not USDC)', escrow:original.escrow, assetContract:original.assetContract,
  ephemeralKeys:true, noPrivateKeysPersisted:true, startedAt:new Date().toISOString(),
  accounts:{sender:sender.publicKey(),delegate:delegate.publicKey()}, originalTransactions:[], transactions:[], checks:[] };
const flush=()=>writeFile(evidenceFile, JSON.stringify(proof, (_,v)=>typeof v==='bigint'?String(v):v, 2));
const check=async (name, detail)=>{proof.checks.push({name,...detail});await flush();console.log(name,detail);};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const address = v => Address.fromString(v).toScVal();
const bytes = v => xdr.ScVal.scvBytes(v);
const amount = v => nativeToScVal(BigInt(v),{type:'i128'});
const time = v => nativeToScVal(BigInt(v),{type:'u64'});
const senderArg=address(sender.publicKey()), delegateArg=address(delegate.publicKey());
const clock=async()=>Number((await server.getHealth()).latestLedgerCloseTime);
const raw=async (source,op)=>new TransactionBuilder(await server.getAccount(typeof source==='string'?source:source.publicKey()),{
  fee:BASE_FEE,networkPassphrase:Networks.TESTNET
}).addOperation(op).setTimeout(120).build();
async function read(source,op){
  const s=await server.simulateTransaction(await raw(source,op));
  assert.ok(rpc.Api.isSimulationSuccess(s),String(s.error));
  return scValToNative(s.result.retval);
}
async function submit(source,op,step){
  const tx=await server.prepareTransaction(await raw(source,op));
  tx.sign(source);
  const q=await server.sendTransaction(tx);
  assert.ok(['PENDING','DUPLICATE'].includes(q.status),`${step}: ${q.status}`);
  const r={step,hash:q.hash,status:'PENDING'};proof.transactions.push(r);await flush();
  for(let i=0;i<30;i++){
    const result=await server.getTransaction(q.hash);
    if(['SUCCESS','FAILED'].includes(result.status)){
      r.status=result.status;r.ledger=result.ledger;await flush();
      console.log(step,r.status,r.hash);assert.equal(r.status,'SUCCESS');return result;
    }
    await wait(2000);
  }
  throw new Error(`Timed out ${step} ${q.hash}; do not automatically resubmit.`);
}
async function expectRejection(source,op,name,errorCode){
  // Record mode supplies the required auth shape without submitting; test of
  // the contract's explicit state gate is distinct from actual signed rejection.
  const sim=await server.simulateTransaction(await raw(source,op),undefined,'record');
  assert.ok(rpc.Api.isSimulationError(sim),`${name}: unexpected simulation acceptance`);
  const message=String(sim.error);
  assert.match(message,new RegExp(`Error\\(Contract, #${errorCode}\\)`),`${name}: unexpected error ${message}`);
  await check(name,{passed:true,method:'unsigned RPC record simulation; no rejected transaction submitted',contractError:errorCode});
}
async function fund(key,role){
  const r=await server.fundAddress(key.publicKey());
  assert.equal(r.status,'SUCCESS',`Friendbot ${role}`);
  proof.transactions.push({step:'Fund ephemeral '+role,hash:r.txHash,status:r.status,ledger:r.ledger});await flush();
  console.log('Funded ephemeral',role,r.txHash);
}
function assertTransfer(r,from,to,value){
  const events=(r.events?.contractEventsXdr??[]).flat().map(e=>JSON.parse(JSON.stringify(e)));
  const tr=events.filter(e=>e.contract_id===original.assetContract&&e.body?.v0?.topics?.[0]?.symbol==='transfer');
  assert.equal(tr.length,1,'expected exactly one token transfer');
  assert.equal(tr[0].body.v0.topics[1].address,from);assert.equal(tr[0].body.v0.topics[2].address,to);
  assert.equal(tr[0].body.v0.data.i128,String(value));return {assetContract:original.assetContract,from,to,stroops:String(value)};
}
const payState=async id=>read(sender,escrow.call('get',senderArg,bytes(id)));
const remaining=()=>read(sender,escrow.call('grant',senderArg,delegateArg));
try{
  // Validate all earlier public proof and immutable deployed configuration
  // before any new ledger mutation, using the prior known source read-only.
  await flush();
  const config=await read(original.accounts.sender,escrow.call('config'));
  assert.deepEqual(config,[original.pqAccount,original.assetContract]);
  await check('Deployed config matches prior immutable Testnet escrow',{passed:true,attester:config[0],token:config[1]});
  for(const old of original.transactions){
    const result=await server.getTransaction(old.hash);assert.equal(result.status,'SUCCESS',old.step);
    proof.originalTransactions.push({step:old.step,hash:old.hash,status:result.status,ledger:result.ledger});
  }
  await flush();
  await fund(sender,'sender');await fund(delegate,'delegate');
  const directId=randomBytes(32), delegatedId=randomBytes(32), otherId=randomBytes(32), commitment=randomBytes(32);
  proof.paymentIds={direct:directId.toString('hex'),delegated:delegatedId.toString('hex')};await flush();
  const directAmount=100_000n, funded=500_000n, spent=200_000n;
  const directExpiry=(await clock())+35;
  const direct=await submit(sender,escrow.call('open',senderArg,bytes(directId),bytes(commitment),amount(directAmount),time(directExpiry)),'Fund direct refund fixture');
  await check('Direct escrow funded exact amount',{passed:true,expiresAt:directExpiry,transfer:assertTransfer(direct,sender.publicKey(),original.escrow,directAmount)});
  assert.deepEqual((await payState(directId)).status,['Pending']);
  await expectRejection(sender,escrow.call('refund',senderArg,bytes(directId)),'Refund blocked before deadline',8);
  const grantExpiry=(await clock())+160;
  const grantTx=await submit(sender,escrow.call('fund_grant',senderArg,delegateArg,amount(funded),time(grantExpiry)),'Fund bounded delegate allowance');
  await check('Allowance funding exact amount',{passed:true,transfer:assertTransfer(grantTx,sender.publicKey(),original.escrow,funded)});
  assert.equal((await remaining()).available,funded);
  const delegatedExpiry=(await clock())+45;
  assert.ok(delegatedExpiry<=grantExpiry);
  const delegatedOpen=()=>escrow.call('delegated_open',senderArg,delegateArg,bytes(delegatedId),bytes(commitment),amount(spent),time(delegatedExpiry));
  await submit(delegate,delegatedOpen(),'Delegate allocates bounded payment');
  const postOpen=await remaining();assert.equal(postOpen.available,funded-spent);assert.equal(postOpen.revoked,false);
  assert.deepEqual((await payState(delegatedId)).status,['Pending']);
  await check('Delegate allocation reduced pre-funded cap and created pending payment',{passed:true,availableStroops:String(postOpen.available),expiresAt:delegatedExpiry});
  await expectRejection(delegate,escrow.call('delegated_open',senderArg,delegateArg,bytes(otherId),bytes(commitment),amount(funded-spent+1n),time(delegatedExpiry)), 'Over-budget delegate blocked',10);
  const revoke=await submit(sender,escrow.call('revoke_grant',senderArg,delegateArg),'Owner revokes future delegate spending');
  assert.equal((await remaining()).available,0n);assert.equal((await remaining()).revoked,true);
  await check('Revocation returned only unused grant to owner',{passed:true,transfer:assertTransfer(revoke,original.escrow,sender.publicKey(),funded-spent)});
  await expectRejection(delegate,escrow.call('delegated_open',senderArg,delegateArg,bytes(otherId),bytes(commitment),amount(1),time((await clock())+25)), 'Revoked delegate blocked from new payment',9);
  const deadline=Math.max(directExpiry,delegatedExpiry);
  for(let attempts=0;await clock()<deadline;attempts++){
    assert.ok(attempts<40,'test ledger did not reach deadline');await wait(2500);
  }
  await expectRejection(delegate,escrow.call('claim',senderArg,bytes(directId),bytes(commitment),delegateArg),'Claim blocked at or after deadline',7);
  for(const [label,id,value] of [['Direct',directId,directAmount],['Delegated',delegatedId,spent]]){
    const r=await submit(sender,escrow.call('refund',senderArg,bytes(id)),`${label} refund after deadline`);
    const state=await payState(id);assert.deepEqual(state.status,['Refunded']);assert.equal(state.amount,value);
    await check(`${label} refund transferred original amount to owner and reached terminal state`,{passed:true,transfer:assertTransfer(r,original.escrow,sender.publicKey(),value),status:state.status[0]});
    await expectRejection(sender,escrow.call('refund',senderArg,bytes(id)),`${label} duplicate refund blocked`,5);
  }
  proof.completedAt=new Date().toISOString();proof.success=true;await flush();
}catch(error){proof.success=false;proof.error=String(error.message);await flush();console.error(proof.error);process.exitCode=1;}
