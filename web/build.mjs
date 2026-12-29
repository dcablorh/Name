import { mkdir, copyFile, cp, readFile, rm } from 'node:fs/promises';
await mkdir(new URL('./dist/',import.meta.url),{recursive:true});
for(const file of ['index.html','styles.css','app.js','marketing.js','real-payments.js','claim-greeting.js','receipt.js','device-wallet.js','bridge.js','outbound.js']) await copyFile(new URL(`./${file}`,import.meta.url),new URL(`./dist/${file}`,import.meta.url));
await cp(new URL('./assets/',import.meta.url),new URL('./dist/assets/',import.meta.url),{recursive:true,force:true});
console.log('Relayname web built in dist/');

// Optional local-wallet parser, copied from the existing pinned Stellar build
// dependency. No CDN or dynamic network imports. If absent, local signing
// fails closed and the external wallet flow continues to work.
try {
 const sdk = new URL('../stellar/node_modules/@stellar/stellar-sdk/',import.meta.url);
 const pkg=JSON.parse(await readFile(new URL('package.json',sdk),'utf8'));
 if(pkg.version!=='17.5.0')throw new Error('Unreviewed browser SDK version');
 await mkdir(new URL('./dist/assets/vendor/',import.meta.url),{recursive:true});
 await copyFile(new URL('dist/stellar-sdk.min.js',sdk),new URL('./dist/assets/vendor/stellar-sdk-17.5.0.min.js',import.meta.url));
 await copyFile(new URL('LICENSE',sdk),new URL('./dist/assets/vendor/stellar-sdk-LICENSE.txt',import.meta.url));
} catch(error) { await rm(new URL('./dist/assets/vendor/stellar-sdk-17.5.0.min.js',import.meta.url),{force:true});console.warn('Optional local Testnet wallet parser unavailable:',error.message); }

try {
 const sol=new URL('../stellar/node_modules/@solana/web3.js/',import.meta.url);
 const pkg=JSON.parse(await readFile(new URL('package.json',sol),'utf8'));
 if(pkg.version!=='1.98.4')throw Error('Unreviewed Solana SDK version');
 await mkdir(new URL('./dist/assets/vendor/',import.meta.url),{recursive:true});
 await copyFile(new URL('lib/index.iife.min.js',sol),new URL('./dist/assets/vendor/solana-web3-1.98.4.min.js',import.meta.url));
 await copyFile(new URL('LICENSE',sol),new URL('./dist/assets/vendor/solana-web3-LICENSE.txt',import.meta.url));
} catch(error){await rm(new URL('./dist/assets/vendor/solana-web3-1.98.4.min.js',import.meta.url),{force:true});console.warn('Solana recipient parser unavailable:',error.message);}
