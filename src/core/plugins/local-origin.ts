import { stmt } from "../db.js";
import { journalFor } from "../journal.js";
import { HORIZON_MILESTONE_KIND } from "../plan.js";
import type { WorkspaceStore } from "../store.js";
import { visibleSql } from "../visibility.js";
import { projectEvents, type EventLookup, type PluginEventRow, type PublicEvent } from "./events.js";

export interface EventRow extends PluginEventRow {
  seq: number;
  origin_seq: number | null;
}

export function localEvents(store: WorkspaceStore, row: EventRow, device = journalFor(store.db).deviceIdentity()): PublicEvent[] {
  if (row.origin_device !== device || row.origin_seq !== null || row.actor?.startsWith("plugin:")) return [];
  let issue: ReturnType<EventLookup["issue"]> | undefined;
  return projectEvents(row, {
    issue(id) {
      if (issue === undefined) {
        const found = stmt(store.db, `SELECT identifier, title, kind, status FROM issues
          WHERE id = ? AND ${visibleSql(store.db)} AND (kind IS NOT ? OR plan_rank IS NULL)`)
          .get(id, HORIZON_MILESTONE_KIND);
        issue = (found ?? null) as ReturnType<EventLookup["issue"]>;
      }
      return issue;
    },
    category: status => store.categoryOf(status),
  });
}
