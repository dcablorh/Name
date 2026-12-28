/** One-time explicit DB setup, not a web-start hook. Never print credentials. */
import {provisionPostgresSocialDirectory} from './real-social-directory-postgres.mjs';
if(process.argv.length!==3||process.argv[2]!=='--initialize-empty-directory'){
  console.error('Explicit initialization of an empty directory is required.');
  process.exit(2);
}
try{
  const e=process.env;
  await provisionPostgresSocialDirectory({
    databaseUrl:e.REAL_SOCIAL_DIRECTORY_DATABASE_URL,secretHex:e.REAL_SOCIAL_DIRECTORY_SECRET_HEX,
    epoch:e.REAL_SOCIAL_DIRECTORY_EPOCH,realms:{telegram:e.REAL_TELEGRAM_CLIENT_ID||'disabled',tiktok:e.REAL_TIKTOK_CLIENT_ID||'disabled'}
  });
  console.log('Verified-recipient directory initialized.');
}catch{console.error('Directory initialization failed. Confirm this is a new, empty database and that the configuration is correct.');process.exitCode=1}
