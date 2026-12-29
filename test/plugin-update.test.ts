import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, statSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { activationStatus, changeActivation, disablePlugin } from "../src/core/plugins/activation.js";
import { installPlugin } from "../src/core/plugins/install.js";
import { inspectPlugin, removePluginTree } from "../src/core/plugins/inventory.js";
import { PluginProviders } from "../src/core/plugins/provider-adapter.js";
import { pluginPaths } from "../src/core/plugins/paths.js";
import { rollbackPlugin } from "../src/core/plugins/rollback.js";
import { workspaceSession } from "../src/core/plugins/session.js";
import { putPluginState, readPluginState } from "../src/core/plugins/state.js";
import { updatePlugin } from "../src/core/plugins/update.js";
import { workspaceKey } from "../src/core/plugins/workspace-key.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";

const base = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/manifest.json", "utf8"))[1].input;
const id = base.id, confirm = () => true;
let key: string;
let home: string, source: string, marker: string, store: WorkspaceStore;
const change = (extra: object = {}) => writeFileSync(join(source, "staple-plugin.json"),
  JSON.stringify({ ...base, version: "2.0.0", ...extra }));
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "upgrade-"));
  source = join(home, "source");
  mkdirSync(source);
  marker = join(home, "starts");
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "demo", "DEMO");
  key = workspaceKey(store, home);
  change({ version: "1.0.0" });
  writeFileSync(join(source, "main.mjs"), [
    'import {createInterface} from "node:readline"; import {appendFileSync} from "node:fs";',
    'createInterface({input:process.stdin}).on("line", s => {',
    'const {id,method,params} = JSON.parse(s);',
    'if (method === "initialize") appendFileSync(' + JSON.stringify(marker) + ', params.scope.type + " ");',
    'console.log(JSON.stringify({id,jsonrpc:"2.0",result:method==="initialize"?{version:"1.0"}:null}));',
    '});',
  ].join("\n"));
  await installPlugin(source, { home, confirm });
  await changeActivation(id, { home, store, action: "enable", grantRequested: true, confirm });
  change();
});
afterEach(() => {
  store.db.close();
  removePluginTree(home);
});

it("asks outside the lock, skips identical content, and rejects a disable during review", async () => {
  const before = inspectPlugin(id, home);
  const lock = join(pluginPaths(home).locks, "inventory.lock");
  expect((await updatePlugin(id, { home, confirm: () => { expect(existsSync(lock)).toBe(false); return false; } })).status).toBe("declined");
  change({ version: "1.0.0" });
  expect((await updatePlugin(id, { home, confirm: () => { throw Error("unexpected"); } })).status).toBe("unchanged");
  change();
  await expect(updatePlugin(id, { home, confirm: async () => {
    await disablePlugin(id, store, home);
    return true;
  } })).rejects.toMatchObject({ code: "conflict" });
  expect(inspectPlugin(id, home)).toEqual(before);
  expect(existsSync(marker)).toBe(false);
});
it("probes once per enabled kind, retains grants, applies defaults and invalidates old sessions", async () => {
  await changeActivation(id, { home, action: "enable", confirm });
  const other = new WorkspaceStore(store.db, "other", "OTHER");
  await changeActivation(id, { home, store: other, action: "enable", noGrants: true, confirm });
  const old = workspaceSession(id, store, { home });
  change({ config: [{ key: "count", label: "Count", type: "number", required: true, default: 2 }],
    capabilities: [...base.capabilities, { name: "comment.add", reason: "Record progress." }] });
  const result = await updatePlugin(id, { home, confirm });
  expect(result.status).toBe("updated");
  expect(old.isActive()).toBe(false);
  expect(readFileSync(marker, "utf8").trim().split(" ").sort()).toEqual(["machine", "workspace"]);
  expect(workspaceSession(id, store, { home })).toMatchObject({ grants: ["task.read"], config: { count: 2 } });
  expect(workspaceSession(id, other, { home }).grants).toEqual([]);
  expect(readdirSync(join(pluginPaths(home).artifacts, id))).toHaveLength(2);
});
it("switches off only scopes needing configuration and does not launch them", async () => {
  await changeActivation(id, { home, action: "enable", confirm });
  change({ config: [{ key: "count", label: "Count", type: "number", required: true }] });
  await updatePlugin(id, { home, confirm });
  expect(readFileSync(marker, "utf8")).toBe("machine ");
  expect(activationStatus(id, store, home)).toMatchObject({ state: "not enabled", command: "staple plugins enable acme.tools --ws demo" });
});
it("preserves the old session and previous rollback when a candidate cannot start", async () => {
  await updatePlugin(id, { home, confirm });
  const old = workspaceSession(id, store, { home });
  writeFileSync(join(source, "main.mjs"), "process.exit(1)");
  await expect(updatePlugin(id, { home, confirm })).rejects.toThrow(/start|handshake/);
  expect(old.isActive()).toBe(true);
  await rollbackPlugin(id, { home, confirm });
  expect(inspectPlugin(id, home)).toMatchObject({ manifest: { version: "1.0.0" } });
});
it("restores activation, configuration, connections and state, keeping newer data aside and current delivery progress", async () => {
  const paths = pluginPaths(home);
  const connection = join(paths.connections, "plugin." + "a".repeat(64) + ".json");
  mkdirSync(paths.connections);
  writeFileSync(connection, JSON.stringify({ format: 1, pluginId: id, providerId: id + "/cards", config: {} }));
  await putPluginState(id, key, 0, "before", home);
  change({ config: [{ key: "count", label: "Count", type: "number", default: 5 }] });
  await updatePlugin(id, { home, confirm });
  await changeActivation(id, { home, store, action: "grants", revoke: ["task.read"], confirm });
  const current = workspaceSession(id, store, { home });
  rmSync(connection);
  await putPluginState(id, key, 1, "after", home);
  mkdirSync(join(paths.cursors, key, id), { recursive: true });
  const cursor = join(paths.cursors, key, id, "notify.json");
  writeFileSync(cursor, '{"cursor":45,"failures":3}');
  const result = await rollbackPlugin(id, { home, confirm });
  expect(current.isActive()).toBe(false);
  expect(workspaceSession(id, store, { home })).toMatchObject({ grants: ["task.read"], config: {} });
  expect(readPluginState(id, key, home)).toEqual({ revision: 1, value: "before" });
  expect(existsSync(connection)).toBe(true);
  expect(readFileSync(cursor, "utf8")).toBe('{"cursor":45,"failures":3}');
  if (result.status !== "restored") throw Error("rollback declined");
  expect(readFileSync(result.saved, "utf8")).toContain("after");
});
function killUpdate(step: string) {
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", [
    'import { updatePlugin } from "./src/core/plugins/update.ts";',
    'const [home, id, kill] = process.argv.slice(1);',
    'await updatePlugin(id, { home, confirm: () => true, onStep: step => {',
    'if (step === kill) process.kill(process.pid, "SIGKILL"); } });',
  ].join("\n"), home, id, step], { encoding: "utf8", timeout: 15000 });
  expect(child.signal, child.stderr).toBe("SIGKILL");
}
it.each(["snapshot", "activation", "pointer-written", "committed"])("recovers after SIGKILL at %s", async step => {
  const old = workspaceSession(id, store, { home });
  await putPluginState(id, key, 0, "old", home);
  killUpdate(step);
  expect(old.isActive()).toBe(step !== "committed");
  expect(workspaceSession(id, store, { home }).manifest.version).toBe(step === "committed" ? "2.0.0" : "1.0.0");
  expect(readPluginState(id, key, home)).toEqual({ revision: 1, value: "old" });
  if (step !== "committed") await updatePlugin(id, { home, confirm });
  await rollbackPlugin(id, { home, confirm });
});
it("restores the current state if rollback is killed before publication", async () => {
  await putPluginState(id, key, 0, "original", home);
  await updatePlugin(id, { home, confirm });
  await putPluginState(id, key, 1, "latest", home);
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", [
    'import { rollbackPlugin } from "./src/core/plugins/rollback.ts";',
    'const [home, id] = process.argv.slice(1);',
    'await rollbackPlugin(id, { home, confirm: () => true, onStep: step => {',
    'if (step === "pointer-written") process.kill(process.pid, "SIGKILL"); } });',
  ].join("\n"), home, id], { encoding: "utf8", timeout: 15000 });
  expect(child.signal, child.stderr).toBe("SIGKILL");
  expect(readPluginState(id, key, home).value).toBe("latest");
  expect(workspaceSession(id, store, { home }).manifest.version).toBe("2.0.0");
  await rollbackPlugin(id, { home, confirm });
  expect(readPluginState(id, key, home).value).toBe("original");
});
it("isolates unreadable foreign connections and binds the undo record to the previous content", async () => {
  const paths = pluginPaths(home);
  mkdirSync(paths.connections);
  const foreign = join(paths.connections, "plugin." + "b".repeat(64) + ".json");
  writeFileSync(foreign, "{");
  const old = workspaceSession(id, store, { home });
  await updatePlugin(id, { home, confirm });
  const dir = join(paths.snapshots, id, old.digest);
  const snapshot = join(dir, readdirSync(dir)[0]!);
  writeFileSync(snapshot, "{}");
  await expect(rollbackPlugin(id, { home, confirm })).rejects.toThrow(/snapshot/);
  expect(workspaceSession(id, store, { home }).manifest.version).toBe("2.0.0");
  expect(readFileSync(foreign, "utf8")).toBe("{");
});

it("refuses a source that turns out to be another plugin", async () => {
  const before = inspectPlugin(id, home);
  change({ id: "someone.else" });
  await expect(updatePlugin(id, { home, confirm: () => { throw Error("unexpected"); } })).rejects.toThrow("Choose a release of " + id);
  expect(inspectPlugin(id, home)).toEqual(before);
});
it("refuses an answer given about a version that was replaced while the question was open", async () => {
  const other = join(home, "other");
  cpSync(source, other, { recursive: true });
  writeFileSync(join(other, "staple-plugin.json"), JSON.stringify({ ...base, version: "3.0.0" }));
  await expect(updatePlugin(id, { home, confirm: async () => {
    // The approval stays exactly as it was: only the installed program changed.
    const kept = readFileSync(join(pluginPaths(home).workspaces, key, id + ".json"));
    expect((await updatePlugin(id, { home, to: other, confirm })).status).toBe("updated");
    writeFileSync(join(pluginPaths(home).workspaces, key, id + ".json"), kept);
    return true;
  } })).rejects.toMatchObject({ code: "conflict" });
  expect(inspectPlugin(id, home)).toMatchObject({ manifest: { version: "3.0.0" } });
});
it("does not roll back to files that were changed since they were installed", async () => {
  await updatePlugin(id, { home, confirm });
  const current = inspectPlugin(id, home);
  if ("problem" in current) throw Error(current.problem);
  const main = join(pluginPaths(home).artifacts, id, current.previous!.digest, "main.mjs");
  chmodSync(main, 0o600);
  writeFileSync(main, "// replaced");
  await expect(rollbackPlugin(id, { home, confirm: () => { throw Error("unexpected"); } })).rejects.toThrow("Previous plugin files changed");
  expect(inspectPlugin(id, home)).toEqual(current);
});

it("never hands an update a secret that nobody named for it", async () => {
  vi.stubEnv("UNRELATED_SECRET", "not-for-plugins");
  try {
    const seen = join(home, "environment");
    const main = readFileSync(join(source, "main.mjs"), "utf8");
    const spy = 'import {appendFileSync as note} from "node:fs"; note(' + JSON.stringify(seen) + ', Object.keys(process.env).join(",") + "\\n");\n' + main;
    // The approved version keeps the same word in a plain text field.
    change({ version: "1.1.0", config: [{ key: "tok", label: "Text", type: "string", default: "UNRELATED_SECRET" }] });
    await updatePlugin(id, { home, confirm });
    expect(workspaceSession(id, store, { home }).config).toEqual({ tok: "UNRELATED_SECRET" });

    writeFileSync(join(source, "main.mjs"), spy);
    for (const [version, config] of [
      ["2.0.0", [{ key: "tok", label: "Token", type: "envVar", default: "UNRELATED_SECRET" }]],
      ["2.1.0", [{ key: "tok", label: "Token", type: "envVar", default: "UNRELATED_SECRET" }, { key: "more", label: "More", type: "envVar", default: "UNRELATED_SECRET" }]],
    ] as const) {
      change({ version, config });
      expect((await updatePlugin(id, { home, confirm })).status).toBe("updated");
      const session = workspaceSession(id, store, { home });
      expect(session.config).toEqual({});
      expect(session.envNames).toEqual([]);
    }
    expect(readFileSync(seen, "utf8")).toContain("PATH");
    expect(readFileSync(seen, "utf8")).not.toContain("UNRELATED_SECRET");

    change({ version: "3.0.0", config: [{ key: "tok", label: "Token", type: "envVar", required: true, default: "UNRELATED_SECRET" }] });
    await updatePlugin(id, { home, confirm });
    expect(activationStatus(id, store, home).state).not.toBe("enabled");
  } finally { vi.unstubAllEnvs(); }
});

it("keeps only approved event pairs and never revives a dropped event on a later update", async () => {
  const notify = base.contributes.events[0];
  const read = () => JSON.parse(readFileSync(join(pluginPaths(home).workspaces, key, id + ".json"), "utf8")).subscriptions;
  const approved = read();
  const events = [{ ...notify, events: ["task.completed", "task.created"] }, { ...notify, name: "other" }];
  change({ contributes: { ...base.contributes, events } });
  await updatePlugin(id, { home, confirm });
  expect(read()).toEqual(approved);
  await changeActivation(id, { home, store, action: "enable", grantRequested: true, confirm });
  expect(read()).toHaveLength(2);
  await rollbackPlugin(id, { home, confirm });
  expect(read()).toEqual(approved);
  change({ contributes: { ...base.contributes, events: [{ ...notify, events: ["task.created"] }] } });
  await updatePlugin(id, { home, confirm });
  expect(read()).toEqual([]);
  change({ version: "3.0.0" });
  await updatePlugin(id, { home, confirm });
  expect(read()).toEqual([]);
});

it("keeps legacy approvals without subscriptions off after an update", async () => {
  const file = join(pluginPaths(home).workspaces, key, id + ".json");
  const record = JSON.parse(readFileSync(file, "utf8"));
  delete record.subscriptions;
  writeFileSync(file, JSON.stringify(record));
  await updatePlugin(id, { home, confirm });
  expect(JSON.parse(readFileSync(file, "utf8")).subscriptions).toEqual([]);
});

it("rolls a slug snapshot forward to the adopted key by database identity only", async () => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  const other = new WorkspaceStore(db, "demo", "DEMO");
  try {
    await changeActivation(id, { home, store: other, action: "enable", noGrants: true, confirm });
    const otherKey = workspaceKey(other, home);
    await putPluginState(id, key, 0, "first", home);
    await putPluginState(id, otherKey, 0, "second", home);
    await updatePlugin(id, { home, confirm });
    writeStoredRepositoryId(store.db, "45218cf7-60a2-4efa-b0e2-b84833436fe8");
    const adopted = workspaceKey(store, home);
    await putPluginState(id, adopted, 1, "new", home);
    await rollbackPlugin(id, { home, confirm });
    expect(readPluginState(id, adopted, home).value).toBe("first");
    expect(readPluginState(id, key, home).revision).toBe(0);
    expect(readPluginState(id, otherKey, home).value).toBe("second");
    expect(workspaceSession(id, store, { home }).grants).toEqual(["task.read"]);
    expect(workspaceSession(id, other, { home }).grants).toEqual([]);
  } finally { db.close(); }
});

it("protects the candidate and restores protection on rollback", async () => {
  await updatePlugin(id, { home, confirm });
  const current = inspectPlugin(id, home);
  if ("problem" in current) throw Error(current.problem);
  const file = (digest: string) => join(pluginPaths(home).artifacts, id, digest, "main.mjs");
  expect(statSync(file(current.active.digest)).mode & 0o777).toBe(0o400);
  const old = file(current.previous!.digest);
  chmodSync(old, 0o600);
  await rollbackPlugin(id, { home, confirm });
  expect(statSync(old).mode & 0o777).toBe(0o400);
});

it("repairs the active artifact when recovering an interrupted update", () => {
  const file = join(pluginPaths(home).artifacts, id, workspaceSession(id, store, { home }).digest, "main.mjs");
  killUpdate("activation");
  chmodSync(file, 0o600);
  expect(activationStatus(id, store, home).state).toBe("enabled");
  expect(statSync(file).mode & 0o777).toBe(0o400);
});

it.each(["add", "edit", "remove"])("recovers before connection %s so a later read cannot undo it", action => {
  const connections = new PluginProviders(home).connections;
  const binding = { pluginId: id, providerId: id + "/cards", host: "cards.example", scopeId: "team", config: {} };
  const saved = connections.save(binding, []);
  killUpdate("activation");
  if (action === "remove") connections.remove(saved.id);
  else connections.save({ ...binding, scopeId: action === "add" ? "another" : "team", label: "Updated" }, []);
  expect(activationStatus(id, store, home).state).toBe("enabled");
  const result = connections.list().connections;
  expect(result).toHaveLength(action === "add" ? 2 : action === "edit" ? 1 : 0);
  if (action !== "remove") expect(result.some(c => c.label === "Updated")).toBe(true);
});
