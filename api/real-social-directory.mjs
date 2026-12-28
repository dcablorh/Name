/** Local, single-instance directory for verified recipients only.
 * No public-provider lookup is implied. Durable storage is mandatory in deployment.
 * All handle conflicts are permanently quarantined rather than reassigned.
 */
import {DatabaseSync} from 'node:sqlite';
import {lstatSync,openSync,closeSync,constants} from 'node:fs';
import {dirname} from 'node:path';
import {createHmac,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {ApiError,normalizeIdentity} from './identity.mjs';
import {normalizeTikTokHandle} from './real-tiktok-provider.mjs';
const fail=(status,code,message)=>{throw new ApiError(status,code,message)};
function canonical(platform,handle){
  if(platform==='telegram')return normalizeIdentity('telegram',handle).handle;
  if(platform==='tiktok')return normalizeTikTokHandle(handle);
  fail(400,'UNSUPPORTED_PROVIDER','Unsupported directory provider.');
}
export function createSocialDirectory({path,secretHex,realms,now=Date.now,ttlMs=15*60000}){
  if(typeof path!=='string'||!path||path===':memory:'||!/^[a-f0-9]{64}$/.test(secretHex??'')||
     typeof realms?.telegram!=='string'||typeof realms?.tiktok!=='string'||!realms.telegram||!realms.tiktok||
     !Number.isSafeInteger(ttlMs)||ttlMs<=0||ttlMs>3600000)throw Error('Persistent directory configuration required.');
  const secret=Buffer.from(secretHex,'hex'), key=label=>createHmac('sha256',secret).update(label).digest(),
    sealKey=key('tagnym-directory-encryption-v1'),hashKey=key('tagnym-directory-hash-v1');
  // Local developer-only database requires a private directory and a regular private file.
  const parent=lstatSync(dirname(path));
  if(!parent.isDirectory()||(parent.mode&0o077)!==0)throw Error('Private directory required.');
  try{const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600);closeSync(fd)}
  catch(e){if(e.code!=='EEXIST')throw e}
  const file=lstatSync(path);
  if(!file.isFile()||(file.mode&0o077)!==0)throw Error('Private directory file required.');
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
  CREATE TABLE IF NOT EXISTS directory (
    platform TEXT NOT NULL, realm TEXT NOT NULL, handle TEXT NOT NULL, owner TEXT NOT NULL, sealed TEXT NOT NULL,
    verified_at INTEGER NOT NULL, active INTEGER NOT NULL, conflict INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(platform,realm,handle)
  ); CREATE INDEX IF NOT EXISTS directory_owner ON directory(platform,realm,owner);`);
  const find=db.prepare('SELECT * FROM directory WHERE platform=? AND realm=? AND handle=?');
  const deactivate=db.prepare('UPDATE directory SET active=0, sealed=\'\' WHERE platform=? AND realm=? AND owner=? AND handle<>?');
  const quarantine=db.prepare('UPDATE directory SET active=0,conflict=1,sealed=\'\' WHERE platform=? AND realm=? AND handle=?');
  const upsert=db.prepare(`INSERT INTO directory VALUES(?,?,?,?,?,?,1,0)
    ON CONFLICT(platform,realm,handle) DO UPDATE SET sealed=excluded.sealed,verified_at=excluded.verified_at,active=1`);
  const owner=(p,r,id)=>createHmac('sha256',hashKey).update(JSON.stringify([p,r,id])).digest('hex');
  function aad(p,r,h){return Buffer.from(JSON.stringify([p,r,h]))}
  function seal(p,r,h,id){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',sealKey,iv);c.setAAD(aad(p,r,h));return Buffer.concat([iv,c.update(id,'utf8'),c.final(),c.getAuthTag()]).toString('base64url')}
  function open(p,r,h,s){const b=Buffer.from(s,'base64url'),d=createDecipheriv('aes-256-gcm',sealKey,b.subarray(0,12));d.setAAD(aad(p,r,h));d.setAuthTag(b.subarray(-16));return Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString('utf8')}
  // Caller MUST supply result of a successful server-side OAuth exchange, not JSON from a user.
  function registerVerifiedIdentity(identity){
    const {platform,stableId}=identity??{},handle=canonical(platform,identity?.handle),realm=realms[platform];
    if(typeof stableId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(stableId))fail(400,'INVALID_IDENTITY','Invalid verified account.');
    const fingerprint=owner(platform,realm,stableId);let conflict=false;
    db.exec('BEGIN IMMEDIATE');
    try {
      const row=find.get(platform,realm,handle);
      deactivate.run(platform,realm,fingerprint,handle);
      if(row&&(row.owner!==fingerprint||row.conflict)){quarantine.run(platform,realm,handle);conflict=true}
      else upsert.run(platform,realm,handle,fingerprint,seal(platform,realm,handle,stableId),now());
      db.exec('COMMIT');
    } catch(e){db.exec('ROLLBACK');throw e}
    if(conflict)fail(409,'HANDLE_CONFLICT','This username has conflicting verified account history. Do not send using it.');
    return {platform,handle,verifiedAt:now(),expiresAt:now()+ttlMs};
  }
  function resolveVerifiedHandle(platform,input){
    const handle=canonical(platform,input),realm=realms[platform],row=find.get(platform,realm,handle);
    if(row?.conflict)fail(409,'HANDLE_CONFLICT','This username has conflicting verified account history. Do not send using it.');
    if(!row||!row.active||now()-row.verified_at>=ttlMs||now()<row.verified_at)fail(404,'VERIFIED_RECIPIENT_REQUIRED','Recipient must verify this username with Tagnym first or renew their verification.');
    try {
      const stableId=open(platform,realm,handle,row.sealed);
      if(owner(platform,realm,stableId)!==row.owner)throw Error('mismatch');
      return {platform,handle,stableId,verifiedAt:row.verified_at,expiresAt:row.verified_at+ttlMs,mode:'recently-enrolled-account-not-live-lookup'};
    }catch{fail(503,'DIRECTORY_UNAVAILABLE','Recipient directory identity cannot be verified.')}
  }
  return {registerVerifiedIdentity,resolveVerifiedHandle,close:()=>db.close()};
}
