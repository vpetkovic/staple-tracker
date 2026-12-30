import { join } from "node:path";
import { stapleHome } from "../../config/home.js";

/** Resolve only. Reads and ordinary startup must never initialize plugin storage. */
export function pluginPaths(home = stapleHome()) {
  const root = join(home, "plugins");
  return {
    root,
    installed: join(root, "installed"),
    artifacts: join(root, "artifacts"),
    staging: join(root, "staging"),
    machine: join(root, "activation", "machine"),
    workspaces: join(root, "activation", "workspaces"),
    connections: join(root, "connections"),
    state: join(root, "state"),
    cursors: join(root, "cursors"),
    snapshots: join(root, "snapshots"),
    locks: join(root, "locks"),
    logs: join(root, "logs"),
  };
}
export type PluginPaths = ReturnType<typeof pluginPaths>;
