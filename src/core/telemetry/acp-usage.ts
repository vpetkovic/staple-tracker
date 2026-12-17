import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readConfig } from "../../config/file.js";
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
export function recordAcpUsage(home: string, harness: string, sessionRef: string, event: { snapshot: Record<string, unknown>; patch?: boolean } | { usage: unknown }): void {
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
      .run(sessionRef, harness, new Date().toISOString(), JSON.stringify(window) ?? null,
        JSON.stringify(price) ?? null, JSON.stringify(tokens) ?? null, tokens ? 1 : 0, tokens?.totalTokens ?? null, clearCost ? 1 : 0);
  } finally {
    hub.close();
  }
}

/** Session-wide snapshots, even when several attempts share a session. Never attempt burn. */
export function readAcpUsage(home: string, refs?: readonly string[]): AcpUsage[] {
  const path = join(home, "hub.db");
  if (refs?.length === 0 || !existsSync(path)) return [];
  const db = openSqlite(path, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='acp_usage'").get()) return [];
    const filter = JSON.stringify(refs) ?? null;
    const rows = db.prepare(`SELECT session_ref AS sessionRef, harness, observed_at AS observedAt,
      context, cost, last_turn AS lastTurn, reported_turns AS reportedTurns, total_tokens AS totalTokens
      FROM acp_usage WHERE (? IS NULL OR session_ref IN (SELECT value FROM json_each(?)))
      ORDER BY observed_at DESC, session_ref LIMIT 100`).all(filter, filter);
    return rows.map((row) => {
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
