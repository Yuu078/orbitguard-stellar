# AGENTS.md — OrbitGuard Agent-to-Contract & Verification Spec

This repository follows the **Stellar Hacks: Full Orbit** agent readiness convention (`AGENTS.md`) so autonomous agents and hackathon judges can inspect, test, and integrate **OrbitGuard** on Stellar Soroban Testnet.

## 1. Repository & Contract Interface

- **Contract Crate:** `contracts/orbit_guard/src/lib.rs` (`soroban-sdk = "30.0.0"`, target `wasm32v1-none`)
- **Network:** Stellar Testnet (`https://soroban-testnet.stellar.org`, passphrase `Test SDF Network ; September 2015`)
- **Deployed Contract ID:** `CDC2TFZIWVS4YWT7YD76PT2WFN4OYPBAEKNN6BXPJWYOLAYP22DHPWOS`
- **Uploaded WASM Hash:** `1ad38489e0eb61f97bff9cbd94ed9fa1392a51472acd7ea5fa42a01f3bdff534`
- **Native XLM SAC ID (Testnet):** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- **Deployment Manifest:** `TESTNET_DEPLOYMENT_PROOF.json` (contains deployed `contractId`, `wasmHash`, native XLM SAC `xlmSacId`, and verifiable Testnet transaction hashes — zero secrets).

### Soroban Contract Entrypoints

| Method | Auth Required | Purpose |
| :--- | :--- | :--- |
| `init_vault(owner, token)` | `owner.require_auth()` | Initializes treasury owner and SAC token contract (native XLM SAC). |
| `deposit(from, amount)` | `from.require_auth()` | Transfers SAC tokens into the OrbitGuard vault contract. |
| `upsert_agent_policy(agent, label, max_per_tx, window_limit, window_ledgers, recipient_allowlist, expires_at_ledger, active)` | `owner.require_auth()` | Registers/updates per-TX cap, rolling window quota, recipient allowlist, and expiry ledger for an agent session key. |
| `execute_guarded_spend(agent, recipient, amount, memo)` | `agent.require_auth()` | Enforces freeze flag, active/expiry status, `amount <= max_per_tx`, allowlist membership, rolling window cap, and executes the SAC transfer. |
| `set_emergency_freeze(frozen)` | `owner.require_auth()` | Halts or resumes all agent spending immediately. |
| `withdraw_owner(amount)` | `owner.require_auth()` | Returns SAC funds from the vault back to `owner`. |
| `get_vault_state()` | Read-only | Returns `VaultConfig`, current SAC balance (stroops), current ledger, and `agent_count`. |
| `get_agent_policy(agent)` | Read-only | Returns `Option<AgentPolicy>` for an agent address. |
| `get_agent_spend_state(agent)` | Read-only | Returns rolling window start ledger, window spend, lifetime spend, and tx count. |
| `list_agents()` | Read-only | Returns `Vec<Address>` of registered agent keys. |
| `preview_spend(agent, recipient, amount)` | Read-only | Simulates deterministic policy checks (`Ok(remaining_quota)` or `OrbitGuardError` `#1..#13`). |

### Deterministic Error Codes (`OrbitGuardError`)

`1` `AlreadyInitialized` · `2` `NotInitialized` · `3` `InvalidAmount` · `4` `InvalidWindow` · `5` `InvalidAllowlist` · `6` `VaultFrozen` · `7` `PolicyNotFound` · `8` `PolicyInactive` · `9` `PolicyExpired` · `10` `RecipientNotAllowed` · `11` `ExceedsPerTxLimit` · `12` `ExceedsWindowLimit` · `13` `InsufficientVaultBalance`

---

## 2. Commands for Judges & Agents

```bash
# 1. Run Soroban unit tests (inside Linux/WSL2 with wasm32v1-none target)
cargo test --manifest-path contracts/orbit_guard/Cargo.toml

# 2. Build optimized WASM contract
stellar contract build

# 3. Start local web workbench
cd web
npm install
npm run dev

# 4. Production build verification
npm run build
```

## 3. Agent Safety Rules

1. Never store or print Stellar secret keys (`S...`) inside committed files, logs, or frontend bundles. Use `.env.local` for CLI deployments or the browser **1-Click Ephemeral Testnet Sandbox** for judge testing.
2. Always call `preview_spend` via Soroban RPC `simulateTransaction` before submitting `execute_guarded_spend` so policy rejections fail fast without wasting fee budget.
