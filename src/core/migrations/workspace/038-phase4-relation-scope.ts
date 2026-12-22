import type { Migration } from "../types.js";

export const migration: Migration = {
  version: 38,
  name: "phase4-relation-scope",
  up(db) {
    db.exec("ALTER TABLE relations ADD COLUMN scope TEXT;");
  },
};
