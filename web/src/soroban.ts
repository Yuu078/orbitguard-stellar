import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import deployment from "./deployment.json";

export const STROOPS_PER_XLM = 10_000_000;

export const CONTRACT_ERROR_LABELS: Record<number, { code: string; message: string }> = {
  1: { code: "AlreadyInitialized", message: "Vault has already been initialized." },
  2: { code: "NotInitialized", message: "Vault has not been initialized yet." },
  3: { code: "InvalidAmount", message: "Amount must be positive and max_per_tx <= window_limit." },
  4: { code: "InvalidWindow", message: "Window ledgers must be greater than zero." },
  5: { code: "InvalidAllowlist", message: "Recipient allowlist cannot be empty." },
  6: { code: "VaultFrozen", message: "Circuit breaker active: owner froze all agent spending." },
  7: { code: "PolicyNotFound", message: "No spending policy exists for this agent key." },
  8: { code: "PolicyInactive", message: "Agent policy is currently disabled." },
  9: { code: "PolicyExpired", message: "Agent session key passed expires_at_ledger." },
  10: { code: "RecipientNotAllowed", message: "Recipient address is outside the policy allowlist." },
  11: { code: "ExceedsPerTxLimit", message: "Requested spend exceeds max_per_tx ceiling." },
  12: { code: "ExceedsWindowLimit", message: "Requested spend exceeds remaining rolling window quota." },
  13: { code: "InsufficientVaultBalance", message: "Vault SAC balance is below requested amount." },
};

export interface VaultStateView {
  owner: string;
  token: string;
  frozen: boolean;
  totalSpentStroops: bigint;
  txCount: bigint;
  createdLedger: number;
  balanceStroops: bigint;
  currentLedger: number;
  agentCount: number;
}

export interface AgentPolicyView {
  agent: string;
  label: string;
  maxPerTxStroops: bigint;
  windowLimitStroops: bigint;
  windowLedgers: number;
  allowlist: string[];
  expiresAtLedger: number;
  active: boolean;
  updatedLedger: number;
  windowStartLedger: number;
  spentInWindowStroops: bigint;
  totalSpentStroops: bigint;
  txCount: bigint;
  lastSpendLedger: number;
}

export interface PreviewResult {
  allowed: boolean;
  remainingStroops?: bigint;
  errorCode?: number;
  errorName?: string;
  detail: string;
  latencyMs: number;
  requestedStroops: bigint;
  rawDiagnostic: string;
  agent: string;
  recipient: string;
}

export interface LiveTxRecord {
  label: string;
  hash: string;
  status: string;
  ledger?: number;
}

export function getRpcServer(): rpc.Server {
  return new rpc.Server(deployment.rpcUrl);
}

export function stroopsToXlm(stroops: bigint | number | string): string {
  const val = typeof stroops === "bigint" ? stroops : BigInt(stroops);
  const negative = val < 0n;
  const abs = negative ? -val : val;
  const whole = abs / BigInt(STROOPS_PER_XLM);
  const frac = abs % BigInt(STROOPS_PER_XLM);
  const fracStr = frac.toString().padStart(7, "0").replace(/0+$/, "");
  const formatted = fracStr.length > 0 ? `${whole.toString()}.${fracStr}` : `${whole.toString()}.0`;
  return negative ? `-${formatted}` : formatted;
}

export function xlmToStroops(xlmInput: string): bigint {
  const cleaned = xlmInput.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(cleaned)) {
    throw new Error("Enter a valid positive XLM amount (up to 7 decimal places).");
  }
  const [whole, frac = ""] = cleaned.split(".");
  return BigInt(whole) * BigInt(STROOPS_PER_XLM) + BigInt(frac.padEnd(7, "0"));
}

export function shortAddr(addr: string, head = 6, tail = 6): string {
  if (!addr || addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}...${addr.slice(-tail)}`;
}

export function parseContractError(rawMsg: string): { errorCode?: number; errorName?: string; detail: string } {
  const match = rawMsg.match(/Error\(Contract,\s*#(\d+)\)/i);
  if (match) {
    const code = Number(match[1]);
    const known = CONTRACT_ERROR_LABELS[code];
    if (known) {
      return {
        errorCode: code,
        errorName: known.code,
        detail: `${known.code} (#${code}): ${known.message}`,
      };
    }
    return { errorCode: code, errorName: `ContractError#${code}`, detail: rawMsg };
  }
  return { detail: rawMsg };
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error("Invalid WASM hash hex.");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function simulateReadCall(
  server: rpc.Server,
  sourcePub: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = []
): Promise<any> {
  let sourceAccount: Account;
  try {
    sourceAccount = await server.getAccount(sourcePub);
  } catch {
    sourceAccount = new Account(sourcePub, "0");
  }
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(sourceAccount, {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error);
  }
  if (!sim.result || !sim.result.retval) {
    return null;
  }
  return scValToNative(sim.result.retval);
}

export async function fetchVaultAndPolicies(
  contractId: string,
  sourcePubHint?: string
): Promise<{ vault: VaultStateView; policies: AgentPolicyView[] }> {
  const server = getRpcServer();
  const reader = sourcePubHint || deployment.ownerPublic || Keypair.random().publicKey();

  const rawSnapshot = await simulateReadCall(server, reader, contractId, "get_vault_state");
  if (!rawSnapshot || !rawSnapshot.config) {
    throw new Error("Vault is not initialized on this contract ID.");
  }

  const vault: VaultStateView = {
    owner: String(rawSnapshot.config.owner),
    token: String(rawSnapshot.config.token),
    frozen: Boolean(rawSnapshot.config.frozen),
    totalSpentStroops: BigInt(rawSnapshot.config.total_spent ?? 0),
    txCount: BigInt(rawSnapshot.config.tx_count ?? 0),
    createdLedger: Number(rawSnapshot.config.created_ledger ?? 0),
    balanceStroops: BigInt(rawSnapshot.balance ?? 0),
    currentLedger: Number(rawSnapshot.current_ledger ?? 0),
    agentCount: Number(rawSnapshot.agent_count ?? 0),
  };

  const agentAddresses = (await simulateReadCall(server, reader, contractId, "list_agents")) as string[] | null;
  const policies: AgentPolicyView[] = [];

  for (const agentAddr of agentAddresses ?? []) {
    const [policy, spend] = await Promise.all([
      simulateReadCall(server, reader, contractId, "get_agent_policy", [new Address(agentAddr).toScVal()]),
      simulateReadCall(server, reader, contractId, "get_agent_spend_state", [new Address(agentAddr).toScVal()]),
    ]);
    if (!policy) continue;

    const windowStart = Number(spend?.window_start_ledger ?? 0);
    const windowLedgers = Number(policy.window_ledgers ?? 0);
    const rawSpentInWindow = BigInt(spend?.spent_in_window ?? 0);
    const elapsed = vault.currentLedger - windowStart >= windowLedgers;

    policies.push({
      agent: String(policy.agent),
      label: String(policy.label ?? ""),
      maxPerTxStroops: BigInt(policy.max_per_tx ?? 0),
      windowLimitStroops: BigInt(policy.window_limit ?? 0),
      windowLedgers,
      allowlist: Array.isArray(policy.recipient_allowlist) ? policy.recipient_allowlist.map(String) : [],
      expiresAtLedger: Number(policy.expires_at_ledger ?? 0),
      active: Boolean(policy.active),
      updatedLedger: Number(policy.updated_ledger ?? 0),
      windowStartLedger: windowStart,
      spentInWindowStroops: elapsed ? 0n : rawSpentInWindow,
      totalSpentStroops: BigInt(spend?.total_spent ?? 0),
      txCount: BigInt(spend?.tx_count ?? 0),
      lastSpendLedger: Number(spend?.last_spend_ledger ?? 0),
    });
  }

  return { vault, policies };
}

export async function simulatePreviewSpend(
  contractId: string,
  agentAddr: string,
  recipientAddr: string,
  amountStroops: bigint,
  sourcePubHint?: string
): Promise<PreviewResult> {
  const server = getRpcServer();
  const reader = sourcePubHint || deployment.ownerPublic || Keypair.random().publicKey();
  const startedAt = performance.now();

  try {
    const retval = await simulateReadCall(server, reader, contractId, "preview_spend", [
      new Address(agentAddr).toScVal(),
      new Address(recipientAddr).toScVal(),
      nativeToScVal(amountStroops, { type: "i128" }),
    ]);
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const remaining = BigInt(retval ?? 0);
    return {
      allowed: true,
      remainingStroops: remaining,
      detail: `Allowed on Soroban RPC simulation. Remaining rolling window quota after execution: ${stroopsToXlm(remaining)} XLM.`,
      latencyMs,
      requestedStroops: amountStroops,
      rawDiagnostic: `Ok(I128(${remaining.toString()}))`,
      agent: agentAddr,
      recipient: recipientAddr,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const msg = err instanceof Error ? err.message : String(err);
    const parsed = parseContractError(msg);
    return {
      allowed: false,
      errorCode: parsed.errorCode,
      errorName: parsed.errorName,
      detail: parsed.detail,
      latencyMs,
      requestedStroops: amountStroops,
      rawDiagnostic: msg,
      agent: agentAddr,
      recipient: recipientAddr,
    };
  }
}

async function submitAndWait(
  server: rpc.Server,
  signer: Keypair,
  op: xdr.Operation
): Promise<{ hash: string; ledger?: number; returnVal?: any }> {
  const account = await server.getAccount(signer.publicKey());
  const built = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(built);
  prepared.sign(signer);

  const sendResp = await server.sendTransaction(prepared);
  if (sendResp.status === "ERROR") {
    throw new Error(`RPC rejected transaction (${sendResp.hash}): ${JSON.stringify(sendResp.errorResult)}`);
  }

  for (let i = 0; i < 25; i++) {
    const res = await server.getTransaction(sendResp.hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        hash: sendResp.hash,
        ledger: res.ledger,
        returnVal: res.returnValue ? scValToNative(res.returnValue) : undefined,
      };
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction failed on ledger (${sendResp.hash})`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Timed out waiting for transaction ${sendResp.hash}`);
}

export async function runWithFreighter(
  walletAddress: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  signFn: (xdrStr: string, opts: { networkPassphrase: string; address: string }) => Promise<{ signedTxXdr: string; error?: { message: string } }>
): Promise<{ hash: string; ledger?: number }> {
  const server = getRpcServer();
  const account = await server.getAccount(walletAddress);
  const contract = new Contract(contractId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  const signed = await signFn(prepared.toXDR(), {
    networkPassphrase: Networks.TESTNET,
    address: walletAddress,
  });
  if (signed.error) {
    throw new Error(signed.error.message || "Freighter signature rejected.");
  }

  const signedTx = TransactionBuilder.fromXDR(signed.signedTxXdr, Networks.TESTNET);
  const sendResp = await server.sendTransaction(signedTx);
  if (sendResp.status === "ERROR") {
    throw new Error(`RPC error (${sendResp.hash})`);
  }

  for (let i = 0; i < 25; i++) {
    const res = await server.getTransaction(sendResp.hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sendResp.hash, ledger: res.ledger };
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction failed (${sendResp.hash})`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Timed out waiting for ${sendResp.hash}`);
}

async function fundViaFriendbot(pubKey: string): Promise<void> {
  const resp = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(pubKey)}`);
  if (!resp.ok) {
    throw new Error(`Friendbot funding failed for ${pubKey}: HTTP ${resp.status}`);
  }
}

export interface EphemeralSandboxResult {
  sandboxContractId: string;
  ownerPublic: string;
  agentPublic: string;
  recipientPublic: string;
  txs: LiveTxRecord[];
  blockedSimulation: PreviewResult;
}

export async function runEphemeralSandbox(
  onStep: (msg: string) => void,
  onKeys?: (keys: { ownerPublic: string; agentPublic: string; recipientPublic: string }) => void
): Promise<EphemeralSandboxResult> {
  if (!deployment.wasmHash) {
    throw new Error("WASM hash missing in deployment manifest.");
  }
  const server = getRpcServer();
  const ownerKp = Keypair.random();
  const agentKp = Keypair.random();
  const recipientKp = Keypair.random();
  if (onKeys) {
    onKeys({
      ownerPublic: ownerKp.publicKey(),
      agentPublic: agentKp.publicKey(),
      recipientPublic: recipientKp.publicKey(),
    });
  }
  const txs: LiveTxRecord[] = [];

  onStep(`Generated 3 ephemeral keypairs & requesting Friendbot Testnet XLM (${shortAddr(ownerKp.publicKey())}, ${shortAddr(agentKp.publicKey())}, ${shortAddr(recipientKp.publicKey())})...`);
  await Promise.all([
    fundViaFriendbot(ownerKp.publicKey()),
    fundViaFriendbot(agentKp.publicKey()),
    fundViaFriendbot(recipientKp.publicKey()),
  ]);
  onStep("Friendbot funded all 3 Testnet accounts (HTTP 200).");

  onStep("Deploying personal OrbitGuard contract from verified Testnet WASM hash...");
  const salt = new Uint8Array(32);
  crypto.getRandomValues(salt);
  const deployOp = Operation.createCustomContract({
    address: Address.fromString(ownerKp.publicKey()),
    wasmHash: hexToBytes(deployment.wasmHash),
    salt,
  });
  const deployRes = await submitAndWait(server, ownerKp, deployOp);
  const sandboxContractId = String(deployRes.returnVal);
  txs.push({
    label: "Deploy Ephemeral Vault",
    hash: deployRes.hash,
    status: "SUCCESS",
    ledger: deployRes.ledger,
  });

  const contract = new Contract(sandboxContractId);

  onStep("Calling init_vault(owner, native XLM SAC)...");
  const initRes = await submitAndWait(
    server,
    ownerKp,
    contract.call(
      "init_vault",
      new Address(ownerKp.publicKey()).toScVal(),
      new Address(deployment.xlmSacId).toScVal()
    )
  );
  txs.push({ label: "init_vault", hash: initRes.hash, status: "SUCCESS", ledger: initRes.ledger });

  onStep("Depositing 25.0 XLM into ephemeral vault via native SAC...");
  const depRes = await submitAndWait(
    server,
    ownerKp,
    contract.call(
      "deposit",
      new Address(ownerKp.publicKey()).toScVal(),
      nativeToScVal(250_000_000n, { type: "i128" })
    )
  );
  txs.push({ label: "deposit (25 XLM)", hash: depRes.hash, status: "SUCCESS", ledger: depRes.ledger });

  const latestLedger = (await server.getLatestLedger()).sequence;
  onStep("Registering agent policy (max 5 XLM/tx, 12 XLM / 720 ledgers, strict recipient allowlist)...");
  const polRes = await submitAndWait(
    server,
    ownerKp,
    contract.call(
      "upsert_agent_policy",
      new Address(agentKp.publicKey()).toScVal(),
      nativeToScVal("sandbox-judge-agent", { type: "string" }),
      nativeToScVal(50_000_000n, { type: "i128" }),
      nativeToScVal(120_000_000n, { type: "i128" }),
      nativeToScVal(720, { type: "u32" }),
      xdr.ScVal.scvVec([new Address(recipientKp.publicKey()).toScVal()]),
      nativeToScVal(latestLedger + 50_000, { type: "u32" }),
      nativeToScVal(true, { type: "bool" })
    )
  );
  txs.push({ label: "upsert_agent_policy", hash: polRes.hash, status: "SUCCESS", ledger: polRes.ledger });

  onStep("Executing authorized agent spend: 2.5 XLM -> recipient...");
  const spendRes = await submitAndWait(
    server,
    agentKp,
    contract.call(
      "execute_guarded_spend",
      new Address(agentKp.publicKey()).toScVal(),
      new Address(recipientKp.publicKey()).toScVal(),
      nativeToScVal(25_000_000n, { type: "i128" }),
      nativeToScVal("ephemeral-judge-ok", { type: "string" })
    )
  );
  txs.push({ label: "execute_guarded_spend (2.5 XLM)", hash: spendRes.hash, status: "SUCCESS", ledger: spendRes.ledger });

  onStep("Testing policy enforcement against 9.0 XLM over-limit spend...");
  const blockedSimulation = await simulatePreviewSpend(
    sandboxContractId,
    agentKp.publicKey(),
    recipientKp.publicKey(),
    90_000_000n,
    ownerKp.publicKey()
  );

  return {
    sandboxContractId,
    ownerPublic: ownerKp.publicKey(),
    agentPublic: agentKp.publicKey(),
    recipientPublic: recipientKp.publicKey(),
    txs,
    blockedSimulation,
  };
}
