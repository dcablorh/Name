/* A greeting label is optional, untrusted presentation metadata. The sender
 * and payment ID always come from the original asset-specific route. The
 * label is never included in account verification or transaction requests. */
const HANDLE=/^[A-Za-z0-9_.-]{1,39}$/;
const ROUTE=/^(#real(?:-usdc)?)\/claim\/(G[A-Z2-7]{55})\/([a-f0-9]{64})$/;
export function parseGreetingClaim(hash,expectedRoute){
 const [base,query,...extra]=String(hash).split('?');
 const m=ROUTE.exec(base);
 if(!m||m[1]!==expectedRoute||extra.length)return null;
 let hint=null;
 if(query!==undefined){
  const q=new URLSearchParams(query);
  const entries=[...q];
  if(entries.length===1&&entries[0][0]==='to'&&HANDLE.test(entries[0][1]))hint=entries[0][1];
 }
 return {sender:m[2],paymentId:m[3],hint};
}
export function personalizeClaimLink(rawUrl,handle){
 if(!rawUrl||!HANDLE.test(handle||''))return rawUrl;
 const u=new URL(rawUrl);
 if(!ROUTE.test(u.hash)||u.search||u.username||u.password)return rawUrl;
 u.hash+='?to='+encodeURIComponent(handle);
 return u.href;
}
export function claimGreeting(payment,proof,hint){
 if(!payment?.claimable||payment.status!=='Pending')return null;
 const owned=(proof?.identityVerified===true||proof?.oauthVerified===true)&&HANDLE.test(proof.handle||'');
 const handle=owned?proof.handle:HANDLE.test(hint||'')?hint:null;
 return {heading:handle?'Hey, @'+handle+'!':'Hey there!',amount:String(payment.amount).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1'),source:owned?'verified':handle?'link':'none'};
}
