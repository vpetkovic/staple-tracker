import type { DatabaseSync } from "node:sqlite";
import { stmt } from "../db.js";

export interface UsageAttribution {
  providerId?: string | null;
  accountId?: string | null;
  workspaceSlug?: string | null;
}

interface Binding extends Required<UsageAttribution> {
  startedAt: string;
  endedAt: string | null;
  sessionRef: string;
}

/** Presence materializes ownAttempts' EFFECTIVE_BINDING, including hook-attached sessions.
 * Index it once per batch. Never reinterpret past usage using today's harness settings. */
export function usageBindings(db: DatabaseSync, refs?: readonly string[]) {
  const index = new Map<string, Binding[]>();
  const rows = stmt(db, `SELECT s.value AS sessionRef, p.workspace AS workspaceSlug,
    p.provider AS providerId, p.account_ref AS accountId, p.started_at AS startedAt, p.ended_at AS endedAt
    FROM attempt_presence p, json_each(p.session_refs) s
    ${refs ? "WHERE s.value IN (SELECT value FROM json_each(?))" : ""}`);
  for (const row of rows.iterate(...(refs ? [JSON.stringify(refs)] : [])) as unknown as Iterable<Binding>) {
    const matches = index.get(row.sessionRef) ?? [];
    matches.push(row);
    index.set(row.sessionRef, matches);
  }
  return index;
}

/** Keep only facts the overlapping bindings agree on. A partial host identity
 * cannot acquire the missing half from a different provider or account. */
export function attributeRequest<T extends UsageAttribution & { observedAt: string }>(row: T, bindings: readonly Binding[]): T {
  if (bindings.length === 0) return row;
  const active = bindings.filter(b => b.startedAt <= row.observedAt && (!b.endedAt || row.observedAt <= b.endedAt));
  const first = active[0];
  if (!first) return row;
  const conflicts = active.some(b =>
    (row.providerId && b.providerId && row.providerId !== b.providerId) ||
    (row.accountId && b.accountId && row.accountId !== b.accountId) ||
    (row.workspaceSlug && b.workspaceSlug && row.workspaceSlug !== b.workspaceSlug));
  if (conflicts) return row;
  const accountCompatible = active.every(b =>
    (!row.providerId || row.providerId === b.providerId) && (!row.accountId || row.accountId === b.accountId));
  const providerId = accountCompatible && active.every(b => b.providerId === first.providerId) ? first.providerId : null;
  const accountId = accountCompatible && active.every(b => b.providerId === first.providerId && b.accountId === first.accountId) ? first.accountId : null;
  const workspaceSlug = active.every(b => b.workspaceSlug === first.workspaceSlug) ? first.workspaceSlug : null;
  return { ...row, providerId: row.providerId ?? providerId, accountId: row.accountId ?? accountId, workspaceSlug: row.workspaceSlug ?? workspaceSlug };
}
