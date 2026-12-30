import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod/v4";
import { writeFileAtomic } from "../../config/atomic.js";
import { stmt } from "../db.js";
import { acquireFileLock, inspectFileLock } from "../file-lock.js";
import { journalFor } from "../journal.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { publicEventNames, type PublicEvent, type PublicEventName } from "./events.js";
import { contributionNameSchema, pluginIdSchema } from "./ids.js";
import { pluginDirectory } from "./inventory.js";
import { localEvents, type EventRow } from "./local-origin.js";
import { parsePluginJson } from "./manifest.js";
import { pluginPaths } from "./paths.js";
import { assertWorkspaceKey } from "./workspace-key.js";

const position = z.int().nonnegative();
const schema = z.strictObject({
  format: z.literal(1), seq: position, dedupKey: z.string().nullable(), deviceId: z.string().nullable(),
  // First eligible row for each approved event is strictly after this point.
  approvedAfter: z.partialRecord(z.enum(publicEventNames), position).optional(),
  // One status row can yield a second delivery. Null means the row is complete.
  after: z.enum(publicEventNames).nullable(), failures: position, paused: z.boolean(), nextAttempt: position,
});
export type Cursor = z.infer<typeof schema>;
export const ready = { failures: 0, paused: false, nextAttempt: 0 };

export function cursorFile(key: string, id: string, name: string) {
  assertWorkspaceKey(key);
  if (!pluginIdSchema.safeParse(id).success || !contributionNameSchema.safeParse(name).success)
    throw new StapleError("validation", "Use a plugin id and subscription separated by a slash.");
  const paths = pluginPaths();
  const dir = join(paths.cursors, key, id);
  const path = join(dir, name + ".json");
  const lockPath = join(paths.locks, "cursor-" + key + "." + id + "." + name + ".lock");
  return {
    path,
    lock() {
      pluginDirectory(paths, paths.locks, true);
      return acquireFileLock(lockPath);
    },
    inspectLock() {
      if (pluginDirectory(paths, paths.locks) && lstatSync(lockPath, { throwIfNoEntry: false })?.isFile())
        return inspectFileLock(lockPath);
    },
    read(): Cursor | undefined {
      const stat = pluginDirectory(paths, dir) && lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return;
      try {
        if (stat.isFile() && stat.size <= 65536) return schema.parse(parsePluginJson(readFileSync(path, "utf8")));
      } catch { /* Keep raw file contents out of diagnostics. */ }
      throw new StapleError("validation", "Cannot read the cursor for " + id + "/" + name + ". Check the file or reset the subscription.");
    },
    save(cursor: Cursor) {
      pluginDirectory(paths, dir, true);
      writeFileAtomic(path, JSON.stringify(schema.parse(cursor)) + "\n", { mode: 0o600, dirMode: 0o700 });
    },
  };
}

function point(store: WorkspaceStore, seq?: number) {
  return stmt(store.db, `SELECT head, COALESCE(?, head) AS seq, e.seq AS rowSeq, e.dedup_key AS dedupKey
    FROM (SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'events'), 0) AS head)
    LEFT JOIN events e ON e.seq = COALESCE(?, head)`)
    .get(seq ?? null, seq ?? null) as { head: number; seq: number; rowSeq: number | null; dedupKey: string | null };
}

export function cursorAt(store: WorkspaceStore, position?: number): Cursor {
  const { head, seq, dedupKey } = point(store, position);
  if (!Number.isSafeInteger(seq) || seq < 0 || seq > head)
    throw new StapleError("validation", "Choose an event sequence between 0 and " + head + ".");
  return { format: 1, seq, dedupKey, deviceId: journalFor(store.db).deviceIdentity(), after: null, ...ready };
}

export function mismatch(store: WorkspaceStore, cursor: Cursor): string | undefined {
  if (cursor.deviceId !== journalFor(store.db).deviceIdentity()) return "The workspace device changed.";
  const current = point(store, cursor.seq);
  if (current.head < cursor.seq) return "The event sequence is behind the saved cursor.";
  if (current.rowSeq !== null && cursor.dedupKey !== current.dedupKey) return "The event key at the saved cursor changed.";
}

/** Keep the backlog for continuing approvals. A newly approved event
 * starts at the current head, even if the watcher was offline at enable. */
export function withApprovals(store: WorkspaceStore, cursor: Cursor, names: PublicEventName[], replay = false): Cursor {
  const prior = cursor.approvedAfter;
  if (!replay && prior && Object.keys(prior).length === names.length && names.every(name => prior[name] !== undefined))
    return cursor;
  const head = replay ? 0 : cursorAt(store).seq;
  const approvedAfter = Object.fromEntries(names.map(name => [name, prior?.[name] ?? head]));
  return { ...cursor, approvedAfter };
}

const pageSize = 32;
export function nextDelivery(store: WorkspaceStore, cursor: Cursor, names: readonly PublicEventName[], through = Number.MAX_SAFE_INTEGER):
  { event?: PublicEvent; next: Cursor; more: boolean } {
  const rows = stmt(store.db, `SELECT seq, kind, issue_id, actor, payload, dedup_key, created_at, origin_device, origin_seq
    FROM events WHERE seq > ? AND seq <= ? ORDER BY seq LIMIT ?`)
    .all(cursor.seq - (cursor.after ? 1 : 0), through, pageSize) as unknown as EventRow[];
  let next = cursor;
  for (const row of rows) {
    const events = localEvents(store, row, cursor.deviceId).filter(event => names.includes(event.name) &&
      row.seq > (cursor.approvedAfter?.[event.name] ?? 0) &&
      (!cursor.after || row.seq !== cursor.seq || publicEventNames.indexOf(event.name) > publicEventNames.indexOf(cursor.after)));
    const event = events[0];
    next = { ...cursor, ...ready, seq: row.seq, dedupKey: row.dedup_key, after: event && events.length > 1 ? event.name : null };
    if (event) return { event, next, more: true };
  }
  return { next, more: rows.length === pageSize };
}
