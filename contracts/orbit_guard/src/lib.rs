#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env,
    String, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum OrbitGuardError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    InvalidWindow = 4,
    InvalidAllowlist = 5,
    VaultFrozen = 6,
    PolicyNotFound = 7,
    PolicyInactive = 8,
    PolicyExpired = 9,
    RecipientNotAllowed = 10,
    ExceedsPerTxLimit = 11,
    ExceedsWindowLimit = 12,
    InsufficientVaultBalance = 13,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    Agents,
    Policy(Address),
    Spend(Address),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultConfig {
    pub owner: Address,
    pub token: Address,
    pub frozen: bool,
    pub total_spent: i128,
    pub tx_count: u64,
    pub created_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPolicy {
    pub agent: Address,
    pub label: String,
    pub max_per_tx: i128,
    pub window_limit: i128,
    pub window_ledgers: u32,
    pub recipient_allowlist: Vec<Address>,
    pub expires_at_ledger: u32,
    pub active: bool,
    pub updated_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendState {
    pub window_start_ledger: u32,
    pub spent_in_window: i128,
    pub total_spent: i128,
    pub tx_count: u64,
    pub last_spend_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendReceipt {
    pub agent: Address,
    pub recipient: Address,
    pub amount: i128,
    pub ledger: u32,
    pub window_spent: i128,
    pub window_remaining: i128,
    pub vault_balance_after: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultSnapshot {
    pub config: VaultConfig,
    pub balance: i128,
    pub current_ledger: u32,
    pub agent_count: u32,
}

#[contract]
pub struct OrbitGuardContract;

#[contractimpl]
impl OrbitGuardContract {
    /// Initialize the OrbitGuard vault with an owner address and a SAC token address (e.g., native XLM SAC).
    pub fn init_vault(
        env: Env,
        owner: Address,
        token: Address,
    ) -> Result<VaultConfig, OrbitGuardError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(OrbitGuardError::AlreadyInitialized);
        }
        owner.require_auth();

        let config = VaultConfig {
            owner,
            token,
            frozen: false,
            total_spent: 0,
            tx_count: 0,
            created_ledger: env.ledger().sequence(),
        };
        env.storage().instance().set(&DataKey::Config, &config);

        let empty_agents: Vec<Address> = Vec::new(&env);
        env.storage().instance().set(&DataKey::Agents, &empty_agents);

        env.events().publish(
            (symbol_short!("vault"), symbol_short!("init")),
            (config.owner.clone(), config.token.clone(), config.created_ledger),
        );

        Ok(config)
    }

    /// Deposit SAC tokens into the vault treasury.
    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<i128, OrbitGuardError> {
        if amount <= 0 {
            return Err(OrbitGuardError::InvalidAmount);
        }
        let config = Self::read_config(&env)?;
        from.require_auth();

        let client = token::Client::new(&env, &config.token);
        let contract_addr = env.current_contract_address();
        client.transfer(&from, &contract_addr, &amount);

        let new_balance = client.balance(&contract_addr);
        env.events().publish(
            (symbol_short!("vault"), symbol_short!("deposit"), from),
            (amount, new_balance, env.ledger().sequence()),
        );
        Ok(new_balance)
    }

    /// Owner registers or updates a scoped spending policy for an autonomous AI agent session key.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_agent_policy(
        env: Env,
        agent: Address,
        label: String,
        max_per_tx: i128,
        window_limit: i128,
        window_ledgers: u32,
        recipient_allowlist: Vec<Address>,
        expires_at_ledger: u32,
        active: bool,
    ) -> Result<AgentPolicy, OrbitGuardError> {
        let config = Self::read_config(&env)?;
        config.owner.require_auth();

        if max_per_tx <= 0 || window_limit <= 0 || max_per_tx > window_limit {
            return Err(OrbitGuardError::InvalidAmount);
        }
        if window_ledgers == 0 {
            return Err(OrbitGuardError::InvalidWindow);
        }
        if recipient_allowlist.is_empty() {
            return Err(OrbitGuardError::InvalidAllowlist);
        }

        let now = env.ledger().sequence();
        let policy = AgentPolicy {
            agent: agent.clone(),
            label,
            max_per_tx,
            window_limit,
            window_ledgers,
            recipient_allowlist,
            expires_at_ledger,
            active,
            updated_ledger: now,
        };

        env.storage()
            .persistent()
            .set(&DataKey::Policy(agent.clone()), &policy);

        if !env.storage().persistent().has(&DataKey::Spend(agent.clone())) {
            let init_spend = SpendState {
                window_start_ledger: now,
                spent_in_window: 0,
                total_spent: 0,
                tx_count: 0,
                last_spend_ledger: 0,
            };
            env.storage()
                .persistent()
                .set(&DataKey::Spend(agent.clone()), &init_spend);
        }

        let mut agents: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::Agents)
            .unwrap_or_else(|| Vec::new(&env));
        if !Self::contains_address(&agents, &agent) {
            agents.push_back(agent.clone());
            env.storage().instance().set(&DataKey::Agents, &agents);
        }

        env.events().publish(
            (symbol_short!("policy"), symbol_short!("upsert"), agent),
            (max_per_tx, window_limit, window_ledgers, expires_at_ledger, active),
        );

        Ok(policy)
    }

    /// Execute a policy-guarded SAC payment authorized by the delegated agent session key.
    pub fn execute_guarded_spend(
        env: Env,
        agent: Address,
        recipient: Address,
        amount: i128,
        memo: String,
    ) -> Result<SpendReceipt, OrbitGuardError> {
        let mut config = Self::read_config(&env)?;
        if config.frozen {
            return Err(OrbitGuardError::VaultFrozen);
        }
        if amount <= 0 {
            return Err(OrbitGuardError::InvalidAmount);
        }

        agent.require_auth();

        let policy: AgentPolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Policy(agent.clone()))
            .ok_or(OrbitGuardError::PolicyNotFound)?;

        let now = env.ledger().sequence();
        Self::validate_policy(&policy, &recipient, amount, now)?;

        let mut spend = Self::read_spend_state(&env, &agent, now);
        if Self::window_elapsed(now, spend.window_start_ledger, policy.window_ledgers) {
            spend.window_start_ledger = now;
            spend.spent_in_window = 0;
        }

        let new_window_spent = spend
            .spent_in_window
            .checked_add(amount)
            .ok_or(OrbitGuardError::ExceedsWindowLimit)?;
        if new_window_spent > policy.window_limit {
            return Err(OrbitGuardError::ExceedsWindowLimit);
        }

        let client = token::Client::new(&env, &config.token);
        let contract_addr = env.current_contract_address();
        let current_balance = client.balance(&contract_addr);
        if current_balance < amount {
            return Err(OrbitGuardError::InsufficientVaultBalance);
        }

        // Persist updated state before performing the external SAC transfer.
        spend.spent_in_window = new_window_spent;
        spend.total_spent = spend.total_spent.saturating_add(amount);
        spend.tx_count = spend.tx_count.saturating_add(1);
        spend.last_spend_ledger = now;
        env.storage()
            .persistent()
            .set(&DataKey::Spend(agent.clone()), &spend);

        config.total_spent = config.total_spent.saturating_add(amount);
        config.tx_count = config.tx_count.saturating_add(1);
        env.storage().instance().set(&DataKey::Config, &config);

        client.transfer(&contract_addr, &recipient, &amount);
        let balance_after = client.balance(&contract_addr);
        let remaining = policy.window_limit - new_window_spent;

        env.events().publish(
            (symbol_short!("spend"), agent.clone(), recipient.clone()),
            (amount, memo, now, remaining),
        );

        Ok(SpendReceipt {
            agent,
            recipient,
            amount,
            ledger: now,
            window_spent: new_window_spent,
            window_remaining: remaining,
            vault_balance_after: balance_after,
        })
    }

    /// Emergency circuit breaker controlled exclusively by the vault owner.
    pub fn set_emergency_freeze(env: Env, frozen: bool) -> Result<VaultConfig, OrbitGuardError> {
        let mut config = Self::read_config(&env)?;
        config.owner.require_auth();
        config.frozen = frozen;
        env.storage().instance().set(&DataKey::Config, &config);

        env.events().publish(
            (symbol_short!("vault"), symbol_short!("freeze")),
            (frozen, env.ledger().sequence()),
        );
        Ok(config)
    }

    /// Owner withdraws SAC funds back out of the vault.
    pub fn withdraw_owner(env: Env, amount: i128) -> Result<i128, OrbitGuardError> {
        if amount <= 0 {
            return Err(OrbitGuardError::InvalidAmount);
        }
        let config = Self::read_config(&env)?;
        config.owner.require_auth();

        let client = token::Client::new(&env, &config.token);
        let contract_addr = env.current_contract_address();
        if client.balance(&contract_addr) < amount {
            return Err(OrbitGuardError::InsufficientVaultBalance);
        }

        client.transfer(&contract_addr, &config.owner, &amount);
        let balance_after = client.balance(&contract_addr);

        env.events().publish(
            (symbol_short!("vault"), symbol_short!("withdraw"), config.owner),
            (amount, balance_after, env.ledger().sequence()),
        );
        Ok(balance_after)
    }

    /// Read-only vault state + live SAC balance + current ledger sequence.
    pub fn get_vault_state(env: Env) -> Result<VaultSnapshot, OrbitGuardError> {
        let config = Self::read_config(&env)?;
        let client = token::Client::new(&env, &config.token);
        let balance = client.balance(&env.current_contract_address());
        let agents: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::Agents)
            .unwrap_or_else(|| Vec::new(&env));
        Ok(VaultSnapshot {
            config,
            balance,
            current_ledger: env.ledger().sequence(),
            agent_count: agents.len(),
        })
    }

    pub fn get_agent_policy(env: Env, agent: Address) -> Option<AgentPolicy> {
        env.storage().persistent().get(&DataKey::Policy(agent))
    }

    pub fn get_agent_spend_state(env: Env, agent: Address) -> SpendState {
        let now = env.ledger().sequence();
        Self::read_spend_state(&env, &agent, now)
    }

    pub fn list_agents(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::Agents)
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Read-only deterministic policy check returning remaining window quota after the proposed spend.
    pub fn preview_spend(
        env: Env,
        agent: Address,
        recipient: Address,
        amount: i128,
    ) -> Result<i128, OrbitGuardError> {
        let config = Self::read_config(&env)?;
        if config.frozen {
            return Err(OrbitGuardError::VaultFrozen);
        }
        if amount <= 0 {
            return Err(OrbitGuardError::InvalidAmount);
        }

        let policy: AgentPolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Policy(agent.clone()))
            .ok_or(OrbitGuardError::PolicyNotFound)?;

        let now = env.ledger().sequence();
        Self::validate_policy(&policy, &recipient, amount, now)?;

        let spend = Self::read_spend_state(&env, &agent, now);
        let effective_spent =
            if Self::window_elapsed(now, spend.window_start_ledger, policy.window_ledgers) {
                0
            } else {
                spend.spent_in_window
            };

        let next_spent = effective_spent
            .checked_add(amount)
            .ok_or(OrbitGuardError::ExceedsWindowLimit)?;
        if next_spent > policy.window_limit {
            return Err(OrbitGuardError::ExceedsWindowLimit);
        }

        let client = token::Client::new(&env, &config.token);
        if client.balance(&env.current_contract_address()) < amount {
            return Err(OrbitGuardError::InsufficientVaultBalance);
        }

        Ok(policy.window_limit - next_spent)
    }

    fn read_config(env: &Env) -> Result<VaultConfig, OrbitGuardError> {
        env.storage()
            .instance()
            .get(&DataKey::Config)
            .ok_or(OrbitGuardError::NotInitialized)
    }

    fn read_spend_state(env: &Env, agent: &Address, now: u32) -> SpendState {
        env.storage()
            .persistent()
            .get(&DataKey::Spend(agent.clone()))
            .unwrap_or(SpendState {
                window_start_ledger: now,
                spent_in_window: 0,
                total_spent: 0,
                tx_count: 0,
                last_spend_ledger: 0,
            })
    }

    fn validate_policy(
        policy: &AgentPolicy,
        recipient: &Address,
        amount: i128,
        now: u32,
    ) -> Result<(), OrbitGuardError> {
        if !policy.active {
            return Err(OrbitGuardError::PolicyInactive);
        }
        if now > policy.expires_at_ledger {
            return Err(OrbitGuardError::PolicyExpired);
        }
        if amount > policy.max_per_tx {
            return Err(OrbitGuardError::ExceedsPerTxLimit);
        }
        if !Self::contains_address(&policy.recipient_allowlist, recipient) {
            return Err(OrbitGuardError::RecipientNotAllowed);
        }
        Ok(())
    }

    fn window_elapsed(now: u32, window_start: u32, window_ledgers: u32) -> bool {
        now.saturating_sub(window_start) >= window_ledgers
    }

    fn contains_address(list: &Vec<Address>, target: &Address) -> bool {
        for item in list.iter() {
            if &item == target {
                return true;
            }
        }
        false
    }
}

#[cfg(test)]
mod test;
