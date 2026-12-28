import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Networks} from '@stellar/stellar-sdk';
import {verifyTestnet} from './verify-testnet.mjs';

const manifest=JSON.parse(await readFile(new URL('../evidence/judges-testnet-manifest.json',import.meta.url),'utf8'));
const log=()=>{};
test('judge verifier rejects wrong network before accessing any transaction or contract',async()=>{
 const server={getNetwork:async()=>({passphrase:Networks.PUBLIC,protocolVersion:30}),getTransaction:async()=>{throw Error('must not read')}};
 const report=await verifyTestnet({server,manifest,log});
 assert.equal(report.exitCode,1);assert.equal(report.status,'MISMATCH');assert.equal(report.checks.length,1);assert.match(report.checks[0].reason,/not Stellar Testnet/);
});
test('transport outage is unavailable, never misreported as chain mismatch or success',async()=>{
 const report=await verifyTestnet({server:{getNetwork:async()=>{throw Object.assign(Error('test transport timeout'),{code:'ETIMEDOUT'})}},manifest,log});
 assert.equal(report.exitCode,2);assert.equal(report.status,'UNAVAILABLE');assert.match(report.checks[0].reason,/one retry/);
});
test('receipt retention is unavailable; confirmed wrong ledger is discrepancy',async()=>{
 const wasm={};for(const artifact of Object.values(manifest.artifacts))wasm[artifact.sha256]=await readFile(new URL('../'+artifact.path,import.meta.url));
 let requested=0;const server={getNetwork:async()=>({passphrase:Networks.TESTNET,protocolVersion:30}),getContractWasmByHash:async h=>wasm[h],
 getTransaction:async()=>{requested++;return {status:'NOT_FOUND',oldestLedger:7000000}},getLedgerEntries:async()=>({entries:[]})};
 const report=await verifyTestnet({server,manifest,log});
 assert.equal(requested,10);assert.equal(report.exitCode,2);assert.equal(report.status,'UNAVAILABLE');assert(report.checks.some(c=>c.status==='UNAVAILABLE'&&c.reason.includes('retention window')));assert(!report.checks.some(c=>c.status==='MISMATCH'));assert(report.checks.some(c=>c.label.startsWith('Hosted real GitHub resolution flow:')&&c.status==='UNAVAILABLE'));
 const changed=await verifyTestnet({server:{...server,getTransaction:async h=>h===manifest.hostedDeployment.funding.hash?{status:'SUCCESS',ledger:1}:{status:'NOT_FOUND',oldestLedger:7000000}},manifest,log});
 assert.equal(changed.exitCode,1);assert.equal(changed.status,'MISMATCH');assert(changed.checks.some(c=>c.status==='MISMATCH'&&c.reason.includes('ledger mismatch')));
});
