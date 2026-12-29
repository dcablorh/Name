/** Stellar Testnet -> destination Testnet native USDC receive foundations.
 * Address-only recipient review and exact CCTP message validation.
 * No wallet connection, signing, broadcasting or enabled payout route.
 */
import {PublicKey,SystemProgram} from '@solana/web3.js';
import {StrKey} from '@stellar/stellar-sdk';
import {keccak_256} from '@noble/hashes/sha3.js';
import {ApiError} from '../api/identity.mjs';
import {CCTP_TESTNET,amountUnits} from '../api/real-cctp-testnet.mjs';
import {SOLANA_CCTP} from './cctp-solana.mjs';

export const RECEIVE_ROUTES=Object.freeze({
 'base-sepolia':Object.freeze({domain:6,label:'Base Sepolia',kind:'evm',chainId:84532,forwarding:true}),
 'monad-testnet':Object.freeze({domain:15,label:'Monad Testnet',kind:'evm',chainId:10143,forwarding:true}),
 'solana-devnet':Object.freeze({domain:5,label:'Solana Devnet',kind:'solana',forwarding:true}),
 'sui-testnet':Object.freeze({domain:8,label:'Sui Testnet',kind:'sui',forwarding:false}),
});
const fail=(status,code,message)=>{throw new ApiError(status,code,message)};
const route=id=>Object.hasOwn(RECEIVE_ROUTES,id)?RECEIVE_ROUTES[id]:fail(400,'RECEIVE_NETWORK','Choose an exact supported destination test network.');
const zero='0'.repeat(64);
const srcMinter=Buffer.from(StrKey.decodeContract(CCTP_TESTNET.stellarMinter)).toString('hex');
const srcUsdc=Buffer.from(StrKey.decodeContract('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA')).toString('hex');
const solMint=new PublicKey(SOLANA_CCTP.mint),tokenProgram=new PublicKey(SOLANA_CCTP.tokenProgram),ataProgram=new PublicKey(SOLANA_CCTP.associatedTokenProgram);
function evmChecksum(value) {
 const lower=value.slice(2).toLowerCase(),hash=Buffer.from(keccak_256(new TextEncoder().encode(lower))).toString('hex');
 return '0x'+[...lower].map((c,i)=>parseInt(hash[i],16)>=8?c.toUpperCase():c).join('');
}
export function validateReceiveAddress(network,input) {
 const r=route(network);
 if(typeof input!=='string'||input.length>128)fail(400,'RECEIVE_ADDRESS','Paste a complete public destination wallet address.');
 const address=input.trim();
 if(r.kind==='evm'){
  if(!/^0x[0-9a-fA-F]{40}$/.test(address)||/^0x0{40}$/i.test(address))fail(400,'RECEIVE_ADDRESS','Paste a nonzero 20-byte EVM address.');
  const canonical=evmChecksum(address),body=address.slice(2);
  if(body!==body.toLowerCase()&&body!==body.toUpperCase()&&address!==canonical)fail(400,'RECEIVE_CHECKSUM','The address checksum does not match.');
  return {address:canonical,mintRecipientHex:canonical.slice(2).toLowerCase().padStart(64,'0')};
 }
 if(r.kind==='sui'){
  if(!/^0x[0-9a-fA-F]{64}$/.test(address)||/^0x0{64}$/i.test(address))fail(400,'RECEIVE_ADDRESS','Paste the full nonzero 32-byte Sui address.');
  return {address:address.toLowerCase(),mintRecipientHex:address.slice(2).toLowerCase()};
 }
 try{
  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))throw Error();
  const owner=new PublicKey(address);
  if(owner.toBase58()!==address||!PublicKey.isOnCurve(owner.toBytes())||owner.equals(SystemProgram.programId))throw Error();
  const ata=PublicKey.findProgramAddressSync([owner.toBuffer(),tokenProgram.toBuffer(),solMint.toBuffer()],ataProgram)[0];
  return {address:owner.toBase58(),associatedTokenAccount:ata.toBase58(),mintRecipientHex:ata.toBuffer().toString('hex')};
 }catch{fail(400,'RECEIVE_ADDRESS','Paste a valid Solana wallet public key, not a program or token account.')}
}
/** A candidate review cannot be mistaken for an executable quote. The explicit
 * network is mandatory because identical EVM addresses exist on multiple chains.
 * Amount is six decimals (reject all nonrepresentable Stellar dust).
 */
export function previewReceiveIntent({network,address,amount,asset}={}){
 if(asset!=='USDC')fail(400,'RECEIVE_ASSET','Only native test USDC can use this CCTP receiving route.');
 const r=route(network),a=validateReceiveAddress(network,address),units=amountUnits(amount);
 return Object.freeze({
  status:'ADDRESS_VALIDATED_NOT_PAYABLE',network,networkLabel:r.label,destinationDomain:r.domain,
  sourceNetwork:'Stellar Testnet',sourceDomain:27,asset:'USDC',
  destinationAddress:a.address,...(a.associatedTokenAccount?{associatedTokenAccount:a.associatedTokenAccount}:{}),
  mintRecipientHex:a.mintRecipientHex,sourceAmountUnits:(units*10n).toString(),destinationGrossUnits:units.toString(),
  deliveryMode:r.forwarding?'circle-forwarding-candidate':'sponsored-relayer-required',
  requiresDestinationWalletConnection:false,requiresUserReview:true,feeVerified:false,liveDeliveryVerified:false,canSubmit:false
 });
}
/** Only verify exact reviewed fields in an attested CCTP V2 message. This is
 * not a receipt and does not verify Circle's signature; destination contract
 * validation and confirmed exact mint receipt remain mandatory before success.
 */
export function verifyOutboundMessage(message,intent,{sourceWallet,maxFeeUnits,destinationMessengerHex,expectedHookHex}={}){
 const routeConfig=route(intent?.network),review=previewReceiveIntent({network:intent.network,address:intent.destinationAddress,amount:formatAmount(intent.destinationGrossUnits),asset:'USDC'});
 if(intent.mintRecipientHex!==review.mintRecipientHex||intent.sourceAmountUnits!==review.sourceAmountUnits)fail(409,'RECEIVE_INTENT_MISMATCH','The destination review has changed.');
 if(typeof sourceWallet!=='string'||!StrKey.isValidEd25519PublicKey(sourceWallet)||typeof maxFeeUnits!=='string'||!/^\d{1,8}$/.test(maxFeeUnits)||! /^(?:[0-9a-f]{64})$/.test(destinationMessengerHex??'')||destinationMessengerHex===zero||typeof expectedHookHex!=='string'||! /^(?:[a-f0-9]{2}){0,1800}$/.test(expectedHookHex))fail(400,'RECEIVE_MESSAGE','A verified source and destination messenger are required.');
 if(typeof message!=='string'||!/^0x[0-9a-fA-F]{752,8192}$/.test(message)||message.length%2)fail(400,'RECEIVE_MESSAGE','Malformed CCTP message.');
 const b=Buffer.from(message.slice(2),'hex'),hex=(a,z)=>b.subarray(a,z).toString('hex'),n=(a,z)=>BigInt('0x'+hex(a,z)),amount=BigInt(review.destinationGrossUnits),expirationBlock=n(344,376);
 // CCTP V2 header: 148 B; burn message body: version=1, token, mint
 // recipient, amount, source sender, max fee, fee executed, expiry, hook.
 // Actual layout feeExecuted starts at body offset 164 (312).
 const executedFee=n(312,344),maxFee=n(280,312);
 if(b.length!==376+expectedHookHex.length/2||hex(376,b.length)!==expectedHookHex||hex(12,44)===zero||b.readUInt32BE(0)!==1||b.readUInt32BE(4)!==27||b.readUInt32BE(8)!==routeConfig.domain||
  hex(44,76)!==srcMinter||hex(76,108)!==destinationMessengerHex||hex(108,140)!==zero||
  b.readUInt32BE(140)!==2000||b.readUInt32BE(144)<2000||b.readUInt32BE(148)!==1||hex(152,184)!==srcUsdc||
  hex(184,216)!==review.mintRecipientHex||n(216,248)!==amount||hex(248,280)!==Buffer.from(StrKey.decodeEd25519PublicKey(sourceWallet)).toString('hex')||
  maxFee!==BigInt(maxFeeUnits)||maxFee>=amount||executedFee>maxFee||executedFee>=amount)
   fail(409,'RECEIVE_MESSAGE_MISMATCH','CCTP attestation does not match the exact reviewed route, recipient, token or amount.');
 return {status:'MESSAGE_MATCHED_NOT_MINTED',network:review.network,destinationAddress:review.destinationAddress,amountUnits:amount.toString(),feeUnits:executedFee.toString(),netAmountUnits:(amount-executedFee).toString(),nonce:hex(12,44),expirationBlock:expirationBlock.toString(),destinationReceiptVerified:false};
}
function formatAmount(units){
 if(typeof units!=='string'||!/^[1-9][0-9]{0,7}$/.test(units))fail(400,'RECEIVE_AMOUNT','Invalid destination amount.');
 const value=BigInt(units);
 return String(value/1000000n)+'.'+String(value%1000000n).padStart(6,'0');
}

/** A successful EVM receipt is not sufficient: require a native USDC mint
 * from the zero address to the exact reviewed recipient, for the exact net
 * quantity, on the exact test chain. The receipt must be fetched from the
 * configured destination RPC, not accepted from a client. */
export function verifyOutboundEvmMint({chainId,receipt,transactionHash,matched,intent}={}){
 const cfg=route(intent?.network);
 const failMint=()=>fail(409,'RECEIVE_MINT_MISMATCH','No exact confirmed destination USDC mint was found.');
 const tokens={'base-sepolia':'0x036cbd53842c5426634e7929541ec2318f3dcf7e','monad-testnet':'0x534b2f3a21130d7a60830c2df862319e593943a3'};
 if(cfg.kind!=='evm'||chainId!==cfg.chainId||matched?.status!=='MESSAGE_MATCHED_NOT_MINTED'||matched.network!==intent.network||matched.destinationAddress!==intent.destinationAddress||matched.amountUnits!==intent.destinationGrossUnits||
 !/^[1-9][0-9]*$/.test(matched.netAmountUnits??'')||!/^\d+$/.test(matched.feeUnits??'')||
 BigInt(matched.amountUnits)-BigInt(matched.feeUnits)!==BigInt(matched.netAmountUnits)||
 !/^0x[0-9a-f]{64}$/i.test(transactionHash??'')||receipt?.transactionHash?.toLowerCase()!==transactionHash.toLowerCase()||receipt.status!=='0x1'||!/^0x[0-9a-f]+$/i.test(receipt.blockNumber??'')||!Array.isArray(receipt.logs))failMint();
 const canonical=validateReceiveAddress(intent.network,intent.destinationAddress);
 if(canonical.mintRecipientHex!==intent.mintRecipientHex)failMint();
 const transfer='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
 const logs=receipt.logs.filter(l=>l.address?.toLowerCase()===tokens[intent.network]&&l.topics?.length===3&&l.topics[0]?.toLowerCase()===transfer&&l.topics[1]?.toLowerCase()==='0x'+zero&&l.topics[2]?.toLowerCase()==='0x'+canonical.mintRecipientHex&&/^0x[0-9a-f]{64}$/i.test(l.data??'')&&BigInt(l.data)===BigInt(matched.netAmountUnits)&&l.removed!==true&&/^0x[0-9a-f]+$/i.test(l.logIndex??''));
 if(logs.length!==1)failMint();
 return Object.freeze({status:'MINT_VERIFIED',network:intent.network,destinationAddress:canonical.address,transactionHash:receipt.transactionHash,blockNumber:receipt.blockNumber,logIndex:logs[0].logIndex,amountUnits:matched.netAmountUnits,destinationReceiptVerified:true});
}
