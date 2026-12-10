/**
 * Resolve prebuilt single-file bundles produced by `test/setup/test-bundles.ts` in globalSetup.
 * Falls back to `tsx` when a test is invoked outside Vitest's globalSetup.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TSX_CLI = join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs");
const TSX_LOADER = join(REPO_ROOT, "node_modules/tsx/dist/loader.mjs");
const CLI_ENTRY = join(REPO_ROOT, "src/cli.ts");
const MCP_ENTRY = join(REPO_ROOT, "src/mcp.ts");
const MIGRATE_CHILD = join(REPO_ROOT, "test/fixtures/migrate-child.ts");
const PACKAGE_ENTRY = join(REPO_ROOT, "src/package/staple.ts");

function existing(envKey: string): string | null {
  const value = process.env[envKey];
  return value && existsSync(value) ? value : null;
}

export function cliNodeArgs(args: readonly string[]): string[] {
  const bundle = existing("STAPLE_TEST_CLI_BUNDLE");
  return bundle ? [bundle, ...args] : [TSX_CLI, CLI_ENTRY, ...args];
}

export function mcpNodeArgs(args: readonly string[] = []): string[] {
  const bundle = existing("STAPLE_TEST_MCP_BUNDLE");
  return bundle ? [bundle, ...args] : [TSX_CLI, MCP_ENTRY, ...args];
}

export function migrateChildNodeArgs(args: readonly string[]): string[] {
  const bundle = existing("STAPLE_TEST_MIGRATE_BUNDLE");
  return bundle ? [bundle, ...args] : ["--import", TSX_LOADER, MIGRATE_CHILD, ...args];
}

export function packageEntryNodeArgs(args: readonly string[]): string[] {
  const bundle = existing("STAPLE_TEST_PACKAGE_ENTRY_BUNDLE");
  return bundle ? [bundle, ...args] : [TSX_CLI, PACKAGE_ENTRY, ...args];
}

/**
 * Node args for a long-lived or directly-signalled CLI process (with optional extra node flags
 * like `--import` preloads placed before the entry point).
 */
export function directCliNodeArgs(args: readonly string[], nodeArgs: readonly string[] = []): string[] {
  const bundle = existing("STAPLE_TEST_CLI_BUNDLE");
  return bundle ? [...nodeArgs, bundle, ...args] : ["--import", TSX_LOADER, ...nodeArgs, CLI_ENTRY, ...args];
}

/** Map a known source entry path (`CLI_ENTRY` / `MCP_ENTRY`) to its prebuilt bundle if present. */
export function entryNodeArgs(entry: string, args: readonly string[]): string[] {
  if (entry === CLI_ENTRY) return cliNodeArgs(args);
  if (entry === MCP_ENTRY) return mcpNodeArgs(args);
  return [TSX_CLI, entry, ...args];
}
