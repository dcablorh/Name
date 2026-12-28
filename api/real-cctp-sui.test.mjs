import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,StrKey,Account,Networks,TransactionBuilder,SorobanDataBuilder,xdr} from '@stellar/stellar-sdk';
import {Transaction} from '@mysten/sui/transactions';
import {bcs} from '@mysten/sui/bcs';
import {normalizeSuiAddress} from '@mysten/sui/utils';
import {CCTP_TESTNET,forwardHook} from './real-cctp-testnet.mjs';
import {SUI_CCTP_TESTNET as T,buildSuiBurnTransaction,verifySuiBurnBytes,verifySuiCctpMessage,readSuiCctpRouteReadiness,prepareSuiCctpBurn,readSuiCctpAttestation,prepareSuiCctpMint} from './real-cctp-sui.mjs';
const source='0x'+'11'.repeat(32),recipient=Keypair.random().publicKey();
const intent={source,recipient,amount:'1.234567',amountUnits:'1234567',maxFeeUnits:'0',confirmation:'SUI_TESTNET_TO_STELLAR_TESTNET_USDC'};
const gas=normalizeSuiAddress('0x2')+'::sui::SUI',gasCoin=normalizeSuiAddress('0x2')+'::coin::Coin<'+gas+'>';
const fwd=Buffer.from(StrKey.decodeContract(CCTP_TESTNET.stellarForwarder)),minter=Buffer.from(StrKey.decodeContract(CCTP_TESTNET.stellarMinter));
const reply=x=>new Response(JSON.stringify(x));
function bytesMessage(attested=false){
 const hook=forwardHook(recipient),b=Buffer.alloc(376+hook.length);
 b.writeUInt32BE(1,0);b.writeUInt32BE(8,4);b.writeUInt32BE(27,8);
 if(attested)Buffer.alloc(32,1).copy(b,12);
 Buffer.from(T.sourceMessengerId,'hex').copy(b,44);minter.copy(b,76);fwd.copy(b,108);
 b.writeUInt32BE(2000,140);b.writeUInt32BE(attested?2000:0,144);b.writeUInt32BE(1,148);
 Buffer.from(T.sourceTokenId,'hex').copy(b,152);fwd.copy(b,184);Buffer.from(BigInt(intent.amountUnits).toString(16).padStart(64,'0'),'hex').copy(b,216);
 Buffer.from(source.slice(2),'hex').copy(b,248);hook.copy(b,376);return b;
}
const event=()=>({eventType:T.messagePackage+'::send_message::MessageSent',packageId:T.messengerPackage,module:'deposit_for_burn',sender:source,bcs:bcs.vector(bcs.u8()).serialize([...bytesMessage()]).toBytes()});
function effects(extra={}){
 return {sender:source,status:{success:true},checkpoint:'1',balanceChanges:[{coinType:T.usdcType,address:source,amount:'-1234567'}],events:[event()],...extra};
}
const remote='0x'+'21'.repeat(32);
function mockClient(){
 const types={messenger:T.messengerPackage+'::state::State',handler:T.handlerPackage+'::state::State',transmitter:T.messagePackage+'::state::State',treasury:T.treasuryType,denyList:normalizeSuiAddress('0x2')+'::deny_list::DenyList'};
 return {
  async getChainIdentifier(){return {chainIdentifier:T.chainIdentifier};},
  async getObjects({objectIds}){assert.deepEqual(objectIds,Object.values(T.objects).map(x=>x.objectId));return {objects:Object.entries(T.objects).map(([k,v])=>({objectId:v.objectId,type:types[k],owner:{$kind:'Shared',Shared:{initialSharedVersion:v.initialSharedVersion}},json:{paused:false,local_domain:8,remote_token_messengers:{id:remote}}}))};},
  async getDynamicField({parentId,name}){assert.equal(parentId,remote);assert.equal(bcs.u32().parse(name.bcs),27);return {dynamicField:{value:{type:'address',bcs:minter}}};},
  async getBalance({owner,coinType}){assert.equal(owner,source);return {balance:{coinType,addressBalance:'1000000000',balance:'1000000000'}};},
  async listCoins({owner,coinType}){assert.equal(owner,source);assert.equal(coinType,gas);return {objects:[{type:gasCoin,owner:{$kind:'AddressOwner',AddressOwner:source},balance:'1000000000',objectId:'0x'+'22'.repeat(32),version:'1',digest:'11111111111111111111111111111111'}]};},
  async getReferenceGasPrice(){return {referenceGasPrice:'1000'};},async getCurrentSystemState(){return {systemState:{epoch:'1'}};},
  async simulateTransaction({transaction,checksEnabled,doGasSelection}){assert.equal(checksEnabled,true);assert.equal(doGasSelection,false);verifySuiBurnBytes(transaction,intent);return {$kind:'Transaction',Transaction:effects({checkpoint:null}),gasPaymentMocked:false};}
 };
}
function mockFetch(url,options){
 assert.equal(options.redirect,'error');
 if(url===CCTP_TESTNET.stellarRpc){assert.equal(options.method,'POST');const q=JSON.parse(options.body);return Promise.resolve(reply({result:q.method==='getNetwork'?{passphrase:'Test SDF Network ; September 2015'}:{latestLedger:100,entries:q.params.keys.map(key=>({key,liveUntilLedgerSeq:200}))}}));}
 assert.equal(options.method,'GET');
 if(url===CCTP_TESTNET.iris+'/v2/burn/USDC/fees/8/27')return Promise.resolve(reply([{finalityThreshold:2000,minimumFee:0}]));
 if(url==='https://horizon-testnet.stellar.org/accounts/'+recipient)return Promise.resolve(reply({id:recipient,subentry_count:1,num_sponsoring:0,num_sponsored:0,
  balances:[{asset_type:'native',balance:'20.0000000',selling_liabilities:'0.0000000'},{asset_code:'USDC',asset_issuer:CCTP_TESTNET.stellarIssuer,is_authorized:true,limit:'100.0000000',balance:'2.0000000',buying_liabilities:'0.0000000'}]}));
 if(url==='https://horizon-testnet.stellar.org/ledgers?order=desc&limit=1')return Promise.resolve(reply({_embedded:{records:[{base_reserve_in_stroops:5000000}]}}));
 if(url.startsWith(CCTP_TESTNET.iris+'/v2/messages/8?transactionHash='))return Promise.resolve(reply({messages:[{status:'complete',message:'0x'+bytesMessage(true).toString('hex'),attestation:'0x'+'ff'.repeat(65)}]}));
 throw Error('unexpected destination');
}
test('Sui exact unsigned PTB has canonical V2 package, fixed forwarder and exact source digest; SDK BCS roundtrip',async()=>{
 const client=mockClient(),ready=await readSuiCctpRouteReadiness({client,fetchImpl:mockFetch});assert.equal(ready.status,'TESTNET_PREFLIGHT_AVAILABLE');
 const p=await prepareSuiCctpBurn(intent,{client,fetchImpl:mockFetch});
 assert.equal(p.sourceNetwork,'sui:testnet');assert.equal(p.stellarDestinationUnits,'12345670');assert.equal(p.sourceAmountUnits,'1234567');
 const bytes=Buffer.from(p.transactionBytes,'base64');assert.equal(verifySuiBurnBytes(bytes,intent),p.sourceTxHash);
 const data=Transaction.from(bytes).getData();assert.equal(data.commands.length,4);assert.equal(data.gasData.owner,source);
 assert.equal(data.commands[1].MoveCall.package,T.messengerPackage);
 assert.equal(data.commands[3].MoveCall.function,'complete_burn');
 assert.throws(()=>verifySuiBurnBytes(bytes,{...intent,recipient:Keypair.random().publicKey()}),{code:'CCTP_BURN_MISMATCH'});
 assert.throws(()=>verifySuiBurnBytes(bytes,{...intent,amount:'2',amountUnits:'2000000'}),{code:'CCTP_BURN_MISMATCH'});
 const modified=Transaction.from(bytes);modified.setGasOwner('0x'+'33'.repeat(32));
 assert.throws(()=>verifySuiBurnBytes(new Uint8Array(),intent),{code:'CCTP_BURN_MISMATCH'});
 assert.throws(()=>buildSuiBurnTransaction({...intent,confirmation:'WRONG'}),{code:'CCTP_REVIEW_REQUIRED'});
});
test('Sui read requires successful exact source BCS+event and Circle message; tampered amount/caller/token/nonce rejected',async()=>{
 const client=mockClient(),p=await prepareSuiCctpBurn(intent,{client,fetchImpl:mockFetch}),bytes=Buffer.from(p.transactionBytes,'base64');
 client.getTransaction=async({digest})=>({$kind:'Transaction',Transaction:effects({digest,bcs:bytes})});
 const attested=await readSuiCctpAttestation(p.sourceTxHash,{...intent,expectedSourceTxHash:p.sourceTxHash},{client,fetchImpl:mockFetch});
 assert.equal(attested.status,'ATTESTED_NOT_MINTED');assert.equal(attested.sourceTxHash,p.sourceTxHash);assert.equal(attested.stellarDestinationUnits,'12345670');
 for(const off of [8,44,76,108,152,184,216,248,280,312,344,376]){
  const b=bytesMessage(true);b[off]^=1;assert.throws(()=>verifySuiCctpMessage('0x'+b.toString('hex'),intent),{code:'CCTP_MESSAGE_MISMATCH'});
 }
 client.getTransaction=async({digest})=>({$kind:'Transaction',Transaction:effects({digest,bcs:bytes,events:[]})});
 await assert.rejects(readSuiCctpAttestation(p.sourceTxHash,intent,{client,fetchImpl:mockFetch}),{code:'CCTP_BURN_MISMATCH'});
});
test('Sui route refuses wrong network, changed fee, insufficient address balance, mocked gas and insufficient Stellar trustline',async()=>{
 let c=mockClient();c.getChainIdentifier=async()=>({chainIdentifier:'mainnet'});
 await assert.rejects(readSuiCctpRouteReadiness({client:c,fetchImpl:mockFetch}),{code:'CCTP_WRONG_NETWORK'});
 c=mockClient();await assert.rejects(readSuiCctpRouteReadiness({client:c,fetchImpl:(url,opts)=>url.includes('/fees/')?Promise.resolve(reply([{finalityThreshold:2000,minimumFee:1}])):mockFetch(url,opts)}),{code:'CCTP_FEE_CHANGED'});
 c=mockClient();c.getBalance=async({coinType})=>({balance:{coinType,addressBalance:'0',balance:'1000000000'}});
 await assert.rejects(prepareSuiCctpBurn(intent,{client:c,fetchImpl:mockFetch}),{code:'CCTP_FUNDS_REQUIRED'});
 c=mockClient();c.simulateTransaction=async()=>({$kind:'Transaction',Transaction:effects(),gasPaymentMocked:true});
 await assert.rejects(prepareSuiCctpBurn(intent,{client:c,fetchImpl:mockFetch}),{code:'CCTP_BURN_NOT_READY'});
 await assert.rejects(prepareSuiCctpBurn(intent,{client:mockClient(),fetchImpl:(url,opts)=>url.includes('/accounts/')?Promise.resolve(reply({id:recipient,balances:[]})):mockFetch(url,opts)}),{code:'CCTP_TRUSTLINE_REQUIRED'});
});

test('Stellar mint prepare uses actual SDK unsigned XDR and validates simulation/network',async()=>{
 const client=mockClient(),p=await prepareSuiCctpBurn(intent,{client,fetchImpl:mockFetch}),bytes=Buffer.from(p.transactionBytes,'base64');
 client.getTransaction=async({digest})=>({$kind:'Transaction',Transaction:effects({digest,bcs:bytes})});
 let simulated=0;
 const server={getNetwork:async()=>({passphrase:Networks.TESTNET}),getAccount:async address=>new Account(address,'1'),
  simulateTransaction:async tx=>{simulated++;assert.equal(tx.source,recipient);assert.equal(tx.networkPassphrase,Networks.TESTNET);return {_parsed:true,transactionData:new SorobanDataBuilder().setResourceFee('1000'),minResourceFee:'1000',result:{auth:[],retval:xdr.ScVal.scvVoid()}};}};
 const minted=await prepareSuiCctpMint(p.sourceTxHash,intent,{client,fetchImpl:mockFetch,server});
 assert.equal(minted.status,'MINT_READY_UNSIGNED');assert.equal(simulated,1);
 const tx=TransactionBuilder.fromXDR(minted.transactionXdr,Networks.TESTNET);
 assert.equal(tx.source,recipient);assert.equal(tx.signatures.length,0);assert.equal(tx.operations.length,1);
 server.getNetwork=async()=>({passphrase:Networks.PUBLIC});
 await assert.rejects(prepareSuiCctpMint(p.sourceTxHash,intent,{client,fetchImpl:mockFetch,server}),{code:'CCTP_MINT_NOT_READY'});
});
