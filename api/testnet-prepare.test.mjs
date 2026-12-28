import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Address, Contract, Networks, StrKey, nativeToScVal, scValToNative, TransactionBuilder } from '@stellar/stellar-sdk';
import { prepareEscrowTransaction } from './testnet-prepare.mjs';

const g=n=>StrKey.encodeEd25519PublicKey(Buffer.alloc(32,n));
const c=n=>StrKey.encodeContract(Buffer.alloc(32,n));
const config={escrowContract:c(1),tokenContract:c(2),attester:g(3),maxFeeStroops:'100000'};
const baseline={source:g(4),sender:c(5),paymentId:'a1'.repeat(32),commitment:'b2'.repeat(32),
  amountUnits:'500000000',expiresAt:'1800000600',action:'open'};
function rpc(overrides={}) {
  return {getNetwork:async()=>({passphrase:Networks.TESTNET}),
    getAccount:async()=>new Account(g(4),'100'),
    simulateTransaction:async()=>({result:{retval:nativeToScVal([new Address(g(3)).toScVal(),new Address(c(2)).toScVal()])},transactionData:{}}),
    prepareTransaction:async tx=>tx,...overrides};
}
const opts={nowSeconds:1800000000};
test('prepares unsigned protocol-compatible Testnet invocation with exact typed escrow arguments (mock RPC)',async()=>{
  const r=await prepareEscrowTransaction(baseline,config,{...opts,rpc:rpc()});
  assert.equal(r.network,'testnet');assert.equal(r.transactionStatus,'not-submitted');assert.equal(r.requiresIndependentAuthorization,true);
  const tx=TransactionBuilder.fromXDR(r.unsignedEnvelopeXdr,Networks.TESTNET);
  assert.equal(tx.signatures.length,0);assert.equal(tx.source,baseline.source);
  const invoke=tx.operations[0].func.invokeContract;
  assert.equal(invoke.functionName.toString(),'open');
  const actual=invoke.args.map(scValToNative);
  assert.equal(actual[0],baseline.sender);
  assert.equal(Buffer.from(actual[1]).toString('hex'),baseline.paymentId);
  assert.equal(Buffer.from(actual[2]).toString('hex'),baseline.commitment);
  assert.equal(actual[3],500000000n);assert.equal(actual[4],1800000600n);
});
test('rejects non-Testnet RPC before account lookup or simulation',async()=>{
  let touched=false;
  await assert.rejects(()=>prepareEscrowTransaction(baseline,config,{...opts,rpc:rpc({
    getNetwork:async()=>({passphrase:Networks.PUBLIC}),
    getAccount:async()=>{touched=true;}
  })}),/Testnet/);
  assert.equal(touched,false);
});
test('rejects wrong contract config and malformed amount, recipient or identity commitment',async()=>{
  await assert.rejects(()=>prepareEscrowTransaction(baseline,{...config,tokenContract:c(9)},{...opts,rpc:rpc()}),/configuration differs/);
  for(const amountUnits of ['0','-1','1e3','1.23']) await assert.rejects(()=>prepareEscrowTransaction({...baseline,amountUnits},config,{...opts,rpc:rpc()}));
  await assert.rejects(()=>prepareEscrowTransaction({...baseline,commitment:'not-verified'},config,{...opts,rpc:rpc()}));
  await assert.rejects(()=>prepareEscrowTransaction({...baseline,action:'claim',recipient:'fixture-wallet:github:1001'},config,{...opts,rpc:rpc()}));
});
test('prepares claim/refund without signing or silently changing required authorization',async()=>{
  for(const action of ['claim','refund']){
    const r=await prepareEscrowTransaction({...baseline,action,recipient:g(6)},config,{...opts,rpc:rpc()});
    const tx=TransactionBuilder.fromXDR(r.unsignedEnvelopeXdr,Networks.TESTNET);
    assert.equal(tx.operations[0].func.invokeContract.functionName.toString(),action);
    assert.equal(tx.signatures.length,0);
  }
});
test('rejects simulations that alter operation or exceed fee ceiling',async()=>{
  await assert.rejects(()=>prepareEscrowTransaction(baseline,config,{...opts,rpc:rpc({
    prepareTransaction:async tx=>{const changed=new TransactionBuilder(new Account(g(4),'100'),{
      fee:'100',networkPassphrase:Networks.TESTNET
    }).addOperation(new Contract(c(1)).call('config')).setTimeout(90).build();return changed;}
  })}),/changed|timebounds|argument/i);
  await assert.rejects(()=>prepareEscrowTransaction(baseline,{...config,maxFeeStroops:'1'},{...opts,rpc:rpc()}),/fee exceeds/);
});
