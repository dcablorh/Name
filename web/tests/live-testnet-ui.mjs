import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createRelayServer } from '../../api/server.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
// Injected fake runner only. No fixture function contacts Stellar, generates keys or spends.
let now=Date.now(),openCount=0,claimCount=0,refundCount=0;
const hash=(x)=>x.repeat(64),contract=(x)=>'C'+x.repeat(55);
const local=createRelayServer({env:{ENABLE_LIVE_TESTNET_DEMO:'1',HOST:'127.0.0.1',ALLOW_UNAUTHENTICATED_LOCAL_TESTNET_DEMO:'1'},now:()=>now,liveRunnerFactory:async({onProgress})=>({
  async open(){openCount++;await new Promise(r=>setTimeout(r,120));onProgress({transaction:{step:'open',hash:hash('a'),status:'SUCCESS',ledger:1234}});return {escrow:contract('A'),pqAccount:contract('B'),expiresAt:new Date(now+180000).toISOString(),depositHash:hash('a')}} ,
  async claim(){claimCount++;onProgress({transaction:{step:'claim',hash:hash('b'),status:'SUCCESS',ledger:1235}});onProgress({check:{label:'Injected test runner check',passed:true,method:'Browser fixture only'}});return {settleHash:hash('b'),postQuantumVerified:true}},
  async refund(){refundCount++;onProgress({transaction:{step:'refund',hash:hash('c'),status:'SUCCESS',ledger:1236}});return {settleHash:hash('c')}}
})});
await new Promise(r=>local.listen(0,'127.0.0.1',r));
const url=`http://127.0.0.1:${local.address().port}/`;
const out=process.env.SCREENSHOTS||'/tmp/relayname-ui';await mkdir(out,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
let errors=[];
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});page.on('pageerror',e=>errors.push(e.message));
 await page.goto(url+'#app/testnet');await page.getByRole('button',{name:'Open Testnet escrow',exact:true}).waitFor();await page.getByText('Ready to open',{exact:true}).waitFor();assert.equal(openCount,0);assert.equal(await page.getByRole('button',{name:'Claim test XLM',exact:true}).isDisabled(),true);
 // Screen evidence records empty enabled UI only, no fabricated transaction history.
 await page.screenshot({path:`${out}/testnet-injected-fixture-ready-desktop.png`,fullPage:true});
 await page.getByRole('button',{name:'Open Testnet escrow',exact:true}).click();await page.getByRole('dialog').getByRole('heading',{name:'Open a real Testnet escrow'}).waitFor();assert.equal(openCount,0);await page.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(openCount,0);
 await page.getByRole('button',{name:'Open Testnet escrow',exact:true}).click();await page.getByRole('button',{name:'Confirm live Testnet action'}).click();await page.getByText('Funds in escrow',{exact:true}).waitFor({timeout:8000});assert.equal(openCount,1);assert.equal(await page.getByRole('button',{name:'Refund expired test XLM'}).isDisabled(),true);await page.getByRole('button',{name:'Claim test XLM'}).click();await page.getByRole('dialog').getByRole('heading',{name:'Authorize the fixture claim'}).waitFor();assert.equal(claimCount,0);await page.getByRole('button',{name:'Confirm live Testnet action'}).click();await page.getByText('Claim completed',{exact:true}).waitFor({timeout:8000});assert.equal(claimCount,1);await page.getByText('Injected test runner check',{exact:true}).waitFor();assert.equal(await page.locator('.testnet-table tbody tr').count(),2);
 const m=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:'reduce'});m.on('pageerror',e=>errors.push(e.message));await m.goto(url+'#app/testnet');await m.getByText('Ready to open',{exact:true}).waitFor();assert.equal(await m.evaluate(()=>document.documentElement.scrollWidth),390);await m.screenshot({path:`${out}/testnet-injected-fixture-ready-mobile.png`,fullPage:true});await m.getByRole('button',{name:'Open Testnet escrow'}).click();await m.getByRole('button',{name:'Confirm live Testnet action'}).click();await m.getByText('Funds in escrow',{exact:true}).waitFor({timeout:8000});assert.equal(openCount,2);now+=181000;await m.getByRole('button',{name:'Refresh status',exact:true}).click();await m.getByRole('button',{name:'Refund expired test XLM'}).click();assert.equal(refundCount,0);assert.equal(await m.evaluate(()=>document.documentElement.scrollWidth),390);await m.getByRole('button',{name:'Confirm live Testnet action'}).click();await m.getByText('Refund completed',{exact:true}).waitFor({timeout:8000});assert.equal(refundCount,1);assert.deepEqual(errors,[]);console.log('PASS: live Testnet UI, injected non-network runner only; no mutation on load/review/cancel, explicit open/claim/refund, pending and complete receipts, disabled early refund, mobile no overflow.');
}finally{await browser.close();await new Promise(r=>local.close(r));}
