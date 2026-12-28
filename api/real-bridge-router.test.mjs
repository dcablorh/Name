import test from 'node:test';
import assert from 'node:assert/strict';
import { Account, Asset, Contract, Keypair, Networks, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { createBridgeRouter, verifyCctpStellarReceipt } from './real-bridge-router.mjs';
import { createRelayServer } from './server.mjs';

const G=Keypair.random().publicKey();
const source='0x'+'12'.repeat(20);
const hash='0x'+'ab'.repeat(32);
const recipient=G;
const msg='0x'+'ab'.repeat(40),sig='0x'+'cd'.repeat(65);
const FWD='CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ';
const USDC=new Asset('USDC','GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5').contractId(Networks.TESTNET);
const env={ENABLE_REAL_CCTP_TESTNET:'1',PUBLIC_REAL_CCTP_TESTNET:'1',REAL_CCTP_TESTNET_ENABLED_CHAINS:'base-sepolia',REAL_TESTNET_APP_ORIGIN:'https://bridge.example'};
const base={network:'base-sepolia',sourceAddress:source,stellarRecipient:recipient,amount:'0.01'};
function txFor(dest=recipient,m=msg){
 const op=new Contract(FWD).call('mint_and_forward',xdr.ScVal.scvBytes(Buffer.from(m.slice(2),'hex')),xdr.ScVal.scvBytes(Buffer.from(sig.slice(2),'hex')));
 return new TransactionBuilder(new Account(dest,'1'),{fee:'100',networkPassphrase:Networks.TESTNET}).addOperation(op).setTimeout(30).build();
}
const att={status:'ATTESTED_NOT_MINTED',message:msg,attestation:sig,stellarDestinationUnits:'100000',sourceTxHash:hash,nonce:'0x'+'01'.repeat(32)};
function mockAdapter(overrides={}){
 return {
  readiness:async()=>({status:'TESTNET_PREFLIGHT_AVAILABLE',sourceDomain:6,sourceChainId:84532,gasSymbol:'ETH'}),
  prepare:async i=>({burn:{chainId:84532,from:i.source,to:'0x'+'02'.repeat(20),value:'0x0',data:'0x12'},approval:null,sourceAmountUnits:i.amountUnits,stellarDestinationUnits:'100000',protocolFeeUnits:'0'}),
  attestation:async()=>att,
  mint:async()=>{const tx=txFor();return {...att,status:'MINT_READY_UNSIGNED',recipient:G,networkPassphrase:Networks.TESTNET,feeStroops:tx.fee,transactionXdr:tx.toXDR()};},
  ...overrides
 };
}
function router(opts={}){
 return createBridgeRouter({env,testnetOnly:true,publicReal:true,adapterLoader:async()=>mockAdapter(),...opts});
}
async function invoke(r,action,body,headers={origin:env.REAL_TESTNET_APP_ORIGIN},sessionId='test-session'){
 let response;
 await r.handle({req:{method:body?'POST':'GET',headers},res:{},url:new URL('/api/bridge/'+action,'https://bridge.example'),sessionId,readBody:async()=>body,send:(_,status,data)=>response={status,data}});
 return response;
}
test('disabled by default, exact opt-ins, no provider access or non-testnet activation',async()=>{
 let calls=0;
 const disabled=createBridgeRouter({env:{},testnetOnly:true,adapterLoader:async()=>{calls++;}});
 const s=await disabled.status();
 assert.equal(s.enabled,false);assert.equal(s.networks.length,4);assert.equal(calls,0);
 await assert.rejects(invoke(disabled,'prepare',{...base,confirmation:'exact-testnet-route'}),{code:'CCTP_DISABLED'});
 const badList=router({env:{...env,REAL_CCTP_TESTNET_ENABLED_CHAINS:'base-sepolia,mainnet'}});
 assert.equal((await badList.status()).enabled,false);
 assert.equal(router({testnetOnly:false}).enabled,false);
 assert.equal(router({publicReal:false,privatePreview:false}).enabled,false);
});
test('actual route readiness gates exactly allowlisted networks; unavailable route is closed',async()=>{
 const r=router();const status=await r.status();
 assert.equal(status.networks.filter(x=>x.enabled).length,1);
 assert.equal(status.networks.find(x=>x.id==='base-sepolia').readiness.liveBurnMintVerified,false);
 const wrong=router({adapterLoader:async()=>mockAdapter({readiness:async()=>({status:'TESTNET_PREFLIGHT_AVAILABLE',sourceDomain:8})})});
 assert.equal((await wrong.status()).enabled,false);
 await assert.rejects(invoke(wrong,'prepare',{...base,confirmation:'exact-testnet-route'}),{code:'CCTP_UNAVAILABLE'});
});
test('strict input, same origin, explicit confirmation and exact integer conversion',async()=>{
 let prepared;
 const r=router({adapterLoader:async()=>mockAdapter({prepare:async i=>{prepared=i;return mockAdapter().prepare(i);}})});
 await assert.rejects(invoke(r,'prepare',{...base,confirmation:'exact-testnet-route'},{origin:'https://evil.example'}),{code:'CROSS_ORIGIN'});
 await assert.rejects(invoke(r,'prepare',{...base,confirmation:'exact-testnet-route'},{}),{code:'CROSS_ORIGIN'});
 await assert.rejects(invoke(r,'prepare',{...base,confirmation:'yes'}),{code:'CCTP_REVIEW_REQUIRED'});
 await assert.rejects(invoke(r,'prepare',{...base,confirmation:'exact-testnet-route',secret:'should never be accepted'}),{code:'CCTP_INVALID_INPUT'});
 await assert.rejects(invoke(r,'prepare',{...base,network:'mainnet',confirmation:'exact-testnet-route'}),{code:'CCTP_NETWORK'});
 await assert.rejects(invoke(r,'prepare',{...base,amount:'0.0000001',confirmation:'exact-testnet-route'}),{code:'CCTP_AMOUNT'});
 const v=await invoke(r,'prepare',{...base,confirmation:'exact-testnet-route'});
 assert.equal(v.data.review.sourceAmountUnits,'10000');assert.equal(v.data.review.stellarDestinationUnits,'100000');
 assert.equal(prepared.confirmation,'BASE_SEPOLIA_TO_STELLAR_TESTNET_USDC');assert.equal(prepared.maxFeeUnits,'0');
});
test('pending source not a success; exact unsigned mint review hash and receipt binding',async()=>{
 const r=router({receiptVerifier:async(h,i,a,opts)=>({status:'MINT_CONFIRMED',expected:opts.expectedHash})});
 const pending=router({adapterLoader:async()=>mockAdapter({attestation:async()=>({status:'ATTESTATION_PENDING'})})});
 assert.deepEqual((await invoke(pending,'attestation',{...base,transactionHash:hash})).data,{status:'ATTESTATION_PENDING',sourceTxHash:hash});
 const mint=await invoke(r,'mint',{...base,transactionHash:hash,confirmation:'exact-testnet-route'});
 assert.equal(mint.data.status,'MINT_READY_UNSIGNED');
 const parsed=TransactionBuilder.fromXDR(mint.data.transactionXdr,Networks.TESTNET);
 assert.equal(parsed.signatures.length,0);
 assert.equal(Buffer.from(parsed.hash()).toString('hex'),mint.data.transactionHash);
 const receipt=await invoke(r,'receipt',{...base,transactionHash:hash,stellarTransactionHash:mint.data.transactionHash});
 assert.equal(receipt.data.expected,mint.data.transactionHash);
});
test('read-only receipt requires actual exact forwarder transfer and verified source attestation',async()=>{
 const tx=txFor(),txHash=Buffer.from(tx.hash()).toString('hex');
 const i={source,recipient,amount:'0.01',amountUnits:'10000'};
 const event={type:'contract',contract_id:USDC,body:{v0:{topics:[{symbol:'transfer'},{address:FWD},{address:G}],data:{i128:'100000'}}}};
 const server={getNetwork:async()=>({passphrase:Networks.TESTNET}),getTransaction:async()=>({status:'SUCCESS',envelopeXdr:tx.toEnvelope(),ledger:123,events:{contractEventsXdr:[[event]]}})};
 const ok=await verifyCctpStellarReceipt(txHash,i,att,{server,expectedHash:txHash});
 assert.equal(ok.status,'MINT_CONFIRMED');assert.equal(ok.assetContract,USDC);
 await assert.rejects(verifyCctpStellarReceipt(txHash,i,att,{server,expectedHash:'ff'.repeat(32)}),{code:'CCTP_MINT_MISMATCH'});
 const altered={...server,getTransaction:async()=>({...(await server.getTransaction()),events:{contractEventsXdr:[]}})};
 await assert.rejects(verifyCctpStellarReceipt(txHash,i,att,{server:altered}),{code:'CCTP_MINT_MISMATCH'});
 const missing={...server,getTransaction:async()=>({status:'NOT_FOUND'})};
 assert.equal((await verifyCctpStellarReceipt(txHash,i,att,{server:missing})).status,'MINT_PENDING');
 await assert.rejects(verifyCctpStellarReceipt(txHash,i,{...att,message:'0x00'},{server}),{code:'CCTP_MINT_MISMATCH'});
});
test('HTTP route is separate from primary Testnet path, defaults closed',async t=>{
 const s=createRelayServer({env:{TESTNET_ONLY_UI:'1',PUBLIC_REAL_TESTNET:'1'},bridgeAdapterLoader:async()=>{throw Error('must not import disabled adapters');}});
 await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
 t.after(()=>s.close());
 const origin='http://127.0.0.1:'+s.address().port;
 const status=await fetch(origin+'/api/bridge/status');
 assert.equal(status.status,200);assert.equal((await status.json()).enabled,false);
 const result=await fetch(origin+'/api/bridge/prepare',{method:'POST',headers:{'content-type':'application/json','origin':origin},body:JSON.stringify({...base,confirmation:'exact-testnet-route'})});
 assert.equal(result.status,403);
 const primary=await fetch(origin+'/api/status');assert.equal(primary.status,200);assert.equal((await primary.json()).mode,'testnet');
});
