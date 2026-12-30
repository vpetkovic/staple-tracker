import { writeConnection } from "../src/core/cloud/connection.js";
import { fetchCapabilities } from "../src/core/cloud/client.js";
import { parseEndpoint } from "../src/core/cloud/endpoint.js";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { updateConfig } from "../src/config/file.js";
import * as fleet from "../src/core/cloud/fleet.js";
import { openDb } from "../src/core/db.js";
import { Hub } from "../src/core/hub.js";
import { clearDriver, writeDriver } from "../src/core/run-attachment.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { runAutomaticLocalUpdate, startLocalAutoUpdates } from "../src/core/updates/auto.js";
import type { BuildIdentity } from "../src/core/updates/compare.js";
import { appendUpdateHistory, readUpdateHistory } from "../src/core/updates/history.js";
import { acquireUpdateLock } from "../src/core/updates/lock.js";
import { checkForUpdates, startUpdateChecks } from "../src/core/updates/registry.js";
import { readUpdateState, writeUpdateState } from "../src/core/updates/state.js";
import { readCurrent, writeCurrent } from "../src/install/current.js";
import { relativeEntrypoint } from "../src/install/types.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";
import { managedUpdate } from "./fixtures/managed-update.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

const stable = { version: "1.0.0", channel: "stable" } as const;
const nightly = { version: "1.1.0-nightly.20261224.1", channel: "nightly" } as const;
const closed = { start: "23:00", end: "02:00" };

async function fixture(current: BuildIdentity = stable, version?: string) {
  const home = tempDir("auto-update");
  onTestFinished(() => removeDir(home));
  const ctx = await managedUpdate(home, current, version);
  updateConfig(home, { updates: { requireSignatures: false, mode: "auto_idle" } });
  return ctx;
}

it.each([
  "notify", "check off", "disabled", "unmanaged", "skip", "snooze", "external swap", "lock", "partial lock", "fleet", "registry",
])("leaves a cached update alone with %s", async reason => {
  const ctx = await fixture();
  const { home, version } = ctx;
  await checkForUpdates(ctx);
  ctx.requests.length = 0;
  const saved = readUpdateState(home);
  switch (reason) {
    case "notify": updateConfig(home, { updates: { mode: "notify" } }); break;
    case "check off": updateConfig(home, { updates: { check: false } }); break;
    case "disabled": vi.stubEnv("STAPLE_NO_UPDATE_CHECK", "1"); break;
    case "unmanaged": ctx.entrypoint = "src/cli.ts"; break;
    case "skip": writeUpdateState(home, { ...saved, skippedVersion: version }); break;
    case "snooze": writeUpdateState(home, { ...saved, snoozedUntil: new Date(+ctx.now + 60000).toISOString() }); break;
    case "external swap": writeCurrent(home, { ...readCurrent(home)!, version, entrypoint: relativeEntrypoint(version) }); break;
    case "lock": acquireUpdateLock(home, { operation: "install", targetVersion: version }); break;
    case "partial lock": writeFileSync(join(home, "runtime/update.lock"), ""); break;
    case "fleet":
      updateConfig(home, { updates: { followHub: true } });
      vi.spyOn(fleet, "readCachedFleet").mockReturnValue({ policy: { mode: "auto" } } as fleet.CachedFleet);
      break;
    case "registry": writeUpdateState(home, { ...saved, registry: "https://other.invalid" }); break;
  }
  const network = vi.spyOn(globalThis, "fetch");
  if (reason === "check off" || reason === "disabled") {
    await checkForUpdates({ ...ctx, now: new Date(+ctx.now + 86400000) });
  }
  await runAutomaticLocalUpdate(ctx);
  expect(network).not.toHaveBeenCalled();
  expect(readUpdateHistory(home)).toEqual([]);
  expect(readUpdateState(home).downloadedRelease).toBeNull();
});

it("stages and verifies once in download_then_ask and replaces a vanished tarball", async () => {
  const ctx = await fixture();
  updateConfig(ctx.home, { updates: { mode: "download_then_ask" } });
  await checkForUpdates(ctx);
  expect(await runAutomaticLocalUpdate(ctx)).toMatchObject({ outcome: "downloaded" });
  const saved = readUpdateState(ctx.home).downloadedRelease!;
  expect(existsSync(saved.path)).toBe(true);
  await runAutomaticLocalUpdate(ctx);
  expect(ctx.requests).toEqual(["/staple-cli", "/staple-cli/-/staple-cli-1.2.0.tgz", "/-/npm/v1/keys",
    "/-/npm/v1/attestations/staple-cli@1.2.0"]);
  rmSync(saved.path);
  expect(await runAutomaticLocalUpdate(ctx)).toMatchObject({ outcome: "downloaded" });
  expect(readCurrent(ctx.home)?.version).toBe(stable.version);
  expect(readUpdateHistory(ctx.home)).toEqual([]);
});

it.each([
  "outside window", "live run", "recent activity", "activity during download",
])("stages once while busy (%s), then rechecks and installs", async reason => {
  const ctx = await fixture();
  const { home, now } = ctx;
  await checkForUpdates(ctx);
  if (reason === "outside window") updateConfig(home, { updates: { idleWindow: closed } });
  else {
    const path = join(home, "workspace.db");
    const hub = Hub.openAt(home);
    hub.register({ slug: "local", prefix: "LOC", kind: "repo", path });
    hub.close();
    const db = openDb(path);
    migrateWorkspace(db);
    onTestFinished(() => db.close());
    const heartbeat = () => { db.prepare("INSERT INTO attempt_heartbeats VALUES ('work', ?)").run(now.toISOString()); };
    if (reason === "live run") {
      db.exec("INSERT INTO runs (id, actor, scope_kind, scope_key, state, started_at, updated_at) VALUES ('r','test','all','all','active','2025','2025')");
      const stamp = new Date().toISOString();
      writeDriver(path, "r", { pid: process.pid, host: hostname(), agent: "test", startedAt: stamp, heartbeatAt: stamp,
        ticket: null, sessionPid: null, logDir: home });
    } else if (reason === "recent activity") heartbeat();
    else ctx.delivery.onDownload = heartbeat;
  }
  await runAutomaticLocalUpdate(ctx);
  const saved = readUpdateState(home).downloadedRelease!;
  expect(saved.version).toBe(ctx.version);
  await runAutomaticLocalUpdate(ctx);
  expect(ctx.requests).toHaveLength(4);
  expect(readUpdateHistory(home)).toEqual([]);
  expect(readCurrent(home)?.version).toBe(stable.version);
  if (reason === "live run") clearDriver(join(home, "workspace.db"), "r");
  now.setHours(reason === "outside window" ? 23 : 12, 15);
  const onRestart = vi.fn(async () => ({ outcome: "restarted" as const }));
  expect(await runAutomaticLocalUpdate({ ...ctx, onRestart })).toMatchObject({ outcome: "installed" });
  expect(onRestart).toHaveBeenCalledOnce();
  expect(ctx.requests.slice(4)).toEqual(["/-/npm/v1/attestations/staple-cli@1.2.0"]);
  expect(readCurrent(home)?.version).toBe(ctx.version);
  expect(readUpdateHistory(home)).toMatchObject([{ trigger: "auto", toVersion: ctx.version, outcome: "installed" }]);
  expect(existsSync(saved.path)).toBe(false);
});

it.each([
  "signature", "signature on download", "provenance", "integrity",
])("enforces %s despite relaxed manual verification and stops retrying", async fault => {
  const ctx = await fixture();
  if (fault === "signature on download") updateConfig(ctx.home, { updates: { mode: "download_then_ask" } });
  if (fault.startsWith("signature")) ctx.delivery.signatures = [];
  if (fault === "provenance") ctx.delivery.attestation.bundle.dsseEnvelope.signatures[0]!.sig = "AAAA";
  if (fault === "integrity") ctx.delivery.bytes = Buffer.from("other");
  await checkForUpdates(ctx);
  await expect(runAutomaticLocalUpdate(ctx)).rejects.toThrow();
  const count = ctx.requests.length;
  await runAutomaticLocalUpdate(ctx);
  expect(ctx.requests).toHaveLength(count);
  expect(readUpdateHistory(ctx.home)).toMatchObject([{ trigger: "auto", phaseFailed: "verify", outcome: "failed" }]);
  expect(readCurrent(ctx.home)?.version).toBe(stable.version);
});

it("does not retry a staged file after failed re-verification at install", async () => {
  const ctx = await fixture();
  updateConfig(ctx.home, { updates: { idleWindow: closed } });
  await checkForUpdates(ctx);
  await runAutomaticLocalUpdate(ctx);
  writeFileSync(readUpdateState(ctx.home).downloadedRelease!.path, "changed");
  ctx.now.setHours(23);
  await expect(runAutomaticLocalUpdate(ctx)).rejects.toThrow(/integrity/);
  await runAutomaticLocalUpdate(ctx);
  expect(readUpdateHistory(ctx.home)).toMatchObject([{ outcome: "failed" }]);
  expect(readCurrent(ctx.home)?.version).toBe(stable.version);
});

it("cancels when local consent disappears during the download", async () => {
  const ctx = await fixture();
  await checkForUpdates(ctx);
  ctx.delivery.onDownload = () => { updateConfig(ctx.home, { updates: { check: false } }); };
  expect(await runAutomaticLocalUpdate(ctx)).toMatchObject({ outcome: "cancelled" });
  expect(ctx.requests).toHaveLength(2);
  expect(readCurrent(ctx.home)?.version).toBe(stable.version);
});

it.each([stable, nightly])("checks and updates across an explicit channel switch from $channel", async current => {
  const target = current.channel === "stable" ? nightly : { channel: "stable" as const, version: "1.2.0" };
  const ctx = await fixture(current, target.version);
  updateConfig(ctx.home, { updates: { channel: target.channel } });
  expect((await checkForUpdates(ctx))?.comparison).toMatchObject({ isUpdate: true, channelSwitch: true });
  expect((await checkForUpdates({ ...ctx, manual: true }))?.comparison.channelSwitch).toBe(true);
  await runAutomaticLocalUpdate(ctx);
  expect(readCurrent(ctx.home)?.version).toBe(target.version);
});

it("triggers after a successful check and stops both background timers", async () => {
  const ctx = await fixture();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const loop = startLocalAutoUpdates(ctx.home, ctx.current, ctx);
  const tick = vi.fn(loop.tick);
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} },
  }));
  const stop = startUpdateChecks(ctx.home, ctx.current, tick);
  await vi.waitFor(() => expect(tick).toHaveBeenCalledOnce());
  expect(vi.getTimerCount()).toBe(2);
  loop.stop();
  stop();
  expect(vi.getTimerCount()).toBe(0);
  expect(fetch).toHaveBeenCalledOnce();
});

it("revisits a staged download every fifteen minutes without another registry check", async () => {
  const ctx = await fixture();
  await checkForUpdates(ctx);
  updateConfig(ctx.home, { updates: { idleWindow: closed } });
  await runAutomaticLocalUpdate(ctx);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const loop = startLocalAutoUpdates(ctx.home, ctx.current, ctx);
  onTestFinished(loop.stop);
  ctx.now.setHours(23);
  vi.advanceTimersByTime(15 * 60_000 - 1);
  expect(readCurrent(ctx.home)?.version).toBe(stable.version);
  vi.advanceTimersByTime(1);
  await vi.waitFor(() => expect(readUpdateHistory(ctx.home)).toMatchObject([{ outcome: "installed" }]));
  expect(ctx.requests.filter(url => url === "/staple-cli")).toHaveLength(1);
});

it("suppresses a rolled-back build until the registry selects a different commit", async () => {
  const ctx = await fixture();
  await checkForUpdates(ctx);
  const saved = readUpdateState(ctx.home);
  const release = saved.latestByChannel.stable!;
  const failed = { ...release, commit: "c".repeat(40) };
  writeUpdateState(ctx.home, { ...saved, latestByChannel: { stable: failed } });
  appendUpdateHistory(ctx.home, {
    id: "prior", at: ctx.now.toISOString(), trigger: "auto", fromVersion: stable.version, fromCommit: null,
    toVersion: failed.version, toCommit: failed.commit, outcome: "rolled_back", rolledBackTo: stable.version,
    durationMs: 1, migratedWorkspaces: [], skillsUpdated: [],
  });
  await runAutomaticLocalUpdate(ctx);
  expect(ctx.requests).toEqual(["/staple-cli"]);
  writeUpdateState(ctx.home, saved);
  expect(await runAutomaticLocalUpdate(ctx)).toMatchObject({ outcome: "installed" });
});

it("defers auto_idle until a consented probe confirms the Worker protocol and capabilities", async () => {
  const ctx = await fixture();
  const { home } = ctx;
  await checkForUpdates(ctx);
  const endpoint = parseEndpoint("https://WORKER.invalid:443/");
  writeConnection(home, { schemaVersion: 1, repositoryId: "demo", deviceId: "here", label: null,
    endpoint: endpoint.origin, connectedAt: ctx.now.toISOString(), protocol: 4, credentialMechanism: "file", backup: false, auto: false });
  const observe = (max: number, fleet: boolean) => fetchCapabilities(endpoint, {
    home, fetchImpl: async () => Response.json({ protocol: { min: 1, max }, fleet }),
  });
  expect(await runAutomaticLocalUpdate(ctx)).toBeNull();
  await observe(5, true);
  expect(await runAutomaticLocalUpdate(ctx)).toBeNull();
  await observe(6, false);
  expect(await runAutomaticLocalUpdate(ctx)).toBeNull();
  expect(ctx.requests).toEqual(["/staple-cli"]);
  await observe(6, true);
  expect(await runAutomaticLocalUpdate(ctx)).toMatchObject({ outcome: "installed", warnings: expect.not.arrayContaining([
    expect.stringMatching(/sync service/),
  ]) });
});
