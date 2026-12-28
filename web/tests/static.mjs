import assert from 'node:assert/strict';
import {createRelayServer} from '../../api/server.mjs';
const server=createRelayServer({env:{SANDBOX_TTL_SECONDS:'30'}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
try {
 for(const [route,token,type] of [['/','id="root"','text/html'],['/app.js','Idempotency-Key','text/javascript'],['/real-payments.js','createRealFlow','text/javascript'],['/assets/vendor/varial-7.0.0.min.js','freighterApi','text/javascript'],['/styles.css','prefers-reduced-motion','text/css'],['/assets/mark.svg','<svg','image/svg+xml'],['/app/overview','id="root"','text/html']]) {
  const res=await fetch(origin+route);assert.equal(res.status,200);assert.ok(res.headers.get('content-type').startsWith(type));assert.ok((await res.text()).includes(token));
 }
 const status=await fetch(origin+'/api/status');const cookie=status.headers.get('set-cookie').split(';')[0];const body=await status.json();assert.equal(body.mode,'sandbox');assert.equal(body.balance,'250.00');
 const pay=await fetch(origin+'/api/payments',{headers:{cookie}});assert.equal((await pay.json()).payments.length,0);
 const missing=await fetch(origin+'/app.js.map');assert.equal(missing.status,404);
 console.log('PASS: real API serves all 4 dist assets, route fallback, sandbox status/payment bootstrap, no fake source-map path.');
}finally{await new Promise(resolve=>server.close(resolve))}
