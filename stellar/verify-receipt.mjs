import { readFile, writeFile } from 'node:fs/promises';
import { rpc } from '@stellar/stellar-sdk';
import assert from 'node:assert/strict';
const p=new URL('../evidence/testnet-contract-proof.json',import.meta.url);
const receipt=JSON.parse(await readFile(p,'utf8'));
const srv=new rpc.Server('https://soroban-testnet.stellar.org');
const proof={network:'Stellar Testnet',checkedAt:new Date().toISOString(),transfers:[]};
const plans=[
  {prefix:'Open escrow',from:receipt.accounts.sender,to:receipt.escrow,expected:'opened'},
  {prefix:'Claim with genuine',from:receipt.escrow,to:receipt.accounts.recipient,expected:'settled'}
];
for(const plan of plans){
  const tx=receipt.transactions.find(x=>x.step.startsWith(plan.prefix));
  const r=await srv.getTransaction(tx.hash);
  assert.equal(r.status,'SUCCESS');
  const events=r.events.contractEventsXdr.flat().map(e=>JSON.parse(JSON.stringify(e)));
  const transfers=events.filter(e=>e.contract_id===receipt.assetContract&&e.body?.v0?.topics?.[0]?.symbol==='transfer');
  const settled=events.find(e=>e.contract_id===receipt.escrow&&e.body?.v0?.topics?.[0]?.symbol===plan.expected);
  assert.equal(transfers.length,1);
  assert.equal(transfers[0].body.v0.topics[1].address,plan.from);
  assert.equal(transfers[0].body.v0.topics[2].address,plan.to);
  assert.equal(transfers[0].body.v0.data.i128,'10000000');
  assert.equal(settled.body.v0.topics[2].bytes,receipt.paymentId);
  proof.transfers.push({hash:tx.hash,ledger:r.ledger,asset:'native test XLM',amount:'1.0000000',from:plan.from,to:plan.to,escrowEvent:plan.expected});
}
await writeFile(new URL('../evidence/verified-transfers.json',import.meta.url),JSON.stringify(proof,null,2));
console.log(JSON.stringify(proof,null,2));
