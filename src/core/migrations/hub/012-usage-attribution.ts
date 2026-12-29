import type { Migration } from "../types.js";

/** Only cost_account_id is shared with the workspace cost model. */
export const migration: Migration = {
  version: 12,
  name: "usage-attribution",
  up(db) {
    db.exec(`
ALTER TABLE usage_requests ADD COLUMN provider_id TEXT;
ALTER TABLE usage_requests ADD COLUMN account_id TEXT;
ALTER TABLE usage_requests ADD COLUMN workspace_slug TEXT;
CREATE INDEX usage_requests_account_idx ON usage_requests(account_id, observed_at);
CREATE INDEX usage_requests_workspace_idx ON usage_requests(workspace_slug, observed_at);

CREATE TABLE analytics_account_mappings (
  discovered_key TEXT PRIMARY KEY NOT NULL,
  provider_id TEXT,
  account_id TEXT NOT NULL,
  cost_account_id TEXT,
  billing_mode TEXT NOT NULL CHECK(billing_mode IN ('subscription','pay_as_you_go','free','unclassified')),
  label TEXT,
  updated_at TEXT NOT NULL
);`);
  },
};
