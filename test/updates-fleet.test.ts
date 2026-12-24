import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  prioritizeFleetDevice, readCachedFleet, setFleetPolicy, startFleetSyncLoop, syncFleet, triggerFleetUpdateAllNow,
  withdrawFleetReport, type FleetPolicy,
} from "../src/core/cloud/fleet.js";
import { readConfig, updateConfig } from "../src/config/file.js";
import { EMPTY_AUTO_SYNC_STATE, writeAutoSyncState } from "../src/core/cloud/auto-state.js";
import { writeConnection } from "../src/core/cloud/connection.js";
import { fileCredentialStore } from "../src/core/cloud/credential-store.js";
import { openDb } from "../src/core/db.js";
import { Hub } from "../src/core/hub.js";
import { writeDriver } from "../src/core/run-attachment.js";
import { HUB_SCHEMA_VERSION, WORKSPACE_SCHEMA_VERSION, migrateWorkspace } from "../src/core/schema.js";
import * as registry from "../src/core/updates/registry.js";
import { readUpdateState } from "../src/core/updates/state.js";
import { readUpdateHistory } from "../src/core/updates/history.js";
import { readCurrent, writeCurrent } from "../src/install/current.js";
import { installLauncher } from "../src/install/launcher.js";
import { relativeEntrypoint, versionDir } from "../src/install/types.js";
import { updateRoutes } from "../src/ui/update-routes.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";
import { testRegistry } from "./fixtures/update-registry.js";
import { npmSigner, testAuthority } from "./fixtures/update-signatures.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

const current = { version: "1.0.0", channel: "stable" as const, commit: "a".repeat(40) };
const initial = {
  revision: 1, mode: "off", channel: "stable", target: "latest", triggerNonce: 0,
  installWindow: null, priorityDeviceId: null, updatedByDeviceId: "self", updatedAt: new Date().toISOString(),
};

async function fixture(followHub = true) {
  const worker = {
    fleet: true, protocol: { min: 1, max: 6 }, offline: false, revoked: false, unclaimed: false,
    probes: [] as number[], reports: [] as string[],
    policy: { ...initial } as FleetPolicy | null,
    runtime: null as Record<string, unknown> | null,
    calls: [] as string[], headers: [] as string[],
  };
  const server = await testRegistry(async (req, res) => {
    const json = (body: unknown, status = 200) => res.writeHead(status).end(JSON.stringify(body));
    if (worker.offline) return req.socket.destroy();
    if (req.url === "/v1/capabilities") {
      const protocol = Number(req.headers["staple-protocol"]);
      worker.probes.push(protocol);
      if (protocol < worker.protocol.min || protocol > worker.protocol.max) return json({ code: "protocol_unsupported" }, 426);
      return json({ protocol: worker.protocol, ...(worker.fleet && { fleet: true }) });
    }
    if (req.headers.authorization !== "Bearer test-token" || req.headers["staple-device"] !== "self") return json({ code: "auth" }, 401);
    if (worker.revoked) return json({ code: "revoked" }, 403);
    if (worker.unclaimed) return json({ code: "conflict", requestVocabulary: "hub", message: "not configured as a hub" }, 409);
    const path = req.url?.replace("/v1/repos/" + id, "");
    worker.calls.push(req.method + " " + path);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (path === "/fleet/devices/self") {
      if (req.method === "DELETE" && !raw) {
        worker.runtime = null;
        return json({ deviceId: "self", deleted: true });
      }
      if (req.method === "PUT") {
        const report = JSON.parse(raw);
        worker.reports.push(report.updateState);
        worker.runtime = { ...report, reportedAt: new Date().toISOString() };
        return json({ deviceId: "self", runtime: worker.runtime });
      }
    }
    if (path === "/fleet" && req.method === "GET") return json({
      policy: worker.policy, devices: [{ deviceId: "self", label: "Laptop", lastSeenAt: 123, runtime: worker.runtime }],
    });
    if (path === "/fleet/policy" && req.method === "PUT") {
      const revision = worker.policy?.revision ?? 0;
      const match = String(req.headers["if-match"]);
      worker.headers.push(match);
      if (match !== '"' + revision + '"') return json({ code: "conflict", currentRevision: revision }, 409);
      const body = JSON.parse(raw);
      if (Object.keys(body).some(k => !["mode", "channel", "target", "installWindow", "priorityDeviceId", "triggerNonce"].includes(k))) {
        return json({ code: "validation" }, 400);
      }
      worker.policy = { ...initial, triggerNonce: worker.policy?.triggerNonce ?? 0, ...body, revision: revision + 1 };
      res.setHeader("ETag", '"' + (revision + 1) + '"');
      return json({ policy: worker.policy });
    }
    return json({ code: "not_found" }, 404);
  });
  const { home } = server;
  const hub = Hub.openAt(home);
  const id = hub.hubId();
  hub.close();
  writeConnection(home, {
    schemaVersion: 1, repositoryId: id, endpoint: server.loopbackRegistry, deviceId: "self", label: null,
    credentialMechanism: "file", connectedAt: new Date().toISOString(), auto: false, backup: false, registry: false, protocol: 6,
  });
  fileCredentialStore(home).write(id, "test-token");
  updateConfig(home, { updates: { followHub } });
  return { home, current, worker, server };
}

it("withdraws through config set and leaves explicit inspection read-only without consent", async () => {
  const { home, worker } = await fixture();
  await syncFleet({ home, current });
  expect(worker.runtime).toMatchObject({ following: true, version: current.version });
  const cli = await spawnAsync(process.execPath, cliNodeArgs(["config", "set", "updates.followHub", "false"]), {
    env: { ...process.env, STAPLE_HOME: home }, encoding: "utf8",
  });
  expect(cli.status, cli.stderr).toBe(0);
  expect(readConfig(home).config.updates.followHub).toBe(false);
  expect(worker.runtime).toBeNull();
  await syncFleet({ home, current });
  expect(worker.calls).toEqual(["PUT /fleet/devices/self", "GET /fleet", "DELETE /fleet/devices/self", "GET /fleet"]);
  expect(readCachedFleet(home)?.devices).toEqual([{ deviceId: "self", label: "Laptop", lastSeenAt: 123, runtime: null }]);
});

it("keeps a failed withdrawal pending until the next fleet contact", async () => {
  const ctx = await fixture();
  await syncFleet(ctx);
  updateConfig(ctx.home, { updates: { followHub: false } });
  ctx.worker.offline = true;
  expect(await withdrawFleetReport(ctx)).toMatchObject({ pending: true });
  ctx.worker.offline = false;
  await syncFleet(ctx);
  await syncFleet(ctx);
  expect(ctx.worker.calls.slice(2)).toEqual(["DELETE /fleet/devices/self", "GET /fleet", "GET /fleet"]);
  expect(ctx.worker.runtime).toBeNull();
});

it.each([1, 2])("probes a protocol-5 Worker at protocol 1 and handles a refused probe (min %i)", async min => {
  const ctx = await fixture();
  ctx.worker.fleet = false;
  ctx.worker.protocol = { min, max: 5 };
  expect(await syncFleet(ctx)).toEqual({ supported: false, reason: "worker_lacks_fleet" });
  expect(ctx.worker.probes).toEqual([1]);
  expect(ctx.worker.calls).toEqual([]);
});

it("handles old Workers, offline recovery, and revocation without acting on stale policy", async () => {
  const ctx = await fixture();
  ctx.worker.fleet = false;
  expect(await syncFleet(ctx)).toEqual({ supported: false, reason: "worker_lacks_fleet" });
  expect(ctx.worker.calls).toEqual([]);
  ctx.worker.fleet = true;
  ctx.worker.offline = true;
  expect(await syncFleet(ctx)).toMatchObject({ reason: "offline" });
  Object.assign(ctx.worker.policy!, { mode: "notify", target: "2.0.0" });
  ctx.worker.offline = false;
  await syncFleet(ctx);
  expect(readCachedFleet(ctx.home)).toMatchObject({ status: "ok", updateState: "available", targetVersion: "2.0.0" });
  ctx.worker.revoked = true;
  expect(await syncFleet(ctx)).toMatchObject({ reason: "revoked" });
  expect(readCachedFleet(ctx.home)?.status).toBe("revoked");
  expect(readUpdateHistory(ctx.home)).toEqual([]);
});

it("uses quoted policy revisions, preserves trigger nonces and exposes stale writers", async () => {
  const { home, worker } = await fixture(false);
  worker.policy = null;
  const policy = { mode: "auto", channel: "stable", target: "latest" } as const;
  await setFleetPolicy(home, policy, { expectedRevision: 0 });
  await expect(setFleetPolicy(home, policy, { expectedRevision: 0 })).rejects.toMatchObject({ code: "conflict", detail: { currentRevision: 1 } });
  await triggerFleetUpdateAllNow(home);
  await prioritizeFleetDevice(home, "self");
  expect(worker.headers).toEqual(['"0"', '"0"', '"1"', '"2"']);
  expect(worker.policy).toMatchObject({ ...policy, revision: 3, triggerNonce: 1, priorityDeviceId: "self" });
  expect(worker.runtime).toBeNull();
});

it("keeps each saved policy and its revision in the cached answer, and makes up no cache of its own", async () => {
  const { home, worker } = await fixture();
  const policy = { mode: "auto" as const, channel: "stable" as const, target: "latest" };
  await setFleetPolicy(home, policy, { expectedRevision: worker.policy!.revision });
  expect(readCachedFleet(home)).toBeNull();
  await syncFleet({ home, current });
  const before = readCachedFleet(home)!;
  await setFleetPolicy(home, { ...policy, mode: "notify" }, { expectedRevision: before.policy!.revision });
  expect(readCachedFleet(home)).toEqual({ ...before, policy: worker.policy });
  expect(worker.policy).toMatchObject({ mode: "notify", revision: before.policy!.revision + 1 });
  await triggerFleetUpdateAllNow(home);
  expect(readCachedFleet(home)?.policy).toEqual(worker.policy);
  expect(worker.policy?.triggerNonce).toBe(before.policy!.triggerNonce + 1);
  await prioritizeFleetDevice(home, "self");
  expect(readCachedFleet(home)?.policy).toEqual(worker.policy);
  expect(worker.policy?.priorityDeviceId).toBe("self");
  // A page opened again saves against what it reads here, and a refused write changes nothing.
  const { revision } = readCachedFleet(home)!.policy!;
  await expect(setFleetPolicy(home, policy, { expectedRevision: revision - 1 })).rejects.toMatchObject({ code: "conflict" });
  expect(readCachedFleet(home)?.policy?.revision).toBe(revision);
  await setFleetPolicy(home, policy, { expectedRevision: revision });
});

it("does not label an unclaimed hub as holding a workspace", async () => {
  const ctx = await fixture();
  ctx.worker.unclaimed = true;
  await expect(syncFleet(ctx)).rejects.toMatchObject({
    code: "conflict", message: expect.not.stringContaining("holds a workspace"), detail: { serverMessage: "not configured as a hub" },
  });
});

it("projects only runtime fields and paused slugs, excluding paths and failure messages", async () => {
  const ctx = await fixture();
  const hub = Hub.openAt(ctx.home);
  const at = new Date().toISOString();
  for (const slug of ["ahead", "offline"]) {
    hub.register({ slug, prefix: slug.toUpperCase(), path: join(ctx.home, slug), kind: "repo" });
    hub.recordRepositoryId(slug, slug);
    writeAutoSyncState(ctx.home, slug, { ...EMPTY_AUTO_SYNC_STATE, consecutiveFailures: 1,
      lastFailure: { code: slug === "ahead" ? "schema_ahead" : "offline", message: "private.example/" + ctx.home, at, since: at } });
  }
  hub.close();
  await syncFleet(ctx);
  expect(ctx.worker.runtime).toEqual({
    ...current, following: true, installMode: "source", nodeMajor: Number(process.versions.node.split(".")[0]),
    workspaceSchema: WORKSPACE_SCHEMA_VERSION, hubSchema: HUB_SCHEMA_VERSION, platformFamily: expect.stringMatching(/^(linux|windows|macos|other)$/),
    schemaAheadWorkspaces: [{ slug: "ahead" }], updateState: "current", errorCode: null, targetVersion: null, reportedAt: expect.any(String),
  });
});

const closed = { start: "23:00", end: "02:00" };

async function managed(target = "latest") {
  const ctx = await fixture();
  const { home, worker } = ctx;
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const binDir = join(home, "bin");
  installLauncher({ binDir });
  const dir = versionDir(home, current.version);
  const entrypoint = join(dir, "staple.mjs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(entrypoint, "");
  writeCurrent(home, {
    schemaVersion: 1, version: current.version, entrypoint: relativeEntrypoint(current.version),
    manifestHash: "hash", previousVersion: null, installedAt: now.toISOString(),
  });
  updateConfig(home, { updates: { check: true } });
  const version = target === "latest" ? "1.2.0" : target;
  const staple = {
    channel: "stable", workspaceSchema: WORKSPACE_SCHEMA_VERSION, hubSchema: HUB_SCHEMA_VERSION,
    commit: "b".repeat(40), release: { derived: { workerCapabilities: ["fleet"], workerProtocolMin: 6 } },
  };
  const root = join(home, "package");
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "assets/index.html"), "ok");
  writeFileSync(join(root, "staple.mjs"), "#!/usr/bin/env node\n", { mode: 0o755 });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version, staple }));
  const bytes = execFileSync("tar", ["-czf", "-", "package"], { cwd: home });
  const digest = createHash("sha512").update(bytes).digest();
  const integrity = "sha512-" + digest.toString("base64");
  const signer = npmSigner("local");
  const ca = testAuthority();
  onTestFinished(ca.close);
  const delivery = {
    bytes, attestation: ca.attestation({ version, digest: digest.toString("hex") }),
    signatures: [signer.signature(version, integrity)], onDownload: () => {},
  };
  const tarball = "/staple-cli/-/staple-cli-" + version + ".tgz";
  const attestations = "/-/npm/v1/attestations/staple-cli@" + version;
  const registry = await testRegistry((req, res) => {
    if (req.url === "/staple-cli") {
      const dist = { integrity, signatures: delivery.signatures, attestations: { url: registry.loopbackRegistry + attestations } };
      res.end(JSON.stringify({
        "dist-tags": { latest: "1.2.0" }, versions: { "1.2.0": { staple }, [version]: { version, staple, dist } },
      }));
    } else if (req.url === tarball) {
      delivery.onDownload();
      res.end(delivery.bytes);
    } else if (req.url === "/-/npm/v1/keys") res.end(JSON.stringify({ keys: [signer.key] }));
    else if (req.url === attestations) res.end(JSON.stringify({ attestations: [delivery.attestation] }));
    else res.writeHead(404).end();
  });
  Object.assign(worker.policy!, { mode: "auto", target, dist: { tarball: "https://elsewhere.invalid" }, force: true });
  return { ...ctx, binDir, entrypoint, skillOptions: false as const, now, loopbackRegistry: registry.loopbackRegistry,
    requests: registry.requests, trustedRoots: [ca.root], delivery, derived: staple.release.derived, version };
}

it("waits for the UI startup check before reading the pinned release", async () => {
  const ctx = await managed("1.1.0");
  Object.assign(ctx.worker.policy!, { installWindow: closed });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ctx.now);
  const fetchImpl = globalThis.fetch;
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const fetchRegistry = vi.spyOn(globalThis, "fetch").mockReturnValue(pending);
  const stop = registry.startUpdateChecks(ctx.home, current);
  onTestFinished(stop);
  const fleetCheck = vi.spyOn(registry, "checkForUpdates");
  const exchange = syncFleet({ ...ctx, loopbackRegistry: undefined, fetchImpl });
  await vi.waitFor(() => expect(fleetCheck).toHaveBeenCalled());
  finish(Response.json({ "dist-tags": { latest: "1.2.0" }, versions: {
    "1.2.0": {}, "1.1.0": { staple: { hubSchema: HUB_SCHEMA_VERSION, workspaceSchema: WORKSPACE_SCHEMA_VERSION } },
  } }));
  expect(await exchange).toMatchObject({ updateState: "waiting", targetVersion: "1.1.0" });
  expect(fetchRegistry).toHaveBeenCalledOnce();
});

it("backfills pinned releases once when following starts after the daily check", async () => {
  const ctx = await managed("1.1.0");
  Object.assign(ctx.worker.policy!, { installWindow: closed });
  updateConfig(ctx.home, { updates: { followHub: false } });
  await registry.checkForUpdates(ctx);
  expect(readUpdateState(ctx.home).releasesByVersion).toBeUndefined();
  updateConfig(ctx.home, { updates: { followHub: true } });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "waiting", targetVersion: "1.1.0" });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "waiting", targetVersion: "1.1.0" });
  expect(ctx.requests).toEqual(["/staple-cli", "/staple-cli"]);
});

it("refreshes a changed registry once while respecting failure backoff", async () => {
  const ctx = await managed();
  await registry.checkForUpdates(ctx);
  const failed = await testRegistry((_, res) => res.writeHead(503).end());
  const other = { ...ctx, loopbackRegistry: failed.loopbackRegistry };
  await expect(registry.checkForUpdates(other)).rejects.toThrow(/503/);
  expect(await registry.checkForUpdates(other)).toBeNull();
  expect(failed.requests).toEqual(["/staple-cli"]);
  const now = new Date(+ctx.now + 3_600_000);
  const next = await testRegistry((_, res) => res.end(JSON.stringify({
    "dist-tags": { latest: "1.3.0" }, versions: { "1.3.0": {} },
  })));
  const switched = { ...ctx, loopbackRegistry: next.loopbackRegistry, now };
  expect((await registry.checkForUpdates(switched))?.target.version).toBe("1.3.0");
  expect(await registry.checkForUpdates(switched)).toBeNull();
  expect(next.requests).toEqual(["/staple-cli"]);
});

it.each(["latest", "1.1.0"])("installs the locally verified %s target and ignores Worker distribution metadata", async target => {
  const ctx = await managed(target);
  const result = await syncFleet(ctx);
  expect(result, JSON.stringify(readUpdateHistory(ctx.home))).toMatchObject({ updateState: "updated", targetVersion: ctx.version });
  expect(readCurrent(ctx.home)?.version).toBe(ctx.version);
  expect(readUpdateHistory(ctx.home)).toMatchObject([{ trigger: "policy", outcome: "installed", toVersion: ctx.version }]);
  expect(ctx.requests).toEqual(["/staple-cli", "/staple-cli/-/staple-cli-" + ctx.version + ".tgz",
    "/-/npm/v1/keys", "/-/npm/v1/attestations/staple-cli@" + ctx.version]);
});

it.each(["integrity", "signature", "provenance"])("requires %s even with the private registry escape hatch", async fault => {
  const ctx = await managed();
  updateConfig(ctx.home, { updates: { requireSignatures: false } });
  if (fault === "integrity") ctx.delivery.bytes = Buffer.from("other");
  if (fault === "signature") ctx.delivery.signatures = [];
  if (fault === "provenance") ctx.delivery.attestation.bundle.dsseEnvelope.signatures[0]!.sig = "AAAA";
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "failed", errorCode: "validation" });
  expect(readCurrent(ctx.home)?.version).toBe(current.version);
  expect(readUpdateHistory(ctx.home)[0]).toMatchObject({ phaseFailed: "verify", outcome: "failed" });
});

it.each(["nonce", "priority"])("waits for a local window unless overridden by %s", async override => {
  const ctx = await managed();
  updateConfig(ctx.home, { updates: { idleWindow: closed } });
  Object.assign(ctx.worker.policy!, { installWindow: closed, priorityDeviceId: "other" });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "waiting" });
  expect(ctx.requests).toEqual(["/staple-cli"]);
  if (override === "nonce") await triggerFleetUpdateAllNow(ctx.home);
  else await prioritizeFleetDevice(ctx.home, "self");
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "updated", handledTriggerNonce: override === "nonce" ? 1 : 0 });
  expect(ctx.requests.filter(r => r === "/staple-cli")).toHaveLength(1);
});

it("records a handled nonce once and never installs a downgrade", async () => {
  const ctx = await managed("0.9.0");
  Object.assign(ctx.worker.policy!, { triggerNonce: 1, installWindow: closed });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "newer_than_target", handledTriggerNonce: 1 });
  expect(ctx.worker.runtime).toMatchObject({ updateState: "newer_than_target", targetVersion: "0.9.0" });
  Object.assign(ctx.worker.policy!, { target: "latest", revision: 2 });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "waiting" });
  expect(ctx.requests).toEqual(["/staple-cli"]);
  expect(readCurrent(ctx.home)?.version).toBe(current.version);
});

it.each(["protocol", "capability"])("blocks an incompatible Worker %s before download", async requirement => {
  const ctx = await managed();
  if (requirement === "protocol") ctx.derived.workerProtocolMin = 7;
  else ctx.derived.workerCapabilities = ["unavailable"];
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "blocked", errorCode: "worker_incompatible" });
  expect(ctx.requests).toEqual(["/staple-cli"]);
});

it.each(["driver", "heartbeat", "during download"])("defers even an urgent update for host activity (%s)", async activity => {
  const ctx = await managed();
  Object.assign(ctx.worker.policy!, { triggerNonce: 1 });
  const path = join(ctx.home, "workspace.db");
  const hub = Hub.openAt(ctx.home);
  hub.register({ slug: "local", prefix: "LOC", kind: "repo", path });
  hub.close();
  const db = openDb(path);
  migrateWorkspace(db);
  onTestFinished(() => db.close());
  const heartbeat = () => { db.prepare("INSERT INTO attempt_heartbeats VALUES ('work', ?)").run(new Date(+ctx.now - 14 * 60_000).toISOString()); };
  if (activity === "driver") {
    db.exec("INSERT INTO runs (id, actor, scope_kind, scope_key, state, started_at, updated_at) VALUES ('r','test','all','all','active','2025','2025')");
    const stamp = new Date().toISOString();
    writeDriver(path, "r", { pid: process.pid, host: hostname(), agent: "test", startedAt: stamp, heartbeatAt: stamp,
      ticket: null, sessionPid: null, logDir: ctx.home });
  } else if (activity === "heartbeat") heartbeat();
  else ctx.delivery.onDownload = heartbeat;
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "waiting", handledTriggerNonce: 0 });
  expect(readCurrent(ctx.home)?.version).toBe(current.version);
  expect(ctx.requests).toHaveLength(activity === "during download" ? 4 : 1);
});

it("keeps reporting waiting after download until an external runtime switch", async () => {
  const ctx = await managed();
  ctx.delivery.onDownload = () => { updateConfig(ctx.home, { updates: { idleWindow: closed } }); };
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "waiting" });
  expect(readUpdateState(ctx.home).downloadedRelease?.version).toBe(ctx.version);
  ctx.worker.reports.length = 0;
  ctx.now.setMinutes(5);
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "waiting" });
  expect(ctx.worker.reports).toEqual(["waiting"]);
  writeCurrent(ctx.home, { ...readCurrent(ctx.home)!, version: ctx.version, entrypoint: relativeEntrypoint(ctx.version) });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "ready" });
  expect(ctx.worker.reports).toEqual(["waiting", "ready"]);
});

it("skips registry access when checks are disabled, for notify and for off", async () => {
  const ctx = await managed();
  updateConfig(ctx.home, { updates: { check: false } });
  expect(await syncFleet(ctx)).toMatchObject({ errorCode: "checks_disabled" });
  updateConfig(ctx.home, { updates: { check: true } });
  vi.stubEnv("STAPLE_NO_UPDATE_CHECK", "1");
  expect(await syncFleet(ctx)).toMatchObject({ errorCode: "checks_disabled" });
  vi.unstubAllEnvs();
  Object.assign(ctx.worker.policy!, { mode: "notify" });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "available", policy: { target: "latest" } });
  Object.assign(ctx.worker.policy!, { mode: "off" });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "current" });
  expect(ctx.requests).toEqual([]);
});

it("refreshes on startup and five-minute ticks, honoring changed consent and stop", async () => {
  const ctx = await fixture();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = startFleetSyncLoop(ctx.home, current);
  await vi.waitFor(() => expect(readCachedFleet(ctx.home)?.status).toBe("ok"));
  vi.advanceTimersByTime(300_000);
  await vi.waitFor(() => expect(ctx.worker.calls).toHaveLength(4));
  updateConfig(ctx.home, { updates: { followHub: false } });
  vi.advanceTimersByTime(300_000);
  stop();
  updateConfig(ctx.home, { updates: { followHub: true } });
  vi.advanceTimersByTime(300_000);
  expect(ctx.server.requests.filter(r => r === "/v1/capabilities")).toHaveLength(2);
});

it("does not rewind a pending decision on every refresh or reinstall before restart", async () => {
  const ctx = await managed("1.1.0");
  Object.assign(ctx.worker.policy!, { installWindow: closed });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "waiting" });
  ctx.worker.calls.length = 0;
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "waiting" });
  expect(ctx.worker.calls).toEqual(["PUT /fleet/devices/self", "GET /fleet"]);
  ctx.now.setHours(23);
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "updated" });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "ready", targetVersion: ctx.version });
  expect(readUpdateHistory(ctx.home)).toHaveLength(1);
});

it("rejects a URL as the policy target before any registry or download request", async () => {
  const ctx = await managed();
  Object.assign(ctx.worker.policy!, { target: "https://evil.invalid/tarball" });
  await expect(syncFleet(ctx)).rejects.toThrow();
  expect(ctx.requests).toEqual([]);
  expect(readCurrent(ctx.home)?.version).toBe(current.version);
});

it("withdraws and cancels if local consent changes while the tarball is in flight", async () => {
  const ctx = await managed();
  ctx.delivery.onDownload = () => { updateConfig(ctx.home, { updates: { followHub: false } }); };
  await syncFleet(ctx);
  expect(readCurrent(ctx.home)?.version).toBe(current.version);
  expect(ctx.worker.runtime).toBeNull();
  expect(ctx.worker.calls.at(-1)).toBe("DELETE /fleet/devices/self");
});

it("does not cross release channels for an urgent policy", async () => {
  const ctx = await managed();
  Object.assign(ctx.worker.policy!, { channel: "nightly", triggerNonce: 1 });
  expect(await syncFleet(ctx)).toMatchObject({ updateState: "blocked", errorCode: "channel_mismatch" });
  expect(ctx.requests).toEqual([]);
});

it("merges a partial CLI policy against the live revision and rejects a stale HTTP writer", async () => {
  const { home, worker } = await fixture(false);
  const cli = await spawnAsync(process.execPath, cliNodeArgs(["update", "fleet", "policy", "set", "--mode", "notify",
    "--window", "23:00-02:00", "--priority", "self", "--trigger-all", "--json"]), {
    env: { ...process.env, STAPLE_HOME: home }, encoding: "utf8",
  });
  expect(cli.status, cli.stderr).toBe(0);
  expect(worker.policy).toMatchObject({ revision: 2, mode: "notify", channel: "stable", triggerNonce: 1,
    installWindow: closed, priorityDeviceId: "self" });
  const route = updateRoutes(current);
  const url = new URL("http://localhost/api/update/fleet/policy");
  const body = { mode: "off", channel: "stable", target: "latest" };
  const read = (path: string) => route(home, new URL("http://localhost/api/update/fleet" + path), {});
  // The page puts this computer first, so both answers say which one it is.
  expect(await read("/refresh")).toMatchObject({ supported: true, selfDeviceId: "self" });
  expect(await read("")).toMatchObject({ status: "ok", selfDeviceId: "self" });
  await expect(route(home, url, body, '"1"')).rejects.toMatchObject({ code: "conflict" });
  await expect(route(home, url, body, '"2"')).resolves.toMatchObject({ policy: { revision: 3, mode: "off" } });
  expect(worker.headers).toEqual(['"1"', '"1"', '"2"']);
});
