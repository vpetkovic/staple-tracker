import type { Migration } from "../types.js";

// A hold travels as one field so concurrent edits cannot mix owners and reasons.
export const migration: Migration = {
  version: 32,
  name: "pickup-hold",
  up(db) {
    db.exec("ALTER TABLE issues ADD COLUMN pickup_hold TEXT");
  },
};
