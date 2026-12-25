import type { DatabaseSync } from "node:sqlite";

/** Take migration 039 back out, so an older file can be made from a current one and walked up again. */
export function undoFlows(db: DatabaseSync): void {
  for (const table of ["flows", "flow_versions", "flow_publications", "flow_proposals", "flow_stage_entries", "flow_records"]) db.exec(`DROP TABLE ${table}`);
  for (const column of ["flow_id", "flow_version_id", "flow_stage", "flow_round", "flow_cap_extra", "flow_state_version", "flow_status"]) {
    db.exec(`ALTER TABLE issues DROP COLUMN ${column}`);
  }
}
