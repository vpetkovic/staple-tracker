import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removePluginTree } from "../src/core/plugins/inventory.js";
import { applyToDatabase } from "../src/core/cloud/apply.js";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { activationStatus, changeActivation, disablePlugin } from "../src/core/plugins/activation.js";
import { installPlugin, withInventoryLock } from "../src/core/plugins/install.js";
import { pluginPaths } from "../src/core/plugins/paths.js";
import { workspaceKey } from "../src/core/plugins/workspace-key.js";
import { PluginPool } from "../src/core/plugins/pool.js";
import { machineSession, workspaceSession } from "../src/core/plugins/session.js";

let home: string, src: string, file: string, marker: string, store: WorkspaceStore, pool: PluginPool;
const base = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/manifest.json", "utf8"))[1].input;
const id = base.id;
const confirm = () => true;
const enable = () => changeActivation(id, { home, store, action: "enable", grantRequested: true, confirm });
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "consent-"));
  src = join(home, "repo");
  mkdirSync(src);
  marker = join(home, "executed");
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "demo", "DEMO");
  file = join(pluginPaths(home).workspaces, workspaceKey(store, home), id + ".json");
  pool = new PluginPool({ home });
  const manifest = { ...base,
    config: [{ key: "credential", type: "envVar", label: "Variable" }],
    capabilities: [{ name: "comment.add", reason: "Post receipt." }, ...base.capabilities],
  };
  writeFileSync(join(src, "staple-plugin.json"), JSON.stringify(manifest));
  writeFileSync(join(src, "main.mjs"), [
    'import {createInterface} from "node:readline";',
    'import {writeFileSync} from "node:fs";',
    'writeFileSync(' + JSON.stringify(marker) + ', "ran");',
    'const send = msg => console.log(JSON.stringify({jsonrpc:"2.0", ...msg}));',
    'let call;',
    'createInterface({input:process.stdin}).on("line", s => {',
    'const {id,method,params,error} = JSON.parse(s);',
    'if (method === "initialize") return send({id,result:{version:"1.0"}});',
    'if (method === "shutdown") { send({id,result:null}); return process.exit(0); }',
    'if (!method) return send({id:call.id,result:call.method === "event.deliver" ? null : {output:error?.data.code ?? "written"}});',
    'call = {id,method};',
    'send({id:"nested",method:"comment.add",params:{invocationId:params.invocationId,ref:params.input?.ref ?? params.event.identifier,body:"receipt"}});',
    '});',
  ].join("\n"));
  await installPlugin(src, { home, confirm });
});
afterEach(async () => {
  await pool?.dispose();
  store.db.close();
  vi.unstubAllEnvs();
  removePluginTree(home);
});
it("does not grant authority to hostile synced settings or repository files", () => {
  const fake = { id, enabled: true, grants: ["comment.add"], config: {} };
  const repoFile = join(src, ".staple", "plugins", "activation", "workspaces", "slug-demo");
  mkdirSync(repoFile, { recursive: true });
  writeFileSync(join(repoFile, id + ".json"), JSON.stringify(fake));
  expect(applyToDatabase(store.db, { entity: "setting", entityId: "plugins.activation", verb: "create",
    actor: "peer", deviceId: "external", at: new Date().toISOString(), opId: "test", payload: { value: fake } })).toBe(true);
  expect(activationStatus(id, store, home)).toMatchObject({ state: "not enabled", command: "staple plugins enable acme.tools --ws demo" });
  expect(() => workspaceSession(id, store, { home })).toThrow("staple plugins enable acme.tools --ws demo");
  expect(() => machineSession(id, { home })).toThrow("staple plugins enable acme.tools");
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(file)).toBe(false);
});
it("separates machine and workspace consent and rechecks removal even while inventory is locked", async () => {
  await changeActivation(id, { home, action: "enable", confirm });
  const machine = machineSession(id, { home });
  expect(machine.grants).toEqual([]);
  expect(() => workspaceSession(id, store, { home })).toThrow();
  await enable();
  const session = workspaceSession(id, store, { home });
  expect(session.isActive()).toBe(true);
  expect(existsSync(marker)).toBe(false);
  await withInventoryLock(pluginPaths(home), async () => {
    await disablePlugin(id, store, home);
    expect(session.isActive()).toBe(false);
    expect(machine.isActive()).toBe(true);
  });
  await enable();
  expect(session.isActive()).toBe(false);
  const fresh = workspaceSession(id, store, { home });
  rmSync(join(pluginPaths(home).installed, id + ".json"));
  expect(fresh.isActive()).toBe(false);
  expect(machine.isActive()).toBe(false);
});
it("rejects stale consent after the prompt, including disable and artifact tampering", async () => {
  await enable();
  await expect(changeActivation(id, { home, store, action: "grants", revoke: ["comment.add"], confirm: async () => {
    await disablePlugin(id, store, home);
    return true;
  } })).rejects.toMatchObject({ code: "conflict" });
  expect(existsSync(file)).toBe(false);
  await expect(changeActivation(id, { home, store, action: "enable", noGrants: true, confirm: ({ plugin }) => {
    const file = join(pluginPaths(home).artifacts, id, plugin.active.digest, "main.mjs");
    chmodSync(file, 0o600);
    writeFileSync(file, "changed");
    return true;
  } })).rejects.toThrow();
  expect(existsSync(file)).toBe(false);
});
it("refuses undeclared grants, altered pointers and untrusted activation links", async () => {
  await expect(changeActivation(id, { home, store, action: "enable", grant: ["state.put"], confirm })).rejects.toThrow();
  await enable();
  const record = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...record, digest: "f".repeat(64) }));
  expect(activationStatus(id, store, home).state).toBe("content changed");
  expect(() => workspaceSession(id, store, { home })).toThrow(/Plugin acme.tools changed.*staple plugins enable acme.tools --ws demo/);
  writeFileSync(file, JSON.stringify({ ...record, grants: ["state.put"] }));
  expect(() => workspaceSession(id, store, { home })).toThrow();
  rmSync(file);
  const foreign = join(src, "foreign");
  writeFileSync(foreign, JSON.stringify(record));
  symlinkSync(foreign, file);
  expect(() => workspaceSession(id, store, { home })).toThrow();
  await disablePlugin(id, store, home);
  expect(existsSync(foreign)).toBe(true);
});
it("checks credentials without copying their values into activation or exposing supplied secrets", async () => {
  const value = "ghp_" + "X".repeat(40);
  vi.stubEnv("EXAMPLE_TOKEN", value);
  await changeActivation(id, { action: "enable", store, home, config: { credential: "EXAMPLE_TOKEN" }, noGrants: true, confirm });
  const before = readFileSync(file, "utf8");
  expect(before).toContain("EXAMPLE_TOKEN");
  expect(before).not.toContain(value);
  expect(workspaceSession(id, store, { home }).envNames).toEqual(["EXAMPLE_TOKEN"]);
  const ask = vi.fn(confirm);
  const error = await changeActivation(id, { action: "configure", store, home, config: { credential: value }, confirm: ask }).catch(e => e);
  expect(error.name).toBe("StapleError");
  expect(error.message + JSON.stringify(error)).not.toContain(value);
  expect(ask).not.toHaveBeenCalled();
  expect(readFileSync(file, "utf8")).toBe(before);
  vi.stubEnv("EXAMPLE_TOKEN", undefined);
  expect(activationStatus(id, store, home)).toMatchObject({ state: "needs configuration", command: "staple plugins configure acme.tools --ws demo" });
  expect(() => workspaceSession(id, store, { home })).toThrow(/Plugin acme.tools needs configuration.*EXAMPLE_TOKEN.*staple plugins configure acme.tools --ws demo/);
});
it("binds declared read access and deduplicates an event redelivery in an independent plugin", async () => {
  const ref = store.createIssue({ title: "Example" }).identifier;
  await enable();
  const session = workspaceSession(id, store, { home });
  await expect(session.runCommand(pool, "unknown", {})).rejects.toThrow();
  await expect(session.runCommand(pool, "title", {})).rejects.toThrow();
  expect(existsSync(marker)).toBe(false);
  expect(await session.runCommand(pool, "title", { ref })).toEqual({ output: "forbidden" });
  expect(store.listComments(ref)).toHaveLength(0);
  const event = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/events.json", "utf8"))[0].input;
  await session.deliverEvent(pool, "notify", event);
  await session.deliverEvent(pool, "notify", event);
  expect(store.listComments(ref)).toHaveLength(1);
  await disablePlugin(id, store, home);
  await expect(session.deliverEvent(pool, "notify", event)).rejects.toThrow();
});
it("refuses grants or configuration edits made through the wrong operation", async () => {
  await enable();
  const before = readFileSync(file, "utf8");
  await expect(changeActivation(id, { home, store, action: "configure", noGrants: true, confirm })).rejects.toThrow();
  await expect(changeActivation(id, { home, store, action: "grants", config: { credential: "HOME" }, confirm })).rejects.toThrow();
  expect(readFileSync(file, "utf8")).toEqual(before);
});
it("does not reactivate a disabled plugin from a configure prompt waiting for the inventory lock", async () => {
  await enable();
  let pending!: Promise<boolean>;
  await withInventoryLock(pluginPaths(home), async () => {
    pending = changeActivation(id, { home, store, action: "configure", config: {}, confirm });
    await disablePlugin(id, store, home);
    expect(existsSync(file)).toBe(false);
  });
  await expect(pending).rejects.toMatchObject({ code: "conflict" });
  expect(activationStatus(id, store, home).state).toBe("not enabled");
});

it("reads only the manifest for consent and verifies the full tree before starting a process", async () => {
  await enable();
  const { digest } = workspaceSession(id, store, { home });
  const program = join(pluginPaths(home).artifacts, id, digest, "main.mjs");
  chmodSync(program, 0o600);
  writeFileSync(program, "changed");
  const session = workspaceSession(id, store, { home });
  await expect(session.runCommand(pool, "title", { ref: "DEMO-4" })).rejects.toThrow(/changed/);
  expect(existsSync(marker)).toBe(false);
});
it("records subscription names and event names only at enable", async () => {
  await enable();
  const initial = JSON.parse(readFileSync(file, "utf8"));
  expect(initial.subscriptions).toEqual([{ name: "notify", events: ["task.completed"] }]);
  for (const action of ["configure", "grants"] as const) {
    await changeActivation(id, { home, store, action, confirm });
    expect(JSON.parse(readFileSync(file, "utf8")).subscriptions).toEqual(initial.subscriptions);
  }
});

it.each([undefined, [], [{ name: "other", events: ["task.completed"] }], [{ name: "notify", events: ["task.created"] }]].map(subscriptions => ({ subscriptions })))(
  "refuses delivery before launch when the approved list is %j", async ({ subscriptions }) => {
    const event = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/events.json", "utf8"))[0].input;
    await enable();
    const original = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...original, subscriptions }));
    for (const action of ["configure", "grants"] as const) {
      await changeActivation(id, { home, store, action, confirm });
      const session = workspaceSession(id, store, { home });
      await expect(session.deliverEvent(pool, "notify", event)).rejects.toMatchObject({
        code: "forbidden", message: expect.stringContaining("staple plugins enable acme.tools --ws demo"),
      });
      expect(existsSync(marker)).toBe(false);
    }
    await enable();
    await workspaceSession(id, store, { home }).deliverEvent(pool, "notify", event);
    expect(existsSync(marker)).toBe(true);
  });
