import assert from 'node:assert/strict';
import {createRelayServer} from '../../api/server.mjs';
const server=createRelayServer({env:{TESTNET_ONLY_UI:'1'}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
try{
 for(const [route,token,type] of [['/','id="root"','text/html'],['/app.js','createRealFlow','text/javascript'],['/marketing.js','Send by social name','text/javascript'],['/real-payments.js','createRealFlow','text/javascript'],['/claim-greeting.js','parseGreetingClaim','text/javascript'],['/assets/vendor/varial-7.0.0.min.js','freighterApi','text/javascript'],['/styles.css','prefers-reduced-motion','text/css'],['/assets/mark.svg','<svg','image/svg+xml']]){
  const res=await fetch(origin+route);assert.equal(res.status,200);assert.ok(res.headers.get('content-type').startsWith(type));const text=await res.text();assert.ok(text.includes(token));if(['/app.js','/marketing.js'].includes(route))assert.equal(/simulated|sandbox|fixtures|demoHandles|\/api\/payments|\/testnet\/demo/i.test(text),false);
 }
 const status=await fetch(origin+'/api/status');const body=await status.json();assert.equal(body.mode,'testnet');assert.equal(body.simulated,false);assert.equal('balance' in body,false);assert.equal('fixtures' in body,false);
 for(const path of ['/api/payments','/api/testnet/demo']){const r=await fetch(origin+path);assert.ok([403,404].includes(r.status));}
 const missing=await fetch(origin+'/app.js.map');assert.equal(missing.status,404);
 console.log('PASS: actual real-only static app, real Testnet status, legacy payment endpoints unavailable, no simulated source or source-map path.');
}finally{await new Promise(r=>server.close(r))}
