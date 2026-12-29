import { renameSync } from "node:fs";
import { join } from "node:path";
import { isRepositoryId, readStoredRepositoryId } from "../repo-identity.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { pluginDirectory } from "./inventory.js";
import { pluginPaths } from "./paths.js";

export function assertWorkspaceKey(key: string): void {
  if (key.startsWith("repo-") && isRepositoryId(key.slice(5))) return;
  if (/^slug-[a-z0-9]+(-[a-z0-9]+)*$/.test(key) && key.length <= 69) return;
  throw new StapleError("validation", "Check the workspace slug and repository identity.");
}

/** Read database identity only. Never create or consult a repository manifest here. */
export function workspaceKey(store: WorkspaceStore, home?: string): string {
  const old = "slug-" + store.slug;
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
