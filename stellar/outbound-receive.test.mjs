import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,StrKey} from '@stellar/stellar-sdk';
import {Keypair as SolanaKeypair} from '@solana/web3.js';
import {previewReceiveIntent,verifyOutboundMessage,validateReceiveAddress} from './outbound-receive.mjs';
import {CCTP_TESTNET} from '../api/real-cctp-testnet.mjs';

const E='0x52908400098527886E0F7030069857D2E4169EE7',S='0x'+'12'.repeat(32),SOL=SolanaKeypair.generate().publicKey.toBase58();
const inputs={asset:'USDC',amount:'4.123456'};
test('address-only review distinguishes four networks without wallet connection or payout claim',()=>{
 for(const [network,address,domain] of [['base-sepolia',E,6],['monad-testnet',E,15],['solana-devnet',SOL,5],['sui-testnet',S,8]]){
  const p=previewReceiveIntent({network,address,...inputs});
  assert.equal(p.status,'ADDRESS_VALIDATED_NOT_PAYABLE');assert.equal(p.destinationDomain,domain);
  assert.equal(p.sourceAmountUnits,'41234560');assert.equal(p.destinationGrossUnits,'4123456');
  assert.equal(p.requiresDestinationWalletConnection,false);assert.equal(p.canSubmit,false);assert.equal(p.liveDeliveryVerified,false);
  assert.match(p.mintRecipientHex,/^[a-f0-9]{64}$/);
  if(network==='solana-devnet')assert.notEqual(p.associatedTokenAccount,SOL);
  if(network==='sui-testnet')assert.equal(p.deliveryMode,'sponsored-relayer-required');
 }
});
test('refuses wrong chain, asset, checksums, zero addresses and unrepresentable Stellar decimals',()=>{
 for(const bad of [{network:'mainnet',address:E},{network:'base-sepolia',address:S},{network:'sui-testnet',address:E},{network:'base-sepolia',address:'0x52908400098527886e0F7030069857D2E4169EE7'},{network:'base-sepolia',address:'0x'+'0'.repeat(40)},{network:'solana-devnet',address:'1'.repeat(32)},{network:'sui-testnet',address:'0x'+'0'.repeat(64)},{network:'base-sepolia',address:E,asset:'XLM'},{network:'base-sepolia',address:E,amount:'4.1234567'},{network:'base-sepolia',address:E,amount:'25.000001'}]) assert.throws(()=>previewReceiveIntent({...inputs,...bad}));
 assert.equal(validateReceiveAddress('base-sepolia',E.toLowerCase()).address,E);
});
test('exact CCTP message review checks destination/domain/amount/token/caller/fee/hook and never claims mint',()=>{
 const intent=previewReceiveIntent({network:'base-sepolia',address:E,...inputs});
 const source=Keypair.random().publicKey(),dest='ab'.repeat(32),hook='121314',maxFee='1000';
 const options={sourceWallet:source,destinationMessengerHex:dest,expectedHookHex:hook,maxFeeUnits:maxFee};
 const b=Buffer.alloc(376+hook.length/2);
 const put=(offset,hex)=>Buffer.from(hex,'hex').copy(b,offset),word=(v)=>BigInt(v).toString(16).padStart(64,'0');
 b.writeUInt32BE(1,0);b.writeUInt32BE(27,4);b.writeUInt32BE(6,8);put(12,'cd'.repeat(32));
 put(44,Buffer.from(StrKey.decodeContract(CCTP_TESTNET.stellarMinter)).toString('hex'));put(76,dest);
 b.writeUInt32BE(2000,140);b.writeUInt32BE(2000,144);b.writeUInt32BE(1,148);
 put(152,Buffer.from(StrKey.decodeContract('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA')).toString('hex'));
 put(184,intent.mintRecipientHex);put(216,word(intent.destinationGrossUnits));put(248,Buffer.from(StrKey.decodeEd25519PublicKey(source)).toString('hex'));
 put(280,word(maxFee));put(312,word(500));put(376,hook);
 const result=verifyOutboundMessage('0x'+b.toString('hex'),intent,options);
 assert.equal(result.status,'MESSAGE_MATCHED_NOT_MINTED');assert.equal(result.netAmountUnits,'4122956');assert.equal(result.destinationReceiptVerified,false);
 for(const offset of [3,7,11,12,44,76,108,143,147,151,152,184,216,248,280,312,376]){
  const tampered=Buffer.from(b);tampered[offset]^=offset===12?0xcd:1;
  if(offset===12)tampered.fill(0,12,44);
  if(offset===147)tampered.writeUInt32BE(1000,144);
  assert.throws(()=>verifyOutboundMessage('0x'+tampered.toString('hex'),intent,options),{code:'RECEIVE_MESSAGE_MISMATCH'});
 }
 assert.throws(()=>verifyOutboundMessage('0x'+b.toString('hex'),{...intent,destinationAddress:'0x'+'34'.repeat(20)},options),{code:'RECEIVE_INTENT_MISMATCH'});
});

test('EVM native mint verification rejects wrong chain, token, address, amount, failure and duplicate log',async()=>{
 const {verifyOutboundEvmMint}=await import('./outbound-receive.mjs');
 const intent=previewReceiveIntent({network:'base-sepolia',address:E,asset:'USDC',amount:'1'});
 const matched={status:'MESSAGE_MATCHED_NOT_MINTED',network:intent.network,destinationAddress:intent.destinationAddress,amountUnits:'1000000',feeUnits:'52629',netAmountUnits:'947371'};
 const transactionHash='0x'+'ab'.repeat(32);
 const log={address:'0x036cbd53842c5426634e7929541ec2318f3dcf7e',topics:['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef','0x'+'0'.repeat(64),'0x'+intent.mintRecipientHex],data:'0x'+(947371n).toString(16).padStart(64,'0'),logIndex:'0x4'};
 const receipt={status:'0x1',transactionHash,blockNumber:'0x4a8a5e9',logs:[log]};
 const input={chainId:84532,receipt,transactionHash,intent,matched};
 assert.equal(verifyOutboundEvmMint(input).destinationReceiptVerified,true);
 for(const change of [{chainId:10143},{receipt:{...receipt,status:'0x0'}},{transactionHash:'0x'+'ff'.repeat(32)},{receipt:{...receipt,logs:[log,log]}},{receipt:{...receipt,logs:[{...log,address:'0x'+'ab'.repeat(20)}]}},{receipt:{...receipt,logs:[{...log,data:'0x'+'0'.repeat(64)}]}},{receipt:{...receipt,logs:[{...log,topics:[...log.topics.slice(0,2),'0x'+'ff'.repeat(32)]}]}},{matched:{...matched,feeUnits:'0'}}])assert.throws(()=>verifyOutboundEvmMint({...input,...change}),{code:'RECEIVE_MINT_MISMATCH'});
});
