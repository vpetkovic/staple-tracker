/**
 * Thin test CLI entrypoint bundled by `test/setup/test-bundles.ts`.
 *
 * Mirrors `src/package/staple.ts`'s fast paths (`--version`, `help`, `__auto-sync`) so
 * fast invocations never parse or evaluate the full `src/cli.ts` graph, while keeping
 * `__STAPLE_VERSION__` undefined so source-mode tests still observe `0.0.0-dev` and
 * `installMode: "source"`.
 */
import "../../src/quiet-sqlite-warning.js";
import "../../src/require-node.js";

import { isVersionRequest, printVersion } from "../../src/package/version.js";

const argv = process.argv.slice(2);
const command = argv[0];

if (isVersionRequest(argv)) {
  await printVersion(argv);
} else if (command === "help" || command === "--help" || command === "-h") {
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED") throw error;
  });
  const { HELP } = await import("../../src/cli-help.js");
  console.log(HELP);
} else if (command === "__auto-sync") {
  const { runAutoSyncWorker } = await import("../../src/core/cloud/auto-trigger-worker.js");
  await runAutoSyncWorker(argv.slice(1));
} else {
  await import("../../src/cli.js");
}
