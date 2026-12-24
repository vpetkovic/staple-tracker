import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readConfig } from "../src/config/file.js";
import { readUpdateState, writeUpdateState } from "../src/core/updates/state.js";
import { buildManifest, installRuntime, readCurrent, versionDir, writeCurrent, writeManifest } from "../src/install/index.js";
import { bareEnv, removeDir, runCliAt, tempDir } from "./fixtures/characterize-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";

let home: string;
beforeEach(() => { home = tempDir("update-cli"); });
afterEach(() => removeDir(home));
const env = () => ({ STAPLE_HOME: home, HOME: home, STAPLE_NO_UPDATE_CHECK: "1" });
function cli(...args: string[]) {
  return runCliAt(home, [...args, "--json"], env());
}
function update(...args: string[]) {
  const result = cli("update", ...args);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

it("reports the manual command and refuses unmanaged execution", () => {
  expect(update("status")).toMatchObject({ state: "unmanaged", canSelfUpdate: false, history: [] });
  const result = cli("update", "--yes", "--channel", "nightly");
  expect(result.status).toBe(2);
  expect(JSON.parse(result.stderr).message).toContain("npx -y staple-cli@nightly install --yes");
});

it("respects the registry kill switch and stores local dismissals independently of consent", () => {
  expect(update("check")).toBeNull();
  expect(readConfig(home).config.updates.checkAnsweredAt).toBeNull();
  expect(update("history", "--limit", "1")).toEqual([]);
  update("skip", "1.2.3");
  update("snooze", "--for", "1d");
  expect(update("status")).toMatchObject({ skippedVersion: "1.2.3", snoozedUntil: expect.any(String) });
  update("skip", "clear");
  update("snooze", "--for", "clear");
  expect(readUpdateState(home)).toMatchObject({ skippedVersion: null, snoozedUntil: null });
  expect(cli("update", "skip", "../bad").status).toBe(2);
});

it("previews pruning, runs it on confirmation and inspects a disconnected fleet", () => {
  expect(cli("update", "prune").status).toBe(2);
  expect(update("prune", "--yes").removed).toEqual([]);
  expect(update("fleet", "status")).toBeNull();
  expect(update("fleet", "status", "--refresh")).toMatchObject({ supported: false });
  expect(update("fleet", "policy", "set", "--mode", "notify")).toMatchObject({ supported: false });
  expect(cli("update", "fleet", "policy", "set", "--window", "26:00-27:00").status).toBe(2);
});

it("installs with explicit consent and previews the managed preflight without mutating state", () => {
  const args = ["install", "--from", testPackageDir(), "--check-updates"];
  expect(cli(...args).status).toBe(2);
  expect(readConfig(home).config.updates.check).toBe(false);
  const result = cli(...args, "--yes");
  expect(result.status, result.stderr).toBe(0);
  const { versionPath } = JSON.parse(result.stdout);
  const consent = readConfig(home).config.updates;
  expect(consent.check).toBe(true);
  expect(consent.checkAnsweredAt).toBeTruthy();
  expect(consent.checkConsentedAt).toBe(consent.checkAnsweredAt);
  const release = { version: "99.1.0", channel: "stable" as const, dist: {}, hubSchema: 100, workspaceSchema: 100 };
  writeUpdateState(home, { ...readUpdateState(home), latestByChannel: { stable: release } });
  const state = join(home, "updates/state.json");
  const before = readFileSync(state, "utf8");
  for (const verb of [[], ["rollback"]]) {
    const preview = spawnSync(process.execPath, [join(versionPath, "staple.mjs"), "update", ...verb, "--json"],
      { cwd: home, env: bareEnv(env()), encoding: "utf8" });
    expect(preview.status, preview.stderr).toBe(2);
    expect(JSON.parse(preview.stderr).detail.plan).toHaveProperty("blockers");
  }
  expect(readFileSync(state, "utf8")).toBe(before);
  expect(existsSync(join(home, "updates/progress.json"))).toBe(false);
  writeFileSync(join(home, "runtime/update.lock"), JSON.stringify({
    host: "host", pid: 10, startedAt: new Date(0).toISOString(), operation: "install", targetVersion: null,
  }));
  const doctor = cli("doctor");
  expect(JSON.parse(doctor.stdout).checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "update-lock", status: "warn" }),
    expect.objectContaining({ id: "runtime-swap" }),
    expect.objectContaining({ id: "skills" }),
    expect.objectContaining({ id: "retained-versions", data: expect.objectContaining({ count: 1 }) }),
  ]));
  expect(existsSync(join(home, "runtime/update.lock"))).toBe(true);
});

it("restores a verified previous runtime without restarting and records its history", () => {
  const { versionPath, version } = installRuntime({ home, from: testPackageDir(), binDir: join(home, ".local/bin") });
  const previous = "0.1.0";
  const dir = versionDir(home, previous);
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "assets/index.html"), "test");
  writeFileSync(join(dir, "staple.mjs"), "#!/usr/bin/env node\n", { mode: 0o755 });
  writeManifest(dir, buildManifest(dir, previous));
  writeCurrent(home, { ...readCurrent(home)!, previousVersion: previous });
  const mirror = join(home, "job.json");
  const result = spawnSync(process.execPath, [join(versionPath, "staple.mjs"), "update", "rollback",
    "--yes", "--no-restart", "--progress-file", mirror, "--json"], { cwd: home, env: bareEnv(env()), encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(readCurrent(home)).toMatchObject({ version: previous, previousVersion: version });
  expect(JSON.parse(readFileSync(mirror, "utf8"))).toMatchObject({ targetVersion: previous, state: "installed" });
  expect(update("history", "--limit", "1")).toMatchObject([
    { trigger: "rollback", fromVersion: version, toVersion: previous, outcome: "installed" },
  ]);
});
