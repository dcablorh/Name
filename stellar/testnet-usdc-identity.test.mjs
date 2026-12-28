import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Address, Asset, Keypair, Networks, Operation, SorobanDataBuilder, StrKey,
  TransactionBuilder, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { generateSigner } from '../scripts/pq-auth.mjs';
import { verifySignedEntry } from './pq-stellar.mjs';
import { createUsdcTestnetAdapter,createRealTestnetAdapter,ESCROW_WASM_HASH,PQ_ACCOUNT_WASM_HASH,NATIVE_TESTNET_SAC } from './real-identity-claim.mjs';
import { USDC_TESTNET_ISSUER,USDC_TESTNET_SAC,parseUsdcTestAmount,stellarUnitsFromCctpUnits,
  usdcTestnetAsset,validateUsdcTrustline } from './testnet-usdc-policy.mjs';
import { realUsdcTestnetAdapterFromEnv,usdcIdentityPaymentCommitment } from '../api/real-usdc-identity.mjs';
import { identityPaymentCommitment } from '../api/real-github-provider.mjs';

const C=n=>StrKey.encodeContract(Buffer.alloc(32,n));
const sender=Keypair.random(),recipient=Keypair.random(),wrong=Keypair.random(),signer=generateSigner();
const escrowContract=C(31),attesterContract=C(32),source=sender.publicKey(),payee=recipient.publicKey();
const paymentId='1a'.repeat(32),commitment='2b'.repeat(32),now=1800000000;
const pending={sender:source,commitment,amountUnits:'1234560',expiresAt:String(now+600),status:'Pending',recipient:null};
const open={sender:source,source,paymentId,commitment,amountUnits:pending.amountUnits,expiresAt:pending.expiresAt};
const claim={sender:source,source:payee,recipient:payee,paymentId,commitment};
const refund={sender:source,source,paymentId};
const config={escrowContract,attesterContract,attesterSigner:signer};
const addr=a=>Address.fromString(a).toScVal();
const bytes=h=>xdr.ScVal.scvBytes(Buffer.from(h,'hex'));
const i128=n=>nativeToScVal(n,{type:'i128'});
const u64=n=>nativeToScVal(n,{type:'u64'});
const paymentScVal=p=>p===null?xdr.ScVal.scvVoid():nativeToScVal({sender:addr(p.sender),commitment:bytes(p.commitment),
  amount:i128(BigInt(p.amountUnits)),expires_at:u64(BigInt(p.expiresAt)),status:nativeToScVal([p.status],{type:'symbol'}),recipient:p.recipient?addr(p.recipient):xdr.ScVal.scvVoid()});
const storage=(key,val)=>({key:nativeToScVal(key),val});
function trustline(wallet,opts={}){
  return new xdr.TrustLineEntry({accountId:Keypair.fromPublicKey(opts.wallet??wallet).xdrAccountId(),
    asset:(opts.asset??usdcTestnetAsset()).toTrustLineXdrObject(),balance:opts.balance??20_000_000n,
    limit:opts.limit??100_000_000n,flags:opts.flags??1,
    ext:xdr.TrustLineEntryExt.v1(new xdr.TrustLineEntryV1({
      liabilities:new xdr.Liabilities({buying:opts.buying??0n,selling:opts.selling??0n}),ext:xdr.TrustLineEntryV1Ext.v0()
    }))});
}
function invocation(contract,method,args,children=[]){
  return new xdr.SorobanAuthorizedInvocation({function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
    new xdr.InvokeContractArgs({contractAddress:Address.fromString(contract).toScAddress(),functionName:method,args})),subInvocations:children});
}
function rootAuth(tx,bad=false){
  const call=tx.operations[0].func.invokeContract,method=call.functionName.toString(),args=call.args,children=[];
  if(method==='open')children.push(invocation(bad?NATIVE_TESTNET_SAC:USDC_TESTNET_SAC,'transfer',[args[0],addr(escrowContract),args[3]]));
  const root=invocation(escrowContract,method,args,children);
  const sourceAuth=new xdr.SorobanAuthorizationEntry({rootInvocation:root,credentials:xdr.SorobanCredentials.sorobanCredentialsSourceAccount()});
  if(method!=='claim')return [sourceAuth];
  return [new xdr.SorobanAuthorizationEntry({rootInvocation:root,credentials:xdr.SorobanCredentials.sorobanCredentialsAddressV2(
    new xdr.SorobanAddressCredentials({address:Address.fromString(attesterContract).toScAddress(),nonce:29n,signatureExpirationLedger:0,signature:xdr.ScVal.scvVoid()})
  )}),sourceAuth];
}
function mock(){
  const state={payment:pending,ledgerTime:now,trustline:{},pub:signer.publicKey,token:USDC_TESTNET_SAC,sacDecimals:7,
    wrongAssetInfo:false,sacExecutable:'contractExecutableStellarAsset',badAuth:false,network:Networks.TESTNET,sends:0,records:0,prepares:0,trustChecks:0,txStatus:'NOT_FOUND'};
  const ok=(retval,auth=[])=>({_parsed:true,latestLedger:1000,transactionData:new SorobanDataBuilder().setResourceFee(0n),result:{retval,auth}});
  function entry(contract){
    const sac=contract===USDC_TESTNET_SAC;
    const instance={executable:sac?{type:state.sacExecutable}:{type:'contractExecutableWasm',
      value:{value:Buffer.from(contract===escrowContract?ESCROW_WASM_HASH:PQ_ACCOUNT_WASM_HASH,'hex')}},
      storage:sac?[
        storage('METADATA',nativeToScVal({decimal:nativeToScVal(state.sacDecimals,{type:'u32'}),symbol:'USDC',name:'USDC:'+USDC_TESTNET_ISSUER})),
        storage(['AssetInfo'],nativeToScVal(['AlphaNum4',{asset_code:'USDC',issuer:xdr.ScVal.scvBytes(StrKey.decodeEd25519PublicKey(state.wrongAssetInfo?wrong.publicKey():USDC_TESTNET_ISSUER))}]))
      ]:contract===escrowContract?[storage(['Attester'],addr(attesterContract)),storage(['Token'],addr(state.token))]:[storage(['Owner'],xdr.ScVal.scvBytes(state.pub))]};
    return {val:{type:'contractData',value:{contract:Address.fromString(contract).toScAddress(),key:xdr.ScVal.scvLedgerKeyContractInstance(),
      durability:xdr.ContractDataDurability.persistent,val:{type:'scvContractInstance',value:instance}}}};
  }
  const rpc={
    getNetwork:async()=>({passphrase:state.network,protocolVersion:30}),getHealth:async()=>({latestLedgerCloseTime:state.ledgerTime}),
    getAccount:async g=>new Account(g,'100'),
    getLedgerEntries:async(...keys)=>{
      if(keys[0].type==='trustline'){
        state.trustChecks++;
        const wallet=StrKey.encodeEd25519PublicKey(keys[0].value.accountId.ed25519.value);
        assert.equal(keys[0].value.asset.toXdr('base64'),usdcTestnetAsset().toTrustLineXdrObject().toXdr('base64'));
        if(state.trustline[wallet]===null)return {entries:[]};
        if(state.trustline[wallet]==='offline')throw Error('RPC unavailable');
        return {entries:[{val:{type:'trustline',value:trustline(wallet,state.trustline[wallet]??{})}}]};
      }
      return {entries:[escrowContract,attesterContract,...(keys.length===3?[USDC_TESTNET_SAC]:[])].map(entry)};
    },
    simulateTransaction:async(tx,_,mode)=>{const method=tx.operations[0].func.invokeContract.functionName.toString();
      if(method==='get')return ok(paymentScVal(state.payment));
      if(method==='claim'&&mode==='record'){state.records++;return ok(xdr.ScVal.scvVoid(),rootAuth(tx));}
      if(method==='claim'&&mode==='enforce')return ok(xdr.ScVal.scvVoid(),tx.operations[0].auth);
      throw Error('Unexpected simulated method '+method);},
    prepareTransaction:async tx=>{
      state.prepares++;const call=tx.operations[0].func.invokeContract;
      return new TransactionBuilder(new Account(tx.source,(BigInt(tx.sequence)-1n).toString()),{fee:tx.fee,networkPassphrase:Networks.TESTNET,timebounds:tx.timeBounds})
        .addOperation(Operation.invokeContractFunction({contract:Address.fromScAddress(call.contractAddress).toString(),
          function:call.functionName.toString(),args:call.args,auth:rootAuth(tx,state.badAuth)})).build();
    },
    getTransaction:async()=>({status:state.txStatus}),sendTransaction:async tx=>{state.sends++;return{status:'PENDING',hash:Buffer.from(tx.hash()).toString('hex')};}
  };
  return {state,rpc,adapter:createUsdcTestnetAdapter(config,{rpc})};
}
const tx=r=>TransactionBuilder.fromXDR(r.unsignedEnvelopeXdr,Networks.TESTNET);
function signed(review,key){const t=tx(review);t.sign(key);return {unsignedEnvelopeXdr:review.unsignedEnvelopeXdr,signedEnvelopeXdr:t.toXDR(),expectedSource:key.publicKey()};}

test('pinned official Testnet USDC SAC and 7-decimal precision; CCTP 6 -> 7 uses exact integer x10',()=>{
  assert.equal(usdcTestnetAsset().contractId(Networks.TESTNET),USDC_TESTNET_SAC);
  assert.notEqual(usdcTestnetAsset().contractId(Networks.PUBLIC),USDC_TESTNET_SAC);
  assert.equal(parseUsdcTestAmount('1.2345678'),'12345678');
  assert.equal(parseUsdcTestAmount('0.0000001'),'1');
  assert.equal(parseUsdcTestAmount('25'),'250000000');
  assert.equal(stellarUnitsFromCctpUnits('123456'),'1234560');
  for(const v of ['0','25.0000001','0.00000001','1e-3','-1','01','1.',' 1'])assert.throws(()=>parseUsdcTestAmount(v));
  assert.throws(()=>stellarUnitsFromCctpUnits('25000001'));assert.throws(()=>stellarUnitsFromCctpUnits('1.2'));
});

test('social commitments scope to USDC SAC and exact escrow, remain provider & payment bound',()=>{
  const secret='4f'.repeat(32);
  const a=usdcIdentityPaymentCommitment(secret,escrowContract,'github','12345',source,paymentId);
  assert.notEqual(a,identityPaymentCommitment(secret,'github','12345',source,paymentId));
  assert.notEqual(a,usdcIdentityPaymentCommitment(secret,C(33),'github','12345',source,paymentId));
  assert.notEqual(a,usdcIdentityPaymentCommitment(secret,escrowContract,'github','12346',source,paymentId));
  assert.throws(()=>usdcIdentityPaymentCommitment(secret,USDC_TESTNET_SAC,'github','12345',source,paymentId));
});

test('USDC environment is independent disabled by default and cannot accidentally reuse active XLM contracts',()=>{
  assert.equal(realUsdcTestnetAdapterFromEnv({ENABLE_REAL_IDENTITY_TESTNET:'1'}),null);
  const env={ENABLE_USDC_IDENTITY_TESTNET:'1',USDC_IDENTITY_ESCROW_CONTRACT:escrowContract,USDC_IDENTITY_ATTESTER_CONTRACT:attesterContract};
  assert.equal(realUsdcTestnetAdapterFromEnv(env).canAttest,false);
  assert.throws(()=>realUsdcTestnetAdapterFromEnv({...env,REAL_IDENTITY_ESCROW_CONTRACT:escrowContract}),/separate/);
  assert.throws(()=>realUsdcTestnetAdapterFromEnv({...env,USDC_IDENTITY_ATTESTER_PKCS8_B64:'bad'}),/separate/);
});

test('trustline requires exact account, Circle issuer, authorization, balance and capacity after liabilities',()=>{
  const n=1_000_000n, check=(o,d)=>validateUsdcTrustline(trustline(source,o),source,n,d);
  check({},'out');check({},'in');
  assert.throws(()=>check({wallet:payee},'in'),/different/);
  assert.throws(()=>check({asset:new Asset('USDC',wrong.publicKey())},'out'),/different/);
  assert.throws(()=>check({flags:2},'in'),/authorized/);
  assert.throws(()=>check({balance:1_000_000n,selling:1n},'out'),/available/);
  assert.throws(()=>check({limit:21_000_000n,buying:1n},'in'),/capacity/);
});

test('USDC requires immutable correct escrow, actual SAC and exact precision; XLM route will not accept USDC',async()=>{
  const {state,rpc,adapter}=mock();
  assert.deepEqual(await adapter.readiness(),{canReadRefund:true,canAttest:true});
  const p=await adapter.getPayment({sender:source,paymentId});assert.equal(p.assetContract,USDC_TESTNET_SAC);
  await assert.rejects(createRealTestnetAdapter(config,{rpc}).getPayment({sender:source,paymentId}),/native test XLM/);
  state.token=NATIVE_TESTNET_SAC;await assert.rejects(adapter.prepareClaim(claim),/native test USDC/);
  state.token=USDC_TESTNET_SAC;state.sacDecimals=6;await assert.rejects(adapter.prepareClaim(claim),/precision/);
  state.sacDecimals=7;state.wrongAssetInfo=true;await assert.rejects(adapter.prepareClaim(claim),/immutable asset/);
  state.wrongAssetInfo=false;state.sacExecutable='contractExecutableWasm';await assert.rejects(adapter.prepareClaim(claim),/Stellar Asset Contract/);
  state.sacExecutable='contractExecutableStellarAsset';state.network=Networks.PUBLIC;await assert.rejects(adapter.prepareClaim(claim),/Testnet/);
  assert.equal(state.records,0);assert.equal(state.sends,0);
});

test('unsigned open binds exact USDC transfer authorization, rechecks sender funds before wallet submission',async()=>{
  const {state,adapter}=mock();state.payment=null;
  state.trustline[source]=null;await assert.rejects(adapter.prepareOpen(open),/Trustline missing/);
  state.trustline[source]={balance:1n};await assert.rejects(adapter.prepareOpen(open),/available/);
  state.trustline[source]={};state.badAuth=true;await assert.rejects(adapter.prepareOpen(open),/unexpected source or transfer/);
  state.badAuth=false;const review=await adapter.prepareOpen(open);
  assert.equal(review.asset,'native test USDC');assert.equal(review.tokenContract,USDC_TESTNET_SAC);assert.equal(review.mode,'real-identity-usdc-testnet');
  assert.equal(tx(review).signatures.length,0);assert.equal(review.requiresWalletSignature,true);assert.equal(state.sends,0);
  const check=tx(review).operations[0].auth[0].rootInvocation.subInvocations[0].function.contractFn;
  assert.equal(Address.fromScAddress(check.contractAddress).toString(),USDC_TESTNET_SAC);
  assert.equal(scValToNative(check.args[2]),BigInt(open.amountUnits));
  state.trustline[source]={selling:20_000_000n};await assert.rejects(adapter.submitReviewed(signed(review,sender)),/available/);
  assert.equal(state.sends,0);state.trustline[source]={};
  assert.equal((await adapter.submitReviewed(signed(review,sender))).status,'PENDING');
  assert.equal((await adapter.submitReviewed(signed(review,sender))).status,'PENDING');assert.equal(state.sends,1);
});

test('USDC claim refuses missing/wrong/full recipient trustline before PQ sign, rechecks on submit, validates real ML-DSA',async()=>{
  const {state,adapter}=mock();
  state.trustline[payee]=null;await assert.rejects(adapter.prepareClaim(claim),/Trustline missing/);
  state.trustline[payee]={limit:20_000_000n};await assert.rejects(adapter.prepareClaim(claim),/capacity/);
  state.trustline[payee]={flags:2};await assert.rejects(adapter.prepareClaim(claim),/authorized/);
  assert.equal(state.records,0);
  state.trustline[payee]={};await assert.rejects(adapter.prepareClaim({...claim,commitment:'3c'.repeat(32)}),/does not match/);
  const review=await adapter.prepareClaim(claim);assert.equal(review.recipient,payee);
  const envelope=tx(review);assert.equal(envelope.signatures.length,0);
  assert.equal(envelope.operations[0].auth.length,2);assert.ok(verifySignedEntry(envelope.operations[0].auth[0],signer.publicKey));
  state.trustline[payee]={buying:80_000_000n};
  await assert.rejects(adapter.submitReviewed(signed(review,recipient)),/capacity/);assert.equal(state.sends,0);
  state.trustline[payee]={};assert.equal((await adapter.submitReviewed(signed(review,recipient))).status,'PENDING');
  assert.equal(state.sends,1);
});

test('USDC expired refunds require original sender, capacity and exact wallet signature but no service signer',async()=>{
  const {state,rpc}=mock();const adapter=createUsdcTestnetAdapter({...config,attesterSigner:null},{rpc});
  await assert.rejects(adapter.prepareRefund(refund),/not expired/);
  state.payment={...pending,expiresAt:String(now)};
  state.trustline[source]=null;await assert.rejects(adapter.prepareRefund(refund),/Trustline missing/);
  state.trustline[source]={};const review=await adapter.prepareRefund(refund);
  assert.equal(review.requiresWalletSignature,true);assert.equal(tx(review).signatures.length,0);
  state.trustline[source]={limit:20_000_000n};await assert.rejects(adapter.submitReviewed(signed(review,sender)),/capacity/);
  assert.equal(state.sends,0);state.trustline[source]={};assert.equal((await adapter.submitReviewed(signed(review,sender))).status,'PENDING');
});

test('new deposit cap does not prevent reads or recovery of externally opened USDC payments',async()=>{
  const {state,rpc}=mock();const adapter=createUsdcTestnetAdapter({...config,attesterSigner:null},{rpc});
  state.payment={...pending,amountUnits:'260000000',expiresAt:String(now)};
  assert.equal((await adapter.getPayment({sender:source,paymentId})).amountUnits,'260000000');
  state.trustline[source]={balance:0n,limit:300000000n};
  const review=await adapter.prepareRefund(refund);assert.equal(review.amountUnits,'260000000');
  assert.equal((await adapter.submitReviewed(signed(review,sender))).status,'PENDING');
});

test('USDC API factory distinguishes absent trustline, insufficient funds, unavailable RPC and receive capacity',async()=>{
  const {state,rpc}=mock();
  const adapter=realUsdcTestnetAdapterFromEnv({ENABLE_USDC_IDENTITY_TESTNET:'1',USDC_IDENTITY_ESCROW_CONTRACT:escrowContract,USDC_IDENTITY_ATTESTER_CONTRACT:attesterContract,
    USDC_IDENTITY_ATTESTER_PKCS8_B64:signer.privateKey.export({format:'der',type:'pkcs8'}).toString('base64'),USDC_IDENTITY_COMMITMENT_SECRET_HEX:'8e'.repeat(32)},{rpc});
  state.payment=null;state.trustline[source]=null;
  await assert.rejects(adapter.prepareOpen(open),{code:'USDC_TRUSTLINE_REQUIRED',status:409});
  state.trustline[source]='offline';await assert.rejects(adapter.prepareOpen(open),{code:'USDC_TRUSTLINE_UNAVAILABLE',status:503});
  state.trustline[source]={balance:0n};await assert.rejects(adapter.prepareOpen(open),{code:'USDC_INSUFFICIENT_BALANCE',status:409});
  state.payment=pending;state.trustline[payee]={limit:20_000_000n};await assert.rejects(adapter.prepareClaim(claim),{code:'USDC_TRUSTLINE_CAPACITY',status:409});
  assert.equal(state.prepares,0);assert.equal(state.records,0);assert.equal(state.sends,0);
});
