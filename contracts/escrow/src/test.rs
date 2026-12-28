use super::*;
use soroban_sdk::{testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke}, IntoVal};

struct Fixture {
    env: Env,
    sender: Address,
    attester: Address,
    recipient: Address,
    escrow: Address,
    token: Address,
    commitment: BytesN<32>,
    id: BytesN<32>,
}
impl Fixture {
    fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(1000);
        let sender = Address::generate(&env);
        let recipient = Address::generate(&env);
        let attester = Address::generate(&env);
        let admin = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin).address();
        env.mock_all_auths();
        token::StellarAssetClient::new(&env, &token).mint(&sender, &1000);
        let escrow = env.register(IdentityEscrow, (&attester, &token));
        let id = BytesN::from_array(&env, &[33;32]);
        let commitment = BytesN::from_array(&env, &[88;32]);
        Self { env, sender, recipient, attester, escrow, token, id, commitment }
    }
    fn client(&self) -> IdentityEscrowClient<'_> { IdentityEscrowClient::new(&self.env, &self.escrow) }
    fn balance(&self, addr: &Address) -> i128 { token::Client::new(&self.env, &self.token).balance(addr) }
    fn open(&self) { self.client().open(&self.sender, &self.id, &self.commitment, &100, &2000); }
    fn get(&self) -> Payment { self.client().get(&self.sender, &self.id).unwrap() }
    fn claim(&self) { self.client().claim(&self.sender, &self.id, &self.commitment, &self.recipient); }
}

#[test]
fn escrow_claim_moves_real_sac_tokens_once() {
    let f = Fixture::new();
    f.open();
    assert_eq!(f.balance(&f.sender),900);
    assert_eq!(f.balance(&f.escrow),100);
    assert_eq!(f.get().status,Status::Pending);
    f.claim();
    assert_eq!(f.get().status,Status::Claimed);
    assert_eq!(f.get().recipient,Some(f.recipient.clone()));
    assert_eq!(f.balance(&f.recipient),100);
    assert_eq!(f.balance(&f.escrow),0);
    assert!(f.client().try_claim(&f.sender,&f.id,&f.commitment,&f.recipient).is_err());
    assert!(f.client().try_open(&f.sender,&f.id,&f.commitment,&100,&2000).is_err());
    f.env.ledger().set_timestamp(2001);
    assert!(f.client().try_refund(&f.sender,&f.id).is_err());
    assert_eq!(f.balance(&f.recipient),100);
    assert_eq!(f.balance(&f.sender),900);
}

#[test]
fn wrong_commitment_and_missing_signer_never_release_funds() {
    let f = Fixture::new();
    f.open();
    let wrong = BytesN::from_array(&f.env,&[99;32]);
    assert!(f.client().try_claim(&f.sender,&f.id,&wrong,&f.recipient).is_err());
    f.env.set_auths(&[]);
    assert!(f.client().try_claim(&f.sender,&f.id,&f.commitment,&f.recipient).is_err());
    // A claimant providing only their own authorization cannot self-attest.
    let args = (&f.sender,&f.id,&f.commitment,&f.recipient).into_val(&f.env);
    f.env.mock_auths(&[MockAuth { address: &f.recipient, invoke: &MockAuthInvoke {
        contract: &f.escrow, fn_name: "claim", args, sub_invokes: &[]
    }}]);
    assert!(f.client().try_claim(&f.sender,&f.id,&f.commitment,&f.recipient).is_err());
    let args = (&f.sender,&f.id,&f.commitment,&f.recipient).into_val(&f.env);
    f.env.mock_auths(&[MockAuth { address: &f.attester, invoke: &MockAuthInvoke {
        contract: &f.escrow, fn_name: "claim", args, sub_invokes: &[]
    }}]);
    assert!(f.client().try_claim(&f.sender,&f.id,&f.commitment,&f.recipient).is_err());
    f.env.set_auths(&[]);
    assert_eq!(f.get().status,Status::Pending);
    assert_eq!(f.balance(&f.escrow),100);
    assert_eq!(f.balance(&f.recipient),0);
    // Supplying precisely both authorized invocations unlocks the payment.
    let args = (&f.sender,&f.id,&f.commitment,&f.recipient).into_val(&f.env);
    let invoke = MockAuthInvoke { contract: &f.escrow, fn_name: "claim", args, sub_invokes: &[] };
    f.env.mock_auths(&[
        MockAuth { address: &f.attester, invoke: &invoke },
        MockAuth { address: &f.recipient, invoke: &invoke },
    ]);
    f.claim();
    assert_eq!(f.balance(&f.recipient),100);
}

#[test]
fn expiry_boundary_refunds_only_and_requires_sender() {
    let f = Fixture::new();
    f.open();
    assert!(f.client().try_refund(&f.sender,&f.id).is_err());
    f.env.ledger().set_timestamp(2000);
    assert!(f.client().try_claim(&f.sender,&f.id,&f.commitment,&f.recipient).is_err());
    f.env.set_auths(&[]);
    assert!(f.client().try_refund(&f.sender,&f.id).is_err());
    f.env.mock_all_auths();
    f.client().refund(&f.sender,&f.id);
    assert_eq!(f.get().status,Status::Refunded);
    assert_eq!(f.balance(&f.escrow),0);
    assert_eq!(f.balance(&f.sender),1000);
    assert!(f.client().try_refund(&f.sender,&f.id).is_err());
}

#[test]
fn malformed_and_insufficient_deposits_are_atomic() {
    let f = Fixture::new();
    for amount in [0,-1,1001] {
        assert!(f.client().try_open(&f.sender,&f.id,&f.commitment,&amount,&2000).is_err());
        assert_eq!(f.client().get(&f.sender,&f.id),None);
    }
    for expiry in [1000,999,1000+MAX_DURATION+1] {
        assert!(f.client().try_open(&f.sender,&f.id,&f.commitment,&100,&expiry).is_err());
    }
    assert_eq!(f.balance(&f.sender),1000);
    assert_eq!(f.balance(&f.escrow),0);
}

#[test]
fn delegated_cap_revocation_and_refund_are_accounted_separately() {
    let f = Fixture::new();
    let delegate = Address::generate(&f.env);
    f.client().fund_grant(&f.sender,&delegate,&300,&2000);
    assert_eq!(f.balance(&f.sender),700);
    assert_eq!(f.balance(&f.escrow),300);
    f.client().delegated_open(&f.sender,&delegate,&f.id,&f.commitment,&100,&1900);
    assert_eq!(f.client().grant(&f.sender,&delegate).unwrap().available,200);
    let second = BytesN::from_array(&f.env,&[34;32]);
    assert!(f.client().try_delegated_open(&f.sender,&delegate,&second,&f.commitment,&201,&1900).is_err());
    assert!(f.client().try_delegated_open(&f.sender,&delegate,&second,&f.commitment,&1,&2001).is_err());
    assert_eq!(f.client().get(&f.sender,&second),None);
    f.client().revoke_grant(&f.sender,&delegate);
    assert_eq!(f.balance(&f.sender),900);
    assert_eq!(f.balance(&f.escrow),100);
    assert!(f.client().try_delegated_open(&f.sender,&delegate,&second,&f.commitment,&1,&1900).is_err());
    f.env.ledger().set_timestamp(1900);
    f.client().refund(&f.sender,&f.id);
    assert_eq!(f.balance(&f.sender),1000);
    assert_eq!(f.balance(&f.escrow),0);
}

#[test]
fn delegate_expiry_and_unauthorized_revocation_fail() {
    let f = Fixture::new();
    let delegate = Address::generate(&f.env);
    f.client().fund_grant(&f.sender,&delegate,&300,&2000);
    f.env.set_auths(&[]);
    assert!(f.client().try_revoke_grant(&f.sender,&delegate).is_err());
    f.env.mock_all_auths();
    f.env.ledger().set_timestamp(2000);
    assert!(f.client().try_delegated_open(&f.sender,&delegate,&f.id,&f.commitment,&1,&2001).is_err());
    assert_eq!(f.client().grant(&f.sender,&delegate).unwrap().available,300);
    f.client().revoke_grant(&f.sender,&delegate);
    assert_eq!(f.balance(&f.sender),1000);
}
