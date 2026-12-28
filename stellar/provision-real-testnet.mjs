/** One-time provisioning, explicitly Testnet only. Run privately after creating
 * the service-owned ML-DSA key in the host secret manager. Never print or write
 * the key. This tool does NOT configure OAuth or activate a public service. */
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { rpc, Keypair, Networks, Address, Operation, TransactionBuilder, BASE_FEE, scValToNative, xdr } from '@stellar/stellar-sdk';
import { signerFromPkcs8Base64, createRealTestnetAdapter, ESCROW_WASM_HASH, PQ_ACCOUNT_WASM_HASH, NATIVE_TESTNET_SAC } from './real-identity-claim.mjs';
if(process.argv.length!==3||process.argv[2]!=='--testnet-only'){
  console.error('Usage: node stellar/provision-real-testnet.mjs --testnet-only');process.exit(2);
}
if(process.env.REAL_IDENTITY_ESCROW_CONTRACT||process.env.REAL_IDENTITY_ATTESTER_CONTRACT){
  throw new Error('Existing real identity deployment config found. Do not replace an active immutable escrow.');
}
// A missing or malformed existing host secret fails before any network action.
const signer=signerFromPkcs8Base64(process.env.REAL_IDENTITY_ATTESTER_PKCS8_B64);
const server=new rpc.Server('https://soroban-testnet.stellar.org',{timeout:25_000});
const network=await server.getNetwork();assert.equal(network.passphrase,Networks.TESTNET);assert.ok(network.protocolVersion>=30);
const deployer=Keypair.random();const receipts=[];const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function submit(operation,step){
  const raw=new TransactionBuilder(await server.getAccount(deployer.publicKey()),{fee:BASE_FEE,networkPassphrase:Networks.TESTNET})
    .addOperation(operation).setTimeout(120).build();
  const prepared=await server.prepareTransaction(raw);
  assert.equal(prepared.source,raw.source);assert.equal(prepared.sequence,raw.sequence);assert.equal(prepared.signatures.length,0);
  assert.equal(prepared.operations.length,1);assert.equal(prepared.operations[0].func.toXdr('base64'),raw.operations[0].func.toXdr('base64'));
  assert.equal(prepared.networkPassphrase,Networks.TESTNET);assert.deepEqual(prepared.timeBounds,raw.timeBounds);
  assert.ok(BigInt(prepared.fee)<=100_000_000n,'Testnet deployment fee ceiling');
  prepared.sign(deployer);const hash=Buffer.from(prepared.hash()).toString('hex');
  // Keep exact public hash available even if transport/readback is interrupted.
  console.error(step,'submitting',hash);
  let response;try{response=await server.sendTransaction(prepared);}catch{/* resolve only the exact hash */}
  if(response){assert.equal(response.hash,hash);assert.ok(['PENDING','DUPLICATE'].includes(response.status));}
  for(let i=0;i<30;i++){
    let result;try{result=await server.getTransaction(hash);}catch{await wait(2000);continue;}
    if(['SUCCESS','FAILED'].includes(result.status)){
      console.error(step,result.status,hash,result.ledger);assert.equal(result.status,'SUCCESS');
      receipts.push({step,hash,status:result.status,ledger:result.ledger});return result;
    }
    await wait(2000);
  }
  throw new Error('Unknown Testnet result for '+hash+'; inspect receipt before any further provisioning.');
}
async function reviewedCode(filename,hash){
  const local=await readFile(new URL('../evidence/contracts/'+filename,import.meta.url));
  assert.equal(createHash('sha256').update(local).digest('hex'),hash,'Local WASM differs from reviewed artifact');
  try{
    const onchain=await server.getContractWasmByHash(hash,'hex');
    assert.equal(createHash('sha256').update(onchain).digest('hex'),hash,'On-chain WASM hash mismatch');
  }catch(error){
    // Only confirmed missing code can be uploaded. Timeout or mismatch stops.
    if(error?.code!==404)throw error;
    const result=await submit(Operation.uploadContractWasm({wasm:local}),'Upload '+filename);
    assert.equal(Buffer.from(scValToNative(result.returnValue)).toString('hex'),hash);
  }
  return Buffer.from(hash,'hex');
}
async function deploy(code,args,step){
  const result=await submit(Operation.createCustomContract({address:Address.fromString(deployer.publicKey()),wasmHash:code,constructorArgs:args}),step);
  return scValToNative(result.returnValue);
}
const funded=await server.fundAddress(deployer.publicKey());
assert.equal(funded.status,'SUCCESS');receipts.push({step:'Fund temporary deployer',hash:funded.txHash,status:funded.status,ledger:funded.ledger});
console.error('Funded temporary deployer',funded.txHash);
const pqCode=await reviewedCode('orbit_pq_account.wasm',PQ_ACCOUNT_WASM_HASH);
const escrowCode=await reviewedCode('orbit_escrow.wasm',ESCROW_WASM_HASH);
const attesterContract=await deploy(pqCode,[xdr.ScVal.scvBytes(signer.publicKey)],'Deploy real-provider PQ attester');
console.error('REAL_IDENTITY_ATTESTER_CONTRACT='+attesterContract);
const escrowContract=await deploy(escrowCode,[Address.fromString(attesterContract).toScVal(),Address.fromString(NATIVE_TESTNET_SAC).toScVal()],'Deploy real-provider escrow');
console.error('REAL_IDENTITY_ESCROW_CONTRACT='+escrowContract);
// Prepare only a tiny unsigned review to confirm the exact account owner and
// immutable config. Neither deposit nor identity claim is created or signed.
const adapter=createRealTestnetAdapter({escrowContract,attesterContract,attesterSigner:signer});
const sender=deployer.publicKey(),expiresAt=String(Number((await server.getHealth()).latestLedgerCloseTime)+600);
await adapter.prepareOpen({source:sender,sender,paymentId:randomBytes(32).toString('hex'),commitment:randomBytes(32).toString('hex'),amountUnits:'1',expiresAt});
console.log(JSON.stringify({network:'Stellar Testnet',asset:'native test XLM',assetContract:NATIVE_TESTNET_SAC,
  attesterContract,escrowContract,readSource:deployer.publicKey(),receipts,configAndOwnerVerified:true,oauthConfigured:false,depositSubmitted:false},null,2));
