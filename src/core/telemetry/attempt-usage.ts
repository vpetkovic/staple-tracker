import { join } from "node:path";
import { openSqlite } from "../sqlite.js";
import type { AttemptRecord } from "./attempt-records.js";
import { readUsageLedger, type UsageRequest } from "./usage-ledger.js";
import { usageTotals } from "./usage-totals.js";

type AttemptWindow = Pick<AttemptRecord, "id" | "startedAt" | "endedAt">;

function sharedRequests(home: string, attempt: AttemptWindow, sessionRefs: string[], requests: UsageRequest[]) {
  if (!requests.length) return false;
  try {
    const db = openSqlite(join(home, "hub.db"), { readOnly: true });
    try {
      const overlaps = db.prepare(`SELECT p.started_at, p.ended_at, s.value AS ref
        FROM attempt_presence p, json_each(p.session_refs) s
        WHERE p.attempt_id <> ? AND (p.ended_at IS NULL OR p.ended_at >= ?)
          AND s.value IN (SELECT value FROM json_each(?))`)
        .all(attempt.id, attempt.startedAt, JSON.stringify(sessionRefs)) as Array<{ started_at: string; ended_at: string | null; ref: string }>;
      return requests.some(r => overlaps.some(p => p.ref === r.sessionRef && p.started_at <= r.observedAt && (!p.ended_at || r.observedAt <= p.ended_at)));
    } finally { db.close(); }
  } catch {
    return false; // A missing or busy presence index must not hide measured usage.
  }
}

/** Attribute complete requests by observation time. Never apportion a shared request. */
export function attemptUsage(home: string, attempt: AttemptWindow, sessionRefs: string[]) {
  const { requests, sessionCosts } = readUsageLedger(home, {
    sinceIso: attempt.startedAt, untilIso: attempt.endedAt ?? new Date().toISOString(), sessionRefs, lifetimeCosts: true,
  });
  if (!requests.length && !sessionCosts.length) return null;
  const totals = usageTotals(requests);
  const lifetime = usageTotals([], sessionCosts).costs;
  return {
    ...totals, observedAt: requests.at(-1)?.observedAt ?? sessionCosts.at(-1)!.observedAt,
    shared: sharedRequests(home, attempt, sessionRefs, requests),
    cost: totals.costs.length === 1 ? totals.costs[0]! : null,
    sessionCost: lifetime.length === 1 ? lifetime[0]! : null,
  };
}
