import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { readConfig, updateConfig } from "../src/config/index.js";
import { updateConsent } from "../src/core/updates/config.js";
import { checkForUpdates } from "../src/core/updates/registry.js";
import { detectExternalRuntimeSwap, readUpdateState, shouldRunAutomaticCheck } from "../src/core/updates/state.js";
import { writeCurrent } from "../src/install/current.js";
import { testRegistry } from "./fixtures/update-registry.js";

const nightly = "1.3.0-nightly.20261223.10";
const day = 86_400_000;
const now = new Date("2026-12-23T12:00:00Z");
const later = (ms: number) => new Date(+now + ms);
const release = (title: string, docsPath = "/docs/updates") => ({
  staple: { workspaceSchema: 2, hubSchema: 1, release: {
    derived: { workspaceSchemaTo: 2, skillChanged: true, workerCapabilities: ["fleet"], untrusted: "<html>" },
    date: "2026-12-23", highlights: [{ area: "CLI", title, summary: "Summary", docsPath }],
    manualActions: [{ title: "Review", detail: "Check settings" }],
  } },
});
const packument = {
  "dist-tags": { latest: "1.2.0", nightly },
  versions: {
    "1.0.0": release("Installed"), "1.1.0": release("First"), "1.1.1": release("<script>"),
    "1.1.2": release("Unsafe", "//other.invalid"), "1.2.0": release("Second"),
    "1.2.1": release("Future"), [nightly]: release("Nightly"),
  },
};

afterEach(() => vi.unstubAllEnvs());

it("persists consent independently of channel and preserves future fields", async () => {
  const { home } = await testRegistry(() => {});
  expect(updateConsent(readConfig(home).config.updates)).toBe("unasked");
  const path = join(home, "config.json");
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, updates: { future: 3 } }));
  const off = updateConfig(home, { updates: { check: false } }).updates;
  expect(updateConsent(off)).toBe("off");
  expect(off.checkAnsweredAt).toBeTruthy();
  expect(off.checkConsentedAt).toBeNull();
  const on = updateConfig(home, { updates: { check: true } }).updates;
  expect(updateConsent(on)).toBe("on");
  expect(on.checkConsentedAt).toBeTruthy();
  updateConfig(home, { updates: { mode: "auto_idle" } });
  expect(JSON.parse(readFileSync(path, "utf8")).updates).toEqual({
    future: 3, mode: "auto_idle", check: true, checkAnsweredAt: on.checkAnsweredAt, checkConsentedAt: on.checkConsentedAt,
  });
  for (const patch of [{ registry: "http://localhost:8000" }, { registry: "https://user:pass@example.org" },
    { idleWindow: { start: "25:00", end: "00:00" } }, { retainVersions: 51 }, { retainVersions: 0.5 }]) {
    expect(() => updateConfig(home, { updates: patch })).toThrow(/updates/);
  }
});

it("requires consent except for explicit checks and hard-disables both with the environment switch", async () => {
  const ctx = await testRegistry((_, res) => res.end(JSON.stringify(packument)));
  expect(await checkForUpdates(ctx)).toBeNull();
  expect(ctx.requests).toHaveLength(0);
  await checkForUpdates({ ...ctx, manual: true });
  expect(updateConsent(readConfig(ctx.home).config.updates)).toBe("unasked");
  updateConfig(ctx.home, { updates: { check: true } });
  vi.stubEnv("STAPLE_NO_UPDATE_CHECK", "1");
  expect(await checkForUpdates({ ...ctx, manual: true })).toBeNull();
  expect(await checkForUpdates({ ...ctx, now: new Date(Date.now() + day) })).toBeNull();
  expect(ctx.requests).toEqual(["/staple-cli"]);
});

it("requests full metadata, caches only safe notes newest first, revalidates and recomputes on 304", async () => {
  const headers: IncomingHttpHeaders[] = [];
  const ctx = await testRegistry((req, res) => {
    headers.push(req.headers);
    if (req.headers["if-none-match"]) res.writeHead(304).end();
    else res.writeHead(200, { ETag: '"one"' }).end(JSON.stringify(packument));
  });
  const config = updateConfig(ctx.home, { updates: { check: true } }).updates;
  const result = await checkForUpdates({ ...ctx, now });
  expect(result?.comparison.isUpdate).toBe(true);
  expect(result?.releases.map(r => r.version)).toEqual(["1.2.0", "1.1.0"]);
  expect(result?.releases[0]?.manualActions[0]?.title).toBe("Review");
  expect(result?.releases[0]?.derived).toEqual({ workspaceSchemaTo: 2, skillChanged: true, workerCapabilities: ["fleet"] });
  expect(headers[0]).toMatchObject({ accept: "application/json", "user-agent": "staple/1.0.0" });
  expect(headers[0]?.cookie).toBeUndefined();
  const state = readUpdateState(ctx.home);
  expect(state.latestByChannel.stable?.version).toBe("1.2.0");
  expect(JSON.stringify(state)).not.toContain("other.invalid");
  expect(shouldRunAutomaticCheck(config, state, later(day - 1), ctx.loopbackRegistry)).toBe(false);
  expect(await checkForUpdates({ ...ctx, now: later(day - 1) })).toBeNull();
  const newer = await checkForUpdates({ ...ctx, current: { ...ctx.current, version: "1.1.0" }, now: later(day) });
  expect(newer?.releases.map(r => r.version)).toEqual(["1.2.0"]);
  expect(headers[1]?.["if-none-match"]).toBe('"one"');
  expect(ctx.requests).toHaveLength(2);
});

it("backs off exponentially, caps at a day and resets after recovery", async () => {
  let fail = true;
  const ctx = await testRegistry((_, res) => fail ? res.writeHead(503).end() : res.end(JSON.stringify(packument)));
  updateConfig(ctx.home, { updates: { check: true } });
  let clock = +now;
  for (let i = 0; i < 7; i++) {
    const attemptAt = new Date(clock);
    await expect(checkForUpdates({ ...ctx, now: attemptAt })).rejects.toThrow(/503/);
    const state = readUpdateState(ctx.home);
    const expectedBackoff = Math.min(day, 3600000 * 2 ** i);
    expect(state.consecutiveFailures).toBe(i + 1);
    expect(state.backoffMs).toBe(expectedBackoff);
    expect(state.nextAllowedCheckAt).toBe(new Date(clock + expectedBackoff).toISOString());
    expect(await checkForUpdates({ ...ctx, now: new Date(clock + expectedBackoff - 1) })).toBeNull();
    clock += expectedBackoff;
  }
  fail = false;
  await checkForUpdates({ ...ctx, now: new Date(clock) });
  expect(readUpdateState(ctx.home)).toMatchObject({ consecutiveFailures: 0, backoffMs: 0 });
  expect(await checkForUpdates({ ...ctx, now: new Date(clock + day - 1) })).toBeNull();
});

it("uses the nightly tag and warns on an explicit return to older stable schemas", async () => {
  const ctx = await testRegistry((_, res) => res.end(JSON.stringify(packument)));
  updateConfig(ctx.home, { updates: { channel: "nightly", check: true } });
  expect((await checkForUpdates(ctx))?.comparison).toMatchObject({ relation: "upgrade", channelSwitch: true });
  const result = await checkForUpdates({ ...ctx, manual: true, allowChannelSwitch: true });
  expect(result?.target.version).toBe(nightly);
  expect(result?.releases.map(r => r.version)).toEqual([nightly]);
  updateConfig(ctx.home, { updates: { channel: "stable" } });
  const back = await checkForUpdates({ ...ctx, manual: true, allowChannelSwitch: true,
    current: { channel: "nightly", version: nightly, workspaceSchema: 3, hubSchema: 1 } });
  expect(back?.comparison).toMatchObject({ schemaAheadWarning: true, relation: "downgrade", isUpdate: false });
});

it("accumulates structured nightly highlights newest first for stable-to-nightly and nightly-to-nightly jumps", async () => {
  const n0 = "1.2.0-nightly.20261215.0";
  const n1 = "1.3.0-nightly.20261223.0";
  const n2 = "1.3.0-nightly.20261224.0";
  const n3 = "1.3.0-nightly.20261225.0";
  const badNightly = "1.3.0-nightly.20261224.1";
  const multiNightlyPackument = {
    "dist-tags": { latest: "1.2.0", nightly: n3 },
    versions: {
      "1.2.0": release("Stable"),
      [n0]: release("Pre-stable nightly"),
      [n1]: release("First nightly"),
      [n2]: release("Second nightly"),
      [badNightly]: release("Trailing period."),
      [n3]: release("Latest nightly"),
    },
  };

  const ctx = await testRegistry((_, res) => res.end(JSON.stringify(multiNightlyPackument)));
  updateConfig(ctx.home, { updates: { channel: "nightly", check: true } });

  // Stable 1.2.0 -> nightly 1.3.0-nightly.20261225.0 collects all newer valid nightlies newest first.
  const fromStable = await checkForUpdates({
    ...ctx,
    current: { channel: "stable", version: "1.2.0" },
    manual: true,
    allowChannelSwitch: true,
  });
  expect(fromStable?.target.version).toBe(n3);
  expect(fromStable?.releases.map((r) => r.version)).toEqual([n3, n2, n1]);
  expect(fromStable?.releases.map((r) => r.highlights[0]?.title)).toEqual([
    "Latest nightly",
    "Second nightly",
    "First nightly",
  ]);

  // Nightly 1.3.0-nightly.20261223.0 -> nightly 1.3.0-nightly.20261225.0 shows only newer nightlies.
  const fromNightly = await checkForUpdates({
    ...ctx,
    current: { channel: "nightly", version: n1 },
    manual: true,
  });
  expect(fromNightly?.releases.map((r) => r.version)).toEqual([n3, n2]);
});

it("rejects redirects before a second request and never sends another registry's ETag", async () => {
  const other = await testRegistry((_, res) => res.end());
  const ctx = await testRegistry((_, res) => res.writeHead(302, { location: other.loopbackRegistry }).end());
  await expect(checkForUpdates({ ...ctx, manual: true })).rejects.toThrow(/redirect/);
  expect(other.requests).toHaveLength(0);
  const first = await testRegistry((_, res) => res.writeHead(200, { ETag: '"private"' }).end(JSON.stringify(packument)));
  await checkForUpdates({ ...first, manual: true });
  let etag;
  const second = await testRegistry((req, res) => { etag = req.headers["if-none-match"]; res.end(JSON.stringify(packument)); });
  await checkForUpdates({ ...first, loopbackRegistry: second.loopbackRegistry, manual: true });
  expect(etag).toBeUndefined();
});

it("detects a same-version commit swap and version changes without a registry", async () => {
  const { home, current } = await testRegistry(() => {});
  expect(detectExternalRuntimeSwap(home, current)).toBeNull();
  const dir = join(home, "runtime/versions/1.0.0");
  mkdirSync(dir, { recursive: true });
  writeCurrent(home, { schemaVersion: 1, version: "1.0.0", manifestHash: "abc", previousVersion: null,
    entrypoint: "versions/1.0.0/staple.mjs", installedAt: now.toISOString() });
  const commit = "b".repeat(40);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "1.0.0", staple: { commit, channel: "dev" } }));
  expect(detectExternalRuntimeSwap(home, { ...current, commit })).toBeNull();
  expect(detectExternalRuntimeSwap(home, { ...current, commit: "a".repeat(40) })).toMatchObject({
    state: "ready", label: "Restart to load", selected: { commit, channel: "dev" },
  });
  expect(detectExternalRuntimeSwap(home, { ...current, version: "0.9.0" })).toBeTruthy();
});

it("reserves a single automatic request across simultaneous UI starts and respects same-commit builds", async () => {
  const commit = "c".repeat(40);
  const ctx = await testRegistry((_, res) => {
    const latest = { version: "1.2.0", staple: { commit, channel: "stable" } };
    res.end(JSON.stringify({ "dist-tags": { latest: "1.2.0" }, versions: { "1.2.0": latest } }));
  });
  updateConfig(ctx.home, { updates: { check: true } });
  const options = { ...ctx, current: { ...ctx.current, commit } };
  const [first, duplicate] = await Promise.all([checkForUpdates(options), checkForUpdates(options)]);
  expect(first?.comparison.relation).toBe("same");
  expect(duplicate).toBeNull();
  expect(ctx.requests).toEqual(["/staple-cli"]);
});
