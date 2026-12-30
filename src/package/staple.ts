#!/usr/bin/env node
/**
 * The published `staple` executable.
 *
 * STA-24's plan pins one npm package (`staple-cli`) exposing one binary (`staple`),
 * and requires that binary to serve both surfaces: the human CLI and the MCP stdio
 * server. In the repository those are two files with two top-level entrypoints —
 * src/cli.ts calls main() as it loads, src/mcp.ts awaits server.connect() as it loads
 * — so neither can be statically imported without running.
 *
 * Hence the dynamic imports below. esbuild splits them into lazy chunks under
 * chunks/ beside staple.mjs so only the dispatched surface is read and evaluated.
 *
 * This file is the only place the two surfaces are chosen between. It deliberately does
 * not parse anything else: every other flag belongs to the surface it is dispatched to.
 */

// Opt into Node's V8 compile cache before loading any surface chunks.
import "./compile-cache.js";
// First after compile cache, so node:sqlite's ExperimentalWarning never reaches stderr.
import "../quiet-sqlite-warning.js";
import "../require-node.js";

import { isVersionRequest, printVersion } from "./version.js";

const argv = process.argv.slice(2);
const command = argv[0];

if (isVersionRequest(argv)) {
  await printVersion(argv);
} else if (command === "help" || command === "--help" || command === "-h") {
  // Handle top-level help directly without evaluating the full CLI chunk graph.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED") throw error;
  });
  const { HELP } = await import("../cli-help.js");
  console.log(HELP);
} else if (command === "__auto-sync") {
  // Detached background cloud auto-sync worker spawned by `spawnCommandTrigger`.
  const { runAutoSyncWorker } = await import("../core/cloud/auto-trigger-worker.js");
  await runAutoSyncWorker(argv.slice(1));
} else if (command === "mcp") {
  // argv is passed through untouched: the MCP server reads its configuration from the
  // environment (STAPLE_DB, STAPLE_WS, STAPLE_AGENT), never from positional arguments.
  await import("../mcp.js");
} else {
  await import("../cli.js");
}
