/** Isolated, disabled-by-default Base Sepolia/Monad Testnet -> Stellar Testnet USDC bridge candidate.
 * Never signs, broadcasts, handles private keys, or moves social escrow XLM.
 */
import {Address,StrKey,Contract,Networks,TransactionBuilder,rpc,xdr} from '@stellar/stellar-sdk';
import {ApiError} from './identity.mjs';
export const CCTP_TESTNET=Object.freeze({sourceChainId:84532,sourceDomain:6,destinationDomain:27,
  sourceToken:'0x036cbd53842c5426634e7929541ec2318f3dcf7e',
  sourceMessenger:'0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa',
  stellarMinter:'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
  stellarForwarder:'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
  stellarIssuer:'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  baseRpc:'https://sepolia.base.org',stellarRpc:'https://soroban-testnet.stellar.org',
  iris:'https://iris-api-sandbox.circle.com'});
export const CCTP_EVM_ROUTES=Object.freeze({
  'base-sepolia':Object.freeze({sourceChain:'base-sepolia',sourceChainId:84532,sourceDomain:6,sourceToken:CCTP_TESTNET.sourceToken,sourceMessenger:CCTP_TESTNET.sourceMessenger,rpcUrl:CCTP_TESTNET.baseRpc,gasSymbol:'ETH',confirmation:'BASE_SEPOLIA_TO_STELLAR_TESTNET_USDC'}),
  'monad-testnet':Object.freeze({sourceChain:'monad-testnet',sourceChainId:10143,sourceDomain:15,sourceToken:'0x534b2f3a21130d7a60830c2df862319e593943a3',sourceMessenger:CCTP_TESTNET.sourceMessenger,rpcUrl:'https://testnet-rpc.monad.xyz',gasSymbol:'MON',confirmation:'MONAD_TESTNET_TO_STELLAR_TESTNET_USDC'})
});
function route(sourceChain='base-sepolia'){
  const r=Object.hasOwn(CCTP_EVM_ROUTES,sourceChain)?CCTP_EVM_ROUTES[sourceChain]:null;
  if(!r)fail(400,'CCTP_UNSUPPORTED_ROUTE','Only Base Sepolia and Monad Testnet EVM source routes are allowed.');
  return r;
}
const T=CCTP_TESTNET,fail=(status,code,message)=>{throw new ApiError(status,code,message)};
const lower=s=>typeof s==='string'?s.toLowerCase():'';
const word=n=>BigInt(n).toString(16).padStart(64,'0');
const padded=s=>s.slice(2).padStart(64,'0');
const fwd=Buffer.from(StrKey.decodeContract(T.stellarForwarder)).toString('hex');
const minter=Buffer.from(StrKey.decodeContract(T.stellarMinter)).toString('hex');
export function amountUnits(s){
  if(typeof s!=='string'||! /^(?:0|[1-9][0-9]?)(?:\.[0-9]{1,6})?$/.test(s))fail(400,'CCTP_AMOUNT','Enter 0.000001 to 25 test USDC, with at most six decimals.');
  const [a,b='']=s.split('.'),n=BigInt(a)*1000000n+BigInt(b.padEnd(6,'0'));
  if(n<=0n||n>25000000n)fail(400,'CCTP_AMOUNT','Enter 0.000001 to 25 test USDC.');
  return n;
}
function address(s){if(typeof s!=='string'||!/^0x[a-fA-F0-9]{40}$/.test(s)||/^0x0{40}$/i.test(s))fail(400,'CCTP_WALLET','A nonzero source Testnet EVM wallet address is required.');return lower(s)}
function stellar(s){if(typeof s!=='string'||!StrKey.isValidEd25519PublicKey(s))fail(400,'CCTP_WALLET','A classic Stellar Testnet G-address is required.');return s}
export function forwardHook(recipient){
  const r=Buffer.from(stellar(recipient),'utf8'),h=Buffer.alloc(32+r.length);
  h.writeUInt32BE(r.length,28);r.copy(h,32);return h;
}
export function buildBurnCalls({sourceChain,source,recipient,amount}){
  const r=route(sourceChain),from=address(source),n=amountUnits(amount),hook=forwardHook(recipient),data=hook.toString('hex');
  // ABI selectors derived from standard Keccak-256 function signatures.
  // depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)
  const burn='0x779b432d'+word(n)+word(27)+fwd+padded(r.sourceToken)+fwd+word(0)+word(2000)+word(256)+word(hook.length)+data.padEnd(Math.ceil(data.length/64)*64,'0');
  return {approval:{chainId:r.sourceChainId,from,to:r.sourceToken,value:'0x0',data:'0x095ea7b3'+padded(r.sourceMessenger)+word(n)},
    burn:{chainId:r.sourceChainId,from,to:r.sourceMessenger,value:'0x0',data:burn}};
}
async function json(url,opts,fetchImpl){
  try{const r=await fetchImpl(url,{...opts,redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw Error('status');const raw=await r.text();if(Buffer.byteLength(raw)>256*1024)throw Error('size');return JSON.parse(raw)}
  catch{fail(503,'CCTP_UNAVAILABLE','Testnet bridge data is unavailable. Do not start a transfer.')}
}
async function evm(r,method,params,fetchImpl){
  const result=await json(r.rpcUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})},fetchImpl);
  if(result?.error||!Object.hasOwn(result??{},'result'))fail(503,'CCTP_UNAVAILABLE','Source Testnet data unavailable.');
  return result.result;
}
async function chainCheck(r,fetchImpl){if(await evm(r,'eth_chainId',[],fetchImpl)!=='0x'+r.sourceChainId.toString(16))fail(503,'CCTP_WRONG_NETWORK','Source Testnet chain ID could not be verified.')}
function numeric(v){if(typeof v!=='string'||!/^0x[0-9a-f]+$/i.test(v))fail(503,'CCTP_UNAVAILABLE','Invalid Testnet network data.');return BigInt(v)}
export async function trustlineCheck(wallet,units,fetchImpl=fetch){
  const a=await json('https://horizon-testnet.stellar.org/accounts/'+stellar(wallet),{},fetchImpl);
  const b=a?.balances?.find(x=>x.asset_code==='USDC'&&x.asset_issuer===T.stellarIssuer);
  const stroops=s=>typeof s==='string'&&/^\d+\.\d{7}$/.test(s)?BigInt(s.replace('.','')):null;
  if(!b||b.is_authorized!==true||[b.limit,b.balance,b.buying_liabilities].some(s=>stroops(s)===null)||
    stroops(b.limit)-stroops(b.balance)-stroops(b.buying_liabilities)<units*10n)fail(409,'CCTP_TRUSTLINE_REQUIRED','Destination must have enough authorized native test USDC trustline capacity.');
  const x=a.balances.find(b=>b.asset_type==='native');
  if(!x||stroops(x.balance)===null||stroops(x.balance)<1000000n)fail(409,'CCTP_STELLAR_GAS','Destination needs Testnet XLM to submit the mint.');
}
export async function readStandardFee({sourceDomain=6,fetchImpl=fetch}={}){
  if(![6,15,5,8].includes(sourceDomain))fail(400,'CCTP_UNSUPPORTED_ROUTE','Unsupported Testnet source domain.');
  const fees=await json(T.iris+'/v2/burn/USDC/fees/'+sourceDomain+'/27',{},fetchImpl);
  const standard=Array.isArray(fees)?fees.filter(x=>x.finalityThreshold===2000):[];
  // Deliberately support the currently live zero-standard-fee route only; no silent fee assumptions.
  if(standard.length!==1||standard[0].minimumFee!==0)fail(409,'CCTP_FEE_CHANGED','Standard bridge fee changed; this candidate supports only the verified zero-protocol-fee route.');
  return {minimumFee:0,finalityThreshold:2000};
}
export async function readStellarCctpReadiness({fetchImpl=fetch}={}){
  const keys=[T.stellarForwarder,T.stellarMinter].map(a=>xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract:Address.fromString(a).toScAddress(),key:xdr.ScVal.scvLedgerKeyContractInstance(),durability:xdr.ContractDataDurability.persistent
  })).toXDR('base64'));
  const request=(method,params)=>json(T.stellarRpc,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})},fetchImpl);
  const [network,entries]=await Promise.all([request('getNetwork',{}),request('getLedgerEntries',{keys})]);
  const latest=entries.result?.latestLedger,rows=entries.result?.entries;
  if(network.result?.passphrase!==Networks.TESTNET||!Number.isSafeInteger(latest)||!Array.isArray(rows)||rows.length!==2||
    keys.some(k=>!rows.some(row=>row.key===k&&Number.isSafeInteger(row.liveUntilLedgerSeq)&&row.liveUntilLedgerSeq>latest)))
    fail(503,'CCTP_STELLAR_UNAVAILABLE','Stellar Testnet CCTP contracts not available.');
  return {network:'Stellar Testnet',destinationDomain:27,forwarder:T.stellarForwarder,minter:T.stellarMinter,latestLedger:latest};
}
export async function readCctpRouteReadiness(sourceChain,{fetchImpl=fetch}={}){
  const r=route(sourceChain);
  await chainCheck(r,fetchImpl);
  const [fees,token,bridge,decimals,destination]=await Promise.all([
    readStandardFee({sourceDomain:r.sourceDomain,fetchImpl}),
    evm(r,'eth_getCode',[r.sourceToken,'latest'],fetchImpl),evm(r,'eth_getCode',[r.sourceMessenger,'latest'],fetchImpl),
    evm(r,'eth_call',[{to:r.sourceToken,data:'0x313ce567'},'latest'],fetchImpl),readStellarCctpReadiness({fetchImpl})
  ]);
  if([token,bridge].some(c=>typeof c!=='string'||!/^0x(?:[a-f0-9]{2})+$/i.test(c))||numeric(decimals)!==6n)
    fail(503,'CCTP_CONTRACT_UNAVAILABLE','Expected Testnet token or messenger deployment unavailable.');
  return {sourceChain:r.sourceChain,sourceChainId:r.sourceChainId,sourceDomain:r.sourceDomain,destinationDomain:27,sourceToken:r.sourceToken,
    sourceMessenger:r.sourceMessenger,gasSymbol:r.gasSymbol,destination,asset:'test USDC',protocolFee:fees.minimumFee,gasIncluded:false,status:'TESTNET_PREFLIGHT_AVAILABLE',liveBurnMintVerified:false};
}
export async function prepareCctpBurn(intent,{fetchImpl=fetch,now=Date.now}={}){
  const r=route(intent.sourceChain),n=amountUnits(intent.amount),calls=buildBurnCalls(intent);
  if(intent.confirmation!==r.confirmation)fail(400,'CCTP_REVIEW_REQUIRED','Confirm the exact Testnet route and destination.');
  await readCctpRouteReadiness(r.sourceChain,{fetchImpl});await trustlineCheck(intent.recipient,n,fetchImpl);
  const [balance,gas,allowance]=await Promise.all([
    evm(r,'eth_call',[{to:r.sourceToken,data:'0x70a08231'+padded(calls.burn.from)},'latest'],fetchImpl),
    evm(r,'eth_getBalance',[calls.burn.from,'latest'],fetchImpl),
    evm(r,'eth_call',[{to:r.sourceToken,data:'0xdd62ed3e'+padded(calls.burn.from)+padded(r.sourceMessenger)},'latest'],fetchImpl)
  ]);
  if(numeric(balance)<n||numeric(gas)===0n)fail(409,'CCTP_FUNDS_REQUIRED','Source requires test USDC and source-chain test gas tokens.');
  // Refuse unlimited/ambiguous existing approvals; do not create an additional approval.
  if(numeric(allowance)>n)fail(409,'CCTP_ALLOWANCE_REVIEW','Existing USDC allowance exceeds the exact amount. Reduce it before proceeding.');
  return {mode:'testnet-wallet-bridge-candidate',sourceChain:r.sourceChain,source:calls.burn.from,recipient:intent.recipient,amount:intent.amount,
    sourceAmountUnits:String(n),stellarDestinationUnits:String(n*10n),protocolFeeUnits:'0',gasIncluded:false,expiresAt:now()+60000,
    approval:numeric(allowance)===n?null:calls.approval,burn:calls.burn,
    note:'Review, sign and submit in your own source Testnet wallet. Approval is not a burn or payment. Confirm again in Stellar wallet for mint.'};
}
function hash(s){if(typeof s!=='string'||!/^0x[0-9a-f]{64}$/i.test(s))fail(400,'CCTP_HASH','Enter a source Testnet transaction hash.');return lower(s)}
function raw(s,max){if(typeof s!=='string'||!/^0x(?:[0-9a-f]{2})+$/i.test(s)||s.length>max*2+2)fail(502,'CCTP_ATTESTATION_INVALID','Invalid Circle message.');return Buffer.from(s.slice(2),'hex')}
export function verifyCctpRawMessage(message,expected){
  const {sourceDomain,sourceMessengerBytes,sourceTokenBytes,sourceWalletBytes,recipient,amountUnits:units,maxFeeUnits}=expected;
  if(![5,6,8,15].includes(sourceDomain)||[sourceMessengerBytes,sourceTokenBytes,sourceWalletBytes].some(v=>typeof v!=='string'||! /^[a-f0-9]{64}$/.test(v))||
     typeof units!=='string'||! /^[1-9][0-9]{0,7}$/.test(units)||BigInt(units)>25000000n||typeof maxFeeUnits!=='string'||maxFeeUnits!=='0')
     fail(400,'CCTP_MESSAGE_MISMATCH','Unsupported or unreviewed message terms.');
  const b=raw(message,1024),n=BigInt(units),h=forwardHook(recipient);
  const field=(a,z)=>b.subarray(a,z).toString('hex');
  if(b.length!==376+h.length||b.readUInt32BE(0)!==1||b.readUInt32BE(4)!==sourceDomain||b.readUInt32BE(8)!==27||
    /^0+$/.test(field(12,44))||field(44,76)!==sourceMessengerBytes||field(76,108)!==minter||field(108,140)!==fwd||
    b.readUInt32BE(140)!==2000||b.readUInt32BE(144)<2000||b.readUInt32BE(148)!==1||field(152,184)!==sourceTokenBytes||
    field(184,216)!==fwd||field(216,248)!==word(n)||field(248,280)!==sourceWalletBytes||field(280,312)!==word(0)||
    field(312,344)!==word(0)||!b.subarray(376).equals(h))fail(409,'CCTP_MESSAGE_MISMATCH','Circle attested message does not match the exact reviewed route.');
  return {nonce:'0x'+field(12,44),stellarDestinationUnits:String(n*10n)};
}
function evmExpected(intent){
  const r=route(intent.sourceChain);
  return {sourceDomain:r.sourceDomain,sourceMessengerBytes:padded(r.sourceMessenger),sourceTokenBytes:padded(r.sourceToken),
    sourceWalletBytes:padded(address(intent.source)),recipient:intent.recipient,amountUnits:String(amountUnits(intent.amount)),maxFeeUnits:'0'};
}
export function verifyCctpMessage(message,intent){return verifyCctpRawMessage(message,evmExpected(intent))}
export async function readIrisAttestation(sourceDomain,txHash,expected,{fetchImpl=fetch}={}){
  if(![5,6,8,15].includes(sourceDomain)||sourceDomain!==expected.sourceDomain||typeof txHash!=='string'||! /^[A-Za-z0-9+x/=]{1,100}$/.test(txHash))
    fail(400,'CCTP_HASH','Unsupported Testnet source transaction identifier.');
  const iris=await json(T.iris+'/v2/messages/'+sourceDomain+'?transactionHash='+encodeURIComponent(txHash),{},fetchImpl);
  if(!Array.isArray(iris?.messages))fail(502,'CCTP_ATTESTATION_INVALID','Unexpected Circle response.');
  if(!iris.messages.length)return {status:'ATTESTATION_PENDING'};
  if(iris.messages.length!==1)fail(409,'CCTP_ATTESTATION_INVALID','Expected exactly one attested burn message.');
  const m=iris.messages[0];if(m.status==='pending_confirmations')return {status:'ATTESTATION_PENDING'};
  if(m.status!=='complete')fail(409,'CCTP_ATTESTATION_INVALID','Circle attestation is not complete.');
  const parsed=verifyCctpRawMessage(m.message,expected),attestation=raw(m.attestation,4096);
  if(attestation.length%65!==0)fail(502,'CCTP_ATTESTATION_INVALID','Invalid Circle attestation length.');
  return {status:'ATTESTED_NOT_MINTED',message:m.message,attestation:m.attestation,...parsed,sourceTxHash:txHash};
}
export async function readCctpAttestation(txHash,intent,{fetchImpl=fetch}={}){
  const r=route(intent.sourceChain),txh=hash(txHash),expected=buildBurnCalls(intent).burn;
  await chainCheck(r,fetchImpl);
  const [tx,receipt]=await Promise.all([evm(r,'eth_getTransactionByHash',[txh],fetchImpl),evm(r,'eth_getTransactionReceipt',[txh],fetchImpl)]);
  if(!tx||!receipt)return {status:'SOURCE_PENDING'};
  if(lower(tx.hash)!==txh||lower(receipt.transactionHash)!==txh||lower(tx.from)!==expected.from||lower(tx.to)!==expected.to||
    lower(tx.input)!==expected.data||numeric(tx.value)!==0n||receipt.status!=='0x1')fail(409,'CCTP_BURN_MISMATCH','Source transaction is not the reviewed successful burn.');
  return readIrisAttestation(r.sourceDomain,txh,evmExpected(intent),{fetchImpl});
}
export async function prepareCctpMint(txHash,intent,{fetchImpl=fetch,server=new rpc.Server(T.stellarRpc)}={}){
  const checked=await readCctpAttestation(txHash,intent,{fetchImpl});
  return prepareStellarMintFromAttestation(checked,{recipient:intent.recipient,amountUnits:String(amountUnits(intent.amount))},{fetchImpl,server});
}
// Only internal, source-verified attestations should reach this function.
export async function prepareStellarMintFromAttestation(checked,intent,{fetchImpl=fetch,server=new rpc.Server(T.stellarRpc)}={}){
  if(checked.status!=='ATTESTED_NOT_MINTED')return checked;
  const units=BigInt(intent.amountUnits);
  if(checked.stellarDestinationUnits!==String(units*10n))fail(409,'CCTP_MESSAGE_MISMATCH','Mint amount does not match reviewed transfer.');
  await trustlineCheck(intent.recipient,units,fetchImpl);
  // On-chain simulation verifies Circle signatures and replay constraints; no client attestation accepted.
  try{
    const source=await server.getAccount(stellar(intent.recipient)),
      op=new Contract(T.stellarForwarder).call('mint_and_forward',xdr.ScVal.scvBytes(raw(checked.message,1024)),xdr.ScVal.scvBytes(raw(checked.attestation,4096)));
    const tx=new TransactionBuilder(source,{fee:'100',networkPassphrase:Networks.TESTNET}).addOperation(op).setTimeout(90).build();
    const sim=await server.simulateTransaction(tx);
    if(!rpc.Api.isSimulationSuccess(sim)||sim.result?.auth?.length)throw Error('Simulation failed or extra authorization');
    const prepared=rpc.assembleTransaction(tx,sim).build();
    if(BigInt(prepared.fee)>10000000n)throw Error('fee limit');
    return {status:'MINT_READY_UNSIGNED',sourceTxHash:checked.sourceTxHash,recipient:intent.recipient,
      stellarDestinationUnits:checked.stellarDestinationUnits,nonce:checked.nonce,networkPassphrase:Networks.TESTNET,feeStroops:prepared.fee,transactionXdr:prepared.toXDR()};
  }catch{fail(409,'CCTP_MINT_NOT_READY','Stellar Testnet mint has not passed on-chain simulation. Check trustline, fees or already-minted status.')}
}
