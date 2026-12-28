#![no_std]
//! Claim-by-identity escrow. The separate contract account can provide ML-DSA-65
//! authorization via require_auth; no weaker alternate authorization is used here.
use soroban_sdk::{contract, contracterror, contractevent, contractimpl, contracttype,
    token, Address, BytesN, Env, MuxedAddress};

const MAX_DURATION: u64 = 90 * 24 * 60 * 60;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EscrowError {
    InvalidAmount = 1, InvalidExpiry = 2, Duplicate = 3, Missing = 4,
    NotPending = 5, WrongIdentity = 6, Expired = 7, TooEarly = 8,
    DelegateInactive = 9, InsufficientAllowance = 10, AlreadyGranted = 11,
    Overflow = 12,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status { Pending, Claimed, Refunded }

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payment {
    pub sender: Address,
    pub commitment: BytesN<32>,
    pub amount: i128,
    pub expires_at: u64,
    pub status: Status,
    pub recipient: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Grant {
    pub available: i128,
    pub expires_at: u64,
    pub revoked: bool,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Attester, Token, Payment(Address, BytesN<32>), Grant(Address, Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Opened {
    #[topic] pub sender: Address,
    #[topic] pub id: BytesN<32>,
    pub commitment: BytesN<32>,
    pub amount: i128,
    pub expires_at: u64,
    pub delegate: Option<Address>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Settled {
    #[topic] pub sender: Address,
    #[topic] pub id: BytesN<32>,
    pub recipient: Address,
    pub amount: i128,
    pub state: Status,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllowanceChanged {
    #[topic] pub owner: Address,
    #[topic] pub delegate: Address,
    pub remaining: i128,
    pub expires_at: u64,
    pub revoked: bool,
}

#[contract]
pub struct IdentityEscrow;

fn fail(env: &Env, reason: EscrowError) -> ! {
    soroban_sdk::panic_with_error!(env, reason)
}
fn token_address(env: &Env) -> Address {
    env.storage().instance().get(&Key::Token).expect("token")
}
fn valid_amount(env: &Env, amount: i128) {
    if amount <= 0 { fail(env, EscrowError::InvalidAmount) }
}
fn valid_expiry(env: &Env, expiry: u64) {
    let now = env.ledger().timestamp();
    if expiry <= now || expiry - now > MAX_DURATION { fail(env, EscrowError::InvalidExpiry) }
}
fn fresh_payment(env: &Env, sender: &Address, id: &BytesN<32>, commitment: &BytesN<32>, amount: i128, expiry: u64) -> Payment {
    valid_amount(env, amount);
    valid_expiry(env, expiry);
    if env.storage().persistent().has(&Key::Payment(sender.clone(), id.clone())) {
        fail(env, EscrowError::Duplicate)
    }
    Payment { sender: sender.clone(), commitment: commitment.clone(), amount,
        expires_at: expiry, status: Status::Pending, recipient: None }
}
// All state including terminal tombstones remains persistent. Archived state must
// be restored before accessing it; no temporary entries for liabilities.
fn save_payment(env: &Env, id: &BytesN<32>, payment: &Payment) {
    let key = Key::Payment(payment.sender.clone(), id.clone());
    let storage = env.storage().persistent();
    storage.set(&key, payment);
    // Extend to the limit allowed by the current network configuration, without
    // presuming a fixed ledger close interval or hard-coded maximum TTL.
    let max = env.storage().max_ttl();
    storage.extend_ttl(&key, max / 2, max);
}
fn publish_open(env: &Env, id: BytesN<32>, payment: Payment, delegate: Option<Address>) {
    Opened { sender: payment.sender, id, commitment: payment.commitment, amount: payment.amount,
        expires_at: payment.expires_at, delegate }.publish(env);
}
fn get_pending(env: &Env, sender: &Address, id: &BytesN<32>) -> Payment {
    let payment: Payment = env.storage().persistent().get(&Key::Payment(sender.clone(), id.clone()))
        .unwrap_or_else(|| fail(env, EscrowError::Missing));
    if payment.status != Status::Pending { fail(env, EscrowError::NotPending); }
    payment
}
fn save_grant(env: &Env, owner: &Address, delegate: &Address, grant: &Grant) {
    let key = Key::Grant(owner.clone(), delegate.clone());
    let storage = env.storage().persistent();
    storage.set(&key, grant);
    let max = env.storage().max_ttl();
    storage.extend_ttl(&key, max / 2, max);
    AllowanceChanged { owner: owner.clone(), delegate: delegate.clone(), remaining: grant.available,
        expires_at: grant.expires_at, revoked: grant.revoked }.publish(env);
}

#[contractimpl]
impl IdentityEscrow {
    pub fn __constructor(env: Env, attester: Address, token: Address) {
        // Initial attester and token are immutable in v1; review contract IDs
        // and attester identity before funding. Constructor must run atomically
        // at deployment, rather than letting an outsider later initialize them.
        env.storage().instance().set(&Key::Attester, &attester);
        env.storage().instance().set(&Key::Token, &token);
    }

    pub fn config(env: Env) -> (Address, Address) {
        (env.storage().instance().get(&Key::Attester).expect("attester"), token_address(&env))
    }

    pub fn open(env: Env, sender: Address, id: BytesN<32>, commitment: BytesN<32>, amount: i128, expires_at: u64) {
        // Host authorization binds id, commitment (immutable social account),
        // amount and deadline. A PQ sender's signature is verified by its account.
        sender.require_auth();
        let payment = fresh_payment(&env, &sender, &id, &commitment, amount, expires_at);
        save_payment(&env, &id, &payment);
        token::Client::new(&env, &token_address(&env)).transfer(&sender,
            &MuxedAddress::from(env.current_contract_address()), &amount);
        publish_open(&env, id, payment, None);
    }

    pub fn get(env: Env, sender: Address, id: BytesN<32>) -> Option<Payment> {
        env.storage().persistent().get(&Key::Payment(sender, id))
    }

    pub fn claim(env: Env, sender: Address, id: BytesN<32>, commitment: BytesN<32>, recipient: Address) {
        let mut payment = get_pending(&env, &sender, &id);
        if env.ledger().timestamp() >= payment.expires_at { fail(&env, EscrowError::Expired) }
        if payment.commitment != commitment { fail(&env, EscrowError::WrongIdentity) }
        // Off-chain identity proof is trusted only from the configured attester,
        // and is bound to this exact call, payment, commitment and destination.
        // The recipient also signs to consent to this wallet receiving funds.
        let attester: Address = env.storage().instance().get(&Key::Attester).expect("attester");
        attester.require_auth();
        recipient.require_auth();
        payment.status = Status::Claimed;
        payment.recipient = Some(recipient.clone());
        save_payment(&env, &id, &payment);
        token::Client::new(&env, &token_address(&env)).transfer(&env.current_contract_address(),
            &MuxedAddress::from(recipient.clone()), &payment.amount);
        Settled { sender, id, recipient, amount: payment.amount, state: Status::Claimed }.publish(&env);
    }

    pub fn refund(env: Env, sender: Address, id: BytesN<32>) {
        let mut payment = get_pending(&env, &sender, &id);
        sender.require_auth();
        if env.ledger().timestamp() < payment.expires_at { fail(&env, EscrowError::TooEarly) }
        payment.status = Status::Refunded;
        save_payment(&env, &id, &payment);
        token::Client::new(&env, &token_address(&env)).transfer(&env.current_contract_address(),
            &MuxedAddress::from(sender.clone()), &payment.amount);
        Settled { sender: sender.clone(), id, recipient: sender, amount: payment.amount, state: Status::Refunded }.publish(&env);
    }

    /// Explicitly pre-fund an independent, capped delegate allowance. It does
    /// not grant the delegate access to any other balance, contracts or keys.
    pub fn fund_grant(env: Env, owner: Address, delegate: Address, amount: i128, expires_at: u64) {
        owner.require_auth();
        valid_amount(&env, amount);
        valid_expiry(&env, expires_at);
        let key = Key::Grant(owner.clone(), delegate.clone());
        if let Some(existing) = env.storage().persistent().get::<_, Grant>(&key) {
            if existing.available > 0 || (!existing.revoked && env.ledger().timestamp() < existing.expires_at) {
                fail(&env, EscrowError::AlreadyGranted);
            }
        }
        let grant = Grant { available: amount, expires_at, revoked: false };
        save_grant(&env, &owner, &delegate, &grant);
        token::Client::new(&env, &token_address(&env)).transfer(&owner,
            &MuxedAddress::from(env.current_contract_address()), &amount);
    }

    pub fn grant(env: Env, owner: Address, delegate: Address) -> Option<Grant> {
        env.storage().persistent().get(&Key::Grant(owner, delegate))
    }

    /// The delegate signs the exact payment; a pre-funded owner's cap can only
    /// decrease. Destination still requires identity verification when claimed.
    pub fn delegated_open(env: Env, owner: Address, delegate: Address, id: BytesN<32>, commitment: BytesN<32>, amount: i128, expires_at: u64) {
        delegate.require_auth();
        let payment = fresh_payment(&env, &owner, &id, &commitment, amount, expires_at);
        let key = Key::Grant(owner.clone(), delegate.clone());
        let mut grant: Grant = env.storage().persistent().get(&key)
            .unwrap_or_else(|| fail(&env, EscrowError::DelegateInactive));
        if grant.revoked || env.ledger().timestamp() >= grant.expires_at || expires_at > grant.expires_at {
            fail(&env, EscrowError::DelegateInactive)
        }
        if amount > grant.available { fail(&env, EscrowError::InsufficientAllowance); }
        grant.available = grant.available.checked_sub(amount).unwrap_or_else(|| fail(&env, EscrowError::Overflow));
        save_grant(&env, &owner, &delegate, &grant);
        save_payment(&env, &id, &payment);
        publish_open(&env, id, payment, Some(delegate));
    }

    /// Revocation returns unused funds to the owner, never the delegate. Already
    /// opened payments remain valid under their own claim/refund rules.
    pub fn revoke_grant(env: Env, owner: Address, delegate: Address) {
        owner.require_auth();
        let key = Key::Grant(owner.clone(), delegate.clone());
        let mut grant: Grant = env.storage().persistent().get(&key)
            .unwrap_or_else(|| fail(&env, EscrowError::Missing));
        let amount = grant.available;
        grant.available = 0;
        grant.revoked = true;
        save_grant(&env, &owner, &delegate, &grant);
        if amount > 0 {
            token::Client::new(&env, &token_address(&env)).transfer(&env.current_contract_address(),
                &MuxedAddress::from(owner), &amount);
        }
    }
}

#[cfg(test)]
mod test;
