/* Separate real Testnet social-identity route. No seed words, private keys, OAuth tokens or
 * signed XDR are stored. Backend is the authority on provider readiness, escrow state and proof. */
const NETWORK='Test SDF Network ; September 2015';
const G=/^G[A-Z2-7]{55}$/;
const H=/^[a-f0-9]{64}$/;
const XDR=/^[A-Za-z0-9+/]+={0,2}$/;
const PROOF=/^(?:[0-9a-fA-F]{128}|[A-Za-z0-9+/]{86}==)$/;
const providers={github:'GitHub',x:'X',telegram:'Telegram',tiktok:'TikTok'};
const esc=(v='')=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const verified=p=>p?.identityVerified===true||p?.oauthVerified===true;
const validXdr=v=>typeof v==='string'&&v.length<=32000&&XDR.test(v)&&v.length%4===0;
const time=v=>{const d=new Date(/^\d+$/.test(String(v))?Number(v)*1000:v);return Number.isNaN(+d)?'—':d.toLocaleString()};
const row=(label,v)=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(v)+'</dd></div>';
const primary=(label,action,disabled=false)=>'<button class="button primary" type="button" data-real="'+action+'" '+(disabled?'disabled':'')+'>'+esc(label)+' <span aria-hidden="true">→</span></button>';
const secondary=(label,action,disabled=false)=>'<button class="button secondary" type="button" data-real="'+action+'" '+(disabled?'disabled':'')+'>'+esc(label)+'</button>';
const copy=(label,value)=>'<button class="button secondary" type="button" data-real="copy" data-value="'+esc(value)+'">'+esc(label)+'</button>';
const notice=(text,kind='')=>'<p class="real-notice '+kind+'">'+esc(text)+'</p>';
let walletPromise;
function loadWallet(){
 if(window.freighterApi)return Promise.resolve(window.freighterApi);
 if(!walletPromise)walletPromise=new Promise((resolve,reject)=>{
  const s=document.createElement('script');s.src='/assets/vendor/varial-7.0.0.min.js';s.async=true;
  s.onload=()=>window.freighterApi?resolve(window.freighterApi):reject(new Error('Wallet client is unavailable.'));
  s.onerror=()=>reject(new Error('Wallet client could not load. Use manual signing or retry.'));document.head.append(s);
 }).catch(e=>{walletPromise=null;throw e});
 return walletPromise;
}
function readyProviders(status){return Object.keys(providers).filter(p=>status?.canOpenClaim===true&&status?.supportedProviders?.includes(p)&&status?.providerReadiness?.[p]===true)}
function usableReview(r,status,expected){
 return r&&r.network==='Stellar Testnet'&&r.networkPassphrase===NETWORK&&r.asset==='native test XLM'&&G.test(r.source)&&G.test(r.sender)&&H.test(r.paymentId)&&H.test(r.transactionHash)&&validXdr(r.unsignedEnvelopeXdr)&&/^[1-9]\d*$/.test(String(r.feeStroops))&&r.escrowContract===status.escrowContract&&typeof r.id==='string'&&r.action===expected.action&&r.source===expected.source&&(!expected.sender||r.sender===expected.sender)&&(!expected.paymentId||r.paymentId===expected.paymentId)&&Number.isFinite(Date.parse(r.expiresAt))&&Date.parse(r.expiresAt)>Date.now()&&(!expected.amount||Number(r.amount)===Number(expected.amount))&&(!expected.handle||String(r.recipientHandle).toLowerCase()===expected.handle.toLowerCase())&&(!expected.platform||r.platform===expected.platform)&&(!expected.recipient||r.recipient===expected.recipient);
}
// Stellar TransactionV1 envelope: verify the network-specific signature payload
// against the exact server-reviewed hash. Backend additionally validates the
// full Soroban invocation, authorization, source and external Ed25519 signature.
const raw64=v=>Uint8Array.from(atob(v),c=>c.charCodeAt(0));
const hex=v=>[...new Uint8Array(v)].map(b=>b.toString(16).padStart(2,'0')).join('');
function unsignedBody(xdr){
 const bytes=raw64(xdr),dv=new DataView(bytes.buffer);
 if(bytes.length<12||bytes.length%4!==0||dv.getUint32(0)!==2||dv.getUint32(bytes.length-4)!==0)throw new Error('Only unsigned Stellar TransactionV1 envelopes are supported.');
 return bytes.slice(0,-4);
}
async function hashEnvelope(xdr){
 const body=unsignedBody(xdr),networkHash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(NETWORK)));
 const payload=new Uint8Array(networkHash.length+body.length);payload.set(networkHash);payload.set(body,networkHash.length);
 return hex(await crypto.subtle.digest('SHA-256',payload));
}
function exactSigned(unsigned,signed){
 try{
  const u=unsignedBody(unsigned),v=raw64(signed);
  if(v.length!==u.length+4+4+4+64||!u.every((b,i)=>b===v[i]))return false;
  const dv=new DataView(v.buffer);return dv.getUint32(u.length)===1&&dv.getUint32(u.length+8)===64;
 }catch{return false}
}
function approvedShare(url,sender,id){
 try{const u=new URL(url,location.origin);if(u.origin===location.origin&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&u.hash==='#real/claim/'+sender+'/'+id)return u.href}catch{}return null;
}
const claimHash=(sender,id)=>'#real/claim/'+sender+'/'+id;
async function api(path,body,signal){
 let r;try{r=await fetch('/api/real'+path,{method:body===undefined?'GET':'POST',headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',signal});}catch(e){if(e.name==='AbortError')throw e;throw new Error('The Testnet service could not be reached. Check the receipt before repeating any submission.');}
 let data;try{data=await r.json()}catch{throw new Error('The real Testnet service did not return a valid response.')}
 if(signal?.aborted)throw new DOMException("Navigation cancelled","AbortError");
 if(!r.ok)throw new Error(data?.error?.message||'Request failed ('+r.status+').');
 return data;
}
export function createRealFlow(root){
 let current=null,epoch=0,timer,controller;let state;
 const active=()=>current!==null&&location.hash===current;
 const abort=()=>{controller?.abort();clearTimeout(timer);epoch++;};
 const sessionKey='tagnym-last-public-testnet-receipt';
 const readReceipt=()=>{try{const v=JSON.parse(sessionStorage.getItem(sessionKey));return v&&H.test(v.hash)&&G.test(v.sender)&&H.test(v.paymentId)?v:null}catch{return null}};
 function writeReceipt(v){try{sessionStorage.setItem(sessionKey,JSON.stringify({hash:v.hash,sender:v.sender,paymentId:v.paymentId,action:v.action}));}catch{}}
 function reset(){
  const m=current.match(/^#real\/claim\/(G[A-Z2-7]{55})\/([a-f0-9]{64})$/);
  const enrollment=current.match(/^#real\/enroll\/(telegram|tiktok)$/);
  state={route:m?'claim':enrollment?'enroll':current==='#real'||current==='#real/send'?'send':'invalid',enrollment:enrollment?.[1],enrollmentStatus:null,consent:false,key:m?{sender:m[1],paymentId:m[2]}:null,status:null,payment:null,proof:null,gist:null,gistId:"",method:"oauth",form:{platform:'github',handle:'',amount:'1.00',sender:'',wallet:''},review:null,signed:'',signature:'',receipt:null,busy:false,error:'',note:'',confirmation:false,connected:null};
 }
 function enter(hash){if(current===hash)return;abort();controller=new AbortController();current=hash;reset();render();load();}
 function leave(){abort();current=null;state=null;}
 function load(){
  return run(async signal=>{
   const status=await api('/status',undefined,signal);if(status.network!=='Stellar Testnet'||status.asset!=='native test XLM')throw new Error('Unexpected network or asset. Real mode disabled.');
   state.status=status;
   const list=readyProviders(status);state.form.platform=list[0]||'github';state.method=status.providerMethods?.[state.form.platform]?.includes('gist')?'gist':'oauth';
   if(state.route==='claim'&&status.canReadRefund===true)await refreshPayment(signal);if(state.route==='enroll'&&readyProviders(status).includes(state.enrollment))state.enrollmentStatus=await api('/directory/enroll/status/'+state.enrollment,undefined,signal);
   const last=readReceipt();if(last&&(state.route==='send'||(state.key?.sender===last.sender&&state.key?.paymentId===last.paymentId)))state.receipt={...last,status:'UNKNOWN',submitted:true};
  });
 }
 async function refreshPayment(signal){
  const k=state.key;if(!k)return;
  const {payment}=await api('/payment/'+k.sender+'/'+k.paymentId,undefined,signal);
  if(!payment||payment.sender!==k.sender||payment.paymentId!==k.paymentId||payment.network!=='Stellar Testnet'||payment.asset!=='native test XLM'||!['Pending','Claimed','Refunded'].includes(payment.status))throw new Error('Payment status did not match this link.');
  state.payment=payment;
  if(payment.claimable&&state.status?.canOpenClaim===true){state.proof=await api('/claim/status/'+k.sender+'/'+k.paymentId,undefined,signal);if(state.proof.wallet)state.form.wallet=state.proof.wallet;if(state.proof.platform&&readyProviders(state.status).includes(state.proof.platform))state.form.platform=state.proof.platform;}else state.proof=null;
 }
 async function run(fn,{persist=false}={}){
  if(!active()||state.busy)return;
  const turn=epoch,signal=controller.signal;state.busy=true;state.error='';render();
  try{await fn(signal);if(!active()||turn!==epoch)return;}catch(e){if(!active()||turn!==epoch||e.name==='AbortError')return;state.error=e.message||'The operation did not complete.';}finally{if(active()&&turn===epoch){state.busy=false;render();}}
 }
 function field(label,name,value,opts={}){const kind=opts.type||'text';return '<label class="real-field"><span>'+esc(label)+'</span><input type="'+kind+'" data-real-field="'+name+'" value="'+esc(value)+'" placeholder="'+esc(opts.placeholder||'')+'" autocomplete="off" autocapitalize="off" spellcheck="false" '+(opts.disabled?'disabled':'')+' '+(opts.inputmode?'inputmode="'+opts.inputmode+'"':'')+'></label>'}
 function providerField(){const ready=readyProviders(state.status);return '<div class="real-label">Social provider</div><div class="real-provider-options" role="group" aria-label="Social provider">'+Object.entries(providers).map(([p,n])=>'<button type="button" data-real="provider" data-provider="'+p+'" class="real-provider" aria-pressed="'+(state.form.platform===p)+'" '+(!ready.includes(p)||state.busy?'disabled':'')+'><span class="real-provider-mark">'+({github:'GH',x:'𝕏',telegram:'TG',tiktok:'TT'}[p])+'</span><span>'+n+'<small>'+(ready.includes(p)?'Configured':'Not configured')+'</small></span></button>').join('')+'</div>'}
 function walletField(which,label,unavailable=false){
  return '<div class="real-wallet-box"><div class="real-wallet-heading"><img src="/assets/sticker-wallet.webp" width="54" height="54" alt=""><div><strong>'+esc(label)+'</strong><small>Testnet public address only</small></div></div>'+field('Stellar public address',which,state.form[which],{placeholder:'G…',disabled:state.busy||unavailable})+secondary('Connect Varial / Freighter',which==='sender'?'connect-sender':'connect-recipient',state.busy||unavailable)+(state.connected&&state.connected===state.form[which]?'<p class="real-connected">✓ Testnet wallet selected</p>':'')+'<p class="real-help">Use Varial (formerly Freighter) on Testnet, or enter your public address and sign externally. You need a funded Testnet account. <a href="https://developers.stellar.org/docs/tools/lab" target="_blank" rel="noopener noreferrer">Stellar developer tools ↗</a></p></div>';
 }
 function sendForm(){
  const available=readyProviders(state.status).length>0;
  return '<section class="panel real-panel"><div class="real-panel-title"><span class="real-step">01</span><div><h2>Send to a social name</h2><p>Review the resolved account and exact amount before a wallet signs.</p></div></div>'+(!available?notice('Real payment creation is unavailable until a social provider and Testnet escrow are configured. Ask the operator to configure a ready provider and deployed Testnet escrow.','unavailable'):'')+'<form id="real-send" class="real-form">'+providerField()+(state.status?.providerModes?.[state.form.platform]==='verified-directory'?'<p class="real-notice">The recipient must first enroll their verified account. This is not a public username lookup. Directory verification expires after 15 minutes. <a href="#real/enroll/'+esc(state.form.platform)+'">Recipient enrollment ↗</a></p>':'')+field('Recipient username','handle',state.form.handle,{placeholder:state.form.platform==='x'?'username':'octocat',disabled:!available||state.busy})+field('Amount · test XLM','amount',state.form.amount,{inputmode:'decimal',disabled:!available||state.busy})+walletField('sender','Your sending wallet',!available)+'<p class="real-help">Native test XLM only. Up to '+esc(state.status?.maxAmount||'25')+' XLM; network fees are separate. No real-money assets.</p>'+primary(state.busy?'Working…':'Resolve recipient & review','open-review',!available||state.busy||Boolean(state.receipt&&['PENDING','UNKNOWN','NOT_FOUND'].includes(state.receipt.status)))+'</form></section>';
 }
 function enrollmentCard(){
  const p=state.enrollment,ready=readyProviders(state.status).includes(p)&&state.status?.providerModes?.[p]==='verified-directory',r=state.enrollmentStatus;
  return '<section class="panel real-panel"><div class="real-panel-title"><img src="/assets/sticker-at.webp" alt="" width="58" height="58"><div><h2>Enroll '+esc(providers[p])+' account</h2><p>Let a sender resolve a verified account before they create a payment.</p></div></div>'+(!ready?notice('This provider directory is not configured. Enrollment is unavailable.','unavailable'):'')+(r?.verified?'<div class="real-verified"><strong>✓ Account enrolled</strong><span>@'+esc(r.handle)+'</span><span>Expires '+esc(time(r.expiresAt))+'</span></div><p>Your sender can now use this username before the enrollment expires.</p>':'<p>Sign in with your own '+esc(providers[p])+' account. Tagnym stores a temporary verified mapping for up to 15 minutes so someone can send to that name. This is not a public directory search or proof of wallet ownership.</p><label class="real-confirm"><input type="checkbox" data-real-field="consent" '+(state.consent?'checked':'')+'><span>I agree to a temporary verified account mapping for this provider.</span></label>'+primary('Enroll with '+providers[p],'enroll',state.busy||!ready))+secondary('Check enrollment status','enroll-refresh',state.busy||!ready)+'</section>';
 }
 function safeOAuth(urlString,platform){
  const url=new URL(urlString);
  const destinations={github:['https://github.com/login/oauth/authorize'],x:['https://x.com/i/oauth2/authorize'],telegram:['https://oauth.telegram.org/auth'],tiktok:['https://www.tiktok.com/v2/auth/authorize/']};
  if(!destinations[platform]?.includes(url.origin+url.pathname)||url.username||url.password||url.hash)throw new Error('Unexpected identity-provider destination. Verification blocked.');
  return url.href;
 }
 function paymentCard(p){
  return '<section class="panel real-panel real-payment"><div class="real-panel-title"><img src="/assets/sticker-coin.webp" width="58" height="58" alt=""><div><h2>Testnet escrow</h2><p>Read directly from the configured contract.</p></div><span class="badge '+(p.status==='Pending'?'pending':p.status==='Claimed'?'claimed':'refunded')+'">'+esc(p.status)+'</span></div><div class="real-amount">'+esc(p.amount)+' <small>test XLM</small></div><dl class="real-data">'+row('Sender',p.sender)+row('Payment ID',p.paymentId)+row('Expires',time(p.expiresAt))+row('Escrow',p.escrowContract)+(p.recipient?row('Claimed to',p.recipient):'')+'</dl>'+(!p.claimable&&!p.refundable&&p.status==='Pending'?notice('This payment is not eligible for an action. Refresh the verified chain state.','unavailable'):'')+secondary('Refresh payment','refresh-payment',state.busy)+'</section>';
 }
 function uncertain(){return Boolean(state.receipt&&['PENDING','UNKNOWN','NOT_FOUND'].includes(state.receipt.status))}
 function claimMethodControl(){
  const methods=state.status?.providerMethods?.[state.form.platform]||['oauth'];
  if(methods.length<2)return methods.includes('gist')?'<p class="real-help">Verify control of GitHub by creating a temporary proof gist. No OAuth sign-in is required.</p>':'';
  return '<div class="real-label">Verification method</div><div class="real-methods">'+methods.map(m=>'<button class="button secondary" type="button" data-real="method" data-method="'+esc(m)+'" aria-pressed="'+(state.method===m)+'">'+(m==='gist'?'GitHub proof gist':'Provider sign-in')+'</button>').join('')+'</div>';
 }
 function gistChallenge(){const g=state.gist;
  return '<div class="real-gist"><h3>Prove you own the GitHub account</h3><p>Open GitHub Gist while signed in to the intended account. Create exactly one file named <strong>'+esc(g.filename)+'</strong>, with the exact proof text below. You may use a public or unlisted gist accessible by its link. The proof is temporary; do not add passwords or secrets. You can delete the gist after verification.</p><textarea class="real-code" readonly aria-label="Gist proof content">'+esc(g.content)+'</textarea><div class="real-actions">'+copy('Copy proof text',g.content)+copy('Copy filename',g.filename)+'<a class="button secondary" href="https://gist.github.com/" target="_blank" rel="noopener noreferrer">Open GitHub Gist ↗</a></div><label class="real-field"><span>Gist URL or ID</span><input data-real-field="gistId" autocomplete="off" spellcheck="false" value="'+esc(state.gistId)+'" placeholder="https://gist.github.com/…"></label>'+primary('Verify GitHub proof gist','verify-gist',state.busy)+secondary('Restart verification','restart-proof',state.busy)+'</div>';
 }
 function claimForm(){
  const p=state.payment,proof=state.proof||{},ready=state.status?.canOpenClaim===true&&readyProviders(state.status).length>0;
  if(!p)return '<section class="panel real-panel"><h2>Payment status unavailable</h2><p>Only a verified chain result is displayed. Check the shared link and try again.</p>'+secondary('Refresh payment','refresh-payment',state.busy||state.status?.canReadRefund!==true)+'</section>';
  if(p.status!=='Pending')return '<section class="panel real-panel"><h2>'+esc(p.status==='Claimed'?'Payment already claimed':'Payment already refunded')+'</h2><p>This escrow is settled. No additional transaction is available.</p></section>';
  if(uncertain())return '<section class="panel real-panel"><h2>Check your prior transaction</h2>'+notice('A previous submission has an uncertain result. Verify its on-chain receipt before preparing another action.','unavailable')+'</section>';if(p.refundable)return '<section class="panel real-panel"><div class="real-panel-title"><img src="/assets/sticker-return.webp" width="58" height="58" alt=""><div><h2>Sender refund</h2><p>The ledger clock reports that this escrow expired.</p></div></div>'+notice('Only the original sender can sign the refund. No social account login is required for a sender refund.')+primary('Review sender refund','refund-review',state.busy||state.status?.canReadRefund!==true)+'</section>';
  if(!p.claimable)return '';
  return '<section class="panel real-panel"><div class="real-panel-title"><span class="real-step">02</span><div><h2>Claim to your wallet</h2><p>Verify the intended social account, then prove wallet ownership.</p></div></div>'+(!ready?notice('Social identity verification is not configured. Claims are disabled; the sender may recover funds when eligible.','unavailable'):'')+(!verified(proof)?'<div class="real-form">'+providerField()+walletField('wallet','Your receiving wallet',!ready)+claimMethodControl()+(!state.gist?primary(state.method==='gist'?'Create GitHub proof challenge':'Verify with '+providers[state.form.platform],'oauth',!ready||state.busy):gistChallenge())+'</div>':'<div class="real-verified"><strong>✓ Social account verified</strong><span>'+esc(providers[proof.platform]||'Social account')+' · @'+esc(proof.handle)+'</span><span class="mono">'+esc(proof.wallet)+'</span></div>'+(!proof.walletVerified?(proof.challenge?'<div class="real-form"><h3>Prove ownership of the recipient wallet</h3>'+notice('This SEP-53 message proves ownership only. It does not transfer funds. Sign the exact text with the selected Testnet wallet.')+'<textarea class="real-code" readonly aria-label="Wallet proof message">'+esc(proof.challenge.message)+'</textarea><div class="real-actions">'+copy('Copy proof message',proof.challenge.message)+secondary('Sign proof with Varial','sign-proof',state.busy)+'</div><label class="real-field"><span>SEP-53 signature (base64 or hex)</span><textarea data-real-field="signature" autocomplete="off" spellcheck="false" placeholder="Paste signature only">'+esc(state.signature)+'</textarea></label>'+primary('Verify wallet signature','wallet-proof',state.busy)+'</div>':notice('The challenge is consumed or unavailable. Verify your social account again.','unavailable')):'<div class="real-verified"><strong>✓ Wallet ownership verified</strong><span>Separate transaction signature is still required.</span></div>'+primary('Review claim','claim-review',state.busy||proof.reviewIssued===true))+secondary('Verify another account / restart proof','restart-proof',state.busy))+'</section>';
 }
 function reviewCard(){
  const r=state.review;if(!r)return '';
  const title={open:'Review new payment',claim:'Review claim',refund:'Review refund'}[r.action];
  return '<section class="panel real-panel real-review" aria-labelledby="real-review-title"><div class="real-panel-title"><span class="real-step">03</span><div><h2 id="real-review-title" tabindex="-1">'+title+'</h2><p>Exact server-reviewed envelope · Testnet only</p></div><span class="badge pending">Awaiting signature</span></div><div class="real-amount">'+esc(r.amount)+' <small>test XLM</small></div><dl class="real-data">'+(r.recipientHandle?row('Social recipient',providers[r.platform]||providers[state.form.platform]||'Verified social account')+row('Username','@'+r.recipientHandle):'')+row('Signing wallet',r.source)+row('Sender',r.sender)+(r.recipient?row('Destination wallet',r.recipient):'')+row('Escrow contract',r.escrowContract)+row('Payment ID',r.paymentId)+row('Fee (stroops)',r.feeStroops)+row('Transaction hash',r.transactionHash)+row('Review expires',time(r.expiresAt))+row('Payment expires',time(r.paymentExpiresAt))+'</dl>'+notice(r.note||'Review this exact envelope. Signing does not submit it.')+'<details class="real-xdr"><summary>Inspect unsigned transaction XDR</summary><textarea readonly class="real-code" aria-label="Unsigned transaction XDR">'+esc(r.unsignedEnvelopeXdr)+'</textarea>'+copy('Copy unsigned XDR',r.unsignedEnvelopeXdr)+'</details>'+secondary('Sign exact XDR with Varial','sign-xdr',state.busy)+'<label class="real-field"><span>Signed envelope XDR (external wallet)</span><textarea data-real-field="signed" autocomplete="off" spellcheck="false" placeholder="Paste signed transaction envelope only">'+esc(state.signed)+'</textarea></label><p class="real-help">Manual signing: import the unsigned XDR into a trusted Testnet-capable wallet/signer, verify the transaction hash, amount and fee, sign using the displayed source address, and paste the signed envelope. Never enter a secret key or seed phrase here.</p><label class="real-confirm"><input type="checkbox" data-real-field="confirmation" '+(state.confirmation?'checked':'')+'><span>I reviewed this exact Testnet transaction and authorize its submission.</span></label><div class="real-actions">'+secondary('Cancel review','cancel-review',state.busy)+primary('Submit signed Testnet transaction','submit',state.busy)+'</div></section>';
 }
 function receiptCard(){
  const r=state.receipt;if(!r)return '';
  const ok=r.status==='SUCCESS',failed=['FAILED','REJECTED'].includes(r.status),shareUrl=ok&&r.paymentConfirmed&&r.action==='open'?approvedShare(r.shareUrl||location.origin+'/'+claimHash(r.sender,r.paymentId),r.sender,r.paymentId):null;
  return '<section class="panel real-panel real-receipt"><div class="real-panel-title"><img src="/assets/sticker-'+(ok?'shield':failed?'return':'hourglass')+'.webp" width="58" height="58" alt=""><div><h2>'+esc(ok?'Transaction confirmed':failed?'Transaction not completed':'Check the transaction receipt')+'</h2><p>'+esc(ok?'Verified Stellar Testnet result.':failed?'The transaction was not confirmed successfully.':'Do not submit again until you have checked the transaction and payment state.')+'</p></div><span class="badge '+(ok?'claimed':failed?'refunded':'pending')+'">'+esc(r.status)+'</span></div><dl class="real-data">'+row('Transaction hash',r.hash)+row('Payment ID',r.paymentId)+(r.ledger?row('Ledger',r.ledger):'')+'</dl><div class="real-actions">'+secondary('Check transaction status','check-receipt',state.busy)+'<a class="button secondary" href="https://stellar.expert/explorer/testnet/tx/'+esc(r.hash)+'" target="_blank" rel="noopener noreferrer">View explorer ↗</a>'+copy('Copy transaction hash',r.hash)+'</div>'+(shareUrl?'<div class="real-share"><h3>Share the claim link</h3><p>The intended social account must still verify before it can claim.</p><input readonly aria-label="Claim link" value="'+esc(shareUrl)+'">'+copy('Copy claim link',shareUrl)+'<a class="button secondary" href="'+esc(shareUrl)+'">Open claim page</a></div>':ok&&r.action==='open'?notice('Transaction confirmed; check on-chain escrow before sharing the link.'):'' )+(failed?secondary('Start a fresh review','clear-receipt',state.busy):'')+'</section>';
 }
 function statusBanner(){
  const s=state.status;
  if(!s)return notice(state.error?'Real Testnet service has not been verified.':'Checking provider and Testnet availability…','unavailable');
  const ready=readyProviders(s);
  return '<div class="real-mode"><span class="real-mode-dot '+(ready.length?'ready':'')+'"></span><div><strong>'+esc(ready.length?'Real Testnet identity payment':'Real Testnet identity unavailable')+'</strong><small>'+esc(ready.length?ready.map(p=>providers[p]).join(' + ')+' · user-owned wallet · native test XLM':s.canReadRefund?'Read & sender-signed refund available; social claims disabled.':'Provider and escrow prerequisites are not configured.')+'</small></div>'+secondary('Check availability','reload',state.busy)+'</div>';
 }
 function render(){
  if(!active()||!state)return;
  const action=state.route==='claim'?'Claim your payment':state.route==='enroll'?'Enroll your social name':'Pay by social name';
  const last=state.receipt;
  root.innerHTML='<div class="real-shell"><header class="real-nav"><a class="real-brand" href="#home"><img src="/assets/mark.svg" width="42" height="42" alt="">Tagnym</a><nav aria-label="Real Testnet navigation"><a href="#real/send" '+(state.route==='send'?'aria-current="page"':'')+'>Real Testnet</a><a href="#how">How it works</a><a href="#safety">Verification</a></nav></header><section class="real-main" aria-label="Real Testnet payments"><div class="real-hero"><div><div class="eyebrow">REAL SOCIAL IDENTITIES / TESTNET</div><h1>'+esc(action)+'</h1><p>Use an actual social identity and your own Testnet wallet. Native test XLM only. Your wallet remains yours.</p></div><img src="/assets/feature-'+(state.route==='claim'?'claim':'send')+'.webp" alt="" width="240" height="240"></div>'+statusBanner()+'<div role="alert" class="real-error">'+esc(state.error)+'</div>'+(state.note?'<p class="real-feedback" role="status">'+esc(state.note)+'</p>':'')+'<div class="real-layout"><div class="real-stack">'+(state.route==='invalid'?'<section class="panel real-panel"><h2>Invalid claim link</h2><p>Use the exact claim URL received from a sender.</p><a href="#real/send" class="button primary">Go to real payment</a></section>':state.route==='send'?sendForm():state.route==='enroll'?enrollmentCard():(state.payment?paymentCard(state.payment):'')+claimForm())+reviewCard()+receiptCard()+'</div><aside class="real-aside"><section class="panel real-panel"><img src="/assets/sticker-shield.webp" alt="" width="82" height="82"><h2>How this works</h2><ol class="real-guide"><li>Resolve the social handle on a configured provider.</li><li>Review and sign a native test XLM escrow transaction.</li><li>Share the confirmed claim link. A recipient verifies ownership and signs separately.</li><li>After expiry, only the original sender can authorize a refund.</li></ol><p class="real-help">Wallet signing is separate from social login. Keep your original wallet access; Tagnym never receives private keys.</p></section><section class="panel real-panel"><h2>Stay on Testnet</h2><p>Only native test XLM is supported. Provider readiness, wallet ownership and escrow status are verified separately.</p><a class="button secondary" href="#safety">Inspect Testnet verification →</a></section></aside></div></section><footer class="real-footer">TAGNYM · STELLAR TESTNET ONLY <a href="#home">Back to home</a></footer></div>';
  root.querySelectorAll('[data-real-field]').forEach(el=>el.addEventListener('input',()=>{const n=el.dataset.realField;if(n==='confirmation'||n==='consent')state[n]=el.checked;else if(n==='signature'||n==='signed'||n==='gistId')state[n]=el.value.trim();else state.form[n]=el.value;}));
  root.querySelectorAll('[data-real]').forEach(el=>el.addEventListener('click',()=>dispatch(el)));
  root.querySelectorAll('form').forEach(f=>f.addEventListener('submit',e=>{e.preventDefault()}));if(state.focusReview&&!state.busy){state.focusReview=false;requestAnimationFrame(()=>{const el=root.querySelector('#real-review-title');el?.focus({preventScroll:true});el?.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});});}
 }
 async function verifyWallet(expected,signal){
  const ensure=()=>{if(signal?.aborted)throw new DOMException("Navigation cancelled","AbortError")};
  const sdk=await loadWallet();ensure();const connected=await sdk.isConnected();ensure();if(!connected.isConnected||connected.error)throw new Error('Varial / Freighter is not available in this browser. Use manual signing or install the official wallet.');
  const access=await sdk.requestAccess();ensure();if(access.error||!G.test(access.address))throw new Error('Wallet access was declined or no public address was returned.');
  const network=await sdk.getNetwork();ensure();if(network.error||network.networkPassphrase!==NETWORK)throw new Error('Switch your wallet to Stellar Testnet; mainnet signing is disabled.');
  if(expected&&access.address!==expected)throw new Error('The selected wallet does not match the reviewed Testnet address. Switch to the correct account.');
  return {sdk,address:access.address};
 }
 function scheduleReviewExpiry(){
  clearTimeout(timer);const turn=epoch,ms=Date.parse(state.review?.expiresAt)-Date.now();
  if(ms>0)timer=setTimeout(()=>{if(active()&&turn===epoch&&!state.busy){state.review=null;state.signed='';state.confirmation=false;state.error='The transaction review expired. Prepare a new review; claims may need to be reverified.';render();}},Math.min(ms+50,120000));
 }
 async function setReview(r,expected,signal){
  if(!usableReview(r,state.status,expected))throw new Error('The prepared transaction does not match the intended Testnet action. Signing blocked.');
  if(await hashEnvelope(r.unsignedEnvelopeXdr)!==r.transactionHash)throw new Error('The reviewed transaction hash does not match its Testnet envelope. Signing blocked.');if(signal?.aborted)throw new DOMException('Navigation cancelled','AbortError');
  state.review=r;state.focusReview=true;state.signed='';state.confirmation=false;state.receipt=null;state.note='Review prepared. No transaction has been submitted.';scheduleReviewExpiry();
 }
 function requireProvider(){
  if(!readyProviders(state.status).includes(state.form.platform))throw new Error('This social provider is not configured for real Testnet payments.');
 }
 function address(value){const a=(value||'').trim();if(!G.test(a))throw new Error('Enter a valid Stellar G-address (public key only).');return a;}
 async function receiptCheck(signal){
  const r=state.receipt;if(!r)return;
  const result=await api('/transaction/'+r.hash,undefined,signal);
  if(result.hash!==r.hash||!['SUCCESS','FAILED','NOT_FOUND'].includes(result.status))throw new Error('Unexpected transaction receipt. No repeat submission.');
  state.receipt={...r,...result};
  if(result.status==='SUCCESS'){
   const {payment}=await api('/payment/'+r.sender+'/'+r.paymentId,undefined,signal);
   if(payment?.sender===r.sender&&payment?.paymentId===r.paymentId&&payment?.network==='Stellar Testnet'&&((r.action==='open'&&['Pending','Claimed','Refunded'].includes(payment.status))||(r.action==='claim'&&payment.status==='Claimed')||(r.action==='refund'&&payment.status==='Refunded'))){state.receipt.paymentConfirmed=true;state.receipt.shareUrl=payment.shareUrl;if(state.route==='claim')state.payment=payment;}
   else throw new Error('Transaction was confirmed, but escrow state was not verified. Refresh the receipt before sharing.');
  }
 }
 function dispatch(el){
  if(state.busy||el.disabled)return;const a=el.dataset.real;
  if(a==='method'){const m=el.dataset.method;if(state.status.providerMethods?.[state.form.platform]?.includes(m)){state.method=m;state.gist=null;state.gistId='';render();}return;}
  if(a==='provider'){if(readyProviders(state.status).includes(el.dataset.provider)){state.form.platform=el.dataset.provider;state.gist=null;state.gistId='';state.method=state.status.providerMethods?.[state.form.platform]?.includes('gist')?'gist':'oauth';state.error='';render();}return;}
  if(a==='copy'){if(!navigator.clipboard?.writeText){state.note='Clipboard unavailable. Select and copy the value manually.';render();return;}navigator.clipboard.writeText(el.dataset.value).then(()=>{if(active()){state.note='Copied to clipboard.';render();}}).catch(()=>{if(active()){state.note='Clipboard unavailable. Select and copy the value manually.';render();}});return;}
  if(a==='cancel-review'){clearTimeout(timer);state.review=null;state.signed='';state.confirmation=false;state.note='Review cancelled. Nothing was submitted.';render();return;}
  if(a==='clear-receipt'){try{sessionStorage.removeItem(sessionKey)}catch{}state.receipt=null;state.note='Ready for a fresh review.';render();return;}
  if(a==='reload'){state.status=null;load();return;}
  if(a==='restart-proof'){state.proof=null;state.gist=null;state.gistId='';state.signature='';state.review=null;state.signed='';state.confirmation=false;state.note='Choose the account and wallet again. The server replaces the old proof when you start verification.';render();return;}
  if(a==='refresh-payment'){run(refreshPayment);return;}
  if(a==='enroll'){run(async signal=>{if(!state.consent||!readyProviders(state.status).includes(state.enrollment))throw new Error('Approve temporary verification before enrolling.');const out=await api('/directory/enroll/start',{platform:state.enrollment,consent:true},signal);location.assign(safeOAuth(out.authorizationUrl,state.enrollment));});return;}
  if(a==='enroll-refresh'){run(async signal=>{state.enrollmentStatus=await api('/directory/enroll/status/'+state.enrollment,undefined,signal);});return;}
  if(a==='connect-sender'||a==='connect-recipient'){run(async signal=>{const w=await verifyWallet(undefined,signal);state.form[a==='connect-sender'?'sender':'wallet']=w.address;state.connected=w.address;state.note='Testnet wallet selected. No transaction signed.';});return;}
  if(a==='open-review'){run(async signal=>{requireProvider();const sender=address(state.form.sender),handle=state.form.handle.trim().replace(/^@/,''),amount=state.form.amount.trim();if(!/^[A-Za-z0-9_.-]{1,39}$/.test(handle))throw new Error('Enter a valid username without a link.');if(!/^(?:0|[1-9][0-9]?)(?:\.\d{1,7})?$/.test(amount)||Number(amount)<=0||Number(amount)>Number(state.status.maxAmount||25))throw new Error('Enter a positive amount up to '+(state.status.maxAmount||25)+' test XLM, with up to seven decimals.');const {review}=await api('/open/review',{platform:state.form.platform,handle,sender,amount},signal);await setReview(review,{action:'open',source:sender,sender,platform:state.form.platform,handle,amount},signal);});return;}
  if(a==='oauth'){run(async signal=>{requireProvider();if(!state.payment?.claimable)throw new Error('Payment is not claimable.');const wallet=address(state.form.wallet);const method=state.method;const out=await api('/claim/start',{platform:state.form.platform,...state.key,wallet,method},signal);if(method==='gist'){if(out.method!=='gist'||!out.challenge?.content||out.challenge.filename!=='tagnym-claim.txt'||Date.parse(out.challenge.expiresAt)<=Date.now())throw new Error('Invalid GitHub proof challenge. Restart verification.');state.gist=out.challenge;state.gistId='';return;}location.assign(safeOAuth(out.authorizationUrl,state.form.platform));});return;}
  if(a==='verify-gist'){run(async signal=>{if(!state.gist||Date.parse(state.gist.expiresAt)<=Date.now())throw new Error('The proof challenge expired. Restart verification.');let id=state.gistId.trim();if(id.startsWith('https://')){const u=new URL(id);if(u.hostname!=='gist.github.com'||u.username||u.password||u.search||u.hash)throw new Error('Use a GitHub Gist URL.');id=u.pathname.split('/').filter(Boolean).at(-1)||'';}id=id.toLowerCase();if(!/^[a-f0-9]{1,64}$/.test(id))throw new Error('Enter a valid Gist ID or URL.');state.proof=await api('/claim/gist/verify',{...state.key,gistId:id},signal);if(!verified(state.proof))throw new Error('GitHub account ownership was not verified.');state.gist=null;state.gistId='';state.note='GitHub account ownership verified. Next, prove your Testnet wallet.';});return;}
  if(a==='sign-proof'){run(async signal=>{const proof=state.proof;if(!verified(proof)||!proof.challenge?.message||Date.parse(proof.challenge.expiresAt)<=Date.now())throw new Error('Wallet challenge expired. Verify your social account again.');const w=await verifyWallet(proof.wallet,signal);const sig=await w.sdk.signMessage(proof.challenge.message,{address:proof.wallet});if(signal.aborted)throw new DOMException("Navigation cancelled","AbortError");if(sig.error||sig.signerAddress!==proof.wallet||!PROOF.test(sig.signedMessage||''))throw new Error('Wallet proof was not signed by the selected wallet.');state.signature=sig.signedMessage;state.note='Wallet signed the ownership message. Verify it to continue.';});return;}
  if(a==='wallet-proof'){run(async signal=>{if(!verified(state.proof)||!PROOF.test(state.signature))throw new Error('Paste a valid SEP-53 wallet signature. No key or seed.');const signature=state.signature;state.signature='';try{state.proof=await api('/claim/wallet-proof',{...state.key,signature},signal);if(!state.proof.walletVerified)throw new Error('Wallet ownership was not verified.');}catch(e){if(signal.aborted)throw e;state.proof=await api('/claim/status/'+state.key.sender+'/'+state.key.paymentId,undefined,signal).catch(()=>null);throw e;}state.note='Wallet ownership verified. A separate claim transaction is required.';});return;}
  if(a==='claim-review'||a==='refund-review'){run(async signal=>{const claim=a==='claim-review';const source=claim?state.proof?.wallet:state.key.sender;if(!G.test(source||'')||!(claim?state.proof?.walletVerified&&state.payment?.claimable:state.payment?.refundable))throw new Error('This action is not currently eligible. Refresh payment status.');const {review}=await api(claim?'/claim/review':'/refund/review',state.key,signal);await setReview(review,{action:claim?'claim':'refund',source,...state.key,amount:state.payment.amount,recipient:source},signal);});return;}
  if(a==='sign-xdr'){run(async signal=>{const r=state.review;if(!r||Date.parse(r.expiresAt)<=Date.now()||r.networkPassphrase!==NETWORK)throw new Error('The review expired or network is invalid. Prepare a fresh review.');const w=await verifyWallet(r.source,signal);const sig=await w.sdk.signTransaction(r.unsignedEnvelopeXdr,{network:'TESTNET',address:r.source});if(signal.aborted)throw new DOMException("Navigation cancelled","AbortError");if(sig.error||sig.signerAddress!==r.source||(!validXdr(sig.signedTxXdr)||!exactSigned(r.unsignedEnvelopeXdr,sig.signedTxXdr)))throw new Error('The reviewed envelope was not signed by the expected wallet.');if(Date.parse(r.expiresAt)<=Date.now())throw new Error('The review expired during signing. Prepare a fresh review.');state.signed=sig.signedTxXdr;state.confirmation=false;state.note='Signed by the selected Testnet wallet. Nothing submitted yet.';});return;}
  if(a==='submit'){run(async signal=>{const r=state.review;if(!r||Date.parse(r.expiresAt)<=Date.now())throw new Error('Review expired. Prepare a new review.');if(!state.confirmation||!validXdr(state.signed))throw new Error('Provide the signed XDR and explicitly confirm this reviewed transaction.');if(!exactSigned(r.unsignedEnvelopeXdr,state.signed))throw new Error('Signed XDR must contain the exact reviewed transaction and one signature. Submission blocked.');const signedEnvelopeXdr=state.signed,reviewId=r.id;state.signed='';state.confirmation=false;state.review=null;clearTimeout(timer);state.receipt={hash:r.transactionHash,sender:r.sender,paymentId:r.paymentId,action:r.action,status:'UNKNOWN',submitted:true};writeReceipt(state.receipt);render();try{const out=await api('/submit',{reviewId,signedEnvelopeXdr},signal);if(out.hash!==r.transactionHash||out.paymentKey?.sender!==r.sender||out.paymentKey?.paymentId!==r.paymentId||!['SUCCESS','FAILED','PENDING','UNKNOWN','REJECTED','NOT_FOUND'].includes(out.status))throw new Error('Unexpected submission response. Check the receipt, do not repeat.');state.receipt={...state.receipt,status:out.status,ledger:out.ledger,shareUrl:out.shareUrl};if(out.status==='SUCCESS')await receiptCheck(signal);}catch(e){if(signal.aborted)throw e;state.note='Submission outcome is uncertain. Check the saved transaction hash before taking any further action.';throw e;}});return;}
  if(a==='check-receipt'){run(receiptCheck);return;}
 }
 return {enter,leave,render,isActive:active};
}
