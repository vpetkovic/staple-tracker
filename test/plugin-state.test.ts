import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { readStoredRepositoryId, writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { pluginPaths } from "../src/core/plugins/paths.js";
import { readPluginState, putPluginState } from "../src/core/plugins/state.js";
import { workspaceKey } from "../src/core/plugins/workspace-key.js";

let home: string;
const id = "demo.tools";
const key = "slug-demo-0123456789ab";
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "state-")); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("adopts slug activation, state and cursors by rename only after a stored identity exists", () => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  try {
    const store = new WorkspaceStore(db, "demo", "DEMO");
    const key = workspaceKey(store, home);
    expect(key).toMatch(/^slug-demo-[0-9a-f]{12}$/);
    expect(readStoredRepositoryId(db)).toBeNull();
    expect(existsSync(pluginPaths(home).root)).toBe(false);
    const paths = pluginPaths(home);
    const roots = [paths.workspaces, paths.cursors, paths.state];
    for (const root of roots) {
      mkdirSync(join(root, key), { recursive: true });
      writeFileSync(join(root, key, "sample"), "local");
    }
    const repo = randomUUID();
    writeStoredRepositoryId(db, repo);
    const adopted = "repo-" + repo + key.slice(-13);
    for (let i = 0; i < 2; i++) expect(workspaceKey(store, home)).toBe(adopted);
    for (const root of roots) {
      expect(existsSync(join(root, key))).toBe(false);
      expect(readFileSync(join(root, adopted, "sample"), "utf8")).toBe("local");
    }
    writeStoredRepositoryId(db, "../../elsewhere");
    expect(() => workspaceKey(store, home)).toThrow();
  } finally { db.close(); }
});
it("never hands one workspace's approvals or state to another with the same name", () => {
  const paths = pluginPaths(home);
  const open = (dir: string) => {
    mkdirSync(join(home, dir));
    const db = openDb(join(home, dir, "staple.db"));
    migrateWorkspace(db);
    return new WorkspaceStore(db, "demo", "DEMO");
  };
  const first = open("first"), second = open("second");
  try {
    const held = workspaceKey(first, home);
    for (const root of [paths.workspaces, paths.state]) {
      mkdirSync(join(root, held), { recursive: true });
      writeFileSync(join(root, held, "sample"), "local");
    }
    expect(workspaceKey(first, home)).toBe(held);
    expect(workspaceKey(second, home)).not.toBe(held);
    writeStoredRepositoryId(second.db, randomUUID());
    const other = workspaceKey(second, home);
    for (const root of [paths.workspaces, paths.state]) {
      expect(existsSync(join(root, other))).toBe(false);
      expect(existsSync(join(root, held, "sample"))).toBe(true);
    }
    writeStoredRepositoryId(first.db, randomUUID());
    expect(existsSync(join(paths.workspaces, workspaceKey(first, home), "sample"))).toBe(true);
  } finally { first.db.close(); second.db.close(); }
});
it("bounds private state by serialized bytes and refuses stale or unsafe writes", async () => {
  expect(readPluginState(id, key, home)).toEqual({ revision: 0, value: null });
  const value = "x".repeat(1024 * 1024 - 2);
  expect(await putPluginState(id, key, 0, value, home)).toEqual({ revision: 1 });
  expect(readPluginState(id, key, home).value === value).toBe(true);
  const file = join(pluginPaths(home).state, key, id + ".json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  await expect(putPluginState(id, key, 1, value + "x", home)).rejects.toMatchObject({ code: "payload_too_large" });
  await expect(putPluginState(id, key, 0, null, home)).rejects.toMatchObject({ code: "revision_conflict" });
  await expect(putPluginState(id, "../escape", 0, null, home)).rejects.toThrow();
  await expect(putPluginState(id, key, 1, "blocked", home, () => false)).rejects.toThrow();
  expect(readPluginState(id, key, home).revision).toBe(1);
  rmSync(file);
  symlinkSync(join(home, "other"), file);
  await expect(putPluginState(id, key, 0, null, home)).rejects.toThrow();
  expect(existsSync(join(home, "other"))).toBe(false);
});
it("recovers a killed state writer and preserves every concurrent process increment", async () => {
  const worker = (kill: boolean) => ["--import", "tsx", "--input-type=module", "-e", [
    'import { readPluginState, putPluginState } from "./src/core/plugins/state.ts";',
    'const home = process.argv[1];',
    'for (let i = 0; i < 10;) {',
    'const { revision, value } = readPluginState("demo.tools", "slug-demo-0123456789ab", home);',
    'try { await putPluginState("demo.tools", "slug-demo-0123456789ab", revision, (value ?? 0) + 1, home, () => ' +
      (kill ? 'process.kill(process.pid, "SIGKILL")' : 'true') + '); i++; }',
    'catch (e) { if (e.code !== "revision_conflict") throw e; }',
    '}',
  ].join("\n"), home];
  expect(spawnSync(process.execPath, worker(true), { timeout: 8000 }).signal).toBe("SIGKILL");
  await Promise.all(Array.from({ length: 4 }, () => promisify(execFile)(process.execPath, worker(false), { timeout: 12000 })));
  expect(readPluginState(id, key, home)).toEqual({ revision: 40, value: 40 });
}, 20000);
