/* Printable/shareable receipt content is derived only from a confirmed
 * transaction plus independently read matching payment state. No keys/proofs. */
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const H=/^[a-f0-9]{64}$/;
const G=/^G[A-Z2-7]{55}$/;
const C=/^C[A-Z2-7]{55}$/;
const P={github:'GitHub',x:'X',telegram:'Telegram',tiktok:'TikTok'};
export function publicProfile(profile,fallback={}){
 const p=profile&&typeof profile==='object'?profile:fallback,platform=p.platform||fallback.platform,handle=p.handle||fallback.handle;
 if(!P[platform]||typeof handle!=='string'||!/^[A-Za-z0-9_.-]{1,39}$/.test(handle))return null;
 if(fallback.platform&&platform!==fallback.platform||fallback.handle&&handle.toLowerCase()!==fallback.handle.toLowerCase())return null;
 const out={platform,handle};
 if(typeof p.displayName==='string'&&p.displayName.trim()&&[...p.displayName].length<=96&&!/[<>\p{Cc}\p{Cf}]/u.test(p.displayName))out.displayName=p.displayName.trim();
 if(typeof p.avatarUrl==='string'&&p.avatarUrl.length<=512){try{const u=new URL(p.avatarUrl);const gh=platform==='github'&&u.hostname==='avatars.githubusercontent.com'&&/^\/u\/\d{1,20}$/.test(u.pathname)&&[...u.searchParams].every(([k,v])=>['v','s'].includes(k)&&/^\d{1,4}$/.test(v));const x=platform==='x'&&u.hostname==='pbs.twimg.com'&&/^\/profile_images\/\d{1,30}\/[A-Za-z0-9_.-]{1,128}$/.test(u.pathname)&&!u.search&&!u.pathname.includes('..');if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&(gh||x))out.avatarUrl=u.href;}catch{}}
 return out;
}
export function profileCard(profile,label='Resolved recipient'){
 if(!profile)return '';
 const p=publicProfile(profile);if(!p)return '';
 const mark=(p.handle.replace(/[^a-z0-9]/gi,'').slice(0,2)||P[p.platform].slice(0,2)).toUpperCase();
 const profileUrl=p.platform==='github'?'https://github.com/'+encodeURIComponent(p.handle):p.platform==='x'?'https://x.com/'+encodeURIComponent(p.handle):null;
 return '<div class="recipient-profile-card"><span class="recipient-avatar" aria-hidden="true"><span>'+esc(mark)+'</span>'+(p.avatarUrl?'<img class="recipient-avatar-image" src="'+esc(p.avatarUrl)+'" alt="" width="56" height="56" loading="lazy" decoding="async" referrerpolicy="no-referrer">':'')+'</span><div class="recipient-profile-copy"><span class="recipient-profile-label">'+esc(label)+'</span>'+(p.displayName?'<strong class="recipient-display-name">'+esc(p.displayName)+'</strong>':'')+'<strong class="recipient-canonical">@'+esc(p.handle)+'</strong><small>'+esc(P[p.platform])+(p.displayName?' · Public account name':' · Canonical username')+'</small></div>'+(profileUrl?'<a class="recipient-public-link" href="'+esc(profileUrl)+'" target="_blank" rel="noopener noreferrer">View profile ↗</a>':'')+'</div>';
}
export function receiptModel(r,cfg){
 const p=r?.verifiedPayment;if(r?.status!=='SUCCESS'||r.paymentConfirmed!==true||!p||!H.test(r.hash||'')||!G.test(p.sender||'')||!C.test(p.escrowContract||'')||!H.test(p.paymentId||'')||p.asset!==cfg.asset||!['Pending','Claimed','Refunded'].includes(p.status)||p.network!=='Stellar Testnet'||typeof p.amount!=='string'||!/^(?:0|[1-9][0-9]?)(?:\.\d{1,7})?$/.test(p.amount))return null;
 const profile=publicProfile(r.recipientProfile||null);
 const action={open:'Escrow deposit',claim:'Recipient claim',refund:'Sender refund'}[r.action]||'Reviewed transaction';
 const currentStatus=p.status==='Pending'?'Funds held in escrow · recipient has not claimed':p.status==='Claimed'?'Claimed · funds settled to recipient wallet':'Refunded · funds returned to original sender';
 const verifiedAccount=r.action==='claim'&&r.identityProofVerified===true&&p.status==='Claimed'&&G.test(p.recipient||'')&&profile;
 return {title:'Tagnym Testnet payment receipt',asset:cfg.label,amount:p.amount,action,currentStatus,chainStatus:p.status,profile,
   profileLabel:verifiedAccount?'Recipient account ownership verified at claim':profile?'Intended account resolved at review':'Social account name not available in this receipt',
   sender:p.sender,recipient:G.test(p.recipient||'')?p.recipient:null,escrow:p.escrowContract,paymentId:p.paymentId,hash:r.hash,ledger:Number.isSafeInteger(r.ledger)?r.ledger:null,
   ledgerCloseTime:typeof r.ledgerCloseTime==='string'&&Number.isFinite(Date.parse(r.ledgerCloseTime))?new Date(r.ledgerCloseTime).toISOString():null,
   checkedAt:r.checkedAt||null,expiresAt:p.expiresAt,assetContract:p.assetContract||cfg.assetContract,assetIssuer:cfg.issuer||null,fee:r.feeStroops||null,
   explorer:'https://stellar.expert/explorer/testnet/tx/'+r.hash,shareUrl:r.confirmedShareUrl||null};
}
const date=v=>{const d=new Date(/^\d+$/.test(String(v))?Number(v)*1000:v);return Number.isNaN(+d)?'Not reported':d.toLocaleString()};
const receiptRows=m=>[
 ['Receipt action',m.action],['Payment status',m.currentStatus],['Recipient account',m.profile?P[m.profile.platform]+' · @'+m.profile.handle+(m.profile.displayName?' ('+m.profile.displayName+')':''):'Not reported'],
 ['Identity evidence',m.profileLabel],['Sender wallet',m.sender],...(m.recipient?[['Recipient wallet (on-chain)',m.recipient]]:[]),['Escrow contract',m.escrow],['Asset contract',m.assetContract],...(m.assetIssuer?[['USDC issuer',m.assetIssuer]]:[]),['Payment ID',m.paymentId],['Transaction hash',m.hash],['Ledger',m.ledger??'Not reported'],['Chain confirmation time',m.ledgerCloseTime?date(m.ledgerCloseTime):'Not reported'],['Receipt checked at',m.checkedAt?date(m.checkedAt)+' (browser check time)':'Not reported'],['Escrow expiry',date(m.expiresAt)],...(m.fee?[['Reviewed fee (XLM stroops)',m.fee]]:[])
];
export function receiptText(m){return [m.title,m.amount+' '+m.asset,...receiptRows(m).map(([k,v])=>k+': '+v),'Explorer: '+m.explorer,...(m.shareUrl?['Payment link: '+m.shareUrl]:[]),'Stellar Testnet only. Escrow deposit does not itself mean that the recipient has claimed.'].join('\n');}
export function receiptMarkup(m,{actions=false}={}){
 const rows=receiptRows(m).map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join('');
 return '<article class="real-proof-receipt" id="payment-proof" aria-labelledby="payment-proof-title"><div class="proof-header"><div><span class="proof-wordmark">Tagnym · VERIFIED TESTNET</span><h2 id="payment-proof-title">Payment receipt</h2></div><span class="proof-status '+(m.chainStatus==='Claimed'?'settled':m.chainStatus==='Refunded'?'returned':'held')+'">'+esc(m.chainStatus==='Claimed'?'Claimed':m.chainStatus==='Refunded'?'Refunded':'In escrow')+'</span></div><div class="proof-amount">'+esc(m.amount)+' <small>'+esc(m.asset)+'</small></div><p class="proof-explanation">'+esc(m.currentStatus)+'. The transaction below is confirmed on Stellar Testnet.</p>'+ (m.profile?'<div class="proof-identity"><strong>@'+esc(m.profile.handle)+'</strong><span>'+esc(P[m.profile.platform])+ (m.profile.displayName?' · '+esc(m.profile.displayName):'')+'</span><small>'+esc(m.profileLabel)+'</small></div>':'')+'<dl class="proof-details">'+rows+'</dl><a class="proof-explorer" href="'+esc(m.explorer)+'" target="_blank" rel="noopener noreferrer">Verify this transaction on Stellar Testnet ↗</a>'+(m.shareUrl?'<p class="proof-claim-link">Payment link: <a href="'+esc(m.shareUrl)+'">'+esc(m.shareUrl)+'</a></p>':'')+'<p class="proof-foot">Testnet only. This is a record of the stated on-chain action, not a receipt for mainnet funds. A deposit does not itself mean the recipient has claimed.</p>'+(actions?'<div class="proof-actions"><button class="button primary" type="button" data-real="receipt-download">Download receipt</button><button class="button secondary" type="button" data-real="receipt-print">Print receipt</button><button class="button secondary" type="button" data-real="receipt-copy">Copy receipt details</button>'+(navigator.share?'<button class="button secondary" type="button" data-real="receipt-share">Share receipt</button>':'')+'<button class="button secondary" type="button" data-real="receipt-email">Compose email</button></div>':'')+'</article>';
}
export function receiptDocument(m){
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(m.title)+'</title><style>body{font-family:system-ui,sans-serif;color:#0f101a;background:#f1f3f6;margin:0;padding:24px}article{background:#fff;border:1px solid #0f101a;border-radius:16px;max-width:760px;margin:auto;padding:24px}.proof-header{display:flex;justify-content:space-between;gap:12px}.proof-wordmark{font-size:12px;font-weight:700}.proof-amount{font-size:38px;font-weight:750;overflow-wrap:anywhere}.proof-amount small{font-size:17px}.proof-status{border:1px solid #0f101a;background:#99eeff;padding:7px;border-radius:8px;height:max-content}.proof-identity{border:1px solid #0f101a;padding:12px;border-radius:10px;display:grid;gap:5px}.proof-details>div{display:grid;grid-template-columns:1fr 2fr;gap:12px;border-bottom:1px solid #d9dce0;padding:9px 0}.proof-details dt{font-size:13px;color:#545560}.proof-details dd{margin:0;overflow-wrap:anywhere;font-size:13px;font-weight:600}.proof-foot,.proof-claim-link{font-size:12px;overflow-wrap:anywhere}.proof-explorer{color:#164290;overflow-wrap:anywhere}@media print{body{background:#fff;padding:0}article{border:0;padding:0;max-width:none}.proof-details>div{break-inside:avoid}}@media(max-width:480px){body{padding:10px}article{padding:14px}.proof-details>div{grid-template-columns:1fr;gap:4px}}</style><body>'+receiptMarkup(m)+'</body></html>';
}
