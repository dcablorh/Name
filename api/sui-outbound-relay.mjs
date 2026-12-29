/** Disabled-by-default Stellar Testnet -> Sui Testnet native USDC relay.
 * No custodial recipient, no user private keys, no HTTP submit route. A real
 * fee quote, verified source burn and exact successful mint simulation are
 * required before returning any sponsor-signable bytes.
 */
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction, TransactionDataBuilder } from '@mysten/sui/transactions';
import { bcs } from '@mysten/sui/bcs';
import { Address, Networks, StrKey, TransactionBuilder, nativeToScVal, xdr, rpc } from '@stellar/stellar-sdk';
import { SUI_CCTP_TESTNET as S } from './real-cctp-sui.mjs';
import { CCTP_TESTNET as T } from './real-cctp-testnet.mjs';
import { previewReceiveIntent, verifyOutboundMessage } from '../stellar/outbound-receive.mjs';
import { ApiError } from './identity.mjs';
const GAS='0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI';
const SAC='CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const BUDGET=100_000_000n;
const fail=(status,code,message)=>{throw new ApiError(status,code,message)};
const signal=()=>AbortSignal.timeout(12000);
const clientDefault=()=>new SuiGrpcClient({network:'testnet',baseUrl:S.grpc});
const isAddr=a=>typeof a==='string'&&/^0x[0-9a-f]{64}$/.test(a)&&a!=='0x'+'0'.repeat(64);
const bytes=(v,max)=>{if(typeof v!=='string'||!/^0x(?:[a-f0-9]{2})+$/i.test(v)||v.length>2*max+2)fail(409,'SUI_MESSAGE','Invalid attested bytes.');return Buffer.from(v.slice(2),'hex')};
const units=n=>typeof n==='string'&&/^\d+$/.test(n)?BigInt(n):null;
const av=v=>new Address(v).toScVal(),bv=v=>xdr.ScVal.scvBytes(Buffer.from(v,'hex'));
const eq=(a,b)=>a.toXdr('base64')===b.toXdr('base64');
export async function readSuiSponsorReadiness(sponsor,{client=clientDefault(),fetchImpl=fetch}={}){
 if(!isAddr(sponsor))fail(400,'SUI_SPONSOR','Valid Sui Testnet sponsor required.');
 const [network,bal,transmitter,messenger]=await Promise.all([
  client.getChainIdentifier({signal:signal()}),client.getBalance({owner:sponsor,coinType:GAS,signal:signal()}),
  client.getObject({objectId:S.objects.transmitter.objectId,include:{json:true},signal:signal()}),
  client.getObject({objectId:S.objects.messenger.objectId,include:{json:true},signal:signal()})]);
 if(network.chainIdentifier!==S.chainIdentifier)fail(503,'SUI_NETWORK','Sui Testnet chain identity was not verified.');
 const mt=transmitter.object,mm=messenger.object;
 if(mt?.objectId!==S.objects.transmitter.objectId||mt.type!==S.messagePackage+'::state::State'||mt.json?.paused!==false||Number(mt.json?.local_domain)!==8||
 mm?.objectId!==S.objects.messenger.objectId||mm.type!==S.messengerPackage+'::state::State'||mm.json?.paused!==false||!isAddr(mm.json?.remote_token_messengers?.id))
 fail(503,'SUI_CONTRACTS','Sui CCTP contracts not verified or paused.');
 const remote=await client.getDynamicField({parentId:mm.json.remote_token_messengers.id,name:{type:'u32',bcs:bcs.u32().serialize(27).toBytes()},signal:signal()});
 if(remote?.dynamicField?.value?.type!=='address'||Buffer.from(remote.dynamicField.value.bcs??[]).toString('hex')!==Buffer.from(StrKey.decodeContract(T.stellarMinter)).toString('hex'))
 fail(503,'SUI_CONTRACTS','Remote Stellar messenger does not match.');
 const balance=units(bal?.balance?.balance),addressBalance=units(bal?.balance?.addressBalance);
 if(bal?.balance?.coinType!==GAS||balance===null||addressBalance===null||balance<0n||addressBalance>balance)fail(503,'SUI_BALANCE','Unverified gas balance.');
 const r=await fetchImpl(T.iris+'/v2/burn/USDC/fees/27/8',{signal:signal(),redirect:'error'});
 let feeReady=false;
 if(r.ok){const fees=await r.json();const standard=Array.isArray(fees)?fees.filter(v=>v.finalityThreshold===2000):[];feeReady=standard.length===1&&standard[0].minimumFee===0;}
 return {status:feeReady&&addressBalance>=BUDGET?'PREFLIGHT_ONLY':'BLOCKED',network:'Sui Testnet',sponsor,gasMist:String(balance),addressGasMist:String(addressBalance),gasBudgetMist:String(BUDGET),feeHttpStatus:r.status,feeReady,gasReady:addressBalance>=BUDGET,liveMintVerified:false};
}
export function verifySuiSourceBurn(receipt,hash,source,intent){
 if(intent.network!=='sui-testnet'||!StrKey.isValidEd25519PublicKey(source)||!(/^[a-f0-9]{64}$/).test(hash)||receipt?.status!=='SUCCESS'||!receipt.envelopeXdr)fail(409,'SUI_SOURCE','Verified Stellar Testnet burn required.');
 const tx=TransactionBuilder.fromXDR(receipt.envelopeXdr.toXdr('base64'),Networks.TESTNET);
 if(Buffer.from(tx.hash()).toString('hex')!==hash||tx.source!==source||tx.operations.length!==1||tx.memo.type!=='none')fail(409,'SUI_SOURCE','Burn transaction does not match.');
 const args=[av(source),nativeToScVal(BigInt(intent.sourceAmountUnits),{type:'i128'}),nativeToScVal(8,{type:'u32'}),bv(intent.mintRecipientHex),av(SAC),bv('0'.repeat(64)),nativeToScVal(0n,{type:'i128'}),nativeToScVal(2000,{type:'u32'}),bv('')];
 const op=tx.operations[0], f=op.func?.invokeContract;
 if(op.type!=='invokeHostFunction'||op.source||!f||Address.fromScAddress(f.contractAddress).toString()!==T.stellarMinter||f.functionName.toString()!=='deposit_for_burn_with_hook'||f.args.length!==args.length||!f.args.every((v,i)=>eq(v,args[i])))fail(409,'SUI_SOURCE','Burn contract call differs from reviewed recipient, amount or fee.');
 return true;
}
export function buildSuiReceiveTransaction(message,attestation,sponsor){
 if(!isAddr(sponsor))fail(400,'SUI_SPONSOR','Invalid sponsor.');
 const raw=bytes(message,1024),sig=bytes(attestation,4096);
 if(raw.length!==376||sig.length%65!==0||raw.readUInt32BE(0)!==1||raw.readUInt32BE(4)!==27||raw.readUInt32BE(8)!==8||raw.readUInt32BE(140)!==2000||raw.readUInt32BE(144)<2000)fail(409,'SUI_MESSAGE','Invalid Standard CCTP message.');
 const tx=new Transaction();tx.setSender(sponsor);tx.setGasOwner(sponsor);
 const object=k=>tx.object(S.objects[k].objectId);
 const [receipt]=tx.moveCall({target:S.messagePackage+'::receive_message::receive_message',arguments:[tx.pure.vector('u8',[...raw]),tx.pure.vector('u8',[...sig]),object('transmitter')]});
 const [mint]=tx.moveCall({target:S.messengerPackage+'::handle_receive_message::prepare_mint',typeArguments:[S.usdcType],arguments:[receipt,object('messenger'),tx.object('0x6')]});
 const [ticket]=tx.moveCall({target:S.handlerPackage+'::handler::mint',arguments:[object('handler'),mint,object('messenger'),object('treasury'),object('denyList')]});
 tx.moveCall({target:S.messengerPackage+'::handle_receive_message::complete_mint',typeArguments:[S.usdcType,S.handlerPackage+'::handler::Auth'],arguments:[ticket,object('messenger'),object('transmitter')]});
 return tx;
}
export function verifySuiMintEffects(transaction,matched,sponsor,{simulation=false,digest}={}){
 if(matched?.status!=='MESSAGE_MATCHED_NOT_MINTED'||matched.network!=='sui-testnet'||!isAddr(matched.destinationAddress)||!isAddr(sponsor)||
 transaction?.sender!==sponsor||transaction.status?.success!==true||(!simulation&&(transaction.digest!==digest||units(transaction.checkpoint)===null)))fail(409,'SUI_MINT','Mint transaction not independently verified.');
 const rows=transaction.balanceChanges?.filter(v=>v.coinType===S.usdcType);
 if(rows?.length!==1||rows[0].address!==matched.destinationAddress||rows[0].amount!==matched.netAmountUnits||units(rows[0].amount)<=0n)
 fail(409,'SUI_MINT','Exact native USDC recipient and amount not verified.');
 return {status:simulation?'SIMULATION_ONLY':'MINT_VERIFIED',network:'sui-testnet',destinationAddress:rows[0].address,amountUnits:rows[0].amount,...(!simulation?{transactionHash:digest,checkpoint:transaction.checkpoint,destinationReceiptVerified:true}:{destinationReceiptVerified:false})};
}
export async function prepareSuiOutboundMint({hash,source,address,amount,sponsor},{client=clientDefault(),fetchImpl=fetch,server=new rpc.Server(T.stellarRpc)}={}){
 const intent=previewReceiveIntent({network:'sui-testnet',address,amount,asset:'USDC'});
 const readiness=await readSuiSponsorReadiness(sponsor,{client,fetchImpl});
 if(readiness.status!=='PREFLIGHT_ONLY')fail(503,'SUI_RELAY_BLOCKED','Sui fee quote or sponsor readiness unavailable; no burn or mint should be submitted.');
 if((await server.getNetwork()).passphrase!==Networks.TESTNET)fail(503,'SUI_SOURCE','Wrong Stellar network.');
 verifySuiSourceBurn(await server.getTransaction(hash),hash,source,intent);
 const r=await fetchImpl(T.iris+'/v2/messages/27?transactionHash='+hash,{signal:signal(),redirect:'error'});
 if(!r.ok)fail(503,'SUI_ATTESTATION','Circle attestation not available.');
 const messages=(await r.json()).messages;
 if(!Array.isArray(messages)||messages.length!==1||messages[0].status!=='complete')fail(409,'SUI_ATTESTATION','Exact single attestation is not complete.');
 const {message,attestation}=messages[0];
 const matched=verifyOutboundMessage(message,intent,{sourceWallet:source,maxFeeUnits:'0',destinationMessengerHex:S.sourceMessengerId,expectedHookHex:''});
 if(matched.expirationBlock!=='0'||matched.feeUnits!=='0')fail(409,'SUI_MESSAGE','Unexpected Standard fee or expiry.');
 const [price,state]=await Promise.all([client.getReferenceGasPrice({signal:signal()}),client.getCurrentSystemState({signal:signal()})]);
 const gas=units(price.referenceGasPrice),epoch=units(state.systemState?.epoch);
 if(!gas||gas>BUDGET||epoch===null||epoch>BigInt(Number.MAX_SAFE_INTEGER))fail(503,'SUI_GAS','Gas price or epoch not verified.');
 const tx=buildSuiReceiveTransaction(message,attestation,sponsor);
 // The message's unique CCTP nonce also binds the replay-safe expiry.
 // Every mint PTB embeds a unique CCTP message; identical retries are intentionally identical.
 tx.setGasPayment([]);tx.setGasBudget(BUDGET);tx.setGasPrice(gas);tx.setExpiration({ValidDuring:{minEpoch:Number(epoch),maxEpoch:Number(epoch)+1,minTimestamp:null,maxTimestamp:null,chain:S.chainIdentifier,nonce:Buffer.from(matched.nonce,'hex').readUInt32BE(0)}});
 const txBytes=await tx.build({client});
 const sim=await client.simulateTransaction({transaction:txBytes,checksEnabled:true,doGasSelection:false,include:{bcs:true,balanceChanges:true,events:true},signal:signal()});
 if(sim?.$kind!=='Transaction'||sim.gasPaymentMocked!==false||!sim.Transaction?.bcs||!Buffer.from(sim.Transaction.bcs).equals(Buffer.from(txBytes)))fail(409,'SUI_MINT','Real-gas mint simulation failed.');
 verifySuiMintEffects(sim.Transaction,matched,sponsor,{simulation:true});
 return {status:'UNSIGNED_SIMULATED_NOT_MINTED',sponsor,matched,transactionBytes:Buffer.from(txBytes).toString('base64'),digest:TransactionDataBuilder.fromBytes(txBytes).getDigest(),gasBudgetMist:String(BUDGET)};
}
