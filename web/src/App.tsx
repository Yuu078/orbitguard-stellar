import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getNetworkDetails, isAllowed, requestAccess, signTransaction } from "@stellar/freighter-api";
import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import deployment from "./deployment.json";
import {
  AgentPolicyView,
  LiveTxRecord,
  PreviewResult,
  VaultStateView,
  fetchVaultAndPolicies,
  runEphemeralSandbox,
  runWithFreighter,
  shortAddr,
  simulatePreviewSpend,
  stroopsToXlm,
  xlmToStroops,
} from "./soroban";

const UNTRUSTED_RECIPIENT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

interface SandboxKeys {
  ownerPublic: string;
  agentPublic: string;
  recipientPublic: string;
}

function pctOf(part: bigint, total: bigint): number {
  if (total <= 0n) return 0;
  const scaled = Number((part * 1000n) / total) / 10;
  return Math.max(0, Math.min(100, scaled));
}

export default function App() {
  const [activeContractId, setActiveContractId] = useState<string>(deployment.contractId);
  const [vault, setVault] = useState<VaultStateView | null>(null);
  const [policies, setPolicies] = useState<AgentPolicyView[]>([]);
  const [rpcLoading, setRpcLoading] = useState<boolean>(true);
  const [rpcError, setRpcError] = useState<string>("");

  const [simAgent, setSimAgent] = useState<string>(deployment.agentPublic);
  const [simRecipient, setSimRecipient] = useState<string>(deployment.recipientPublic);
  const [simAmountXlm, setSimAmountXlm] = useState<string>("2.5");
  const [simMemo, setSimMemo] = useState<string>("x402-rpc-invoice");
  const [activePreset, setActivePreset] = useState<"valid" | "overcap" | "unlisted" | "custom">("valid");
  const [simBusy, setSimBusy] = useState<boolean>(false);
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);

  const [walletAddr, setWalletAddr] = useState<string>("");
  const [walletNetwork, setWalletNetwork] = useState<string>("");
  const [walletStatus, setWalletStatus] = useState<string>("");
  const [walletBusy, setWalletBusy] = useState<boolean>(false);

  const [sandboxBusy, setSandboxBusy] = useState<boolean>(false);
  const [sandboxLogs, setSandboxLogs] = useState<string[]>([]);
  const [sandboxKeys, setSandboxKeys] = useState<SandboxKeys | null>(null);
  const [sandboxBlocked, setSandboxBlocked] = useState<PreviewResult | null>(null);
  const terminalRef = useRef<HTMLDivElement | null>(null);

  const [txHistory, setTxHistory] = useState<LiveTxRecord[]>(
    (deployment.txs as LiveTxRecord[]) ?? []
  );

  const [mcpMaxTx, setMcpMaxTx] = useState<string>("5.0");
  const [mcpWindowLimit, setMcpWindowLimit] = useState<string>("12.0");
  const [mcpWindowLedgers, setMcpWindowLedgers] = useState<string>("720");
  const [mcpCopied, setMcpCopied] = useState<string>("");

  const loadContractState = useCallback(async (contractId: string, readerHint?: string) => {
    if (!contractId || contractId === "PENDING_DEPLOYMENT") {
      setRpcLoading(false);
      setRpcError("Contract ID is not yet populated in deployment manifest.");
      return;
    }
    setRpcLoading(true);
    setRpcError("");
    try {
      const res = await fetchVaultAndPolicies(contractId, readerHint);
      setVault(res.vault);
      setPolicies(res.policies);
      if (res.policies.length > 0) {
        setSimAgent((prev) => prev || res.policies[0].agent);
        if (res.policies[0].allowlist.length > 0) {
          setSimRecipient((prev) => prev || res.policies[0].allowlist[0]);
        }
      }
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : String(err));
    } finally {
      setRpcLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadContractState(activeContractId, deployment.ownerPublic);
  }, [activeContractId, loadContractState]);

  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }, [sandboxLogs]);

  const activePolicy = policies.find((p) => p.agent === simAgent) ?? policies[0];
  const allowlistedTarget =
    activePolicy && activePolicy.allowlist.length > 0
      ? activePolicy.allowlist[0]
      : deployment.recipientPublic;

  const handleSimulateSpend = async (
    overrideAmount?: string,
    overrideRecipient?: string,
    presetTag: "valid" | "overcap" | "unlisted" | "custom" = "custom"
  ) => {
    const amtText = overrideAmount ?? simAmountXlm;
    const recAddr = overrideRecipient ?? simRecipient;
    if (overrideAmount !== undefined) setSimAmountXlm(overrideAmount);
    if (overrideRecipient !== undefined) setSimRecipient(overrideRecipient);
    setActivePreset(presetTag);

    setSimBusy(true);
    try {
      const stroops = xlmToStroops(amtText);
      const res = await simulatePreviewSpend(
        activeContractId,
        simAgent.trim(),
        recAddr.trim(),
        stroops,
        vault?.owner || deployment.ownerPublic
      );
      setPreviewResult(res);
    } catch (err) {
      setPreviewResult({
        allowed: false,
        detail: err instanceof Error ? err.message : String(err),
        latencyMs: 0,
        requestedStroops: 0n,
        rawDiagnostic: err instanceof Error ? err.message : String(err),
        agent: simAgent.trim(),
        recipient: recAddr.trim(),
      });
    } finally {
      setSimBusy(false);
    }
  };

  const handleConnectFreighter = async () => {
    setWalletStatus("");
    try {
      const allowed = await isAllowed();
      if (allowed.error) {
        setWalletStatus(allowed.error.message || "Freighter extension not detected.");
        return;
      }
      const access = await requestAccess();
      if (access.error || !access.address) {
        setWalletStatus(access.error?.message || "Wallet connection rejected.");
        return;
      }
      setWalletAddr(access.address);
      const net = await getNetworkDetails();
      setWalletNetwork(net.network || "TESTNET");
      setWalletStatus(`Connected ${shortAddr(access.address)} on ${net.network || "TESTNET"}.`);
    } catch (err) {
      setWalletStatus(
        err instanceof Error ? err.message : "Install Freighter extension or launch 1-Click Ephemeral Sandbox."
      );
    }
  };

  const handleFreighterSpend = async () => {
    if (!walletAddr) return;
    setWalletBusy(true);
    setWalletStatus("");
    try {
      const stroops = xlmToStroops(simAmountXlm);
      const res = await runWithFreighter(
        walletAddr,
        activeContractId,
        "execute_guarded_spend",
        [
          new Address(walletAddr).toScVal(),
          new Address(simRecipient.trim()).toScVal(),
          nativeToScVal(stroops, { type: "i128" }),
          nativeToScVal(simMemo.trim() || "freighter-agent-spend", { type: "string" }),
        ],
        signTransaction
      );
      setTxHistory((prev) => [
        { label: `Freighter spend (${simAmountXlm} XLM)`, hash: res.hash, status: "SUCCESS", ledger: res.ledger },
        ...prev,
      ]);
      setWalletStatus(`Confirmed on ledger ${res.ledger ?? "testnet"} (${shortAddr(res.hash)}).`);
      await loadContractState(activeContractId, walletAddr);
    } catch (err) {
      setWalletStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setWalletBusy(false);
    }
  };

  const handleFreighterFreeze = async (freezeNext: boolean) => {
    if (!walletAddr) return;
    setWalletBusy(true);
    setWalletStatus("");
    try {
      const res = await runWithFreighter(
        walletAddr,
        activeContractId,
        "set_emergency_freeze",
        [nativeToScVal(freezeNext, { type: "bool" })],
        signTransaction
      );
      setTxHistory((prev) => [
        {
          label: freezeNext ? "Emergency Freeze Enabled" : "Emergency Freeze Cleared",
          hash: res.hash,
          status: "SUCCESS",
          ledger: res.ledger,
        },
        ...prev,
      ]);
      setWalletStatus(`Circuit breaker updated on ledger ${res.ledger ?? "testnet"}.`);
      await loadContractState(activeContractId, walletAddr);
    } catch (err) {
      setWalletStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setWalletBusy(false);
    }
  };

  const handleLaunchSandbox = async () => {
    setSandboxBusy(true);
    setSandboxLogs(["Initializing browser-local Testnet keypair generator..."]);
    setSandboxKeys(null);
    setSandboxBlocked(null);
    try {
      const result = await runEphemeralSandbox(
        (step) => setSandboxLogs((prev) => [...prev, step]),
        (keys) => setSandboxKeys(keys)
      );
      setActiveContractId(result.sandboxContractId);
      setSimAgent(result.agentPublic);
      setSimRecipient(result.recipientPublic);
      setSandboxBlocked(result.blockedSimulation);
      setTxHistory((prev) => [...result.txs.slice().reverse(), ...prev]);
      setSandboxLogs((prev) => [
        ...prev,
        `Ephemeral vault active: ${result.sandboxContractId}`,
        `Verified on-chain rejection for 9.0 XLM: ${result.blockedSimulation.detail}`,
      ]);
      await loadContractState(result.sandboxContractId, result.ownerPublic);
    } catch (err) {
      setSandboxLogs((prev) => [
        ...prev,
        `Sandbox notice: ${err instanceof Error ? err.message : String(err)}`,
      ]);
    } finally {
      setSandboxBusy(false);
    }
  };

  const handleResetPrimary = () => {
    setActiveContractId(deployment.contractId);
    setSimAgent(deployment.agentPublic);
    setSimRecipient(deployment.recipientPublic);
    setPreviewResult(null);
    setSandboxBlocked(null);
    setSandboxKeys(null);
    void loadContractState(deployment.contractId, deployment.ownerPublic);
  };

  const mcpConfigJson = useMemo(() => {
    let maxStroops = "50000000";
    let winStroops = "120000000";
    try {
      maxStroops = xlmToStroops(mcpMaxTx).toString();
    } catch {
      maxStroops = "50000000";
    }
    try {
      winStroops = xlmToStroops(mcpWindowLimit).toString();
    } catch {
      winStroops = "120000000";
    }
    return JSON.stringify(
      {
        mcpServers: {
          "orbitguard-stellar": {
            command: "npx",
            args: ["-y", "@orbitguard/stellar-mcp-adapter"],
            env: {
              STELLAR_RPC_URL: deployment.rpcUrl,
              STELLAR_NETWORK_PASSPHRASE: deployment.networkPassphrase,
              ORBITGUARD_CONTRACT_ID: activeContractId,
              ORBITGUARD_TOKEN_SAC: deployment.xlmSacId,
            },
          },
        },
        policyProfile: {
          agentKey: simAgent || deployment.agentPublic,
          maxPerTxStroops: maxStroops,
          windowLimitStroops: winStroops,
          windowLedgers: Number(mcpWindowLedgers) || 720,
          recipientAllowlist: [simRecipient || deployment.recipientPublic],
          enforcePreSimulationMethod: "preview_spend",
          executionMethod: "execute_guarded_spend",
        },
      },
      null,
      2
    );
  }, [activeContractId, mcpMaxTx, mcpWindowLimit, mcpWindowLedgers, simAgent, simRecipient]);

  const cliCommand = useMemo(() => {
    let stroops = "25000000";
    try {
      stroops = xlmToStroops(simAmountXlm).toString();
    } catch {
      stroops = "25000000";
    }
    return [
      "stellar contract invoke",
      `  --id ${activeContractId}`,
      "  --network testnet",
      `  --source-account ${shortAddr(simAgent || deployment.agentPublic, 8, 6)}`,
      "  -- preview_spend",
      `  --agent ${simAgent || deployment.agentPublic}`,
      `  --recipient ${simRecipient || deployment.recipientPublic}`,
      `  --amount ${stroops}`,
    ].join(" \\\n");
  }, [activeContractId, simAgent, simRecipient, simAmountXlm]);

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMcpCopied(label);
      setTimeout(() => setMcpCopied(""), 2200);
    } catch {
      setMcpCopied(label);
      setTimeout(() => setMcpCopied(""), 2200);
    }
  };

  // Rolling window gauge metrics for primary policy
  const windowLimitStroops = activePolicy ? activePolicy.windowLimitStroops : 120_000_000n;
  const spentInWindowStroops = activePolicy ? activePolicy.spentInWindowStroops : 25_000_000n;
  const remainingWindowStroops =
    windowLimitStroops > spentInWindowStroops ? windowLimitStroops - spentInWindowStroops : 0n;
  const maxPerTxStroops = activePolicy ? activePolicy.maxPerTxStroops : 50_000_000n;
  const windowLedgers = activePolicy ? activePolicy.windowLedgers : 720;

  const usedPct = pctOf(spentInWindowStroops, windowLimitStroops);
  const projectedDeltaPct =
    previewResult?.allowed && previewResult.requestedStroops > 0n
      ? Math.min(100 - usedPct, pctOf(previewResult.requestedStroops, windowLimitStroops))
      : 0;

  const logsJoined = sandboxLogs.join("\n").toLowerCase();
  const stepStates = {
    keypairs: Boolean(sandboxKeys) || logsJoined.includes("keypair"),
    friendbot: logsJoined.includes("http 200") || logsJoined.includes("deploying"),
    deploy: logsJoined.includes("init_vault") || logsJoined.includes("depositing"),
    initDeposit: logsJoined.includes("registering agent") || logsJoined.includes("executing"),
    spendReject: Boolean(sandboxBlocked) || logsJoined.includes("verified on-chain rejection"),
  };

  return (
    <>
      <a className="skip-link" href="#main-workbench">
        Skip to workbench
      </a>

      <div className="shell">
        <header className="topbar">
          <div className="brand">
            <img className="brand-mark" src="/favicon.svg" alt="OrbitGuard mark" width={34} height={34} />
            <div>
              <h1 className="brand-title">OrbitGuard</h1>
              <p className="brand-sub">
                Delegated AI-Agent Treasury Guardrail Console on Stellar Soroban
              </p>
            </div>
          </div>

          <div className="topbar-actions">
            <span className={`live-badge ${vault?.frozen ? "danger" : ""}`}>
              <span className="live-dot" aria-hidden="true" />
              {vault
                ? vault.frozen
                  ? "CIRCUIT BREAKER: FROZEN"
                  : "LIVE ON SOROBAN TESTNET · PROTOCOL 30"
                : "SYNCING TESTNET RPC"}
            </span>
            <a
              className="contract-chip"
              href={`${deployment.explorerBase}/contract/${activeContractId}`}
              target="_blank"
              rel="noreferrer"
              title={activeContractId}
            >
              Contract: {shortAddr(activeContractId, 6, 6)}
            </a>
            {activeContractId !== deployment.contractId && (
              <button type="button" className="btn" onClick={handleResetPrimary}>
                Primary Contract
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => void loadContractState(activeContractId, vault?.owner || deployment.ownerPublic)}
              disabled={rpcLoading}
            >
              {rpcLoading ? "Syncing..." : "Refresh RPC"}
            </button>
            <button type="button" className="btn btn-cyan" onClick={() => void handleConnectFreighter()}>
              {walletAddr ? `Freighter: ${shortAddr(walletAddr)}` : "Connect Freighter"}
            </button>
          </div>
        </header>

        <main id="main-workbench">
          {/* 4-Card Telemetry Strip with Visual Quota Progress Bar */}
          <section className="telemetry-grid" aria-label="Live Soroban Testnet Telemetry">
            <div className="metric-card">
              <div className="metric-head">
                <span className="metric-label">Vault SAC Balance</span>
                <span className="metric-tag">XLM SAC</span>
              </div>
              <div className="metric-value" data-testid="vault-balance">
                {vault ? `${stroopsToXlm(vault.balanceStroops)} XLM` : "—"}
              </div>
              <div className="metric-sub mono">
                SAC {shortAddr(vault?.token || deployment.xlmSacId, 6, 6)} · {vault ? `${stroopsToXlm(vault.totalSpentStroops)} XLM spent` : "Waiting RPC"}
              </div>
            </div>

            <div className="metric-card">
              <div className="metric-head">
                <span className="metric-label">Rolling {windowLedgers}-Ledger Window</span>
                <span className="metric-tag">Per-Tx Cap: {stroopsToXlm(maxPerTxStroops)} XLM</span>
              </div>
              <div className="quota-track" aria-label="Rolling ledger window quota bar">
                <div className="quota-fill-amber" style={{ width: `${usedPct}%` }} />
                {projectedDeltaPct > 0 && (
                  <div className="quota-fill-emerald" style={{ width: `${projectedDeltaPct}%` }} />
                )}
              </div>
              <div className="metric-sub mono" data-testid="window-summary">
                {stroopsToXlm(spentInWindowStroops)} / {stroopsToXlm(windowLimitStroops)} XLM Used —{" "}
                {stroopsToXlm(remainingWindowStroops)} XLM Remaining
              </div>
            </div>

            <div className="metric-card">
              <div className="metric-head">
                <span className="metric-label">Testnet Ledger</span>
                <span className="metric-tag">
                  {vault ? `${vault.txCount.toString()} Settled Agent TX` : "RPC Sync"}
                </span>
              </div>
              <div className="metric-value">
                {vault ? vault.currentLedger.toLocaleString() : "—"}
              </div>
              <div className="metric-sub mono">
                Owner {shortAddr(vault?.owner || deployment.ownerPublic, 6, 6)} · Policy Expiry{" "}
                {activePolicy ? activePolicy.expiresAtLedger.toLocaleString() : "—"}
              </div>
            </div>

            <div className="metric-card">
              <div className="metric-head">
                <span className="metric-label">Circuit Breaker</span>
                <span className={`metric-tag ${vault?.frozen ? "danger" : "ok"}`}>
                  {vault?.frozen ? "FROZEN" : "ACTIVE (UNFROZEN)"}
                </span>
              </div>
              <div className="metric-value">
                {vault ? `${vault.agentCount} Active Policy` : "—"}
              </div>
              <div className="metric-sub mono">
                Guardrails: MaxPerTx · Window · Allowlist · Expiry
              </div>
            </div>
          </section>

          {rpcError && (
            <div className="notice-bar" role="alert" style={{ marginBottom: 14 }}>
              Soroban RPC notice: {rpcError}
            </div>
          )}

          {/* 2-Column Split Console (100% Above the Fold on 1920x1080) */}
          <div className="split-console">
            {/* LEFT COLUMN: Policy Simulator & Guardrail Tester */}
            <section className="panel" aria-label="Policy Simulator and Guardrail Tester">
              <div className="panel-head">
                <h2 className="panel-title">Policy Simulator &amp; Guardrail Tester</h2>
                <span className="panel-method">preview_spend</span>
              </div>
              <p className="panel-note">
                Test compliant x402 agent payments and attack vectors against live Soroban Testnet state before
                broadcasting a transaction.
              </p>

              <div className="btn-row">
                <button
                  type="button"
                  data-testid="preset-valid"
                  className={`btn btn-preset ${activePreset === "valid" ? "active" : ""}`}
                  onClick={() => void handleSimulateSpend("2.5", allowlistedTarget, "valid")}
                  disabled={simBusy}
                >
                  Preset: 2.5 XLM Valid Spend
                </button>
                <button
                  type="button"
                  data-testid="preset-overcap"
                  className={`btn btn-preset btn-preset-danger ${activePreset === "overcap" ? "active" : ""}`}
                  onClick={() => void handleSimulateSpend("9.0", allowlistedTarget, "overcap")}
                  disabled={simBusy}
                >
                  Preset: 9.0 XLM Over-Cap
                </button>
                <button
                  type="button"
                  data-testid="preset-unlisted"
                  className={`btn btn-preset btn-preset-danger ${activePreset === "unlisted" ? "active" : ""}`}
                  onClick={() => void handleSimulateSpend("1.5", UNTRUSTED_RECIPIENT, "unlisted")}
                  disabled={simBusy}
                >
                  Preset: Untrusted Recipient
                </button>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label htmlFor="sim-amount">Amount (XLM)</label>
                  <input
                    id="sim-amount"
                    value={simAmountXlm}
                    onChange={(e) => {
                      setActivePreset("custom");
                      setSimAmountXlm(e.target.value);
                    }}
                  />
                </div>
                <div className="field">
                  <label htmlFor="sim-memo">Audit Memo</label>
                  <input
                    id="sim-memo"
                    value={simMemo}
                    onChange={(e) => setSimMemo(e.target.value)}
                  />
                </div>
                <div className="field full">
                  <label htmlFor="sim-agent">Agent Session Key (G...)</label>
                  <input
                    id="sim-agent"
                    value={simAgent}
                    onChange={(e) => setSimAgent(e.target.value)}
                  />
                </div>
                <div className="field full">
                  <label htmlFor="sim-recipient">Recipient Address (G...)</label>
                  <input
                    id="sim-recipient"
                    value={simRecipient}
                    onChange={(e) => {
                      setActivePreset("custom");
                      setSimRecipient(e.target.value);
                    }}
                  />
                </div>
              </div>

              <div className="btn-row" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  data-testid="run-preview"
                  className="btn btn-cyan"
                  onClick={() => void handleSimulateSpend(undefined, undefined, activePreset)}
                  disabled={simBusy}
                >
                  {simBusy ? "Simulating RPC..." : "Simulate preview_spend"}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleFreighterSpend()}
                  disabled={!walletAddr || walletBusy}
                >
                  {walletBusy ? "Signing..." : "Execute via Freighter"}
                </button>
                {walletAddr && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleFreighterFreeze(!(vault?.frozen ?? false))}
                    disabled={walletBusy}
                  >
                    {vault?.frozen ? "Unfreeze Vault" : "Freeze Vault"}
                  </button>
                )}
              </div>

              {walletStatus && (
                <div className="notice-bar" role="status">
                  {walletStatus} {walletNetwork ? `(${walletNetwork})` : ""}
                </div>
              )}

              <div className="rule-strip">
                <div className="rule-cell">
                  <div className="rule-cell-k">Max Per-TX Cap</div>
                  <div className="rule-cell-v">{stroopsToXlm(maxPerTxStroops)} XLM</div>
                </div>
                <div className="rule-cell">
                  <div className="rule-cell-k">Window Quota</div>
                  <div className="rule-cell-v">
                    {stroopsToXlm(windowLimitStroops)} XLM / {windowLedgers} L
                  </div>
                </div>
                <div className="rule-cell">
                  <div className="rule-cell-k">Allowlisted Sink</div>
                  <div className="rule-cell-v">{shortAddr(allowlistedTarget, 6, 5)}</div>
                </div>
              </div>
            </section>

            {/* RIGHT COLUMN STACKED: Live Soroban RPC Verdict Terminal + Ephemeral Sandbox */}
            <div className="right-stack">
              {/* Top: Live Soroban RPC Verdict Terminal */}
              <section
                className={`verdict-card ${
                  previewResult ? (previewResult.allowed ? "verdict-ok" : "verdict-danger") : ""
                }`}
                data-testid="verdict-terminal"
                aria-label="Live Soroban RPC Verdict Terminal"
              >
                <div className="panel-head">
                  <h2 className="panel-title">Live Soroban RPC Verdict Terminal</h2>
                  <span className="panel-method">
                    {previewResult
                      ? `${previewResult.latencyMs} ms RPC`
                      : "https://soroban-testnet.stellar.org"}
                  </span>
                </div>

                {previewResult ? (
                  <>
                    <div
                      className={`verdict-banner ${previewResult.allowed ? "ok" : "danger"}`}
                      role="status"
                    >
                      <span className="verdict-status">
                        {previewResult.allowed
                          ? "ALLOWED — Policy Check Passed"
                          : `CONTRACT REJECTED — ${
                              previewResult.errorCode
                                ? `Error(Contract, #${previewResult.errorCode}) ${previewResult.errorName ?? ""}`
                                : previewResult.errorName || "Validation Error"
                            }`}
                      </span>
                      <span className="verdict-latency">
                        {stroopsToXlm(previewResult.requestedStroops)} XLM requested
                      </span>
                    </div>

                    <div className="panel-note" style={{ marginBottom: 8 }}>
                      {previewResult.detail}
                    </div>

                    {/* Visual Pre/Post Window or Violation Bar */}
                    <div>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          fontSize: "0.73rem",
                          color: "var(--text-muted)",
                        }}
                        className="mono"
                      >
                        <span>
                          {previewResult.allowed
                            ? `Projected Window Usage: ${stroopsToXlm(
                                spentInWindowStroops + previewResult.requestedStroops
                              )} / ${stroopsToXlm(windowLimitStroops)} XLM`
                            : previewResult.errorCode === 11
                            ? `Cap Violation: ${stroopsToXlm(
                                previewResult.requestedStroops
                              )} XLM > ${stroopsToXlm(maxPerTxStroops)} XLM MaxPerTx`
                            : `Allowlist Guard: ${shortAddr(previewResult.recipient, 8, 6)} not authorized`}
                        </span>
                        <span>
                          {previewResult.allowed && previewResult.remainingStroops !== undefined
                            ? `${stroopsToXlm(previewResult.remainingStroops)} XLM left`
                            : "0 stroops transferred"}
                        </span>
                      </div>
                      <div className="quota-track">
                        <div className="quota-fill-amber" style={{ width: `${usedPct}%` }} />
                        {previewResult.allowed ? (
                          <div className="quota-fill-emerald" style={{ width: `${projectedDeltaPct}%` }} />
                        ) : (
                          <div
                            className="quota-fill-crimson"
                            style={{ width: `${Math.max(18, 100 - usedPct)}%` }}
                          />
                        )}
                      </div>
                    </div>

                    <div className="verdict-diag-grid">
                      <div className="diag-cell">
                        <div className="diag-k">Status</div>
                        <div
                          className="diag-v"
                          style={{ color: previewResult.allowed ? "var(--emerald)" : "var(--crimson)" }}
                        >
                          {previewResult.allowed ? "ALLOWED (Ok)" : `REJECTED (#${previewResult.errorCode ?? "ERR"})`}
                        </div>
                      </div>
                      <div className="diag-cell">
                        <div className="diag-k">RPC Latency</div>
                        <div className="diag-v">{previewResult.latencyMs} ms</div>
                      </div>
                      <div className="diag-cell">
                        <div className="diag-k">Requested Stroops</div>
                        <div className="diag-v">{previewResult.requestedStroops.toString()}</div>
                      </div>
                      <div className="diag-cell">
                        <div className="diag-k">Soroban Return</div>
                        <div className="diag-v" title={previewResult.rawDiagnostic}>
                          {previewResult.rawDiagnostic}
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="verdict-banner">
                      <span className="verdict-status" style={{ color: "var(--cyan)" }}>
                        STANDBY — Click any preset on the left to inspect live Soroban RPC output
                      </span>
                      <span className="verdict-latency">Zero fee consumed</span>
                    </div>
                    <div className="verdict-diag-grid">
                      <div className="diag-cell">
                        <div className="diag-k">Contract Method</div>
                        <div className="diag-v">preview_spend</div>
                      </div>
                      <div className="diag-cell">
                        <div className="diag-k">Error Guard #10</div>
                        <div className="diag-v">RecipientNotAllowed</div>
                      </div>
                      <div className="diag-cell">
                        <div className="diag-k">Error Guard #11</div>
                        <div className="diag-v">ExceedsPerTxLimit</div>
                      </div>
                      <div className="diag-cell">
                        <div className="diag-k">Error Guard #12</div>
                        <div className="diag-v">ExceedsWindowLimit</div>
                      </div>
                    </div>
                  </>
                )}
              </section>

              {/* Bottom: 1-Click Ephemeral Testnet Sandbox */}
              <section
                className="panel"
                data-testid="sandbox-panel"
                aria-label="1-Click Ephemeral Testnet Sandbox"
              >
                <div className="panel-head">
                  <h2 className="panel-title">1-Click Ephemeral Testnet Sandbox (Zero Extension Required)</h2>
                  <button
                    type="button"
                    data-testid="launch-sandbox"
                    className="btn btn-cyan"
                    onClick={() => void handleLaunchSandbox()}
                    disabled={sandboxBusy}
                  >
                    {sandboxBusy ? "Running Live Sandbox..." : "Launch 1-Click Ephemeral Sandbox"}
                  </button>
                </div>

                <div className="sandbox-steps">
                  <div className={`step-pill ${stepStates.keypairs ? "done" : sandboxBusy ? "active" : ""}`}>
                    1. Ephemeral Keys
                  </div>
                  <div className={`step-pill ${stepStates.friendbot ? "done" : stepStates.keypairs && sandboxBusy ? "active" : ""}`}>
                    2. Friendbot XLM
                  </div>
                  <div className={`step-pill ${stepStates.deploy ? "done" : stepStates.friendbot && sandboxBusy ? "active" : ""}`}>
                    3. Deploy WASM
                  </div>
                  <div className={`step-pill ${stepStates.initDeposit ? "done" : stepStates.deploy && sandboxBusy ? "active" : ""}`}>
                    4. Init &amp; Policy
                  </div>
                  <div className={`step-pill ${stepStates.spendReject ? "done" : stepStates.initDeposit && sandboxBusy ? "active" : ""}`}>
                    5. Spend &amp; Reject
                  </div>
                </div>

                {sandboxKeys && (
                  <div className="ephemeral-keys" data-testid="sandbox-keys">
                    <div className="ekey-box">Owner: {shortAddr(sandboxKeys.ownerPublic, 6, 6)}</div>
                    <div className="ekey-box">Agent: {shortAddr(sandboxKeys.agentPublic, 6, 6)}</div>
                    <div className="ekey-box">Recipient: {shortAddr(sandboxKeys.recipientPublic, 6, 6)}</div>
                  </div>
                )}

                <div className="terminal-log" ref={terminalRef} data-testid="sandbox-log">
                  {sandboxLogs.length > 0 ? (
                    sandboxLogs.map((line, idx) => (
                      <div key={idx} className="terminal-line">
                        [{String(idx + 1).padStart(2, "0")}] {line}
                      </div>
                    ))
                  ) : (
                    <div className="terminal-line" style={{ color: "var(--text-muted)" }}>
                      Ready. Click &quot;Launch 1-Click Ephemeral Sandbox&quot; to generate 3 Testnet keypairs,
                      fund via Friendbot, instantiate OrbitGuard WASM ({shortAddr(deployment.wasmHash, 8, 6)}), deposit
                      25 XLM, settle 2.5 XLM, and verify an on-chain 9.0 XLM rejection live in your browser.
                    </div>
                  )}
                </div>
              </section>
            </div>
          </div>

          {/* LOWER FOLD 1: Active On-Chain Agent Policies */}
          <section className="section-panel" aria-label="Active On-Chain Agent Policies">
            <div className="panel-head">
              <h2 className="panel-title">Active On-Chain Agent Policies</h2>
              <span className="panel-method">get_agent_policy / get_agent_spend_state</span>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Agent Session Key</th>
                    <th>Label</th>
                    <th>Per-TX Cap</th>
                    <th>Rolling Window Usage</th>
                    <th>Allowlist Target</th>
                    <th>Expiry Ledger</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {policies.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ color: "var(--text-muted)" }}>
                        No policies loaded yet for {shortAddr(activeContractId)}.
                      </td>
                    </tr>
                  ) : (
                    policies.map((p) => (
                      <tr key={p.agent}>
                        <td className="mono">{shortAddr(p.agent, 8, 6)}</td>
                        <td>{p.label}</td>
                        <td className="mono">{stroopsToXlm(p.maxPerTxStroops)} XLM</td>
                        <td className="mono">
                          {stroopsToXlm(p.spentInWindowStroops)} / {stroopsToXlm(p.windowLimitStroops)} XLM (
                          {p.windowLedgers} ledgers)
                        </td>
                        <td className="mono">
                          {p.allowlist.map((a) => shortAddr(a, 6, 5)).join(", ")}
                        </td>
                        <td className="mono">{p.expiresAtLedger.toLocaleString()}</td>
                        <td>
                          <span className="tx-pill">{p.active ? "ACTIVE" : "PAUSED"}</span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* LOWER FOLD 2: 5 Verified Stellar Testnet Transactions */}
          <section className="section-panel" aria-label="Verified Soroban Testnet Transactions">
            <div className="panel-head">
              <h2 className="panel-title">Verified Soroban Testnet Transactions (Ledgers 6311281–6311289)</h2>
              <span className="panel-method">stellar.expert/explorer/testnet</span>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>On-Chain Action</th>
                    <th>Ledger</th>
                    <th>Status</th>
                    <th>Transaction Hash (Stellar Expert)</th>
                  </tr>
                </thead>
                <tbody>
                  {txHistory.map((tx, idx) => (
                    <tr key={`${tx.hash}-${idx}`}>
                      <td>{tx.label}</td>
                      <td className="mono">{tx.ledger ?? "—"}</td>
                      <td>
                        <span className="tx-pill">{tx.status}</span>
                      </td>
                      <td className="mono">
                        {tx.hash ? (
                          <a
                            href={`${deployment.explorerBase}/tx/${tx.hash}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {tx.hash}
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* LOWER FOLD 3: MCP Server JSON & CLI Generator */}
          <section className="section-panel" aria-label="MCP Server and CLI Generator">
            <div className="panel-head">
              <h2 className="panel-title">MCP Server JSON &amp; Soroban CLI Configurator</h2>
              <div className="btn-row">
                <button
                  type="button"
                  data-testid="copy-mcp"
                  className="btn btn-cyan"
                  onClick={() => void copyText("mcp", mcpConfigJson)}
                >
                  {mcpCopied === "mcp" ? "Copied MCP JSON!" : "Copy MCP JSON"}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void copyText("cli", cliCommand)}
                >
                  {mcpCopied === "cli" ? "Copied CLI!" : "Copy CLI Command"}
                </button>
              </div>
            </div>

            <div className="form-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
              <div className="field">
                <label htmlFor="mcp-max">MCP Per-TX Ceiling (XLM)</label>
                <input id="mcp-max" value={mcpMaxTx} onChange={(e) => setMcpMaxTx(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="mcp-win">MCP Window Limit (XLM)</label>
                <input id="mcp-win" value={mcpWindowLimit} onChange={(e) => setMcpWindowLimit(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="mcp-ledgers">Rolling Window (Ledgers)</label>
                <input
                  id="mcp-ledgers"
                  value={mcpWindowLedgers}
                  onChange={(e) => setMcpWindowLedgers(e.target.value)}
                />
              </div>
            </div>

            <div className="mcp-grid">
              <pre className="code-block">{mcpConfigJson}</pre>
              <pre className="code-block">{cliCommand}</pre>
            </div>
          </section>
        </main>
      </div>
    </>
  );
}
