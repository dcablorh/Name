import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelayServer } from './server.mjs';
test('public receipt evidence is historical and separate from actual visitor payments', async () => {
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
  assert.equal(proof.identity,'Temporary Testnet identity; no social-account ownership proof in this receipt.');
  const status=await (await fetch(base+'/api/status')).json();
  assert.equal(status.mode,'testnet');
  assert.equal(status.features.onchain,false);
  assert.equal(Object.hasOwn(status,'balance'),false);
  assert.equal(Object.hasOwn(status,'payments'),false);
 } finally {await new Promise(r=>server.close(r));}
});
