/**
 * Independent, unsigned Stellar Testnet transaction preparation.
 * Nothing calls sendTransaction, stores keys or authorizes a transaction.
 * This module never accepts browser fixture identity credentials.
 */
import { Account, Address, BASE_FEE, Contract, Networks, StrKey, TransactionBuilder, nativeToScVal, scValToNative } from '@stellar/stellar-sdk';
import { Api, Server } from '@stellar/stellar-sdk/rpc';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const TESTNET_RPC='https://soroban-testnet.stellar.org';

function validAddress(value,label,{classic=false,contract=false}={}) {
  const isG=typeof value==='string'&&StrKey.isValidEd25519PublicKey(value);
  const isC=typeof value==='string'&&StrKey.isValidContract(value);
  if (classic?!isG:contract?!isC:!isG&&!isC) throw new Error(label+' must be a valid Stellar '+(classic?'G':contract?'C':'G or C')+' address.');
  return value;
}
function bytes32(hex,label) {
  if (typeof hex!=='string'||!/^[a-f0-9]{64}$/.test(hex)||/^0+$/.test(hex)) throw new Error(label+' must be nonzero 32-byte lowercase hexadecimal.');
  return nativeToScVal(Uint8Array.from(Buffer.from(hex,'hex')),{type:'bytes'});
}
function unsignedInteger(v,label) {
  if(typeof v!=='string'||!/^(?:0|[1-9][0-9]*)$/.test(v)||v.length>39) throw new Error(label+' must be a canonical integer string.');
  return BigInt(v);
}
function buildCall(account,network,contract,method,args) {
  return new TransactionBuilder(new Account(account.accountId(),account.sequenceNumber()),{
    networkPassphrase:network, fee:BASE_FEE
  }).addOperation(new Contract(contract).call(method,...args)).setTimeout(90).build();
}
function argsFor(intent,nowSeconds) {
  const sender=validAddress(intent.sender,'sender');
  const senderVal=new Address(sender).toScVal();
  const id=bytes32(intent.paymentId,'payment ID');
  if(intent.action==='refund') return [senderVal,id];
  const commitment=bytes32(intent.commitment,'identity commitment');
  if(intent.action==='claim') return [senderVal,id,commitment,new Address(validAddress(intent.recipient,'recipient')).toScVal()];
  if(intent.action!=='open') throw new Error('Only open, claim and refund can be prepared.');
  const amount=unsignedInteger(intent.amountUnits,'amountUnits');
  if(amount<=0n||amount>=2n**127n) throw new Error('Amount is outside positive i128 range.');
  const expiry=unsignedInteger(intent.expiresAt,'expiresAt');
  if(expiry<=BigInt(nowSeconds)||expiry>BigInt(nowSeconds)+90n*86400n) throw new Error('Expiry must be in the next 90 days.');
  return [senderVal,id,commitment,nativeToScVal(amount,{type:'i128'}),nativeToScVal(expiry,{type:'u64'})];
}

export async function prepareEscrowTransaction(intent,config,options={}) {
  const source=validAddress(intent.source,'transaction fee source',{classic:true});
  const contract=validAddress(config.escrowContract,'escrow contract',{contract:true});
  const token=validAddress(config.tokenContract,'expected token contract',{contract:true});
  const attester=validAddress(config.attester,'expected identity attester');
  const maxFee=unsignedInteger(config.maxFeeStroops??'10000000','maximum fee');
  if(maxFee<=0n||maxFee>100_000_000n) throw new Error('Fee ceiling must be positive and at most 10 XLM.');
  const timestamp=options.nowSeconds??Math.floor(Date.now()/1000);
  const args=argsFor(intent,timestamp);
  // Do not take an RPC URL or network passphrase from untrusted input.
  const rpc=options.rpc??new Server(TESTNET_RPC,{timeout:10_000});
  const network=await rpc.getNetwork();
  if(network.passphrase!==Networks.TESTNET) throw new Error('RPC did not identify itself as Stellar Testnet.');
  const account=await rpc.getAccount(source);
  if(account.accountId()!==source) throw new Error('RPC returned the wrong source account.');
  // The deployed contract must identify the exact configured attester and token.
  const configTx=buildCall(account,Networks.TESTNET,contract,'config',[]);
  const simulation=await rpc.simulateTransaction(configTx);
  if(!Api.isSimulationSuccess(simulation)||Api.isSimulationRestore(simulation)||!simulation.result?.retval) {
    throw new Error('Escrow configuration could not be verified by simulation.');
  }
  const actual=scValToNative(simulation.result.retval);
  if(!Array.isArray(actual)||actual.length!==2||actual[0]!==attester||actual[1]!==token) {
    throw new Error('On-chain escrow configuration differs from the expected attester/token.');
  }
  const raw=buildCall(account,Networks.TESTNET,contract,intent.action,args);
  const prepared=await rpc.prepareTransaction(raw);
  // Simulation can add fee and Soroban auth/footprint. It may NOT change the
  // approved invocation, source, sequence, time bounds or turn it into a signed transaction.
  if(prepared.source!==raw.source || prepared.sequence!==raw.sequence || prepared.networkPassphrase!==Networks.TESTNET ||
      prepared.operations.length!==1 || prepared.operations[0].type!==raw.operations[0].type ||
      prepared.operations[0].source!==raw.operations[0].source ||
      prepared.operations[0].func.toXdr('base64')!==raw.operations[0].func.toXdr('base64') ||
      JSON.stringify(prepared.timeBounds)!==JSON.stringify(raw.timeBounds) || prepared.signatures.length!==0) {
    throw new Error('Prepared transaction changed the authorized intent.');
  }
  if(!/^[0-9]+$/.test(prepared.fee)||BigInt(prepared.fee)>maxFee) throw new Error('Estimated fee exceeds the supplied ceiling.');
  return {
    mode:'prepare-only',network:'testnet',networkPassphrase:Networks.TESTNET,transactionStatus:'not-submitted',
    escrowContract:contract,tokenContract:token,identityAttester:attester,action:intent.action,
    source,sender:intent.sender,paymentId:intent.paymentId,
    ...(intent.action==='open'?{amountUnits:intent.amountUnits,expiresAt:intent.expiresAt,identityCommitment:intent.commitment}:{}),
    ...(intent.action==='claim'?{identityCommitment:intent.commitment,recipient:intent.recipient}:{}),
    feeStroops:prepared.fee,unsignedEnvelopeXdr:prepared.toXDR(),
    requiresIndependentAuthorization:true,
    note:'Unsigned Testnet transaction only; simulation is not a payment or signature, and required sender/recipient/attester authorization must be obtained independently.'
  };
}

async function main() {
  const path=process.argv[2];
  if(!path||process.argv.length!==3) throw new Error('Usage: node api/testnet-prepare.mjs <intent.json>');
  const input=JSON.parse(await readFile(path,'utf8'));
  if(!input.config||!input.intent) throw new Error('Input requires config and intent objects.');
  console.log(JSON.stringify(await prepareEscrowTransaction(input.intent,input.config),null,2));
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main().catch(error=>{console.error('Prepare failed:',error?.message??'unknown error');process.exitCode=1;});
}
