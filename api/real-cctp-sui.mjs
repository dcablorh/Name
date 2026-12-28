/** Isolated Sui Testnet SIP-58 native USDC -> Stellar Testnet CCTP V2 Standard candidate.
 * Read-only preflight / unsigned wallet transactions only. Never signs or submits.
 */
import {Transaction,TransactionDataBuilder} from '@mysten/sui/transactions';
import {SuiGrpcClient} from '@mysten/sui/grpc';
import {bcs} from '@mysten/sui/bcs';
import {isValidTransactionDigest,normalizeSuiAddress} from '@mysten/sui/utils';
import {StrKey,Contract,Networks,TransactionBuilder,rpc,xdr} from '@stellar/stellar-sdk';
import {isDeepStrictEqual} from 'node:util';
import {ApiError} from './identity.mjs';
import {CCTP_TESTNET,amountUnits,forwardHook,readStellarCctpReadiness} from './real-cctp-testnet.mjs';

export const SUI_CCTP_TESTNET=Object.freeze({
  sourceDomain:8,destinationDomain:27,network:'sui:testnet',
  grpc:'https://fullnode.testnet.sui.io:443',
  chainIdentifier:'69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD',
  messagePackage:'0xe9678cd42a81886e18e21361088071f275105636a4d3751e1d7f255211f73bbe',
  messengerPackage:'0x267d3c0cb776eace2840f27e4d33da9c6d952f9749403f1fe6579f4962ed3c64',
  handlerPackage:'0xbe8479044396a45e07de2c7f14789c35b8338406eebc53b2527da56839a91561',
  usdcType:'0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
  treasuryType:'0x346e3233f61eb0055713417bfaddda7dc3bf26816faad1f7606994a368b92917::treasury::Treasury<0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC>',
  // Verified from the actual V2 MessageSent event on Sui Testnet. These are
  // CCTP bytes32 authenticator/token identifiers, NOT Move package pointers.
  sourceMessengerId:'e3e567f5d3598022563be19ee9da09b6c7190400ce48e6155a872e569f9e7a51',
  sourceTokenId:'ba0aeb4444ae728084b1536f72ce7f6424c5e59a1d63b7c3af70e9bff3ed3823',
  objects:Object.freeze({
    messenger:Object.freeze({objectId:'0x72cb55cd14d01e6361386d6ea93eecda9fa1efc3c202b8dd69c1e4683e4c0ca0',initialSharedVersion:'1016313039',mutable:false}),
    handler:Object.freeze({objectId:'0xfbd9c0517c4f0e1817445ee2be598806e3c392a465d7e3d773d1055f3f0eed32',initialSharedVersion:'1016313040',mutable:false}),
    transmitter:Object.freeze({objectId:'0xfee3a2b47f9ef2de2405fc63d79194307945f8ea768815cfc46083bc20fbe6ed',initialSharedVersion:'1016313036',mutable:false}),
    treasury:Object.freeze({objectId:'0x7170137d4a6431bf83351ac025baf462909bffe2877d87716374fb42b9629ebe',initialSharedVersion:'68036267',mutable:true}),
    denyList:Object.freeze({objectId:normalizeSuiAddress('0x403'),initialSharedVersion:'22257037',mutable:false})
  })
});
const T=SUI_CCTP_TESTNET, ST=CCTP_TESTNET;
const GAS_TYPE=normalizeSuiAddress('0x2')+'::sui::SUI', GAS_COIN_TYPE=normalizeSuiAddress('0x2')+'::coin::Coin<'+GAS_TYPE+'>', MAX_GAS=100_000_000n;
const fwd=Buffer.from(StrKey.decodeContract(ST.stellarForwarder)).toString('hex'),minter=Buffer.from(StrKey.decodeContract(ST.stellarMinter)).toString('hex');
const fail=(status,code,message)=>{throw new ApiError(status,code,message)};
const signal=()=>AbortSignal.timeout(12000);
const clientDefault=()=>new SuiGrpcClient({network:'testnet',baseUrl:T.grpc});
const hexWord=n=>BigInt(n).toString(16).padStart(64,'0');
const digits=s=>typeof s==='string'&&/^\d{1,30}$/.test(s)?BigInt(s):null;
function address(s){if(typeof s!=='string'||!/^0x[a-fA-F0-9]{64}$/.test(s)||/^0x0{64}$/i.test(s))fail(400,'CCTP_WALLET','A nonzero 32-byte Sui Testnet wallet address is required.');return s.toLowerCase();}
function stellar(s){if(typeof s!=='string'||!StrKey.isValidEd25519PublicKey(s))fail(400,'CCTP_WALLET','A Stellar Testnet G-address is required.');return s;}
function digest(s){if(typeof s!=='string'||s.length>50||!isValidTransactionDigest(s))fail(400,'CCTP_HASH','Enter a Sui transaction digest (base58).');return s;}
function validate(intent){
  if(intent.confirmation!=='SUI_TESTNET_TO_STELLAR_TESTNET_USDC')fail(400,'CCTP_REVIEW_REQUIRED','Confirm the exact Sui Testnet to Stellar Testnet route.');
  const source=address(intent.source),recipient=stellar(intent.recipient),n=amountUnits(intent.amount);
  if(intent.amountUnits!==undefined&&String(n)!==intent.amountUnits||intent.maxFeeUnits!==undefined&&intent.maxFeeUnits!=='0')fail(400,'CCTP_AMOUNT','Review exact token units and zero protocol fee.');
  return {source,recipient,n};
}
async function fetchJson(url,fetchImpl,{allow404=false}={}){
  try{
    const r=await fetchImpl(url,{method:'GET',redirect:'error',signal:signal()});
    if(allow404&&r.status===404)return null;
    if(!r.ok)throw Error('http');
    const raw=await r.text();if(Buffer.byteLength(raw)>256*1024)throw Error('size');return JSON.parse(raw);
  }catch{fail(503,'CCTP_UNAVAILABLE','Testnet bridge data is unavailable. Do not start a transfer.');}
}
async function safeRpc(f){
  try{return await f();}catch(e){if(e instanceof ApiError)throw e;fail(503,'CCTP_UNAVAILABLE','Sui Testnet RPC could not verify the requested data.');}
}
async function chainCheck(client){
  const c=await safeRpc(()=>client.getChainIdentifier({signal:signal()}));
  if(c?.chainIdentifier!==T.chainIdentifier)fail(503,'CCTP_WRONG_NETWORK','The fixed Sui Testnet chain identifier could not be verified.');
}
async function readFee(fetchImpl){
  const fees=await fetchJson(ST.iris+'/v2/burn/USDC/fees/8/27',fetchImpl);
  const standard=Array.isArray(fees)?fees.filter(x=>x.finalityThreshold===2000):[];
  if(standard.length!==1||standard[0].minimumFee!==0)fail(409,'CCTP_FEE_CHANGED','Only the verified zero-protocol-fee Standard route is supported.');
  return {minimumFee:0,finalityThreshold:2000};
}
async function sourceContracts(client){
  await chainCheck(client);
  const ids=Object.values(T.objects).map(x=>x.objectId);
  const {objects}=await safeRpc(()=>client.getObjects({objectIds:ids,include:{json:true},signal:signal()}));
  if(!Array.isArray(objects)||objects.length!==ids.length)fail(503,'CCTP_UNAVAILABLE','Sui CCTP state objects unavailable.');
  const byId=new Map(objects.map(x=>[x?.objectId,x]));
  const types={messenger:T.messengerPackage+'::state::State',handler:T.handlerPackage+'::state::State',transmitter:T.messagePackage+'::state::State',
    treasury:T.treasuryType,denyList:normalizeSuiAddress('0x2')+'::deny_list::DenyList'};
  for(const [k,v] of Object.entries(T.objects)){
    const o=byId.get(v.objectId);
    if(!o||o.type!==types[k]||o.owner?.$kind!=='Shared'||String(o.owner.Shared.initialSharedVersion)!==v.initialSharedVersion)
      fail(503,'CCTP_UNAVAILABLE','Sui CCTP configured objects could not be verified.');
  }
  const m=byId.get(T.objects.messenger.objectId)?.json, mt=byId.get(T.objects.transmitter.objectId)?.json;
  if(m?.paused!==false||mt?.paused!==false||Number(mt?.local_domain)!==8||typeof m?.remote_token_messengers?.id!=='string')
    fail(503,'CCTP_UNAVAILABLE','Sui CCTP source messaging state is unavailable or paused.');
  const remote=await safeRpc(()=>client.getDynamicField({parentId:m.remote_token_messengers.id,name:{type:'u32',bcs:bcs.u32().serialize(27).toBytes()},signal:signal()}));
  if(remote?.dynamicField?.value?.type!=='address'||Buffer.from(remote.dynamicField.value.bcs??[]).toString('hex')!==minter)
    fail(503,'CCTP_WRONG_NETWORK','Sui CCTP remote Stellar Testnet messenger mapping does not match the fixed destination.');
}
export async function readSuiCctpRouteReadiness({fetchImpl=fetch,client=clientDefault()}={}){
  const [,fee,destination]=await Promise.all([sourceContracts(client),readFee(fetchImpl),readStellarCctpReadiness({fetchImpl})]);
  return {status:'TESTNET_PREFLIGHT_AVAILABLE',sourceDomain:8,destinationDomain:27,sourceNetwork:T.network,
    sourceChain:'sui-testnet',sourceToken:T.usdcType,sourceMessenger:T.messengerPackage,gasSymbol:'SUI',asset:'test USDC',destination,protocolFee:0,protocolFeeUnits:'0',gasIncluded:false,liveBurnMintVerified:false,finalityThreshold:fee.finalityThreshold,sourceVerified:true};
}
async function trustlineCheck(w,n,fetchImpl){
  const wallet=stellar(w),a=await fetchJson('https://horizon-testnet.stellar.org/accounts/'+wallet,fetchImpl);
  const ledger=await fetchJson('https://horizon-testnet.stellar.org/ledgers?order=desc&limit=1',fetchImpl);
  const b=a?.balances?.find(x=>x.asset_code==='USDC'&&x.asset_issuer===ST.stellarIssuer);
  const stroops=s=>typeof s==='string'&&/^\d+\.\d{7}$/.test(s)?BigInt(s.replace('.','')):null;
  if(a?.id!==wallet||!b||b.is_authorized!==true||[b.limit,b.balance,b.buying_liabilities].some(s=>stroops(s)===null)||
      stroops(b.limit)-stroops(b.balance)-stroops(b.buying_liabilities)<n*10n)fail(409,'CCTP_TRUSTLINE_REQUIRED','Destination needs sufficient authorized native test USDC trustline capacity.');
  const x=a.balances.find(b=>b.asset_type==='native'),baseReserve=Number(ledger?._embedded?.records?.[0]?.base_reserve_in_stroops);
  const tally=[a.subentry_count,a.num_sponsoring,a.num_sponsored];
  if(!x||[x.balance,x.selling_liabilities].some(s=>stroops(s)===null)||!Number.isSafeInteger(baseReserve)||baseReserve<=0||
    tally.some(s=>!Number.isSafeInteger(s)||s<0)||2+tally[0]+tally[1]-tally[2]<0||
    stroops(x.balance)-stroops(x.selling_liabilities)-BigInt(2+tally[0]+tally[1]-tally[2])*BigInt(baseReserve)<10_000_000n)
      fail(409,'CCTP_STELLAR_GAS','Destination needs enough spendable Testnet XLM for the bounded mint fee after reserves.');
}
export function buildSuiBurnTransaction(intent){
  const {source,recipient,n}=validate(intent),tx=new Transaction();tx.setSender(source);
  // Scope intentionally SIP-58 address balance only; no arbitrary coin object merging.
  const [coin]=tx.moveCall({target:'0x2::coin::redeem_funds',typeArguments:[T.usdcType],arguments:[tx.withdrawal({amount:n,type:T.usdcType})]});
  const shared=k=>tx.sharedObjectRef(T.objects[k]);
  const [ticket,returned]=tx.moveCall({target:T.messengerPackage+'::deposit_for_burn::deposit_for_burn',typeArguments:[T.usdcType],
    arguments:[coin,tx.pure.u32(27),tx.pure.address('0x'+fwd),tx.pure.address('0x'+fwd),tx.pure.u256(0),tx.pure.u32(2000),tx.pure.vector('u8',[...forwardHook(recipient)]),shared('messenger')]});
  const [completion]=tx.moveCall({target:T.handlerPackage+'::handler::burn',arguments:[shared('handler'),ticket,returned,shared('denyList'),shared('treasury')]});
  tx.moveCall({target:T.messengerPackage+'::deposit_for_burn::complete_burn',
    typeArguments:[T.usdcType,T.handlerPackage+'::handler::Auth'],arguments:[completion,shared('messenger'),shared('transmitter')]});
  return tx;
}
// BCS-decoded transaction must match the exact deterministic PTB; only gas
// references and expiry come from real network state, not caller inputs.
function cleanCommand(value){
  if(Array.isArray(value))return value.map(cleanCommand);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>k!=='type').map(([k,v])=>[k,cleanCommand(v)]));
  return value;
}
export function verifySuiBurnBytes(bytes,intent){
  try{
    if(!(bytes instanceof Uint8Array)||bytes.length>32000)throw Error('bytes');
    const actual=Transaction.from(bytes).getData(),expected=buildSuiBurnTransaction(intent).getData();
    if(actual.sender!==expected.sender||actual.gasData.owner!==expected.sender||!isDeepStrictEqual(cleanCommand(actual.inputs),cleanCommand(expected.inputs))||
      !isDeepStrictEqual(cleanCommand(actual.commands),cleanCommand(expected.commands))||
      !digits(actual.gasData.budget)||digits(actual.gasData.budget)>MAX_GAS||!digits(actual.gasData.price)||
      !Array.isArray(actual.gasData.payment)||actual.gasData.payment.length<1||actual.gasData.payment.length>16||
      !actual.expiration||actual.expiration.$kind!=='Epoch'||!Number.isSafeInteger(actual.expiration.Epoch)||actual.expiration.Epoch<0)throw Error('PTB mismatch');
    return TransactionDataBuilder.getDigestFromBytes(bytes);
  }catch(e){if(e instanceof ApiError)throw e;fail(409,'CCTP_BURN_MISMATCH','Sui transaction is not the exact reviewed burn structure.');}
}
export async function prepareSuiCctpBurn(intent,{fetchImpl=fetch,client=clientDefault(),now=Date.now}={}){
  const {source,recipient,n}=validate(intent);
  await Promise.all([readSuiCctpRouteReadiness({fetchImpl,client}),trustlineCheck(recipient,n,fetchImpl)]);
  const [balance,gas,coins,price,state]=await safeRpc(()=>Promise.all([
    client.getBalance({owner:source,coinType:T.usdcType,signal:signal()}),client.getBalance({owner:source,coinType:GAS_TYPE,signal:signal()}),
    client.listCoins({owner:source,coinType:GAS_TYPE,limit:16,signal:signal()}),client.getReferenceGasPrice({signal:signal()}),client.getCurrentSystemState({signal:signal()})]));
  if(balance?.balance?.coinType!==T.usdcType||digits(balance.balance.addressBalance)===null||digits(balance.balance.addressBalance)<n)
    fail(409,'CCTP_FUNDS_REQUIRED','Source needs sufficient native test USDC in its SIP-58 address balance (not wrapped USDC or coin objects).');
  if(!gas?.balance||digits(gas.balance.balance)===null||digits(gas.balance.balance)<MAX_GAS)fail(409,'CCTP_FUNDS_REQUIRED','Source requires Testnet SUI for the bounded gas budget.');
  const gasCoins=coins?.objects;
  if(!Array.isArray(gasCoins)||!gasCoins.length)fail(409,'CCTP_FUNDS_REQUIRED','Source needs a Testnet SUI gas coin object.');
  let total=0n;const refs=[];
  for(const coin of gasCoins){
    if(coin.type!==GAS_COIN_TYPE||coin.owner?.$kind!=='AddressOwner'||coin.owner.AddressOwner!==source||!digits(coin.balance)||!digits(coin.version)||typeof coin.objectId!=='string'||typeof coin.digest!=='string')continue;
    refs.push({objectId:coin.objectId,version:coin.version,digest:coin.digest});total+=digits(coin.balance);if(total>=MAX_GAS)break;
  }
  if(total<MAX_GAS)fail(409,'CCTP_FUNDS_REQUIRED','Available Testnet SUI gas coin capacity is insufficient.');
  const gasPrice=digits(price?.referenceGasPrice),epoch=digits(state?.systemState?.epoch);
  if(!gasPrice||epoch===null||epoch>BigInt(Number.MAX_SAFE_INTEGER)||gasPrice>MAX_GAS)fail(503,'CCTP_UNAVAILABLE','Sui current epoch or gas price unavailable.');
  const tx=buildSuiBurnTransaction(intent);tx.setGasOwner(source);tx.setGasPrice(gasPrice);tx.setGasBudget(MAX_GAS);tx.setGasPayment(refs);tx.setExpiration({Epoch:Number(epoch)});
  const bytes=await safeRpc(()=>tx.build());const sourceTxHash=verifySuiBurnBytes(bytes,intent);
  const sim=await safeRpc(()=>client.simulateTransaction({transaction:bytes,checksEnabled:true,doGasSelection:false,include:{balanceChanges:true,events:true},signal:signal()}));
  if(sim?.$kind!=='Transaction'||sim.Transaction.status?.success!==true||sim.gasPaymentMocked!==false)
    fail(409,'CCTP_BURN_NOT_READY','Exact unsigned Sui burn failed real-gas simulation. Do not sign or submit.');
  verifySourceEffects(sim.Transaction,intent,{simulation:true});
  return {mode:'testnet-wallet-bridge-candidate',sourceChain:'sui-testnet',sourceNetwork:T.network,source,recipient,amount:intent.amount,
    sourceAmountUnits:String(n),stellarDestinationUnits:String(n*10n),protocolFeeUnits:'0',gasIncluded:false,gasBudgetMist:String(MAX_GAS),
    expiresAt:now()+60_000,sourceTxHash,transactionBytes:Buffer.from(bytes).toString('base64'),
    note:'Review and sign exact unsigned Sui Testnet BCS in your own wallet. Only SIP-58 USDC balances are supported. The recipient separately signs a Stellar Testnet mint.'};
}
function raw(value,max){if(typeof value!=='string'||!/^0x(?:[0-9a-f]{2})+$/i.test(value)||value.length>max*2+2)fail(502,'CCTP_ATTESTATION_INVALID','Invalid Circle message/attestation bytes.');return Buffer.from(value.slice(2),'hex');}
function verifyMessage(b,intent,{attested}){
  const {source,recipient,n}=validate(intent),h=forwardHook(recipient),field=(a,z)=>b.subarray(a,z).toString('hex');
  if(b.length!==376+h.length||b.readUInt32BE(0)!==1||b.readUInt32BE(4)!==8||b.readUInt32BE(8)!==27||
    (attested?/^0+$/.test(field(12,44)):!/^0+$/.test(field(12,44)))||
    field(44,76)!==T.sourceMessengerId||field(76,108)!==minter||field(108,140)!==fwd||
    b.readUInt32BE(140)!==2000||(attested?b.readUInt32BE(144)<2000:b.readUInt32BE(144)!==0)||b.readUInt32BE(148)!==1||
    field(152,184)!==T.sourceTokenId||field(184,216)!==fwd||field(216,248)!==hexWord(n)||field(248,280)!==source.slice(2)||
    field(280,312)!==hexWord(0)||field(312,344)!==hexWord(0)||field(344,376)!==hexWord(0)||!b.subarray(376).equals(h))
       fail(409,'CCTP_MESSAGE_MISMATCH','CCTP message does not match the exact Sui Testnet reviewed route.');
  return {nonce:'0x'+field(12,44),stellarDestinationUnits:String(n*10n)};
}
export function verifySuiCctpMessage(message,intent){return verifyMessage(raw(message,1024),intent,{attested:true});}
function verifySourceEffects(tx,intent,{simulation=false}={}){
  const {source,n}=validate(intent);
  if(!tx||tx.sender!==source||tx.status?.success!==true||(!simulation&&digits(tx.checkpoint)===null))fail(409,'CCTP_BURN_MISMATCH','Sui burn effects do not match the confirmed source.');
  const changes=tx.balanceChanges?.filter(x=>x.coinType===T.usdcType);
  if(!changes||changes.length!==1||changes[0].address!==source||changes[0].amount!==String(-n))fail(409,'CCTP_BURN_MISMATCH','Sui native USDC burn debit does not match the exact amount.');
  const sent=tx.events?.filter(e=>e.eventType===T.messagePackage+'::send_message::MessageSent'&&e.packageId===T.messengerPackage&&e.module==='deposit_for_burn'&&e.sender===source);
  if(sent?.length!==1)fail(409,'CCTP_BURN_MISMATCH','Expected exactly one official CCTP source message event.');
  try{
    const message=Buffer.from(bcs.vector(bcs.u8()).parse(sent[0].bcs));
    if(!Buffer.from(bcs.vector(bcs.u8()).serialize([...message]).toBytes()).equals(Buffer.from(sent[0].bcs)))throw Error('BCS');
    verifyMessage(message,intent,{attested:false});return message;
  }catch(e){if(e instanceof ApiError)throw e;fail(409,'CCTP_BURN_MISMATCH','Malformed official CCTP source event.');}
}
export async function readSuiCctpAttestation(txHash,intent,{fetchImpl=fetch,client=clientDefault()}={}){
  validate(intent);const txh=digest(txHash);
  if(intent.expectedSourceTxHash&&txh!==intent.expectedSourceTxHash)fail(409,'CCTP_BURN_MISMATCH','Sui digest does not match the previously reviewed unsigned transaction.');
  await chainCheck(client);let result;
  try{result=await client.getTransaction({digest:txh,include:{bcs:true,balanceChanges:true,events:true},signal:signal()});}
  catch(e){if(e?.reason==='notFound')return {status:'SOURCE_PENDING'};fail(503,'CCTP_UNAVAILABLE','Sui transaction data unavailable.');}
  if(result?.$kind!=='Transaction'||result.Transaction.digest!==txh||verifySuiBurnBytes(result.Transaction.bcs,intent)!==txh)fail(409,'CCTP_BURN_MISMATCH','Source transaction does not match reviewed Sui burn.');
  if(result.Transaction.checkpoint===null)return {status:'SOURCE_PENDING'};
  const sourceMessage=verifySourceEffects(result.Transaction,intent);
  const iris=await fetchJson(ST.iris+'/v2/messages/8?transactionHash='+encodeURIComponent(txh),fetchImpl,{allow404:true});
  if(!iris||Array.isArray(iris.messages)&&!iris.messages.length)return {status:'ATTESTATION_PENDING'};
  if(!Array.isArray(iris.messages)||iris.messages.length!==1)fail(409,'CCTP_ATTESTATION_INVALID','Expected exactly one attested burn message.');
  const m=iris.messages[0];if(m.status==='pending_confirmations'||m.attestation==='PENDING')return {status:'ATTESTATION_PENDING'};
  if(m.status!=='complete')fail(409,'CCTP_ATTESTATION_INVALID','Circle attestation is not complete.');
  const message=raw(m.message,1024),parsed=verifyMessage(message,intent,{attested:true}),attestation=raw(m.attestation,4096);
  // Nonce/finality executed are populated by Circle; everything else must be identical to actual source event.
  if(!message.subarray(0,12).equals(sourceMessage.subarray(0,12))||!message.subarray(44,144).equals(sourceMessage.subarray(44,144))||
    !message.subarray(148).equals(sourceMessage.subarray(148))||attestation.length%65!==0)
      fail(409,'CCTP_ATTESTATION_INVALID','Attestation differs from the on-chain source message.');
  return {status:'ATTESTED_NOT_MINTED',sourceTxHash:txh,message:m.message,attestation:m.attestation,...parsed};
}
export async function prepareSuiCctpMint(txHash,intent,{fetchImpl=fetch,client=clientDefault(),server=new rpc.Server(ST.stellarRpc)}={}){
  const checked=await readSuiCctpAttestation(txHash,intent,{fetchImpl,client});
  if(checked.status!=='ATTESTED_NOT_MINTED')return checked;
  await trustlineCheck(intent.recipient,amountUnits(intent.amount),fetchImpl);
  try{
    if((await server.getNetwork()).passphrase!==Networks.TESTNET)throw Error('network');
    const source=await server.getAccount(stellar(intent.recipient));
    const op=new Contract(ST.stellarForwarder).call('mint_and_forward',xdr.ScVal.scvBytes(raw(checked.message,1024)),xdr.ScVal.scvBytes(raw(checked.attestation,4096)));
    const tx=new TransactionBuilder(source,{fee:'100',networkPassphrase:Networks.TESTNET}).addOperation(op).setTimeout(90).build();
    const sim=await server.simulateTransaction(tx);
    if(!rpc.Api.isSimulationSuccess(sim)||sim.result?.auth?.length)throw Error('simulate');
    const prepared=rpc.assembleTransaction(tx,sim).build();
    if(BigInt(prepared.fee)>10_000_000n||prepared.source!==tx.source||prepared.sequence!==tx.sequence||prepared.signatures.length||
      prepared.operations.length!==1||prepared.operations[0].func.toXdr('base64')!==tx.operations[0].func.toXdr('base64')||
      prepared.networkPassphrase!==Networks.TESTNET)throw Error('review');
    return {status:'MINT_READY_UNSIGNED',sourceTxHash:checked.sourceTxHash,recipient:intent.recipient,stellarDestinationUnits:checked.stellarDestinationUnits,
      nonce:checked.nonce,networkPassphrase:Networks.TESTNET,feeStroops:prepared.fee,transactionXdr:prepared.toXDR()};
  }catch{fail(409,'CCTP_MINT_NOT_READY','Stellar mint did not pass actual Testnet simulation or may already have been minted.');}
}
