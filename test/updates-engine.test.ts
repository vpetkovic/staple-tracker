import { once } from "node:events";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { updateConfig } from "../src/config/index.js";
import { fetchCapabilities } from "../src/core/cloud/client.js";
import { parseEndpoint } from "../src/core/cloud/endpoint.js";
import { readWorkerStatus } from "../src/core/cloud/worker-status.js";
import { writeConnection } from "../src/core/cloud/connection.js";
import { openDb } from "../src/core/db.js";
import { writeDriver } from "../src/core/run-attachment.js";
import { HUB_SCHEMA_VERSION, WORKSPACE_SCHEMA_VERSION, migrateWorkspace } from "../src/core/schema.js";
import { computeUpdatePreflight, isHostIdle, runLocalUpdate } from "../src/core/updates/engine.js";
import { appendUpdateHistory, readUpdateHistory } from "../src/core/updates/history.js";
import { acquireUpdateLock, readUpdateLock, STALE_LOCK_MS } from "../src/core/updates/lock.js";
import { listInstalledVersions, pruneRetainedVersions } from "../src/core/updates/retention.js";
import { cancelUpdate, writeProgress } from "../src/core/updates/progress.js";
import { buildUpdateStatus } from "../src/core/updates/status.js";
import { readUpdateState, writeUpdateState } from "../src/core/updates/state.js";
import { readCurrent, writeCurrent } from "../src/install/current.js";
import { installLauncher } from "../src/install/launcher.js";
import { currentPath, relativeEntrypoint, versionDir } from "../src/install/types.js";
import { writeServerRecord } from "../src/ui/running-server.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { testRegistry } from "./fixtures/update-registry.js";

afterEach(() => vi.restoreAllMocks());

function scratch() {
  const home = mkdtempSync(join(tmpdir(), "updates-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

it.each(["workspace", "hub"])("checks a real older %s with the packaged CLI", kind => {
  const db = join(scratch(), "copy.db");
  copyFileSync("test/fixtures/schema/" + kind + "-v1.sqlite", db);
  const args = [join(testPackageDir(), "staple.mjs"), "migrate-check", "--db", db, "--json"];
  if (kind === "hub") args.push("--hub");
  const result = spawnSync(process.execPath, args, { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    ok: true, fromSchema: 1, toSchema: kind === "hub" ? HUB_SCHEMA_VERSION : WORKSPACE_SCHEMA_VERSION, integrity: "ok",
  });
});

const operation = { operation: "install", targetVersion: "1.1.0" };
it("excludes another writer, records stale breaks and never releases a successor's lock", () => {
  const home = scratch();
  const lock = acquireUpdateLock(home, operation);
  const file = join(home, "runtime/update.lock");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readUpdateLock(home)).toMatchObject({ ...operation, pid: process.pid, host: hostname() });
  expect(() => acquireUpdateLock(home, operation)).toThrow(new RegExp("install.*" + process.pid));
  writeFileSync(file, JSON.stringify({ ...readUpdateLock(home), pid: 2147483647 }));
  const next = acquireUpdateLock(home, operation);
  expect(next.staleBreak?.reason).toBe("dead_pid");
  const start = Date.parse(readUpdateLock(home)!.startedAt);
  const successor = acquireUpdateLock(home, { ...operation, now: new Date(start + STALE_LOCK_MS) });
  expect(successor.staleBreak?.reason).toBe("expired");
  lock.release();
  next.release();
  expect(readUpdateLock(home)).not.toBeNull();
  successor.release();
  expect(readUpdateLock(home)).toBeNull();
});

function installed(home: string) {
  const binDir = join(home, "bin");
  installLauncher({ binDir });
  const version = "1.0.0";
  const dir = versionDir(home, version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "staple.mjs"), "");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version, staple: { workspaceSchema: 1, commit: "a".repeat(40) } }));
  writeCurrent(home, {
    schemaVersion: 1, version, entrypoint: relativeEntrypoint(version), manifestHash: "hash",
    previousVersion: "0.9.0", installedAt: new Date().toISOString(),
  });
  return { home, binDir, entrypoint: join(dir, "staple.mjs"), current: { version, channel: "stable" as const, commit: "a".repeat(40) },
    skillOptions: { homeDir: home } };
}

it.each(["EBUSY", "EPERM"])("portable update: retains both pointer versions and N more, skipping %s and links", code => {
  const home = scratch();
  installed(home);
  updateConfig(home, { updates: { retainVersions: 2 } });
  const snapshots = join(home, ".staple/snapshots");
  mkdirSync(snapshots, { recursive: true });
  writeFileSync(join(snapshots, "keep"), "original");
  fs.symlinkSync(snapshots, versionDir(home, "linked"), process.platform === "win32" ? "junction" : "dir");
  for (const [i, version] of ["0.9.0", "0.8.0", "0.7.0", "0.6.0", "0.5.0"].entries()) {
    mkdirSync(versionDir(home, version));
    fs.utimesSync(versionDir(home, version), i + 1, i + 1);
  }
  const remove = fs.rmSync;
  const busy = vi.spyOn(fs, "rmSync").mockImplementation((path, options) => {
    if (path === versionDir(home, "0.7.0")) throw Object.assign(new Error("busy"), { code });
    remove(path, options);
  });
  const result = pruneRetainedVersions(home);
  expect(result.kept.sort()).toEqual(["0.5.0", "0.6.0", "0.9.0", "1.0.0"]);
  expect(result.skippedBusy).toEqual(["0.7.0"]);
  expect(result.removed).toEqual(["0.8.0"]);
  expect(existsSync(versionDir(home, "0.8.0"))).toBe(false);
  expect(existsSync(versionDir(home, "0.7.0"))).toBe(true);
  busy.mockRestore();
  expect(pruneRetainedVersions(home).removed).toEqual(["0.7.0"]);
  expect(readFileSync(join(snapshots, "keep"), "utf8")).toBe("original");
  expect(listInstalledVersions(home).find(v => v.isCurrent)).toMatchObject({ schema: 1, commit: "a".repeat(40) });
});

it.runIf(process.platform === "win32")("portable update: retries a real Windows directory lock on the next prune", async () => {
  const home = scratch();
  installed(home);
  const cwd = versionDir(home, "0.8.0");
  mkdirSync(cwd);
  // Windows holds a process's working directory open until the process exits.
  const holder = spawn(process.execPath, ["-e", "process.stdin.resume(); console.log('ready')"], { cwd });
  try {
    await once(holder.stdout, "data");
    expect(pruneRetainedVersions(home, { retainCount: 0 }).skippedBusy).toEqual(["0.8.0"]);
    expect(existsSync(cwd)).toBe(true);
  } finally {
    const exited = once(holder, "exit");
    holder.stdin.end();
    await exited;
  }
  expect(pruneRetainedVersions(home, { retainCount: 0 }).removed).toEqual(["0.8.0"]);
});

it("uses half-open local idle windows across midnight and recent host activity", () => {
  const idle = (hour: number, start: string, end: string, minutesAgo = 16) => {
    const now = new Date(2026, 0, 15, hour);
    return isHostIdle({ now, idleWindow: { start, end }, liveRuns: [], lastActivityAt: new Date(+now - minutesAgo * 60000).toISOString() });
  };
  expect(idle(23, "23:00", "02:00")).toBe(true);
  expect(idle(1, "23:00", "02:00")).toBe(true);
  expect(idle(2, "23:00", "02:00")).toBe(false);
  expect(idle(4, "02:00", "05:00")).toBe(true);
  expect(idle(4, "02:00", "05:00", 14)).toBe(false);
  expect(idle(12, "02:00", "05:00")).toBe(false);
});

const candidate = {
  version: "1.1.0", channel: "stable" as const, commit: "b".repeat(40),
  hubSchema: HUB_SCHEMA_VERSION, workspaceSchema: WORKSPACE_SCHEMA_VERSION, dist: {},
  engines: { node: ">=22.5.0 <23 || >=23" },
};

function databases(home: string, driver = false) {
  const db = join(home, "workspace.db"), hub = join(home, "hub.db");
  copyFileSync("test/fixtures/schema/workspace-v1.sqlite", db);
  copyFileSync("test/fixtures/schema/hub-v1.sqlite", hub);
  const registry = openDb(hub);
  registry.prepare("INSERT INTO workspaces (slug, prefix, path, added_at) VALUES ('demo', 'DEM', ?, '2025')").run(db);
  registry.close();
  if (driver) {
    const live = openDb(db);
    migrateWorkspace(live);
    live.exec("INSERT INTO runs (id, actor, scope_kind, scope_key, state, started_at, updated_at) VALUES ('run1','test','all','all','active','2025','2025')");
    live.close();
    const stamp = new Date().toISOString();
    writeDriver(db, "run1", { pid: process.pid, host: hostname(), agent: "test", startedAt: stamp, heartbeatAt: stamp,
      ticket: null, sessionPid: null, logDir: home });
  }
  return { db, hub, bytes: () => [currentPath(home), db, hub].map(p => readFileSync(p)) };
}

it("previews schemas and space without creating files or mutating the hub, workspace or pointer", () => {
  const home = scratch(), options = installed(home);
  const { bytes } = databases(home);
  const before = bytes(), files = readdirSync(home, { recursive: true });
  const plan = computeUpdatePreflight({ ...options, release: candidate });
  expect(plan).toMatchObject({ installMode: "managed", launcherVersion: "v2", blockers: [], schemaRises: true });
  expect(plan.databases).toMatchObject([
    { kind: "hub", fromSchema: 1, toSchema: HUB_SCHEMA_VERSION },
    { slug: "demo", fromSchema: 1, toSchema: WORKSPACE_SCHEMA_VERSION },
  ]);
  expect(plan.rehearsalBytes).toBeGreaterThan(0);
  expect(plan.requiredBytes).toBeGreaterThan(plan.rehearsalBytes);
  expect(bytes()).toEqual(before);
  expect(readdirSync(home, { recursive: true })).toEqual(files);
  const blocked = computeUpdatePreflight({ ...options, entrypoint: "src/cli.ts",
    release: { ...candidate, version: "0.7.0", engines: { node: ">=999" }, dist: { unpackedSize: Number.MAX_SAFE_INTEGER } } });
  expect(blocked.installMode).toBe("source");
  for (const reason of [/managed install/, /downgrade/, /Node/, /disk space/]) expect(blocked.blockers.join(" ")).toMatch(reason);
  expect(computeUpdatePreflight({ ...options, entrypoint: "/_npx/staple.mjs", release: candidate }).installMode).toBe("npx");
});

it("keeps a running managed install after another process switches the selected runtime", () => {
  const home = scratch(), options = installed(home);
  writeCurrent(home, { ...readCurrent(home)!, version: "1.0.1", entrypoint: relativeEntrypoint("1.0.1") });
  const plan = computeUpdatePreflight({ ...options, release: candidate });
  expect(plan.installMode).toBe("managed");
  expect(plan.blockers).toEqual([expect.stringMatching(/restart Staple.*1\.0\.1/i)]);
});

async function fixture(driver = false, includeSkill = true) {
  const registry = await testRegistry((_, res) => res.end(tarball));
  const { home } = registry;
  const options = installed(home);
  const files = databases(home, driver);
  const dir = join(home, "package");
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "assets/index.html"), "demo");
  const { version, engines, dist, ...staple } = candidate;
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version, engines, staple }));
  if (includeSkill) {
    mkdirSync(join(dir, "skills/staple"), { recursive: true });
    writeFileSync(join(dir, "skills/staple/SKILL.md"), "---\nname: staple\n---\nUpdated\n");
  }
  fs.cpSync(join(testPackageDir(), "chunks"), join(dir, "chunks"), { recursive: true });
  copyFileSync(join(testPackageDir(), "staple.mjs"), join(dir, "staple.mjs"));
  const tarball = execFileSync("tar", ["-czf", "-", "package"], { cwd: home, maxBuffer: 50 * 1024 * 1024 });
  const integrity = "sha512-" + createHash("sha512").update(tarball).digest("base64");
  updateConfig(home, { updates: { requireSignatures: false } });
  const progress = () => JSON.parse(readFileSync(join(home, "updates/progress.json"), "utf8"));
  return { ...files, home, progress, options: { ...registry, ...options, release: { ...candidate, dist: { integrity } } } };
}

it.each(["download", "verify", "stage", "rehearse"])("cancels during %s before switching", async phase => {
  const { home, options, bytes } = await fixture();
  const before = bytes();
  const result = await runLocalUpdate({ ...options, isCancelled: () => {
    const file = join(home, "updates/progress.json");
    return existsSync(file) && JSON.parse(readFileSync(file, "utf8")).phase === phase;
  } });
  expect(result.outcome).toBe("cancelled");
  expect(bytes()).toEqual(before);
  expect(readUpdateLock(home)).toBeNull();
  expect(readUpdateHistory(home)).toMatchObject([{ outcome: "cancelled", migratedWorkspaces: [] }]);
  expect(readUpdateState(home).downloadedRelease).toBeNull();
});

it("includes WAL commits in rehearsal and refuses a conflicting migration without touching the originals", async () => {
  const { home, db, options, bytes } = await fixture();
  const live = openDb(db);
  try {
    live.exec("PRAGMA wal_autocheckpoint=0; ALTER TABLE comments ADD COLUMN idempotency_key TEXT");
    const before = bytes(), wal = readFileSync(db + "-wal");
    await expect(runLocalUpdate(options)).rejects.toThrow(/rehearsal failed for demo/);
    expect(bytes()).toEqual(before);
    expect(readFileSync(db + "-wal")).toEqual(wal);
    expect(readdirSync(join(home, "runtime/staging/rehearsal"))).toEqual([]);
    expect(readUpdateLock(home)).toBeNull();
    expect(readUpdateHistory(home)).toMatchObject([{ outcome: "failed", phaseFailed: "rehearse" }]);
  } finally { live.close(); }
});

it("defers a rising hub schema after rehearsal when a local driver is live", async () => {
  const { home, options, bytes, progress } = await fixture(true);
  const before = bytes();
  const plan = computeUpdatePreflight(options);
  expect(plan.isHostIdle).toBe(false);
  expect(plan.liveRuns).toMatchObject([{ runId: "run1", pid: process.pid }]);
  const result = await runLocalUpdate(options);
  expect(result).toMatchObject({ outcome: "waiting", waitingOnRuns: plan.liveRuns });
  expect(progress()).toMatchObject({ phase: "rehearse", state: "waiting" });
  expect(readdirSync(join(home, "runtime/staging/rehearsal"))).toEqual([]);
  expect(bytes()).toEqual(before);
  expect(readUpdateLock(home)).toBeNull();
});

it.each(["downloadOnly", "waiting"])("cannot publish %s after another updater takes the lock", async mode => {
  const { home, options, progress } = await fixture(mode === "waiting");
  await runLocalUpdate({ ...options, downloadOnly: true });
  const saved = readUpdateState(home).downloadedRelease!;
  const takeOver = () => {
    const row = progress();
    if (row.phase === "rehearse" && row.state === "running") {
      acquireUpdateLock(home, { ...operation, now: new Date(Date.now() + STALE_LOCK_MS) });
      writeFileSync(join(home, "updates/progress.json"), JSON.stringify({ id: "successor" }));
    }
    return false;
  };
  await expect(runLocalUpdate({ ...options, downloadOnly: mode === "downloadOnly", isCancelled: takeOver }))
    .rejects.toMatchObject({ code: "conflict", message: "Update lock ownership changed." });
  expect(progress()).toEqual({ id: "successor" });
  expect(readUpdateState(home).downloadedRelease).toEqual(saved);
  expect(existsSync(saved.path)).toBe(true);
  expect(readUpdateHistory(home)[0]).toMatchObject({ outcome: "failed", migratedWorkspaces: [] });
});

it("publishes the verified download only after rehearsal and leaves the pointer alone", async () => {
  const { home, options, bytes } = await fixture();
  const before = bytes();
  expect((await runLocalUpdate({ ...options, downloadOnly: true })).outcome).toBe("downloaded");
  const saved = readUpdateState(home).downloadedRelease!;
  expect(saved.version).toBe(candidate.version);
  expect(existsSync(saved.path)).toBe(true);
  expect(bytes()).toEqual(before);
  expect(readUpdateHistory(home)).toEqual([]);
  expect((await runLocalUpdate(options)).outcome).toBe("installed");
  expect(options.requests).toHaveLength(1);
  expect(readUpdateState(home).downloadedRelease).toBeNull();
  expect(existsSync(saved.path)).toBe(false);
});

it("installs despite a missing skill, restarts after cutover and tolerates corrupt history lines", async () => {
  const { home, options, db, hub, progress } = await fixture(false, false);
  const before = [db, hub].map(path => readFileSync(path));
  await runLocalUpdate({ ...options, isCancelled: () => true });
  fs.appendFileSync(join(home, "updates/history.jsonl"), "garbage\n{}\n");
  const onRestart = vi.fn(async () => {
    expect(progress().phase).toBe("restart");
    expect(readCurrent(home)).toMatchObject({ version: "1.1.0", previousVersion: "1.0.0" });
    return { outcome: "restarted" as const };
  });
  const result = await runLocalUpdate({ ...options, onRestart });
  expect(onRestart).toHaveBeenCalledOnce();
  expect(result.outcome).toBe("installed");
  expect(result.warnings.join(" ")).toMatch(/skill/i);
  expect([db, hub].map(path => readFileSync(path))).toEqual(before);
  expect(readUpdateHistory(home)).toMatchObject([
    { fromVersion: "1.0.0", toCommit: candidate.commit, outcome: "installed", migratedWorkspaces: ["demo"], warnings: result.warnings },
    { outcome: "cancelled" },
  ]);
  expect(readUpdateHistory(home, { limit: 1 })).toHaveLength(1);
  expect(readUpdateLock(home)).toBeNull();
});

it("keeps concurrent observations for distinct origins and ignores corrupt and temporary files", async () => {
  const home = scratch();
  const origins = Array.from({ length: 12 }, (_, i) => "https://worker-" + i + ".invalid");
  const writer = `
    import { rememberWorkerStatus } from "./src/core/cloud/worker-status.ts";
    const [home, ...origins] = process.argv.slice(1);
    for (const origin of origins) rememberWorkerStatus(home, origin, { protocol: { min: 1, max: 5 }, foldVersion: 2 });
  `;
  await Promise.all([0, 1, 2, 3].map(async index => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", writer, home,
      ...origins.filter((_, i) => i % 4 === index)], { stdio: "inherit" });
    expect((await once(child, "exit"))[0]).toBe(0);
  }));
  const dir = join(home, "updates", "worker-status");
  writeFileSync(join(dir, "0".repeat(24) + ".json"), "{");
  writeFileSync(join(dir, ".pending.tmp"), "{}");
  const observed = readWorkerStatus(home);
  expect(Object.keys(observed).sort()).toEqual(origins.sort());
  for (const origin of origins) expect(observed[origin]).toMatchObject({ origin, protocolMax: 5, foldVersion: 2 });
});

it("shares observations only across the same origin, with explicit status taking priority and no preflight traffic", async () => {
  const home = scratch(), options = installed(home);
  const endpoint = parseEndpoint("https://WORKER.invalid:443/");
  const release = { ...candidate, derived: { workerProtocolMin: 6, workerCapabilities: ["members", "fleet", "blobs"] } };
  for (const repositoryId of ["one", "two", "other"]) {
    writeConnection(home, { schemaVersion: 1, repositoryId, deviceId: "here", label: null,
      endpoint: repositoryId === "other" ? "https://other.invalid" : endpoint.origin, connectedAt: new Date().toISOString(),
      protocol: 4, credentialMechanism: "file", backup: false, auto: false });
  }
  await fetchCapabilities(endpoint, { home, fetchImpl: async () => Response.json({
    protocol: { min: 1, max: 6 }, members: true, fleet: true, blobs: { maxBytes: 500 },
  }) });
  expect(readWorkerStatus(home)[endpoint.origin]).toMatchObject({
    protocolMin: 1, protocolMax: 6, capabilities: ["members", "fleet", "blobs"], checkedAt: expect.any(String),
  });
  const network = vi.spyOn(globalThis, "fetch");
  const plan = computeUpdatePreflight({ ...options, release,
    workerStatus: { two: { protocol: 5, capabilities: ["members", "blobs"] } } });
  expect(plan.workers).toEqual(expect.arrayContaining([
    { repositoryId: "one", protocol: 6, workerProtocolMin: 6, missing: [] },
    { repositoryId: "two", protocol: 5, workerProtocolMin: 6, missing: ["fleet"] },
    { repositoryId: "other", protocol: 4, workerProtocolMin: 6, missing: ["members", "fleet", "blobs"] },
  ]));
  expect(plan.warnings.some(w => w.startsWith("one "))).toBe(false);
  const key = createHash("sha256").update(endpoint.origin).digest("hex").slice(0, 24);
  writeFileSync(join(home, "updates", "worker-status", key + ".json"), "{");
  expect(computeUpdatePreflight({ ...options, release }).workers.every(w => w.protocol === 4)).toBe(true);
  expect(network).not.toHaveBeenCalled();
});

it("reports connected Worker requirements, active UI records and recent local heartbeats without a network call", () => {
  const home = scratch(), options = installed(home);
  const { db } = databases(home);
  const live = openDb(db);
  migrateWorkspace(live);
  const at = new Date().toISOString();
  live.prepare("INSERT INTO attempt_heartbeats VALUES ('work', ?)").run(at);
  live.close();
  writeConnection(home, { schemaVersion: 1, repositoryId: "demo", deviceId: "here", label: null,
    endpoint: "https://worker.invalid", connectedAt: at, protocol: 2, credentialMechanism: "file", backup: false, auto: false });
  writeServerRecord(home, { pid: process.pid, port: 4000, version: "1.0.0", commit: null, channel: "stable", mode: "hub", startedAt: at });
  const release = { ...candidate, derived: { workerProtocolMin: 3, workerCapabilities: ["members", "fleet"] } };
  const plan = computeUpdatePreflight({ ...options, release,
    workerStatus: { demo: { protocol: 2, capabilities: ["members"] } } });
  expect(plan.servers).toMatchObject([{ port: 4000 }]);
  expect(plan.workers).toMatchObject([{ protocol: 2, workerProtocolMin: 3, missing: ["fleet"] }]);
  expect(plan.warnings.join(" ")).toMatch(/protocol 3.*fleet/);
  expect(plan.isHostIdle).toBe(false);
  expect(plan.lastActivityAt).toBe(at);
});

it("checks cancellation through rehearsal and installs the candidate skill on a forced switch", async () => {
  const { home, options, progress } = await fixture(true);
  const phases: string[] = [];
  const result = await runLocalUpdate({ ...options, force: true,
    skillOptions: { homeDir: home, harnesses: ["codex"], install: true },
    isCancelled: () => {
      if (existsSync(join(home, "updates/progress.json"))) phases.push(progress().phase);
      return false;
    },
    onRestart: async () => {
      expect(readCurrent(home)?.version).toBe(candidate.version);
      const dir = join(home, ".codex/skills/staple");
      expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("Updated");
      expect(JSON.parse(readFileSync(join(dir, ".staple-skill.json"), "utf8")).version).toBe(candidate.version);
      return { outcome: "restarted" };
    },
  });
  expect(phases).toEqual(["download", "verify", "stage", "rehearse"]);
  expect(result.outcome).toBe("installed");
  expect(readUpdateHistory(home)[0]?.skillsUpdated).toHaveLength(1);
});

it("discards a modified prepared tarball and downloads a fresh copy on retry", async () => {
  const { home, options, bytes } = await fixture();
  const before = bytes();
  await runLocalUpdate({ ...options, downloadOnly: true });
  const saved = readUpdateState(home).downloadedRelease!;
  writeFileSync(saved.path, "changed");
  await expect(runLocalUpdate(options)).rejects.toThrow(/integrity mismatch/);
  expect(readUpdateHistory(home)[0]).toMatchObject({ outcome: "failed", phaseFailed: "verify" });
  expect(bytes()).toEqual(before);
  expect(existsSync(saved.path)).toBe(false);
  expect(readUpdateState(home).downloadedRelease).toBeNull();
  expect((await runLocalUpdate(options)).outcome).toBe("installed");
  expect(options.requests).toHaveLength(2);
});

it("reports a rollback from the restart hook and leaves retained versions alone", async () => {
  const { home, options } = await fixture();
  const previous = readCurrent(home)!;
  const result = await runLocalUpdate({ ...options, onRestart: async () => {
    writeCurrent(home, previous);
    return { outcome: "rolled_back", rolledBackTo: previous.version, error: "health check failed" };
  } });
  expect(result.outcome).toBe("rolled_back");
  expect(readUpdateHistory(home)).toMatchObject([{ outcome: "rolled_back", rolledBackTo: previous.version, phaseFailed: "restart" }]);
  expect(readCurrent(home)).toEqual(previous);
  expect(existsSync(versionDir(home, candidate.version))).toBe(true);
});

it.each<[string, (db: string) => void, string[], RegExp | null]>([
  ["none when the failed runtime opened none", () => {}, [], null],
  ["the ones it migrated", db => { const live = openDb(db); migrateWorkspace(live); live.close(); }, ["demo"], null],
  ["every rehearsed one when the databases cannot be read", db => writeFileSync(db, "not a database"), ["demo"],
    /Could not check which workspaces were migrated: Cannot inspect local databases/],
])("records after a rollback %s", async (_name, touch, migratedWorkspaces, warning) => {
  const { home, db, options } = await fixture();
  const previous = readCurrent(home)!;
  const result = await runLocalUpdate({ ...options, onRestart: async () => {
    writeCurrent(home, previous);
    touch(db);
    return { outcome: "rolled_back", rolledBackTo: previous.version, error: "health check failed" };
  } });
  const [row] = readUpdateHistory(home);
  expect(row).toMatchObject({ outcome: "rolled_back", migratedWorkspaces });
  expect(readUpdateState(home).lastRollback).toMatchObject({ updateId: result.id, migratedWorkspaces });
  const warned = row!.warnings!.filter(text => text.startsWith("Could not check"));
  if (warning) expect(warned).toEqual([expect.stringMatching(warning)]);
  else expect(warned).toEqual([]);
});

it("distinguishes a synced checkout from a local claim when deciding whether the host is idle", () => {
  const home = scratch(), options = { ...installed(home), release: candidate };
  const { db } = databases(home);
  const live = openDb(db);
  try {
    migrateWorkspace(live);
    const now = new Date().toISOString();
    live.prepare(`INSERT INTO issues (id, identifier, title, normalized_title, checkout_agent, checkout_at, created_at, updated_at)
      VALUES ('a', 'DEM-1', 'demo', 'demo', 'test', ?, ?, ?)`).run(now, now, now);
    live.prepare(`INSERT INTO attempts (id, issue_id, agent, state, opened_by, started_at, device_id, claim_scope, estimate_at_start, provenance)
      VALUES ('claim', 'a', 'test', 'running', 'checkout', ?, 'remote', 'local', '{}', '{}')`).run(now);
    expect(computeUpdatePreflight(options).isHostIdle).toBe(true);
    live.exec("UPDATE attempts SET device_id = NULL");
    expect(computeUpdatePreflight(options).isHostIdle).toBe(false);
  } finally { live.close(); }
});

it("projects consent, availability, preparation, cutover and recovery onto the managed status", () => {
  const home = scratch(), options = installed(home);
  const state = () => buildUpdateStatus(home, options.current, options).state;
  expect(state()).toBe("unasked");
  updateConfig(home, { updates: { check: false } });
  expect(state()).toBe("off");
  updateConfig(home, { updates: { check: true } });
  expect(state()).toBe("current");
  const available = { ...readUpdateState(home), latestByChannel: { stable: candidate } };
  writeUpdateState(home, available);
  expect(state()).toBe("available");
  writeUpdateState(home, { ...available, skippedVersion: candidate.version });
  expect(state()).toBe("skipped");
  writeUpdateState(home, { ...available, consecutiveFailures: 1 });
  expect(state()).toBe("check_failed");
  writeUpdateState(home, { ...available, latestByChannel: { stable: { ...candidate, engines: { node: ">=999" } } } });
  expect(state()).toBe("blocked");
  const lock = acquireUpdateLock(home, operation);
  const job = { id: "job", targetVersion: candidate.version, state: "running" };
  for (const [phase, expected] of [["download", "downloading"], ["stage", "preparing"], ["switch", "switching"],
    ["restart", "restarting"]] as const) {
    writeProgress(home, { ...job, phase });
    expect(state()).toBe(expected);
  }
  writeProgress(home, { ...job, phase: "restart", checkingHealth: true });
  expect(state()).toBe("checking_health");
  lock.release();
  writeProgress(home, { ...job, phase: "rehearse", state: "failed" });
  expect(state()).toBe("failed");
  writeProgress(home, { ...job, phase: "rehearse", state: "waiting" });
  writeUpdateState(home, { ...available, downloadedRelease: { version: candidate.version, path: "test", integrity: "test" } });
  expect(state()).toBe("waiting");
  writeProgress(home, { ...job, phase: "rehearse", state: "downloaded" });
  expect(state()).toBe("ready");
  writeUpdateState(home, { ...available, latestByChannel: {}, updatedBannerUntil: new Date(Date.now() + 60000).toISOString() });
  expect(state()).toBe("updated");
  // A newer release (e.g. a hotfix or channel switch right after upgrading) must not be hidden behind the 24h updated banner.
  writeUpdateState(home, { ...available, updatedBannerUntil: new Date(Date.now() + 60000).toISOString() });
  expect(state()).toBe("available");
  writeUpdateState(home, { ...available, lastRollback: { updateId: job.id, at: new Date().toISOString(),
    failedVersion: candidate.version, rolledBackTo: options.current.version, error: "health", migratedWorkspaces: [] } });
  expect(state()).toBe("rolled_back");
});

it("keeps an idle job cancellable before switching and scopes its sentinel to that job", async () => {
  const { options, home, progress } = await fixture();
  const pending = runLocalUpdate({ ...options, waitForIdle: true, canInstall: () => false });
  await vi.waitFor(() => expect(progress().state).toBe("waiting"), { timeout: 10000 });
  const cancelled = cancelUpdate(home);
  expect(await pending).toMatchObject({ id: cancelled.jobId, outcome: "cancelled" });
  expect(readCurrent(home)?.version).toBe(options.current.version);
  expect((await runLocalUpdate(options)).outcome).toBe("installed");
}, 20000);

it("recovers from orphaned running and waiting progress without hiding a pending runtime swap", () => {
  const home = scratch(), options = installed(home);
  const state = (now?: Date) => buildUpdateStatus(home, options.current, { ...options, now }).state;
  const job = { id: "interrupted", targetVersion: candidate.version, phase: "rehearse" } as const;
  const started = new Date();
  const expired = new Date(+started + STALE_LOCK_MS);
  for (const [progress, active] of [["running", "preparing"], ["waiting", "waiting"]] as const) {
    writeProgress(home, { ...job, state: progress });
    expect(state()).toBe("unasked");
    const lock = acquireUpdateLock(home, { ...operation, now: started });
    expect(state(started)).toBe(active);
    expect(state(expired)).toBe("unasked");
    lock.release();
  }
  writeProgress(home, { ...job, phase: "switch", state: "running" });
  writeCurrent(home, { ...readCurrent(home)!, version: candidate.version, entrypoint: relativeEntrypoint(candidate.version) });
  expect(state()).toBe("ready");
});

it("retires failed progress after skipping the target or installing it manually", () => {
  const home = scratch(), options = installed(home);
  const available = { ...readUpdateState(home), latestByChannel: { stable: candidate } };
  writeUpdateState(home, available);
  writeProgress(home, { id: "failed", targetVersion: candidate.version, phase: "download", state: "failed" });
  expect(buildUpdateStatus(home, options.current, options).state).toBe("failed");
  writeUpdateState(home, { ...available, skippedVersion: candidate.version });
  expect(buildUpdateStatus(home, options.current, options).state).toBe("skipped");
  writeUpdateState(home, available);
  updateConfig(home, { updates: { check: true } });
  const entrypoint = join(versionDir(home, candidate.version), "staple.mjs");
  mkdirSync(versionDir(home, candidate.version));
  writeFileSync(entrypoint, "");
  writeCurrent(home, { ...readCurrent(home)!, version: candidate.version, entrypoint: relativeEntrypoint(candidate.version) });
  expect(buildUpdateStatus(home, candidate, { ...options, entrypoint }).state).toBe("current");
});

it("keeps the notes of every release the last update crossed, for What's new after it", () => {
  const home = scratch(), options = installed(home);
  const running = { ...options.current, version: "2.2.0", channel: "stable" as const };
  const note = (version: string) => ({ version, date: "2026-12-09", highlights: [], manualActions: [] });
  writeUpdateState(home, { ...readUpdateState(home), notesByChannel: { stable: ["2.3.0", "2.2.0", "2.1.0", "2.0.0", "1.9.0"].map(note) } });
  const versions = () => buildUpdateStatus(home, running, options).installedReleases.map(({ version }) => version);
  // Installed some other way: only its own notes are known to be news.
  expect(versions()).toEqual(["2.2.0"]);
  appendUpdateHistory(home, { id: "one", at: new Date().toISOString(), trigger: "settings", fromVersion: "2.0.0", fromCommit: null,
    toVersion: "2.2.0", toCommit: null, durationMs: 1, outcome: "installed", migratedWorkspaces: [], skillsUpdated: [] });
  expect(versions()).toEqual(["2.2.0", "2.1.0"]);
  expect(buildUpdateStatus(home, { ...running, channel: "dev" }, options).installedReleases).toEqual([]);
});
