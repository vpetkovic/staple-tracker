import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readConfig } from "../../config/file.js";
import { recordUsageRequests, recordUsageSessionCosts, requestKeyOf } from "./usage-ledger.js";
import { Hub } from "../hub.js";
import { openSqlite } from "../sqlite.js";

// ACP v1 PromptResponse.usage and v2 idle usage are optional. Project only specified
// fields: even _meta can contain sensitive data. Never sum overlapping token categories.
const count = z.number().int().safe().nonnegative();
const turn = z.object({
  totalTokens: count, inputTokens: count, outputTokens: count,
  thoughtTokens: count.nullish(), cachedReadTokens: count.nullish(), cachedWriteTokens: count.nullish(),
});
const context = z.object({ used: count, size: count.positive() });
const contextPatch = z.object({ used: count.nullish(), size: count.positive().nullish() });
const cost = z.object({ amount: z.number().finite().nonnegative(), currency: z.string().regex(/^[A-Z]{3}$/) });

export interface AcpUsage {
  harness: string;
  sessionRef: string;
  observedAt: string;
  context: { used: number | null; size: number | null } | null;
  cost: z.infer<typeof cost> | null;
  lastTurn: z.infer<typeof turn> | null;
  reportedTurns: number;
  totalTokens: number | null;
}

/** Re-read consent on each observation. Snapshot fields are independent of turn totals. */
export function recordAcpUsage(home: string, harness: string, sessionRef: string, event: { snapshot: Record<string, unknown>; patch?: boolean } | { usage: unknown }, bridge?: { requestId?: string; model?: string }): void {
  if (!readConfig(home).config.telemetry.budgetCapture) return;
  // V2 usage_update is a patch. Merge in SQLite so concurrent observers cannot
  // overwrite each other's fields. A null clears a field, omission preserves it.
  const snapshot = "snapshot" in event ? event.snapshot : undefined;
  const patch = "patch" in event && event.patch;
  const fields = (patch ? contextPatch : context).safeParse(snapshot).data;
  const window = fields && Object.keys(fields).length ? fields : undefined;
  const price = cost.safeParse(snapshot?.cost).data;
  const clearCost = patch && snapshot?.cost === null;
  const tokens = "usage" in event ? turn.safeParse(event.usage).data : undefined;
  if (!window && !price && !clearCost && !tokens) return;
  const observedAt = new Date().toISOString();
  const hub = Hub.openAt(home);
  try {
    hub.db.prepare(`INSERT INTO acp_usage
      (session_ref, harness, observed_at, context, cost, last_turn, reported_turns, total_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_ref) DO UPDATE SET
        observed_at = excluded.observed_at,
        context = CASE WHEN excluded.context IS NULL THEN context
                       ELSE json_patch(coalesce(context, '{}'), excluded.context) END,
        cost = CASE WHEN ? THEN NULL ELSE coalesce(excluded.cost, cost) END,
        last_turn = coalesce(excluded.last_turn, last_turn),
        reported_turns = reported_turns + excluded.reported_turns,
        total_tokens = CASE WHEN excluded.total_tokens IS NULL THEN total_tokens
                          ELSE coalesce(total_tokens, 0) + excluded.total_tokens END`)
      .run(sessionRef, harness, observedAt, JSON.stringify(window) ?? null,
        JSON.stringify(price) ?? null, JSON.stringify(tokens) ?? null, tokens ? 1 : 0, tokens?.totalTokens ?? null, clearCost ? 1 : 0);
    if (clearCost) hub.db.prepare("DELETE FROM usage_session_costs WHERE source = 'acp' AND session_ref = ?").run(sessionRef);
  } finally {
    hub.close();
  }
  if (!bridge) return;
  const common = { harness, sessionRef, source: "acp" as const, observedAt };
  if (price) recordUsageSessionCosts(home, [{ ...common, currency: price.currency, costAmount: price.amount, costProvenance: "reported" }]);
  if (tokens && bridge.requestId) recordUsageRequests(home, [{
    ...common, requestKey: requestKeyOf(harness, sessionRef, bridge.requestId), model: bridge.model ?? null,
    inputTokens: Math.max(0, tokens.inputTokens - (tokens.cachedReadTokens ?? 0) - (tokens.cachedWriteTokens ?? 0)),
    cacheReadTokens: tokens.cachedReadTokens ?? null, cacheWriteTokens: tokens.cachedWriteTokens ?? null,
    outputTokens: tokens.outputTokens, reasoningTokens: tokens.thoughtTokens ?? null, totalTokens: tokens.totalTokens,
  }]);
}

/** Session-wide snapshots, even when several attempts share a session. Never attempt burn. */
export function readAcpUsage(home: string, refs?: readonly string[]): AcpUsage[] {
  return readSessions(home, refs);
}

/** An ACP context patch can refresh observed_at days after the last measured turn.
 * Only pre-ledger sessions may fall back to lifetime counts on the Usage page. */
export function readAcpWindow(home: string, sinceIso: string) {
  const legacy = new Set<string>();
  const sessions = readSessions(home, undefined, sinceIso, legacy);
  return { sessions, legacy };
}

function readSessions(home: string, refs?: readonly string[], sinceIso?: string, legacy?: Set<string>): AcpUsage[] {
  const path = join(home, "hub.db");
  if (refs?.length === 0 || !existsSync(path)) return [];
  const db = openSqlite(path, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='acp_usage'").get()) return [];
    const filter = JSON.stringify(refs) ?? null;
    const hasLedger = sinceIso && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage_requests'").get();
    const legacyCheck = hasLedger ? `
      NOT EXISTS (SELECT 1 FROM usage_requests r WHERE r.session_ref = acp_usage.session_ref AND r.source = 'acp')
      AND NOT EXISTS (SELECT 1 FROM usage_session_costs c WHERE c.session_ref = acp_usage.session_ref AND c.source = 'acp')` : "1";
    const rows = db.prepare(`SELECT session_ref AS sessionRef, harness, observed_at AS observedAt, ${legacyCheck} AS legacy,
      context, cost, last_turn AS lastTurn, reported_turns AS reportedTurns, total_tokens AS totalTokens
      FROM acp_usage WHERE (? IS NULL OR session_ref IN (SELECT value FROM json_each(?)))
      AND (? IS NULL OR observed_at >= ?)
      ORDER BY observed_at DESC, session_ref LIMIT ?`).all(filter, filter, sinceIso ?? null, sinceIso ?? null, sinceIso ? -1 : 100);
    return rows.map((row) => {
      if (row.legacy) legacy?.add(String(row.sessionRef));
      const window = contextPatch.nullable().parse(JSON.parse(String(row.context)));
      return {
        harness: String(row.harness), sessionRef: String(row.sessionRef), observedAt: String(row.observedAt),
        context: window?.used == null && window?.size == null ? null : { used: window.used ?? null, size: window.size ?? null },
        cost: JSON.parse(String(row.cost)), lastTurn: JSON.parse(String(row.lastTurn)),
        reportedTurns: Number(row.reportedTurns), totalTokens: row.totalTokens === null ? null : Number(row.totalTokens),
      };
    });
  } finally {
    db.close();
  }
}
