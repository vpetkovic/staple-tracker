/** An offline backup carries the workspace's data. What a person approved for a plugin stays with the workspace they approved it for. */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cursorAt, mismatch } from "../src/core/plugins/cursor.js";
import { removePluginTree } from "../src/core/plugins/inventory.js";
import { activationStatus, changeActivation, disablePlugin } from "../src/core/plugins/activation.js";
import { installPlugin } from "../src/core/plugins/install.js";
import { workspaceSession } from "../src/core/plugins/session.js";
import { putPluginState, readPluginState } from "../src/core/plugins/state.js";
import { workspaceKey } from "../src/core/plugins/workspace-key.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { exportWorkspace, restoreWorkspace } from "../src/core/workspace-backup.js";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";

const base = JSON.parse(readFileSync("examples/plugins/protocol/fixtures/manifest.json", "utf8"))[1].input;
const id: string = base.id;
const confirm = () => true;
let root: string, home: string, path: string, backup: string, identity: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "plugin-restore-"));
  home = join(root, "home");
  vi.stubEnv("STAPLE_HOME", home);
  backup = join(root, "garden.backup.db");
  const source = join(root, "source");
  mkdirSync(source);
  writeFileSync(join(source, "staple-plugin.json"), JSON.stringify(base));
  writeFileSync(join(source, "main.mjs"), "");
  await installPlugin(source, { home, confirm });
  const { store, dbPath } = initWorkspace({ dir: join(root, "garden") });
  path = dbPath;
  try {
    identity = readStoredRepositoryId(store.db)!;
    store.createIssue({ title: "Plant herbs" });
    await changeActivation(id, { home, store, action: "enable", grantRequested: true, confirm });
    await putPluginState(id, workspaceKey(store, home), 0, "private notes", home);
  } finally { store.db.close(); }
  exportWorkspace(backup, { db: path });
});
afterEach(() => { vi.unstubAllEnvs(); removePluginTree(root); });

it("starts a workspace restored under a new identity with no approval, grant or plugin data", async () => {
  const { path: restored } = restoreWorkspace(backup, { into: join(root, "orchard"), yes: true });
  const { store } = openWorkspace(restored);
  try {
    expect(readStoredRepositoryId(store.db)).not.toBe(identity);
    expect(store.listIssues().map(issue => issue.title)).toContain("Plant herbs");
    expect(activationStatus(id, store, home)).toMatchObject({ state: "not enabled" });
    expect(() => workspaceSession(id, store, { home })).toThrow("staple plugins enable " + id + " --ws " + store.slug);
    expect(readPluginState(id, workspaceKey(store, home), home)).toEqual({ revision: 0, value: null });
  } finally { store.db.close(); }
  const { store: original } = openWorkspace(path);
  try { expect(activationStatus(id, original, home).state).toBe("enabled"); } finally { original.db.close(); }
});

it("keeps the approval and local data of a workspace restored in place", () => {
  restoreWorkspace(backup, { db: path, yes: true });
  const { store } = openWorkspace(path);
  try {
    expect(readStoredRepositoryId(store.db)).toBe(identity);
    expect(activationStatus(id, store, home)).toMatchObject({ state: "enabled", activation: { grants: base.capabilities.map((c: { name: string }) => c.name) } });
    expect(readPluginState(id, workspaceKey(store, home), home).value).toBe("private notes");
  } finally { store.db.close(); }
});

it("stops a watcher whose position lies in history the restore took away, even after new events pass it", () => {
  const { store: before } = openWorkspace(path);
  for (const title of ["Water herbs", "Pick basil"]) before.createIssue({ title });
  const position = cursorAt(before);
  before.db.close();
  restoreWorkspace(backup, { db: path, yes: true });
  const { store } = openWorkspace(path);
  try {
    expect(mismatch(store, position)).toBe("The event sequence is behind the saved cursor.");
    for (let n = 0; cursorAt(store).seq <= position.seq; n++) store.createIssue({ title: "Something else " + n });
    expect(mismatch(store, position)).toBe("The event key at the saved cursor changed.");
    expect(mismatch(store, cursorAt(store))).toBeUndefined();
  } finally { store.db.close(); }
});

it("isolates grants, commands, state and revocation from a clone with the very same committed identity", async () => {
  const dir = join(root, "other");
  mkdirSync(join(dir, ".staple"), { recursive: true });
  copyFileSync(join(root, "garden", ".staple", "repository.json"), join(dir, ".staple", "repository.json"));
  const { store: clone } = initWorkspace({ dir, slug: "other" });
  const { store: original } = openWorkspace(path);
  try {
    expect(readStoredRepositoryId(clone.db)).toBe(identity);
    expect(activationStatus(id, clone, home).state).toBe("not enabled");
    expect(() => workspaceSession(id, clone, { home })).toThrow(/not enabled/);
    expect(readPluginState(id, workspaceKey(clone, home), home).revision).toBe(0);
    await changeActivation(id, { home, store: clone, action: "enable", noGrants: true, confirm });
    await disablePlugin(id, clone, home);
    expect(workspaceSession(id, original, { home }).grants).toEqual(base.capabilities.map((c: { name: string }) => c.name));
  } finally { original.db.close(); clone.db.close(); }
});

it("requires approval again after moving the database or replacing it at the same path", () => {
  const moved = join(root, "moved.db");
  renameSync(path, moved);
  copyFileSync(moved, path);
  for (const file of [moved, path]) {
    const { store } = openWorkspace(file);
    try {
      expect(readStoredRepositoryId(store.db)).toBe(identity);
      expect(activationStatus(id, store, home).state).toBe("not enabled");
      expect(readPluginState(id, workspaceKey(store, home), home).revision).toBe(0);
    } finally { store.db.close(); }
  }
});
