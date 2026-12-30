import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { readConfig } from "../../config/file.js";
import { stmt, tx } from "../db.js";
import { Hub } from "../hub.js";
import { openSqlite } from "../sqlite.js";
import { attributeRequest, usageBindings, type UsageAttribution } from "./usage-attribution.js";
import type { KnownBinding } from "./config.js";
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
export interface UsageRequest extends Observation, TokenCounts, UsageAttribution {
  requestKey: string;
  /** Counts may come from a different source than the winning price. */
  tokenSource?: Observation["source"] | "codex_cumulative" | null;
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

/** A newer unknown-model observation invalidates a previously complete snapshot. */
export type SessionCostUpdate = UsageSessionCost | (Observation & { source: "claude_transcript"; currency: "USD"; costAmount: null });

export function requestKeyOf(harness: string, sessionRef: string, id: string): string {
  // Claude copies globally identified messages into forked transcripts.
  const identity = harness === "claude_code" ? `claude_code:${id}` : `${harness}:${sessionRef}:${id}`;
  return createHash("sha256").update(identity).digest("hex");
}

export function usageModel(value: unknown): string | null {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value) ? value : null;
}

export function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export interface UsageWriteOptions {
  readonly hub?: Hub;
  readonly budgetCapture?: boolean;
}

// A failed write leaves a collector's cursor untouched. Hooks and ACP may safely ignore it.
function write(home: string, apply: (db: DatabaseSync) => void, options?: UsageWriteOptions): boolean {
  try {
    const enabled = options?.budgetCapture ?? readConfig(home).config.telemetry.budgetCapture;
    if (!enabled) return false;
    if (options?.hub) {
      tx(options.hub.db, () => apply(options.hub!.db));
      return true;
    }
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

const measurementColumns = `request_key AS requestKey, harness, session_ref AS sessionRef, observed_at AS observedAt,
  model, input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens, cache_write_tokens AS cacheWriteTokens,
  output_tokens AS outputTokens, reasoning_tokens AS reasoningTokens, total_tokens AS totalTokens,
  source, token_source AS tokenSource, cost_amount AS costAmount, cost_currency AS costCurrency, cost_provenance AS costProvenance`;

export const requestColumns = `${measurementColumns},
  provider_id AS providerId, account_id AS accountId, workspace_slug AS workspaceSlug`;

function larger(a: number | null, b: number | null) {
  return a === null ? b : b === null ? a : Math.max(a, b);
}

export function hasTokens(row: TokenCounts) {
  return row.totalTokens != null || row.inputTokens != null || row.outputTokens != null ||
    row.cacheReadTokens != null || row.cacheWriteTokens != null || row.reasoningTokens != null;
}

function tokenPriority(row: UsageRequest) {
  if (!hasTokens(row)) return -1;
  const source = row.tokenSource ?? row.source;
  return source === "codex_cumulative" ? 0 : sourcePriority[source];
}

/** Merge streaming counts only within a source. A correction can lower any count. */
function mergeCounts(previous: UsageRequest, next: UsageRequest): TokenCounts {
  const inputTokens = larger(previous.inputTokens, next.inputTokens);
  const outputTokens = larger(previous.outputTokens, next.outputTokens);
  const cacheReadTokens = larger(previous.cacheReadTokens, next.cacheReadTokens);
  const cacheWriteTokens = larger(previous.cacheWriteTokens, next.cacheWriteTokens);
  return {
    inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    reasoningTokens: larger(previous.reasoningTokens, next.reasoningTokens),
    totalTokens: (next.tokenSource ?? next.source) === "claude_transcript"
      ? (inputTokens ?? 0) + (outputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
      : larger(previous.totalTokens, next.totalTokens),
  };
}

function merge(previous: UsageRequest, next: UsageRequest): UsageRequest {
  const same = previous.source === next.source;
  const preferNext = same ? next.observedAt >= previous.observedAt : sourcePriority[next.source] > sourcePriority[previous.source];
  const [winner, other] = preferNext ? [next, previous] : [previous, next];
  const price = winner.costAmount == null && same ? other : winner;
  const tokens = tokenPriority(winner) >= tokenPriority(other) ? winner : other;
  const counts = tokenPriority(winner) === tokenPriority(other) ? mergeCounts(previous, next) : tokens;
  // Keep the original attribution even when a copied message is re-stamped by a fork.
  const owner = same && previous.sessionRef !== next.sessionRef ? previous : winner;
  const fallback = previous.sessionRef === next.sessionRef ? other : owner;
  const compatible = (!owner.providerId || owner.providerId === fallback.providerId) &&
    (!owner.accountId || owner.accountId === fallback.accountId);
  return {
    ...winner, sessionRef: owner.sessionRef, observedAt: owner.observedAt, model: winner.model ?? other.model,
    providerId: owner.providerId ?? (compatible ? fallback.providerId : null),
    accountId: owner.accountId ?? (compatible ? fallback.accountId : null),
    workspaceSlug: owner.workspaceSlug ?? fallback.workspaceSlug,
    tokenSource: tokens.tokenSource ?? tokens.source,
    inputTokens: counts.inputTokens, outputTokens: counts.outputTokens, cacheReadTokens: counts.cacheReadTokens,
    cacheWriteTokens: counts.cacheWriteTokens, reasoningTokens: counts.reasoningTokens, totalTokens: counts.totalTokens,
    costAmount: price.costAmount, costCurrency: price.costCurrency, costProvenance: price.costProvenance,
  };
}

function assertIdentity(row: Observation) {
  if (!HARNESS_PATTERN.test(row.harness) || !/^[a-f0-9]{16}$/.test(row.sessionRef)) throw new Error("Invalid usage identity");
}

export function recordUsageRequests(
  home: string,
  rows: readonly UsageRequest[],
  replaceCodexSession?: string,
  directory?: KnownBinding | null,
  options?: UsageWriteOptions,
): boolean {
  if (!rows.length) return true;
  return write(home, db => {
    // Rebuild a rewritten rollout atomically, preserving any authoritative host corrections.
    const prior = new Map<string, UsageAttribution>();
    if (replaceCodexSession) {
      const removed = stmt(db, `DELETE FROM usage_requests WHERE session_ref=? AND source='codex_rollout'
        RETURNING request_key AS requestKey, provider_id AS providerId, account_id AS accountId, workspace_slug AS workspaceSlug`);
      for (const old of removed.all(replaceCodexSession) as unknown as (UsageAttribution & { requestKey: string })[]) {
        prior.set(old.requestKey, old);
      }
    }
    const bindings = usageBindings(db, [...new Set(rows.map(r => r.sessionRef))]);
    const get = stmt(db, `SELECT ${requestColumns} FROM usage_requests WHERE request_key = ?`);
    const put = stmt(db, `INSERT OR REPLACE INTO usage_requests
      (request_key, harness, session_ref, observed_at, model, input_tokens, cache_read_tokens, cache_write_tokens,
       output_tokens, reasoning_tokens, total_tokens, source, token_source, cost_amount, cost_currency, cost_provenance,
       provider_id, account_id, workspace_slug)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const row of rows) {
      assertIdentity(row);
      if (!/^[a-f0-9]{64}$/.test(row.requestKey)) throw new Error("Invalid usage request digest");
      const existing = get.get(row.requestKey) as unknown as UsageRequest | undefined;
      const merged = existing ? merge(existing, row) : { ...row, ...prior.get(row.requestKey) };
      const attempts = bindings.get(merged.sessionRef) ?? [];
      const r = attributeRequest(merged, attempts);
      if (directory && !r.accountId && !r.providerId && r.sessionRef === row.sessionRef &&
          !attempts.some(a => a.accountId || a.providerId)) {
        r.providerId = directory.provider;
        r.accountId = directory.accountRef;
      }
      put.run(r.requestKey, r.harness, r.sessionRef, r.observedAt, usageModel(r.model), r.inputTokens, r.cacheReadTokens,
        r.cacheWriteTokens, r.outputTokens, r.reasoningTokens, r.totalTokens, r.source,
        hasTokens(r) && r.tokenSource !== r.source ? r.tokenSource ?? null : null, r.costAmount ?? null,
        r.costCurrency ?? null, r.costProvenance ?? null, r.providerId ?? null, r.accountId ?? null, r.workspaceSlug ?? null);
    }
  }, options);
}

export function recordUsageSessionCosts(home: string, rows: readonly SessionCostUpdate[]): boolean {
  if (!rows.length) return true;
  return write(home, db => {
    const clear = db.prepare(`DELETE FROM usage_session_costs
      WHERE harness=? AND session_ref=? AND source=? AND currency=? AND observed_at <= ?`);
    const put = db.prepare(`INSERT INTO usage_session_costs
      (harness, session_ref, source, currency, observed_at, cost_amount, cost_provenance)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(harness, session_ref, source, currency) DO UPDATE SET
        observed_at = excluded.observed_at, cost_amount = excluded.cost_amount, cost_provenance = excluded.cost_provenance
      WHERE excluded.observed_at >= observed_at`);
    for (const r of rows) {
      assertIdentity(r);
      if (r.costAmount === null) clear.run(r.harness, r.sessionRef, r.source, r.currency, r.observedAt);
      else put.run(r.harness, r.sessionRef, r.source, r.currency, r.observedAt, r.costAmount, r.costProvenance);
    }
  });
}

export interface UsageLedger {
  requests: UsageRequest[];
  sessionCosts: UsageSessionCost[];
}

export function readUsageLedger(home: string, filter: { sinceIso?: string; untilIso?: string; sessionRefs?: readonly string[]; lifetimeCosts?: boolean } = {}): UsageLedger {
  const empty = { requests: [], sessionCosts: [] };
  const path = join(home, "hub.db");
  try {
    if (filter.sessionRefs?.length === 0 || !existsSync(path) || !readConfig(home).config.telemetry.budgetCapture) return empty;
    const db = openSqlite(path, { readOnly: true });
    try {
      // Reads never migrate the user's hub. Older ledgers still have all of the measurements.
      const columns = db.prepare("SELECT 1 FROM pragma_table_info('usage_requests') WHERE name='account_id'").get()
        ? requestColumns : measurementColumns;
      const where: string[] = [];
      const params: string[] = [];
      if (filter.sessionRefs) { where.push("session_ref IN (SELECT value FROM json_each(?))"); params.push(JSON.stringify(filter.sessionRefs)); }
      const suffix = () => `${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY observed_at`;
      const costFilter = filter.lifetimeCosts ? { sql: suffix(), params: [...params] } : null;
      if (filter.sinceIso) { where.push("observed_at >= ?"); params.push(filter.sinceIso); }
      if (filter.untilIso) { where.push("observed_at <= ?"); params.push(filter.untilIso); }
      return {
        requests: db.prepare(`SELECT ${columns} FROM usage_requests ${suffix()}`).all(...params) as unknown as UsageRequest[],
        sessionCosts: db.prepare(`SELECT harness, session_ref AS sessionRef, source, currency, observed_at AS observedAt,
          cost_amount AS costAmount, cost_provenance AS costProvenance FROM usage_session_costs ${costFilter?.sql ?? suffix()}`).all(...(costFilter?.params ?? params)) as unknown as UsageSessionCost[],
      };
    } finally { db.close(); }
  } catch {
    return empty; // missing, busy or pre-ledger hub
  }
}
