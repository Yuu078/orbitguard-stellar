# DoraHacks BUIDL Submission Ready — OrbitGuard (`Stellar Hacks: Full Orbit`)

- **Hackathon:** Stellar Hacks: Full Orbit (`https://dorahacks.io/hackathon/stellar-full-orbit`)
- **Deadline:** `2026-12-29 12:00 UTC` (`19:00 WIB`; check live DoraHacks portal countdown)
- **BUIDL Title:** `OrbitGuard`
- **Short Tagline (<= 100 chars):** `Soroban treasury vault & deterministic policy guardrails for autonomous AI agents on Stellar.`

---

## URLs & Verification Fields

- **Live Web App URL:** `https://orbitguard-stellar.pages.dev`
- **GitHub Repository URL:** `https://github.com/Yuu078/orbitguard-stellar`
- **Demo Video File (1080p 60fps MP4):** `06_OrbitGuard_Stellar_1080p60.mp4` (in `UPLOAD_SEKARANG_2026_12_18`)
- **Deployed Network:** `Stellar Testnet` (`Protocol 30`)
- **Deployed Contract ID:** `CDC2TFZIWVS4YWT7YD76PT2WFN4OYPBAEKNN6BXPJWYOLAYP22DHPWOS`
- **Explorer Link:** `https://stellar.expert/explorer/testnet/contract/CDC2TFZIWVS4YWT7YD76PT2WFN4OYPBAEKNN6BXPJWYOLAYP22DHPWOS`
- **Native XLM SAC Contract ID:** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`

---

## Description (Ready to Paste into DoraHacks BUIDL Editor)

### What It Does
**OrbitGuard** is a non-custodial **Soroban Smart-Account Treasury Vault & Deterministic Spending Policy Guard** built for autonomous AI agents (x402 pay-per-call clients, MCP tool runners, and automated service buyers) on **Stellar**.

Instead of giving an AI agent a raw private key with unlimited access to a treasury wallet, owners fund an OrbitGuard contract vault with Stellar Asset Contract (SAC) tokens (native XLM SAC on Testnet) and bind each agent session key to strict on-chain constraints:
1. **Per-Transaction Spend Cap (`max_per_tx`)** — blocks single-call overspending (`Error(Contract, #11)`).
2. **Rolling Ledger Window Limit (`window_limit` + `window_ledgers`)** — caps total velocity across N ledgers and automatically resets when the window expires (`Error(Contract, #12)`).
3. **Recipient Allowlist (`recipient_allowlist`)** — stops prompt-injected transfers to unauthorized wallets (`Error(Contract, #10)`).
4. **Session Expiry (`expires_at_ledger`) & Active Flag** — expires leased agent credentials automatically (`#8` / `#9`).
5. **Owner Emergency Circuit Breaker (`set_emergency_freeze`)** — freezes all agent outflows immediately (`#6`) while preserving `withdraw_owner`.
6. **Zero-Waste Simulation (`preview_spend`)** — lets MCP servers verify policy compliance against Soroban RPC before submitting transactions.

### How Judges Can Test Live in 30 Seconds
1. Open `https://orbitguard-stellar.pages.dev` — live Testnet vault balance (`22.5 XLM`), ledger height, cumulative guarded spend, and active policy quotas load directly from `https://soroban-testnet.stellar.org`.
2. Click **`Preset: 2.5 XLM Valid Spend`** -> returns real RPC `ALLOWED` simulation with remaining rolling quota (`7.0 XLM`).
3. Click **`Preset: 9.0 XLM Over Cap`** or **`Preset: Untrusted Recipient`** -> deterministically fails on-chain simulation with `OrbitGuardError #11 (ExceedsPerTxLimit)` or `#10 (RecipientNotAllowed)`.
4. Click **`Run Ephemeral Testnet Sandbox`** (or connect **Freighter**) to create temporary Friendbot-funded Testnet keys in your browser, settle a real `deposit` + `upsert_agent_policy` + `execute_guarded_spend` transaction pair on-chain against the OrbitGuard WASM (`1ad38489e0eb61f97bff9cbd94ed9fa1392a51472acd7ea5fa42a01f3bdff534`), and verify a real `9.0 XLM` rejection without installing extensions.

### Verified Stellar Testnet Transactions
- **Deploy Contract:** `f1605f522d899b76f51841f5e23192af100046c4da1215b5457209519e6bc8e3` (Ledger `6311281`)
- **`init_vault`:** `21314880791be7239972a10bf5cebc72bb48c5331993dc704985b1405b1cea5d` (Ledger `6311283`)
- **`deposit` (25.0 XLM SAC):** `26132820aaaa847e85d2fb107ade53dabcd0dd80d06ff4fc9eeb35f5c106bccc` (Ledger `6311285`)
- **`upsert_agent_policy`:** `961b8e1ad1baf083ddbf42d654cba1bd803e7edc412f6a8b61773d7879540e9e` (Ledger `6311287`)
- **`execute_guarded_spend` (2.5 XLM SAC):** `a430fa6e3d241594de66bff6fe6158afd342fc812520f5911a4b5c43102cee6c` (Ledger `6311289`)

### Tech Stack Tags
`Stellar`, `Soroban`, `Rust`, `SAC`, `AI Agents`, `MCP`, `x402`, `React`, `TypeScript`, `Vite`, `@stellar/stellar-sdk`, `Freighter`
