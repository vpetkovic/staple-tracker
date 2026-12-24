-- 0011_fleet.sql
--
-- The computers of one hub: what each one runs, and the one update policy they share.
--
-- Additive only. Nothing here is read by push, pull, snapshot, leases or the fold, and no
-- operation in a log ever mentions it. Only a repository whose vocabulary is 'hub' ever has
-- rows here (src/fleet.ts refuses every other one).

-- One row per computer that reports what it runs. A computer that never reported, or that runs
-- a build older than this, has a `devices` row and none here.
CREATE TABLE device_runtime (
  repo_id           TEXT    NOT NULL,
  device_id         TEXT    NOT NULL,

  version           TEXT    NOT NULL,
  -- The full 40-character commit. NULL when the build does not know its own.
  commit_sha        TEXT,
  channel           TEXT    NOT NULL CHECK (channel IN ('stable', 'nightly', 'dev')),
  install_mode      TEXT    NOT NULL CHECK (install_mode IN ('managed', 'npx', 'source')),
  workspace_schema  INTEGER NOT NULL,
  hub_schema        INTEGER NOT NULL,
  platform_family   TEXT    NOT NULL CHECK (platform_family IN ('macos', 'linux', 'windows', 'other')),
  node_major        INTEGER NOT NULL,

  update_state      TEXT    NOT NULL CHECK (update_state IN (
                      'current', 'available', 'downloading', 'preparing', 'ready', 'waiting',
                      'updating', 'updated', 'failed', 'rolled_back', 'blocked',
                      'newer_than_target', 'check_failed', 'off', 'unmanaged')),
  target_version    TEXT,
  error_code        TEXT,

  -- The workspaces whose sync is paused because another computer upgraded their schema:
  -- a JSON array of { "slug", "count"? }. Bounded by the Worker; never a path.
  schema_ahead_json TEXT    CHECK (json_valid(schema_ahead_json)),

  -- Whether this computer follows the policy below.
  following         INTEGER NOT NULL CHECK (following IN (0, 1)),

  -- ISO 8601, from the server's clock.
  reported_at       TEXT    NOT NULL,

  PRIMARY KEY (repo_id, device_id)
) STRICT;

-- One row per hub, written whole under a compare-and-set on `revision`. No row means nobody has
-- set a policy, which a writer names as revision 0.
CREATE TABLE fleet_policy (
  repo_id              TEXT    NOT NULL PRIMARY KEY,
  revision             INTEGER NOT NULL CHECK (revision >= 1),

  mode                 TEXT    NOT NULL CHECK (mode IN ('off', 'notify', 'auto')),
  channel              TEXT    NOT NULL CHECK (channel IN ('stable', 'nightly')),
  -- 'latest', or the one version every computer should run.
  target               TEXT    NOT NULL,

  -- HH:MM in each computer's own local time. Both or neither.
  window_start         TEXT,
  window_end           TEXT,

  -- The computer that updates first.
  priority_device_id   TEXT,

  -- Moves when a person asks every computer to update now; a computer acts on a value it has
  -- not seen before.
  trigger_nonce        INTEGER NOT NULL DEFAULT 0,

  -- ISO 8601, from the server's clock.
  updated_at           TEXT    NOT NULL,
  updated_by_device_id TEXT    NOT NULL,

  CHECK ((window_start IS NULL) = (window_end IS NULL))
) STRICT;
