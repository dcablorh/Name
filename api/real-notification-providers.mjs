/** Optional outbound adapters. No credentials or recipients are logged. */
import {ApiError} from './identity.mjs';
const fail=(s,c,m)=>{throw new ApiError(s,c,m)};
export function normalizeNotificationEmail(input){
  if(typeof input!=='string'||input.length>254||/[\s\x00-\x1f]/.test(input))fail(400,'NOTIFICATION_EMAIL_INVALID','Enter a valid email address.');
  const [local,domain,...rest]=input.split('@');if(rest.length||!local||local.length>64||!domain||! /^[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+$/.test(local)||local.startsWith('.')||local.endsWith('.')||local.includes('..')||! /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(domain))fail(400,'NOTIFICATION_EMAIL_INVALID','Enter a valid email address.');
  return local+'@'+domain.toLowerCase();
}
export function createNotificationProviders(config,{fetchImpl=fetch}={}){
  // This explicit enable flag is intentionally separate from identity/payment configuration.
  const email=!!(config?.enableEmail===true&&typeof config.resendKey==='string'&&config.resendKey.startsWith('re_')&&typeof config.emailFrom==='string'&&config.emailFrom.includes('@'));
  const telegram=!!(config?.enableTelegram===true&&typeof config.telegramBotToken==='string'&&/^\d+:[A-Za-z0-9_-]{20,}$/.test(config.telegramBotToken)&&typeof config.telegramWebhookSecret==='string'&&/^[A-Za-z0-9_-]{32,256}$/.test(config.telegramWebhookSecret)&&typeof config.telegramBotUsername==='string'&&/^[A-Za-z0-9_]{5,32}$/.test(config.telegramBotUsername));
  async function post(url,headers,payload){
    try{const r=await fetchImpl(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)});
      const raw=await r.text();if(!r.ok||Buffer.byteLength(raw)>65536)throw Error('provider');return JSON.parse(raw)}
    catch{fail(503,'NOTIFICATION_PROVIDER_UNCERTAIN','Notification provider acceptance could not be verified. No automatic retry.')}
  }
  async function sendEmail({to,subject,text,idempotencyKey}){
    if(!email)fail(503,'NOTIFICATION_PROVIDER_DISABLED','Email notifications are not configured.');
    const r=await post('https://api.resend.com/emails',{Authorization:'Bearer '+config.resendKey,'Idempotency-Key':idempotencyKey},
      {from:config.emailFrom,to:[normalizeNotificationEmail(to)],subject,text});
    if(typeof r?.id!=='string'||!r.id)fail(503,'NOTIFICATION_PROVIDER_UNCERTAIN','Email provider acceptance could not be verified.');
    return {accepted:true}; // Accepted by provider, not a claim of inbox delivery.
  }
  async function sendTelegram({chatId,text}){
    if(!telegram)fail(503,'NOTIFICATION_PROVIDER_DISABLED','Telegram notifications are not configured.');
    if(typeof chatId!=='string'||! /^[1-9][0-9]{0,14}$/.test(chatId))fail(400,'NOTIFICATION_CHAT_INVALID','Invalid verified private chat.');
    const r=await post('https://api.telegram.org/bot'+config.telegramBotToken+'/sendMessage',{},
      {chat_id:chatId,text,link_preview_options:{is_disabled:true}});
    if(r?.ok!==true||!Number.isSafeInteger(r.result?.message_id)||String(r.result?.chat?.id)!==chatId)
      fail(503,'NOTIFICATION_PROVIDER_UNCERTAIN','Telegram provider acceptance could not be verified.');
    return {accepted:true};
  }
  return {emailEnabled:email,telegramEnabled:telegram,telegramBotUsername:telegram?config.telegramBotUsername:null,
    telegramWebhookSecret:telegram?config.telegramWebhookSecret:null,sendEmail,sendTelegram};
}
