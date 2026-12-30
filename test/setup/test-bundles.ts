/**
 * Vitest globalSetup: bundle the CLI, MCP server, and child-process test helpers ONCE per
 * run into `.cache/test-bundles/<pid>-<ts>/`, so every subprocess-spawning test runs plain
 * `node <bundle.mjs>` instead of booting `tsx` and transpiling ~300 TypeScript files per call.
 *
 * Each module keeps its own `import.meta.url` / `dirname` / `filename`, so relative asset and
 * source lookups resolve identically to source. Only isolate-env.ts sets `NODE_COMPILE_CACHE`,
 * after the worker starts, so its children reuse bytecode. Setting it here lets replacement
 * Vitest workers recreate the cache during or after teardown.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";
import type { TestProject } from "vitest/node";
import { fileNeedsBrowserProbe, selectedTestFiles } from "./run-scope.js";

function removeStaleBundles(dir: string, prefix: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    const pid = Number(name.slice(prefix.length).split("-")[0]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      process.kill(pid, 0);
      continue; // still running
    } catch {
      rmSync(join(dir, name), { recursive: true, force: true });
    }
  }
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BUNDLES_ROOT = join(repoRoot, ".cache", "test-bundles");
const RUN_PREFIX = "run-";

export interface TestBundles {
  readonly cli: string;
  readonly preloadedCli: string;
  readonly mcp: string;
  readonly migrateChild: string;
  readonly packageEntry: string;
  readonly preloadLabsSurface: string;
  readonly preloadLabsPerson: string;
  readonly preloadVerificationSetting: string;
  readonly preloadRelatePostWrite: string;
  readonly labsGateEntry: string;
  readonly labsEnvEntry: string;
  readonly checkoutWorker: string;
  readonly enqueueWorker: string;
  readonly migrateWorker: string;
  readonly walHoldWorker: string;
  readonly threadSelectionsChild: string;
  readonly pluginLifecycleWorker: string;
  readonly compileCache: string;
  readonly chromiumAvailable: boolean | undefined;
}

declare module "vitest" {
  export interface ProvidedContext {
    testBundles: TestBundles;
  }
}

const ownMetaUrl: Plugin = {
  name: "own-import-meta-url",
  setup(on) {
    on.onLoad({ filter: /(?:\/src\/|\/test\/fixtures\/).*\.ts$/ }, (args) => {
      const url = JSON.stringify(pathToFileURL(args.path).href);
      const source = readFileSync(args.path, "utf8");
      if (!source.includes("import.meta.")) return { contents: source, loader: "ts" };
      const contents = source
        .replace(/import\.meta\.url/g, url)
        .replace(/import\.meta\.dirname/g, `new URL(".", ${url}).pathname.replace(/\\/$/, "")`)
        .replace(/import\.meta\.filename/g, `new URL(${url}).pathname`);
      return { contents, loader: "ts" };
    });
  },
};

async function probeChromiumOnce(): Promise<boolean> {
  if (process.env.STAPLE_TEST_SKIP_BROWSER_PROBE === "1") return false;
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
    const cache =
      process.platform === "darwin"
        ? join(userInfo().homedir, "Library", "Caches", "ms-playwright")
        : join(userInfo().homedir, ".cache", "ms-playwright");
    if (existsSync(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
  }
  try {
    const { chromium } = await import("playwright-core");
    // In CI the workflow installs Chromium (`--only-shell --with-deps`) before browser shards
    // start. Checking the installed binary or headless-shell stamp on disk avoids paying a
    // headless Chromium launch on every shard; if neither is found we fall back to the real
    // launch probe so Playwright layout changes never cause false negatives.
    if (process.env.CI) {
      const exe = chromium.executablePath();
      if (exe) {
        if (existsSync(exe)) return true;
        const revDir = dirname(dirname(exe));
        const shellDir = revDir.replace(/([/\\])chromium-(\d+)$/, "$1chromium_headless_shell-$2");
        if (shellDir !== revDir && existsSync(join(shellDir, "INSTALLATION_COMPLETE"))) return true;
      }
    }
    const probe = await chromium.launch();
    await probe.close();
    return true;
  } catch {
    return false;
  }
}

async function buildAll(dir: string, chromiumAvailable: boolean | undefined): Promise<TestBundles> {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { version: string };
  const cliDir = join(dir, "cli");
  const preloadedDir = join(dir, "preloaded");
  const workersDir = join(dir, "workers");
  const packageDir = join(dir, "package");
  const compileCache = join(dir, "compile-cache");
  for (const d of [cliDir, preloadedDir, workersDir, packageDir, compileCache]) {
    mkdirSync(d, { recursive: true });
  }

  const common = {
    bundle: true,
    splitting: true,
    minify: true,
    platform: "node" as const,
    format: "esm" as const,
    target: "node22",
    packages: "external" as const,
    chunkNames: "chunks/[name]-[hash]",
    outExtension: { ".js": ".mjs" },
    logLevel: "silent" as const,
    plugins: [ownMetaUrl],
  };

  // Four isolated splitting graphs built in parallel:
  //   1. `cli/`: standalone `cli.mjs` with zero extra entrypoints so standard CLI spawns
  //      avoid unnecessary cross-entry chunk fragmentation.
  //   2. `preloaded/`: `cli.mjs`, `mcp.mjs`, and `--import` registry preloads + gate/env
  //      entries in ONE splitting graph so process-local registries (`labs-registry`,
  //      `settings-registry`, `auto-triggers`) resolve to the exact same chunk instance.
  //   3. `workers/`: standalone concurrency/lifecycle worker helpers.
  //   4. `package/`: `package-staple.mjs` with `__STAPLE_VERSION__` defined so the version
  //      constant never leaks into source-mode `cli.mjs` chunks.
  await Promise.all([
    build({
      ...common,
      outdir: cliDir,
      entryPoints: {
        cli: join(repoRoot, "test", "setup", "test-cli-entry.ts"),
      },
    }),
    build({
      ...common,
      outdir: preloadedDir,
      entryPoints: {
        cli: join(repoRoot, "test", "setup", "test-cli-entry.ts"),
        mcp: join(repoRoot, "src", "mcp.ts"),
        "preload-labs-surface": join(repoRoot, "test", "fixtures", "labs-surface-flags.ts"),
        "preload-labs-person": join(repoRoot, "test", "fixtures", "labs-person-flags.ts"),
        "preload-verification-setting": join(repoRoot, "test", "fixtures", "verification-setting.ts"),
        "preload-relate-post-write": join(repoRoot, "test", "fixtures", "relate-post-write.ts"),
        "labs-gate-entry": join(repoRoot, "test", "fixtures", "labs-gate-entry.ts"),
        "labs-env-entry": join(repoRoot, "test", "fixtures", "labs-env-entry.ts"),
      },
    }),
    build({
      ...common,
      outdir: workersDir,
      entryPoints: {
        "migrate-child": join(repoRoot, "test", "fixtures", "migrate-child.ts"),
        "checkout-worker": join(repoRoot, "test", "fixtures", "queue", "checkout-worker.ts"),
        "enqueue-worker": join(repoRoot, "test", "fixtures", "queue", "enqueue-worker.ts"),
        "migrate-worker": join(repoRoot, "test", "fixtures", "schema", "migrate-worker.ts"),
        "wal-hold-worker": join(repoRoot, "test", "fixtures", "schema", "wal-hold-worker.ts"),
        "thread-selections-child": join(repoRoot, "test", "fixtures", "thread-selections-child.ts"),
        "plugin-lifecycle-worker": join(repoRoot, "test", "fixtures", "plugin-lifecycle-worker.ts"),
      },
    }),
    build({
      ...common,
      outdir: packageDir,
      entryPoints: {
        "package-staple": join(repoRoot, "src", "package", "staple.ts"),
      },
      define: { __STAPLE_VERSION__: JSON.stringify(pkg.version) },
    }),
  ]);

  return {
    cli: join(cliDir, "cli.mjs"),
    preloadedCli: join(preloadedDir, "cli.mjs"),
    mcp: join(preloadedDir, "mcp.mjs"),
    migrateChild: join(workersDir, "migrate-child.mjs"),
    packageEntry: join(packageDir, "package-staple.mjs"),
    preloadLabsSurface: join(preloadedDir, "preload-labs-surface.mjs"),
    preloadLabsPerson: join(preloadedDir, "preload-labs-person.mjs"),
    preloadVerificationSetting: join(preloadedDir, "preload-verification-setting.mjs"),
    preloadRelatePostWrite: join(preloadedDir, "preload-relate-post-write.mjs"),
    labsGateEntry: join(preloadedDir, "labs-gate-entry.mjs"),
    labsEnvEntry: join(preloadedDir, "labs-env-entry.mjs"),
    checkoutWorker: join(workersDir, "checkout-worker.mjs"),
    enqueueWorker: join(workersDir, "enqueue-worker.mjs"),
    migrateWorker: join(workersDir, "migrate-worker.mjs"),
    walHoldWorker: join(workersDir, "wal-hold-worker.mjs"),
    threadSelectionsChild: join(workersDir, "thread-selections-child.mjs"),
    pluginLifecycleWorker: join(workersDir, "plugin-lifecycle-worker.mjs"),
    compileCache,
    chromiumAvailable,
  };
}

export default async function setup(project: TestProject): Promise<() => void> {
  mkdirSync(BUNDLES_ROOT, { recursive: true });
  removeStaleBundles(BUNDLES_ROOT, RUN_PREFIX);
  const runDir = join(BUNDLES_ROOT, `${RUN_PREFIX}${process.pid}-${Date.now()}`);
  mkdirSync(runDir, { recursive: true });

  const selected = await selectedTestFiles(project);
  const shouldProbeChromium = selected === null || selected.some(fileNeedsBrowserProbe);
  const [bundles, chromiumAvailable] = await Promise.all([
    buildAll(runDir, undefined),
    shouldProbeChromium ? probeChromiumOnce() : Promise.resolve(undefined),
  ]);
  const full: TestBundles = { ...bundles, chromiumAvailable };
  process.env.STAPLE_TEST_CLI_BUNDLE = full.cli;
  process.env.STAPLE_TEST_PRELOADED_CLI_BUNDLE = full.preloadedCli;
  process.env.STAPLE_TEST_MCP_BUNDLE = full.mcp;
  process.env.STAPLE_TEST_MIGRATE_BUNDLE = full.migrateChild;
  process.env.STAPLE_TEST_PACKAGE_ENTRY_BUNDLE = full.packageEntry;
  process.env.STAPLE_TEST_PRELOAD_LABS_SURFACE = full.preloadLabsSurface;
  process.env.STAPLE_TEST_PRELOAD_LABS_PERSON = full.preloadLabsPerson;
  process.env.STAPLE_TEST_PRELOAD_VERIFICATION_SETTING = full.preloadVerificationSetting;
  process.env.STAPLE_TEST_PRELOAD_RELATE_POST_WRITE = full.preloadRelatePostWrite;
  process.env.STAPLE_TEST_LABS_GATE_ENTRY = full.labsGateEntry;
  process.env.STAPLE_TEST_LABS_ENV_ENTRY = full.labsEnvEntry;
  process.env.STAPLE_TEST_CHECKOUT_WORKER = full.checkoutWorker;
  process.env.STAPLE_TEST_ENQUEUE_WORKER = full.enqueueWorker;
  process.env.STAPLE_TEST_MIGRATE_WORKER = full.migrateWorker;
  process.env.STAPLE_TEST_WAL_HOLD_WORKER = full.walHoldWorker;
  process.env.STAPLE_TEST_THREAD_SELECTIONS_CHILD = full.threadSelectionsChild;
  process.env.STAPLE_TEST_PLUGIN_LIFECYCLE_WORKER = full.pluginLifecycleWorker;
  if (full.chromiumAvailable !== undefined) {
    process.env.STAPLE_TEST_CHROMIUM_AVAILABLE = full.chromiumAvailable ? "1" : "0";
  } else {
    delete process.env.STAPLE_TEST_CHROMIUM_AVAILABLE;
  }
  project.provide("testBundles", full);

  project.onTestsRerun(async () => {
    if (!existsSync(runDir)) mkdirSync(runDir, { recursive: true });
    await buildAll(runDir, chromiumAvailable);
  });

  return () => rmSync(runDir, { recursive: true, force: true });
}
