import { chmodSync, statSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { moveHome } from "../src/config/move.js";
import { acquireFileLock } from "../src/core/file-lock.js";
import { diagnosePlugins } from "../src/core/plugins/diagnosis.js";
import { initWorkspace } from "../src/core/workspace.js";
import { activationStatus, changeActivation } from "../src/core/plugins/activation.js";
import { installPlugin } from "../src/core/plugins/install.js";
import { hashPluginTree, inspectPlugin, removePluginTree } from "../src/core/plugins/inventory.js";
import { pluginPaths } from "../src/core/plugins/paths.js";
import { diskTree, runCliAt } from "./fixtures/characterize-support.js";

const base = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/manifest.json", "utf8"))[1].input;
const id = base.id;
let dir: string, home: string, src: string, db: string, marker: string, artifact: string;
let paths: ReturnType<typeof pluginPaths>;
function cli(...args: string[]) {
  return runCliAt(dir, [...args, "--db", db], { STAPLE_HOME: home, HOME: dir, XDG_CONFIG_HOME: join(dir, "config") });
}
function manifest(extra = {}) {
  writeFileSync(join(src, "staple-plugin.json"), JSON.stringify({ ...base, ...extra }));
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diagnosis-"));
  home = join(dir, "home");
  paths = pluginPaths(home);
  marker = join(dir, "marker");
  vi.stubEnv("STAPLE_HOME", home);
  mkdirSync(join(dir, ".staple"));
  const ws = initWorkspace({ dir, slug: "demo" });
  db = ws.dbPath;
  src = join(home, "source");
  mkdirSync(src);
  manifest({ config: [{ key: "token", label: "Credential", type: "envVar" }] });
  writeFileSync(join(src, "main.mjs"), [
    'import {createInterface} from "node:readline"; import {writeFileSync} from "node:fs";',
    'writeFileSync(' + JSON.stringify(marker) + ', "ran");',
    'createInterface({input:process.stdin}).on("line", s => { const {id,method}=JSON.parse(s);',
    'console.log(JSON.stringify({jsonrpc:"2.0", id, result:method==="initialize"?{version:"1.0"}:null})); });',
  ].join("\n"));
  const confirm = () => true;
  const { plugin } = await installPlugin(src, { home, confirm });
  artifact = join(paths.artifacts, id, plugin.active.digest);
  await changeActivation(id, { home, store: ws.store, action: "enable", grantRequested: true, confirm });
  ws.store.db.close();
});
afterEach(() => { vi.unstubAllEnvs(); removePluginTree(dir); });

it("compares versions, contributions, defaults and grants, then reports rollback limits and retained data", () => {
  manifest({ version: "1.1.0", contributes: { commands: [{ ...base.contributes.commands[0], name: "notes" }] },
    config: [{ key: "count", label: "Count", type: "number", default: 2 }],
    capabilities: [...base.capabilities, { name: "comment.add", reason: "Record progress." }] });
  const preview = cli("plugins", "update", id, "--to", src);
  expect(preview.status).toBe(2);
  for (const part of ["1.0.0", "1.1.0", "title", "notes", "count", "2", "comment.add", "Record progress",
    "before", "does not sandbox", "--yes", "SHA-256"]) expect(preview.stderr).toContain(part);
  expect(existsSync(marker)).toBe(false);
  const updated = cli("plugins", "update", id, "--yes");
  expect(updated.status, updated.stderr).toBe(0);
  expect(updated.stdout).toContain("staple plugins grants acme.tools --ws demo --grant comment.add");
  expect(existsSync(marker)).toBe(true);
  const rollback = cli("plugins", "rollback", id, "--yes");
  expect(rollback.status, rollback.stderr).toBe(0);
  for (const part of ["1.0.0", "comments", "documents", "outside Staple", "cursors", paths.snapshots]) expect(rollback.stdout).toContain(part);
});

it("is read-only and offline by default and only probes enabled scopes on request", () => {
  const tree = diskTree(paths.root);
  const check = cli("plugins", "doctor", "--json");
  expect(check.status, check.stderr).toBe(0);
  expect(JSON.parse(check.stdout).checks).toMatchObject([{ status: "pass" }]);
  expect(JSON.parse(cli("doctor", "--json").stdout).checks).toContainEqual(expect.objectContaining({ id: "plugins", status: "pass" }));
  expect(diskTree(paths.root)).toEqual(tree);
  expect(existsSync(marker)).toBe(false);
  const probe = cli("plugins", "doctor", id, "--probe");
  expect(probe.stderr).toMatch(/handshake/);
  expect(existsSync(marker)).toBe(true);
  rmSync(marker);
  expect(cli("plugins", "disable", id, "--ws", "demo").status).toBe(0);
  expect(cli("plugins", "doctor", "--probe").status).toBe(0);
  expect(existsSync(marker)).toBe(false);
});
it("reports stale locks, staging, permissions, obsolete connections, leftovers and broken records with fixes", () => {
  chmodSync(join(paths.installed, id + ".json"), 0o644);
  writeFileSync(join(paths.installed, "broken.plugin.json"), "{", { mode: 0o600 });
  writeFileSync(join(paths.locks, "inventory.lock"), "{}", { mode: 0o600 });
  mkdirSync(join(paths.staging, "install-abcdef"), { mode: 0o700 });
  mkdirSync(paths.connections, { mode: 0o700 });
  writeFileSync(join(paths.connections, "plugin." + "a".repeat(64) + ".json"),
    JSON.stringify({ format: 1, pluginId: id, providerId: id + "/gone", config: {} }), { mode: 0o600 });
  writeFileSync(join(paths.root, "stray"), "", { mode: 0o600 });
  const check = cli("plugins", "doctor", "--json");
  const warnings = JSON.parse(check.stdout).checks.filter((c: { status: string }) => c.status !== "pass");
  for (const issue of ["lock", "staging", "permission", "provider", "leftover", "record"])
    expect(warnings).toContainEqual(expect.objectContaining({ id: expect.stringContaining(issue) }));
  for (const finding of warnings) expect(finding.fix).toMatchObject({ id: finding.id, command: expect.any(String), description: expect.any(String) });
});
it("reports missing credential names, stale activation and changed bytes without echoing values", () => {
  vi.stubEnv("DEMO_CREDENTIAL", "example-only");
  expect(cli("plugins", "configure", id, "--ws", "demo", "--set", "token=DEMO_CREDENTIAL", "--yes").status).toBe(0);
  vi.stubEnv("DEMO_CREDENTIAL", "");
  const report = () => cli("plugins", "doctor", id).stdout;
  expect(report()).toContain("DEMO_CREDENTIAL");
  expect(report()).not.toContain("example-only");
  const file = join(paths.workspaces, readdirSync(paths.workspaces)[0]!, id + ".json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), digest: "a".repeat(64) }));
  expect(report()).toMatch(/digest/i);
  chmodSync(join(artifact, "main.mjs"), 0o600);
  writeFileSync(join(artifact, "main.mjs"), "changed");
  expect(report()).toMatch(/changed/i);
  expect(existsSync(marker)).toBe(false);
});
it("keeps unsupported plugins visibly incompatible across list, info, activation and doctor without breaking startup", () => {
  chmodSync(join(artifact, "staple-plugin.json"), 0o600);
  writeFileSync(join(artifact, "staple-plugin.json"), JSON.stringify({ ...base, api: { min: "3.0" } }));
  const file = join(paths.installed, id + ".json");
  const record = JSON.parse(readFileSync(file, "utf8"));
  record.active.digest = hashPluginTree(artifact);
  renameSync(artifact, join(paths.artifacts, id, record.active.digest));
  writeFileSync(file, JSON.stringify(record));
  expect(activationStatus(id, undefined, home)).toMatchObject({ state: "incompatible", reason: expect.stringContaining("3.0") });
  for (const args of [["list"], ["info", id], ["doctor", id, "--probe"]]) {
    const output = cli("plugins", ...args).stdout;
    expect(output).toMatch(/incompatible/i);
    expect(output).toContain("3.0");
  }
  expect(cli("ls").status).toBe(0);
  expect(existsSync(marker)).toBe(false);
});
it("moves the verified plugin tree and keeps the locator on a failed verification", () => {
  const to = join(dir, "new");
  const moved = cli("config", "home", to, "--move", "--yes", "--json");
  expect(moved.status, moved.stderr).toBe(0);
  expect(inspectPlugin(id, to)).toEqual(inspectPlugin(id, home));
  const locator = JSON.parse(moved.stdout).locator;
  const old = readFileSync(locator, "utf8");
  symlinkSync(join(artifact, "main.mjs"), join(paths.root, "bad-link"));
  expect(() => moveHome({ from: home, to: join(dir, "bad"), locatorPath: locator })).toThrow(/plugin/i);
  expect(readFileSync(locator, "utf8")).toBe(old);
  expect(existsSync(join(dir, "bad"))).toBe(false);
  expect(statSync(artifact).mode & 0o777).toBe(0o500);
});

it.each([
  ["future.read", { capabilities: [{ name: "future.read", reason: "New access." }] }],
  ["future.event", { contributes: { events: [{ name: "notify", description: "Notify.", events: ["future.event"] }] } }],
  ["panels", { contributes: { ...base.contributes, panels: [] } }],
])("names the unsupported contract member %s", (name, extra) => {
  chmodSync(join(artifact, "staple-plugin.json"), 0o600);
  writeFileSync(join(artifact, "staple-plugin.json"), JSON.stringify({ ...base, ...extra }));
  const plugin = inspectPlugin(id, home, "manifest");
  expect(plugin).toMatchObject({ incompatible: true, problem: expect.stringContaining(name) });
});
it("identifies orphaned artifacts and unexpected files below the inventory", () => {
  mkdirSync(join(paths.artifacts, id, "a".repeat(64)), { mode: 0o700 });
  writeFileSync(join(paths.installed, "unexpected.txt"), "", { mode: 0o600 });
  const output = cli("plugins", "doctor").stdout;
  expect(output).toContain("unexpected.txt");
  expect(output).toContain("a".repeat(64));
});
it("names retained access and environment variables before running candidate code", () => {
  vi.stubEnv("RELEASE_CREDENTIAL", "example-only");
  expect(cli("plugins", "configure", id, "--ws", "demo", "--set", "token=RELEASE_CREDENTIAL", "--yes").status).toBe(0);
  manifest({ version: "2.0.0", config: [{ key: "token", label: "Credential", type: "envVar" }] });
  const preview = cli("plugins", "update", id);
  expect(preview.stderr).toContain("RELEASE_CREDENTIAL");
  expect(preview.stderr).toContain(base.capabilities[0].reason);
  expect(preview.stderr).not.toContain("example-only");
  expect(existsSync(marker)).toBe(false);
});

it("previews changes before digests and explains snapshots only after an accepted update", () => {
  manifest({ version: "1.1.0", config: [{ key: "count", label: "Count", type: "number", default: 2 }] });
  const preview = cli("plugins", "update", id).stderr;
  const pieces = ["1.0.0", "1.1.0", "Adds count", "SHA-256", "Requests task.read", "keeps access", "before replacing", "does not sandbox"];
  const positions = pieces.map(p => preview.indexOf(p));
  expect(positions.every(n => n >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(preview).not.toMatch(/snapshot|cursors/);
  expect(preview.split("@home/source")).toHaveLength(2);
  const accepted = cli("plugins", "update", id, "--yes").stdout;
  expect(accepted.match(/snapshot/g)).toHaveLength(1);
  expect(accepted.match(/cursors/g)).toHaveLength(1);
});

it("explains a candidate handshake failure with a redacted reason and log location", () => {
  vi.stubEnv("RELEASE_CREDENTIAL", "example-only");
  expect(cli("plugins", "configure", id, "--ws", "demo", "--set", "token=RELEASE_CREDENTIAL", "--yes").status).toBe(0);
  writeFileSync(join(src, "main.mjs"), [
    'import {createInterface} from "node:readline";',
    'createInterface({input:process.stdin}).on("line", s => console.log(JSON.stringify({jsonrpc:"2.0",id:JSON.parse(s).id,',
    'error:{code:-32000,message:"Cannot open index "+process.env.RELEASE_CREDENTIAL,data:{code:"unavailable"}}})));',
  ].join("\n"));
  const failed = cli("plugins", "update", id, "--yes");
  expect(failed.status).not.toBe(0);
  expect(failed.stderr).toContain("Cannot open index");
  expect(failed.stderr).toContain(join(paths.logs, id + ".log"));
  expect(failed.stderr).not.toMatch(/example-only|plugins doctor/);
});

it("names the unapproved events and the enable command in the update preview", () => {
  const notify = base.contributes.events[0];
  manifest({ version: "2.0.0", contributes: { ...base.contributes, events: [
    { ...notify, events: ["task.completed", "task.created"] }, { ...notify, name: "extra" },
  ] } });
  const preview = cli("plugins", "update", id).stderr;
  expect(preview).toContain("notify stays off for task.created");
  expect(preview).not.toContain("notify stays off for task.completed");
  expect(preview).toContain("extra stays off for task.completed");
  expect(preview).toContain("staple plugins enable acme.tools --ws demo");
});

it("indents plugin text and its continuations in both consent previews", () => {
  manifest({ version: "2.0.0", name: "界".repeat(72),
    capabilities: [{ name: "task.read", reason: "Word ".repeat(60) + "Trusted" }] });
  const preview = cli("plugins", "update", id).stderr;
  expect(preview).toMatch(/^  界/m);
  expect(preview).toMatch(/^    界/m);
  expect(preview).toMatch(/^    Word/m);
  expect(cli("plugins", "update", id, "--yes").status).toBe(0);
  expect(cli("plugins", "rollback", id).stderr).toMatch(/^  Restore demo with grants: task.read/m);
});

it("gives the exact read-only modes for a writable artifact", () => {
  const main = join(artifact, "main.mjs");
  chmodSync(main, 0o600);
  chmodSync(artifact, 0o700);
  const problems = () => diagnosePlugins(home).checks.filter(c => c.id === "plugin-permissions");
  expect(problems().map(c => c.fix?.command)).toEqual(["chmod 500 " + artifact, "chmod 400 " + main]);
  chmodSync(main, 0o400);
  chmodSync(artifact, 0o500);
  expect(problems()).toEqual([]);
});

it("distinguishes a held subscription lock from a stale lock with the same pid", () => {
  const path = join(paths.locks, "cursor-" + readdirSync(paths.workspaces)[0] + "." + id + ".notify.lock");
  const lock = acquireFileLock(path);
  if ("heldBy" in lock) throw Error("unexpected lock");
  const owner = readFileSync(path);
  const report = () => diagnosePlugins(home).checks.map(c => c.detail).join("\n");
  try {
    expect(report()).toContain("notify");
    expect(report()).toContain("PID " + process.pid + " on " + hostname());
    expect(report()).not.toContain("Stale");
  } finally { lock.release(); }
  writeFileSync(path, owner, { mode: 0o600 });
  expect(report()).toMatch(/Stale.*notify/);
  expect(readFileSync(path)).toEqual(owner);
});
