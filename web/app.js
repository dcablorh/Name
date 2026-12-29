import {createOutboundFlow} from './outbound.js';
import {createBridgeFlow} from './bridge.js';
import {createRealFlow,realUsdcAvailable} from './real-payments.js';
import {MARKETING} from './marketing.js';
const root=document.querySelector('#root');
const realFlow=createRealFlow(root),usdcFlow=createRealFlow(root,{asset:'usdc'}),bridgeFlow=createBridgeFlow(root),outboundFlow=createOutboundFlow(root);
const state={route:'',status:null,evidence:null};
const icons = {
 arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>', back:'<path d="M19 12H5m5 5-5-5 5-5"/>', send:'<path d="m3 10 18-7-7 18-3.5-7.5L3 10Zm7.5 3.5L21 3"/>',
 inbox:'<path d="M4 5h16l2 12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2L4 5Zm-2 10h6l2 2h4l2-2h6"/>',
 home:'<path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z"/>', activity:'<path d="M4 6h16M4 12h16M4 18h11"/><circle cx="2" cy="6" r=".6"/><circle cx="2" cy="12" r=".6"/>',
 wallet:'<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9V7a2 2 0 0 1 1.5-2l12-3v3M14 12h7v4h-7a2 2 0 0 1 0-4Z"/>',
 shield:'<path d="M12 3 21 6v5c0 5-3.5 8.5-9 10-5.5-1.5-9-5-9-10V6l9-3Z"/><path d="m9 12 2 2 4-4"/>',
 route:'<circle cx="5" cy="5" r="2"/><circle cx="19" cy="19" r="2"/><path d="M7 5h7a4 4 0 0 1 0 8h-4a3 3 0 0 0 0 6h7"/>',
 lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>',
 link:'<path d="m10 13 4-4m-6 6-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m4 4 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(1 -1) scale(.92)"/>',
 plus:'<path d="M12 5v14M5 12h14"/>', check:'<path d="m5 12 4 4L19 6"/>', close:'<path d="m6 6 12 12M6 18 18 6"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8v.2"/>',
 alert:'<path d="m12 3 10 18H2L12 3Zm0 6v5m0 3v.2"/>', refresh:'<path d="M20 7a9 9 0 0 0-15-1L3 9m0 0V3m0 6h6m-5 8a9 9 0 0 0 15 1l2-3m0 0v6m0-6h-6"/>',
 chevron:'<path d="m9 6 6 6-6 6"/>', dot:'<circle cx="12" cy="12" r="2"/>', external:'<path d="M13 5h6v6m0-6-9 9m7 0v5H5V7h5"/>',
 profile:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>', fingerprint:'<path d="M4 12v-2a8 8 0 0 1 16 0v5m-13 1v-6a5 5 0 0 1 10 0v8m-7 3v-9a2 2 0 0 1 4 0v9"/>',
 refund:'<path d="M9 4 3 10l6 6M3 10h12a6 6 0 0 1 0 12"/>',
 github:'<path d="M9 19c-4 1-4-2-6-3m12 5v-3.5a3 3 0 0 0-.8-2.3c2.8-.3 5.8-1.4 5.8-6.3a4.9 4.9 0 0 0-1.3-3.4A4.5 4.5 0 0 0 18.6 2S17.5 1.6 15 3.2a13 13 0 0 0-6 0C6.5 1.6 5.4 2 5.4 2a4.5 4.5 0 0 0-.1 3.5A4.9 4.9 0 0 0 4 8.9c0 4.9 3 6 5.8 6.3A3 3 0 0 0 9 17.5V21"/>',
};
const icon = (name,size=19) => `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[name]||icons.dot}</svg>`;
const escape = (v='') => String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function api(path){const response=await fetch('/api'+path,{headers:{Accept:'application/json'},cache:'no-store'});if(!response.ok)throw Error('Service unavailable');return response.json();}
const bridgeEnabled=()=>state.status?.features?.bridge===true;
function landing(){
 const t=document.createElement('template');t.innerHTML=MARKETING;const c=t.content;
 const qs=q=>c.querySelector(q),set=(q,v)=>{const el=qs(q);if(el)el.textContent=v};
 const usdc=realUsdcAvailable(state.status?.realUsdc),xlm=state.status?.real;
 set('.poster-note',usdc?'Stellar Testnet · separate test XLM and test USDC escrows. Social account verification and a Testnet wallet are required.':'Stellar Testnet · native test XLM. Social account verification and a Testnet wallet are required.');
 if(usdc){const a=document.createElement('a');a.className='button secondary';a.href='#real-usdc/send';a.innerHTML='Send test USDC '+icon('arrow',15);qs('.poster-actions')?.append(a);const story=c.querySelectorAll('.story-row')[1];if(story)story.querySelector('p').textContent='The selected test XLM or test USDC stays in its own escrow until the intended person claims. An expired unclaimed payment can be refunded by its original sender.';set('.interlude-copy p','Send either supported Testnet asset using your own wallet, or verify a claim using your configured social account.');}
 const keys=['github','x','telegram','tiktok'];const names={github:'GitHub',x:'X',telegram:'Telegram',tiktok:'TikTok'};
 c.querySelectorAll('.platform-poster').forEach((el,i)=>{const p=keys[i],x=(xlm?.canOpen??xlm?.canOpenClaim)===true&&xlm?.providerReadiness?.[p]===true,u=usdc&&(state.status.realUsdc.canOpen??state.status.realUsdc.canOpenClaim)===true&&state.status.realUsdc.providerReadiness?.[p]===true;
  const bottom=el.querySelector('.platform-poster-bottom');if(bottom)bottom.innerHTML='<strong>'+(x||u?'Configured':'Not configured')+'</strong>'+(x||u?'<a class="button primary" href="'+(x?'#real/send':'#real-usdc/send')+'">Send with '+names[p]+' '+icon('arrow',15)+'</a>':'<button class="button secondary" disabled>Unavailable</button>');});
 if(state.status?.features?.outbound===true){const a=document.createElement('a');a.href='#receive';a.textContent='Cross-chain receive';qs('.poster-links')?.append(a);}
 if(bridgeEnabled()){const nav=qs('.poster-links');if(nav){const a=document.createElement('a');a.href='#bridge';a.textContent='Fund wallet';nav.append(a)}const proof=qs('.testnet-marketing-actions');if(proof){const a=document.createElement('a');a.className='text-link';a.href='#bridge';a.textContent='Fund your Stellar wallet ↗';proof.append(a)}}
 return t.innerHTML;
}
function refreshLandingProof(){
 const e=state.evidence,verified=e?.verified===true&&e.network==='Stellar Testnet'&&/^[a-f0-9]{64}$/.test(e.claimHash||'');
 const label=document.getElementById('landing-pq-status'),desc=document.getElementById('landing-pq-description');if(label)label.textContent=verified?'TESTNET VERIFIED':'EVIDENCE UNAVAILABLE';if(desc)desc.textContent=verified?'ML-DSA authorization demonstrated in a separate confirmed Testnet transaction.':'Independent post-quantum receipt is not currently available. No verification claim is made.';
 if(verified){const area=root.querySelector('.testnet-marketing-actions');if(area&&!area.querySelector('.historical-receipt')){const a=document.createElement('a');a.className='text-link historical-receipt';a.href='https://stellar.expert/explorer/testnet/tx/'+e.claimHash;a.target='_blank';a.rel='noopener noreferrer';a.textContent='View verified Testnet receipt ↗';area.append(a)}}
}
async function loadLandingProof(){try{state.evidence=await api('/evidence')}catch{state.evidence=null}if(!state.route)refreshLandingProof();}
let posterObserver=null,posterFrame=0,carouselFrame=0;
const posterReduced=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function closePosterMenu(){const nav=root.querySelector('.poster-nav');const b=nav?.querySelector('.poster-menu');nav?.classList.remove('menu-open');if(b){b.setAttribute('aria-expanded','false');b.setAttribute('aria-label','Expand navigation');}}
function togglePosterMenu(b){const nav=b.closest('.poster-nav');if(!nav)return;const opened=nav.classList.toggle('menu-open');b.setAttribute('aria-expanded',String(opened));b.setAttribute('aria-label',opened?'Collapse navigation':'Expand navigation')}
function toggleLandingMotion(button){const target=document.getElementById(button.dataset.motionTarget);if(!target)return;const paused=target.classList.toggle('is-paused');button.setAttribute('aria-pressed',String(paused));if(button.dataset.motionTarget==='poster-ticker'){button.textContent=paused?'▶':'Ⅱ';button.setAttribute('aria-label',paused?'Resume ticker':'Pause ticker')}else{button.textContent=paused?'Resume motion ▶':'Pause motion Ⅱ';button.setAttribute('aria-label',paused?'Resume moving cards':'Pause moving cards')}}
function measureCarousel(){const track=document.getElementById('platform-carousel');if(!track)return;const cards=[...track.querySelectorAll('.platform-poster')];const rect=track.getBoundingClientRect();const center=rect.left+rect.width/2;let idx=0,dist=Infinity;cards.forEach((c,i)=>{const r=c.getBoundingClientRect();const d=Math.abs(r.left+r.width/2-center);if(d<dist){idx=i;dist=d;}});track.dataset.active=String(idx);root.querySelectorAll('[data-action="carousel-dot"]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.carouselIndex)===idx)))}
function moveCarousel(n,absolute=false){const track=document.getElementById('platform-carousel');if(!track)return;const cards=[...track.querySelectorAll('.platform-poster')];let i=absolute?n:Number(track.dataset.active||'0')+n;i=Math.max(0,Math.min(cards.length-1,i));const c=cards[i];if(!c)return;const t=track.getBoundingClientRect(),r=c.getBoundingClientRect();track.scrollTo({left:track.scrollLeft+r.left+r.width/2-(t.left+t.width/2),behavior:posterReduced()?'auto':'smooth'});track.dataset.active=String(i);root.querySelectorAll('[data-action="carousel-dot"]').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.carouselIndex)===i)))}
function refreshPosterScroll(){posterFrame=0;const nav=root.querySelector('.poster-nav');if(!nav)return;nav.classList.toggle('is-condensed',window.scrollY>130);if(window.scrollY<=130)closePosterMenu();const frame=root.querySelector('.poster-frame');if(frame&&!posterReduced())frame.style.setProperty('--poster-scroll',String(Math.min(window.scrollY,1000)));}
function initPosterMotion(){disconnectPosterMotion();const poster=root.querySelector('.slush-poster');if(!poster)return;refreshPosterScroll();const track=document.getElementById('platform-carousel');if(track){track.dataset.active='0';track.addEventListener('scroll',()=>{if(!carouselFrame)carouselFrame=requestAnimationFrame(()=>{carouselFrame=0;measureCarousel()})},{passive:true});}if(posterReduced()||!('IntersectionObserver' in window)){poster.querySelectorAll('[data-reveal]').forEach(el=>el.classList.add('inview'));return}poster.classList.add('motion-ready');posterObserver=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){e.target.classList.add('inview');posterObserver?.unobserve(e.target)}},{threshold:.16});poster.querySelectorAll('[data-reveal]').forEach(el=>posterObserver.observe(el));}
function disconnectPosterMotion(){posterObserver?.disconnect();posterObserver=null;if(posterFrame){cancelAnimationFrame(posterFrame);posterFrame=0;}if(carouselFrame){cancelAnimationFrame(carouselFrame);carouselFrame=0;}}
window.addEventListener('scroll',()=>{if(!posterFrame&&root.querySelector('.poster-nav'))posterFrame=requestAnimationFrame(refreshPosterScroll)},{passive:true});
root.addEventListener('pointermove',e=>{if(posterReduced())return;const stage=e.target.closest('.poster-stage');if(!stage)return;const r=stage.getBoundingClientRect();stage.style.setProperty('--pointer-x',`${((e.clientX-r.left)/r.width-.5)*15}px`);stage.style.setProperty('--pointer-y',`${((e.clientY-r.top)/r.height-.5)*10}px`);},{passive:true});
root.addEventListener('pointerleave',()=>{const stage=root.querySelector('.poster-stage');if(stage){stage.style.setProperty('--pointer-x','0px');stage.style.setProperty('--pointer-y','0px');}},{passive:true});


function route(){
 const hash=location.hash,old=state.route;
 if(hash.startsWith('#app')){location.replace('#real/send');return;}
 const isBridge=hash==='#bridge'||hash.startsWith('#bridge/'),isUsdc=hash==='#real-usdc'||hash.startsWith('#real-usdc/'),isReal=hash==='#real'||hash.startsWith('#real/');
 const isOutbound=hash==='#receive';
 const next=isOutbound?'receive':isBridge?'bridge':isUsdc?'real-usdc':isReal?'real':'';
 if(old!==next){if(old==='receive')outboundFlow.leave();if(old==='bridge')bridgeFlow.leave();if(old==='real-usdc')usdcFlow.leave();if(old==='real')realFlow.leave();disconnectPosterMotion();state.route=next;}
 if(next){const statuses={xlm:state.status?.real,usdc:state.status?.realUsdc,outbound:state.status?.features?.outbound===true};if(isOutbound){outboundFlow.enter(state.status?.features?.outbound===true);document.title='Receive on another chain · Tagnym';}else if(isBridge){bridgeFlow.enter();document.title='Fund wallet · Tagnym';}else if(isUsdc){usdcFlow.enter(hash,bridgeEnabled(),statuses);document.title='Test USDC · Tagnym';}else{realFlow.enter(hash,bridgeEnabled(),statuses);document.title='Real Testnet · Tagnym';}if(old!==next)window.scrollTo(0,0);return;}
 if(root.querySelector('.marketing')&&old===next)return;
 root.innerHTML=landing();initPosterMotion();refreshLandingProof();loadLandingProof();document.title='Tagnym — Pay a name, not an address.';window.scrollTo(0,0);
 if(hash&&hash!=='#home')requestAnimationFrame(()=>document.getElementById(hash.slice(1))?.scrollIntoView());
}
root.addEventListener('click',e=>{const b=e.target.closest('[data-action]');if(b&&!b.disabled)switch(b.dataset.action){case 'poster-menu':togglePosterMenu(b);break;case 'toggle-motion':toggleLandingMotion(b);break;case 'carousel-prev':moveCarousel(-1);break;case 'carousel-next':moveCarousel(1);break;case 'carousel-dot':moveCarousel(Number(b.dataset.carouselIndex),true);break;}if(e.target.closest('.poster-links a'))closePosterMenu();});
document.querySelector('.skip-link')?.addEventListener('click',e=>{e.preventDefault();const content=document.getElementById('content');content?.focus();content?.scrollIntoView();});
window.addEventListener('hashchange',route);async function initialize(){try{state.status=await api('/status')}catch{state.status=null;}route();}initialize();
