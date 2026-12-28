/** Transactional, durable verified-recipient directory. No credentials in logs.
 * Provision once explicitly; runtime never creates a fresh namespace after loss.
 */
import {createHmac,createCipheriv,createDecipheriv,randomBytes,timingSafeEqual} from 'node:crypto';
import {ApiError,normalizeIdentity} from './identity.mjs';
import {normalizeTikTokHandle} from './real-tiktok-provider.mjs';
const fail=(s,c,m)=>{throw new ApiError(s,c,m)};
function canonical(p,h){if(p==='telegram')return normalizeIdentity(p,h).handle;if(p==='tiktok')return normalizeTikTokHandle(h);fail(400,'UNSUPPORTED_PROVIDER','Unsupported directory provider.')}
function cryptoContext({secretHex,realms,epoch,ttlMs=15*60000}){
  if(!/^[a-f0-9]{64}$/.test(secretHex??'')||!/^[A-Za-z0-9_-]{16,128}$/.test(epoch??'')||
    !['telegram','tiktok'].every(p=>typeof realms?.[p]==='string'&&realms[p].length>0&&realms[p].length<=128)||
    !Number.isSafeInteger(ttlMs)||ttlMs<=0||ttlMs>3600000)throw Error('Invalid directory configuration');
  const key=label=>createHmac('sha256',Buffer.from(secretHex,'hex')).update(label).digest(),
    enc=key('tagnym-pg-encryption-v1'),auth=key('tagnym-pg-auth-v1');
  const mac=value=>createHmac('sha256',auth).update(JSON.stringify(value)).digest('hex');
  const aad=(p,h)=>Buffer.from(JSON.stringify([epoch,p,realms[p],h]));
  return {realms,epoch,ttlMs,marker:mac(['db-epoch',epoch]),
    owner:(p,id)=>mac(['owner',epoch,p,realms[p],id]),
    seal(p,h,id){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',enc,iv);c.setAAD(aad(p,h));return Buffer.concat([iv,c.update(id,'utf8'),c.final(),c.getAuthTag()]).toString('base64url')},
    open(p,h,s){const b=Buffer.from(s,'base64url'),d=createDecipheriv('aes-256-gcm',enc,b.subarray(0,12));d.setAAD(aad(p,h));d.setAuthTag(b.subarray(-16));return Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString('utf8')}
  };
}
function same(a,b){return typeof a==='string'&&typeof b==='string'&&/^[a-f0-9]{64}$/.test(a)&&/^[a-f0-9]{64}$/.test(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'))}
async function pooled(config){
  if(config.pool)return config.pool;
  let u;try{u=new URL(config.databaseUrl)}catch{throw Error('Database unavailable')}
  if(!['postgres:','postgresql:'].includes(u.protocol)||!u.username||!u.password||!u.hostname)throw Error('Database unavailable');
  const {Pool}=await import('pg');
  const pool=new Pool({connectionString:config.databaseUrl,max:4,connectionTimeoutMillis:5000,query_timeout:8000,statement_timeout:8000});
  pool.on('error',()=>{}); // no connection URL or credentials sent to logs
  return pool;
}
async function runTransaction(pool,fn){
  const client=await pool.connect();
  try{await client.query('BEGIN');const result=await fn(client);await client.query('COMMIT');return result}
  catch(e){try{await client.query('ROLLBACK')}catch{}throw e}
  finally{client.release()}
}
async function markerCheck(client,c){
  const r=await client.query('SELECT epoch, marker FROM tagnym_directory_meta WHERE singleton=1 FOR SHARE');
  if(r.rows.length!==1||r.rows[0].epoch!==c.epoch||!same(r.rows[0].marker,c.marker))throw Error('Directory integrity unavailable');
}
async function checkRealm(client,c,p,{initialize=false}={}){
  const realm=c.realms[p];
  if(realm==='disabled')throw Error('Provider disabled');
  if(initialize)await client.query('INSERT INTO tagnym_directory_realms VALUES($1,$2) ON CONFLICT(platform) DO NOTHING',[p,realm]);
  const r=await client.query('SELECT realm FROM tagnym_directory_realms WHERE platform=$1 FOR SHARE',[p]);
  if(r.rows.length!==1||r.rows[0].realm!==realm)throw Error('Provider realm changed');
}
export async function provisionPostgresSocialDirectory(config){
  const c=cryptoContext(config),pool=await pooled(config);
  try{
    // No IF NOT EXISTS here: explicit provisioning fails on any preexisting schema.
    await runTransaction(pool,async client=>{
      await client.query('CREATE TABLE tagnym_directory_realms (platform TEXT PRIMARY KEY, realm TEXT NOT NULL)');
      await client.query('CREATE TABLE tagnym_directory_meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch TEXT NOT NULL, marker TEXT NOT NULL)');
      await client.query(`CREATE TABLE tagnym_social_directory (
        platform TEXT NOT NULL, realm TEXT NOT NULL, handle TEXT NOT NULL, owner TEXT NOT NULL, sealed TEXT NOT NULL,
        verified_at BIGINT NOT NULL, active BOOLEAN NOT NULL, conflict BOOLEAN NOT NULL DEFAULT FALSE,
        PRIMARY KEY(platform,realm,handle)
      )`);
      await client.query('CREATE INDEX tagnym_directory_owner ON tagnym_social_directory(platform,realm,owner)');
      await client.query('INSERT INTO tagnym_directory_meta VALUES(1,$1,$2)',[c.epoch,c.marker]);
      for(const p of ['telegram','tiktok'])if(c.realms[p]!=='disabled')await checkRealm(client,c,p,{initialize:true});
    });
  }finally{if(!config.pool)await pool.end()}
}
/** Explicit owner-approved additive realm migration. Marker must already exist;
 * an existing realm is never replaced, and conflicting additions roll back. */
export async function bindPostgresSocialDirectoryRealms(config){
  const c=cryptoContext(config),pool=await pooled(config);
  try{
    const selected=['telegram','tiktok'].filter(p=>c.realms[p]!=='disabled');
    if(!selected.length)throw Error('At least one provider app ID must be configured');
    await runTransaction(pool,async client=>{
      await markerCheck(client,c);
      // Serialize binding operations; existing provider IDs remain immutable.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['tagnym-directory-realm-binding',c.epoch])]);
      for(const p of selected)await checkRealm(client,c,p,{initialize:true});
    });
  }finally{if(!config.pool)await pool.end()}
}
export async function createPostgresSocialDirectory(config){
  const c=cryptoContext(config),pool=await pooled(config),now=config.now??Date.now;
  try{await runTransaction(pool,async client=>{await markerCheck(client,c);for(const p of ['telegram','tiktok'])if(c.realms[p]!=='disabled')await checkRealm(client,c,p)})}
  catch{if(!config.pool)await pool.end();fail(503,'DIRECTORY_UNAVAILABLE','Verified recipient directory is unavailable.')}
  async function registerVerifiedIdentity(identity){
    const p=identity?.platform,h=canonical(p,identity?.handle),id=identity?.stableId,realm=c.realms[p];
    if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(id))fail(400,'INVALID_IDENTITY','Invalid verified account.');
    const owner=c.owner(p,id),verifiedAt=now();let conflict;
    try{
      conflict=await runTransaction(pool,async client=>{
        await markerCheck(client,c);await checkRealm(client,c,p);
        // Serialize all account and alias mutations in this provider realm.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['tagnym-social-v1',p,realm])]);
        const {rows}=await client.query('SELECT owner,conflict FROM tagnym_social_directory WHERE platform=$1 AND realm=$2 AND handle=$3 FOR UPDATE',[p,realm,h]);
        await client.query("UPDATE tagnym_social_directory SET active=FALSE,sealed='' WHERE platform=$1 AND realm=$2 AND owner=$3 AND handle<>$4",[p,realm,owner,h]);
        if(rows[0]&&(rows[0].owner!==owner||rows[0].conflict)){
          await client.query("UPDATE tagnym_social_directory SET active=FALSE,conflict=TRUE,sealed='' WHERE platform=$1 AND realm=$2 AND handle=$3",[p,realm,h]);
          return true;
        }
        await client.query(`INSERT INTO tagnym_social_directory VALUES($1,$2,$3,$4,$5,$6,TRUE,FALSE)
          ON CONFLICT(platform,realm,handle) DO UPDATE SET sealed=excluded.sealed,verified_at=excluded.verified_at,active=TRUE`,[p,realm,h,owner,c.seal(p,h,id),verifiedAt]);
        return false;
      });
    }catch{fail(503,'DIRECTORY_UNAVAILABLE','Verified recipient directory is unavailable.')}
    if(conflict)fail(409,'HANDLE_CONFLICT','This username has conflicting verified account history. Do not send using it.');
    return {platform:p,handle:h,verifiedAt,expiresAt:verifiedAt+c.ttlMs};
  }
  async function resolveVerifiedHandle(p,input){
    const h=canonical(p,input),realm=c.realms[p];
    let row;
    try{row=await runTransaction(pool,async client=>{await markerCheck(client,c);await checkRealm(client,c,p);const r=await client.query('SELECT owner,sealed,verified_at,active,conflict FROM tagnym_social_directory WHERE platform=$1 AND realm=$2 AND handle=$3',[p,realm,h]);return r.rows[0]})}
    catch{fail(503,'DIRECTORY_UNAVAILABLE','Verified recipient directory is unavailable.')}
    if(row?.conflict)fail(409,'HANDLE_CONFLICT','This username has conflicting verified account history. Do not send using it.');
    const t=Number(row?.verified_at),n=now();
    if(!row||!row.active||!Number.isSafeInteger(t)||n<t||n-t>=c.ttlMs)fail(404,'VERIFIED_RECIPIENT_REQUIRED','Recipient must verify this username with Tagnym first or renew their verification.');
    try{const stableId=c.open(p,h,row.sealed);if(!same(c.owner(p,stableId),row.owner))throw Error('integrity');
      return {platform:p,handle:h,stableId,verifiedAt:t,expiresAt:t+c.ttlMs,mode:'recently-enrolled-account-not-live-lookup'}}
    catch{fail(503,'DIRECTORY_UNAVAILABLE','Verified recipient directory identity cannot be verified.')}
  }
  return {registerVerifiedIdentity,resolveVerifiedHandle,close:()=>config.pool?Promise.resolve():pool.end()};
}
