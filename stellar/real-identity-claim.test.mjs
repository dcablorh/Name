import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Address, Contract, Keypair, Networks, Operation, SorobanDataBuilder,
  StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { generateSigner } from '../scripts/pq-auth.mjs';
import { verifySignedEntry } from './pq-stellar.mjs';
import { createRealTestnetAdapter, realTestnetAdapterFromEnv, signerFromPkcs8Base64,
  ESCROW_WASM_HASH,PQ_ACCOUNT_WASM_HASH,NATIVE_TESTNET_SAC,realTestnetMaxFeeFromEnv } from './real-identity-claim.mjs';

const C=n=>StrKey.encodeContract(Buffer.alloc(32,n));
const sender=Keypair.random(),recipient=Keypair.random(),other=Keypair.random();
const escrowContract=C(1),attesterContract=C(2);
const paymentId='cd'.repeat(32),commitment='ab'.repeat(32),now=1800000000;
const signer=generateSigner();
const config={escrowContract,attesterContract,attesterSigner:signer};
const addr=v=>Address.fromString(v).toScVal();
const bytes=v=>xdr.ScVal.scvBytes(Buffer.from(v,'hex'));
const source=sender.publicKey(),payee=recipient.publicKey();
const pending={sender:source,commitment,amountUnits:'12345',expiresAt:String(now+600),status:'Pending',recipient:null};
const base={sender:source,paymentId};
const claim={...base,commitment,source:payee,recipient:payee};
const open={...base,commitment,source,amountUnits:'12345',expiresAt:String(now+600)};
const refund={...base,source};
function paymentScVal(p){return p===null?xdr.ScVal.scvVoid():nativeToScVal({sender:addr(p.sender),commitment:bytes(p.commitment),
  amount:nativeToScVal(BigInt(p.amountUnits),{type:'i128'}),expires_at:nativeToScVal(BigInt(p.expiresAt),{type:'u64'}),
  status:nativeToScVal([p.status],{type:'symbol'}),recipient:p.recipient?addr(p.recipient):xdr.ScVal.scvVoid()});}
function recorded(tx){
  const fn=xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(tx.operations[0].func.invokeContract);
  const rootInvocation=new xdr.SorobanAuthorizedInvocation({function:fn,subInvocations:[]});
  return [new xdr.SorobanAuthorizationEntry({rootInvocation,credentials:xdr.SorobanCredentials.sorobanCredentialsAddressV2(
    new xdr.SorobanAddressCredentials({address:Address.fromString(attesterContract).toScAddress(),nonce:19n,signatureExpirationLedger:0,signature:xdr.ScVal.scvVoid()})
  )}),new xdr.SorobanAuthorizationEntry({rootInvocation,credentials:xdr.SorobanCredentials.sorobanCredentialsSourceAccount()})];
}
function mock(overrides={}){
  const state={payment:pending,ledgerTime:now,sends:0,records:0,status:'NOT_FOUND',pub:signer.publicKey};
  const ok=(retval,auth=[])=>({_parsed:true,latestLedger:1000,transactionData:new SorobanDataBuilder().setResourceFee(0n),result:{retval,auth}});
  const rpc={getNetwork:async()=>({passphrase:Networks.TESTNET,protocolVersion:30}),getHealth:async()=>({latestLedgerCloseTime:state.ledgerTime}),
    getAccount:async g=>new Account(g,'100'),
    getLedgerEntries:async()=>({entries:[escrowContract,attesterContract].map(c=>({val:{type:'contractData',value:{
      contract:Address.fromString(c).toScAddress(),key:xdr.ScVal.scvLedgerKeyContractInstance(),durability:xdr.ContractDataDurability.persistent,
      val:{type:'scvContractInstance',value:{executable:{type:'contractExecutableWasm',value:{value:Buffer.from(c===escrowContract?ESCROW_WASM_HASH:PQ_ACCOUNT_WASM_HASH,'hex')}},
        storage:c===escrowContract?[{key:nativeToScVal(['Attester']),val:addr(attesterContract)},{key:nativeToScVal(['Token']),val:addr(NATIVE_TESTNET_SAC)}]:[{key:nativeToScVal(['Owner']),val:xdr.ScVal.scvBytes(state.pub)}]}}
    }}}))}),
    simulateTransaction:async(tx,_,mode)=>{
      const fn=tx.operations[0].func.invokeContract.functionName.toString();
      if(fn==='config')return ok(nativeToScVal([addr(attesterContract),addr(NATIVE_TESTNET_SAC)]));
      if(fn==='owner')return ok(xdr.ScVal.scvBytes(state.pub));
      if(fn==='get')return ok(paymentScVal(state.payment));
      if(fn==='claim'&&mode==='record'){state.records++;return ok(xdr.ScVal.scvVoid(),recorded(tx));}
      if(fn==='claim'&&mode==='enforce')return ok(xdr.ScVal.scvVoid(),tx.operations[0].auth);
      throw new Error('Unexpected mock invocation '+fn);
    },prepareTransaction:async tx=>tx,
    getTransaction:async()=>({status:state.status}),
    sendTransaction:async tx=>{state.sends++;return{status:'PENDING',hash:Buffer.from(tx.hash()).toString('hex')};},...overrides};
  return {rpc,state,adapter:createRealTestnetAdapter(config,{rpc})};
}
const asTx=r=>TransactionBuilder.fromXDR(r.unsignedEnvelopeXdr,Networks.TESTNET);
const signed=(r,k)=>{const tx=asTx(r);tx.sign(k);return tx.toXDR();};

test('service-owned signer imports exact PKCS8 key and rejects disabled, malformed or wrong key types',()=>{
  const exported=signer.privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
  assert.deepEqual(signerFromPkcs8Base64(exported).publicKey,signer.publicKey);
  assert.throws(()=>signerFromPkcs8Base64('garbage'),/base64|DER|key/i);
  assert.equal(realTestnetAdapterFromEnv({}),null);
  const adapter=realTestnetAdapterFromEnv({ENABLE_REAL_IDENTITY_TESTNET:'1',REAL_IDENTITY_ESCROW_CONTRACT:escrowContract,REAL_IDENTITY_ATTESTER_CONTRACT:attesterContract});
  assert.equal(adapter.canAttest,false);
});
test('auth-free chain read reconstructs payment after a new adapter instance',async()=>{
  const {adapter,rpc}=mock();const p=await adapter.getPayment(base);
  assert.deepEqual(p,{...pending,paymentId,escrowContract,assetContract:NATIVE_TESTNET_SAC,ledgerTime:String(now)});
  const restarted=createRealTestnetAdapter({...config,attesterSigner:null},{rpc});
  assert.deepEqual(await restarted.getPayment(base),p);
});
test('open is a reviewed unsigned Testnet transaction from original sender; no repeat deposit',async()=>{
  const {adapter,state}=mock();state.payment=null;
  const r=await adapter.prepareOpen(open),tx=asTx(r);
  assert.equal(tx.source,source);assert.equal(tx.signatures.length,0);assert.equal(r.tokenContract,NATIVE_TESTNET_SAC);
  assert.equal(r.transactionHash,Buffer.from(tx.hash()).toString('hex'));
  assert.equal(r.transactionStatus,'not-submitted');assert.equal(state.sends,0);
  const args=tx.operations[0].func.invokeContract.args.map(scValToNative);
  assert.equal(args[0],source);assert.equal(Buffer.from(args[1]).toString('hex'),paymentId);assert.equal(Buffer.from(args[2]).toString('hex'),commitment);assert.equal(args[3],12345n);
  state.payment=pending;await assert.rejects(adapter.prepareOpen(open),/already exists/);
  await assert.rejects(adapter.prepareOpen({...open,source:payee}),/Only sender/);
});
test('claim contains genuine PQ signature plus recipient source auth, but no user-wallet signature',async()=>{
  const {adapter,state}=mock();const r=await adapter.prepareClaim(claim),tx=asTx(r);
  assert.equal(tx.source,payee);assert.equal(tx.signatures.length,0);assert.equal(r.recipient,payee);assert.equal(state.records,1);assert.equal(state.sends,0);
  const auth=tx.operations[0].auth;
  assert.equal(auth.length,2);assert.ok(verifySignedEntry(auth[0],signer.publicKey));assert.equal(auth[1].credentials.type,'sorobanCredentialsSourceAccount');
  assert.equal(auth[0].credentials.addressV2.signature.bytes.value.length,3309);
});
test('no signing for wrong social commitment, swapped wallet, incorrect deployment or expired/finished payment',async()=>{
  const {adapter,state}=mock();await assert.rejects(adapter.prepareClaim({...claim,commitment:'ef'.repeat(32)}),/does not match/);
  await assert.rejects(adapter.prepareClaim({...claim,recipient:other.publicKey()}),/Only recipient/);
  state.payment={...pending,expiresAt:String(now)};await assert.rejects(adapter.prepareClaim(claim),/expired/);
  state.payment={...pending,status:'Claimed',recipient:payee};await assert.rejects(adapter.prepareClaim(claim),/already settled/);
  state.payment=pending;state.pub=generateSigner().publicKey;await assert.rejects(adapter.prepareClaim(claim),/does not own/);
  assert.equal(state.records,0);assert.equal(state.sends,0);
});
test('no signing or prep on wrong network or altered executable',async()=>{
  const {adapter:wrongNetwork}=mock({getNetwork:async()=>({passphrase:Networks.PUBLIC,protocolVersion:30}),getAccount:async()=>{throw new Error('must not be touched');}});
  await assert.rejects(wrongNetwork.prepareClaim(claim),/Testnet/);
  const {adapter:wrongWasm}=mock({getLedgerEntries:async()=>({entries:[]})});
  await assert.rejects(wrongWasm.prepareClaim(claim),/absent|reviewed WASM/);
});
test('refund works after restart without attester signer, only exact expired sender',async()=>{
  const {rpc,state}=mock();const restarted=createRealTestnetAdapter({...config,attesterSigner:null},{rpc});
  await assert.rejects(restarted.prepareOpen(open),/unavailable/);await assert.rejects(restarted.prepareClaim(claim),/unavailable/);
  await assert.rejects(restarted.prepareRefund(refund),/not expired/);
  await assert.rejects(restarted.prepareRefund({...refund,source:payee}),/original sender/);
  state.payment={...pending,expiresAt:String(now)};const prepared=await restarted.prepareRefund(refund);
  assert.equal(asTx(prepared).operations[0].func.invokeContract.functionName.toString(),'refund');
  assert.equal(asTx(prepared).signatures.length,0);
});
test('submit verifies exact external G wallet signature and reviewed hash, no arbitrary signer or duplicate broadcast',async()=>{
  const {adapter,state}=mock();state.payment=null;
  const prepared=await adapter.prepareOpen(open);
  const params={unsignedEnvelopeXdr:prepared.unsignedEnvelopeXdr,expectedSource:source};
  await assert.rejects(adapter.submitReviewed({...params,signedEnvelopeXdr:prepared.unsignedEnvelopeXdr}),/different reviewed/);
  await assert.rejects(adapter.submitReviewed({...params,signedEnvelopeXdr:signed(prepared,other)}),/Invalid source/);
  const valid={...params,signedEnvelopeXdr:signed(prepared,sender)};
  const r=await adapter.submitReviewed(valid);assert.equal(r.status,'PENDING');assert.equal(r.hash,prepared.transactionHash);assert.equal(state.sends,1);
  assert.equal((await adapter.submitReviewed(valid)).status,'PENDING');assert.equal(state.sends,1);
  state.status='SUCCESS';assert.equal((await adapter.submitReviewed(valid)).status,'SUCCESS');assert.equal(state.sends,1);
});
test('claim signed in external wallet submits exact attester auth and cannot rebroadcast after ambiguous response',async()=>{
  const {adapter,state}=mock();const prepared=await adapter.prepareClaim(claim);
  const params={unsignedEnvelopeXdr:prepared.unsignedEnvelopeXdr,expectedSource:payee,signedEnvelopeXdr:signed(prepared,recipient)};
  assert.equal((await adapter.submitReviewed(params)).status,'PENDING');assert.equal(state.sends,1);
  let uncertainBroadcasts=0;
  const all=mock({sendTransaction:async()=>{uncertainBroadcasts++;throw new Error('timeout');}});
  const r=await all.adapter.prepareClaim(claim),req={unsignedEnvelopeXdr:r.unsignedEnvelopeXdr,expectedSource:payee,signedEnvelopeXdr:signed(r,recipient)};
  assert.equal((await all.adapter.submitReviewed(req)).status,'UNKNOWN');assert.equal((await all.adapter.submitReviewed(req)).status,'UNKNOWN');assert.equal(uncertainBroadcasts,1);
});

test('refuses changed or additional recorded authorization entries before attestation',async()=>{
  for(const modify of [
    auth=>[...auth,auth[1]],
    auth=>[new xdr.SorobanAuthorizationEntry({rootInvocation:auth[0].rootInvocation,
      credentials:xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({...auth[0].credentials.addressV2,address:Address.fromString(C(9)).toScAddress()}))}),auth[1]],
    auth=>[new xdr.SorobanAuthorizationEntry({rootInvocation:new xdr.SorobanAuthorizedInvocation({function:auth[0].rootInvocation.function,subInvocations:[auth[1].rootInvocation]}),credentials:auth[0].credentials}),auth[1]]
  ]){
    const {rpc,adapter,state}=mock();const original=rpc.simulateTransaction;let enforceCalls=0;
    rpc.simulateTransaction=async(tx,leeway,mode)=>{const r=await original(tx,leeway,mode);if(mode==='record')r.result.auth=modify(r.result.auth);if(mode==='enforce')enforceCalls++;return r;};
    await assert.rejects(adapter.prepareClaim(claim),/exactly one|Unexpected claim/);assert.equal(enforceCalls,0);assert.equal(state.sends,0);
  }
});
test('submitting altered amount or expired reviewed envelope is refused even with valid source signature',async()=>{
  const {state,adapter}=mock();state.payment=null;
  const p=await adapter.prepareOpen(open);
  const q=await adapter.prepareOpen({...open,amountUnits:'54321'});
  await assert.rejects(adapter.submitReviewed({unsignedEnvelopeXdr:p.unsignedEnvelopeXdr,signedEnvelopeXdr:signed(q,sender),expectedSource:source}),/different reviewed/);
  state.ledgerTime=now+91;await assert.rejects(adapter.submitReviewed({unsignedEnvelopeXdr:p.unsignedEnvelopeXdr,signedEnvelopeXdr:signed(p,sender),expectedSource:source}),/expired/);assert.equal(state.sends,0);
});


test('readiness is read-only, checks real host signer and contract config, caches bounded results and fails closed on refresh',async()=>{
  const {rpc,state}=mock();let time=100,networkReads=0,contractReads=0,publicReads=0;
  const old=rpc.getLedgerEntries;rpc.getLedgerEntries=async (...args)=>{contractReads++;return old(...args)};
  rpc.getNetwork=async()=>{networkReads++;return {passphrase:Networks.TESTNET,protocolVersion:30}};
  rpc.getAccount=async g=>{publicReads++;return new Account(g,'100')};
  const adapter=createRealTestnetAdapter({...config,readSource:source},{rpc,now:()=>time});
  const ready={canReadRefund:true,canAttest:true},keyless={canReadRefund:true,canAttest:false},down={canReadRefund:false,canAttest:false};
  assert.deepEqual(await Promise.all([adapter.readiness(),adapter.readiness()]),[ready,ready]);
  assert.equal(networkReads,1);assert.equal(contractReads,1);assert.equal(publicReads,1);
  state.pub=generateSigner().publicKey;
  time+=14999;assert.deepEqual(await adapter.readiness(),ready);assert.equal(contractReads,1);
  time+=2;assert.deepEqual(await adapter.readiness(),keyless);assert.equal(contractReads,2);
  time+=3001;rpc.getNetwork=async()=>({passphrase:Networks.PUBLIC,protocolVersion:30});assert.deepEqual(await adapter.readiness(),down);
  assert.equal(state.sends,0);assert.equal(state.records,0);
  const readOnly=createRealTestnetAdapter({...config,attesterSigner:null},{rpc:{...rpc,getNetwork:async()=>({passphrase:Networks.TESTNET,protocolVersion:30})}});
  assert.deepEqual(await readOnly.readiness(),keyless);
  const wrongContract=createRealTestnetAdapter(config,{rpc:{...rpc,getNetwork:async()=>({passphrase:Networks.TESTNET,protocolVersion:30}),getLedgerEntries:async()=>({entries:[]})}});
  assert.deepEqual(await wrongContract.readiness(),down);
  const badSource=createRealTestnetAdapter({...config,readSource:source},{rpc:{...rpc,getNetwork:async()=>({passphrase:Networks.TESTNET,protocolVersion:30}),getAccount:async()=>new Account(payee,'100')}});
  assert.deepEqual(await badSource.readiness(),down);
});

test('common Testnet fee cap defaults to one XLM and rejects invalid explicit limits',()=>{
  assert.equal(realTestnetMaxFeeFromEnv({}),'10000000');
  assert.equal(realTestnetMaxFeeFromEnv({REAL_IDENTITY_MAX_FEE_STROOPS:'2500000'}),'2500000');
  for(const value of ['0','10000001','1.5','', '01'])assert.throws(()=>realTestnetMaxFeeFromEnv({REAL_IDENTITY_MAX_FEE_STROOPS:value}),/Max fee/);
});
