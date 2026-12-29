/** Testnet-only CCTP v2 outgoing native USDC. No custody; callers review and
 * sign each exact source envelope independently. No automatic retries. */
import {Address,Contract,Keypair,Networks,StrKey,TransactionBuilder,Asset,xdr,rpc,nativeToScVal} from '@stellar/stellar-sdk';
import {Connection,PublicKey} from '@solana/web3.js';
import {SOLANA_CCTP} from './cctp-solana.mjs';
import {ApiError} from '../api/identity.mjs';
import {CCTP_TESTNET as T,CCTP_EVM_ROUTES} from '../api/real-cctp-testnet.mjs';
import {previewReceiveIntent,verifyOutboundMessage,verifyOutboundEvmMint,RECEIVE_ROUTES} from './outbound-receive.mjs';
const SAC='CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const HOOK='636374702d666f72776172640000000000000000000000000000000000000000';
const routeSupported=id=>Boolean(CCTP_EVM_ROUTES[id])||id==='solana-devnet';
const hookFor=intent=>intent.network==='solana-devnet'?HOOK.slice(0,-8)+'00000021'+'01'+new PublicKey(intent.destinationAddress).toBuffer().toString('hex'):HOOK;
const SOURCE_NETWORK=Networks.TESTNET,MAX_FEE=10000000n;
const fail=(s,c,m)=>{throw new ApiError(s,c,m)};
const av=v=>new Address(v).toScVal(), i=v=>nativeToScVal(BigInt(v),{type:'i128'}),u=v=>nativeToScVal(v,{type:'u32'}),b=v=>xdr.ScVal.scvBytes(Buffer.from(v,'hex'));
const hex=v=>Buffer.from(v).toString('hex');
const exact=(a,z)=>a.toXdr('base64')===z.toXdr('base64');
export function outboundCall(intent,source,step,feeUnits,expirationLedger){
 if(!StrKey.isValidEd25519PublicKey(source)||!routeSupported(intent.network))fail(400,'OUTBOUND_ROUTE','Choose Base Sepolia, Monad Testnet or Solana Devnet and a valid Stellar public address.');
 const v=previewReceiveIntent({network:intent.network,address:intent.destinationAddress,amount:formatUnits(intent.destinationGrossUnits),asset:'USDC'});
 if(v.mintRecipientHex!==intent.mintRecipientHex||v.sourceAmountUnits!==intent.sourceAmountUnits)fail(400,'OUTBOUND_INTENT','Recipient review changed.');
 const fee=BigInt(feeUnits);
 if(fee<=0n||fee>=BigInt(v.destinationGrossUnits)||fee>2000000n)fail(400,'OUTBOUND_FEE','Forwarding fee exceeds the reviewed transfer limit.');
 if(step==='approve'){
  if(!Number.isSafeInteger(expirationLedger)||expirationLedger<=0||expirationLedger>4294967295)fail(400,'OUTBOUND_EXPIRY','Invalid approval expiry.');
  return {contract:SAC,method:'approve',args:[av(source),av(T.stellarMinter),i(v.sourceAmountUnits),u(expirationLedger)]};
 }
 if(step!=='burn')fail(400,'OUTBOUND_STEP','Invalid action.');
 return {contract:T.stellarMinter,method:'deposit_for_burn_with_hook',args:[av(source),i(v.sourceAmountUnits),u(v.destinationDomain),b(v.mintRecipientHex),av(SAC),b('0'.repeat(64)),i(fee*10n),u(2000),b(hookFor(v))]};
}
function formatUnits(v){if(!/^[1-9]\d{0,7}$/.test(v??''))fail(400,'OUTBOUND_AMOUNT','Invalid amount.');const n=BigInt(v);return String(n/1000000n)+'.'+String(n%1000000n).padStart(6,'0')}
function verifyCall(tx,call,source){
 if(tx.source!==source||tx.operations.length!==1||BigInt(tx.fee)>MAX_FEE||tx.memo.type!=='none')fail(409,'OUTBOUND_TRANSACTION','Unexpected source, operations, memo or fee.');
 const op=tx.operations[0],f=op.func?.invokeContract;
 if(op.type!=='invokeHostFunction'||op.source||!f||Address.fromScAddress(f.contractAddress).toString()!==call.contract||f.functionName.toString()!==call.method||f.args.length!==call.args.length||!f.args.every((v,k)=>exact(v,call.args[k])))fail(409,'OUTBOUND_TRANSACTION','Transaction differs from the intended transfer.');
 const auth=op.auth;
 if(auth.length!==1||auth[0].credentials.type!=='sorobanCredentialsSourceAccount')fail(409,'OUTBOUND_AUTH','Unexpected authorization.');
 const root=auth[0].rootInvocation,fn=root.function?.contractFn;
 if(root.subInvocations.length||!fn||Address.fromScAddress(fn.contractAddress).toString()!==call.contract||fn.functionName.toString()!==call.method||fn.args.length!==call.args.length||!fn.args.every((v,k)=>exact(v,call.args[k])))fail(409,'OUTBOUND_AUTH','Unexpected nested authorization.');
 return tx;
}
export function createOutboundService({server=new rpc.Server(T.stellarRpc),fetchImpl=fetch,now=Date.now}={}){
 const reviews=new Map(),ttl=120000;
 async function network(){if((await server.getNetwork()).passphrase!==SOURCE_NETWORK)fail(503,'OUTBOUND_NETWORK','Stellar Testnet RPC was not verified.')}
 async function quote(intent){
  if(!routeSupported(intent.network))fail(400,'OUTBOUND_ROUTE','This network is not available for outbound transfer yet.');
  const response=await fetchImpl(T.iris+'/v2/burn/USDC/fees/27/'+intent.destinationDomain+'?forward=true'+(intent.network==='solana-devnet'?'&includeRecipientSetup=true':''),{headers:{accept:'application/json'},signal:AbortSignal.timeout(12000)});
  if(!response.ok)fail(503,'OUTBOUND_QUOTE','Circle forwarding quote is unavailable.');
  const rows=await response.json(),q=Array.isArray(rows)&&rows.find(r=>r.finalityThreshold===2000);
  if(!q||q.minimumFee!==0||!Number.isSafeInteger(q.forwardFee?.high)||q.forwardFee.high<=0)fail(503,'OUTBOUND_QUOTE','Unexpected forwarding fee.');
  return String(q.forwardFee.high);
 }
 async function prepare(body,session){
  const {source,network:destination,address,amount,step='approve',approvedHash}=body;
  const intent=previewReceiveIntent({network:destination,address,amount,asset:'USDC'});
  if(!StrKey.isValidEd25519PublicKey(source))fail(400,'OUTBOUND_SOURCE','Enter a Stellar Testnet G-address.');
  await network();
  if(destination==='solana-devnet'){
   const conn=new Connection(SOLANA_CCTP.rpc,{commitment:'finalized',disableRetryOnRateLimit:true,fetch:(url,init)=>fetchImpl(url,{...init,signal:AbortSignal.timeout(12000)})});
   if(await conn.getGenesisHash()!==SOLANA_CCTP.genesis)fail(503,'OUTBOUND_RPC','Solana Devnet could not be verified.');
   const account=await conn.getParsedAccountInfo(new PublicKey(intent.associatedTokenAccount));
   if(account.value){const data=account.value.data?.parsed?.info;if(!data||data.mint!==SOLANA_CCTP.mint||data.owner!==intent.destinationAddress||data.state!=='initialized')fail(409,'OUTBOUND_ATA','Destination token account is invalid.');}
  }
  const feeUnits=await quote(intent),ledger=(await server.getLatestLedger()).sequence;
  if(step==='burn'){
   if(!/^[a-f0-9]{64}$/.test(approvedHash??''))fail(400,'OUTBOUND_APPROVAL','Confirm the exact approval first.');
   const receipt=await server.getTransaction(approvedHash);
   if(receipt.status!=='SUCCESS'||!receipt.envelopeXdr)fail(409,'OUTBOUND_APPROVAL','Approval is not confirmed.');
   const tx=TransactionBuilder.fromXDR(receipt.envelopeXdr.toXdr('base64'),SOURCE_NETWORK);
   const op=tx.operations[0],args=op.func?.invokeContract?.args;
   if(!args||args.length!==4||args[3].type!=='scvU32')fail(409,'OUTBOUND_APPROVAL','Unexpected approval transaction.');
   const expiration=args[3].u32.value??args[3].u32;
   if(Number(expiration)<=ledger)fail(409,'OUTBOUND_APPROVAL','Approval expired.');
   verifyCall(tx,outboundCall(intent,source,'approve',feeUnits,Number(expiration)),source);
  }
  const call=outboundCall(intent,source,step,feeUnits,ledger+200);
  const tx=new TransactionBuilder(await server.getAccount(source),{fee:'1000',networkPassphrase:SOURCE_NETWORK}).addOperation(new Contract(call.contract).call(call.method,...call.args)).setTimeout(100).build();
  const sim=await server.simulateTransaction(tx);
  if(!rpc.Api.isSimulationSuccess(sim))fail(409,'OUTBOUND_SIMULATION','Cannot prepare transfer. Check Testnet USDC, XLM and trustline.');
  const assembled=verifyCall(rpc.assembleTransaction(tx,sim).build(),call,source);
  const transactionHash=hex(assembled.hash()),review={...intent,source,step,feeUnits,minReceivedUnits:String(BigInt(intent.destinationGrossUnits)-BigInt(feeUnits)),expirationLedger:step==='approve'?ledger+200:null,feeStroops:assembled.fee,transactionHash,unsignedEnvelopeXdr:assembled.toXDR(),expiresAt:new Date(now()+95000).toISOString()};
  for(const [k,v] of reviews)if(v.expires<now())reviews.delete(k);
  if(reviews.size>=512)fail(429,'OUTBOUND_BUSY','Too many outstanding reviews.');
  reviews.set(transactionHash,{session,review,call,expires:now()+ttl,submitted:false});return review;
 }
 async function submit({transactionHash,signedEnvelopeXdr},session){
  const entry=reviews.get(transactionHash);
  if(!entry||entry.session!==session||entry.submitted||entry.expires<=now()||Date.parse(entry.review.expiresAt)<=now())fail(409,'OUTBOUND_REVIEW','Review unavailable. Check any existing transaction before preparing again.');
  if(typeof signedEnvelopeXdr!=='string'||signedEnvelopeXdr.length>32000)fail(400,'OUTBOUND_SIGNATURE','Invalid signed envelope.');
  let tx;try{tx=TransactionBuilder.fromXDR(signedEnvelopeXdr,SOURCE_NETWORK)}catch{fail(400,'OUTBOUND_SIGNATURE','Invalid signed envelope.')}
  if(hex(tx.hash())!==transactionHash||tx.signatures.length!==1||!Keypair.fromPublicKey(entry.review.source).verify(tx.hash(),tx.signatures[0].signature.value))fail(409,'OUTBOUND_SIGNATURE','Signed envelope does not match the exact source review.');
  verifyCall(tx,entry.call,entry.review.source);await network();if(entry.submitted)fail(409,'OUTBOUND_REVIEW','This transaction was already submitted. Check status.');
  // Set before send; a timeout may still have been accepted.
  entry.submitted=true;
  try{const result=await server.sendTransaction(tx);return {transactionHash,status:result.status}}catch{return {transactionHash,status:'UNKNOWN'}}
 }
 async function status({transactionHash,source,network:destination,address,amount,step,feeUnits}){
  if(!/^[a-f0-9]{64}$/.test(transactionHash??''))fail(400,'OUTBOUND_HASH','Enter a valid Stellar transaction hash.');
  await network();const receipt=await server.getTransaction(transactionHash);
  if(receipt.status!=='SUCCESS')return {transactionHash,status:receipt.status};
  if(step==='approve')return {transactionHash,status:'SUCCESS'};
  const intent=previewReceiveIntent({network:destination,address,amount,asset:'USDC'});
  if(!receipt.envelopeXdr)fail(503,'OUTBOUND_RECEIPT','Source receipt envelope not available.');
  const tx=TransactionBuilder.fromXDR(receipt.envelopeXdr.toXdr('base64'),SOURCE_NETWORK);
  verifyCall(tx,outboundCall(intent,source,'burn',feeUnits),source);
  if(hex(tx.hash())!==transactionHash)fail(409,'OUTBOUND_RECEIPT','Source transaction hash differs.');
  const result=await fetchImpl(T.iris+'/v2/messages/27?transactionHash='+transactionHash,{signal:AbortSignal.timeout(12000)});
  if(result.status===404)return {transactionHash,status:'ATTESTATION_PENDING'};
  if(!result.ok)fail(503,'OUTBOUND_ATTESTATION','Circle attestation unavailable.');
  const messages=(await result.json()).messages;
  if(!Array.isArray(messages)||messages.length!==1||messages[0].status!=='complete')return {transactionHash,status:'ATTESTATION_PENDING'};
  const m=messages[0],r=CCTP_EVM_ROUTES[destination];
  const messenger=destination==='solana-devnet'?new PublicKey(SOLANA_CCTP.messenger).toBuffer().toString('hex'):r.sourceMessenger.slice(2).padStart(64,'0');
  const matched=verifyOutboundMessage(m.message,intent,{sourceWallet:source,maxFeeUnits:String(feeUnits),destinationMessengerHex:messenger,expectedHookHex:hookFor(intent)});
  const h=m.forwardTxHash;
  if(destination==='solana-devnet'){
   if(!/^[1-9A-HJ-NP-Za-km-z]{86,88}$/.test(h??''))return {transactionHash,status:'ATTESTED_NOT_MINTED'};
   const conn=new Connection(SOLANA_CCTP.rpc,{commitment:'finalized',disableRetryOnRateLimit:true,fetch:(url,init)=>fetchImpl(url,{...init,signal:AbortSignal.timeout(12000)})});
   if(await conn.getGenesisHash()!==SOLANA_CCTP.genesis)fail(503,'OUTBOUND_RPC','Solana Devnet could not be verified.');
   const receipt=await conn.getParsedTransaction(h,{commitment:'finalized',maxSupportedTransactionVersion:0});
   if(!receipt)return {transactionHash,status:'MINT_PENDING'};
   const keys=receipt.transaction.message.accountKeys,index=keys.findIndex(k=>k.pubkey.toBase58()===intent.associatedTokenAccount);
   const pre=receipt.meta?.preTokenBalances?.find(v=>v.accountIndex===index&&v.mint===SOLANA_CCTP.mint),post=receipt.meta?.postTokenBalances?.find(v=>v.accountIndex===index&&v.mint===SOLANA_CCTP.mint&&v.owner===intent.destinationAddress&&v.uiTokenAmount.decimals===6);
   if(!receipt.meta||receipt.meta.err||index<0||!post||BigInt(post.uiTokenAmount.amount)-BigInt(pre?.uiTokenAmount.amount||0)!==BigInt(matched.netAmountUnits))fail(409,'OUTBOUND_RECEIPT','Exact Solana USDC receipt could not be matched.');
   return {transactionHash,status:'MINT_VERIFIED',destinationReceipt:{status:'MINT_VERIFIED',network:destination,destinationAddress:intent.destinationAddress,transactionHash:h,slot:receipt.slot,amountUnits:matched.netAmountUnits,destinationReceiptVerified:true}};
  }
  if(!/^0x[a-f0-9]{64}$/i.test(h??''))return {transactionHash,status:'ATTESTED_NOT_MINTED'};
  const evm=async(method,params)=>{const v=await fetchImpl(r.rpcUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(12000)});if(!v.ok)fail(503,'OUTBOUND_RPC','Destination RPC unavailable.');const j=await v.json();if(j.error)fail(503,'OUTBOUND_RPC','Destination RPC unavailable.');return j.result};
  const chainId=Number(BigInt(await evm('eth_chainId',[]))),destinationReceipt=await evm('eth_getTransactionReceipt',[h]);
  if(!destinationReceipt)return {transactionHash,status:'MINT_PENDING'};
  return {transactionHash,status:'MINT_VERIFIED',destinationReceipt:verifyOutboundEvmMint({chainId,receipt:destinationReceipt,transactionHash:h,matched,intent})};
 }
 return {prepare,submit,status};
}
