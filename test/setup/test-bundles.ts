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
  readonly mcp: string;
  readonly migrateChild: string;
  readonly packageEntry: string;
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
    const probe = await chromium.launch();
    await probe.close();
    return true;
  } catch {
    return false;
  }
}

async function buildAll(dir: string, chromiumAvailable: boolean | undefined): Promise<TestBundles> {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { version: string };
  const cli = join(dir, "cli.mjs");
  const mcp = join(dir, "mcp.mjs");
  const migrateChild = join(dir, "migrate-child.mjs");
  const packageEntry = join(dir, "package-staple.mjs");
  const compileCache = join(dir, "compile-cache");
  mkdirSync(compileCache, { recursive: true });

  const common = {
    bundle: true,
    platform: "node" as const,
    format: "esm" as const,
    target: "node22",
    packages: "external" as const,
    logLevel: "silent" as const,
    plugins: [ownMetaUrl],
  };

  await Promise.all([
    build({ ...common, entryPoints: [join(repoRoot, "src", "cli.ts")], outfile: cli }),
    build({ ...common, entryPoints: [join(repoRoot, "src", "mcp.ts")], outfile: mcp }),
    build({ ...common, entryPoints: [join(repoRoot, "test", "fixtures", "migrate-child.ts")], outfile: migrateChild }),
    build({
      ...common,
      entryPoints: [join(repoRoot, "src", "package", "staple.ts")],
      outfile: packageEntry,
      define: { __STAPLE_VERSION__: JSON.stringify(pkg.version) },
    }),
  ]);

  return { cli, mcp, migrateChild, packageEntry, compileCache, chromiumAvailable };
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
  process.env.STAPLE_TEST_MCP_BUNDLE = full.mcp;
  process.env.STAPLE_TEST_MIGRATE_BUNDLE = full.migrateChild;
  process.env.STAPLE_TEST_PACKAGE_ENTRY_BUNDLE = full.packageEntry;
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
