/** Server-only isolated social-name USDC escrow foundation.
 * Intentionally NOT mounted in the active Testnet server.
 * Uses only the official immutable Circle-issued Stellar Testnet USDC SAC.
 */
import { createHmac } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';
import { createUsdcTestnetAdapter } from '../stellar/real-identity-claim.mjs';
import { usdcAttesterSignerFromEnv,usdcIdentityCommitmentSecretFromEnv } from '../stellar/usdc-identity-secrets.mjs';
export { usdcIdentityCommitmentSecretFromEnv } from '../stellar/usdc-identity-secrets.mjs';
import { ApiError } from './identity.mjs';
import { USDC_TESTNET_SAC,UsdcTrustlineError } from '../stellar/testnet-usdc-policy.mjs';
import { identityPaymentCommitment } from './real-github-provider.mjs';
export { USDC_TESTNET_ISSUER,USDC_TESTNET_SAC,USDC_DECIMALS,parseUsdcTestAmount,stellarUnitsFromCctpUnits } from '../stellar/testnet-usdc-policy.mjs';

/** Bind the exact escrow and asset into the stable verified identity commitment.
 * Call only after trusted server-side provider lookup/verification, never using
 * a requester-supplied stable provider identity. This cannot be reused for XLM.
 */
export function usdcIdentityPaymentCommitment(secretHex,escrowContract,platform,stableId,sender,paymentId,realm){
  if(typeof secretHex!=='string'||!/^[a-f0-9]{64}$/.test(secretHex)||/^0+$/.test(secretHex)||!StrKey.isValidContract(escrowContract)||escrowContract===USDC_TESTNET_SAC)
    throw new Error('Invalid separate USDC identity commitment configuration');
  const scoped=createHmac('sha256',Buffer.from(secretHex,'hex')).update(JSON.stringify(['tagnym-usdc-social-testnet-v1',USDC_TESTNET_SAC,escrowContract])).digest('hex');
  return identityPaymentCommitment(scoped,platform,stableId,sender,paymentId,realm);
}

/** Explicit opt-in and separate contracts only. This factory does not create a
 * contract, contact network, fund a wallet, or generate/export a key.
 * A restart without the attester key permits existing reads/refunds, not new opens.
 */
export function realUsdcTestnetAdapterFromEnv(env=process.env,options={}){
  if(env.ENABLE_USDC_IDENTITY_TESTNET!=='1')return null;
  const escrowContract=env.USDC_IDENTITY_ESCROW_CONTRACT,attesterContract=env.USDC_IDENTITY_ATTESTER_CONTRACT;
  if(!StrKey.isValidContract(escrowContract)||!StrKey.isValidContract(attesterContract)||
    [env.REAL_IDENTITY_ESCROW_CONTRACT,env.REAL_IDENTITY_ATTESTER_CONTRACT].includes(escrowContract)||
    [env.REAL_IDENTITY_ESCROW_CONTRACT,env.REAL_IDENTITY_ATTESTER_CONTRACT].includes(attesterContract))
    throw new Error('USDC requires separate explicitly deployed escrow and attester contracts');
  const secret=usdcIdentityCommitmentSecretFromEnv(env);
  // Fail closed on absent commitment secret; validate it before even importing
  // a direct signing key. Existing keyless read/refund remains possible.
  if(!secret&&(env.USDC_IDENTITY_ATTESTER_PKCS8_B64||env.USDC_IDENTITY_ROOT_SECRET_HEX||env.USDC_IDENTITY_ROOT_A_HEX||env.USDC_IDENTITY_ROOT_B_HEX))
    throw new Error('USDC payment creation requires separate host attester and commitment secrets');
  const attesterSigner=usdcAttesterSignerFromEnv(env);
  const adapter=createUsdcTestnetAdapter({escrowContract,attesterContract,attesterSigner,readSource:env.USDC_IDENTITY_READ_SOURCE,
    maxFeeStroops:env.USDC_IDENTITY_MAX_FEE_STROOPS},options);
  const guarded={...adapter};
  for(const method of ['prepareOpen','prepareClaim','prepareRefund','submitReviewed'])guarded[method]=async(...args)=>{
    try{return await adapter[method](...args);}
    catch(error){if(error instanceof UsdcTrustlineError)throw new ApiError(error.status,error.code,error.message);throw error;}
  };
  return guarded;
}
