import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelayServer } from './server.mjs';
test('public receipt evidence is separate from simulated balance and payment history', async () => {
 const server=createRelayServer();
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try {
  const base='http://127.0.0.1:'+server.address().port;
  const proofRes=await fetch(base+'/api/evidence');
  assert.equal(proofRes.status,200);
  assert.equal(proofRes.headers.get('set-cookie'),null);
  const proof=await proofRes.json();
  assert.equal(proof.verified,true);
  assert.equal(proof.network,'Stellar Testnet');
  assert.equal(proof.asset,'native test XLM');
  assert.equal(proof.amount,'1.0000000');
  assert.match(proof.claimHash,/^[a-f0-9]{64}$/);
  assert.equal(proof.identity,'synthetic fixture, no live OAuth');
  const status=await (await fetch(base+'/api/status')).json();
  assert.equal(status.mode,'sandbox');
  assert.equal(status.features.onchain,false);
  assert.equal(status.balance,'250.00');
 } finally {await new Promise(r=>server.close(r));}
});
