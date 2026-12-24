import type { Migration } from "../types.js";

/** Request counts and replaceable lifetime costs have different units of aggregation. */
export const migration: Migration = {
  version: 11,
  name: "usage-requests",
  up(db) {
    db.exec(`
CREATE TABLE usage_requests (
  request_key TEXT PRIMARY KEY NOT NULL,
  harness TEXT NOT NULL,
  session_ref TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  model TEXT,
  input_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  total_tokens INTEGER,
  token_source TEXT CHECK(token_source IN ('host','acp','claude_transcript','codex_rollout','codex_cumulative')),
  source TEXT NOT NULL CHECK(source IN ('host','acp','claude_transcript','codex_rollout')),
  cost_amount REAL,
  cost_currency TEXT,
  cost_provenance TEXT CHECK(cost_provenance IN ('reported','api_equivalent','model_priced'))
);
CREATE INDEX usage_requests_observed_idx ON usage_requests(observed_at);
CREATE INDEX usage_requests_harness_idx ON usage_requests(harness, observed_at);
CREATE INDEX usage_requests_session_idx ON usage_requests(session_ref, observed_at);
CREATE TABLE usage_session_costs (
  harness TEXT NOT NULL,
  session_ref TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('host','acp','claude_transcript','codex_rollout')),
  currency TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  cost_amount REAL NOT NULL,
  cost_provenance TEXT NOT NULL CHECK(cost_provenance IN ('reported','api_equivalent','model_priced')),
  PRIMARY KEY(harness, session_ref, source, currency)
);`);
  },
};
