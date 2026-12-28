/** Shared private preview access boundary for the real Testnet server. */
import {createHash,timingSafeEqual} from 'node:crypto';
export function previewAccessConfig(env){
  const accessToken=env.PREVIEW_ACCESS_TOKEN;
  if(accessToken!==undefined&&(typeof accessToken!=='string'||accessToken.length<32||accessToken.length>256||/[\s\x00-\x1f\x7f]/.test(accessToken)))
    throw new Error('PREVIEW_ACCESS_TOKEN must be a private random token of 32–256 non-whitespace characters.');
  return {digest:accessToken?createHash('sha256').update('preview:'+accessToken).digest():null};
}
export function checkPreviewAccess(req,config){
  if(!config.digest)return true;
  const authorization=req.headers.authorization;
  if(typeof authorization!=='string'||authorization.length>1024||!authorization.startsWith('Basic '))return false;
  const encoded=authorization.slice(6);
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return false;
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.toString('base64')!==encoded)return false;
  return timingSafeEqual(createHash('sha256').update(bytes).digest(),config.digest);
}
export function isLoopback(ip){return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip);}
