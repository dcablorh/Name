/** Explicit one-time provisioning helper. Safe to import: no environment read,
 * funding, deployment, or startup side effect. Only an approved admin action
 * invokes the function with the host's existing service signer. */
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { rpc, Keypair, Networks, Address, Operation, TransactionBuilder, BASE_FEE, scValToNative, xdr } from '@stellar/stellar-sdk';
import { attesterSignerFromEnv } from './service-identity-secrets.mjs';
import { createRealTestnetAdapter, realTestnetMaxFeeFromEnv, ESCROW_WASM_HASH, PQ_ACCOUNT_WASM_HASH, NATIVE_TESTNET_SAC } from './real-identity-claim.mjs';

export async function provisionTestnet({signer,onProgress=()=>{},maxFeeStroops=realTestnetMaxFeeFromEnv({})},options={}){
  // No caller-supplied deployer, contract ID, RPC URL, or WASM. The optional
  // injected RPC is dependency injection for internal tests only, never HTTP input.
  assert.ok(signer?.privateKey?.type==='private'&&signer.privateKey.asymmetricKeyType==='ml-dsa-65'&&signer.publicKey?.length===1952,'Host ML-DSA-65 signer required');
  assert.equal(typeof onProgress,'function');
  const reviewedFeeCap=realTestnetMaxFeeFromEnv({REAL_IDENTITY_MAX_FEE_STROOPS:maxFeeStroops});
  const server=options.rpc??new rpc.Server('https://soroban-testnet.stellar.org',{timeout:25_000});
  const network=await server.getNetwork();assert.equal(network.passphrase,Networks.TESTNET);assert.ok(network.protocolVersion>=30);
  const deployer=Keypair.random(),receipts=[];
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  // Public address is known even if Friendbot succeeds but the response is lost.
  // Tracker should preserve these public steps before further actions. No key is returned.
  await onProgress({step:'Temporary deployer created',readSource:deployer.publicKey()});
  async function submit(operation,step){
    const raw=new TransactionBuilder(await server.getAccount(deployer.publicKey()),{fee:BASE_FEE,networkPassphrase:Networks.TESTNET})
      .addOperation(operation).setTimeout(120).build();
    const prepared=await server.prepareTransaction(raw);
    assert.equal(prepared.source,raw.source);assert.equal(prepared.sequence,raw.sequence);assert.equal(prepared.signatures.length,0);
    assert.equal(prepared.operations.length,1);assert.equal(prepared.operations[0].func.toXdr('base64'),raw.operations[0].func.toXdr('base64'));
    assert.equal(prepared.networkPassphrase,Networks.TESTNET);assert.deepEqual(prepared.timeBounds,raw.timeBounds);
    assert.ok(BigInt(prepared.fee)<=100_000_000n,'Testnet deployment fee ceiling');
    prepared.sign(deployer);const hash=Buffer.from(prepared.hash()).toString('hex');
    // Record exact public hash BEFORE a send. No new tx/re-submission on timeout.
    await onProgress({step,hash,status:'SUBMITTING'});
    let response;try{response=await server.sendTransaction(prepared);}catch{/* resolve only exact public hash */}
    if(response){assert.equal(response.hash,hash);assert.ok(['PENDING','DUPLICATE'].includes(response.status));}
    const deadline=Date.now()+120_000;
    for(let i=0;i<30&&Date.now()<deadline;i++){
      let result;try{result=await server.getTransaction(hash);}catch{await wait(2000);continue;}
      if(['SUCCESS','FAILED'].includes(result.status)){
        const row={step,hash,status:result.status,ledger:result.ledger};
        receipts.push(row);await onProgress(row);assert.equal(result.status,'SUCCESS');return result;
      }
      await wait(2000);
    }
    await onProgress({step,hash,status:'UNKNOWN'});
    throw new Error('Unknown Testnet result; inspect recorded hash before further provisioning');
  }
  async function reviewedCode(filename,hash){
    const local=await readFile(new URL('../evidence/contracts/'+filename,import.meta.url));
    assert.equal(createHash('sha256').update(local).digest('hex'),hash,'Local WASM differs from reviewed artifact');
    try{
      const onchain=await server.getContractWasmByHash(hash,'hex');
      assert.equal(createHash('sha256').update(onchain).digest('hex'),hash,'On-chain WASM hash mismatch');
    }catch(error){
      // Only confirmed missing code can be uploaded, never timeout or mismatch.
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
  await onProgress({step:'Fund temporary deployer',status:'REQUESTING',readSource:deployer.publicKey()});
  const funded=await server.fundAddress(deployer.publicKey()); // exactly one faucet request
  assert.equal(funded.status,'SUCCESS');assert.match(funded.txHash,/^[a-f0-9]{64}$/);
  const fundedRow={step:'Fund temporary deployer',hash:funded.txHash,status:funded.status,ledger:funded.ledger};receipts.push(fundedRow);await onProgress(fundedRow);
  const pqCode=await reviewedCode('orbit_pq_account.wasm',PQ_ACCOUNT_WASM_HASH);
  const escrowCode=await reviewedCode('orbit_escrow.wasm',ESCROW_WASM_HASH);
  const attesterContract=await deploy(pqCode,[xdr.ScVal.scvBytes(signer.publicKey)],'Deploy real-provider PQ attester');
  await onProgress({step:'Attester address confirmed',attesterContract});
  const escrowContract=await deploy(escrowCode,[Address.fromString(attesterContract).toScVal(),Address.fromString(NATIVE_TESTNET_SAC).toScVal()],'Deploy real-provider escrow');
  await onProgress({step:'Escrow address confirmed',attesterContract,escrowContract});
  // Prepare only a tiny unsigned review to verify exact configured owner and
  // immutable instance data. No user deposit or claim is created/submitted.
  const adapter=createRealTestnetAdapter({escrowContract,attesterContract,attesterSigner:signer,maxFeeStroops:reviewedFeeCap},{rpc:server});
  const source=deployer.publicKey(),expiresAt=String(Number((await server.getHealth()).latestLedgerCloseTime)+600);
  await adapter.prepareOpen({source,sender:source,paymentId:randomBytes(32).toString('hex'),commitment:randomBytes(32).toString('hex'),amountUnits:'1',expiresAt});
  const result={network:'Stellar Testnet',asset:'native test XLM',assetContract:NATIVE_TESTNET_SAC,
    attesterContract,escrowContract,readSource:source,receipts,configAndOwnerVerified:true,oauthConfigured:false,depositSubmitted:false};
  await onProgress({step:'Verified deployed configuration and attester owner',attesterContract,escrowContract,configAndOwnerVerified:true});
  return result;
}

// Optional explicitly invoked private CLI. Imports used by the API never run it.
async function main(){
  if(process.argv.length!==3||process.argv[2]!=='--testnet-only')throw new Error('Usage: node stellar/provision-real-testnet.mjs --testnet-only');
  if(process.env.REAL_IDENTITY_ESCROW_CONTRACT||process.env.REAL_IDENTITY_ATTESTER_CONTRACT)throw new Error('Existing deployment found; do not replace active immutable escrow');
  const signer=attesterSignerFromEnv(process.env);
  assert.ok(signer,'Existing service attester host secret required');
  const result=await provisionTestnet({signer,maxFeeStroops:realTestnetMaxFeeFromEnv(process.env),onProgress:row=>console.error(JSON.stringify(row))});
  console.log(JSON.stringify(result,null,2));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{
  // Errors from host crypto/RPC must not be echoed with sensitive environment.
  console.error('Provisioning did not complete. Review public progress/transaction hashes; do not automatically rerun.');process.exitCode=1;
});
