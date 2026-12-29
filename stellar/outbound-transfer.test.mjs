import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as S from '@stellar/stellar-sdk';
import * as Sol from '@solana/web3.js';
import {outboundCall} from './outbound-transfer.mjs';
import {previewReceiveIntent} from './outbound-receive.mjs';
import {verifyOutboundReview} from '../web/device-wallet.js';
globalThis.window={StellarSdk:S,solanaWeb3:Sol};
const source=S.Keypair.random().publicKey(),address='0x'+'12'.repeat(20);
function fixture(step,network='base-sepolia'){
 const intent=previewReceiveIntent({network,address:network==='solana-devnet'?Sol.Keypair.generate().publicKey.toBase58():address,amount:'1',asset:'USDC'}),feeUnits='52629',expirationLedger=7000000;
 const call=outboundCall(intent,source,step,feeUnits,expirationLedger);
 const root=new S.xdr.SorobanAuthorizedInvocation({function:S.xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new S.xdr.InvokeContractArgs({contractAddress:new S.Address(call.contract).toScAddress(),functionName:call.method,args:call.args})),subInvocations:[]});
 const auth=[new S.xdr.SorobanAuthorizationEntry({rootInvocation:root,credentials:S.xdr.SorobanCredentials.sorobanCredentialsSourceAccount()})];
 const tx=new S.TransactionBuilder(new S.Account(source,'100'),{fee:'1000',networkPassphrase:S.Networks.TESTNET}).addOperation(S.Operation.invokeContractFunction({contract:call.contract,function:call.method,args:call.args,auth})).setTimeout(95).build();
 return {...intent,source,step,feeUnits,minReceivedUnits:'947371',expirationLedger,feeStroops:tx.fee,transactionHash:Buffer.from(tx.hash()).toString('hex'),unsignedEnvelopeXdr:tx.toXDR(),expiresAt:new Date(Date.now()+90000).toISOString()};
}
test('client reviews exact approve and burn envelopes for Base and Monad, no key or broadcast',async()=>{
 for(const network of ['base-sepolia','monad-testnet','solana-devnet'])for(const step of ['approve','burn']){
  const r=fixture(step,network);assert.ok(await verifyOutboundReview(r));
  for(const c of [{source:S.Keypair.random().publicKey()},{destinationAddress:'0x'+'ab'.repeat(20)},{feeUnits:'52630'},{network:network==='base-sepolia'?'monad-testnet':'base-sepolia'},{transactionHash:'ab'.repeat(32)},{expiresAt:new Date(Date.now()-1000).toISOString()}])await assert.rejects(verifyOutboundReview({...r,...c}));
 }
});
test('outbound refuses Sui until independently funded destination relay exists',()=>{
 const intent=previewReceiveIntent({network:'sui-testnet',address:'0x'+'ab'.repeat(32),amount:'1',asset:'USDC'});
 assert.throws(()=>outboundCall(intent,source,'burn','50000',7000000),{code:'OUTBOUND_ROUTE'});
});
