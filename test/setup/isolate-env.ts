/**
 * Vitest setupFiles: apply the run's isolated home in every worker, before any test file
 * loads (see `test/setup/isolated-home.ts`). A worker that did not inherit the
 * environment globalSetup changed still cannot resolve the operator's real home, reach
 * the machine's launchd, open the tracker an inherited STAPLE_DB names
 * (`test/setup/scrub-env.ts`), or open any database outside the run's sandbox
 * (`STAPLE_TEST_SANDBOX`, `src/core/test-sandbox.ts`).
 */
import { delimiter, join } from "node:path";
import { inject } from "vitest";
import { scrubInheritedStapleEnv } from "./scrub-env.js";

scrubInheritedStapleEnv();

const { home, stapleHome, fakeBin, sandbox } = inject("isolatedHome");
process.env.HOME = home;
process.env.STAPLE_HOME = stapleHome;
process.env.XDG_CONFIG_HOME = join(home, ".config");
process.env.APPDATA = join(home, "AppData", "Roaming");
// The fake `launchctl` first on PATH, here and in every child: see isolated-home.ts.
if (!(process.env.PATH ?? "").split(delimiter).includes(fakeBin)) process.env.PATH = `${fakeBin}${delimiter}${process.env.PATH ?? ""}`;
process.env.STAPLE_TEST_LAUNCHCTL = join(fakeBin, "launchctl");
// No database outside the run's scratch root or the temp directory opens (src/core/test-sandbox.ts).
process.env.STAPLE_TEST_SANDBOX = sandbox;

const bundles = inject("testBundles");
if (bundles) {
  process.env.STAPLE_TEST_CLI_BUNDLE = bundles.cli;
  process.env.STAPLE_TEST_PRELOADED_CLI_BUNDLE = bundles.preloadedCli;
  process.env.STAPLE_TEST_MCP_BUNDLE = bundles.mcp;
  process.env.STAPLE_TEST_MIGRATE_BUNDLE = bundles.migrateChild;
  process.env.STAPLE_TEST_PACKAGE_ENTRY_BUNDLE = bundles.packageEntry;
  process.env.STAPLE_TEST_PRELOAD_LABS_SURFACE = bundles.preloadLabsSurface;
  process.env.STAPLE_TEST_PRELOAD_LABS_PERSON = bundles.preloadLabsPerson;
  process.env.STAPLE_TEST_PRELOAD_VERIFICATION_SETTING = bundles.preloadVerificationSetting;
  process.env.STAPLE_TEST_PRELOAD_RELATE_POST_WRITE = bundles.preloadRelatePostWrite;
  process.env.STAPLE_TEST_LABS_GATE_ENTRY = bundles.labsGateEntry;
  process.env.STAPLE_TEST_LABS_ENV_ENTRY = bundles.labsEnvEntry;
  process.env.STAPLE_TEST_CHECKOUT_WORKER = bundles.checkoutWorker;
  process.env.STAPLE_TEST_ENQUEUE_WORKER = bundles.enqueueWorker;
  process.env.STAPLE_TEST_MIGRATE_WORKER = bundles.migrateWorker;
  process.env.STAPLE_TEST_WAL_HOLD_WORKER = bundles.walHoldWorker;
  process.env.STAPLE_TEST_THREAD_SELECTIONS_CHILD = bundles.threadSelectionsChild;
  process.env.STAPLE_TEST_PLUGIN_LIFECYCLE_WORKER = bundles.pluginLifecycleWorker;
  if (bundles.chromiumAvailable !== undefined) {
    process.env.STAPLE_TEST_CHROMIUM_AVAILABLE = bundles.chromiumAvailable ? "1" : "0";
  } else {
    delete process.env.STAPLE_TEST_CHROMIUM_AVAILABLE;
  }
  if (!process.env.NODE_COMPILE_CACHE) process.env.NODE_COMPILE_CACHE = bundles.compileCache;
}
