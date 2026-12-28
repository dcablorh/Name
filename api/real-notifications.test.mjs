import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {Keypair,StrKey} from '@stellar/stellar-sdk';
import {provisionNotifications,createNotifications} from './real-notifications.mjs';
import {createNotificationProviders} from './real-notification-providers.mjs';
const user={platform:'github',realm:'public-github',stableId:'9912345'},other={...user,stableId:'other_stable_id'};
const sender=Keypair.random().publicKey(),escrowContract=StrKey.encodeContract(Buffer.alloc(32,3)),txHash='ab'.repeat(32);
const base={secretHex:'ab'.repeat(32),epoch:'notification_fixture_2026',origin:'https://example.test'};
const update=(text,id=123456789)=>({message:{text,from:{id,is_bot:false},chat:{id,type:'private'}}});
test('consented encrypted durable enrollment and confirmed deposit one-attempt dispatch, no defaults',async()=>{
  const db=new PGlite(),pool={connect:async()=>({query:(...args)=>db.query(...args),release(){}})},sent=[];
  let clock=1900000000000,confirmed=true,claimable=true,uncertain=false,s;
  const providers={emailEnabled:true,telegramEnabled:true,telegramBotUsername:'fixture_bot',telegramWebhookSecret:'x'.repeat(40),
    sendEmail:async v=>{sent.push({...v,channel:'email'});if(uncertain)throw Error('timeout');return {accepted:true}},sendTelegram:async v=>{sent.push({...v,channel:'telegram'});return {accepted:true}}};
  const config={pool,...base,providers,now:()=>clock,
    verifyDeposit:async i=>({confirmed,network:'Stellar Testnet',action:'open',identityKey:s.identityKey(i.verifiedIdentity),sender:i.sender,paymentId:i.paymentId,escrowContract:i.escrowContract,txHash:i.txHash,confirmedAt:clock,expiresAt:clock+60000,claimPath:'#real'}),
    verifyDispatch:async i=>({claimable,identityKey:i.identityKey,txHash:i.txHash})};
  try{
    await assert.rejects(createNotifications(config));await provisionNotifications(config);s=await createNotifications(config);
    const payment=(n='01',verifiedIdentity=user)=>({notify:true,verifiedIdentity,sender,escrowContract,paymentId:n.repeat(32),txHash});
    assert.equal((await s.enqueueConfirmedPayment({...payment(),notify:false})).status,'NOT_REQUESTED');
    assert.equal((await s.enqueueConfirmedPayment(payment())).status,'NO_NOTIFICATION_AVAILABLE');
    await assert.rejects(s.startEmailEnrollment({verifiedIdentity:user,email:'alice@example.test',consent:false}));
    const challenge=await s.startEmailEnrollment({verifiedIdentity:user,email:'alice@example.test',consent:true});assert.equal(sent.length,1);assert.equal(challenge.code,undefined);
    const code=sent[0].text.match(/\d{8}/)[0];
    await assert.rejects(s.verifyEmailEnrollment({verifiedIdentity:other,challengeId:challenge.challengeId,code}));
    await assert.rejects(s.verifyEmailEnrollment({verifiedIdentity:user,challengeId:challenge.challengeId,code:code==='11111111'?'22222222':'11111111'}));
    await s.verifyEmailEnrollment({verifiedIdentity:user,challengeId:challenge.challengeId,code});
    await assert.rejects(s.verifyEmailEnrollment({verifiedIdentity:user,challengeId:challenge.challengeId,code}));
    assert.deepEqual(await s.recipientAvailability({verifiedIdentity:user}),{available:true});assert.deepEqual(await s.recipientAvailability({verifiedIdentity:{...user,realm:'another-realm'}}),{available:false});
    const rows=await db.query('SELECT * FROM tagnym_notification_preference');assert.ok(!JSON.stringify(rows.rows).includes('alice@example.test'));assert.ok(!JSON.stringify(rows.rows).includes(user.stableId));
    confirmed=false;await assert.rejects(s.enqueueConfirmedPayment(payment()),{code:'NOTIFICATION_DEPOSIT_UNVERIFIED'});confirmed=true;
    assert.equal((await s.enqueueConfirmedPayment(payment())).status,'QUEUED');
    s=await createNotifications(config);assert.equal((await s.enqueueConfirmedPayment(payment())).status,'ALREADY_RECORDED');
    assert.equal((await s.dispatchOne()).status,'DISABLED');assert.equal(sent.length,1);
    assert.equal((await s.dispatchOne({operatorEnabled:true})).status,'PROVIDER_ACCEPTED');assert.equal(sent.length,2);
    assert.ok(sent[1].text.includes('https://example.test/#real/claim/'+sender+'/'+payment().paymentId));
    assert.equal((await s.dispatchOne({operatorEnabled:true})).status,'EMPTY');
    await s.enqueueConfirmedPayment(payment('02'));uncertain=true;assert.equal((await s.dispatchOne({operatorEnabled:true})).status,'UNCERTAIN');uncertain=false;
    assert.equal((await s.dispatchOne({operatorEnabled:true})).status,'EMPTY');
    await s.enqueueConfirmedPayment(payment('03'));claimable=false;assert.equal((await s.dispatchOne({operatorEnabled:true})).status,'SUPPRESSED');claimable=true;
    await s.enqueueConfirmedPayment(payment('04'));const unsub=sent[1].text.match(/unsubscribe\/([A-Za-z0-9_-]{32})/)[1];
    assert.equal((await s.revokeByToken(unsub)).revoked,true);
    assert.equal((await s.dispatchOne({operatorEnabled:true})).status,'SUPPRESSED');
    assert.equal(sent.length,3);assert.equal((await s.preferenceStatus({verifiedIdentity:user})).enabled,false);
    const tg=await s.startTelegramEnrollment({verifiedIdentity:user,consent:true});
    const start=new URL(tg.startUrl).searchParams.get('start');
    await assert.rejects(s.handleTelegramWebhook({secret:'wrong',update:update('/start '+start)}));
    assert.equal((await s.handleTelegramWebhook({secret:providers.telegramWebhookSecret,update:{message:{...update('/start '+start).message,chat:{type:'group',id:123456789}}}})).handled,false);
    assert.equal((await s.handleTelegramWebhook({secret:providers.telegramWebhookSecret,update:update('/start '+start)})).handled,true);
    assert.equal((await s.preferenceStatus({verifiedIdentity:user})).enabled,false);
    const linked=await s.telegramLinkStatus({verifiedIdentity:user,challengeId:tg.challengeId});assert.equal(linked.maskedChat,'••••6789');
    await assert.rejects(s.confirmTelegramEnrollment({verifiedIdentity:user,challengeId:tg.challengeId,consent:true,code:'wrong'}));
    const tgCode=sent.at(-1).text.match(/\d{8}/)[0];
    await s.confirmTelegramEnrollment({verifiedIdentity:user,challengeId:tg.challengeId,consent:true,code:tgCode});
    assert.equal((await s.handleTelegramWebhook({secret:providers.telegramWebhookSecret,update:update('/start '+start)})).handled,false);
    assert.equal((await s.enqueueConfirmedPayment(payment('05'))).status,'QUEUED');
    assert.equal((await s.enqueueConfirmedPayment(payment('06'))).status,'RATE_LIMITED');
    assert.equal((await s.handleTelegramWebhook({secret:providers.telegramWebhookSecret,update:update('/stop')})).revoked,true);
    assert.equal((await s.dispatchOne({operatorEnabled:true})).status,'SUPPRESSED');
    clock+=DAY_FOR_TEST;await s.purgeExpired();assert.equal((await db.query("SELECT COUNT(*) count FROM tagnym_notification_outbox WHERE claim_url<>''")).rows[0].count,0);
  }finally{await db.close()}
});
const DAY_FOR_TEST=86400000*3;
test('outbound adapters are disabled by default and only fixed official endpoints with minimal data',async()=>{
  const calls=[],fake=async(url,req)=>{calls.push([url,req]);return new Response(JSON.stringify(url.includes('resend')?{id:'fixture'}:{ok:true,result:{message_id:3,chat:{id:123456789}}}))};
  const disabled=createNotificationProviders({}, {fetchImpl:fake});await assert.rejects(disabled.sendEmail({to:'x@example.test'}));assert.equal(calls.length,0);
  const p=createNotificationProviders({enableEmail:true,resendKey:'re_fixture',emailFrom:'notice@example.test',enableTelegram:true,telegramBotToken:'123:'+'A'.repeat(24),telegramWebhookSecret:'Z'.repeat(32),telegramBotUsername:'fixture_bot'},{fetchImpl:fake});
  await p.sendEmail({to:'x@example.test',subject:'Notice',text:'fixture',idempotencyKey:'fixture'});await p.sendTelegram({chatId:'123456789',text:'fixture'});
  assert.equal(calls[0][0],'https://api.resend.com/emails');assert.equal(calls[0][1].headers['Idempotency-Key'],'fixture');
  assert.ok(calls[1][0].startsWith('https://api.telegram.org/bot'));assert.equal(JSON.parse(calls[1][1].body).link_preview_options.is_disabled,true);
});
