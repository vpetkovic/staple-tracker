import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readConfig } from "../../config/file.js";
import { tx } from "../db.js";
import { Hub } from "../hub.js";
import { openSqlite } from "../sqlite.js";
import { HARNESS_PATTERN } from "./formats.js";

export const sourcePriority = { host: 3, acp: 2, claude_transcript: 1, codex_rollout: 1 };
export const costProvenances = ["reported", "api_equivalent", "model_priced"] as const;
export type CostProvenance = typeof costProvenances[number];

interface Observation {
  harness: string;
  sessionRef: string;
  observedAt: string;
  source: keyof typeof sourcePriority;
}
export interface TokenCounts {
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
}
export interface UsageRequest extends Observation, TokenCounts {
  requestKey: string;
  model: string | null;
  costAmount?: number | null;
  costCurrency?: string | null;
  costProvenance?: CostProvenance | null;
}
export interface UsageSessionCost extends Observation {
  currency: string;
  costAmount: number;
  costProvenance: CostProvenance;
}

export function requestKeyOf(harness: string, sessionRef: string, id: string): string {
  return createHash("sha256").update(`${harness}:${sessionRef}:${id}`).digest("hex");
}

export function usageModel(value: unknown): string | null {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value) ? value : null;
}

export function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// A failed write leaves a collector's cursor untouched. Hooks and ACP may safely ignore it.
function write(home: string, apply: (db: DatabaseSync) => void): boolean {
  try {
    if (!readConfig(home).config.telemetry.budgetCapture) return false;
    const hub = Hub.openAt(home);
    try {
      tx(hub.db, () => apply(hub.db));
      return true;
    } finally {
      hub.close();
    }
  } catch {
    return false;
  }
}

const requestColumns = `request_key AS requestKey, harness, session_ref AS sessionRef, observed_at AS observedAt,
  model, input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens, cache_write_tokens AS cacheWriteTokens,
  output_tokens AS outputTokens, reasoning_tokens AS reasoningTokens, total_tokens AS totalTokens,
  source, cost_amount AS costAmount, cost_currency AS costCurrency, cost_provenance AS costProvenance`;

function larger(a: number | null, b: number | null) {
  return a === null ? b : b === null ? a : Math.max(a, b);
}

/** A replay may supply partial counts. A higher-priority correction can also lower a count. */
function merge(previous: UsageRequest, next: UsageRequest): UsageRequest {
  const [early, late] = previous.observedAt > next.observedAt ? [next, previous] : [previous, next];
  const price = late.costAmount == null ? early : late;
  const inputTokens = larger(early.inputTokens, late.inputTokens);
  const outputTokens = larger(early.outputTokens, late.outputTokens);
  const cacheReadTokens = larger(early.cacheReadTokens, late.cacheReadTokens);
  const cacheWriteTokens = larger(early.cacheWriteTokens, late.cacheWriteTokens);
  return {
    ...late, model: late.model ?? early.model,
    inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    reasoningTokens: larger(early.reasoningTokens, late.reasoningTokens),
    totalTokens: late.source === "claude_transcript"
      ? (inputTokens ?? 0) + (outputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
      : larger(early.totalTokens, late.totalTokens),
    costAmount: price.costAmount, costCurrency: price.costCurrency, costProvenance: price.costProvenance,
  };
}

function assertIdentity(row: Observation) {
  if (!HARNESS_PATTERN.test(row.harness) || !/^[a-f0-9]{16}$/.test(row.sessionRef)) throw new Error("Invalid usage identity");
}

export function recordUsageRequests(home: string, rows: readonly UsageRequest[], replaceCodexSession?: string): boolean {
  if (!rows.length) return true;
  return write(home, db => {
    // Rebuild a rewritten rollout atomically, preserving any authoritative host corrections.
    if (replaceCodexSession) db.prepare("DELETE FROM usage_requests WHERE session_ref=? AND source='codex_rollout'").run(replaceCodexSession);
    const get = db.prepare(`SELECT ${requestColumns} FROM usage_requests WHERE request_key = ?`);
    const put = db.prepare(`INSERT OR REPLACE INTO usage_requests
      (request_key, harness, session_ref, observed_at, model, input_tokens, cache_read_tokens, cache_write_tokens,
       output_tokens, reasoning_tokens, total_tokens, source, cost_amount, cost_currency, cost_provenance)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const row of rows) {
      assertIdentity(row);
      if (!/^[a-f0-9]{64}$/.test(row.requestKey)) throw new Error("Invalid usage request digest");
      const existing = get.get(row.requestKey) as unknown as UsageRequest | undefined;
      if (existing && sourcePriority[existing.source] > sourcePriority[row.source]) continue;
      const r = existing?.source === row.source ? merge(existing, row) : row;
      put.run(r.requestKey, r.harness, r.sessionRef, r.observedAt, usageModel(r.model), r.inputTokens, r.cacheReadTokens,
        r.cacheWriteTokens, r.outputTokens, r.reasoningTokens, r.totalTokens, r.source, r.costAmount ?? null,
        r.costCurrency ?? null, r.costProvenance ?? null);
    }
  });
}

export function recordUsageSessionCosts(home: string, rows: readonly UsageSessionCost[]): boolean {
  if (!rows.length) return true;
  return write(home, db => {
    const put = db.prepare(`INSERT INTO usage_session_costs
      (harness, session_ref, source, currency, observed_at, cost_amount, cost_provenance)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(harness, session_ref, source, currency) DO UPDATE SET
        observed_at = excluded.observed_at, cost_amount = excluded.cost_amount, cost_provenance = excluded.cost_provenance
      WHERE excluded.observed_at >= observed_at`);
    for (const r of rows) {
      assertIdentity(r);
      put.run(r.harness, r.sessionRef, r.source, r.currency, r.observedAt, r.costAmount, r.costProvenance);
    }
  });
}

export interface UsageLedger {
  requests: UsageRequest[];
  sessionCosts: UsageSessionCost[];
}

export function readUsageLedger(home: string, filter: { sinceIso?: string; untilIso?: string; sessionRefs?: readonly string[] } = {}): UsageLedger {
  const empty = { requests: [], sessionCosts: [] };
  const path = join(home, "hub.db");
  try {
    if (filter.sessionRefs?.length === 0 || !existsSync(path) || !readConfig(home).config.telemetry.budgetCapture) return empty;
    const db = openSqlite(path, { readOnly: true });
    try {
      const where: string[] = [];
      const params: string[] = [];
      if (filter.sinceIso) { where.push("observed_at >= ?"); params.push(filter.sinceIso); }
      if (filter.untilIso) { where.push("observed_at <= ?"); params.push(filter.untilIso); }
      if (filter.sessionRefs) { where.push("session_ref IN (SELECT value FROM json_each(?))"); params.push(JSON.stringify(filter.sessionRefs)); }
      const suffix = `${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY observed_at`;
      return {
        requests: db.prepare(`SELECT ${requestColumns} FROM usage_requests ${suffix}`).all(...params) as unknown as UsageRequest[],
        sessionCosts: db.prepare(`SELECT harness, session_ref AS sessionRef, source, currency, observed_at AS observedAt,
          cost_amount AS costAmount, cost_provenance AS costProvenance FROM usage_session_costs ${suffix}`).all(...params) as unknown as UsageSessionCost[],
      };
    } finally { db.close(); }
  } catch {
    return empty; // missing, busy or pre-ledger hub
  }
}
