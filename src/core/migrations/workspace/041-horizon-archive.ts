import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../types.js";

/**
 * Version 41: a horizon the person is done with (design/plan.md, "Archiving a horizon").
 *
 * One nullable `issues` column, NULL on every row nobody archived:
 *
 *   plan_archived   1 once the person archived the horizon; NULL again once they keep it on the
 *                   Roadmap (unarchive). Meaningful on a horizon only.
 *
 * Archiving changes where a horizon is drawn, never what it is: it stays a listed horizon
 * (`LISTED_HORIZON`), so the records it carries stay carried, its members stay its members and its
 * accounting is unchanged. Nothing it delivered lands in Not scheduled.
 *
 * It is a constant flag and not a timestamp so that two devices archiving one horizon offline
 * write the same value and converge with no conflict, as 029's `plan_explored` does; archive on
 * one device against unarchive on another is a real difference for the person to settle. When it
 * was archived is the journal's, and when it shipped is the milestone's `completed_at`.
 *
 * It replicates as the `issue` field `planArchived`, left out of a create while null like the
 * plan fields (`SPARSE_ISSUE_FIELDS`). Additive and nullable; the Worker carries the payload
 * field without knowing it. A device that has not migrated refuses an operation page stamped 41
 * with `schema_ahead`, as for 29.
 */
export const migration: Migration = {
  version: 41,
  name: "horizon-archive",
  up(db: DatabaseSync): void {
    db.exec(`ALTER TABLE issues ADD COLUMN plan_archived INTEGER;`);
  },
};
