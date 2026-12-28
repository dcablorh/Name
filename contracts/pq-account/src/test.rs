use super::*;
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::{testutils::Address as _, vec, IntoVal, TryFromVal, Val};

fn signer(seed: u8) -> ExpandedSigningKey<MlDsa65> {
    // Deterministic public test keys. Never use these in a deployed wallet.
    ExpandedSigningKey::from_seed(&[seed;32].into())
}
fn setup(e: &Env, key: &ExpandedSigningKey<MlDsa65>) -> soroban_sdk::Address {
    let public = BytesN::<PUBLIC_KEY_LEN>::from_array(e, &key.verifying_key().encode().into());
    e.register(PostQuantumAccount, PostQuantumAccountArgs::__constructor(&public))
}
fn verify(e: &Env, account: &soroban_sdk::Address, payload: [u8;32], signature: [u8;SIGNATURE_LEN]) -> bool {
    e.try_invoke_contract_check_auth::<Error>(account, &BytesN::from_array(e, &payload),
        BytesN::from_array(e, &signature).into_val(e), &vec![e]).is_ok()
}
#[test]
fn host_signature_verification_and_tampering() {
    let e = Env::default();
    let key = signer(1);
    let account = setup(&e, &key);
    let payload = [42;32];
    let good: [u8;SIGNATURE_LEN] = key.sign_deterministic(&payload, CONTEXT).unwrap().encode().into();
    assert!(verify(&e, &account, payload, good));
    let mut bad = payload;
    bad[10] ^= 1;
    assert!(!verify(&e, &account, bad, good));
    let mut corrupt = good;
    corrupt[123] ^= 1;
    assert!(!verify(&e, &account, payload, corrupt));
    let unrelated: [u8;SIGNATURE_LEN] = signer(2).sign_deterministic(&payload, CONTEXT).unwrap().encode().into();
    assert!(!verify(&e, &account, payload, unrelated));
    let wrong_domain: [u8;SIGNATURE_LEN] = key.sign_deterministic(&payload, b"other-context").unwrap().encode().into();
    assert!(!verify(&e, &account, payload, wrong_domain));
}

// A second contract consumes actual Soroban authorization entries rather than
// testing `__check_auth` alone. This catches invocation binding and nonce reuse.
#[contract]
struct RequireAuth;
#[contractimpl]
impl RequireAuth {
    pub fn authorize(env: Env, owner: soroban_sdk::Address, amount: i128, recipient: soroban_sdk::Address) {
        owner.require_auth();
        env.storage().instance().set(&recipient, &amount);
    }
}

#[test]
fn real_host_auth_binds_invocation_and_rejects_replay() {
    use soroban_sdk::{testutils::Ledger, xdr::{self, WriteXdr, Limits}};
    use soroban_sdk::testutils::{MockAuth, MockAuthInvoke};
    let e = Env::default();
    e.ledger().set_sequence_number(10);
    let signer = signer(3);
    let account = setup(&e, &signer);
    let consumer = e.register(RequireAuth, ());
    let recipient = soroban_sdk::Address::generate(&e);
    let client = RequireAuthClient::new(&e, &consumer);
    let grant = |amount: i128, nonce: i64| {
        let mock = MockAuth { address: &account, invoke: &MockAuthInvoke {
            contract: &consumer, fn_name: "authorize", args: (&account, amount, &recipient).into_val(&e), sub_invokes: &[]
        }};
        let mut entry: xdr::SorobanAuthorizationEntry = mock.into();
        let xdr::SorobanCredentials::Address(ref mut cred) = entry.credentials else { panic!("expected address auth") };
        cred.nonce = nonce;
        cred.signature_expiration_ledger = 100;
        let preimage = xdr::HashIdPreimage::SorobanAuthorizationWithAddress(xdr::HashIdPreimageSorobanAuthorizationWithAddress {
            network_id: xdr::Hash(e.ledger().network_id().to_array()), nonce, signature_expiration_ledger: 100,
            address: cred.address.clone(), invocation: entry.root_invocation.clone(),
        });
        let body = preimage.to_xdr(Limits::none()).unwrap();
        let hash = e.crypto().sha256(&Bytes::from_slice(&e, &body));
        let signature: [u8;SIGNATURE_LEN] = signer.sign_deterministic(&hash.to_array(), CONTEXT).unwrap().encode().into();
        let signature_val: Val = BytesN::from_array(&e, &signature).into_val(&e);
        cred.signature = xdr::ScVal::try_from_val(&e, &signature_val).unwrap();
        entry.credentials = xdr::SorobanCredentials::AddressV2(cred.clone());
        entry
    };
    let entry = grant(20,1);
    e.set_auths(&[entry.clone()]);
    assert!(client.try_authorize(&account, &21, &recipient).is_err());
    e.set_auths(&[entry.clone()]);
    assert!(client.try_authorize(&account, &20, &recipient).is_ok());
    e.set_auths(&[entry]);
    assert!(client.try_authorize(&account, &20, &recipient).is_err(), "nonce replay must fail");
}
