import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Account,Address,Networks,StrKey,Keypair,nativeToScVal,scValToNative,xdr} from '@stellar/stellar-sdk';
import {generateSigner,signAuthPayload,verifyAuthPayload} from '../scripts/pq-auth.mjs';
import {ESCROW_WASM_HASH,PQ_ACCOUNT_WASM_HASH} from './real-identity-claim.mjs';
import {USDC_TESTNET_ISSUER,USDC_TESTNET_SAC} from './testnet-usdc-policy.mjs';
import {provisionUsdcTestnet} from './provision-usdc-testnet.mjs';
import {usdcAttesterSignerFromEnv,usdcIdentityCommitmentSecretFromEnv} from './usdc-identity-secrets.mjs';
import {attesterSignerFromEnv,identityCommitmentSecretFromEnv} from './service-identity-secrets.mjs';

const C=n=>StrKey.encodeContract(Buffer.alloc(32,n));
const attester=C(41),escrow=C(42),oldEscrow=C(43),oldAttester=C(44);
const signer=generateSigner(),time=1800000000;
const addr=v=>Address.fromString(v).toScVal();
const kv=(key,val)=>({key:nativeToScVal(key),val});
const codeValue=digest=>({type:'contractExecutableWasm',value:{value:Buffer.from(digest,'hex')}});
function mock(){
  const state={network:Networks.TESTNET,decimals:7,codeChanged:false,fundCount:0,source:null,sends:[],prepares:0,rows:[],configToken:USDC_TESTNET_SAC,wrongOwner:false,unknownSource:false};
  function entry(id,executable,storage){return {val:{type:'contractData',value:{contract:Address.fromString(id).toScAddress(),
    key:xdr.ScVal.scvLedgerKeyContractInstance(),durability:xdr.ContractDataDurability.persistent,
    val:{type:'scvContractInstance',value:{executable,storage}}}}};}
  const sac=()=>entry(USDC_TESTNET_SAC,{type:'contractExecutableStellarAsset'},[
    kv('METADATA',nativeToScVal({decimal:nativeToScVal(state.decimals,{type:'u32'}),name:'USDC:'+USDC_TESTNET_ISSUER,symbol:'USDC'})),
    kv(['AssetInfo'],nativeToScVal(['AlphaNum4',{asset_code:'USDC',issuer:xdr.ScVal.scvBytes(StrKey.decodeEd25519PublicKey(USDC_TESTNET_ISSUER))}]))]);
  const rpc={
    getNetwork:async()=>({passphrase:state.network,protocolVersion:30}),getHealth:async()=>({latestLedgerCloseTime:time}),
    getLedgerEntries:async(...keys)=>({entries:keys.length===1?[sac()]:[
      entry(escrow,codeValue(ESCROW_WASM_HASH),[kv(['Token'],addr(state.configToken)),kv(['Attester'],addr(attester))]),
      sac(),entry(attester,codeValue(PQ_ACCOUNT_WASM_HASH),[kv(['Owner'],xdr.ScVal.scvBytes(state.wrongOwner?generateSigner().publicKey:signer.publicKey))])
    ]}),
    getContractWasmByHash:async h=>state.codeChanged?Buffer.alloc(1):readFile(new URL('../evidence/contracts/'+(h===PQ_ACCOUNT_WASM_HASH?'orbit_pq_account.wasm':'orbit_escrow.wasm'),import.meta.url)),
    fundAddress:async source=>{state.fundCount++;state.source=source;return {status:'SUCCESS',txHash:'9a'.repeat(32),ledger:1000}},
    getAccount:async source=>new Account(state.unknownSource?Keypair.random().publicKey():source,String(100+state.sends.length)),
    prepareTransaction:async raw=>{state.prepares++;return raw},
    sendTransaction:async signed=>{state.sends.push(signed);return {status:'PENDING',hash:Buffer.from(signed.hash()).toString('hex')}},
    getTransaction:async hash=>{const i=state.sends.findIndex(tx=>Buffer.from(tx.hash()).toString('hex')===hash);assert.notEqual(i,-1);return {status:'SUCCESS',ledger:1001+i,returnValue:addr(i===0?attester:escrow)}}
  };
  return {state,rpc};
}
const halves={USDC_IDENTITY_ROOT_A_HEX:'17'.repeat(16),USDC_IDENTITY_ROOT_B_HEX:'28'.repeat(16)},root={USDC_IDENTITY_ROOT_SECRET_HEX:'17'.repeat(16)+'28'.repeat(16)};
test('dedicated root produces stable ML-DSA signer and separate HMAC, domain distinct from XLM',()=>{
  const a=usdcAttesterSignerFromEnv(root),b=usdcAttesterSignerFromEnv(halves);
  assert.deepEqual(a.publicKey,b.publicKey);assert.equal(a.privateKey.asymmetricKeyType,'ml-dsa-65');
  const payload=Buffer.alloc(32,6);assert.ok(verifyAuthPayload(b.publicKey,payload,signAuthPayload(a.privateKey,payload)));
  assert.equal(usdcIdentityCommitmentSecretFromEnv(root),usdcIdentityCommitmentSecretFromEnv(halves));
  const xlmRoot={REAL_IDENTITY_ROOT_SECRET_HEX:root.USDC_IDENTITY_ROOT_SECRET_HEX};
  assert.notDeepEqual(a.publicKey,attesterSignerFromEnv(xlmRoot).publicKey);
  assert.notEqual(usdcIdentityCommitmentSecretFromEnv(root),identityCommitmentSecretFromEnv(xlmRoot));
  for(const env of [{...root,...halves},{...root,...xlmRoot},{...halves,USDC_IDENTITY_ROOT_B_HEX:halves.USDC_IDENTITY_ROOT_A_HEX},
    {...root,USDC_IDENTITY_COMMITMENT_SECRET_HEX:'8b'.repeat(32)},{USDC_IDENTITY_ROOT_A_HEX:'3f'.repeat(16)}]){
    assert.throws(()=>usdcAttesterSignerFromEnv(env));assert.throws(()=>usdcIdentityCommitmentSecretFromEnv(env));
  }
  assert.equal(usdcAttesterSignerFromEnv({}),null);assert.equal(usdcIdentityCommitmentSecretFromEnv({}),null);
});
test('USDC provision refuses wrong network, wrong SAC or WASM before any funding or send',async()=>{
  const {state,rpc}=mock(),call=()=>provisionUsdcTestnet({signer},{rpc});
  state.network=Networks.PUBLIC;await assert.rejects(call(),/Only Stellar Testnet/);
  state.network=Networks.TESTNET;state.decimals=6;await assert.rejects(call(),/precision/);
  state.decimals=7;state.codeChanged=true;await assert.rejects(call(),/reviewed WASM/);
  assert.equal(state.fundCount,0);assert.equal(state.sends.length,0);
});
test('USDC provision deploys two exact reviewed constructors, records public hashes, confirms immutable asset and owner',async()=>{
  const {state,rpc}=mock();
  const receipt=await provisionUsdcTestnet({signer,excludedContracts:[oldEscrow,oldAttester],onProgress:r=>state.rows.push(r)},{rpc});
  assert.equal(state.fundCount,1);assert.equal(state.sends.length,2);assert.equal(state.prepares,2);
  assert.equal(receipt.escrowContract,escrow);assert.equal(receipt.attesterContract,attester);assert.equal(receipt.assetContract,USDC_TESTNET_SAC);
  assert.equal(receipt.configAndOwnerVerified,true);assert.equal(receipt.depositSubmitted,false);assert.equal(receipt.transferSubmitted,false);
  const [a,b]=state.sends.map(tx=>{assert.equal(tx.networkPassphrase,Networks.TESTNET);assert.equal(tx.source,state.source);assert.equal(tx.signatures.length,1);return tx.operations[0].func.value;});
  assert.equal(Buffer.from(a.executable.wasmHash.value).toString('hex'),PQ_ACCOUNT_WASM_HASH);
  assert.deepEqual(Buffer.from(scValToNative(a.constructorArgs[0])),Buffer.from(signer.publicKey));
  assert.equal(Buffer.from(b.executable.wasmHash.value).toString('hex'),ESCROW_WASM_HASH);
  assert.deepEqual(b.constructorArgs.map(scValToNative),[attester,USDC_TESTNET_SAC]);
  assert.equal(receipt.receipts.length,3);assert.equal(new Set(receipt.receipts.map(r=>r.hash)).size,3);
  for(const tx of state.sends){const hash=Buffer.from(tx.hash()).toString('hex');
    assert.ok(state.rows.find(r=>r.hash===hash&&r.status==='SUBMITTING'));
    assert.ok(state.rows.find(r=>r.hash===hash&&r.status==='SUCCESS'));}
  assert(!JSON.stringify(receipt).includes('privateKey'));
});
test('USDC deployment owner/config verification failure preserves successful public hashes and never repeats deployment',async()=>{
  const {state,rpc}=mock();state.configToken=oldEscrow;
  await assert.rejects(provisionUsdcTestnet({signer,onProgress:r=>state.rows.push(r)},{rpc}),/verification did not pass/);
  assert.equal(state.sends.length,2);assert.equal(state.rows.filter(r=>r.status==='SUCCESS').length,3);
  assert.equal(state.rows.filter(r=>r.status==='SUBMITTING').length,2);
});
