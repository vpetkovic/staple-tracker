import { journalFor } from "../journal.js";
import type { WorkspaceStore } from "../store.js";
import { visibleSql } from "../visibility.js";
import { projectEvents, type EventLookup, type PluginEventRow, type PublicEvent } from "./events.js";

export interface EventRow extends PluginEventRow {
  seq: number;
  origin_seq: number | null;
}

export function localEvents(store: WorkspaceStore, row: EventRow, device = journalFor(store.db).deviceIdentity()): PublicEvent[] {
  if (row.origin_device !== device || row.origin_seq !== null || row.actor?.startsWith("plugin:")) return [];
  return projectEvents(row, {
    issue: id => store.db.prepare(`SELECT identifier, title, kind, status FROM issues WHERE id = ? AND ${visibleSql(store.db)}`)
      .get(id) as ReturnType<EventLookup["issue"]> ?? null,
    category: status => store.categoryOf(status),
  });
}
