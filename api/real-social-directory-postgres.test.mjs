import test from 'node:test';
import assert from 'node:assert/strict';
import {createPostgresSocialDirectory,provisionPostgresSocialDirectory,bindPostgresSocialDirectoryRealms} from './real-social-directory-postgres.mjs';
import {PGlite} from '@electric-sql/pglite';
test('Postgres directory validates config before connection',async()=>{
  await assert.rejects(createPostgresSocialDirectory({}),/Invalid directory configuration/);
});
test('PostgreSQL engine: provisioning, restart, rename, conflicts, expiry, realm rotation, DB loss',async()=>{
  // Explicit isolated test engine only. Never connect to production DB.
  const db=new PGlite(); const pool={connect:async()=>({query:(...args)=>db.query(...args),release(){}})};
  let clock=1900000000000;
  const cfg={pool,secretHex:'ab'.repeat(32),epoch:'test_epoch_20261228',realms:{telegram:'bot123',tiktok:'disabled'},now:()=>clock};
  try{
    await assert.rejects(createPostgresSocialDirectory(cfg),{code:'DIRECTORY_UNAVAILABLE'});
    await provisionPostgresSocialDirectory(cfg);
    await assert.rejects(provisionPostgresSocialDirectory(cfg));
    const d=await createPostgresSocialDirectory(cfg);
    const alice={platform:'telegram',handle:'alice1',stableId:'private_stable_id_123'};
    await assert.rejects(d.resolveVerifiedHandle('telegram','alice1'),{code:'VERIFIED_RECIPIENT_REQUIRED'});
    await d.registerVerifiedIdentity(alice);
    assert.equal((await d.resolveVerifiedHandle('telegram','alice1')).stableId,alice.stableId);
    const rows=await db.query('SELECT * FROM tagnym_social_directory');assert.ok(!JSON.stringify(rows.rows).includes(alice.stableId));
    const addition={...cfg,realms:{telegram:'bot123',tiktok:'app123'}};
    await assert.rejects(createPostgresSocialDirectory(addition),{code:'DIRECTORY_UNAVAILABLE'});
    assert.equal((await db.query('SELECT * FROM tagnym_directory_realms')).rows.length,1);
    await bindPostgresSocialDirectoryRealms(addition);
    const d2=await createPostgresSocialDirectory(addition);
    assert.equal((await d2.resolveVerifiedHandle('telegram','alice1')).stableId,alice.stableId);
    await d2.registerVerifiedIdentity({...alice,handle:'alice2'});
    await assert.rejects(d2.resolveVerifiedHandle('telegram','alice1'),{code:'VERIFIED_RECIPIENT_REQUIRED'});
    await assert.rejects(d2.registerVerifiedIdentity({...alice,stableId:'new_account'}),{code:'HANDLE_CONFLICT'});
    await assert.rejects(d2.resolveVerifiedHandle('telegram','alice1'),{code:'HANDLE_CONFLICT'});
    await d2.registerVerifiedIdentity({platform:'tiktok',handle:'alice2',stableId:'other'});
    assert.equal((await d2.resolveVerifiedHandle('tiktok','alice2')).stableId,'other');
    await assert.rejects(createPostgresSocialDirectory({...cfg,realms:{telegram:'otherbot',tiktok:'disabled'}}),{code:'DIRECTORY_UNAVAILABLE'});
    const before=(await db.query('SELECT * FROM tagnym_directory_realms ORDER BY platform')).rows;
    await assert.rejects(bindPostgresSocialDirectoryRealms({...cfg,realms:{telegram:'otherbot',tiktok:'disabled'}}));
    assert.deepEqual((await db.query('SELECT * FROM tagnym_directory_realms ORDER BY platform')).rows,before);
    await assert.rejects(createPostgresSocialDirectory({...cfg,epoch:'different_epoch_123'}),{code:'DIRECTORY_UNAVAILABLE'});
    clock+=15*60000;await assert.rejects(d2.resolveVerifiedHandle('telegram','alice2'),{code:'VERIFIED_RECIPIENT_REQUIRED'});
    await db.query('DROP TABLE tagnym_directory_meta');
    await assert.rejects(d2.resolveVerifiedHandle('telegram','alice2'),{code:'DIRECTORY_UNAVAILABLE'});
  }finally{await db.close()}
});
