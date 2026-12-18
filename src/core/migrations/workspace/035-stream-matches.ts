import type { Migration } from "../types.js";

// Portable ticket IDs last known to qualify for each stream. Older definitions
// have no evidence of a last removal and stay intact until an explicit edit.
export const migration: Migration = {
  version: 35,
  name: "stream-matches",
  up(db) {
    db.exec("ALTER TABLE milestone_streams ADD COLUMN matches TEXT");
  },
};
