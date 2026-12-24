import type { AcpUsage } from "./acp-usage.js";
import type { AgentTurnRecord } from "./agent-turns.js";
import { sourcePriority, type CostProvenance, type TokenCounts, type UsageRequest, type UsageSessionCost } from "./usage-ledger.js";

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

/** Fallback is per session. Never add a lifetime snapshot to its underlying requests. */
export function usageTotals(
  requests: readonly UsageRequest[],
  snapshots: readonly UsageSessionCost[] = [],
  turns: readonly AgentTurnRecord[] = [],
  sessions: readonly AcpUsage[] = [],
): UsageTotals {
  const counts: Partial<UsageTotals>[] = [];
  const ledgerRefs = new Set<string>();
  const measured = new Set<string>();
  const costs = new Map<string, { priority: number; rows: UsageCostTotal[] }>();
  const add = (ref: string, priority: number, row: UsageCostTotal) => {
    const key = ref + ":" + row.currency;
    const prior = costs.get(key);
    if (!prior || priority > prior.priority) costs.set(key, { priority, rows: [row] });
    else if (priority === prior.priority && !row.sessionLifetime) prior.rows.push(row);
  };
  for (const r of requests) {
    if (r.totalTokens != null || r.inputTokens != null || r.outputTokens != null) {
      counts.push({ ...r, tokens: r.totalTokens });
      ledgerRefs.add(r.sessionRef);
    }
    if (r.costAmount != null && r.costCurrency && r.costProvenance) {
      add(r.sessionRef, sourcePriority[r.source], { amount: r.costAmount, currency: r.costCurrency, costProvenance: r.costProvenance });
    }
  }
  for (const s of snapshots) {
    add(s.sessionRef, sourcePriority[s.source], { amount: s.costAmount, currency: s.currency, costProvenance: s.costProvenance, sessionLifetime: true });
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
