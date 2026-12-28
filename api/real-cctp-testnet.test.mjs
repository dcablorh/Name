import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,StrKey} from '@stellar/stellar-sdk';
import {amountUnits,forwardHook,buildBurnCalls,prepareCctpBurn,readCctpAttestation,verifyCctpMessage,readCctpRouteReadiness,CCTP_EVM_ROUTES,CCTP_TESTNET as T} from './real-cctp-testnet.mjs';
const source='0x1234567890123456789012345678901234567890',recipient=Keypair.random().publicKey();
const intent={source,recipient,amount:'1.123456',confirmation:'BASE_SEPOLIA_TO_STELLAR_TESTNET_USDC'};
const hash='0x'+'ab'.repeat(32),word=v=>BigInt(v).toString(16).padStart(64,'0'),fwd=Buffer.from(StrKey.decodeContract(T.stellarForwarder)).toString('hex');
function syntheticMessage(sourceChain='base-sepolia'){
 const r=CCTP_EVM_ROUTES[sourceChain];
 const h=forwardHook(recipient).toString('hex');
 const u32=v=>Number(v).toString(16).padStart(8,'0');
 return '0x'+u32(1)+u32(r.sourceDomain)+u32(27)+'ac'.repeat(32)+T.sourceMessenger.slice(2).padStart(64,'0')+Buffer.from(StrKey.decodeContract(T.stellarMinter)).toString('hex')+fwd+u32(2000)+u32(2000)+u32(1)+r.sourceToken.slice(2).padStart(64,'0')+fwd+word(1123456)+source.slice(2).padStart(64,'0')+word(0)+word(0)+word(0)+h;
}
const response=x=>new Response(JSON.stringify(x));
function mock(overrides={}){
 return async (url,opts)=>{
  assert.equal(opts.redirect,'error');
  if(url.includes('/fees/'))return response([{finalityThreshold:2000,minimumFee:overrides.fee??0}]);
  if(url.includes('horizon-testnet'))return response({balances:[{asset_code:'USDC',asset_issuer:T.stellarIssuer,is_authorized:true,limit:'100.0000000',balance:'0.0000000',buying_liabilities:'0.0000000'},{asset_type:'native',balance:'5.0000000'}]});
  if(url.includes('/messages/'))return response({messages:[{status:overrides.irisStatus??'complete',message:overrides.message??syntheticMessage(),attestation:'0x'+'bb'.repeat(65)}]});
  const q=JSON.parse(opts.body);let result;
  if(q.method==='getNetwork')result={passphrase:overrides.stellarNetwork??'Test SDF Network ; September 2015'};
  else if(q.method==='getLedgerEntries')result={latestLedger:100,entries:overrides.stellarMissing?[]:q.params.keys.map(key=>({key,liveUntilLedgerSeq:200}))};
  else if(q.method==='eth_chainId')result=overrides.chain??(url.includes('monad')?'0x279f':'0x14a34');
  else if(q.method==='eth_getCode')result=overrides.code??'0x1234';
  else if(q.method==='eth_getBalance')result='0x123';
  else if(q.method==='eth_call') result=q.params[0].data==='0x313ce567'?'0x06':q.params[0].data.startsWith('0x70a')?'0xffffff':'0x0';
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

test('Monad uses official chain and domain; refuses any mainnet or mismatched asset and raw attestation',async()=>{
  const m={...intent,sourceChain:'monad-testnet',confirmation:'MONAD_TESTNET_TO_STELLAR_TESTNET_USDC'};
  const r=CCTP_EVM_ROUTES['monad-testnet'];
  const calls=buildBurnCalls(m);
  assert.equal(calls.burn.chainId,10143);assert.equal(calls.approval.to,r.sourceToken);
  const p=await prepareCctpBurn(m,{fetchImpl:mock()});assert.equal(p.sourceChain,'monad-testnet');
  assert.equal(verifyCctpMessage(syntheticMessage('monad-testnet'),m).stellarDestinationUnits,'11234560');
  assert.throws(()=>verifyCctpMessage(syntheticMessage(),m),{code:'CCTP_MESSAGE_MISMATCH'});
  assert.throws(()=>buildBurnCalls({...m,sourceChain:'monad-mainnet'}),{code:'CCTP_UNSUPPORTED_ROUTE'});
  await assert.rejects(prepareCctpBurn(m,{fetchImpl:mock({chain:'0x8f'})}),{code:'CCTP_WRONG_NETWORK'});
  await assert.rejects(prepareCctpBurn({...m,confirmation:intent.confirmation},{fetchImpl:mock()}),{code:'CCTP_REVIEW_REQUIRED'});
  assert.equal((await readCctpAttestation(hash,m,{fetchImpl:mock({input:calls.burn.data,message:syntheticMessage('monad-testnet')})})).status,'ATTESTED_NOT_MINTED');
});
test('public route readiness checks deployed token/messenger and six-decimal USDC; not funded status',async()=>{
  for(const c of ['base-sepolia','monad-testnet']){
    const r=await readCctpRouteReadiness(c,{fetchImpl:mock()});
    assert.equal(r.status,'TESTNET_PREFLIGHT_AVAILABLE');assert.equal(r.liveBurnMintVerified,false);
    assert.equal(r.sourceDomain,CCTP_EVM_ROUTES[c].sourceDomain);
    await assert.rejects(readCctpRouteReadiness(c,{fetchImpl:mock({code:'0x'})}),{code:'CCTP_CONTRACT_UNAVAILABLE'});
    await assert.rejects(readCctpRouteReadiness(c,{fetchImpl:mock({stellarMissing:true})}),{code:'CCTP_STELLAR_UNAVAILABLE'});
    await assert.rejects(readCctpRouteReadiness(c,{fetchImpl:mock({stellarNetwork:'Public Global Stellar Network ; September 2015'})}),{code:'CCTP_STELLAR_UNAVAILABLE'});
  }
  await assert.rejects(readCctpRouteReadiness('base-mainnet',{fetchImpl:mock()}),{code:'CCTP_UNSUPPORTED_ROUTE'});
});
