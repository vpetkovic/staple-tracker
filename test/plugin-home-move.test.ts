import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { moveHome } from "../src/config/move.js";
import { openDb } from "../src/core/db.js";
import { activationStatus, changeActivation } from "../src/core/plugins/activation.js";
import { installPlugin } from "../src/core/plugins/install.js";
import { readPluginRecord, removePluginTree } from "../src/core/plugins/inventory.js";
import { pluginPaths } from "../src/core/plugins/paths.js";
import { rollbackPlugin } from "../src/core/plugins/rollback.js";
import { readSnapshot } from "../src/core/plugins/snapshot.js";
import { putPluginState, readPluginState } from "../src/core/plugins/state.js";
import { updatePlugin } from "../src/core/plugins/update.js";
import { workspaceKey } from "../src/core/plugins/workspace-key.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { verifyPluginHomeMove } from "../src/install/plugin-home-move.js";

const base = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/manifest.json", "utf8"))[0].input;
const id = base.id;
const confirm = () => true;
let root: string, from: string, to: string, locatorPath: string, source: string;
function release(version: string) {
  writeFileSync(join(source, "staple-plugin.json"), JSON.stringify({ ...base, version }));
}
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "plugin-move-"));
  from = join(root, "old");
  to = join(root, "new");
  locatorPath = join(root, "locator.json");
  source = join(root, "program");
  mkdirSync(source);
  mkdirSync(join(from, "workspaces"), { recursive: true });
  release("1.0.0");
  writeFileSync(join(source, "main.mjs"), `
    import { createInterface } from "node:readline";
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      console.log(JSON.stringify({ jsonrpc: "2.0", id, result: method === "initialize" ? { version: "1.0" } : null }));
      if (method === "shutdown") break;
    }`);
  await installPlugin(source, { home: from, confirm });
});
afterEach(() => removePluginTree(root));

function open(path: string) {
  const db = openDb(path);
  migrateWorkspace(db);
  return new WorkspaceStore(db, "same", "SAME");
}
async function approve(path: string, repo: boolean) {
  const store = open(path);
  try {
    if (repo) writeStoredRepositoryId(store.db, "cc4a52a6-8307-43fe-b20c-6c3ab0a2f6f1");
    await changeActivation(id, { store, home: from, action: "enable", grantRequested: true, confirm });
    const key = workspaceKey(store, from);
    await putPluginState(id, key, 0, key, from);
    const dir = join(pluginPaths(from).cursors, key, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "notify.json"), "unchanged");
    return key;
  } finally { store.db.close(); }
}

it("rekeys only databases in the moved home, including snapshots, without approving a manual copy", async () => {
  const repo = join("workspaces", "same.db");
  const slug = join("workspaces", "legacy.db");
  const outside = join(root, "outside.db");
  const a = await approve(join(from, repo), true);
  const b = await approve(join(from, slug), false);
  const c = await approve(outside, true);
  release("2.0.0");
  await updatePlugin(id, { home: from, confirm });
  await putPluginState(id, a, 1, "later", from);
  const original = readPluginRecord(pluginPaths(from), id);
  copyFileSync(join(from, repo), join(from, "copy.db"));
  moveHome({ from, to, locatorPath });
  const paths = pluginPaths(to);
  const moved = readPluginRecord(paths, id);
  expect(moved.snapshot).not.toEqual(original.snapshot);
  expect(readPluginRecord(pluginPaths(from), id)).toEqual(original);
  expect(readPluginState(id, a, from).value).toBe("later");
  for (const version of [moved.active, moved.previous!]) {
    const dir = join(paths.artifacts, id, version.digest);
    expect(statSync(dir).mode & 0o777).toBe(0o500);
    expect(statSync(join(dir, "main.mjs")).mode & 0o777).toBe(0o400);
  }
  const files = readSnapshot(paths, id, moved.previous!.digest, moved.snapshot!);
  const copy = open(join(to, "copy.db"));
  try { expect(activationStatus(id, copy, to).state).toBe("not enabled"); }
  finally { copy.db.close(); }
  for (const afterRollback of [false, true]) {
    if (afterRollback) await rollbackPlugin(id, { home: to, confirm });
    for (const [path, prior] of [[join(to, repo), a], [join(to, slug), b], [outside, c]] as const) {
      const store = open(path);
      try {
        const key = workspaceKey(store, to);
        expect(key === prior).toBe(path === outside);
        expect(key.slice(0, -13)).toBe(prior.slice(0, -13));
        expect(activationStatus(id, store, to).state).toBe("enabled");
        expect(readPluginState(id, key, to).value).toBe(!afterRollback && prior === a ? "later" : prior);
        expect(files.filter(f => f.key === key).map(f => f.kind)).toEqual(["activation", "state"]);
        expect(readFileSync(join(paths.cursors, key, id, "notify.json"), "utf8")).toBe("unchanged");
        if (prior !== key) expect(existsSync(join(paths.workspaces, prior))).toBe(false);
      } finally { store.db.close(); }
    }
  }
});

it("refuses a changed byte in an opaque file when verifying a copy", () => {
  const opaque = join("plugins", "unknown");
  writeFileSync(join(from, opaque), "abc");
  cpSync(from, to, { recursive: true });
  writeFileSync(join(to, opaque), "abd");
  expect(() => verifyPluginHomeMove(from, to)).toThrow(/plugin/i);
});

it("keeps an interrupted switch recoverable after the home moves", async () => {
  const relative = join("workspaces", "same.db");
  const key = await approve(join(from, relative), true);
  release("2.0.0");
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { updatePlugin } from "./src/core/plugins/update.ts";
    await updatePlugin(process.argv[2], { home: process.argv[1], confirm: () => true, onStep: step => {
      if (step === "activation") process.kill(process.pid, "SIGKILL");
    } });
  `, from, id], { encoding: "utf8", timeout: 15000 });
  expect(child.signal, child.stderr).toBe("SIGKILL");
  moveHome({ from, to, locatorPath });
  const store = open(join(to, relative));
  try {
    expect(activationStatus(id, store, to).state).toBe("enabled");
    expect(readPluginState(id, workspaceKey(store, to), to).value).toBe(key);
    const pending = join("plugins", "snapshots", id, "pending.json");
    expect(existsSync(join(from, pending))).toBe(true);
    expect(existsSync(join(to, pending))).toBe(false);
  } finally { store.db.close(); }
});
