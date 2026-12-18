# OrbitGuard — Delegated AI-Agent Treasury & Policy Guard on Stellar Soroban

**OrbitGuard** is a non-custodial **Soroban Smart-Account Treasury Vault & Deterministic Spending Policy Guard** built for **Stellar Hacks: Full Orbit** (`https://dorahacks.io/hackathon/stellar-full-orbit`).

Instead of handing an autonomous AI agent (or x402 / MCP payment runner) an unrestricted Stellar secret key, treasury owners fund an **OrbitGuard** contract vault holding Stellar Asset Contract (**SAC**) tokens (native XLM SAC on Testnet) and bind each agent session key to strict on-chain rules enforced before any token transfer executes.

- **Live Web Workbench:** https://orbitguard-stellar.pages.dev
- **Repository:** https://github.com/Yuu078/orbitguard-stellar
- **Network:** Stellar Soroban Testnet (`https://soroban-testnet.stellar.org`)
- **Live Contract ID:** [`CDC2TFZIWVS4YWT7YD76PT2WFN4OYPBAEKNN6BXPJWYOLAYP22DHPWOS`](https://stellar.expert/explorer/testnet/contract/CDC2TFZIWVS4YWT7YD76PT2WFN4OYPBAEKNN6BXPJWYOLAYP22DHPWOS)
- **Native XLM SAC (Testnet):** [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC)
- **WASM SHA-256 Hash:** `1ad38489e0eb61f97bff9cbd94ed9fa1392a51472acd7ea5fa42a01f3bdff534`

---

## Why OrbitGuard (Market Fit & Architecture)

Autonomous agents need to pay for RPC queries, APIs, inference, and micro-services without human approval on every HTTP 402 / MCP tool call — yet giving an LLM raw signing authority over a treasury exposes the entire balance to prompt injection, infinite retry loops, or rogue recipients.

OrbitGuard solves this at the **Soroban smart contract layer**:

1. **Per-Transaction Cap (`max_per_tx`):** Deterministically rejects (`OrbitGuardError #11 — ExceedsPerTxLimit`) any spend request above the configured stroop ceiling.
2. **Rolling Ledger Window Quota (`window_limit` + `window_ledgers`):** Tracks cumulative spend inside a sliding ledger epoch (e.g., `12 XLM` per `720` ledgers) and automatically resets when the window elapses (`OrbitGuardError #12 — ExceedsWindowLimit`).
3. **Explicit Recipient Allowlist (`recipient_allowlist`):** Rejects transfers to any non-allowlisted Stellar address (`OrbitGuardError #10 — RecipientNotAllowed`).
4. **Session Key Expiry (`expires_at_ledger`) & Active Toggle:** Prevents stale agent credentials from spending past their lease (`#8` / `#9`).
5. **Owner Emergency Circuit Breaker (`set_emergency_freeze`):** Single owner transaction immediately halts all agent disbursements (`OrbitGuardError #6 — VaultFrozen`) while preserving owner `withdraw_owner`.
6. **Pre-Flight RPC Guard (`preview_spend`):** Agents and MCP servers simulate transactions first via Soroban RPC so violations fail fast before wasting fees.

### Workbench Features (`web/`)

- **Live Soroban Testnet Telemetry:** Reads live SAC vault balance, latest ledger, cumulative spend, registered agent policies, and rolling window remaining directly from `https://soroban-testnet.stellar.org`.
- **Interactive Policy Simulator:** 1-click presets (`2.5 XLM Valid Spend`, `9.0 XLM Over Cap`, `Untrusted Recipient`) invoke real Soroban RPC simulations against the deployed contract.
- **Dual Execution Mode for Judges:**
  - **Freighter Wallet** integration (`@stellar/freighter-api`) for owner/agent signing.
  - **1-Click Ephemeral Testnet Sandbox:** Generates temporary Friendbot-funded Testnet keypairs right in the browser, deploys/initializes a fresh OrbitGuard vault state, funds it with XLM SAC, settles a real guarded spend on-chain, and verifies live RPC rejection on an over-limit `9.0 XLM` attempt — zero browser extensions required.
- **MCP Policy & CLI Configurator:** Generates ready-to-use MCP tool server JSON (`@orbitguard/stellar-mcp-adapter` profile) and `stellar contract invoke` CLI commands locked to the active contract and caps.

---

## Verified Soroban Testnet Deployment Proof

All transactions below settled on **Stellar Testnet** (`Protocol 30`, ledgers `6311281`–`6311289`) and are indexed on **Stellar Expert**:

| Step | Action | Ledger | Status | Transaction Hash |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Deploy OrbitGuard Contract | `6311281` | `SUCCESS` | [`f1605f522d899b76f51841f5e23192af100046c4da1215b5457209519e6bc8e3`](https://stellar.expert/explorer/testnet/tx/f1605f522d899b76f51841f5e23192af100046c4da1215b5457209519e6bc8e3) |
| 2 | `init_vault` (owner + native XLM SAC) | `6311283` | `SUCCESS` | [`21314880791be7239972a10bf5cebc72bb48c5331993dc704985b1405b1cea5d`](https://stellar.expert/explorer/testnet/tx/21314880791be7239972a10bf5cebc72bb48c5331993dc704985b1405b1cea5d) |
| 3 | `deposit` (`25.0 XLM` SAC into vault) | `6311285` | `SUCCESS` | [`26132820aaaa847e85d2fb107ade53dabcd0dd80d06ff4fc9eeb35f5c106bccc`](https://stellar.expert/explorer/testnet/tx/26132820aaaa847e85d2fb107ade53dabcd0dd80d06ff4fc9eeb35f5c106bccc) |
| 4 | `upsert_agent_policy` (`5 XLM/tx`, `12 XLM/720 ledgers`) | `6311287` | `SUCCESS` | [`961b8e1ad1baf083ddbf42d654cba1bd803e7edc412f6a8b61773d7879540e9e`](https://stellar.expert/explorer/testnet/tx/961b8e1ad1baf083ddbf42d654cba1bd803e7edc412f6a8b61773d7879540e9e) |
| 5 | `execute_guarded_spend` (`2.5 XLM` valid agent spend) | `6311289` | `SUCCESS` | [`a430fa6e3d241594de66bff6fe6158afd342fc812520f5911a4b5c43102cee6c`](https://stellar.expert/explorer/testnet/tx/a430fa6e3d241594de66bff6fe6158afd342fc812520f5911a4b5c43102cee6c) |

- **Post-Spend Vault SAC Balance:** `22.5000000 XLM` (`225,000,000` stroops)
- **Over-Limit Simulation Check (`9.0 XLM` via `preview_spend`):** Deterministically rejected with `Error(Contract, #11)` (`ExceedsPerTxLimit`).
- **Full JSON Proof:** See [`TESTNET_DEPLOYMENT_PROOF.json`](./TESTNET_DEPLOYMENT_PROOF.json).

---

## Reproducing Locally

### Prerequisites

- Rust `1.100+` with `wasm32v1-none` target (`rustup target add wasm32v1-none`)
- Stellar CLI `30.x` (`stellar --version`)
- Node.js `20+` and `npm`

### 1. Run Smart Contract Unit Tests (`6/6` Passing)

```bash
cargo test --manifest-path contracts/orbit_guard/Cargo.toml
```

Covers valid guarded SAC spend & state updates, `ExceedsPerTxLimit`, `ExceedsWindowLimit` + automatic window rollover reset, `RecipientNotAllowed`, `PolicyExpired` + `VaultFrozen` circuit breaker, and `withdraw_owner`.

### 2. Build Optimized Soroban WASM

```bash
stellar contract build --manifest-path contracts/orbit_guard/Cargo.toml
```

### 3. Run the Web Workbench

```bash
cd web
npm install
npm run dev
```

For production verification:

```bash
cd web
npm run build
```

See [`.env.example`](./.env.example) for environment configuration and [`AGENTS.md`](./AGENTS.md) for the complete machine-readable contract entrypoint & safety specification.

---

## License

[MIT](./LICENSE)
