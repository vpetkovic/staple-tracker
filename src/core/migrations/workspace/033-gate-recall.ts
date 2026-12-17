import type { Migration } from "../types.js";

// A leaf can be recalled even when the release flag belongs to its parent.
// A nullable JSON array records the independent gate IDs that recalled it.
export const migration: Migration = {
  version: 33,
  name: "gate-recall",
  up(db) {
    db.exec("ALTER TABLE issues ADD COLUMN gate_recalled_by TEXT");
  },
};
