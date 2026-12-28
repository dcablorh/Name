import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,Transaction,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import {StrKey,Address,xdr} from '@stellar/stellar-sdk';
import {SOLANA_CCTP,buildSolanaBurnInstruction,solanaForwardHook,solanaBurnPdas,prepareSolanaBurn,verifySolanaBurn,readSolanaCctpAttestation,readSolanaRouteReadiness} from './cctp-solana.mjs';
const sender=Keypair.generate(),event=Keypair.generate(),recipient=StrKey.encodeEd25519PublicKey(Buffer.alloc(32,7)),source=sender.publicKey.toBase58(),eventAccount=event.publicKey.toBase58();
const input={source,recipient,eventAccount,amountUnits:'1000000',maxFeeUnits:'0'};
const blockhash=Keypair.generate().publicKey.toBase58();
const C=SOLANA_CCTP;
const p=solanaBurnPdas(source),T=new PublicKey(C.messenger),M=new PublicKey(C.transmitter),TOKEN=new PublicKey(C.tokenProgram),USDC=new PublicKey(C.mint);
const account=(owner,data=Buffer.alloc(0),executable=false,lamports=1e8)=>({owner,data,executable,lamports});
const mint=Buffer.alloc(82);mint[44]=6;mint[45]=1;
const ata=Buffer.alloc(165);USDC.toBuffer().copy(ata);sender.publicKey.toBuffer().copy(ata,32);ata.writeBigUInt64LE(2000000n,64);ata[108]=1;
const remote=Buffer.alloc(44);createHash('sha256').update('account:RemoteTokenMessenger').digest().copy(remote,0,0,8);remote.writeUInt32LE(27,8);Buffer.from(StrKey.decodeContract(C.stellarMessenger)).copy(remote,12);
const programConfig=[account(SystemProgram.programId,Buffer.alloc(0),true),account(SystemProgram.programId,Buffer.alloc(0),true),account(TOKEN,mint),account(T,remote),account(T),account(T),account(T),account(M)];
const response=data=>({ok:true,text:async()=>JSON.stringify(data)});
const fetchImpl=async(url,opts)=>{
 if(url.includes('/fees/'))return response([{finalityThreshold:2000,minimumFee:0}]);
 if(url.includes('horizon-testnet'))return response({balances:[{asset_type:'native',balance:'2.0000000'},{asset_code:'USDC',asset_issuer:'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',is_authorized:true,balance:'0.0000000',limit:'25.0000000',buying_liabilities:'0.0000000'}]});
 if(url.includes('soroban-testnet')){const req=JSON.parse(opts.body);return response({result:req.method==='getNetwork'?{passphrase:'Test SDF Network ; September 2015'}:{latestLedger:100,entries:req.params.keys.map(key=>({key,liveUntilLedgerSeq:1000}))}});}
 throw Error('unexpected fixture endpoint');
};
function mockConnection(){
 return {getGenesisHash:async()=>C.genesis,getMultipleAccountsInfo:async()=>programConfig,
 getAccountInfo:async pub=>pub.equals(p.sourceAta)?account(TOKEN,ata):pub.equals(event.publicKey)?null:account(SystemProgram.programId),
 getLatestBlockhash:async()=>({blockhash,lastValidBlockHeight:500}),getFeeForMessage:async()=>({value:10000}),getMinimumBalanceForRentExemption:async()=>4000000,
 simulateTransaction:async()=>({value:{err:null}})};
}
test('Solana V2 official instruction encodes domain, both forwarder fields, zero fee, finality, exact hook and required signer accounts',()=>{
 const ix=buildSolanaBurnInstruction(input),d=ix.data,h=solanaForwardHook(recipient);
 assert.equal(ix.programId.toBase58(),C.messenger);assert.equal(ix.keys.length,18);assert.equal(ix.keys[3].pubkey.toBase58(),p.sourceAta.toBase58());
 assert(ix.keys[0].isSigner&&ix.keys[1].isSigner&&ix.keys[11].isSigner);assert.equal(ix.keys[11].pubkey.toBase58(),eventAccount);
 assert.equal(d.subarray(0,8).toString('hex'),createHash('sha256').update('global:deposit_for_burn_with_hook').digest('hex').slice(0,16));
 assert.equal(d.readBigUInt64LE(8),1000000n);assert.equal(d.readUInt32LE(16),27);assert.deepEqual(d.subarray(20,52),Buffer.from(StrKey.decodeContract(C.stellarForwarder)));assert.deepEqual(d.subarray(52,84),d.subarray(20,52));assert.equal(d.readBigUInt64LE(84),0n);assert.equal(d.readUInt32LE(92),2000);assert.equal(d.readUInt32LE(96),h.length);assert.deepEqual(d.subarray(100),h);assert.equal(h.readUInt32BE(28),56);assert.equal(h.subarray(32).toString(),recipient);assert(h.subarray(0,28).every(b=>b===0));
 assert.throws(()=>buildSolanaBurnInstruction({...input,maxFeeUnits:'1'}),/nonzero fee/);assert.throws(()=>buildSolanaBurnInstruction({...input,eventAccount:source}),/separate/);
});
test('mocked funded preflight generates zero signatures and checks Devnet, trustline, rent and simulation',async()=>{
 const connection=mockConnection(),ready=await readSolanaRouteReadiness({connection,fetchImpl});assert.equal(ready.ready,true);
 const r=await prepareSolanaBurn(input,{connection,fetchImpl});assert.equal(r.status,'BURN_READY_UNSIGNED');assert.equal(r.sourceAmountUnits,'1000000');assert.equal(r.stellarDestinationUnits,'10000000');const t=Transaction.from(Buffer.from(r.unsignedTransaction,'base64'));assert.equal(t.signatures.length,2);assert(t.signatures.every(s=>s.signature===null));assert.equal(t.instructions.length,1);
 await assert.rejects(prepareSolanaBurn(input,{connection:{...connection,getGenesisHash:async()=> 'mainnet'},fetchImpl}),/not exact Solana Devnet/);
 await assert.rejects(prepareSolanaBurn(input,{connection:{...connection,getMinimumBalanceForRentExemption:async()=>10000001},fetchImpl}),/fee\/rent/);
 await assert.rejects(prepareSolanaBurn(input,{connection:{...connection,simulateTransaction:async()=>({value:{err:'bad'}})},fetchImpl}),/simulation failed/);
 await assert.rejects(prepareSolanaBurn(input,{connection,fetchImpl:async(url,opts)=>url.includes('horizon-testnet')?response({balances:[]}):fetchImpl(url,opts)}),/trustline/);
});
function localReceipt(){
 const t=new Transaction({feePayer:sender.publicKey,recentBlockhash:blockhash}).add(buildSolanaBurnInstruction(input));t.sign(sender,event);const message=t.compileMessage(),signature=bs58.encode(t.signatures[0].signature),sigs=t.signatures.map(x=>bs58.encode(x.signature)),ataIndex=message.accountKeys.findIndex(k=>k.equals(p.sourceAta)),eventIndex=message.accountKeys.findIndex(k=>k.equals(event.publicKey)),before=message.accountKeys.map(()=>0),after=[...before];after[eventIndex]=4000000;
 const token=amount=>[{accountIndex:ataIndex,mint:C.mint,owner:source,uiTokenAmount:{amount,decimals:6}}];
 return {signature,receipt:{version:'legacy',slot:1,transaction:{message,signatures:sigs},meta:{err:null,fee:10000,preBalances:before,postBalances:after,preTokenBalances:token('2000000'),postTokenBalances:token('1000000')}}};
}
test('actual test-generated wallet signatures and finalized source evidence enforced; changed recipient/amount or fee fails',async()=>{
 const {signature,receipt}=localReceipt(),connection={...mockConnection(),getTransaction:async()=>receipt};const r=await verifySolanaBurn({...input,signature},{connection});assert.equal(r.status,'SOURCE_FINALIZED');assert.equal(r.sourceTokenBytes,USDC.toBuffer().toString('hex'));assert.equal(r.sourceMessengerBytes,T.toBuffer().toString('hex'));
 await assert.rejects(verifySolanaBurn({...input,signature,recipient:StrKey.encodeEd25519PublicKey(Buffer.alloc(32,8))},{connection}),/does not exactly match/);
 await assert.rejects(verifySolanaBurn({...input,signature,amountUnits:'999999'},{connection}),/does not exactly match/);
 await assert.rejects(verifySolanaBurn({...input,signature},{connection:{...connection,getTransaction:async()=>({...receipt,meta:{...receipt.meta,err:'failed'}})}}),/Source burn failed/);
 assert.equal((await readSolanaCctpAttestation(signature,input,{connection:{...connection,getTransaction:async()=>null},fetchImpl:async()=>{throw Error('must not read Iris')}})).status,'SOURCE_PENDING');
 const a=await readSolanaCctpAttestation(signature,input,{connection,fetchImpl:async url=>{assert(url.includes('/v2/messages/5?'));return response({messages:[]});}});assert.equal(a.status,'ATTESTATION_PENDING');
});
