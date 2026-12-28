/** Explicit, host-only USDC Testnet escrow provisioning. Safe to import:
 * no environment read, funding or deployment on startup. Existing XLM
 * deployment is never touched. No user payment or USDC transfer is initiated.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { rpc, Keypair, Networks, Address, Contract, Operation, TransactionBuilder, BASE_FEE, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { createUsdcTestnetAdapter,realTestnetMaxFeeFromEnv,ESCROW_WASM_HASH,PQ_ACCOUNT_WASM_HASH } from './real-identity-claim.mjs';
import { USDC_TESTNET_SAC, validateUsdcSac } from './testnet-usdc-policy.mjs';
const hashOf=x=>createHash('sha256').update(x).digest('hex');
function publicContract(v){assert.ok(typeof v==='string'&&StrKey.isValidContract(v),'Expected public Testnet contract ID');return v;}
function successRow(step,hash,result){
  assert.match(hash,/^[a-f0-9]{64}$/);assert.ok(Number.isSafeInteger(result.ledger)&&result.ledger>0,'Receipt ledger missing');
  return {step,hash,status:result.status,ledger:result.ledger};
}
export async function provisionUsdcTestnet({signer,onProgress=()=>{},maxFeeStroops=realTestnetMaxFeeFromEnv({}),excludedContracts=[]},options={}){
  assert.ok(signer?.privateKey?.type==='private'&&signer.privateKey.asymmetricKeyType==='ml-dsa-65'&&signer.publicKey?.length===1952,'Dedicated host ML-DSA-65 signer required');
  assert.equal(typeof onProgress,'function');
  assert.ok(Array.isArray(excludedContracts)&&excludedContracts.length<=4&&excludedContracts.every(c=>typeof c==='string'&&StrKey.isValidContract(c)),'Invalid existing contract exclusions');
  const cap=realTestnetMaxFeeFromEnv({REAL_IDENTITY_MAX_FEE_STROOPS:maxFeeStroops});
  // Dependency injection is for tests only; no RPC URL, WASM, deployer, token
  // or constructor could be supplied by the admin HTTP request.
  const server=options.rpc??new rpc.Server('https://soroban-testnet.stellar.org',{timeout:25_000});
  const network=await server.getNetwork();
  assert.equal(network.passphrase,Networks.TESTNET,'Only Stellar Testnet may be provisioned');
  assert.ok(network.protocolVersion>=30,'Protocol 30 is required');
  // Asset verification BEFORE free funding or anything that can write.
  const fetched=await server.getLedgerEntries(new Contract(USDC_TESTNET_SAC).getFootprint());
  assert.equal(fetched.entries?.length,1,'Pinned USDC SAC absent or archived');
  const row=fetched.entries[0].val;
  assert.ok(row?.type==='contractData'&&row.value.key.type==='scvLedgerKeyContractInstance'&&row.value.durability.name==='persistent'&&
    row.value.val.type==='scvContractInstance'&&Address.fromScAddress(row.value.contract).toString()===USDC_TESTNET_SAC,'Unexpected USDC SAC ledger entry');
  validateUsdcSac(row.value.val.value);
  // Verify the reviewed local WASM and existing on-chain code before funding.
  // We do not upload code during this separate provision step. The previously
  // tested XLM deployment already installed these exact reviewed artifacts.
  const codes=[];
  for(const [filename,expected] of [['orbit_pq_account.wasm',PQ_ACCOUNT_WASM_HASH],['orbit_escrow.wasm',ESCROW_WASM_HASH]]){
    const local=await readFile(new URL('../evidence/contracts/'+filename,import.meta.url));
    assert.equal(hashOf(local),expected,'Local WASM differs from reviewed artifact');
    const onchain=await server.getContractWasmByHash(expected,'hex');
    assert.equal(hashOf(onchain),expected,'Exact reviewed WASM absent or changed on Testnet');
    codes.push(Buffer.from(expected,'hex'));
  }
  const deployer=Keypair.random(),source=deployer.publicKey(),receipts=[];
  // This temporary deployer uses only Friendbot test XLM for deployment fees.
  // It owns no user wallet, does not receive USDC and is not a custodian.
  await onProgress({step:'Temporary USDC deployer created',readSource:source,assetContract:USDC_TESTNET_SAC});
  await onProgress({step:'Fund temporary USDC deployer',status:'REQUESTING',readSource:source});
  const funded=await server.fundAddress(source);
  assert.equal(funded.status,'SUCCESS');const fundedRow=successRow('Fund temporary USDC deployer',funded.txHash,funded);
  receipts.push(fundedRow);await onProgress(fundedRow);
  async function deploy(code,args,step){
    const account=await server.getAccount(source);assert.equal(account.accountId(),source,'RPC returned wrong deployment source');
    const op=Operation.createCustomContract({address:Address.fromString(source),wasmHash:code,constructorArgs:args});
    const raw=new TransactionBuilder(account,{fee:BASE_FEE,networkPassphrase:Networks.TESTNET}).addOperation(op).setTimeout(120).build();
    const prepared=await server.prepareTransaction(raw);
    const a=raw.operations[0],b=prepared.operations[0];
    assert.equal(prepared.source,raw.source);assert.equal(prepared.sequence,raw.sequence);assert.equal(prepared.signatures.length,0);
    assert.equal(prepared.operations.length,1);assert.equal(a.source,b.source);assert.equal(b.type,a.type);
    assert.equal(a.func.toXdr('base64'),b.func.toXdr('base64'));assert.equal(prepared.networkPassphrase,Networks.TESTNET);
    assert.deepEqual(prepared.timeBounds,raw.timeBounds);
    assert.ok(BigInt(prepared.fee)>0n&&BigInt(prepared.fee)<=100_000_000n,'USDC deployment fee ceiling of ten test XLM');
    prepared.sign(deployer);const hash=Buffer.from(prepared.hash()).toString('hex');
    await onProgress({step,hash,status:'SUBMITTING'}); // exact public hash before network write
    let sent;try{sent=await server.sendTransaction(prepared);}catch{/* recover exact hash only, never resend */}
    if(sent){assert.equal(sent.hash,hash);assert.ok(['PENDING','DUPLICATE'].includes(sent.status),'Submission was not accepted');}
    const deadline=Date.now()+120_000;
    for(let i=0;i<30&&Date.now()<deadline;i++){
      let result;
      try{result=await server.getTransaction(hash);}catch{await new Promise(r=>setTimeout(r,2000));continue;}
      if(['SUCCESS','FAILED'].includes(result.status)){
        const row=successRow(step,hash,result);receipts.push(row);await onProgress(row);
        assert.equal(result.status,'SUCCESS');const id=publicContract(scValToNative(result.returnValue));
        assert.ok(id!==USDC_TESTNET_SAC&&!excludedContracts.includes(id),'Deployment returned a forbidden existing contract');
        return id;
      }
      await new Promise(r=>setTimeout(r,2000));
    }
    await onProgress({step,hash,status:'UNKNOWN'});throw Error('Unknown deployment receipt; reconcile exact public hash, never replay');
  }
  const attesterContract=await deploy(codes[0],[xdr.ScVal.scvBytes(signer.publicKey)],'Deploy separate USDC ML-DSA attester');
  await onProgress({step:'USDC attester address confirmed',attesterContract});
  const escrowContract=await deploy(codes[1],[Address.fromString(attesterContract).toScVal(),Address.fromString(USDC_TESTNET_SAC).toScVal()],'Deploy separate USDC escrow');
  assert.notEqual(escrowContract,attesterContract);await onProgress({step:'USDC escrow address confirmed',attesterContract,escrowContract});
  // Read-only validation, not prepareOpen: deployer has no USDC trustline or
  // balance and we must not create one just to verify the constructor.
  const adapter=createUsdcTestnetAdapter({escrowContract,attesterContract,attesterSigner:signer,readSource:source,maxFeeStroops:cap},{rpc:server});
  const readiness=await adapter.readiness();
  assert.ok(readiness.canReadRefund&&readiness.canAttest,'USDC deployed config and attester owner verification did not pass; inspect confirmed receipts');
  await onProgress({step:'Verified deployed USDC configuration and attester owner',attesterContract,escrowContract,assetContract:USDC_TESTNET_SAC});
  return {network:'Stellar Testnet',asset:'native test USDC',assetContract:USDC_TESTNET_SAC,attesterContract,escrowContract,readSource:source,receipts,
    configAndOwnerVerified:true,depositSubmitted:false,transferSubmitted:false};
}
