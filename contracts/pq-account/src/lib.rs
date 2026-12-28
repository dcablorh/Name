#![no_std]
//! Protocol 30, CAP-87. FIPS 204 ML-DSA-65 custom contract account.
//! No alternate signer, fallback or public setter can bypass the verification.
//! See https://github.com/stellar/soroban-examples/tree/main/ml_dsa_account
use soroban_sdk::{auth::{Context, CustomAccountInterface}, contract, contractimpl,
    contracttype, crypto::Hash, Bytes, BytesN, Env, Error, Vec};

const CONTEXT: &[u8] = b"orbit-handlepay-auth/v1";
const PUBLIC_KEY_LEN: usize = 1952;
const SIGNATURE_LEN: usize = 3309;

#[contracttype]
#[derive(Clone)]
enum Key { Owner }

#[contract]
pub struct PostQuantumAccount;

#[contractimpl]
impl PostQuantumAccount {
    pub fn __constructor(env: Env, public_key: BytesN<PUBLIC_KEY_LEN>) {
        env.storage().instance().set(&Key::Owner, &public_key);
    }

    /// Read the owner's public key, useful to inspect the account before use.
    pub fn owner(env: Env) -> BytesN<PUBLIC_KEY_LEN> {
        env.storage().instance().get(&Key::Owner).expect("owner")
    }
}

#[contractimpl]
impl CustomAccountInterface for PostQuantumAccount {
    type Signature = BytesN<SIGNATURE_LEN>;
    type Error = Error;

    /// `payload` is the raw 32-byte Soroban authorization hash, including
    /// the network, nonce, expiration ledger, and full invocation tree.
    /// Host verification panics on invalid signature; no false-success path.
    fn __check_auth(env: Env, payload: Hash<32>, sig: Self::Signature,
        _contexts: Vec<Context>) -> Result<(), Self::Error> {
        let owner = Self::owner(env.clone());
        env.crypto().ml_dsa_65_verify(&owner, &payload.into(), &sig,
            &Bytes::from_slice(&env, CONTEXT));
        Ok(())
    }
}

#[cfg(test)]
mod test;
