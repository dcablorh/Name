/** One-time explicit DB setup, not a web-start hook. Never print credentials. */
import {provisionPostgresSocialDirectory,bindPostgresSocialDirectoryRealms} from './real-social-directory-postgres.mjs';
if(process.argv.length!==3||!['--initialize-empty-directory','--bind-provider-realms'].includes(process.argv[2])){
  console.error('Explicit empty-directory initialization or additive provider realm binding is required.');
  process.exit(2);
}
try{
  const e=process.env;
  const bind=process.argv[2]==='--bind-provider-realms';
  await (bind?bindPostgresSocialDirectoryRealms:provisionPostgresSocialDirectory)({
    databaseUrl:e.REAL_SOCIAL_DIRECTORY_DATABASE_URL,secretHex:e.REAL_SOCIAL_DIRECTORY_SECRET_HEX,
    epoch:e.REAL_SOCIAL_DIRECTORY_EPOCH,realms:{telegram:e.REAL_TELEGRAM_CLIENT_ID||'disabled',tiktok:e.REAL_TIKTOK_CLIENT_ID||'disabled'}
  });
  console.log('Verified-recipient directory operation completed.');
}catch{console.error('Directory operation failed. Verify the private configuration and existing immutable marker/realm history; never reset the directory.');process.exitCode=1}
