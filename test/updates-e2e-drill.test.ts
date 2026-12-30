/**
 * Exercise the HTTP updater across process boundaries. Only scratch copies of the
 * run's package get test identities and a test Fulcio pin. The detached CLI sees
 * an ordinary HTTPS registry, with no verification flags or test-only API.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { updateConfig } from "../src/config/index.js";
import { openDb } from "../src/core/db.js";
import { openWorkspace } from "../src/core/open.js";
import { WORKSPACE_SCHEMA_VERSION } from "../src/core/schema.js";
import { FULCIO_ROOT } from "../src/core/updates/fulcio-roots.js";
import { readUpdateHistory } from "../src/core/updates/history.js";
import { readUpdateLock } from "../src/core/updates/lock.js";
import { readProgress } from "../src/core/updates/progress.js";
import { readUpdateState } from "../src/core/updates/state.js";
import { currentPath, detectLauncherVersion, installRuntime, readCurrent, stagingDir, versionDir } from "../src/install/index.js";
import { readServerRecords } from "../src/ui/running-server.js";
import { bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { writeCurrentWorkspace } from "./fixtures/schema/generate.js";
import { FIXTURES, fixturePath, rawMeta } from "./fixtures/schema/support.js";
import { npmSigner, testAuthority, workflow } from "./fixtures/update-signatures.js";

const original = { version: "1.0.0", commit: "a".repeat(40), channel: "stable" };
const nightlyTarget = { version: "1.1.0-nightly.20261224.0", commit: "c".repeat(40), channel: "nightly" };
const target = { version: "1.1.0", commit: "b".repeat(40), channel: "stable" };
const highlight = { area: "Updates", title: "Rehearse workspace upgrades", summary: "Check migrations on copies first." };
const matrix = [
  [FIXTURES.workspaceV1, 1], [FIXTURES.workspaceV1Unstamped, 1], [FIXTURES.workspaceV2, 2],
  [FIXTURES.workspaceV2LegacyDdl, 2], [FIXTURES.workspaceV3, 3], [FIXTURES.workspaceV5, 5], [FIXTURES.workspaceV6, 6],
] as const;

const authority = testAuthority();
const packages = tempDir("drill-packages");
const tls = join(packages, "registry.pem");
const key = join(packages, "registry.key");

const execFileAsync = promisify(execFile);

async function pack(build: typeof original, crash = false) {
  const { version, commit, channel } = build;
  const label = crash ? "broken" : version;
  const dir = join(packages, label);
  const npmHome = join(packages, "npm-home-" + label);
  mkdirSync(npmHome, { recursive: true });
  cpSync(testPackageDir(), dir, { recursive: true });
  const manifest = join(dir, "package.json");
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  const skill = join(dir, "skills/staple/SKILL.md");
  if (version === target.version) writeFileSync(skill, "\nUse the new release.\n", { flag: "a" });
  const skillSha256 = createHash("sha256").update(readFileSync(skill)).digest("hex");
  const release = pkg.staple.release;
  release.highlights = [highlight];
  release.derived.skillSha256 = skillSha256;
  release.derived.releasedSkillHashes.push(skillSha256);

  // Stamp the same identity in esbuild's inlined build metadata and in package.json.
  for (const name of ["staple.mjs", ...readdirSync(join(dir, "chunks")).map(file => join("chunks", file))]) {
    if (!name.endsWith(".mjs")) continue;
    const path = join(dir, name);
    const source = readFileSync(path, "utf8")
      .replaceAll(JSON.stringify(pkg.version), JSON.stringify(version))
      .replaceAll(`channel:"${pkg.staple.channel}",commit:${JSON.stringify(pkg.staple.commit ?? null)}`,
        `channel:"${channel}",commit:"${commit}"`)
      .replaceAll(FULCIO_ROOT, authority.root.toString().trim());
    writeFileSync(path, source);
  }
  Object.assign(pkg.staple, { channel, commit });
  pkg.version = version;
  writeFileSync(manifest, JSON.stringify(pkg));

  // Record the actual staged invocations and parent pids, including a boot that
  // crashes before it can register a server. A bad release still migrates copies.
  const entry = join(dir, "staple.mjs");
  const probe = `
if (["open", "migrate-check"].includes(process.argv[2])) {
  const { appendFileSync, readFileSync } = await import("node:fs");
  const home = process.env.STAPLE_HOME;
  appendFileSync(home + "/calls.jsonl", JSON.stringify({
    version: "${version}", pid: process.pid, parent: process.ppid, entry: process.argv[1],
    command: process.argv[2], db: process.argv[4],
    selected: JSON.parse(readFileSync(home + "/runtime/current.json", "utf8")).version
  }) + "\\n");
  if (${crash} && process.argv[2] === "open") process.exit(1);
}
`;
  writeFileSync(entry, readFileSync(entry, "utf8").replace("\n", "\n" + probe));
  const { stdout } = await execFileAsync("npm", ["pack", "--offline", "--ignore-scripts", "--silent"], {
    cwd: dir, encoding: "utf8", env: bareEnv({ HOME: npmHome }),
  });
  return { path: join(dir, stdout.trim()), pkg, skillSha256 };
}

type PackedBuild = Awaited<ReturnType<typeof pack>>;
let base: PackedBuild, nightlyPkg: PackedBuild, good: PackedBuild, broken: PackedBuild;
beforeAll(async () => {
  [, base, nightlyPkg, good, broken] = await Promise.all([
    execFileAsync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
      "-keyout", key, "-out", tls]),
    pack(original),
    pack(nightlyTarget),
    pack(target),
    pack(target, true),
  ]);
}, 60_000);

afterAll(() => { authority.close(); removeDir(packages); });

const tarball = `/staple-cli/-/staple-cli-${target.version}.tgz`;
const attestations = `/-/npm/v1/attestations/staple-cli@${target.version}`;
const keys = "/-/npm/v1/keys";

async function registry(candidate: typeof good) {
  const bytes = readFileSync(candidate.path);
  const hash = createHash("sha512").update(bytes).digest();
  const integrity = "sha512-" + hash.toString("base64");
  const signer = npmSigner("drill");
  const proof = authority.attestation({ version: target.version, digest: hash.toString("hex"), chain: true });
  const requests: string[] = [];
  const server = createServer({ cert: readFileSync(tls), key: readFileSync(key) }, (req, res) => {
    requests.push(req.url!);
    switch (req.url) {
      case "/staple-cli": return res.end(JSON.stringify({
        "dist-tags": { latest: target.version },
        versions: { [target.version]: { ...candidate.pkg, dist: {
          integrity, signatures: [signer.signature(target.version, integrity)],
          tarball: origin + tarball, attestations: { url: origin + attestations },
        } } },
      }));
      case tarball: return res.end(bytes);
      case keys: return res.end(JSON.stringify({ keys: [signer.key] }));
      case attestations: return res.end(JSON.stringify({ attestations: [proof] }));
      default: return res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "https://127.0.0.1:" + (server.address() as AddressInfo).port;
  onTestFinished(() => { server.closeAllConnections(); server.close(); });
  return { origin, requests };
}

interface Call {
  command: string;
  version: string;
  parent: number;
  pid: number;
  selected: string;
  entry: string;
  db: string;
}

type Scenario = "install" | "crash" | "conflict";

async function launch(candidate: typeof good, automatic = false) {
  const scratch = tempDir("update-drill");
  onTestFinished(() => removeDir(scratch));
  const home = join(scratch, ".staple");
  const binDir = join(scratch, ".local/bin");
  const codex = join(scratch, ".codex");
  const skill = join(codex, "skills/staple");
  const { origin, requests } = await registry(candidate);
  const env = bareEnv({ HOME: scratch, STAPLE_HOME: home, NODE_EXTRA_CA_CERTS: tls,
    CODEX_HOME: codex, CLAUDE_CONFIG_DIR: join(scratch, ".claude") });
  const launcher = installRuntime({ home, binDir, from: base.path }).launcher.path;
  expect(detectLauncherVersion(launcher)).toBe("v2");
  updateConfig(home, { updates: { registry: origin, ...(automatic && { check: true, mode: "auto_idle" }) } });
  execFileSync(launcher, ["skill", "install", "--harness", "codex", "--yes"], { cwd: scratch, env });
  const marker = () => JSON.parse(readFileSync(join(skill, ".staple-skill.json"), "utf8"));
  expect(marker()).toMatchObject({ version: original.version, sha256: base.skillSha256 });

  const child = spawn(launcher, ["open", "--port", "0", "--no-browser"], { cwd: scratch, env, detached: true, stdio: "ignore" });
  onTestFinished(() => {
    if (child.pid && child.exitCode === null) {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* already stopped */ }
    }
  });
  const before = await vi.waitFor(() => {
    const record = readServerRecords(home)[0];
    if (!record) throw new Error("Waiting for staple open");
    return record;
  }, { timeout: 15_000 });
  const token = readFileSync(join(home, "ui-token"), "utf8").trim();
  async function api(path: string, body?: object) {
    const res = await fetch(`http://127.0.0.1:${before.port}/api/${path}`, {
      headers: { "x-staple-token": token, "content-type": "application/json" },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
    const text = await res.text();
    expect(res.status, text).toBe(path === "update/apply" ? 202 : 200);
    return JSON.parse(text);
  }
  expect(await api("health")).toMatchObject({ ...original, pid: before.pid });
  if (!automatic) {
    expect(await api("update")).toMatchObject({ state: "unasked", installMode: "managed", running: original });
    expect((await api("poll")).runtime).toMatchObject(original);
    expect(requests).toEqual([]);
  }

  return { home, scratch, requests, api, child, before, skill, marker };
}

function registerFixtures(home: string, scratch: string, scenario: Scenario) {
  // Register after the initial poll so it cannot upgrade the fixtures before preview.
  const hub = openDb(join(home, "hub.db"));
  const workspaces: { slug: string; path: string; fromSchema: number; toSchema: number }[] = [];
  try {
    for (const [i, [file, fromSchema]] of (scenario === "install" ? matrix : matrix.slice(0, 1)).entries()) {
      const slug = "legacy" + i;
      const path = join(scratch, slug, ".staple/staple.db");
      mkdirSync(dirname(path), { recursive: true });
      // A rollback must reopen an already-used workspace exactly as the original
      // runtime left it. An old fixture would migrate when that runtime resumes.
      if (scenario === "crash") {
        writeCurrentWorkspace(path);
        openWorkspace(path).store.db.close();
      } else copyFileSync(fixturePath(file), path);
      hub.prepare("INSERT INTO workspaces (slug, prefix, path, added_at) VALUES (?, ?, ?, '2025')")
        .run(slug, "OLD" + i, path);
      workspaces.push({ slug, path, fromSchema: scenario === "crash" ? WORKSPACE_SCHEMA_VERSION : fromSchema,
        toSchema: WORKSPACE_SCHEMA_VERSION });
    }
  } finally { hub.close(); }

  const db = workspaces[0]!.path;
  if (scenario === "conflict") {
    const writer = openDb(db);
    onTestFinished(() => writer.close());
    writer.exec("PRAGMA wal_autocheckpoint=0; ALTER TABLE comments ADD COLUMN idempotency_key TEXT");
    expect(statSync(db + "-wal").size).toBeGreaterThan(0);
  }
  const live = () => [...workspaces.map(w => w.path), ...(scenario === "conflict" ? [db + "-wal"] : [])]
    .map(path => createHash("sha256").update(readFileSync(path)).digest("hex"));
  return { workspaces, live };
}

async function drill(scenario: Scenario) {
  const { home, scratch, requests, api, child, before, skill, marker } = await launch(scenario === "crash" ? broken : good);
  const { workspaces, live } = registerFixtures(home, scratch, scenario);
  const untouched = live();
  const pointer = readFileSync(currentPath(home));
  const inode = statSync(currentPath(home)).ino;
  expect(await api("update/check", {})).toMatchObject({
    target, comparison: { isUpdate: true }, releases: [{ version: target.version, highlights: [highlight] }],
  });
  const { plan, ticket } = await api("update/preview", {});
  expect(plan).toMatchObject({ launcherVersion: "v2", blockers: [], targetVersion: target.version, schemaRises: scenario !== "crash",
    skillPlan: { items: [{ classification: "managed", action: "will_update", path: skill }] } });
  expect(plan.databases.filter((d: { kind: string }) => d.kind === "workspace")).toMatchObject(workspaces);
  expect(requests).toEqual(["/staple-cli"]);
  const job = await api("update/apply", { ticket, when: "now" });
  expect(job).toMatchObject({ started: true, targetVersion: target.version });

  const selections = [original.version];
  const liveAtSwitch = [];
  const deadline = Date.now() + 70_000;
  while (readUpdateLock(home)) {
    if (Date.now() > deadline) throw new Error("Update stalled: " + JSON.stringify(readProgress(home)));
    const selected = readCurrent(home)!.version;
    if (selected !== selections.at(-1)) {
      selections.push(selected);
      liveAtSwitch.push(live());
    }
    await delay(25);
  }
  const history = readUpdateHistory(home);
  expect(history, JSON.stringify(readProgress(home))).toMatchObject([{
    id: job.jobId, trigger: "settings", fromVersion: original.version, toVersion: target.version,
    outcome: scenario === "install" ? "installed" : scenario === "crash" ? "rolled_back" : "failed",
  }]);
  expect(requests).toEqual(["/staple-cli", tarball, keys, attestations]);
  const calls: Call[] = readFileSync(join(home, "calls.jsonl"), "utf8").trim().split("\n").map(row => JSON.parse(row));
  const checks = calls.filter(c => c.command === "migrate-check");
  expect(checks).toHaveLength(workspaces.filter(w => w.fromSchema < w.toSchema).length);
  for (const call of checks) {
    expect(call).toMatchObject({ version: target.version, selected: original.version });
    expect(call.entry.startsWith(stagingDir(home) + "/")).toBe(true);
    expect(call.db.startsWith(join(stagingDir(home), "rehearsal") + "/")).toBe(true);
    expect(existsSync(call.db)).toBe(false);
  }
  const boots = calls.filter(c => c.command === "open");
  expect(boots.map(c => c.version)).toEqual(selections);
  for (const boot of boots) expect(boot).toMatchObject({ parent: child.pid, selected: boot.version });
  expect(child.exitCode).toBeNull();
  const after = await api("health");
  expect(after).toMatchObject({ ...(scenario === "install" ? target : original), pid: boots.at(-1)!.pid });
  for (const bytes of liveAtSwitch) expect(bytes).toEqual(untouched);
  if (scenario !== "install") expect(live()).toEqual(untouched);

  if (scenario !== "conflict") expect(after.pid).not.toBe(before.pid);
  return { home, history, selections, job, marker, pointer, inode, skill, api, workspaces };
}

it("leaves the pointer, database and WAL untouched when the staged migration conflicts", async () => {
  const { home, history, selections, inode, pointer, marker } = await drill("conflict");
  expect(history[0]).toMatchObject({ phaseFailed: "rehearse", error: expect.stringMatching(/rehearsal failed for legacy0/i) });
  expect(selections).toEqual([original.version]);
  expect(statSync(currentPath(home)).ino).toBe(inode);
  expect(readFileSync(currentPath(home))).toEqual(pointer);
  expect(existsSync(versionDir(home, target.version))).toBe(false);
  expect(marker().version).toBe(original.version);
}, 90_000);

it("rolls back exactly once under the same supervisor when the signed release crashes on boot", async () => {
  const { home, history, selections, job } = await drill("crash");
  expect(selections).toEqual([original.version, target.version, original.version]);
  expect(readCurrent(home)).toMatchObject({ version: original.version, previousVersion: target.version });
  expect(history[0]).toMatchObject({ phaseFailed: "restart", rolledBackTo: original.version, migratedWorkspaces: [] });
  expect(readUpdateState(home).lastRollback).toMatchObject({
    updateId: job.jobId, failedVersion: target.version, rolledBackTo: original.version, migratedWorkspaces: [],
  });
}, 90_000);

it("rehearses the schema matrix, updates the skill and reloads the signed build on the same port", async () => {
  const { home, selections, history, marker, inode, skill, api, workspaces } = await drill("install");
  expect(selections).toEqual([original.version, target.version]);
  expect(statSync(currentPath(home)).ino).not.toBe(inode);
  expect(readCurrent(home)).toMatchObject({ version: target.version, previousVersion: original.version });
  expect(history[0]!.migratedWorkspaces).toEqual(workspaces.map(w => w.slug));
  expect(history[0]!.skillsUpdated).toEqual([skill]);
  expect(marker()).toMatchObject({ version: target.version, sha256: good.skillSha256 });
  expect(createHash("sha256").update(readFileSync(join(skill, "SKILL.md"))).digest("hex")).toBe(good.skillSha256);
  expect((await api("poll")).runtime).toMatchObject({ ...target, selectedVersion: target.version, selectedCommit: target.commit });
  expect((await api("update")).installedReleases).toMatchObject([{ version: target.version, highlights: [highlight] }]);
  for (const [i, { path, fromSchema }] of workspaces.entries()) {
    expect(rawMeta(path, "schema_version")).toBe(String(WORKSPACE_SCHEMA_VERSION));
    const snapshots = join(dirname(path), "snapshots");
    const files = readdirSync(snapshots);
    expect(files).toHaveLength(1);
    expect(files[0]).toContain("schema-" + fromSchema + ".");
    expect(rawMeta(join(snapshots, files[0]!), "schema_version")).toBe(matrix[i]![0] === FIXTURES.workspaceV1Unstamped ? null : String(fromSchema));
  }
}, 90_000);

it.each(["installed", "rolled_back"])("finishes an idle startup update after its own server exits (%s)", async outcome => {
  const installed = outcome === "installed";
  const { home, requests, before, api, marker } = await launch(installed ? good : broken, true);
  await vi.waitFor(() => {
    expect(readUpdateHistory(home), JSON.stringify(readProgress(home))).toMatchObject([{
      trigger: "auto", outcome, fromVersion: original.version, toVersion: target.version,
    }]);
    expect(readUpdateLock(home)).toBeNull();
  }, { timeout: 70_000, interval: 200 });
  expect(requests).toEqual(["/staple-cli", tarball, keys, attestations]);
  const after = await api("health");
  expect(after).toMatchObject(installed ? target : original);
  expect(after.pid).not.toBe(before.pid);
  expect(readCurrent(home)?.version).toBe(after.version);
  if (installed) expect(marker()).toMatchObject({ version: target.version, sha256: good.skillSha256 });
  else expect(readUpdateState(home).lastRollback?.failedVersion).toBe(target.version);
}, 90_000);

it("upgrades a running server from stable to nightly, refuses downgrade to older stable, and promotes to newer stable on the same port", async () => {
  const scratch = tempDir("update-drill-channels");
  onTestFinished(() => removeDir(scratch));
  const home = join(scratch, ".staple");
  const binDir = join(scratch, ".local/bin");
  const signer = npmSigner("channel-drill");

  const artifacts = new Map<string, {
    pkg: typeof good.pkg;
    bytes: Buffer;
    integrity: string;
    tarballPath: string;
    attestationPath: string;
    proof: ReturnType<typeof authority.attestation>;
  }>();
  for (const [build, packed, san] of [
    [original, base, workflow + "tags/v" + original.version],
    [nightlyTarget, nightlyPkg, workflow + "heads/master"],
    [target, good, workflow + "tags/v" + target.version],
  ] as const) {
    const bytes = readFileSync(packed.path);
    const hash = createHash("sha512").update(bytes).digest();
    const integrity = "sha512-" + hash.toString("base64");
    artifacts.set(build.version, {
      pkg: packed.pkg,
      bytes,
      integrity,
      tarballPath: `/staple-cli/-/staple-cli-${build.version}.tgz`,
      attestationPath: `/-/npm/v1/attestations/staple-cli@${build.version}`,
      proof: authority.attestation({ version: build.version, digest: hash.toString("hex"), san, chain: true }),
    });
  }

  let stableTag = original.version;
  const server = createServer({ cert: readFileSync(tls), key: readFileSync(key) }, (req, res) => {
    if (req.url === "/staple-cli") {
      const published = stableTag === original.version
        ? [original.version, nightlyTarget.version]
        : [original.version, nightlyTarget.version, target.version];
      const versions = Object.fromEntries(published.map(v => {
        const a = artifacts.get(v)!;
        return [v, {
          ...a.pkg,
          dist: {
            integrity: a.integrity,
            signatures: [signer.signature(v, a.integrity)],
            tarball: origin + a.tarballPath,
            attestations: { url: origin + a.attestationPath },
          },
        }];
      }));
      return res.end(JSON.stringify({ "dist-tags": { latest: stableTag, nightly: nightlyTarget.version }, versions }));
    }
    if (req.url === keys) return res.end(JSON.stringify({ keys: [signer.key] }));
    for (const a of artifacts.values()) {
      if (req.url === a.tarballPath) return res.end(a.bytes);
      if (req.url === a.attestationPath) return res.end(JSON.stringify({ attestations: [a.proof] }));
    }
    return res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "https://127.0.0.1:" + (server.address() as AddressInfo).port;
  onTestFinished(() => { server.closeAllConnections(); server.close(); });

  const env = bareEnv({ HOME: scratch, STAPLE_HOME: home, NODE_EXTRA_CA_CERTS: tls,
    CODEX_HOME: join(scratch, ".codex"), CLAUDE_CONFIG_DIR: join(scratch, ".claude") });
  const launcher = installRuntime({ home, binDir, from: base.path }).launcher.path;
  updateConfig(home, { updates: { registry: origin } });

  const child = spawn(launcher, ["open", "--port", "0", "--no-browser"], { cwd: scratch, env, detached: true, stdio: "ignore" });
  onTestFinished(() => {
    if (child.pid && child.exitCode === null) {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* already stopped */ }
    }
  });
  const initial = await vi.waitFor(() => {
    const record = readServerRecords(home)[0];
    if (!record) throw new Error("Waiting for staple open");
    return record;
  }, { timeout: 15_000 });
  const token = readFileSync(join(home, "ui-token"), "utf8").trim();
  async function api(path: string, body?: object) {
    const res = await fetch(`http://127.0.0.1:${initial.port}/api/${path}`, {
      headers: { "x-staple-token": token, "content-type": "application/json" },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
    const text = await res.text();
    expect(res.status, text).toBe(path === "update/apply" ? 202 : 200);
    return JSON.parse(text);
  }
  async function waitForUpgrade(expected: typeof original) {
    await vi.waitFor(async () => {
      if (readUpdateLock(home)) throw new Error("Update still holding lock");
      const health = await api("health");
      if (health.version !== expected.version) throw new Error(`Expected ${expected.version}, got ${health.version}`);
      expect(health).toMatchObject(expected);
    }, { timeout: 70_000, interval: 150 });
  }

  expect(await api("health")).toMatchObject({ ...original, pid: initial.pid });

  // 1. Switch from stable 1.0.0 -> nightly 1.1.0-nightly.20261224.0
  expect(await api("update/config", { channel: "nightly" })).toMatchObject({ channel: "nightly" });
  expect(await api("update/check", { channel: "nightly" })).toMatchObject({
    target: nightlyTarget, comparison: { isUpdate: true },
  });
  const nightlyPreview = await api("update/preview", {});
  expect(nightlyPreview.plan).toMatchObject({ blockers: [], targetVersion: nightlyTarget.version });
  const hop1 = await api("update/apply", { ticket: nightlyPreview.ticket, when: "now" });
  expect(hop1).toMatchObject({ started: true, targetVersion: nightlyTarget.version });
  await waitForUpgrade(nightlyTarget);
  expect(readCurrent(home)).toMatchObject({ version: nightlyTarget.version, previousVersion: original.version });
  expect((await api("poll")).runtime).toMatchObject({ ...nightlyTarget, selectedVersion: nightlyTarget.version });

  // 2. Switch back to stable while latest stable is still 1.0.0 (older) -> must refuse downgrade
  expect(await api("update/config", { channel: "stable" })).toMatchObject({ channel: "stable" });
  expect(await api("update/check", { channel: "stable" })).toMatchObject({
    target: original, comparison: { isUpdate: false, relation: "downgrade" },
  });
  expect(await api("update")).toMatchObject({ state: "updated", available: false, running: nightlyTarget });

  // 3. Publish newer stable 1.1.0 -> must immediately offer available (not masked by updatedBannerUntil) and promote nightly -> stable on same port
  stableTag = target.version;
  expect(await api("update/check", { channel: "stable" })).toMatchObject({
    target, comparison: { isUpdate: true },
  });
  expect(await api("update")).toMatchObject({ state: "available", available: true, latest: { version: target.version } });
  const stablePreview = await api("update/preview", {});
  expect(stablePreview.plan).toMatchObject({ blockers: [], targetVersion: target.version });
  const hop2 = await api("update/apply", { ticket: stablePreview.ticket, when: "now" });
  expect(hop2).toMatchObject({ started: true, targetVersion: target.version });
  await waitForUpgrade(target);
  expect(readCurrent(home)).toMatchObject({ version: target.version, previousVersion: nightlyTarget.version });
  expect((await api("poll")).runtime).toMatchObject({ ...target, selectedVersion: target.version });

  // All three runtimes booted under the exact same Launcher v2 supervisor PID on the same port.
  const calls: Call[] = readFileSync(join(home, "calls.jsonl"), "utf8").trim().split("\n").map(row => JSON.parse(row));
  const boots = calls.filter(c => c.command === "open");
  expect(boots.map(c => c.version)).toEqual([original.version, nightlyTarget.version, target.version]);
  for (const boot of boots) expect(boot).toMatchObject({ parent: child.pid, selected: boot.version });
  expect(child.exitCode).toBeNull();
  expect(readUpdateHistory(home)).toMatchObject([
    { id: hop2.jobId, trigger: "settings", outcome: "installed", fromVersion: nightlyTarget.version, toVersion: target.version },
    { id: hop1.jobId, trigger: "settings", outcome: "installed", fromVersion: original.version, toVersion: nightlyTarget.version },
  ]);
}, 150_000);
