import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BuildIdentity } from "../core/updates/compare.js";

/** Both entry points answer before resolving any workspace or machine configuration. */
declare const __STAPLE_VERSION__: string;
declare const __STAPLE_BUILD__: Required<Omit<BuildIdentity, "version">>;

export function isVersionRequest(argv: readonly string[]): boolean {
  const command = argv[0] === "--json" ? argv[1] : argv[0];
  return command === "--version" || command === "-v";
}

export function runningBuild(): BuildIdentity {
  const version = typeof __STAPLE_VERSION__ === "string" ? __STAPLE_VERSION__ : "0.0.0-dev";
  return typeof __STAPLE_BUILD__ === "undefined" ? { version, channel: "dev" } : { version, ...__STAPLE_BUILD__ };
}

/**
 * Hooks and servers can have a different argv or home from the launcher. Locate the
 * executing bundle (possibly a split chunk) and the manifest the installer added.
 */
export function isManagedBuild(): boolean {
  if (typeof __STAPLE_BUILD__ === "undefined") return false;
  const dir = dirname(fileURLToPath(import.meta.url));
  const root = basename(dir) === "chunks" ? dirname(dir) : dir;
  const versions = dirname(root);
  return basename(versions) === "versions" && basename(dirname(versions)) === "runtime"
    && existsSync(join(root, "manifest.json")) && existsSync(join(root, "staple.mjs"));
}

export async function printVersion(argv: readonly string[]): Promise<void> {
  const { version } = runningBuild();
  if (!argv.includes("--json")) {
    console.log(version);
    return;
  }

  if (typeof __STAPLE_BUILD__ !== "undefined") {
    // The launcher sets argv[1] to the selected entrypoint, including after a home move.
    const managed = /[/\\]runtime[/\\]versions[/\\][^/\\]+[/\\]staple\.mjs$/.test(process.argv[1] ?? "");
    console.log(JSON.stringify({ version, ...__STAPLE_BUILD__, installMode: managed ? "managed" : "npx" }));
  } else {
    const { WORKSPACE_LATEST_VERSION } = await import("../core/migrations/workspace/index.js");
    const { HUB_LATEST_VERSION } = await import("../core/migrations/hub/index.js");
    console.log(JSON.stringify({
      version, commit: null, channel: "dev", workspaceSchema: WORKSPACE_LATEST_VERSION,
      hubSchema: HUB_LATEST_VERSION, installMode: "source",
    }));
  }
}
