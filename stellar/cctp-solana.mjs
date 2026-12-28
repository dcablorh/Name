/** Circle CCTP V2 Solana DEVNET -> Stellar TESTNET, Standard only.
 * Prepare/check only: no seed, signer, faucet, or broadcast in this module.
 * ABI/account order from Circle official V2 program and reference sample:
 * https://github.com/circlefin/solana-cctp-contracts/tree/master/programs/v2
 * https://github.com/circlefin/circle-cctp-crosschain-transfer/blob/master/src/lib/solana-utils.ts
 */
import {createHash} from 'node:crypto';
import {Connection,PublicKey,Transaction,TransactionInstruction,VersionedTransaction,SystemProgram} from '@solana/web3.js';
import {StrKey} from '@stellar/stellar-sdk';
import {ApiError} from '../api/identity.mjs';
import {readStellarCctpReadiness,readStandardFee,trustlineCheck,readIrisAttestation,prepareStellarMintFromAttestation} from '../api/real-cctp-testnet.mjs';
export const SOLANA_CCTP=Object.freeze({
 sourceChain:'solana-devnet',sourceDomain:5,destinationDomain:27,
 rpc:'https://api.devnet.solana.com',genesis:'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
 mint:'4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
 messenger:'CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe',
 transmitter:'CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC',
 stellarForwarder:'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
 stellarMessenger:'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
 tokenProgram:'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',associatedTokenProgram:'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
 finalityThreshold:2000,decimals:6
});
const pub=v=>new PublicKey(v),T=pub(SOLANA_CCTP.messenger),M=pub(SOLANA_CCTP.transmitter),USDC=pub(SOLANA_CCTP.mint),TOKEN=pub(SOLANA_CCTP.tokenProgram),ATA=pub(SOLANA_CCTP.associatedTokenProgram);
const forward=Buffer.from(StrKey.decodeContract(SOLANA_CCTP.stellarForwarder)),remote=Buffer.from(StrKey.decodeContract(SOLANA_CCTP.stellarMessenger));
const assert=(ok,msg)=>{if(!ok)throw new ApiError(409,'CCTP_SOLANA_REVIEW',msg);};
const disc=s=>createHash('sha256').update(s).digest().subarray(0,8);
const sha=x=>createHash('sha256').update(x).digest('hex');
const hex=x=>Buffer.from(x).toString('hex');
const pda=(program,label,...seeds)=>PublicKey.findProgramAddressSync([Buffer.from(label),...seeds],program)[0];
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
const MAX_AMOUNT=25_000_000n,MAX_SOL_COST=10_000_000; // 25 test USDC, 0.01 test SOL including event rent
const DEVNET_CLIENT=()=>new Connection(SOLANA_CCTP.rpc,{commitment:'finalized',disableRetryOnRateLimit:true,fetch:(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(12_000)})});
function wallet(v,name){assert(typeof v==='string'&&v.length>=32&&v.length<=44,name+' invalid');const p=pub(v);assert(p.toBase58()===v&&PublicKey.isOnCurve(p.toBytes())&&!p.equals(SystemProgram.programId),name+' must be a canonical Ed25519 wallet public key');return p;}
function int(v,name){assert(typeof v==='string'&&/^(?:0|[1-9][0-9]{0,19})$/.test(v),name+' must be decimal base-unit string');return BigInt(v);}
function inputs(input){
 const source=wallet(input.source,'Source'),event=wallet(input.eventAccount,'Message event account');assert(!source.equals(event),'Event key must be separate from source');
 const recipient=input.recipient;assert(typeof recipient==='string'&&StrKey.isValidEd25519PublicKey(recipient),'Recipient must be a classic Stellar Testnet G-address');
 const amount=int(input.amountUnits,'Amount'),fee=int(input.maxFeeUnits,'Fee');assert(amount>0n&&amount<=MAX_AMOUNT&&fee===0n,'Testnet amount outside bounded range or nonzero fee (zero-fee Standard only)');
 return {source,event,recipient,amount,fee};
}
export function solanaForwardHook(recipient){
 assert(StrKey.isValidEd25519PublicKey(recipient),'Invalid Stellar G-address');const r=Buffer.from(recipient,'ascii'),b=Buffer.alloc(32+r.length);b.writeUInt32BE(r.length,28);r.copy(b,32);return b;
}
export function solanaBurnPdas(source){
 const owner=typeof source==='string'?wallet(source,'Source'):source;
 return {senderAuthority:pda(T,'sender_authority'),sourceAta:PublicKey.findProgramAddressSync([owner.toBuffer(),TOKEN.toBuffer(),USDC.toBuffer()],ATA)[0],denylist:pda(T,'denylist_account',owner.toBuffer()),messageTransmitter:pda(M,'message_transmitter'),tokenMessenger:pda(T,'token_messenger'),remoteTokenMessenger:pda(T,'remote_token_messenger',Buffer.from('27')),tokenMinter:pda(T,'token_minter'),localToken:pda(T,'local_token',USDC.toBuffer()),eventAuthority:pda(T,'__event_authority')};
}
export function buildSolanaBurnInstruction(input){
 const {source,event,recipient,amount,fee}=inputs(input),p=solanaBurnPdas(source),hook=solanaForwardHook(recipient);
 const data=Buffer.concat([disc('global:deposit_for_burn_with_hook'),u64(amount),u32(27),forward,forward,u64(fee),u32(2000),u32(hook.length),hook]);
 const k=(pubkey,isSigner=false,isWritable=false)=>({pubkey,isSigner,isWritable});
 return new TransactionInstruction({programId:T,data,keys:[
 k(source,true),k(source,true,true),k(p.senderAuthority),k(p.sourceAta,false,true),k(p.denylist),k(p.messageTransmitter,false,true),k(p.tokenMessenger),k(p.remoteTokenMessenger),k(p.tokenMinter),k(p.localToken,false,true),k(USDC,false,true),k(event,true,true),k(M),k(T),k(TOKEN),k(SystemProgram.programId),k(p.eventAuthority),k(T)
 ]});
}
async function requireDevnet(connection){assert(await connection.getGenesisHash()===SOLANA_CCTP.genesis,'RPC is not exact Solana Devnet');}
function mintOk(a){assert(a?.owner.equals(TOKEN)&&a.data.length===82&&a.data[44]===6&&a.data[45]===1,'Official Devnet USDC SPL mint is unavailable');}
async function verifyProgramConfig(connection,p){
 const accounts=await connection.getMultipleAccountsInfo([T,M,USDC,p.remoteTokenMessenger,p.localToken,p.tokenMessenger,p.tokenMinter,p.messageTransmitter],'finalized');
 const [t,m,mint,remoteAccount,local,messenger,minter,transmitter]=accounts;
 assert(t?.executable&&m?.executable,'Circle V2 programs unavailable');mintOk(mint);
 assert(remoteAccount?.owner.equals(T)&&remoteAccount.data.length>=44&&Buffer.from(remoteAccount.data.subarray(0,8)).equals(disc('account:RemoteTokenMessenger'))&&remoteAccount.data.readUInt32LE(8)===27&&Buffer.from(remoteAccount.data.subarray(12,44)).equals(remote),'Circle Devnet remote messenger does not target official Stellar Testnet');
 assert(local?.owner.equals(T)&&messenger?.owner.equals(T)&&minter?.owner.equals(T)&&transmitter?.owner.equals(M),'Circle CCTP V2 configuration incomplete');
}
export async function readSolanaRouteReadiness({connection=DEVNET_CLIENT(),fetchImpl=fetch}={}){
 const stages=[['Solana Devnet network',()=>requireDevnet(connection)],['Circle Devnet program/mint/domain27 configuration',()=>verifyProgramConfig(connection,solanaBurnPdas(SystemProgram.programId))],['Circle zero Standard fee',()=>readStandardFee({sourceDomain:5,fetchImpl})],['Stellar Testnet CCTP contracts',()=>readStellarCctpReadiness({fetchImpl})]];
 const outcomes=await Promise.allSettled(stages.map(([,fn])=>fn()));
 const unavailable=stages.filter((_,i)=>outcomes[i].status!=='fulfilled').map(([name])=>name);
 if(unavailable.length)return {ready:false,sourceChain:SOLANA_CCTP.sourceChain,sourceDomain:5,reason:'Could not verify: '+unavailable.join(', ')+'.'};
 return {ready:true,sourceChain:SOLANA_CCTP.sourceChain,sourceDomain:5,destinationDomain:27,sourceToken:SOLANA_CCTP.mint,gasSymbol:'SOL',protocolFee:0,gasIncluded:false,liveBurnMintVerified:false};
}
function tokenBalance(a,source){
 assert(a?.owner.equals(TOKEN)&&a.data.length===165&&a.data.subarray(0,32).equals(USDC.toBuffer())&&a.data.subarray(32,64).equals(source.toBuffer())&&a.data[108]===1,'Official source USDC associated token account missing or frozen');
 return a.data.readBigUInt64LE(64);
}
export async function prepareSolanaBurn(input,{connection=DEVNET_CLIENT(),fetchImpl=fetch}={}){
 const i=inputs(input),p=solanaBurnPdas(i.source);await requireDevnet(connection);await Promise.all([verifyProgramConfig(connection,p),readStandardFee({sourceDomain:5,fetchImpl}),readStellarCctpReadiness({fetchImpl}),trustlineCheck(i.recipient,i.amount,fetchImpl)]);
 const [ata,event,owner,block]=await Promise.all([connection.getAccountInfo(p.sourceAta,'finalized'),connection.getAccountInfo(i.event,'finalized'),connection.getAccountInfo(i.source,'finalized'),connection.getLatestBlockhash('finalized')]);
 assert(tokenBalance(ata,i.source)>=i.amount,'Insufficient Devnet USDC');assert(!event,'Message event account must be a fresh client-owned key');assert(owner?.owner.equals(SystemProgram.programId)&&!owner.executable,'Source must be a funded Devnet account');
 const tx=new Transaction({feePayer:i.source,blockhash:block.blockhash,lastValidBlockHeight:block.lastValidBlockHeight}).add(buildSolanaBurnInstruction(input));
 const message=tx.compileMessage(),hook=solanaForwardHook(i.recipient);
 // MessageSent account: Anchor discriminator, rent payer, unix timestamp, vec length,
 // CCTP v2 header (148), burn body (228), and exact recipient hook.
 const [fee,rent]=await Promise.all([connection.getFeeForMessage(message,'finalized'),connection.getMinimumBalanceForRentExemption(8+32+8+4+148+228+hook.length,'finalized')]);
 assert(Number.isSafeInteger(fee.value)&&fee.value>0&&Number.isSafeInteger(rent)&&rent>0&&fee.value+rent<=MAX_SOL_COST,'Devnet fee/rent unavailable or exceeds 0.01 test SOL');
 assert(owner.lamports>=fee.value+rent,'Insufficient Devnet SOL for network fee and event rent');
 const simulated=await connection.simulateTransaction(new VersionedTransaction(message),{sigVerify:false,commitment:'confirmed',replaceRecentBlockhash:false});
 assert(simulated?.value&&simulated.value.err===null,'Circle burn simulation failed; no transaction prepared');
 return {status:'BURN_READY_UNSIGNED',sourceChain:SOLANA_CCTP.sourceChain,sourceDomain:5,destinationDomain:27,asset:'Devnet USDC',source:i.source.toBase58(),recipient:i.recipient,eventAccount:i.event.toBase58(),amountUnits:i.amount.toString(),sourceAmountUnits:i.amount.toString(),stellarDestinationUnits:(i.amount*10n).toString(),protocolFeeUnits:'0',maxFeeUnits:i.fee.toString(),sourceAta:p.sourceAta.toBase58(),programId:T.toBase58(),mint:USDC.toBase58(),forwarder:SOLANA_CCTP.stellarForwarder,finalityThreshold:2000,unsignedTransaction:tx.serialize({requireAllSignatures:false,verifySignatures:false}).toString('base64'),messageSha256:sha(message.serialize()),blockhash:block.blockhash,lastValidBlockHeight:block.lastValidBlockHeight,feeLamports:String(fee.value),eventRentLamports:String(rent),requiresExternalWalletSignatures:[i.source.toBase58(),i.event.toBase58()],submission:'not-submitted'};
}
export async function verifySolanaBurn(input,{connection=DEVNET_CLIENT()}={}){
 const i=inputs(input),signature=input.signature;assert(typeof signature==='string'&&/^[1-9A-HJ-NP-Za-km-z]{85,88}$/.test(signature),'Invalid Solana transaction signature');
 await requireDevnet(connection);
 const r=await connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
 if(!r)return {status:'SOURCE_PENDING',sourceChain:SOLANA_CCTP.sourceChain,sourceTxHash:signature};
 assert(r.meta&&r.meta.err===null&&r.version==='legacy','Source burn failed or is not the reviewed legacy format');
 const msg=r.transaction.message,sigs=r.transaction.signatures;assert(sigs.length===2&&sigs[0]===signature,'Source transaction signatures differ');
 const signed=Transaction.populate(msg,sigs);assert(signed.verifySignatures()&&signed.feePayer.equals(i.source),'Invalid source wallet/event signatures');
 const exact=new Transaction({feePayer:i.source,recentBlockhash:msg.recentBlockhash}).add(buildSolanaBurnInstruction(input));
 assert(Buffer.from(msg.serialize()).equals(Buffer.from(exact.compileMessage().serialize())),'Source transaction does not exactly match reviewed CCTP burn');
 assert(Number.isSafeInteger(r.meta.fee)&&r.meta.fee>=0&&r.meta.fee<=MAX_SOL_COST,'Source fee out of bounds');
 const keys=msg.accountKeys,p=solanaBurnPdas(i.source),ataIndex=keys.findIndex(k=>k.equals(p.sourceAta)),eventIndex=keys.findIndex(k=>k.equals(i.event));
 const balance=(rows)=>{const found=(rows??[]).filter(b=>b.accountIndex===ataIndex&&b.mint===SOLANA_CCTP.mint&&b.owner===i.source.toBase58()&&b.uiTokenAmount.decimals===6);assert(found.length===1,'Source token balance records missing');return int(found[0].uiTokenAmount.amount,'Token balance');};
 assert(balance(r.meta.preTokenBalances)-balance(r.meta.postTokenBalances)===i.amount,'Confirmed source USDC burn amount differs');
 const prior=r.meta.preBalances[eventIndex],after=r.meta.postBalances[eventIndex];
 assert(prior===0&&Number.isSafeInteger(after)&&after>0&&after+r.meta.fee<=MAX_SOL_COST,'Event account rent exceeds review bounds');
 return {status:'SOURCE_FINALIZED',sourceChain:SOLANA_CCTP.sourceChain,sourceDomain:5,sourceTxHash:signature,sourceMessengerBytes:hex(T.toBuffer()),sourceTokenBytes:hex(USDC.toBuffer()),sourceWalletBytes:hex(i.source.toBuffer()),source:i.source.toBase58(),recipient:i.recipient,amountUnits:i.amount.toString(),maxFeeUnits:i.fee.toString(),eventAccount:i.event.toBase58(),slot:r.slot,feeLamports:String(r.meta.fee),eventRentLamports:String(after)};
}

export async function readSolanaCctpAttestation(txHash,intent,options={}){
 const checked=await verifySolanaBurn({...intent,signature:txHash},options);
 if(checked.status!=='SOURCE_FINALIZED')return checked;
 return readIrisAttestation(5,txHash,checked,{fetchImpl:options.fetchImpl??fetch});
}
export async function prepareSolanaCctpMint(txHash,intent,options={}){
 const checked=await readSolanaCctpAttestation(txHash,intent,options);
 return prepareStellarMintFromAttestation(checked,{recipient:intent.recipient,amountUnits:intent.amountUnits},options);
}
