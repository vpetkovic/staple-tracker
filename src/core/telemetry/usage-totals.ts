import type { AcpUsage } from "./acp-usage.js";
import type { AgentTurnRecord } from "./agent-turns.js";
import { hasTokens, sourcePriority, type CostProvenance, type TokenCounts, type UsageRequest, type UsageSessionCost } from "./usage-ledger.js";

export interface UsageCostTotal {
  amount: number;
  currency: string;
  costProvenance: CostProvenance;
  sessionLifetime?: boolean;
}

export interface UsageTotals extends Omit<TokenCounts, "totalTokens"> {
  tokens: number | null;
  costs: UsageCostTotal[];
}

export function sumTokens(rows: readonly Partial<UsageTotals>[]) {
  function sum(key: Exclude<keyof UsageTotals, "costs">) {
    let result: number | null = null;
    for (const row of rows) if (row[key] != null) result = (result ?? 0) + row[key];
    return result;
  }
  return {
    tokens: sum("tokens"), inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"),
    cacheReadTokens: sum("cacheReadTokens"), cacheWriteTokens: sum("cacheWriteTokens"), reasoningTokens: sum("reasoningTokens"),
  };
}

export function sumCosts(rows: readonly UsageCostTotal[]): UsageCostTotal[] {
  const groups = new Map<string, UsageCostTotal>();
  for (const row of rows) {
    const key = `${row.currency}:${row.costProvenance}:${!!row.sessionLifetime}`;
    const prior = groups.get(key);
    if (prior) prior.amount += row.amount;
    else groups.set(key, { ...row });
  }
  return [...groups.values()];
}

/** ACP reports whole turns. Native requests and host corrections have finer granularity. */
function reconciledRequests(requests: readonly UsageRequest[]): readonly UsageRequest[] {
  let hasHost = false;
  let hasExplicit = false;
  let hasAcp = false;
  let hasCodexCumulative = false;
  let anyAcpRow = false;
  let anyCodexCumRow = false;
  for (let i = 0; i < requests.length; i++) {
    const r = requests[i]!;
    const source = r.tokenSource ?? r.source;
    if (source === "acp") anyAcpRow = true;
    else if (source === "codex_cumulative") anyCodexCumRow = true;
    if (hasTokens(r)) {
      if (source === "host") {
        hasHost = true;
        hasExplicit = true;
      } else if (source === "claude_transcript" || source === "codex_rollout") {
        hasExplicit = true;
      } else if (source === "acp") {
        hasAcp = true;
      } else if (source === "codex_cumulative") {
        hasCodexCumulative = true;
      }
    }
  }
  const dropAcp = anyAcpRow && hasExplicit;
  const dropCodexCum = anyCodexCumRow && (hasHost || hasAcp);
  if (!dropAcp && !dropCodexCum && !hasCodexCumulative) return requests;
  if (!dropAcp && !dropCodexCum) return requests;
  return requests.filter((r) => {
    const source = r.tokenSource ?? r.source;
    if (source === "acp") return !hasExplicit;
    if (source === "codex_cumulative") return !hasHost && !hasAcp;
    return true;
  });
}

/** Reconcile one session's requests against its lifetime snapshots without building unused summary objects.
 * Returns true when a session-lifetime snapshot wins for the session. */
export function reconcileSessionRequests(
  requests: readonly UsageRequest[],
  snapshots: readonly UsageSessionCost[],
  onRequest: (row: UsageRequest, pricing: "request" | "session" | "none") => void,
): boolean {
  let snapshotPriority = -Infinity;
  for (let i = 0; i < snapshots.length; i++) {
    const p = sourcePriority[snapshots[i]!.source];
    if (p > snapshotPriority) snapshotPriority = p;
  }
  const rows = reconciledRequests(requests);
  const hasSnapshot = snapshots.length > 0;
  const preferSnapshot =
    hasSnapshot &&
    !rows.every(
      (r) =>
        r.source === rows[0]!.source &&
        sourcePriority[r.source] > snapshotPriority &&
        r.costAmount != null &&
        r.costCurrency &&
        r.costProvenance,
    );
  let winningPriority = hasSnapshot ? snapshotPriority : -Infinity;
  let sessionLifetimeWon = hasSnapshot;
  if (!preferSnapshot) {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      if (r.costAmount != null && r.costCurrency && r.costProvenance) {
        const p = sourcePriority[r.source];
        if (p > winningPriority) {
          winningPriority = p;
          sessionLifetimeWon = false;
        }
      }
    }
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const priced =
      row.costAmount != null &&
      row.costCurrency &&
      row.costProvenance &&
      sourcePriority[row.source] === winningPriority;
    onRequest(row, preferSnapshot ? "session" : priced ? "request" : "none");
  }
  return sessionLifetimeWon;
}

/** Fallback is per session. Never add a lifetime snapshot to its underlying requests. */
export function usageTotals(
  requests: readonly UsageRequest[],
  snapshots: readonly UsageSessionCost[] = [],
  turns: readonly AgentTurnRecord[] = [],
  sessions: readonly AcpUsage[] = [],
  /** Inspect the same winning measurements before aggregating by day or account. */
  onRequest?: (row: UsageRequest, pricing: "request" | "session" | "none") => void,
): UsageTotals {
  const counts: Partial<UsageTotals>[] = [];
  const ledgerRefs = new Set<string>();
  const measured = new Set<string>();
  const costs = new Map<string, { priority: number; rows: UsageCostTotal[] }>();
  const add = (ref: string, priority: number, row: UsageCostTotal) => {
    const prior = costs.get(ref);
    if (!prior || priority > prior.priority) costs.set(ref, { priority, rows: [row] });
    else if (priority === prior.priority) prior.rows.push(row);
  };
  for (const s of snapshots) {
    add(s.sessionRef, sourcePriority[s.source], { amount: s.costAmount, currency: s.currency, costProvenance: s.costProvenance, sessionLifetime: true });
  }
  const bySession = new Map<string, UsageRequest[]>();
  for (const r of requests) {
    const group = bySession.get(r.sessionRef);
    if (group) group.push(r);
    else bySession.set(r.sessionRef, [r]);
  }
  for (const [ref, group] of bySession) {
    const rows = reconciledRequests(group);
    const snapshot = costs.get(ref);
    // Partial per-request prices cannot stand in for a lifetime snapshot.
    const preferSnapshot = snapshot && !rows.every(r => r.source === rows[0]!.source &&
      sourcePriority[r.source] > snapshot.priority && r.costAmount != null && r.costCurrency && r.costProvenance);
    for (const r of rows) {
      if (hasTokens(r)) {
        counts.push({ ...r, tokens: r.totalTokens });
        ledgerRefs.add(ref);
      }
      if (!preferSnapshot && r.costAmount != null && r.costCurrency && r.costProvenance) {
        add(ref, sourcePriority[r.source], { amount: r.costAmount, currency: r.costCurrency, costProvenance: r.costProvenance });
      }
    }
    if (onRequest) {
      const priority = costs.get(ref)?.priority;
      for (const row of rows) {
        const priced = row.costAmount != null && row.costCurrency && row.costProvenance && sourcePriority[row.source] === priority;
        onRequest(row, preferSnapshot ? "session" : priced ? "request" : "none");
      }
    }
  }
  for (const t of turns) {
    if (!ledgerRefs.has(t.sessionRef) && t.totalTokens != null) {
      counts.push({ ...t, tokens: t.totalTokens });
      measured.add(t.sessionRef);
    }
    if (t.costAmount != null && t.costCurrency) add(t.sessionRef, 0, { amount: t.costAmount, currency: t.costCurrency, costProvenance: "reported" });
  }
  for (const s of sessions) {
    if (!ledgerRefs.has(s.sessionRef) && !measured.has(s.sessionRef)) counts.push({ tokens: s.totalTokens });
    if (s.cost) add(s.sessionRef, -1, { ...s.cost, costProvenance: "reported", sessionLifetime: true });
  }
  return { ...sumTokens(counts), costs: sumCosts([...costs.values()].flatMap(group => group.rows)) };
}
