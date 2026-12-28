import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifiedTransfer } from './live-testnet-runner.mjs';

const params={asset:'native-test-asset',escrow:'test-escrow',id:Buffer.alloc(32,5),from:'fixture-sender',to:'test-escrow',kind:'opened'};
function result(overrides={}) {
  const {amount='10000000',recipient=params.to,paymentId=params.id.toString('hex'),status='SUCCESS'}=overrides;
  return {status,events:{contractEventsXdr:[[
    {contract_id:params.asset,body:{v0:{topics:[{symbol:'transfer'},{address:params.from},{address:recipient}],data:{i128:amount}}}},
    {contract_id:params.escrow,body:{v0:{topics:[{symbol:params.kind},{address:params.from},{bytes:paymentId}]}}}
  ]]}};
}
test('receipt verifier checks exact native test token movement and escrow payment ID',()=>{
  assert.deepEqual(verifiedTransfer(result(),params),{amount:'1.0000000',asset:'native test XLM',
    from:params.from,to:params.to,escrowEvent:'opened'});
});
test('receipt verifier rejects unrelated or altered movement, amount, status and duplicate event',()=>{
  for(const changes of [{amount:'10000001'},{recipient:'different'},{paymentId:'0'.repeat(64)},{status:'FAILED'}]) {
    assert.throws(()=>verifiedTransfer(result(changes),params));
  }
  const duplicate=result();duplicate.events.contractEventsXdr[0].push(duplicate.events.contractEventsXdr[0][0]);
  assert.throws(()=>verifiedTransfer(duplicate,params));
  const badAsset=result();badAsset.events.contractEventsXdr[0][0].contract_id='different-asset';
  assert.throws(()=>verifiedTransfer(badAsset,params));
});
