/**
 * Bounded fixture-only live Testnet runner. The only supported payment is one
 * native test XLM between freshly generated service-owned ephemeral accounts.
 * No wallet/account, amount, operation, secret, RPC URL or XDR comes from a visitor.
 */
import { readFile } from 'node:fs/promises';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { rpc, Keypair, Networks, Asset, Address, Operation, Contract, TransactionBuilder,
  BASE_FEE, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { generateSigner } from '../scripts/pq-auth.mjs';
import { authorizeReviewedTestnet } from './pq-stellar.mjs';

export const LIVE_AMOUNT=10_000_000n;
export const LIVE_EXPIRY_SECONDS=180;
const MAX_FEE_STROOPS=100_000_000n;
const TESTNET_RPC='https://soroban-testnet.stellar.org';
const FILES={
  pq:['orbit_pq_account.wasm','9ccd9c9d64ad648dff1b67ea06f4afa2b5e17e83821130d8be421f34a6429548'],
  escrow:['orbit_escrow.wasm','0370ff1272c067d82d114d52e04921d2a964ddf40cf863fe3e0fd54cdcb4bd42']
};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const addr=v=>Address.fromString(v).toScVal();
const bytes=v=>xdr.ScVal.scvBytes(v);
const u64=v=>nativeToScVal(BigInt(v),{type:'u64'});
const i128=v=>nativeToScVal(BigInt(v),{type:'i128'});
const equal=(a,b)=>Buffer.from(a).equals(Buffer.from(b));
const assert=(condition,message)=>{if(!condition) throw new Error(message);};

async function approvedWasm(kind) {
  const [filename,digest]=FILES[kind];
  const wasm=await readFile(new URL('../evidence/contracts/'+filename,import.meta.url));
  assert(createHash('sha256').update(wasm).digest('hex')===digest,'Compiled WASM does not match reviewed artifact');
  return wasm;
}

function transactionIntentMatches(raw,prepared) {
  const original=raw.operations[0],actual=prepared.operations[0];
  const operationMatches=original?.type==='createAccount'
    ? original.destination===actual?.destination&&original.startingBalance===actual?.startingBalance
    : !!(original?.func&&actual?.func&&equal(original.func.toXdr(),actual.func.toXdr()));
  return raw.source===prepared.source && raw.sequence===prepared.sequence &&
    prepared.networkPassphrase===Networks.TESTNET &&
    JSON.stringify(raw.timeBounds)===JSON.stringify(prepared.timeBounds) &&
    prepared.signatures.length===0 && raw.operations.length===1 && prepared.operations.length===1 &&
    raw.operations[0].type===prepared.operations[0].type &&
    raw.operations[0].source===prepared.operations[0].source &&
    operationMatches &&
    /^[0-9]+$/.test(prepared.fee) && BigInt(prepared.fee)<=MAX_FEE_STROOPS;
}

export function verifiedTransfer(result,{asset,escrow,id,from,to,kind}) {
  assert(result.status==='SUCCESS','Transaction did not settle');
  const events=(result.events?.contractEventsXdr??[]).flat().map(e=>JSON.parse(JSON.stringify(e)));
  const transfers=events.filter(e=>e.contract_id===asset&&e.body?.v0?.topics?.[0]?.symbol==='transfer');
  const event=events.filter(e=>e.contract_id===escrow&&e.body?.v0?.topics?.[0]?.symbol===kind);
  assert(transfers.length===1 && event.length===1,'Expected exactly one token transfer and escrow event');
  const t=transfers[0].body.v0;
  assert(t.topics[1]?.address===from && t.topics[2]?.address===to &&
    t.data?.i128===LIVE_AMOUNT.toString(),'Confirmed transfer does not match reviewed demo amount or parties');
  assert(event[0].body.v0.topics[2]?.bytes===id.toString('hex'),'Confirmed escrow event has wrong payment ID');
  return {amount:'1.0000000',asset:'native test XLM',from,to,escrowEvent:kind};
}

export async function createLiveTestnetRunner({onProgress,isActive=()=>true}) {
  assert(typeof onProgress==='function','Progress receiver required');
  const [pqWasm,escrowWasm]=await Promise.all([approvedWasm('pq'),approvedWasm('escrow')]);
  const network=new rpc.Server(TESTNET_RPC,{timeout:25_000});
  const info=await network.getNetwork();
  assert(info.passphrase===Networks.TESTNET&&info.protocolVersion>=30,'Protocol 30 Stellar Testnet required');
  const sender=Keypair.random(),recipient=Keypair.random();
  const signer=generateSigner();
  const id=randomBytes(32),commitment=createHmac('sha256',randomBytes(32)).update('synthetic-alice:'+id.toString('hex')).digest();
  const asset=Asset.native().contractId(Networks.TESTNET);
  let pqAccount,escrow,expires=0,opened=false,settled=false;

  onProgress({sender:sender.publicKey(),recipient:recipient.publicKey(),paymentId:id.toString('hex'),assetContract:asset,
    protocolVersion:info.protocolVersion,step:'Testnet confirmed; created fresh ephemeral accounts'});

  async function fund(key,role) {
    assert(isActive(),'Demo stopped');
    onProgress({step:'Requesting Testnet faucet tokens for '+role});
    try {
      const r=await network.fundAddress(key.publicKey(),'https://friendbot.stellar.org');
      assert(r.status==='SUCCESS'&&/^[a-f0-9]{64}$/.test(r.txHash),'Testnet faucet did not confirm');
      onProgress({transaction:{step:'Fund '+role,hash:r.txHash,status:'SUCCESS',ledger:r.ledger}});
      return;
    } catch {
      // The Friendbot can fund successfully before RPC indexes the returned tx.
      // Resolve by readback only; never call the faucet a second time.
      for(let i=0;i<6;i++) {
        try {
          const funded=await network.getAccount(key.publicKey());
          if(funded.accountId()===key.publicKey()) {
            onProgress({check:{label:'Fresh '+role+' funded (receipt unavailable)',passed:true,method:'Testnet account readback; no hash asserted'}});
            return;
          }
        } catch {/* indexing lag */}
        await wait(2000);
      }
      throw new Error('Testnet faucet funding could not be verified');
    }
  }

  async function rawTx(source,operation) {
    return new TransactionBuilder(await network.getAccount(source.publicKey()),{
      fee:BASE_FEE,networkPassphrase:Networks.TESTNET
    }).addOperation(operation).setTimeout(120).build();
  }

  // No retries or signing a new transaction after a submission with unknown outcome.
  async function submit(raw,prepared,source,step) {
    assert(source.publicKey()===raw.source && transactionIntentMatches(raw,prepared),'Prepared transaction altered reviewed call or fee');
    assert(isActive(),'Demo stopped');
    prepared.sign(source);
    const hash=Buffer.from(prepared.hash()).toString('hex');
    onProgress({step,transaction:{step,hash,status:'SUBMITTING'}});
    let queued;
    try {queued=await network.sendTransaction(prepared);}
    catch {
      onProgress({transaction:{step,hash,status:'UNKNOWN'}});
    }
    if(queued) {
      assert(queued.hash===hash,'RPC returned a different transaction hash');
      if(queued.status!=='PENDING'&&queued.status!=='DUPLICATE') {
        onProgress({transaction:{step,hash,status:'REJECTED'}});
        throw new Error(step+' not accepted by Testnet');
      }
    }
    for(let attempt=0;attempt<30;attempt++) {
      let result;
      try {result=await network.getTransaction(hash);} catch {await wait(2000);continue;}
      if(result.status==='SUCCESS'||result.status==='FAILED'){
        onProgress({transaction:{step,hash,status:result.status,ledger:result.ledger}});
        assert(result.status==='SUCCESS',step+' confirmed failed');
        return {result,hash,ledger:result.ledger};
      }
      await wait(2000);
    }
    onProgress({transaction:{step,hash,status:'UNKNOWN'}});
    throw new Error(step+' confirmation unavailable; no automatic resubmission');
  }

  async function transact(source,op,step) {
    const raw=await rawTx(source,op);
    return submit(raw,await network.prepareTransaction(raw),source,step);
  }

  async function deploy(wasm,args,label) {
    const uploaded=await transact(sender,Operation.uploadContractWasm({wasm}),label+' WASM');
    const wasmHash=scValToNative(uploaded.result.returnValue);
    assert(equal(wasmHash,createHash('sha256').update(wasm).digest()),'Uploaded WASM hash mismatch');
    const deployed=await transact(sender,Operation.createCustomContract({
      address:Address.fromString(sender.publicKey()),wasmHash,constructorArgs:args
    }),label+' deploy');
    const contract=scValToNative(deployed.result.returnValue);
    assert(typeof contract==='string'&&contract.startsWith('C'),'Unexpected contract address');
    return contract;
  }

  async function readOnly(contract,method,args) {
    const sim=await network.simulateTransaction(await rawTx(sender,new Contract(contract).call(method,...args)));
    assert(rpc.Api.isSimulationSuccess(sim)&&sim.result?.retval,'Testnet readback failed');
    return scValToNative(sim.result.retval);
  }

  async function checkPayment(status,payout=null) {
    const value=await readOnly(escrow,'get',[addr(sender.publicKey()),bytes(id)]);
    assert(value&&value.sender===sender.publicKey()&&value.amount===LIVE_AMOUNT&&
      equal(value.commitment,commitment)&&BigInt(value.expires_at)===BigInt(expires)&&value.status?.[0]===status,
      'Contract payment readback mismatch');
    assert(value.recipient===payout,'Wrong contract recipient');
  }

  async function readClock() {
    const value=Number((await network.getHealth()).latestLedgerCloseTime);
    assert(Number.isSafeInteger(value)&&value>0,'Testnet ledger clock unavailable');
    return value;
  }

  async function expectRejected(source,op,label) {
    const sim=await network.simulateTransaction(await rawTx(source,op),undefined,'enforce');
    assert(rpc.Api.isSimulationError(sim),label+' unexpectedly accepted');
    onProgress({check:{label,passed:true,method:'Testnet enforce-auth simulation'}});
  }

  function invocation(contract,method,args) {
    return new xdr.SorobanAuthorizedInvocation({
      function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({contractAddress:Address.fromString(contract).toScAddress(),functionName:method,args})
      ),subInvocations:[]
    });
  }

  return {
    async open() {
      assert(!opened,'Already opened');
      await fund(sender,'sender');
      // One faucet request only. The original temporary sender provides the
      // recipient's separate classic account reserve and testnet fee balance.
      const create=await rawTx(sender,Operation.createAccount({destination:recipient.publicKey(),startingBalance:'5'}));
      await submit(create,create,sender,'Fund temporary recipient (5 test XLM reserve/fees)');
      pqAccount=await deploy(pqWasm,[bytes(signer.publicKey)],'ML-DSA account');
      escrow=await deploy(escrowWasm,[addr(pqAccount),addr(asset)],'Identity escrow');
      onProgress({pqAccount,escrow});
      const owner=await readOnly(pqAccount,'owner',[]);
      assert(equal(owner,signer.publicKey),'Attester public key mismatch');
      const config=await readOnly(escrow,'config',[]);
      assert(config?.[0]===pqAccount&&config?.[1]===asset,'Escrow configuration mismatch');
      expires=await readClock()+LIVE_EXPIRY_SECONDS;
      const result=await transact(sender,new Contract(escrow).call('open',
        addr(sender.publicKey()),bytes(id),bytes(commitment),i128(LIVE_AMOUNT),u64(expires)),'Deposit 1 test XLM');
      const transfer=verifiedTransfer(result.result,{asset,escrow,id,from:sender.publicKey(),to:escrow,kind:'opened'});
      await checkPayment('Pending');
      opened=true;
      return {escrow,pqAccount,expiresAt:new Date(expires*1000).toISOString(),depositHash:result.hash,transfer};
    },
    async claim() {
      assert(opened&&!settled,'No pending demo escrow');
      await checkPayment('Pending');
      assert(await readClock()<expires,'Expired; use refund after expiry');
      const args=[addr(sender.publicKey()),bytes(id),bytes(commitment),addr(recipient.publicKey())];
      const reviewed=invocation(escrow,'claim',args);
      const unsigned=await rawTx(recipient,new Contract(escrow).call('claim',...args));
      const sim=await network.simulateTransaction(unsigned,undefined,'record');
      assert(rpc.Api.isSimulationSuccess(sim)&&sim.result?.auth,'Could not record claim authorization');
      const latest=Number(sim.latestLedger);
      let pqCount=0,sourceCount=0;
      const auth=[];
      for(const entry of sim.result.auth) {
        assert(equal(entry.rootInvocation.toXdr(),reviewed.toXdr()),'Unexpected claim invocation');
        if(entry.credentials.type==='sorobanCredentialsSourceAccount'){sourceCount++;auth.push(entry);continue;}
        assert(entry.credentials.type==='sorobanCredentialsAddressV2','Unexpected credential type');
        assert(Address.fromScAddress(entry.credentials.addressV2.address).toString()===pqAccount,'Unexpected attester');
        auth.push(await authorizeReviewedTestnet({entry,reviewedInvocation:reviewed,account:pqAccount,
          latestLedger:latest,expiresLedger:latest+30,signer}));
        pqCount++;
      }
      assert(pqCount===1&&sourceCount===1,'Expected one attester and one recipient authorization');
      const invalidAuth=auth.map(entry=>{
        if(entry.credentials.type!=='sorobanCredentialsAddressV2')return entry;
        const creds=entry.credentials.addressV2;
        const sig=Buffer.from(creds.signature.bytes.toXdrObject());
        sig[0]^=1;
        return new xdr.SorobanAuthorizationEntry({
          rootInvocation:entry.rootInvocation,
          credentials:xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({...creds,signature:bytes(sig)}))
        });
      });
      const op=auth=>Operation.invokeContractFunction({contract:escrow,function:'claim',args,auth});
      await expectRejected(recipient,op(invalidAuth),'Tampered ML-DSA signature rejected');
      const raw=await rawTx(recipient,op(auth));
      const valid=await network.simulateTransaction(raw,undefined,'enforce');
      assert(rpc.Api.isSimulationSuccess(valid),'Authentic ML-DSA authorization rejected');
      onProgress({check:{label:'Authentic ML-DSA authorization accepted',passed:true,method:'Testnet enforce-auth simulation'}});
      const prepared=rpc.assembleTransaction(raw,valid).build();
      assert(prepared.operations[0].auth.length===auth.length&&auth.every((entry,i)=>equal(entry.toXdr(),prepared.operations[0].auth[i].toXdr())),
        'Prepared claim altered reviewed authorization');
      const result=await submit(raw,prepared,recipient,'Claim with ML-DSA-65');
      const transfer=verifiedTransfer(result.result,{asset,escrow,id,from:escrow,to:recipient.publicKey(),kind:'settled'});
      await checkPayment('Claimed',recipient.publicKey());
      settled=true;
      // This is a read-only negative check, never another submission.
      try {
        const duplicate=await network.simulateTransaction(await rawTx(recipient,new Contract(escrow).call('claim',...args)),undefined,'record');
        const rejected=rpc.Api.isSimulationError(duplicate);
        const text=String(duplicate.error??'');
        const notPending=rejected&&(/Error\(Contract,\s*#?5\)|Contract[#\s]*5|NotPending/.test(text));
        onProgress({check:{label:'Duplicate claim rejected by contract',passed:notPending,method:'Fresh Testnet simulation'}});
      } catch {
        onProgress({check:{label:'Duplicate claim rejection could not be verified',passed:false,method:'Fresh Testnet simulation unavailable'}});
      }
      return {settleHash:result.hash,transfer,postQuantumVerified:true};
    },
    async refund() {
      assert(opened&&!settled,'No pending demo escrow');
      await checkPayment('Pending');
      assert(await readClock()>=expires,'Wait until the actual Testnet ledger reaches expiry');
      const result=await transact(sender,new Contract(escrow).call('refund',addr(sender.publicKey()),bytes(id)),'Refund 1 test XLM');
      const transfer=verifiedTransfer(result.result,{asset,escrow,id,from:escrow,to:sender.publicKey(),kind:'settled'});
      await checkPayment('Refunded');
      settled=true;
      return {settleHash:result.hash,transfer,postQuantumVerified:false};
    }
  };
}
