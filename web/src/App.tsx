import { useCallback, useEffect, useMemo, useState } from "react";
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
  const [simBusy, setSimBusy] = useState<boolean>(false);
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);

  const [walletAddr, setWalletAddr] = useState<string>("");
  const [walletNetwork, setWalletNetwork] = useState<string>("");
  const [walletStatus, setWalletStatus] = useState<string>("");
  const [walletBusy, setWalletBusy] = useState<boolean>(false);

  const [sandboxBusy, setSandboxBusy] = useState<boolean>(false);
  const [sandboxLogs, setSandboxLogs] = useState<string[]>([]);
  const [sandboxBlocked, setSandboxBlocked] = useState<PreviewResult | null>(null);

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

  const handleSimulateSpend = async (overrideAmount?: string, overrideRecipient?: string) => {
    const amtText = overrideAmount ?? simAmountXlm;
    const recAddr = overrideRecipient ?? simRecipient;
    if (overrideAmount !== undefined) setSimAmountXlm(overrideAmount);
    if (overrideRecipient !== undefined) setSimRecipient(overrideRecipient);

    setSimBusy(true);
    setPreviewResult(null);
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
      setWalletStatus(err instanceof Error ? err.message : "Install Freighter extension or use 1-Click Ephemeral Sandbox.");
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
    setSandboxLogs([]);
    setSandboxBlocked(null);
    try {
      const result = await runEphemeralSandbox((step) => {
        setSandboxLogs((prev) => [...prev, step]);
      });
      setActiveContractId(result.sandboxContractId);
      setSimAgent(result.agentPublic);
      setSimRecipient(result.recipientPublic);
      setSandboxBlocked(result.blockedSimulation);
      setTxHistory((prev) => [...result.txs.slice().reverse(), ...prev]);
      setSandboxLogs((prev) => [
        ...prev,
        `Personal sandbox vault deployed: ${result.sandboxContractId}`,
        `Over-limit 9.0 XLM violation verified: ${result.blockedSimulation.detail}`,
      ]);
      await loadContractState(result.sandboxContractId, result.ownerPublic);
    } catch (err) {
      setSandboxLogs((prev) => [
        ...prev,
        `Sandbox error: ${err instanceof Error ? err.message : String(err)}`,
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
      setTimeout(() => setMcpCopied(""), 2000);
    } catch {
      setMcpCopied("Copy unavailable");
    }
  };

  const activePolicy = policies.find((p) => p.agent === simAgent) ?? policies[0];
  const allowlistedTarget =
    activePolicy && activePolicy.allowlist.length > 0
      ? activePolicy.allowlist[0]
      : deployment.recipientPublic;

  return (
    <>
      <a className="skip-link" href="#main-workbench">
        Skip to workbench
      </a>

      <div className="shell">
        <header className="topbar">
          <div className="brand">
            <img className="brand-mark" src="/favicon.svg" alt="OrbitGuard mark" width={36} height={36} />
            <div>
              <h1 className="brand-title">OrbitGuard</h1>
              <p className="brand-sub">
                Delegated AI-Agent Treasury Guard on Stellar Soroban Testnet
              </p>
            </div>
          </div>

          <div className="topbar-actions">
            <span className={`status-tag ${vault?.frozen ? "danger" : "ok"}`}>
              {vault ? (vault.frozen ? "Circuit Breaker: Frozen" : "Vault Active on Testnet") : "Connecting RPC"}
            </span>
            <button
              type="button"
              className="btn"
              onClick={() => void loadContractState(activeContractId, vault?.owner || deployment.ownerPublic)}
              disabled={rpcLoading}
            >
              {rpcLoading ? "Syncing RPC..." : "Refresh Testnet State"}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void handleConnectFreighter()}>
              {walletAddr ? `Freighter: ${shortAddr(walletAddr)}` : "Connect Freighter"}
            </button>
          </div>
        </header>

        <main id="main-workbench">
          <section className="lead-panel" aria-label="Live Soroban Testnet Telemetry">
            <div>
              <h2>Deterministic spending ceilings for autonomous Stellar agents</h2>
              <p className="lead-copy">
                Instead of handing an LLM agent an unrestricted account secret, OrbitGuard holds native XLM SAC
                treasury funds inside a Soroban smart contract and enforces per-transaction caps, rolling ledger
                windows, recipient allowlists, session expiry, and owner freeze controls before any transfer settles.
              </p>
              <div className="btn-row" style={{ marginTop: 16 }}>
                <a
                  className="btn"
                  href={`${deployment.explorerBase}/contract/${activeContractId}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Inspect Contract on Stellar Expert
                </a>
                {activeContractId !== deployment.contractId && (
                  <button type="button" className="btn" onClick={handleResetPrimary}>
                    Switch Back to Primary Contract
                  </button>
                )}
              </div>
              {rpcError && (
                <div className="result-box danger" role="alert">
                  <div className="result-title">Soroban RPC read notice</div>
                  <div className="result-detail">{rpcError}</div>
                </div>
              )}
            </div>

            <div className="telemetry-strip">
              <div className="metric-box">
                <div className="metric-label">Vault SAC Balance</div>
                <div className="metric-value tabular">
                  {vault ? `${stroopsToXlm(vault.balanceStroops)} XLM` : "—"}
                </div>
                <div className="metric-sub mono">{shortAddr(vault?.token || deployment.xlmSacId, 6, 6)}</div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Testnet Ledger</div>
                <div className="metric-value tabular">{vault ? vault.currentLedger.toLocaleString() : "—"}</div>
                <div className="metric-sub mono">{shortAddr(activeContractId, 8, 6)}</div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Cumulative Guarded Spend</div>
                <div className="metric-value tabular">
                  {vault ? `${stroopsToXlm(vault.totalSpentStroops)} XLM` : "—"}
                </div>
                <div className="metric-sub tabular">
                  {vault ? `${vault.txCount.toString()} settled agent txs` : "Waiting for RPC"}
                </div>
              </div>
              <div className="metric-box">
                <div className="metric-label">Registered Agent Policies</div>
                <div className="metric-value tabular">{vault ? vault.agentCount : "—"}</div>
                <div className="metric-sub">
                  {vault ? (vault.frozen ? "Emergency freeze active" : "Policy guard enforced") : "—"}
                </div>
              </div>
            </div>
          </section>

          <div className="workspace-grid">
            <section className="panel" aria-label="Live Policy Simulator and Freighter Signer">
              <div className="panel-head">
                <h3>Live Policy Simulator and Execution</h3>
                <span className="mono" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
                  preview_spend / execute_guarded_spend
                </span>
              </div>
              <p className="panel-note">
                Run real Soroban RPC simulations against the deployed Testnet contract to verify how OrbitGuard
                admits compliant x402/agent payments and deterministically rejects ceiling or allowlist violations.
              </p>

              <div className="btn-row" style={{ marginBottom: 16 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleSimulateSpend("2.5", allowlistedTarget)}
                  disabled={simBusy}
                >
                  Preset: 2.5 XLM Valid Spend
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleSimulateSpend("9.0", allowlistedTarget)}
                  disabled={simBusy}
                >
                  Preset: 9.0 XLM Over Cap
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleSimulateSpend("1.5", UNTRUSTED_RECIPIENT)}
                  disabled={simBusy}
                >
                  Preset: Untrusted Recipient
                </button>
              </div>

              <div className="form-grid">
                <div className="field full">
                  <label htmlFor="sim-agent">Agent Session Key (G...)</label>
                  <input
                    id="sim-agent"
                    className="mono"
                    value={simAgent}
                    onChange={(e) => setSimAgent(e.target.value)}
                  />
                </div>
                <div className="field full">
                  <label htmlFor="sim-recipient">Recipient Address (G... or C...)</label>
                  <input
                    id="sim-recipient"
                    className="mono"
                    value={simRecipient}
                    onChange={(e) => setSimRecipient(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="sim-amount">Amount (XLM)</label>
                  <input
                    id="sim-amount"
                    className="tabular"
                    value={simAmountXlm}
                    onChange={(e) => setSimAmountXlm(e.target.value)}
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
              </div>

              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleSimulateSpend()}
                  disabled={simBusy}
                >
                  {simBusy ? "Simulating on Testnet RPC..." : "Simulate preview_spend on RPC"}
                </button>
                {walletAddr && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleFreighterSpend()}
                      disabled={walletBusy}
                    >
                      Sign Spend with Freighter
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => void handleFreighterFreeze(!vault?.frozen)}
                      disabled={walletBusy}
                    >
                      {vault?.frozen ? "Unfreeze Vault" : "Emergency Freeze"}
                    </button>
                  </>
                )}
              </div>

              {previewResult && (
                <div
                  className={`result-box ${previewResult.allowed ? "ok" : "danger"}`}
                  role="status"
                  aria-live="polite"
                >
                  <div className="result-title">
                    {previewResult.allowed
                      ? "ALLOWED — Policy Check Passed"
                      : `BLOCKED — ${previewResult.errorName || "Policy Violation"}`}
                  </div>
                  <div className="result-detail">{previewResult.detail}</div>
                </div>
              )}

              {walletStatus && (
                <div className="result-box" role="status">
                  <div className="result-title">Freighter Wallet ({walletNetwork || "TESTNET"})</div>
                  <div className="result-detail">{walletStatus}</div>
                </div>
              )}
            </section>

            <section className="panel" aria-label="1-Click Ephemeral Testnet Sandbox">
              <div className="panel-head">
                <h3>1-Click Ephemeral Testnet Sandbox</h3>
              </div>
              <p className="panel-note">
                Judges can verify live contract creation, SAC deposits, delegated agent execution, and deterministic
                over-limit rejection directly from the browser without installing Freighter or buying XLM.
              </p>

              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleLaunchSandbox()}
                disabled={sandboxBusy}
              >
                {sandboxBusy ? "Deploying & Executing on Testnet..." : "Launch 1-Click Ephemeral Sandbox"}
              </button>

              {sandboxLogs.length > 0 && (
                <ul className="log-list" aria-live="polite">
                  {sandboxLogs.map((entry, idx) => (
                    <li className="log-item mono" key={`${idx}-${entry.slice(0, 12)}`}>
                      {entry}
                    </li>
                  ))}
                </ul>
              )}

              {sandboxBlocked && (
                <div className={`result-box ${sandboxBlocked.allowed ? "ok" : "danger"}`}>
                  <div className="result-title">
                    Sandbox Over-Limit Check: {sandboxBlocked.errorName || "Blocked"}
                  </div>
                  <div className="result-detail">{sandboxBlocked.detail}</div>
                </div>
              )}
            </section>
          </div>

          <section className="panel" style={{ marginBottom: 24 }} aria-label="On-Chain Agent Policies">
            <div className="panel-head">
              <h3>Active On-Chain Agent Policies</h3>
              <span className="mono" style={{ fontSize: "0.875rem", color: "var(--text-muted)" }}>
                Contract: {activeContractId}
              </span>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Agent Session Key</th>
                    <th>Label</th>
                    <th>Max Per TX</th>
                    <th>Rolling Window</th>
                    <th>Used / Remaining</th>
                    <th>Expires Ledger</th>
                    <th>Allowlist Targets</th>
                  </tr>
                </thead>
                <tbody>
                  {policies.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ color: "var(--text-muted)" }}>
                        {rpcLoading ? "Loading agent policies from Soroban Testnet..." : "No agent policies indexed."}
                      </td>
                    </tr>
                  ) : (
                    policies.map((p) => {
                      const remaining =
                        p.windowLimitStroops > p.spentInWindowStroops
                          ? p.windowLimitStroops - p.spentInWindowStroops
                          : 0n;
                      return (
                        <tr key={p.agent}>
                          <td className="mono">{shortAddr(p.agent, 8, 6)}</td>
                          <td>{p.label}</td>
                          <td className="tabular">{stroopsToXlm(p.maxPerTxStroops)} XLM</td>
                          <td className="tabular">
                            {stroopsToXlm(p.windowLimitStroops)} XLM / {p.windowLedgers} ledgers
                          </td>
                          <td className="tabular">
                            {stroopsToXlm(p.spentInWindowStroops)} / {stroopsToXlm(remaining)} XLM
                          </td>
                          <td className="tabular">{p.expiresAtLedger.toLocaleString()}</td>
                          <td className="mono">
                            {p.allowlist.map((addr) => shortAddr(addr, 6, 6)).join(", ")}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <div className="workspace-grid">
            <section className="panel" aria-label="MCP Policy and AGENTS.md Configurator">
              <div className="panel-head">
                <h3>MCP Tool &amp; Agent Policy Configurator</h3>
                {mcpCopied && (
                  <span className="status-tag ok" role="status">
                    Copied {mcpCopied}
                  </span>
                )}
              </div>
              <p className="panel-note">
                Bind an autonomous MCP client (Claude Desktop, Cursor, or custom x402 runner) to this OrbitGuard
                contract so every outbound payment pre-flights against <code>preview_spend</code>.
              </p>

              <div className="form-grid">
                <div className="field">
                  <label htmlFor="mcp-max">Max Per TX (XLM)</label>
                  <input
                    id="mcp-max"
                    className="tabular"
                    value={mcpMaxTx}
                    onChange={(e) => setMcpMaxTx(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="mcp-win">Window Limit (XLM)</label>
                  <input
                    id="mcp-win"
                    className="tabular"
                    value={mcpWindowLimit}
                    onChange={(e) => setMcpWindowLimit(e.target.value)}
                  />
                </div>
                <div className="field full">
                  <label htmlFor="mcp-ledgers">Rolling Window Duration (Ledgers, ~5s each)</label>
                  <input
                    id="mcp-ledgers"
                    className="tabular"
                    value={mcpWindowLedgers}
                    onChange={(e) => setMcpWindowLedgers(e.target.value)}
                  />
                </div>
              </div>

              <div className="btn-row" style={{ marginBottom: 12 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void copyText("MCP JSON", mcpConfigJson)}
                >
                  Copy MCP Config JSON
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void copyText("Stellar CLI", cliCommand)}
                >
                  Copy Stellar CLI Command
                </button>
              </div>

              <pre className="code-block">{mcpConfigJson}</pre>
            </section>

            <section className="panel" aria-label="Verified Stellar Testnet Transactions">
              <div className="panel-head">
                <h3>Verified Testnet Transaction Proof</h3>
              </div>
              <p className="panel-note">
                Real transactions settled on Stellar Soroban Testnet for contract initialization, SAC deposit, agent
                policy registration, and guarded execution.
              </p>

              <div className="table-wrap" style={{ marginBottom: 16 }}>
                <table>
                  <thead>
                    <tr>
                      <th>Operation</th>
                      <th>Transaction Hash</th>
                      <th>Ledger</th>
                    </tr>
                  </thead>
                  <tbody>
                    {txHistory.length === 0 ? (
                      <tr>
                        <td colSpan={3} style={{ color: "var(--text-muted)" }}>
                          Deployment proofs will appear here.
                        </td>
                      </tr>
                    ) : (
                      txHistory.map((tx) => (
                        <tr key={`${tx.hash}-${tx.label}`}>
                          <td>{tx.label}</td>
                          <td className="mono">
                            <a
                              href={`${deployment.explorerBase}/tx/${tx.hash}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {shortAddr(tx.hash, 10, 8)}
                            </a>
                          </td>
                          <td className="tabular">{tx.ledger ?? "Confirmed"}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <h4 style={{ margin: "0 0 8px", fontSize: "0.9375rem" }}>CLI Verification Snippet</h4>
              <pre className="code-block">{cliCommand}</pre>
            </section>
          </div>
        </main>

        <footer className="footer">
          <span>OrbitGuard — Built for Stellar Hacks: Full Orbit (Soroban Protocol 30 / SAC)</span>
          <span>
            <a href="https://github.com/Yuu078/orbitguard-stellar" target="_blank" rel="noreferrer">
              GitHub Repository
            </a>
          </span>
        </footer>
      </div>
    </>
  );
}
