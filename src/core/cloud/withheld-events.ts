/**
 * The retraction events a conflict withheld, until it is decided.
 *
 * `issue_voided` says a ticket was voided. Where a conflict withheld what that operation wrote,
 * nothing was voided here yet, so the event would be false (`reemit.ts`). It is kept instead,
 * device-local in `meta` (`withheld_event:<op>:<n>`), with the records that withheld it, and
 * written once every one of them is decided for the operation's side: dated at its origin, as it
 * would have been. A status's own events need no keeping: a decision writes a canonical
 * `status_changed` for them (`conflicts.ts`).
 *
 * An event whose side lost stays kept. Two devices can decide one record to opposite sides, and
 * the later decision in the log then replaces the earlier one here (`applyConflictOperation`);
 * the records themselves are never deleted either.
 */
import type { DatabaseSync } from "node:sqlite";
import { writeEventRow } from "../event-row.js";
import { MARKED_UNITS } from "./apply.js";
import type { RemoteOperation } from "./wire.js";

export interface WithheldEvent {
  readonly kind: string;
  readonly issueId: string;
  readonly actor: string | null;
  readonly at: string;
  readonly seq: number | null;
  readonly payload: Record<string, unknown>;
}

const PREFIX = "withheld_event:";

/**
 * Keep an event of `op` if a conflict withheld the mark it narrates or the status it moved.
 * False when none did, and the event is the caller's to write.
 */
export function keepIfWithheld(db: DatabaseSync, op: RemoteOperation, event: WithheldEvent, index: number): boolean {
  const mark = MARKED_UNITS[op.entity]?.mark.column;
  if (mark === undefined) return false;
  const conflicts = (
    db
      .prepare("SELECT id FROM sync_conflicts WHERE entity = ? AND entity_id = ? AND remote_op_id = ? AND field IN (?, 'status')")
      .all(op.entity, op.entityId, op.opId, mark) as Array<{ id: string }>
  ).map((row) => row.id);
  if (conflicts.length === 0) return false;
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING").run(
    `${PREFIX}${op.opId}:${index}`,
    JSON.stringify({ conflicts, deviceId: op.deviceId, event }),
  );
  return true;
}

/** Write every kept event whose records are all decided for its side. After any decision. */
export function releaseWithheldEvents(db: DatabaseSync): void {
  const kept = db.prepare("SELECT key, value FROM meta WHERE key GLOB ? ORDER BY key").all(`${PREFIX}*`) as Array<{ key: string; value: string }>;
  if (kept.length === 0) return;
  const forItsSide = db.prepare("SELECT 1 AS hit FROM sync_conflicts WHERE id = ? AND resolved_at IS NOT NULL AND resolution IS remote_value");
  for (const { key, value } of kept) {
    const { conflicts, deviceId, event } = JSON.parse(value) as { conflicts: string[]; deviceId: string; event: WithheldEvent };
    if (!conflicts.every((id) => forItsSide.get(id) !== undefined)) continue;
    writeEventRow(db, {
      kind: event.kind,
      issueId: event.issueId,
      actor: event.actor,
      payload: event.payload,
      createdAt: event.at,
      originDevice: deviceId,
      originSeq: event.seq,
      dedupKey: key,
    });
    db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  }
}
