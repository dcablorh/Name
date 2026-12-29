import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSuiReceiveTransaction,verifySuiMintEffects,readSuiSponsorReadiness,verifySuiSourceBurn} from './sui-outbound-relay.mjs';
import {SUI_CCTP_TESTNET as T} from './real-cctp-sui.mjs';
import {CCTP_TESTNET as C} from './real-cctp-testnet.mjs';
import {StrKey,Keypair,Networks,Contract,TransactionBuilder,Account,Address,nativeToScVal,xdr} from '@stellar/stellar-sdk';
import {previewReceiveIntent} from '../stellar/outbound-receive.mjs';
const sponsor='0x'+'11'.repeat(32),recipient='0x'+'22'.repeat(32);
const matched={status:'MESSAGE_MATCHED_NOT_MINTED',network:'sui-testnet',destinationAddress:recipient,netAmountUnits:'1000000'};
const gasType='0x'+'0'.repeat(63)+'2::sui::SUI';
const client={
 getChainIdentifier:async()=>({chainIdentifier:T.chainIdentifier}),
 getBalance:async()=>({balance:{coinType:gasType,balance:'2000000000',addressBalance:'2000000000'}}),
 getObject:async({objectId})=>({object:objectId===T.objects.transmitter.objectId?{objectId,type:T.messagePackage+'::state::State',json:{paused:false,local_domain:8}}:{objectId,type:T.messengerPackage+'::state::State',json:{paused:false,remote_token_messengers:{id:'0x'+'33'.repeat(32)}}}}),
 getDynamicField:async()=>({dynamicField:{value:{type:'address',bcs:StrKey.decodeContract(C.stellarMinter)}}})
};
test('funded sponsor cannot activate a route with invalid fee response',async()=>{
 const result=await readSuiSponsorReadiness(sponsor,{client,fetchImpl:async()=>({ok:false,status:400})});
 assert.equal(result.status,'BLOCKED');assert.equal(result.gasReady,true);assert.equal(result.liveMintVerified,false);
});
test('zero fee quote is preflight only; wrong chain and insufficient gas are blocked',async()=>{
 const fetchImpl=async()=>({ok:true,status:200,json:async()=>[{finalityThreshold:2000,minimumFee:0}]});
 assert.equal((await readSuiSponsorReadiness(sponsor,{client,fetchImpl})).status,'PREFLIGHT_ONLY');
 await assert.rejects(readSuiSponsorReadiness(sponsor,{client:{...client,getChainIdentifier:async()=>({chainIdentifier:'other'})},fetchImpl}));
 const bad={...client,getBalance:async()=>({balance:{coinType:gasType,balance:'999',addressBalance:'999'}})};
 assert.equal((await readSuiSponsorReadiness(sponsor,{client:bad,fetchImpl})).status,'BLOCKED');
});
test('mint PTB contains exactly four pinned Move calls and uses sponsor rather than recipient',()=>{
 const b=Buffer.alloc(376);b.writeUInt32BE(1,0);b.writeUInt32BE(27,4);b.writeUInt32BE(8,8);b.writeUInt32BE(2000,140);b.writeUInt32BE(2000,144);
 const tx=buildSuiReceiveTransaction('0x'+b.toString('hex'),'0x'+'ab'.repeat(130),sponsor);
 const d=tx.getData();assert.equal(d.sender,sponsor);assert.equal(d.gasData.owner,sponsor);assert.deepEqual(d.commands.map(c=>c.MoveCall.function),['receive_message','prepare_mint','mint','complete_mint']);
 b.writeUInt32BE(6,8);assert.throws(()=>buildSuiReceiveTransaction('0x'+b.toString('hex'),'0x'+'ab'.repeat(130),sponsor));
});
test('exact native USDC balance delta and confirmed digest are mandatory',()=>{
 const tx={sender:sponsor,status:{success:true},checkpoint:'12345',digest:'abc',balanceChanges:[{coinType:T.usdcType,address:recipient,amount:'1000000'}]};
 assert.equal(verifySuiMintEffects(tx,matched,sponsor,{digest:'abc'}).status,'MINT_VERIFIED');
 assert.equal(verifySuiMintEffects(tx,matched,sponsor,{simulation:true}).destinationReceiptVerified,false);
 for(const v of [{...tx,sender:recipient},{...tx,checkpoint:null},{...tx,balanceChanges:[{coinType:T.usdcType,address:sponsor,amount:'1000000'}]},{...tx,balanceChanges:[{coinType:T.usdcType,address:recipient,amount:'999999'}]},{...tx,balanceChanges:[{coinType:'fake',address:recipient,amount:'1000000'}]}])assert.throws(()=>verifySuiMintEffects(v,matched,sponsor,{digest:'abc'}));
 assert.throws(()=>verifySuiMintEffects(tx,matched,sponsor,{digest:'other'}));
});
test('source receipt is bound to exact Stellar Testnet tx, native SAC, domain, amount and recipient',()=>{
 const key=Keypair.random(),source=key.publicKey();const intent=previewReceiveIntent({network:'sui-testnet',address:recipient,asset:'USDC',amount:'1'});
 const av=v=>new Address(v).toScVal(),bv=v=>xdr.ScVal.scvBytes(Buffer.from(v,'hex')),u=v=>nativeToScVal(v,{type:'u32'}),i=v=>nativeToScVal(BigInt(v),{type:'i128'});
 const tx=new TransactionBuilder(new Account(source,'1'),{fee:'100',networkPassphrase:Networks.TESTNET}).addOperation(new Contract(C.stellarMinter).call('deposit_for_burn_with_hook',av(source),i(intent.sourceAmountUnits),u(8),bv(intent.mintRecipientHex),av('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'),bv('0'.repeat(64)),i(0),u(2000),bv(''))).setTimeout(90).build();const hash=Buffer.from(tx.hash()).toString('hex');
 const receipt={status:'SUCCESS',envelopeXdr:tx.toEnvelope()};assert.equal(verifySuiSourceBurn(receipt,hash,source,intent),true);
 const changed=previewReceiveIntent({network:'sui-testnet',address:sponsor,asset:'USDC',amount:'1'});assert.throws(()=>verifySuiSourceBurn(receipt,hash,source,changed));
 assert.throws(()=>verifySuiSourceBurn(receipt,'0'.repeat(64),source,intent));
});
