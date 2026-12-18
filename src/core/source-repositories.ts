import { execFile } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { stapleHome } from "../config/home.js";
import { withHub } from "./hub-read.js";
import { commonDirectory } from "./main-line-guard.js";
import { LEGACY_WORKSPACE_DIRNAME, WORKSPACE_DIRNAME } from "./path-migration.js";
import { repositoryName } from "./sources.js";
import { readRegistered } from "./workspace-tickets.js";

// Read only local remote names on demand for the picker. Do not run Git on
// the pickup path, follow config includes, or send raw remote URLs to the UI.
export async function sourceRepositories() {
  const configs = withHub(stapleHome(), [] as string[], hub => {
    const rows = hub.prepare("SELECT DISTINCT repository_id AS id FROM workspaces WHERE repository_id IS NOT NULL").all();
    return rows.flatMap(row => {
      const config = readRegistered(hub, "repository_id", String(row.id), (_, ws) => {
        const folder = dirname(ws.path);
        if (![WORKSPACE_DIRNAME, LEGACY_WORKSPACE_DIRNAME].includes(basename(folder))) return null;
        const common = commonDirectory(dirname(folder));
        return common ? join(common, "config") : null;
      });
      return config ? [config] : [];
    });
  });
  const names = new Set<string>();
  for (const config of configs) {
    try {
      const { stdout } = await promisify(execFile)("git", ["config", "--no-includes", "--file", config, "-z",
        "--get-regexp", "^remote\\..*\\.url$"], { timeout: 1500, maxBuffer: 65536 });
      for (const entry of stdout.split("\0")) {
        // Git treats an unqualified host/path as a relative checkout, even when the folder contains dots.
        const remote = entry.slice(entry.indexOf("\n") + 1);
        if (!/^(?:(?:https?|ssh|git):\/\/|git@[^:/]+:)/i.test(remote)) continue;
        const name = repositoryName(remote);
        if (name) names.add(name);
      }
    } catch { /* No remote, or an unreadable checkout. Manual entry still works. */ }
  }
  return [...names].sort();
}
