/** Server-only consented notification directory and outbox. Deliberately inert until wired.
 * Caller must derive verifiedIdentity from a recent successful provider proof, never client JSON.
 */
import {createHmac,createCipheriv,createDecipheriv,randomBytes,randomInt,timingSafeEqual} from 'node:crypto';
import {StrKey} from '@stellar/stellar-sdk';
import {ApiError} from './identity.mjs';
import {normalizeNotificationEmail} from './real-notification-providers.mjs';
const fail=(s,c,m)=>{throw new ApiError(s,c,m)};
const DAY=86400000,LIFE=600000;
const token=()=>randomBytes(24).toString('base64url');
const exact=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
function setup({secretHex,epoch,origin}){
  if(!/^[a-f0-9]{64}$/.test(secretHex??'')||!/^[A-Za-z0-9_-]{16,128}$/.test(epoch??''))throw Error('Invalid notification secret/configuration');
  const u=new URL(origin);if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('Invalid notification origin');
  const key=s=>createHmac('sha256',Buffer.from(secretHex,'hex')).update(s).digest(), h=key('tagnym-notification-hmac-v1'),k=key('tagnym-notification-aes-v1');
  const mac=v=>createHmac('sha256',h).update(JSON.stringify([epoch,v])).digest('hex');
  function identityKey(i){
    if(!['github','x','telegram','tiktok'].includes(i?.platform)||typeof i.realm!=='string'||!i.realm||i.realm.length>128||
      typeof i.stableId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(i.stableId))fail(403,'NOTIFICATION_IDENTITY_REQUIRED','Recent verified recipient identity required.');
    return mac(['identity',i.platform,i.realm,i.stableId])
  }
  function seal(v,identity,channel){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',k,iv);c.setAAD(Buffer.from(identity+':'+channel));return Buffer.concat([iv,c.update(JSON.stringify(v),'utf8'),c.final(),c.getAuthTag()]).toString('base64url')}
  function open(v,identity,channel){const b=Buffer.from(v,'base64url'),d=createDecipheriv('aes-256-gcm',k,b.subarray(0,12));d.setAAD(Buffer.from(identity+':'+channel));d.setAuthTag(b.subarray(-16));return JSON.parse(Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString())}
  return {identityKey,seal,open,mac,origin:u.origin,epoch,marker:mac(['marker',u.origin])};
}
async function tx(pool,fn){const c=await pool.connect();try{await c.query('BEGIN');const v=await fn(c);await c.query('COMMIT');return v}catch(e){try{await c.query('ROLLBACK')}catch{}throw e}finally{c.release()}}
async function lock(c){await c.query("SELECT pg_advisory_xact_lock(hashtextextended('tagnym-notifications-v1',0))")}
async function marker(c,s){const {rows}=await c.query('SELECT epoch,marker FROM tagnym_notification_meta WHERE singleton=1 FOR SHARE');if(rows.length!==1||rows[0].epoch!==s.epoch||!exact(rows[0].marker,s.marker))throw Error('Notification store unavailable')}
export async function provisionNotifications({pool,...config}){
  const s=setup(config);
  await tx(pool,async c=>{
    await c.query('CREATE TABLE tagnym_notification_meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1),epoch TEXT NOT NULL,marker TEXT NOT NULL)');
    await c.query('INSERT INTO tagnym_notification_meta VALUES(1,$1,$2)',[s.epoch,s.marker]);
    await c.query(`CREATE TABLE tagnym_notification_challenge (id TEXT PRIMARY KEY,identity TEXT NOT NULL,channel TEXT NOT NULL,contact_key TEXT NOT NULL,sealed TEXT NOT NULL,proof TEXT NOT NULL,created_at BIGINT NOT NULL,expires_at BIGINT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL)`);
    await c.query(`CREATE TABLE tagnym_notification_preference (identity TEXT PRIMARY KEY,channel TEXT NOT NULL,contact_key TEXT NOT NULL,sealed TEXT NOT NULL,revision TEXT NOT NULL,unsubscribe_hash TEXT UNIQUE NOT NULL,verified_at BIGINT NOT NULL,revoked BOOLEAN NOT NULL DEFAULT FALSE)`);
    await c.query(`CREATE TABLE tagnym_notification_outbox (id TEXT PRIMARY KEY,identity TEXT NOT NULL,revision TEXT NOT NULL,sender TEXT NOT NULL,payment_id TEXT NOT NULL,escrow_contract TEXT NOT NULL,claim_url TEXT NOT NULL,tx_hash TEXT NOT NULL,created_at BIGINT NOT NULL,expires_at BIGINT NOT NULL,status TEXT NOT NULL)`);
    await c.query('CREATE INDEX tagnym_notification_rate ON tagnym_notification_outbox(created_at,identity,sender)');
    await c.query('CREATE INDEX tagnym_notification_challenge_rate ON tagnym_notification_challenge(created_at,identity,contact_key)');
  });
}
export async function createNotifications({pool,providers,verifyDeposit,verifyDispatch,now=Date.now,...config}){
  const s=setup(config);
  if(typeof verifyDeposit!=='function'||typeof verifyDispatch!=='function')throw Error('Confirmed chain verifier required');
  await tx(pool,c=>marker(c,s));
  const run=fn=>tx(pool,async c=>{await marker(c,s);await lock(c);return fn(c)});
  const count=async(c,sql,args)=>Number((await c.query(sql,args)).rows[0].count);
  async function begin(i,channel,contact){
    const identity=s.identityKey(i),id=token(),at=now(),expires=at+LIFE,code=channel==='email'?String(randomInt(10000000,100000000)):token();
    const contactKey=s.mac(['contact',channel,contact]),sealed=s.seal({contact},identity,channel);
    await run(async c=>{
      if(await count(c,'SELECT COUNT(*) AS count FROM tagnym_notification_challenge WHERE created_at>$1',[at-DAY])>=30||
         await count(c,'SELECT COUNT(*) AS count FROM tagnym_notification_challenge WHERE created_at>$1 AND (identity=$2 OR contact_key=$3)',[at-DAY,identity,contactKey])>=3)
         fail(429,'NOTIFICATION_RATE_LIMIT','Notification enrollment limit reached.');
      await c.query("UPDATE tagnym_notification_challenge SET status='replaced',sealed='',proof='' WHERE identity=$1 AND status IN ('pending','linked')",[identity]);
      await c.query('INSERT INTO tagnym_notification_challenge VALUES($1,$2,$3,$4,$5,$6,$7,$8,0,$9)',
        [id,identity,channel,contactKey,sealed,s.mac(['proof',id,code]),at,expires,'pending']);
    });
    return {id,identity,code,expires};
  }
  async function startEmailEnrollment({verifiedIdentity,email,consent}){
    if(consent!==true||!providers?.emailEnabled)fail(403,'NOTIFICATION_CONSENT_REQUIRED','Email enrollment requires explicit consent and configured delivery.');
    const contact=normalizeNotificationEmail(email),b=await begin(verifiedIdentity,'email',contact);
    // This request may attempt delivery once, but no code is exposed to the HTTP/browser caller.
    try{const accepted=await providers.sendEmail({to:contact,subject:'Verify your Tagnym notification email',
      text:'Your Tagnym notification verification code is '+b.code+'. It expires in 10 minutes. Ignore this message if you did not request it.',
      idempotencyKey:'tagnym-verify-'+b.id});if(accepted?.accepted!==true)throw Error('acceptance')}
    catch{await run(c=>c.query("UPDATE tagnym_notification_challenge SET status='uncertain',sealed='' WHERE id=$1",[b.id]));fail(503,'NOTIFICATION_VERIFICATION_UNCERTAIN','Email acceptance was not verified. Notifications remain disabled.')}
    return {challengeId:b.id,expiresAt:b.expires,status:'VERIFICATION_CODE_REQUESTED'};
  }
  async function setPreference(c,identity,channel,contact){
    const revision=token(),unsubscribe=token(),key=s.mac(['contact',channel,contact]);
    // A destination's consent applies only to the verified identity that enrolled it.
    await c.query(`INSERT INTO tagnym_notification_preference VALUES($1,$2,$3,$4,$5,$6,$7,FALSE)
      ON CONFLICT(identity) DO UPDATE SET channel=excluded.channel,contact_key=excluded.contact_key,sealed=excluded.sealed,revision=excluded.revision,
      unsubscribe_hash=excluded.unsubscribe_hash,verified_at=excluded.verified_at,revoked=FALSE`,
      [identity,channel,key,s.seal({contact,unsubscribe},identity,channel),revision,s.mac(['unsubscribe',unsubscribe]),now()]);
  }
  async function verifyEmailEnrollment({verifiedIdentity,challengeId,code}){
    const identity=s.identityKey(verifiedIdentity);let ok=false;
    if(typeof challengeId!=='string'||typeof code!=='string'||!/^[0-9]{8}$/.test(code))fail(400,'NOTIFICATION_CODE_INVALID','Invalid verification code.');
    await run(async c=>{
      const q=await c.query("SELECT * FROM tagnym_notification_challenge WHERE id=$1 AND identity=$2 AND channel='email' FOR UPDATE",[challengeId,identity]),row=q.rows[0];
      if(!row||row.status!=='pending'||Number(row.expires_at)<=now()||row.attempts>=5)return;
      if(!exact(row.proof,s.mac(['proof',challengeId,code]))){await c.query("UPDATE tagnym_notification_challenge SET attempts=attempts+1,status=CASE WHEN attempts+1>=5 THEN 'failed' ELSE status END,sealed=CASE WHEN attempts+1>=5 THEN '' ELSE sealed END,proof=CASE WHEN attempts+1>=5 THEN '' ELSE proof END WHERE id=$1",[challengeId]);return}
      const {contact}=s.open(row.sealed,identity,'email');await setPreference(c,identity,'email',contact);
      await c.query("UPDATE tagnym_notification_challenge SET status='verified',sealed='',proof='' WHERE id=$1",[challengeId]);ok=true;
    });
    if(!ok)fail(403,'NOTIFICATION_CODE_INVALID','Verification failed or expired.');
    return {verified:true,channel:'email'};
  }
  async function startTelegramEnrollment({verifiedIdentity,consent}){
    if(consent!==true||!providers?.telegramEnabled)fail(403,'NOTIFICATION_CONSENT_REQUIRED','Telegram enrollment requires explicit consent and configured bot.');
    const b=await begin(verifiedIdentity,'telegram','pending-'+s.identityKey(verifiedIdentity));
    // One-time /start payload is distinct from the browser challenge ID.
    await run(c=>c.query('UPDATE tagnym_notification_challenge SET proof=$2 WHERE id=$1',[b.id,s.mac(['telegram-start',b.code])]));
    return {challengeId:b.id,startUrl:'https://t.me/'+providers.telegramBotUsername+'?start='+b.code,expiresAt:b.expires,status:'BOT_START_REQUIRED'};
  }
  async function handleTelegramWebhook({secret,update}){
    if(!providers?.telegramEnabled||!exact(secret,providers.telegramWebhookSecret))fail(403,'NOTIFICATION_WEBHOOK_INVALID','Invalid Telegram webhook.');
    const m=update?.message,chat=m?.chat,id=m?.from?.id;
    if(!m||chat?.type!=='private'||!Number.isSafeInteger(id)||id<=0||chat.id!==id||m.from.is_bot!==false||typeof m.text!=='string')return {handled:false};
    const chatId=String(id);
    if(m.text==='/stop'){
      await run(async c=>{
        const key=s.mac(['contact','telegram',chatId]);
        await c.query("UPDATE tagnym_notification_preference SET revoked=TRUE,sealed='' WHERE channel='telegram' AND contact_key=$1",[key]);
        await c.query("UPDATE tagnym_notification_challenge SET status='revoked',sealed='',proof='' WHERE channel='telegram' AND contact_key=$1 AND status='linked'",[key]);
      });
      return {handled:true,revoked:true};
    }
    const match=/^\/start ([A-Za-z0-9_-]{32})$/.exec(m.text);if(!match)return {handled:false};
    let linked=null;
    const code=String(randomInt(10000000,100000000));
    await run(async c=>{
      const q=await c.query("SELECT * FROM tagnym_notification_challenge WHERE channel='telegram' AND proof=$1 AND status IN ('pending','linked') FOR UPDATE",[s.mac(['telegram-start',match[1]])]);
      if(q.rows.length!==1||Number(q.rows[0].expires_at)<=now())return;
      const row=q.rows[0];await c.query("UPDATE tagnym_notification_challenge SET status='linked',sealed=$2,contact_key=$3,proof=$4 WHERE id=$1",[row.id,s.seal({contact:chatId},row.identity,'telegram'),s.mac(['contact','telegram',chatId]),s.mac(['proof',row.id,code])]);linked=row.id;
    });
    if(linked){
      // /start was sent by this private chat after the user explicitly opted in.
      try{const delivered=await providers.sendTelegram({chatId,text:'Your Tagnym notification verification code is '+code+'. Enter it on the website to finish linking. It expires in 10 minutes.'});if(delivered?.accepted!==true)throw Error('acceptance')}
      catch{await run(c=>c.query("UPDATE tagnym_notification_challenge SET status='uncertain',sealed='',proof='' WHERE id=$1 AND status='linked'",[linked]));}
    }
    return {handled:!!linked,verified:false};
  }
  async function telegramLinkStatus({verifiedIdentity,challengeId}){
    const identity=s.identityKey(verifiedIdentity),q=await run(c=>c.query("SELECT * FROM tagnym_notification_challenge WHERE id=$1 AND identity=$2 AND channel='telegram'",[challengeId,identity]));
    const row=q.rows[0];if(!row||row.status!=='linked'||Number(row.expires_at)<=now())return {linked:false};
    const {contact}=s.open(row.sealed,identity,'telegram');
    return {linked:true,maskedChat:'••••'+contact.slice(-4),codeRequired:true};
  }
  async function confirmTelegramEnrollment({verifiedIdentity,challengeId,consent,code}){
    if(consent!==true)fail(403,'NOTIFICATION_CONSENT_REQUIRED','Confirm the linked Telegram chat before enabling notifications.');
    if(typeof code!=='string'||! /^[0-9]{8}$/.test(code))fail(400,'NOTIFICATION_CODE_INVALID','Enter the Telegram verification code.');
    const identity=s.identityKey(verifiedIdentity);let ok=false;
    await run(async c=>{
      const q=await c.query("SELECT * FROM tagnym_notification_challenge WHERE id=$1 AND identity=$2 AND channel='telegram' FOR UPDATE",[challengeId,identity]),row=q.rows[0];
      if(!row||row.status!=='linked'||Number(row.expires_at)<=now()||row.attempts>=5)return;
      if(!exact(row.proof,s.mac(['proof',challengeId,code]))){await c.query("UPDATE tagnym_notification_challenge SET attempts=attempts+1,status=CASE WHEN attempts+1>=5 THEN 'failed' ELSE status END,sealed=CASE WHEN attempts+1>=5 THEN '' ELSE sealed END,proof=CASE WHEN attempts+1>=5 THEN '' ELSE proof END WHERE id=$1",[challengeId]);return}
      const {contact}=s.open(row.sealed,identity,'telegram');
      await setPreference(c,identity,'telegram',contact);
      await c.query("UPDATE tagnym_notification_challenge SET status='verified',sealed='',proof='' WHERE id=$1",[row.id]);ok=true;
    });
    if(!ok)fail(403,'NOTIFICATION_CHAT_INVALID','Linked chat was replaced, invalid or expired.');
    return {verified:true,channel:'telegram'};
  }
  async function revoke({verifiedIdentity}){
    const identity=s.identityKey(verifiedIdentity);
    await run(async c=>{await c.query("UPDATE tagnym_notification_preference SET revoked=TRUE,sealed='' WHERE identity=$1",[identity]);await c.query("UPDATE tagnym_notification_challenge SET status='revoked',sealed='',proof='' WHERE identity=$1 AND status IN ('pending','linked')",[identity])});
    return {revoked:true};
  }
  async function revokeByToken(unsubscribe){
    if(typeof unsubscribe!=='string'||!/^[A-Za-z0-9_-]{32}$/.test(unsubscribe))return {revoked:false};
    const r=await run(async c=>{
      const q=await c.query("UPDATE tagnym_notification_preference SET revoked=TRUE,sealed='' WHERE unsubscribe_hash=$1 RETURNING identity",[s.mac(['unsubscribe',unsubscribe])]);
      for(const row of q.rows)await c.query("UPDATE tagnym_notification_challenge SET status='revoked',sealed='',proof='' WHERE identity=$1 AND status IN ('pending','linked')",[row.identity]);
      return q;
    });
    return {revoked:r.rows.length>0};
  }
  async function preferenceStatus({verifiedIdentity}){
    const id=s.identityKey(verifiedIdentity),r=await run(c=>c.query('SELECT channel,verified_at,revoked FROM tagnym_notification_preference WHERE identity=$1',[id])),p=r.rows[0];
    return p&&!p.revoked?{enabled:true,channel:p.channel,verifiedAt:Number(p.verified_at)}:{enabled:false};
  }
  async function recipientAvailability({verifiedIdentity}){
    const id=s.identityKey(verifiedIdentity),r=await run(c=>c.query('SELECT channel,revoked FROM tagnym_notification_preference WHERE identity=$1',[id])),p=r.rows[0];
    return {available:!!(p&&!p.revoked&&providers?.[p.channel+'Enabled'])};
  }
  async function enqueueConfirmedPayment(input){
    if(input.notify!==true)return {status:'NOT_REQUESTED'};
    const identity=s.identityKey(input.verifiedIdentity);
    // Trusted verifier must read successful matching open tx + immutable recipient commitment from actual Testnet ledger.
    const proof=await verifyDeposit(input);
    if(!proof||proof.confirmed!==true||proof.network!=='Stellar Testnet'||proof.action!=='open'||proof.identityKey!==identity||
      proof.sender!==input.sender||proof.paymentId!==input.paymentId||proof.escrowContract!==input.escrowContract||proof.txHash!==input.txHash||
      !StrKey.isValidEd25519PublicKey(proof.sender)||!StrKey.isValidContract(proof.escrowContract)||! /^[a-f0-9]{64}$/.test(proof.txHash??'')||
      !/^[a-f0-9]{64}$/.test(proof.paymentId??'')||!Number.isSafeInteger(proof.confirmedAt)||proof.confirmedAt>now()||!Number.isSafeInteger(proof.expiresAt)||proof.expiresAt<=now()||proof.expiresAt<=proof.confirmedAt)
      fail(409,'NOTIFICATION_DEPOSIT_UNVERIFIED','Confirmed identity-bound Testnet deposit required.');
    if(!['#real','#real-usdc'].includes(proof.claimPath))fail(409,'NOTIFICATION_DEPOSIT_UNVERIFIED','Unexpected claim path.');
    const claimUrl=s.origin+'/'+proof.claimPath+'/claim/'+proof.sender+'/'+proof.paymentId;
    const id=s.mac(['payment',proof.network,proof.escrowContract,proof.sender,proof.paymentId]),at=now();
    return run(async c=>{
      if((await c.query('SELECT id FROM tagnym_notification_outbox WHERE id=$1',[id])).rows.length)return {status:'ALREADY_RECORDED'};
      const p=(await c.query('SELECT * FROM tagnym_notification_preference WHERE identity=$1',[identity])).rows[0];
      if(!p||p.revoked||Number(p.verified_at)>proof.confirmedAt||!providers?.[p.channel+'Enabled'])return {status:'NO_NOTIFICATION_AVAILABLE'};
      if(await count(c,'SELECT COUNT(*) AS count FROM tagnym_notification_outbox WHERE created_at>$1',[at-DAY])>=50||
        await count(c,'SELECT COUNT(*) AS count FROM tagnym_notification_outbox WHERE created_at>$1 AND identity=$2',[at-DAY,identity])>=5||
        await count(c,'SELECT COUNT(*) AS count FROM tagnym_notification_outbox WHERE created_at>$1 AND sender=$2',[at-DAY,proof.sender])>=10)
        return {status:'RATE_LIMITED'};
      await c.query('INSERT INTO tagnym_notification_outbox VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[id,identity,p.revision,proof.sender,proof.paymentId,proof.escrowContract,claimUrl,proof.txHash,at,proof.expiresAt,'queued']);
      return {status:'QUEUED'};
    })
  }
  async function dispatchOne({operatorEnabled=false}={}){
    if(operatorEnabled!==true)return {status:'DISABLED'};
    const job=await run(async c=>{
      const q=await c.query("SELECT * FROM tagnym_notification_outbox WHERE status='queued' ORDER BY created_at LIMIT 1 FOR UPDATE"),j=q.rows[0];if(!j)return null;
      const p=(await c.query('SELECT * FROM tagnym_notification_preference WHERE identity=$1',[j.identity])).rows[0];
      if(!p||p.revoked||p.revision!==j.revision||Number(j.expires_at)<=now()||!providers?.[p.channel+'Enabled']){
        await c.query("UPDATE tagnym_notification_outbox SET status='suppressed' WHERE id=$1",[j.id]);return {suppressed:true}
      }
      const dest=s.open(p.sealed,j.identity,p.channel);
      // Commit before network call. If worker crashes, attempted is never retried automatically.
      await c.query("UPDATE tagnym_notification_outbox SET status='attempted' WHERE id=$1",[j.id]);
      return {...j,...dest,channel:p.channel};
    });
    if(!job)return {status:'EMPTY'};if(job.suppressed)return {status:'SUPPRESSED'};
    let accepted=false;
    try{
      const p=await verifyDispatch({identityKey:job.identity,sender:job.sender,paymentId:job.payment_id,escrowContract:job.escrow_contract,txHash:job.tx_hash});
      if(p?.claimable!==true||p.identityKey!==job.identity||p.txHash!==job.tx_hash||Number(job.expires_at)<=now()){
        await run(c=>c.query("UPDATE tagnym_notification_outbox SET status='suppressed' WHERE id=$1",[job.id]));return {status:'SUPPRESSED'};
      }
      const fresh=await run(c=>c.query('SELECT revision,revoked FROM tagnym_notification_preference WHERE identity=$1',[job.identity]));
      if(!fresh.rows[0]||fresh.rows[0].revoked||fresh.rows[0].revision!==job.revision){
        await run(c=>c.query("UPDATE tagnym_notification_outbox SET status='suppressed' WHERE id=$1",[job.id]));return {status:'SUPPRESSED'};
      }
      const text='A Tagnym Testnet payment is ready for the verified recipient. Claim: '+job.claim_url+'\nThis is test money, not real funds. Stop notifications: '+(job.channel==='telegram'?'/stop':s.origin+'/#notifications/unsubscribe/'+job.unsubscribe);
      const r=job.channel==='email'?await providers.sendEmail({to:job.contact,subject:'Your Tagnym Testnet payment is ready',text,idempotencyKey:'tagnym-payment-'+job.id})
        :await providers.sendTelegram({chatId:job.contact,text});
      accepted=r?.accepted===true;
    }catch{/* uncertain: never retry */}
    await run(c=>c.query('UPDATE tagnym_notification_outbox SET status=$2 WHERE id=$1',[job.id,accepted?'provider_accepted':'uncertain']));
    return {status:accepted?'PROVIDER_ACCEPTED':'UNCERTAIN'};
  }
  async function purgeExpired(){
    const at=now();
    await run(async c=>{
      await c.query("UPDATE tagnym_notification_challenge SET status='expired',sealed='',proof='' WHERE expires_at<=$1 AND status IN ('pending','linked')",[at]);
      await c.query("DELETE FROM tagnym_notification_challenge WHERE created_at<$1",[at-2*DAY]);
      await c.query("UPDATE tagnym_notification_outbox SET identity='',revision='',sender='',payment_id='',escrow_contract='',claim_url='',tx_hash='',status=CASE WHEN status='queued' THEN 'suppressed' ELSE status END WHERE expires_at<=$1",[at]);
    });
  }
  return {identityKey:s.identityKey,startEmailEnrollment,verifyEmailEnrollment,startTelegramEnrollment,handleTelegramWebhook,telegramLinkStatus,confirmTelegramEnrollment,
    revoke,revokeByToken,preferenceStatus,recipientAvailability,enqueueConfirmedPayment,dispatchOne,purgeExpired};
}
