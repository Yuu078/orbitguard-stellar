# Stellar Hacks: Full Orbit — Verified Hackathon Rules & Rubric Alignment

- **Event URL:** https://dorahacks.io/hackathon/stellar-full-orbit
- **Organizer:** Stellar Development Foundation (`DoraHacks`)
- **Status as of `2026-12-18`:** Open for BUIDL submissions (`Dec 14, 2026 – Dec 29, 2026`)
- **Deadline:** `2026-12-29 12:00 UTC` (`19:00 WIB`; DoraHacks displays regional/platform cutoff `12:00 / 20:00 UTC`, follow the live countdown on the official DoraHacks page)
- **Prize Pool:** `$10,000 USD` (paid in `XLM`) across Top 10 winners (`$3,000` / `$2,000` / `$1,250` / `$1,000` / `$750` / `5x $400`)

---

## Core Focus & Judging Rubric (`100` Points)

Stellar Hacks: Full Orbit celebrates 2026 Stellar & Soroban shipments (Protocol 29/30 upgrades, smart-account delegation, native SAC assets, cross-chain rails, and **AI agent wallets / x402 / MPP**):

1. **Working Product (`30` pts):** Must build, run, and execute real interactions against Stellar Testnet or Mainnet (`Contract ID` + verifiable `Transaction Hash`).
2. **Innovation (`25` pts):** Novel smart-account delegation, agentic payment guardrails, and protocol composition.
3. **Market Fit (`25` pts):** Clear real-world problem (preventing runaway AI agent treasury drains while enabling autonomous x402/MPP micro-payments).
4. **Code Quality (`20` pts):** Clean modular Rust/Soroban code with deterministic unit tests + clear TypeScript UI + reproducible `README.md` and `AGENTS.md`.

---

## Mandatory & Recommended BUIDL Deliverables

1. **Public Open-Source Repository (`GitHub`):** Full source code (MIT licensed).
2. **`README.md` + `AGENTS.md`:** Explicit setup/build/test commands, environment variables template (`.env.example`, zero secrets), deployed `Contract ID`, and agent-to-contract integration spec in `AGENTS.md`.
3. **Verifiable On-Chain Proof:** Soroban Testnet `Contract ID` (`C...`), native XLM SAC integration, and real transaction hashes (`init_vault`, `deposit`, `upsert_agent_policy`, `execute_guarded_spend`).
4. **Demo Video (Optional, Strongly Recommended):** `1920x1080` `60fps` walkthrough demonstrating real Testnet RPC telemetry, valid agent spend, and deterministic on-chain policy rejection.

---

## Superteam Earn Reserve Note (Tracked Separately)
Per `ACTIVE_BUILDER_TARGETS.md` and `MASTER_MONETIZATION_TRACKER.md`:
- `OOBE Protocol: Build an Autonomous Capital Agent on Solana` (`$500 USDC`, deadline `2026-12-24`, Superteam Earn) remains open, and `MultiHopper` campaign window ended `2026-11-30` (both projects remain strictly **FROZEN / READ-ONLY** in `MASTER_MONETIZATION_TRACKER.md`).
