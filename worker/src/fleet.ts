/**
 * The computers of one hub: what each one runs, and the one update policy they share
 * (`design/updates.md`, "Coordinated updates across your computers").
 *
 * Only a repository that holds a hub registry has a fleet. A workspace's repository can have
 * other people's devices in it, and one person's update policy has no business reaching them,
 * so every route here refuses anything whose vocabulary is not `hub`.
 *
 * Nothing here is an operation: no log, no fold, no sequence number, no protocol version. And
 * nothing here can carry a path, a hostname or an address: every string is a member of a closed
 * list or matches a pattern that has no room for one, and a field this file does not name is
 * refused rather than dropped.
 *
 * Statements per request, authentication included: two for a report, three for every other route.
 */

import { type Session, bytes } from "./auth.js";
import type { Env } from "./env.js";
import { SyncError, json } from "./errors.js";
import { readJson } from "./http.js";
import { log } from "./log.js";
import type { SqlResult } from "./ports.js";
import { vocabularyRefusal } from "./vocabulary.js";

/** The largest body a fleet route takes, checked by the router before anything is read. */
export const FLEET_BODY_MAX_BYTES = 16 * 1024;

const CHANNELS = ["stable", "nightly", "dev"] as const;
const INSTALL_MODES = ["managed", "npx", "source"] as const;
const PLATFORM_FAMILIES = ["macos", "linux", "windows", "other"] as const;
const UPDATE_STATES = [
  "current",
  "available",
  "downloading",
  "preparing",
  "ready",
  "waiting",
  "updating",
  "updated",
  "failed",
  "rolled_back",
  "blocked",
  "newer_than_target",
  "check_failed",
  "off",
  "unmanaged",
] as const;
const POLICY_MODES = ["off", "notify", "auto"] as const;
const POLICY_CHANNELS = ["stable", "nightly"] as const;

const MAX_VERSION_LENGTH = 64;
const MAX_CODE_LENGTH = 64;
const MAX_SLUG_LENGTH = 64;
const MAX_DEVICE_ID_LENGTH = 200;
const MAX_SCHEMA_AHEAD_WORKSPACES = 50;
const MAX_COUNT = 1_000_000;

/** semver.org's grammar. Always applied after a length check. */
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(\.(0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(\+[0-9a-zA-Z-]+(\.[0-9a-zA-Z-]+)*)?$/;
const COMMIT = /^[0-9a-f]{40}$/;
const ERROR_CODE = /^[a-z][a-z0-9_]*$/;
/** What `slugify` (`src/core/workspace.ts`) produces. */
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const RUNTIME_FIELDS = [
  "version",
  "commit",
  "channel",
  "installMode",
  "workspaceSchema",
  "hubSchema",
  "platformFamily",
  "nodeMajor",
  "updateState",
  "targetVersion",
  "errorCode",
  "schemaAheadWorkspaces",
  "following",
];
const POLICY_FIELDS = ["mode", "channel", "target", "installWindow", "priorityDeviceId", "triggerNonce"];

interface SchemaAheadWorkspace {
  slug: string;
  /** Changes held back, when the computer knows how many. */
  count?: number;
}

/** What a computer sends, and what `GET /fleet` hands back with `reportedAt` beside it. */
interface RuntimeReport {
  version: string;
  commit: string | null;
  channel: string;
  installMode: string;
  workspaceSchema: number;
  hubSchema: number;
  platformFamily: string;
  nodeMajor: number;
  updateState: string;
  targetVersion: string | null;
  errorCode: string | null;
  schemaAheadWorkspaces: SchemaAheadWorkspace[] | null;
  following: boolean;
}

interface PolicyRow {
  revision: number;
  mode: string;
  channel: string;
  target: string;
  window_start: string | null;
  window_end: string | null;
  priority_device_id: string | null;
  trigger_nonce: number;
  updated_at: string;
  updated_by_device_id: string;
}

const POLICY_COLUMNS = `revision, mode, channel, target, window_start, window_end,
            priority_device_id, trigger_nonce, updated_at, updated_by_device_id`;

/**
 * PUT /v1/repos/{hub}/fleet/devices/self — this computer says what it runs.
 *
 * "Self" is the credential's device; there is no way to name another. The row is written only
 * while that credential still belongs to an active device, in the same statement, so a report
 * that was in flight when the device was revoked, or the hub purged, leaves nothing behind.
 */
export async function reportRuntime(
  request: Request,
  env: Env,
  session: Session,
  protocol: number,
  startedAt: number,
): Promise<Response> {
  assertHub(session);
  const report = parseRuntime(await readJson(request));
  const reportedAt = new Date().toISOString();

  const written = await env.DB.prepare(
    `INSERT INTO device_runtime
            (repo_id, device_id, version, commit_sha, channel, install_mode, workspace_schema,
             hub_schema, platform_family, node_major, update_state, target_version, error_code,
             schema_ahead_json, following, reported_at)
     SELECT d.repo_id, d.device_id, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17
       FROM devices d
      WHERE d.repo_id = ?1 AND d.device_id = ?2 AND d.token_sha256 = ?3 AND d.revoked_at IS NULL
     ON CONFLICT (repo_id, device_id)
     DO UPDATE SET version           = excluded.version,
                   commit_sha        = excluded.commit_sha,
                   channel           = excluded.channel,
                   install_mode      = excluded.install_mode,
                   workspace_schema  = excluded.workspace_schema,
                   hub_schema        = excluded.hub_schema,
                   platform_family   = excluded.platform_family,
                   node_major        = excluded.node_major,
                   update_state      = excluded.update_state,
                   target_version    = excluded.target_version,
                   error_code        = excluded.error_code,
                   schema_ahead_json = excluded.schema_ahead_json,
                   following         = excluded.following,
                   reported_at       = excluded.reported_at`,
  )
    .bind(
      session.repoId,
      session.deviceId,
      bytes(session.digest),
      report.version,
      report.commit,
      report.channel,
      report.installMode,
      report.workspaceSchema,
      report.hubSchema,
      report.platformFamily,
      report.nodeMajor,
      report.updateState,
      report.targetVersion,
      report.errorCode,
      report.schemaAheadWorkspaces === null ? null : JSON.stringify(report.schemaAheadWorkspaces),
      report.following ? 1 : 0,
      reportedAt,
    )
    .run();
  if ((written.meta.changes ?? 0) === 0) throw revokedMeanwhile();

  log({
    event: "fleet.report",
    status: 200,
    repo_id: session.repoId,
    device_id: session.deviceId,
    protocol,
    duration_ms: Date.now() - startedAt,
  });

  return json({ deviceId: session.deviceId, runtime: { ...report, reportedAt } });
}

/**
 * DELETE /v1/repos/{hub}/fleet/devices/self — this computer takes back what it said.
 *
 * For a computer that stops sharing its version: it stays connected and listed, with
 * `runtime: null`. Withdrawing a report that is not there is the same success. The second
 * statement is what tells "nothing to delete" from "no longer allowed to", in the same
 * transaction as the delete.
 */
export async function withdrawRuntime(
  env: Env,
  session: Session,
  protocol: number,
  startedAt: number,
): Promise<Response> {
  assertHub(session);
  const credential = [session.repoId, session.deviceId, bytes(session.digest)];
  const [, active] = await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM device_runtime
        WHERE repo_id = ?1 AND device_id = ?2
          AND EXISTS (SELECT 1 FROM devices d
                       WHERE d.repo_id = ?1 AND d.device_id = ?2 AND d.token_sha256 = ?3 AND d.revoked_at IS NULL)`,
    ).bind(...credential),
    env.DB.prepare(
      `SELECT 1 FROM devices
        WHERE repo_id = ?1 AND device_id = ?2 AND token_sha256 = ?3 AND revoked_at IS NULL`,
    ).bind(...credential),
  ]);
  if (active?.results.length !== 1) throw revokedMeanwhile();

  log({
    event: "fleet.withdraw",
    status: 200,
    repo_id: session.repoId,
    device_id: session.deviceId,
    protocol,
    duration_ms: Date.now() - startedAt,
  });

  return json({ deviceId: session.deviceId, deleted: true });
}

/**
 * GET /v1/repos/{hub}/fleet — the policy, and every computer still connected.
 *
 * A computer that never reported is listed with `runtime: null`, because "connected, and says
 * nothing about its version" is what a person needs to see. A revoked one is not listed, whatever
 * it reported before.
 */
export async function getFleet(env: Env, session: Session): Promise<Response> {
  assertHub(session);
  const [policies, devices] = (await env.DB.batch([
    env.DB.prepare(`SELECT ${POLICY_COLUMNS} FROM fleet_policy WHERE repo_id = ?1`).bind(session.repoId),
    env.DB.prepare(
      `SELECT d.device_id, d.label, d.last_seen_at, f.version, f.commit_sha, f.channel,
              f.install_mode, f.workspace_schema, f.hub_schema, f.platform_family, f.node_major,
              f.update_state, f.target_version, f.error_code, f.schema_ahead_json, f.following,
              f.reported_at
         FROM devices d
         LEFT JOIN device_runtime f ON f.repo_id = d.repo_id AND f.device_id = d.device_id
        WHERE d.repo_id = ?1 AND d.revoked_at IS NULL
        ORDER BY d.created_at, d.device_id`,
    ).bind(session.repoId),
  ])) as [SqlResult<PolicyRow>, SqlResult<DeviceRow>];

  const policy = policies.results[0];
  return json({
    policy: policy ? policyOf(policy) : null,
    devices: devices.results.map((row) => ({
      deviceId: row.device_id,
      label: row.label,
      lastSeenAt: row.last_seen_at,
      runtime: runtimeOf(row),
    })),
  });
}

/**
 * PUT /v1/repos/{hub}/fleet/policy — replace the policy, if nobody else has since it was read.
 *
 * `If-Match` names the revision the writer read, or 0 when there was no policy. The comparison is
 * in the statement that writes, so of two computers saving at once exactly one wins, and the
 * other gets `conflict` with `currentRevision` and reads before it tries again. A missing or
 * unreadable `If-Match` names no revision and is that same refusal.
 *
 * The body is the whole policy: a setting left out is cleared. `triggerNonce` is the exception.
 * It is a counter rather than a setting, and resetting it would read as "update now" on every
 * computer, so left out it keeps its value.
 */
export async function putFleetPolicy(
  request: Request,
  env: Env,
  session: Session,
  protocol: number,
  startedAt: number,
): Promise<Response> {
  assertHub(session);
  const expected = ifMatchRevision(request);
  const policy = parsePolicy(await readJson(request));

  // Read back in the same transaction rather than with `RETURNING` (see push.ts): the row as it
  // now stands, and which condition held when nothing was written.
  const [written, read] = (await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO fleet_policy
              (repo_id, revision, mode, channel, target, window_start, window_end,
               priority_device_id, trigger_nonce, updated_at, updated_by_device_id)
       SELECT d.repo_id, 1, ?5, ?6, ?7, ?8, ?9, ?10, COALESCE(?11, 0), ?12, d.device_id
         FROM devices d
        WHERE d.repo_id = ?1 AND d.device_id = ?2 AND d.token_sha256 = ?3 AND d.revoked_at IS NULL
          AND COALESCE((SELECT p.revision FROM fleet_policy p WHERE p.repo_id = ?1), 0) = ?4
          AND (?10 IS NULL OR EXISTS (SELECT 1 FROM devices t
                                       WHERE t.repo_id = ?1 AND t.device_id = ?10 AND t.revoked_at IS NULL))
       ON CONFLICT (repo_id)
       DO UPDATE SET revision             = fleet_policy.revision + 1,
                     mode                 = excluded.mode,
                     channel              = excluded.channel,
                     target               = excluded.target,
                     window_start         = excluded.window_start,
                     window_end           = excluded.window_end,
                     priority_device_id   = excluded.priority_device_id,
                     trigger_nonce        = COALESCE(?11, fleet_policy.trigger_nonce),
                     updated_at           = excluded.updated_at,
                     updated_by_device_id = excluded.updated_by_device_id`,
    ).bind(
      session.repoId,
      session.deviceId,
      bytes(session.digest),
      expected,
      policy.mode,
      policy.channel,
      policy.target,
      policy.installWindow?.start ?? null,
      policy.installWindow?.end ?? null,
      policy.priorityDeviceId,
      policy.triggerNonce,
      new Date().toISOString(),
    ),
    env.DB.prepare(
      `SELECT ${POLICY_COLUMNS}
         FROM devices d
         LEFT JOIN fleet_policy p ON p.repo_id = d.repo_id
        WHERE d.repo_id = ?1 AND d.device_id = ?2 AND d.token_sha256 = ?3 AND d.revoked_at IS NULL`,
    ).bind(session.repoId, session.deviceId, bytes(session.digest)),
  ])) as [SqlResult, SqlResult<PolicyRow | { revision: null }>];

  const row = read.results[0];
  if (!row) throw revokedMeanwhile();
  if ((written.meta.changes ?? 0) === 0 || row.revision === null) {
    const currentRevision = row.revision ?? 0;
    if (currentRevision !== expected) {
      throw new SyncError(
        "conflict",
        "If-Match does not name the current revision of the update policy. Nothing was written; read it and try again.",
        { currentRevision },
      );
    }
    throw invalid("priorityDeviceId is not a connected device of this hub");
  }

  log({
    event: "fleet.policy",
    status: 200,
    repo_id: session.repoId,
    device_id: session.deviceId,
    protocol,
    duration_ms: Date.now() - startedAt,
  });

  return json({ policy: policyOf(row) }, 200, { etag: `"${row.revision}"` });
}

// ---------------------------------------------------------------------- refusals

/**
 * The vocabulary comes with the credential. It is only ever claimed, never changed, so a session
 * that says `hub` cannot be out of date.
 */
function assertHub(session: Session): void {
  if (session.vocabulary === "hub") return;
  if (session.vocabulary === "workspace") throw vocabularyRefusal("workspace", "hub");
  throw new SyncError(
    "conflict",
    "this repository is not configured as a hub repository (vocabulary must be 'hub').",
    { requestVocabulary: "hub" },
  );
}

function revokedMeanwhile(): SyncError {
  return new SyncError("revoked", "this device was revoked; re-connect required");
}

/** Never quotes the value: it is the caller's, and may be the path it was refused for. */
function invalid(message: string): SyncError {
  return new SyncError("validation", message);
}

// ------------------------------------------------------------------------- rows

interface DeviceRow {
  device_id: string;
  label: string | null;
  last_seen_at: number | null;
  // The runtime half of the left join: all NULL for a computer that never reported.
  version: string | null;
  commit_sha: string | null;
  channel: string;
  install_mode: string;
  workspace_schema: number;
  hub_schema: number;
  platform_family: string;
  node_major: number;
  update_state: string;
  target_version: string | null;
  error_code: string | null;
  schema_ahead_json: string | null;
  following: number;
  reported_at: string;
}

function runtimeOf(row: DeviceRow): (RuntimeReport & { reportedAt: string }) | null {
  if (row.version === null) return null;
  return {
    version: row.version,
    commit: row.commit_sha,
    channel: row.channel,
    installMode: row.install_mode,
    workspaceSchema: row.workspace_schema,
    hubSchema: row.hub_schema,
    platformFamily: row.platform_family,
    nodeMajor: row.node_major,
    updateState: row.update_state,
    targetVersion: row.target_version,
    errorCode: row.error_code,
    schemaAheadWorkspaces:
      row.schema_ahead_json === null ? null : (JSON.parse(row.schema_ahead_json) as SchemaAheadWorkspace[]),
    following: row.following === 1,
    reportedAt: row.reported_at,
  };
}

function policyOf(row: PolicyRow) {
  return {
    revision: row.revision,
    mode: row.mode,
    channel: row.channel,
    target: row.target,
    installWindow:
      row.window_start === null || row.window_end === null ? null : { start: row.window_start, end: row.window_end },
    priorityDeviceId: row.priority_device_id,
    triggerNonce: row.trigger_nonce,
    updatedAt: row.updated_at,
    updatedByDeviceId: row.updated_by_device_id,
  };
}

// ------------------------------------------------------------------- validation

/**
 * The revision `If-Match` names, or -1, which no policy ever has.
 *
 * `W/` is accepted because an intermediary that compresses a response weakens its ETag, and a
 * client echoing back what it was given would otherwise conflict forever.
 */
function ifMatchRevision(request: Request): number {
  const match = /^(?:W\/)?"(\d{1,15})"$|^(\d{1,15})$/.exec(request.headers.get("If-Match")?.trim() ?? "");
  return match ? Number(match[1] ?? match[2]) : -1;
}

function parseRuntime(body: Record<string, unknown>): RuntimeReport {
  assertOnlyFields(body, RUNTIME_FIELDS, "the report");
  return {
    version: requireVersion(body.version, "version"),
    commit: optional(body.commit, (value) => requireMatch(value, "commit", COMMIT, 40, "a 40-character commit SHA")),
    channel: requireOneOf(body.channel, "channel", CHANNELS),
    installMode: requireOneOf(body.installMode, "installMode", INSTALL_MODES),
    workspaceSchema: requireInteger(body.workspaceSchema, "workspaceSchema", 0, MAX_COUNT),
    hubSchema: requireInteger(body.hubSchema, "hubSchema", 0, MAX_COUNT),
    platformFamily: requireOneOf(body.platformFamily, "platformFamily", PLATFORM_FAMILIES),
    nodeMajor: requireInteger(body.nodeMajor, "nodeMajor", 1, 999),
    updateState: requireOneOf(body.updateState, "updateState", UPDATE_STATES),
    targetVersion: optional(body.targetVersion, (value) => requireVersion(value, "targetVersion")),
    errorCode: optional(body.errorCode, (value) =>
      requireMatch(value, "errorCode", ERROR_CODE, MAX_CODE_LENGTH, "a short snake_case code"),
    ),
    schemaAheadWorkspaces: optional(body.schemaAheadWorkspaces, requireSchemaAhead),
    following: requireBoolean(body.following, "following"),
  };
}

function requireSchemaAhead(value: unknown): SchemaAheadWorkspace[] {
  if (!Array.isArray(value) || value.length > MAX_SCHEMA_AHEAD_WORKSPACES) {
    throw invalid(`schemaAheadWorkspaces must be an array of at most ${MAX_SCHEMA_AHEAD_WORKSPACES} workspaces`);
  }
  return value.map((entry: unknown) => {
    const workspace = requireObject(entry, "each of schemaAheadWorkspaces");
    assertOnlyFields(workspace, ["slug", "count"], "each of schemaAheadWorkspaces");
    const slug = requireMatch(workspace.slug, "schemaAheadWorkspaces slug", SLUG, MAX_SLUG_LENGTH, "a workspace slug");
    const count = optional(workspace.count, (n) => requireInteger(n, "schemaAheadWorkspaces count", 0, MAX_COUNT));
    return count === null ? { slug } : { slug, count };
  });
}

function parsePolicy(body: Record<string, unknown>) {
  assertOnlyFields(body, POLICY_FIELDS, "the policy");
  return {
    mode: requireOneOf(body.mode, "mode", POLICY_MODES),
    channel: requireOneOf(body.channel, "channel", POLICY_CHANNELS),
    target: body.target === "latest" ? "latest" : requireVersion(body.target, "target", "latest, or "),
    installWindow: optional(body.installWindow, (value) => {
      const window = requireObject(value, "installWindow");
      assertOnlyFields(window, ["start", "end"], "installWindow");
      return {
        start: requireMatch(window.start, "installWindow.start", CLOCK_TIME, 5, "a 24-hour HH:MM time"),
        end: requireMatch(window.end, "installWindow.end", CLOCK_TIME, 5, "a 24-hour HH:MM time"),
      };
    }),
    // Whether it is one of this hub's devices is the write's own condition.
    priorityDeviceId: optional(body.priorityDeviceId, (value) =>
      requireMatch(value, "priorityDeviceId", /./, MAX_DEVICE_ID_LENGTH, "a device id"),
    ),
    triggerNonce: optional(body.triggerNonce, (value) =>
      requireInteger(value, "triggerNonce", 0, Number.MAX_SAFE_INTEGER),
    ),
  };
}

function optional<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === undefined || value === null ? null : read(value);
}

/** Refuses an unknown field without naming it: the name is the caller's text too. */
function assertOnlyFields(body: Record<string, unknown>, allowed: readonly string[], what: string): void {
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    throw invalid(`${what} takes only these fields: ${allowed.join(", ")}`);
  }
}

function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw invalid(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireOneOf<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined) throw invalid(`${field} must be one of: ${allowed.join(", ")}`);
  return found;
}

function requireMatch(value: unknown, field: string, pattern: RegExp, max: number, what: string): string {
  if (typeof value !== "string" || value.length > max || !pattern.test(value)) {
    throw invalid(`${field} must be ${what}`);
  }
  return value;
}

function requireVersion(value: unknown, field: string, or = ""): string {
  return requireMatch(value, field, SEMVER, MAX_VERSION_LENGTH, `${or}a semantic version of at most ${MAX_VERSION_LENGTH} characters`);
}

function requireInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${field} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw invalid(`${field} must be true or false`);
  return value;
}
