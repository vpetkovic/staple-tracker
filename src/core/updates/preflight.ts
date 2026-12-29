/// <reference path="./semver.d.ts" />
import { accessSync, constants, existsSync, statfsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { satisfies } from "semver";
import { readConfig } from "../../config/file.js";
import { readCurrent } from "../../install/current.js";
import { defaultBinDir, detectLauncherVersion, launcherPath } from "../../install/launcher.js";
import { relativeEntrypoint, runtimeDir } from "../../install/types.js";
import { runningBuild } from "../../package/version.js";
import { readServerRecords } from "../../ui/running-server.js";
import { listConnections } from "../cloud/connection.js";
import { readWorkerStatus } from "../cloud/worker-status.js";
import { readDeviceId } from "../cloud/device.js";
import { readDriver } from "../run-attachment.js";
import { hubSchemaState, workspaceSchemaState } from "../schema.js";
import { openSqlitePeek } from "../sqlite.js";
import { openedHereBy } from "../telemetry/attempt-records.js";
import { assertInTestSandbox } from "../test-sandbox.js";
import { compareBuilds, type BuildIdentity } from "./compare.js";
import type { UpdateConfig } from "./config.js";
import type { RegistryRelease } from "./registry.js";
import type { SchemaDelta } from "./rehearsal.js";
import { planSkillUpdates, type SkillPlanOptions } from "./skills.js";
import { MAX_TARBALL_BYTES } from "./verify.js";

export interface PreflightOptions {
  home: string;
  release: RegistryRelease;
  current?: BuildIdentity;
  binDir?: string;
  entrypoint?: string;
  allowChannelSwitch?: boolean;
  now?: Date;
  skillOptions?: SkillPlanOptions | false;
  /** Last advertised Worker status, keyed by repository. Older connections only persist protocol. */
  workerStatus?: Record<string, { protocol: number; capabilities: readonly string[] }>;
}

export interface LiveRun {
  workspace: string;
  runId: string;
  pid: number;
  ticket: string | null;
}

export function isHostIdle(options: {
  now?: Date; liveRuns: readonly LiveRun[]; lastActivityAt: string | null; idleWindow?: UpdateConfig["idleWindow"];
}) {
  const { now = new Date(), liveRuns, lastActivityAt, idleWindow } = options;
  if (liveRuns.length || (lastActivityAt && +now - Date.parse(lastActivityAt) < 15 * 60_000)) return false;
  if (!idleWindow) return true;
  const time = [now.getHours(), now.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
  const { start, end } = idleWindow;
  return start < end ? start <= time && time < end : start <= time || time < end;
}

function hasTable(db: DatabaseSync, name: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

export function inspectDatabases(home: string, release: RegistryRelease) {
  const databases: SchemaDelta[] = [];
  const liveRuns: LiveRun[] = [];
  const warnings: string[] = [], blockers: string[] = [];
  const device = readDeviceId(home);
  let latest = 0;
  function activity(db: DatabaseSync, sql: string) {
    const stamp = db.prepare(sql).get()?.stamp;
    if (typeof stamp === "string" && Date.parse(stamp) > latest) latest = Date.parse(stamp);
  }
  function inspect(path: string, slug: string, kind: SchemaDelta["kind"]) {
    assertInTestSandbox(path);
    const db = openSqlitePeek(path);
    try {
      const hub = kind === "hub";
      const fromSchema = (hub ? hubSchemaState(db) : workspaceSchemaState(db)).current;
      const toSchema = hub ? release.hubSchema : release.workspaceSchema;
      if (toSchema == null) blockers.push("Missing candidate schema for " + slug);
      else if (fromSchema > toSchema) blockers.push("Schema downgrade for " + slug + " is unsafe.");
      const sizeBytes = Number(db.prepare("PRAGMA page_count").get()?.page_count) *
        Number(db.prepare("PRAGMA page_size").get()?.page_size);
      databases.push({ path, slug, kind, fromSchema, toSchema: toSchema ?? fromSchema, sizeBytes });
      if (hub) {
        if (hasTable(db, "attempt_presence")) activity(db, "SELECT MAX(started_at) stamp FROM attempt_presence");
        if (!hasTable(db, "workspaces")) return;
        const rows = db.prepare("SELECT slug,path FROM workspaces WHERE path <> '' ORDER BY slug").all();
        for (const row of rows) {
          const file = String(row.path);
          if (existsSync(file)) inspect(file, String(row.slug), "workspace");
          else warnings.push("Workspace unavailable: " + row.slug);
        }
        return;
      }
      // Checkouts replicate. Only the opening device's claim should delay its idle update.
      if (hasTable(db, "attempts")) {
        const mine = openedHereBy(db, device);
        const claims = db.prepare(`SELECT i.checkout_at, a.id, a.device_id FROM issues i
          LEFT JOIN attempts a ON a.issue_id = i.id AND a.agent = i.checkout_agent AND a.ended_at IS NULL
          WHERE i.checkout_at IS NOT NULL ORDER BY i.checkout_at DESC`).all();
        for (const row of claims) {
          if (row.id !== null && !mine({ id: String(row.id), deviceId: row.device_id as string | null })) continue;
          const stamp = Date.parse(String(row.checkout_at));
          if (stamp > latest) latest = stamp;
          break;
        }
      } else if (hasTable(db, "issues")) activity(db, "SELECT MAX(checkout_at) stamp FROM issues");
      if (hasTable(db, "attempt_heartbeats")) activity(db, "SELECT MAX(at) stamp FROM attempt_heartbeats");
      if (!hasTable(db, "runs")) return;
      for (const row of db.prepare("SELECT id FROM runs WHERE state='active'").all()) {
        const runId = String(row.id);
        const driver = readDriver(path, runId);
        if (driver?.alive) liveRuns.push({ workspace: slug, runId, pid: driver.pid, ticket: driver.ticket });
      }
    } finally {
      db.close();
    }
  }
  const hubPath = join(home, "hub.db");
  /** Set when the inspection stopped early, so `databases` may be missing some. */
  let inspectionError: string | null = null;
  try {
    if (existsSync(hubPath)) inspect(hubPath, "hub", "hub");
  } catch (error) {
    inspectionError = "Cannot inspect local databases: " + (error as Error).message;
    blockers.push(inspectionError);
  }
  return { databases, inspectionError, liveRuns, blockers, warnings, lastActivityAt: latest ? new Date(latest).toISOString() : null };
}

function writable(path: string) {
  try { accessSync(path, constants.W_OK); return true; } catch { return false; }
}

export function runtimeInstallMode(home: string, current: BuildIdentity, entrypoint = process.argv[1] ?? "", selected = readCurrent(home)) {
  if (selected && resolve(entrypoint) === resolve(runtimeDir(home), relativeEntrypoint(current.version)) &&
      existsSync(entrypoint)) return "managed";
  return entrypoint.endsWith(".mjs") ? "npx" : "source";
}

/** The machine checks safe to cache for the poll, independent of workspace and skill scans. */
export function runtimeRequirements(home: string, release: RegistryRelease, binDir = defaultBinDir()) {
  const runtime = runtimeDir(home);
  const requirements: string[] = [];
  const launcher = launcherPath(binDir);
  const launcherVersion = detectLauncherVersion(launcher);
  const runtimeWritable = writable(runtime);
  const launcherWritable = writable(launcher) && writable(binDir);
  if (!runtimeWritable) requirements.push("Runtime is not writable: " + runtime);
  if (!launcherWritable || !launcherVersion) requirements.push("Missing, unmanaged or unwritable launcher: " + launcher);
  const nodeEngine = release.engines?.node ?? release.derived?.nodeEngine;
  if (nodeEngine && !satisfies(process.version, nodeEngine)) requirements.push("Node " + nodeEngine + " required, running " + process.version);

  return { launcher, launcherVersion, runtimeWritable, launcherWritable, nodeEngine, requirements };
}

export function computeUpdatePreflight(options: PreflightOptions) {
  const { home, release, current = runningBuild(), binDir = defaultBinDir(), entrypoint = process.argv[1] ?? "" } = options;
  const runtime = runtimeDir(home);
  const selected = readCurrent(home);
  const runningEntry = relativeEntrypoint(current.version);
  const installMode = runtimeInstallMode(home, current, entrypoint, selected);
  const local = inspectDatabases(home, release);
  const { blockers, warnings } = local;
  if (!selected || installMode !== "managed") blockers.push("A managed install is required. Run npx staple-cli@latest install --yes.");
  else if (selected.version !== current.version || selected.entrypoint !== runningEntry) {
    blockers.push("Restart Staple to load the selected runtime " + selected.version + " before updating.");
  }
  const comparison = compareBuilds(current, release, options);
  if (!comparison.isUpdate) blockers.push("Cannot install this release: " + comparison.relation);
  const { launcher, launcherVersion, runtimeWritable, launcherWritable, nodeEngine, requirements } =
    runtimeRequirements(home, release, binDir);
  blockers.push(...requirements);

  const rising = local.databases.filter(d => d.toSchema > d.fromSchema);
  const rehearsalBytes = rising.reduce((bytes, d) => bytes + d.sizeBytes, 0);
  const requiredBytes = MAX_TARBALL_BYTES + (release.dist.unpackedSize ?? 3 * MAX_TARBALL_BYTES) + rehearsalBytes;
  let availableBytes = 0;
  try {
    const { bavail, bsize } = statfsSync(runtime);
    availableBytes = bavail * bsize;
    if (availableBytes < requiredBytes) blockers.push("Insufficient disk space, need " + requiredBytes + " bytes.");
  } catch { blockers.push("Cannot check disk space for " + runtime); }

  const { workerProtocolMin = 0, workerCapabilities = [] } = release.derived ?? {};
  const cached = readWorkerStatus(home);
  const workers = listConnections(home).filter(c => !c.removed).map(({ repositoryId, endpoint, protocol }) => {
    const status = options.workerStatus?.[repositoryId];
    const advertised = status?.protocol ?? cached[endpoint]?.protocolMax ?? protocol;
    const names = status?.capabilities ?? cached[endpoint]?.capabilities;
    const missing = workerCapabilities.filter(c => !names?.includes(c));
    if (advertised < workerProtocolMin) warnings.push(repositoryId + " requires sync service protocol " + workerProtocolMin);
    if (missing.length) warnings.push(repositoryId + " sync service capabilities missing or unconfirmed: " + missing.join(", "));
    return { repositoryId, protocol: advertised, workerProtocolMin, missing };
  });
  let skillPlan = null;
  if (options.skillOptions !== false) {
    try {
      skillPlan = planSkillUpdates({ ...options.skillOptions, bundledVersion: release.version,
        targetSha256: release.derived?.skillSha256, releasedSkillHashes: release.derived?.releasedSkillHashes });
    } catch (error) { warnings.push("Skill preview failed: " + (error as Error).message); }
  }
  const idleWindow = readConfig(home).config.updates.idleWindow;
  return { ...local, current, release, installMode, launcherVersion, launcher, launcherWritable, runtimeWritable,
    comparison, nodeEngine, requiredBytes, availableBytes, rehearsalBytes, schemaRises: rising.length > 0,
    servers: readServerRecords(home), workers, skillPlan, idleWindow,
    isHostIdle: isHostIdle({ ...local, now: options.now, idleWindow }) };
}

export type UpdatePlan = ReturnType<typeof computeUpdatePreflight>;
