import { join } from "node:path";
import { expect, it } from "vitest";
import { pluginPaths } from "../src/core/plugins/paths.js";

it("resolves every store under the selected machine home without creating files", () => {
  const paths = pluginPaths("/example/home");
  const root = join("/example/home", "plugins");
  expect(pluginPaths().root).toBe(join(process.env.STAPLE_HOME!, "plugins"));
  for (const key of ["installed", "artifacts", "staging", "connections", "state", "cursors", "snapshots", "locks", "logs"] as const)
    expect(paths[key]).toBe(join(root, key));
  expect(paths.machine).toBe(join(root, "activation", "machine"));
  expect(paths.workspaces).toBe(join(root, "activation", "workspaces"));
});
