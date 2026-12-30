import { createHash, randomBytes } from "node:crypto";
import { realpathSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { isRepositoryId, readStoredRepositoryId } from "../repo-identity.js";
import { databaseFile } from "../run-attachment.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { pluginDirectory } from "./inventory.js";
import { pluginPaths } from "./paths.js";

export function assertWorkspaceKey(key: string): void {
  const identity = key.slice(0, -13);
  if (/-[0-9a-f]{12}$/.test(key)) {
    if (identity.startsWith("repo-") && isRepositoryId(identity.slice(5))) return;
    if (/^slug-[a-z0-9]+(-[a-z0-9]+)*$/.test(identity) && identity.length <= 69) return;
  }
  throw new StapleError("validation", "Check the workspace slug and repository identity.");
}

// A repository id may be committed and shared by many clones. A path alone
// would also let a replacement database inherit the previous file's approval.
export function databaseKeyHash(path: string): string {
  const real = realpathSync(path);
  const inode = statSync(real, { bigint: true }).ino.toString();
  return createHash("sha256").update(JSON.stringify([real, inode])).digest("hex").slice(0, 12);
}

const ephemeral = new WeakMap<WorkspaceStore["db"], string>();
function fileIdentity(store: WorkspaceStore): string {
  const path = databaseFile(store.db);
  if (path !== null) return databaseKeyHash(path);
  // An in-memory workspace cannot carry authority to another connection.
  let id = ephemeral.get(store.db);
  if (!id) ephemeral.set(store.db, id = randomBytes(6).toString("hex"));
  return id;
}

/** Read database identity only. Never create or consult a repository manifest here. */
export function workspaceKey(store: WorkspaceStore, home?: string): string {
  const suffix = "-" + fileIdentity(store);
  const old = "slug-" + store.slug + suffix;
  assertWorkspaceKey(old);
  const repository = readStoredRepositoryId(store.db);
  if (repository === null) return old;
  const key = "repo-" + repository + suffix;
  assertWorkspaceKey(key);
  const paths = pluginPaths(home);
  for (const root of [paths.workspaces, paths.state, paths.cursors]) {
    const from = join(root, old);
    const to = join(root, key);
    if (!pluginDirectory(paths, from) || pluginDirectory(paths, to)) continue;
    try { renameSync(from, to); }
    catch (e) { if (!pluginDirectory(paths, to)) throw e; } // Another reader adopted it.
  }
  return key;
}
