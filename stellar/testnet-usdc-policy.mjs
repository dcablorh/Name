/** Fixed Circle-issued Stellar Testnet USDC policy; no caller-supplied asset or network.
 * Circle's official denomination and issuer listing:
 * https://developers.circle.com/stablecoins/usdc-contract-addresses
 */
import { Asset, Networks, Keypair, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk';

export const USDC_TESTNET_ISSUER='GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const USDC_TESTNET_SAC='CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const asset=new Asset('USDC',USDC_TESTNET_ISSUER);
if(asset.contractId(Networks.TESTNET)!==USDC_TESTNET_SAC)throw new Error('Pinned Testnet USDC SAC derivation mismatch');
export const USDC_DECIMALS=7;
export const MAX_USDC_PAYMENT_UNITS=250_000_000n;
export const USDC_SCALE=10_000_000n;
const assert=(ok,m)=>{if(!ok)throw new Error(m)};
const equal=(a,b)=>Buffer.from(a).equals(Buffer.from(b));
export class UsdcTrustlineError extends Error {
  constructor(code,message){super(message);this.code=code;this.status=code==='USDC_TRUSTLINE_UNAVAILABLE'?503:409;}
}
const trustAssert=(ok,code,m)=>{if(!ok)throw new UsdcTrustlineError(code,m)};
export function usdcTrustlineLedgerKey(wallet){
  trustAssert(StrKey.isValidEd25519PublicKey(wallet)&&wallet!==USDC_TESTNET_ISSUER,'USDC_TRUSTLINE_REQUIRED','USDC transfer requires a non-issuer classic Stellar wallet');
  return xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({accountId:Keypair.fromPublicKey(wallet).xdrAccountId(),asset:asset.toTrustLineXdrObject()}));
}


export function usdcTestnetAsset(){return new Asset('USDC',USDC_TESTNET_ISSUER);}
export function parseUsdcTestAmount(value){
  assert(typeof value==='string'&&/^(?:0|[1-9][0-9]?)(?:\.[0-9]{1,7})?$/.test(value),'Use a positive test USDC amount with at most seven decimals');
  const [whole,fraction='']=value.split('.');
  const units=BigInt(whole)*USDC_SCALE+BigInt(fraction.padEnd(7,'0'));
  assertUsdcPaymentAmount(units);
  return units.toString();
}
export function assertUsdcPaymentAmount(units){
  assert(typeof units==='bigint'&&units>0n&&units<=MAX_USDC_PAYMENT_UNITS,'Payment must be between 0.0000001 and 25 test USDC');
}
export function stellarUnitsFromCctpUnits(value){
  // Circle sends six-decimal USDC across CCTP; Stellar test USDC has seven.
  assert(typeof value==='string'&&/^[1-9][0-9]{0,38}$/.test(value),'Expected positive CCTP base units');
  const result=BigInt(value)*10n;
  assertUsdcPaymentAmount(result);
  return result.toString();
}
export function validateUsdcSac(instance){
  assert(instance?.executable?.type==='contractExecutableStellarAsset','Pinned USDC contract must be the Stellar Asset Contract');
  const get=(predicate)=>{
    const selected=(instance.storage??[]).filter(e=>predicate(scValToNative(e.key)));
    assert(selected.length===1,'USDC SAC immutable metadata is missing or ambiguous');
    return scValToNative(selected[0].val);
  };
  const metadata=get(k=>k==='METADATA');
  const assetInfo=get(k=>Array.isArray(k)&&k.length===1&&k[0]==='AssetInfo');
  assert(metadata?.decimal===USDC_DECIMALS&&metadata?.symbol==='USDC'&&metadata?.name==='USDC:'+USDC_TESTNET_ISSUER,'Unexpected USDC SAC precision or issuer');
  assert(Array.isArray(assetInfo)&&assetInfo.length===2&&assetInfo[0]==='AlphaNum4'&&assetInfo[1]?.asset_code==='USDC'&&
    assetInfo[1]?.issuer instanceof Uint8Array&&equal(assetInfo[1].issuer,StrKey.decodeEd25519PublicKey(USDC_TESTNET_ISSUER)),'Unexpected USDC SAC immutable asset');
}
export function validateUsdcTrustline(entry,wallet,units,direction){
  usdcTrustlineLedgerKey(wallet);
  // Existing chain payments may exceed the UI's new-deposit ceiling (e.g. a
  // direct external contract caller). Do not strand an otherwise valid refund.
  assert(typeof units==='bigint'&&units>0n&&units<=2n**63n-1n,'USDC amount exceeds classic Stellar trustline limits');
  trustAssert(entry&&equal(entry.accountId.toXdr(),Keypair.fromPublicKey(wallet).xdrAccountId().toXdr())&&
    equal(entry.asset.toXdr(),asset.toTrustLineXdrObject().toXdr()),'USDC_TRUSTLINE_UNAVAILABLE','RPC returned different trustline account or asset');
  trustAssert(Number.isInteger(entry.flags)&&(entry.flags&1)===1,'USDC_TRUSTLINE_REQUIRED','Wallet needs an authorized native test USDC trustline');
  const {balance,limit}=entry;
  trustAssert(typeof balance==='bigint'&&typeof limit==='bigint'&&balance>=0n&&limit>=balance,'USDC_TRUSTLINE_UNAVAILABLE','Invalid native test USDC trustline balance');
  let buying=0n,selling=0n;
  if(entry.ext?.type==='v1'){
    const liabilities=entry.ext.v1?.liabilities;
    trustAssert(typeof liabilities?.buying==='bigint'&&typeof liabilities?.selling==='bigint'&&liabilities.buying>=0n&&liabilities.selling>=0n,'USDC_TRUSTLINE_UNAVAILABLE','Malformed USDC trustline liabilities');
    buying=liabilities.buying;selling=liabilities.selling;
  }else trustAssert(entry.ext?.type==='v0','USDC_TRUSTLINE_UNAVAILABLE','Unknown USDC trustline extension');
  if(direction==='out')trustAssert(balance-selling>=units,'USDC_INSUFFICIENT_BALANCE','Wallet does not have enough available native test USDC after liabilities');
  else if(direction==='in')trustAssert(limit-balance-buying>=units,'USDC_TRUSTLINE_CAPACITY','Wallet needs more available authorized native test USDC trustline capacity');
  else throw new Error('Unknown USDC trustline direction');
}
