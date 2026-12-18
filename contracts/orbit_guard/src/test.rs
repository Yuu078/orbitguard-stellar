#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token, Address, Env, String, Vec,
};

struct TestFixture<'a> {
    env: Env,
    owner: Address,
    agent: Address,
    recipient: Address,
    outsider: Address,
    token_client: token::Client<'a>,
    client: OrbitGuardContractClient<'a>,
}

fn setup_vault<'a>() -> TestFixture<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.sequence_number = 1_000;
    });

    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let recipient = Address::generate(&env);
    let outsider = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(owner.clone());
    let token_addr = sac.address();
    let stellar_asset = token::StellarAssetClient::new(&env, &token_addr);
    let token_client = token::Client::new(&env, &token_addr);
    stellar_asset.mint(&owner, &500_000_000); // 50 XLM in stroops

    let contract_id = env.register(OrbitGuardContract, ());
    let client = OrbitGuardContractClient::new(&env, &contract_id);

    client.init_vault(&owner, &token_addr);
    client.deposit(&owner, &300_000_000); // 30 XLM funded to vault

    let mut allowlist = Vec::new(&env);
    allowlist.push_back(recipient.clone());

    client.upsert_agent_policy(
        &agent,
        &String::from_str(&env, "x402-research-agent"),
        &50_000_000,   // max_per_tx = 5 XLM
        &120_000_000,  // window_limit = 12 XLM
        &100,          // window_ledgers = 100 ledgers
        &allowlist,
        &2_000,        // expires_at_ledger = 2000
        &true,
    );

    TestFixture {
        env,
        owner,
        agent,
        recipient,
        outsider,
        token_client,
        client,
    }
}

#[test]
fn test_valid_spend_updates_sac_balance_and_state() {
    let f = setup_vault();

    let remaining = f
        .client
        .preview_spend(&f.agent, &f.recipient, &25_000_000);
    assert_eq!(remaining, 95_000_000);

    let receipt = f.client.execute_guarded_spend(
        &f.agent,
        &f.recipient,
        &25_000_000,
        &String::from_str(&f.env, "x402-invoice-001"),
    );

    assert_eq!(receipt.amount, 25_000_000);
    assert_eq!(receipt.window_spent, 25_000_000);
    assert_eq!(receipt.window_remaining, 95_000_000);
    assert_eq!(receipt.vault_balance_after, 275_000_000);
    assert_eq!(f.token_client.balance(&f.recipient), 25_000_000);

    let snapshot = f.client.get_vault_state();
    assert_eq!(snapshot.balance, 275_000_000);
    assert_eq!(snapshot.config.total_spent, 25_000_000);
    assert_eq!(snapshot.config.tx_count, 1);
    assert_eq!(snapshot.agent_count, 1);
}

#[test]
fn test_rejects_above_max_per_tx() {
    let f = setup_vault();

    let res = f.client.try_execute_guarded_spend(
        &f.agent,
        &f.recipient,
        &60_000_000, // 6 XLM > 5 XLM max_per_tx
        &String::from_str(&f.env, "oversize-tx"),
    );
    assert_eq!(res, Err(Ok(OrbitGuardError::ExceedsPerTxLimit)));
    assert_eq!(f.token_client.balance(&f.recipient), 0);
}

#[test]
fn test_rejects_above_window_limit_and_resets_after_window_rollover() {
    let f = setup_vault();
    let memo = String::from_str(&f.env, "window-check");

    // 5 XLM + 5 XLM = 10 XLM within 12 XLM window
    f.client
        .execute_guarded_spend(&f.agent, &f.recipient, &50_000_000, &memo);
    f.client
        .execute_guarded_spend(&f.agent, &f.recipient, &50_000_000, &memo);

    // 3rd spend of 3 XLM -> 13 XLM > 12 XLM window_limit
    let blocked = f
        .client
        .try_execute_guarded_spend(&f.agent, &f.recipient, &30_000_000, &memo);
    assert_eq!(blocked, Err(Ok(OrbitGuardError::ExceedsWindowLimit)));

    // Advance ledger past window_ledgers (1000 + 100 = 1100)
    f.env.ledger().with_mut(|li| {
        li.sequence_number = 1_100;
    });

    let recovered = f
        .client
        .execute_guarded_spend(&f.agent, &f.recipient, &30_000_000, &memo);
    assert_eq!(recovered.window_spent, 30_000_000);
    assert_eq!(recovered.window_remaining, 90_000_000);
    assert_eq!(f.token_client.balance(&f.recipient), 130_000_000);
}

#[test]
fn test_rejects_non_allowlisted_recipient() {
    let f = setup_vault();

    let res = f.client.try_execute_guarded_spend(
        &f.agent,
        &f.outsider,
        &10_000_000,
        &String::from_str(&f.env, "untrusted-target"),
    );
    assert_eq!(res, Err(Ok(OrbitGuardError::RecipientNotAllowed)));
    assert_eq!(f.token_client.balance(&f.outsider), 0);
}

#[test]
fn test_rejects_expired_policy_and_emergency_freeze() {
    let f = setup_vault();
    let memo = String::from_str(&f.env, "circuit-breaker");

    // Freeze blocks execution cleanly
    let frozen_cfg = f.client.set_emergency_freeze(&true);
    assert!(frozen_cfg.frozen);
    let frozen_res = f
        .client
        .try_execute_guarded_spend(&f.agent, &f.recipient, &10_000_000, &memo);
    assert_eq!(frozen_res, Err(Ok(OrbitGuardError::VaultFrozen)));

    // Unfreeze restores operation
    let unfrozen_cfg = f.client.set_emergency_freeze(&false);
    assert!(!unfrozen_cfg.frozen);
    let ok_res = f
        .client
        .execute_guarded_spend(&f.agent, &f.recipient, &10_000_000, &memo);
    assert_eq!(ok_res.amount, 10_000_000);

    // Advance past expires_at_ledger (2000)
    f.env.ledger().with_mut(|li| {
        li.sequence_number = 2_001;
    });
    let expired_res = f
        .client
        .try_execute_guarded_spend(&f.agent, &f.recipient, &10_000_000, &memo);
    assert_eq!(expired_res, Err(Ok(OrbitGuardError::PolicyExpired)));
}

#[test]
fn test_owner_withdraw_returns_sac_to_owner() {
    let f = setup_vault();
    let before_owner = f.token_client.balance(&f.owner);
    let after_vault = f.client.withdraw_owner(&50_000_000);

    assert_eq!(after_vault, 250_000_000);
    assert_eq!(f.token_client.balance(&f.owner), before_owner + 50_000_000);
}
