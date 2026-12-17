import type { Migration } from "../types.js";

/** One local snapshot per ACP session. Context and cost replace previous observations.
 * Only correlated, completed turns add tokens. No transcript, raw session id or quota. */
export const migration: Migration = {
  version: 10,
  name: "acp-usage",
  up(db) {
    db.exec(`CREATE TABLE acp_usage (
  session_ref TEXT PRIMARY KEY,
  harness TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  context TEXT,
  cost TEXT,
  last_turn TEXT,
  reported_turns INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER
)`);
  },
};
