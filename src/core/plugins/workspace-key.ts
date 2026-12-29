import { createHash } from "node:crypto";
import { realpathSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { isRepositoryId, readStoredRepositoryId } from "../repo-identity.js";
import { databaseFile } from "../run-attachment.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { pluginDirectory } from "./inventory.js";
import { pluginPaths } from "./paths.js";

export function assertWorkspaceKey(key: string): void {
  if (key.startsWith("repo-") && isRepositoryId(key.slice(5))) return;
  if (/^slug-[a-z0-9]+(-[a-z0-9]+)*$/.test(key) && key.length <= 82) return;
  throw new StapleError("validation", "Check the workspace slug and repository identity.");
}

// A name is not an identity: a deleted, restored or unrelated workspace can carry the same one.
// Without a repository id, approvals and local data belong to this exact database file. A copy or
// a moved file starts without them, and the person enables the plugin again.
function fallbackKey(store: WorkspaceStore): string {
  const file = databaseFile(store.db);
  if (file === null) return "slug-" + store.slug;
  const { ino, birthtimeMs } = statSync(file);
  return "slug-" + store.slug + "-" + createHash("sha256").update(JSON.stringify([realpathSync(file), ino, birthtimeMs])).digest("hex").slice(0, 12);
}

/** Read database identity only. Never create or consult a repository manifest here. */
export function workspaceKey(store: WorkspaceStore, home?: string): string {
  const old = fallbackKey(store);
  assertWorkspaceKey(old);
  const repository = readStoredRepositoryId(store.db);
  if (repository === null) return old;
  const key = "repo-" + repository;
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
