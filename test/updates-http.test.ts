import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readConfig, updateConfig } from "../src/config/file.js";
import { UpdateConsentStore, updatePreview } from "../src/core/updates/consent.js";
import { acquireUpdateLock } from "../src/core/updates/lock.js";
import { writeProgress } from "../src/core/updates/progress.js";
import { readUpdateState, writeUpdateState } from "../src/core/updates/state.js";
import { installRuntime, relativeEntrypoint, writeCurrent } from "../src/install/index.js";
import { runningBuild } from "../src/package/version.js";
import { readServerRecords } from "../src/ui/running-server.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { installNetworkSpy } from "./fixtures/network-spy.js";

let home: string, origin: string, token: string;
let handle: UiHandle | undefined;
const release = { version: "99.1.0", channel: "stable" as const, dist: {}, workspaceSchema: 1000, hubSchema: 1000 };

beforeEach(() => {
  home = tempDir("update-http");
  token = "update-test";
  vi.stubEnv("STAPLE_HOME", home);
  vi.stubEnv("STAPLE_NO_UPDATE_CHECK", "1");
  vi.stubEnv("CODEX_HOME", join(home, "codex"));
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  handle?.close();
  handle = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  removeDir(home);
});

async function serve() {
  handle = startUiServer({ hub: true, port: 0, token, discoverPullRequests: false,
    restart: { supervised: true, plan: () => () => {}, graceMs: 5000 } });
  if (!handle.server.listening) await once(handle.server, "listening");
  origin = "http://127.0.0.1:" + (handle.server.address() as AddressInfo).port;
}

function request(path: string, body?: unknown, headers: Record<string, string> = {}, method = body ? "POST" : "GET") {
  return fetch(origin + "/api/" + path, { method, headers: { "X-Staple-Token": token, ...headers },
    body: body ? JSON.stringify(body) : undefined });
}
async function json(path: string, body?: unknown) {
  const response = await request("update" + path, body);
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(200);
  return result;
}

it("keeps all status reads offline and gates writes from a phone on the token header", async () => {
  await serve();
  const spy = installNetworkSpy();
  try {
    expect(await json("")).toMatchObject({ state: "unmanaged", hostName: expect.any(String), history: [] });
    expect(await json("/progress")).toBeNull();
    expect(await json("/fleet")).toBeNull();
    expect(await json("/check", {})).toBeNull();
    expect(spy.violations).toEqual([]);
  } finally { spy.restore(); }
  const remote = { Origin: "https://phone.example" };
  for (const method of ["POST", "PUT"]) {
    const route = method === "POST" ? "consent" : "fleet/policy";
    const denied = await fetch(origin + "/api/update/" + route + "?token=" + token, { method, headers: remote, body: "{}" });
    expect(denied.status).toBe(403);
  }
  expect((await request("update/consent", { check: true }, remote)).status).toBe(200);
  const consent = readConfig(home).config.updates;
  expect(consent.checkConsentedAt).toBeTruthy();
  expect(consent.checkAnsweredAt).toBe(consent.checkConsentedAt);
  for (const patch of [{ requireSignatures: false }, { registry: "https://example.com" }, { retainVersions: 0 }]) {
    expect((await request("update/config", patch)).ok).toBe(false);
  }
  expect((await json("/config", { mode: "notify", followHub: true })).mode).toBe("notify");
  expect((await json("/config", { followHub: false, check: false })).checkConsentedAt).toBeNull();
  expect((await json("/skip", { version: "1.2.3" })).skippedVersion).toBe("1.2.3");
  expect((await json("/snooze", {})).snoozedUntil).toBeTruthy();
  await json("/dismiss-notice", { version: "1.2.3" });
  expect((await json("")).dismissedNoticeVersion).toBe("1.2.3");
});

it("refuses arbitrary file reads and returns a discovered skill diff", async () => {
  await serve();
  const path = join(home, "codex/skills/staple");
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "SKILL.md"), "---\nname: staple\n---\nmy edit");
  expect((await json("/skills/scan", {})).skills).toContainEqual(expect.objectContaining({ path }));
  expect((await json("/skills/diff?path=" + encodeURIComponent(path))).identical).toBe(false);
  expect((await request("update/skills/diff?path=" + encodeURIComponent(path + "/../../../../config.json"))).ok).toBe(false);
});

it("accepts cancellation through rehearsal, then refuses it from the switch onwards", async () => {
  await serve();
  const job = { id: "one", targetVersion: "2.0.0", state: "running" };
  acquireUpdateLock(home, { operation: "install", targetVersion: job.targetVersion });
  writeProgress(home, { ...job, phase: "rehearse" });
  expect(await json("/cancel", {})).toMatchObject({ jobId: "one" });
  expect(JSON.parse(readFileSync(join(home, "updates/cancel.json"), "utf8")).id).toBe("one");
  writeProgress(home, { ...job, phase: "switch" });
  expect((await request("update/cancel", {})).status).toBe(409);
});

it("requires policy CAS, routes both triggers and handles disconnected homes", async () => {
  await serve();
  const policy = { mode: "notify", channel: "stable", target: "latest" };
  expect((await request("update/fleet/policy", policy, {}, "PUT")).ok).toBe(false);
  const result = await request("update/fleet/policy", policy, { "If-Match": '"0"' }, "PUT");
  expect(await result.json()).toMatchObject({ supported: false });
  for (const body of [{ action: "all" }, { action: "prioritize", deviceId: "laptop" }]) {
    expect(await json("/fleet/trigger", body)).toMatchObject({ supported: false });
  }
  expect(await json("/fleet/refresh", {})).toMatchObject({ supported: false });
});

it("invalidates both poll validators on a pointer swap and an announced restart", async () => {
  await serve();
  const first = await request("poll");
  const etag = first.headers.get("etag")!;
  expect(etag).toBeTruthy();
  const before = await first.json();
  expect(before.runtime).toMatchObject({ ...runningBuild(), selectedVersion: null, restartAnnounced: null });
  expect((await request("poll", undefined, { "If-None-Match": etag })).status).toBe(304);
  writeCurrent(home, { schemaVersion: 1, version: "1.2.3", previousVersion: null, manifestHash: "hash",
    entrypoint: relativeEntrypoint("1.2.3"), installedAt: new Date().toISOString() });
  const second = await request("poll", undefined, { "If-None-Match": etag });
  const swapped = await second.json();
  expect(swapped.runtime.selectedVersion).toBe("1.2.3");
  expect(swapped.fingerprint).not.toBe(before.fingerprint);
  const restart = { targetVersion: "1.2.3", targetCommit: null, startedAt: new Date().toISOString() };
  expect((await request("update/restart", restart)).status).toBe(202);
  const third = await request("poll", undefined, { "If-None-Match": second.headers.get("etag")! });
  const announced = await third.json();
  expect(announced.runtime.restartAnnounced).toEqual(restart);
  expect(announced.fingerprint).not.toBe(swapped.fingerprint);
});

it("expires and bounds single-use tickets and rejects changes to the preview or operation", async () => {
  let now = 0;
  const store = new UpdateConsentStore(() => now);
  const rebuild = () => updatePreview(home, runningBuild(), "rollback");
  const plan = rebuild();
  const ticket = store.mint(plan);
  for (let i = 0; i < 32; i++) store.mint(plan);
  expect(store.size).toBe(32);
  expect(() => store.redeem(ticket.id, ticket.digest, rebuild)).toThrow();
  const last = store.mint(plan);
  now += 300000;
  expect(() => store.redeem(last.id, last.digest, rebuild)).toThrow();
  await serve();
  writeUpdateState(home, { ...readUpdateState(home), latestByChannel: { stable: release } });
  const preview = async () => {
    const { ticket } = await json("/preview", {});
    return { ticket: ticket.id, digest: ticket.digest };
  };
  const apply = (body: unknown) => request("update/apply", body);
  expect((await apply({})).ok).toBe(false);
  expect((await apply({ ...await preview(), version: "2.0.0" })).ok).toBe(false);
  expect((await apply({ ...await preview(), ticket: last.id })).ok).toBe(false);
  expect((await request("update/rollback/apply", await preview())).ok).toBe(false);
  const stale = await preview();
  updateConfig(home, { updates: { retainVersions: 3 } });
  expect(await (await apply(stale)).json()).toMatchObject({ code: "conflict" });
  expect(await (await apply(stale)).json()).toMatchObject({ message: expect.stringContaining("used") });
});

it.each(["update", "update/rollback"])("requires consistent confirmation digests for %s", async route => {
  await serve();
  writeUpdateState(home, { ...readUpdateState(home), latestByChannel: { stable: release } });
  const preview = async () => (await (await request(route + "/preview", {})).json()).ticket;
  const confirm = async (body: unknown) => (await request(route + "/apply", body)).json();
  const ticket = await preview();
  expect(await confirm({ ticket: ticket.id })).toMatchObject({ code: "validation" });
  const other = await preview();
  expect(await confirm({ ticket: { ...other, digest: "changed" }, digest: other.digest })).toMatchObject({ code: "validation" });
  // On an unmanaged host a valid confirmation reaches the plan's installation blocker.
  expect(await confirm({ ticket: await preview() })).toMatchObject({ code: "conflict", message: expect.stringMatching(/managed/i) });
});

it.each(["id", "object"])("hands a single-flight job to a real detached CLI with a ticket %s", async shape => {
  updateConfig(home, { updates: { channel: "stable" } });
  const { versionPath } = installRuntime({ home, binDir: join(home, ".local/bin"), from: testPackageDir() });
  writeUpdateState(home, { ...readUpdateState(home), latestByChannel: { stable: release } });
  const child = spawn(process.execPath, [join(versionPath, "staple.mjs"), "open", "--no-browser", "--port", "0"], {
    cwd: home, env: bareEnv({ HOME: home, STAPLE_HOME: home, STAPLE_NO_UPDATE_CHECK: "1" }), stdio: "ignore",
  });
  try {
    await vi.waitFor(() => expect(readServerRecords(home)).toHaveLength(1), { timeout: 10000 });
    token = readFileSync(join(home, "ui-token"), "utf8").trim();
    origin = "http://127.0.0.1:" + readServerRecords(home)[0]!.port;
    const preview = async () => {
      const { plan, ticket } = await json("/preview", {});
      expect(plan.blockers).toEqual([]);
      return shape === "object" ? { ticket, when: "now" } : { ticket: ticket.id, digest: ticket.digest };
    };
    const held = acquireUpdateLock(home, { operation: "install", targetVersion: release.version });
    try { expect((await request("update/apply", await preview())).status).toBe(409); }
    finally { held.release(); }
    const body = await preview();
    const started = await request("update/apply", body, { Origin: "https://phone.example" });
    const job = await started.json();
    expect(started.status, JSON.stringify(job)).toBe(202);
    expect(job).toMatchObject({ started: true, targetVersion: release.version });
    expect((await request("update/apply", body)).ok).toBe(false);
    await vi.waitFor(async () => {
      expect(await json("/progress")).toMatchObject({ id: job.jobId, state: "failed", error: expect.stringContaining("integrity") });
    }, { timeout: 10000 });
    expect((await json("")).history[0]).toMatchObject({ id: job.jobId, outcome: "failed" });
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
}, 30000);

it("checks the requested channel once without opting in or changing the configured channel", async () => {
  await serve();
  vi.stubEnv("STAPLE_NO_UPDATE_CHECK", "0");
  const actual = globalThis.fetch;
  const nightly = "1.0.0-nightly.20261223.2";
  let calls = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, options) => {
    if (String(input).startsWith(origin + "/")) return actual(input, options);
    expect(String(input)).toBe("https://registry.npmjs.org/staple-cli");
    calls++;
    return Promise.resolve(Response.json({ "dist-tags": { nightly }, versions: { [nightly]: { dist: {} } } }));
  });
  expect(await json("/check", { channel: "nightly" })).toMatchObject({ target: { version: nightly } });
  expect(calls).toBe(1);
  expect(readConfig(home).config.updates).toMatchObject({ check: false, checkAnsweredAt: null, channel: "stable" });
});

it("projects the new channel immediately and keeps skips scoped to the previous channel", async () => {
  await serve();
  const nightly = { ...release, channel: "nightly" as const, version: "99.2.0-nightly.20261224.1" };
  writeUpdateState(home, { ...readUpdateState(home), latestByChannel: { stable: release, nightly },
    skippedVersion: release.version, downloadedRelease: { version: release.version, path: "old", integrity: "old" } });
  const idleWindow = { start: "22:30", end: "03:15" };
  await json("/config", { mode: "auto_idle", idleWindow });
  expect((await json("")).skippedVersion).toBe(release.version);
  await json("/config", { channel: "nightly" });
  expect(await json("")).toMatchObject({ latest: nightly, available: true, skippedVersion: null, downloadedRelease: null,
    config: { channel: "nightly", mode: "auto_idle", idleWindow } });
  writeUpdateState(home, { ...readUpdateState(home), latestByChannel: { nightly } });
  await json("/config", { channel: "stable", idleWindow: null });
  expect(await json("")).toMatchObject({ latest: null, available: false, config: { channel: "stable", idleWindow: null } });
});
