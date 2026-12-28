import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,StrKey} from '@stellar/stellar-sdk';
import {amountUnits,forwardHook,buildBurnCalls,prepareCctpBurn,readCctpAttestation,verifyCctpMessage,CCTP_TESTNET as T} from './real-cctp-testnet.mjs';
const source='0x1234567890123456789012345678901234567890',recipient=Keypair.random().publicKey();
const intent={source,recipient,amount:'1.123456',confirmation:'BASE_SEPOLIA_TO_STELLAR_TESTNET_USDC'};
const hash='0x'+'ab'.repeat(32),word=v=>BigInt(v).toString(16).padStart(64,'0'),fwd=Buffer.from(StrKey.decodeContract(T.stellarForwarder)).toString('hex');
function syntheticMessage(){
 const h=forwardHook(recipient).toString('hex');
 const u32=v=>Number(v).toString(16).padStart(8,'0');
 return '0x'+u32(1)+u32(6)+u32(27)+'ac'.repeat(32)+T.sourceMessenger.slice(2).padStart(64,'0')+Buffer.from(StrKey.decodeContract(T.stellarMinter)).toString('hex')+fwd+u32(2000)+u32(2000)+u32(1)+T.sourceToken.slice(2).padStart(64,'0')+fwd+word(1123456)+source.slice(2).padStart(64,'0')+word(0)+word(0)+word(0)+h;
}
const response=x=>new Response(JSON.stringify(x));
function mock(overrides={}){
 return async (url,opts)=>{
  assert.equal(opts.redirect,'error');
  if(url.includes('/fees/'))return response([{finalityThreshold:2000,minimumFee:overrides.fee??0}]);
  if(url.includes('horizon-testnet'))return response({balances:[{asset_code:'USDC',asset_issuer:T.stellarIssuer,is_authorized:true,limit:'100.0000000',balance:'0.0000000',buying_liabilities:'0.0000000'},{asset_type:'native',balance:'5.0000000'}]});
  if(url.includes('/messages/'))return response({messages:[{status:overrides.irisStatus??'complete',message:overrides.message??syntheticMessage(),attestation:'0x'+'bb'.repeat(65)}]});
  const q=JSON.parse(opts.body);let result;
  if(q.method==='eth_chainId')result=overrides.chain??'0x14a34';
  else if(q.method==='eth_getBalance')result='0x123';
  else if(q.method==='eth_call') result=q.params[0].data.startsWith('0x70a')?'0xffffff':'0x0';
  else if(q.method==='eth_getTransactionByHash')result={hash,from:source,to:T.sourceMessenger,value:'0x0',input:overrides.input??buildBurnCalls(intent).burn.data};
  else if(q.method==='eth_getTransactionReceipt')result={transactionHash:hash,status:overrides.receipt??'0x1'};
  else throw Error('unrecognized call');
  return response({result});
 };
}
test('CCTP exact ABI encodes forwarder in both fields, preserves decimals, exact approval',()=>{
  const {burn,approval}=buildBurnCalls(intent);
  assert.equal(burn.chainId,84532);assert.equal(burn.to,T.sourceMessenger);
  assert.equal(approval.data,'0x095ea7b3'+T.sourceMessenger.slice(2).padStart(64,'0')+word(1123456));
  assert.equal(burn.data.slice(0,10),'0x779b432d');
  assert.equal(burn.data.slice(10+128,10+192),fwd);
  assert.equal(burn.data.slice(10+256,10+320),fwd);
  assert.equal(forwardHook(recipient).readUInt32BE(28),56);
  assert.equal(forwardHook(recipient).subarray(32).toString(),recipient);
  assert.equal(amountUnits('0.000001'),1n);
  assert.throws(()=>amountUnits('1.0000001'));assert.throws(()=>amountUnits('26'));
  assert.throws(()=>forwardHook(T.stellarForwarder));
});
test('preparation requires exact consent, zero live protocol fee, source chain, balance and trustline',async()=>{
  const p=await prepareCctpBurn(intent,{fetchImpl:mock()});
  assert.equal(p.stellarDestinationUnits,'11234560');
  assert.equal(p.protocolFeeUnits,'0');assert.equal(p.gasIncluded,false);
  await assert.rejects(prepareCctpBurn({...intent,confirmation:''},{fetchImpl:mock()}),{code:'CCTP_REVIEW_REQUIRED'});
  await assert.rejects(prepareCctpBurn(intent,{fetchImpl:mock({fee:1})}),{code:'CCTP_FEE_CHANGED'});
  await assert.rejects(prepareCctpBurn(intent,{fetchImpl:mock({chain:'0x2105'})}),{code:'CCTP_WRONG_NETWORK'});
});
test('raw attested message binds stable route, source, amount, contract and final wallet',()=>{
  assert.equal(verifyCctpMessage(syntheticMessage(),intent).stellarDestinationUnits,'11234560');
  assert.throws(()=>verifyCctpMessage(syntheticMessage(),{...intent,recipient:Keypair.random().publicKey()}),{code:'CCTP_MESSAGE_MISMATCH'});
  assert.throws(()=>verifyCctpMessage(syntheticMessage(),{...intent,amount:'1'}),{code:'CCTP_MESSAGE_MISMATCH'});
  const wrong=syntheticMessage().replace(fwd,'aa'.repeat(32));
  assert.throws(()=>verifyCctpMessage(wrong,intent),{code:'CCTP_MESSAGE_MISMATCH'});
});
test('strict successful source transaction and Circle status required; attested is not minted',async()=>{
  assert.equal((await readCctpAttestation(hash,intent,{fetchImpl:mock()})).status,'ATTESTED_NOT_MINTED');
  assert.equal((await readCctpAttestation(hash,intent,{fetchImpl:mock({irisStatus:'pending_confirmations'})})).status,'ATTESTATION_PENDING');
  await assert.rejects(readCctpAttestation(hash,intent,{fetchImpl:mock({input:'0xdead'})}),{code:'CCTP_BURN_MISMATCH'});
  await assert.rejects(readCctpAttestation(hash,intent,{fetchImpl:mock({receipt:'0x0'})}),{code:'CCTP_BURN_MISMATCH'});
});
