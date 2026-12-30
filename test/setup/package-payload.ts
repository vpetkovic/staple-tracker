/**
 * Vitest globalSetup: build this run's packaged payload before any test file loads.
 *
 * `package-tarball`, `install-real-package` and `install-schema-matrix` need the real
 * `staple-cli` artifact. They used to share the repository's `dist-package/`, which
 * one of them rebuilt while the others read it, and which the readers skipped on
 * when it was absent. See `test/package-payload.test.ts` for the history.
 *
 * Built here, the payload is:
 *   - complete before collection starts, because vitest finishes globalSetup before
 *     it starts a single worker;
 *   - private to the run, in a temp directory no other process writes, so a
 *     developer running `npm run build:package` alongside the suite cannot affect it;
 *   - built from this source tree, so a stale `dist-package/` cannot pass.
 *
 * Files get the path from `testPackageDir()` in `test/fixtures/package-payload.ts`.
 *
 * The UI bundle is built too if it is missing, because the payload embeds it. That
 * also used to happen mid-suite inside `package-tarball`, while the UI server suites
 * were reading `src/ui/app/dist/`. Here it finishes before they start.
 *
 * The MCP Apps views are rebuilt every run, because the payload embeds them too and they
 * take a second: the view tests then render the views as the source is now.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";
import { openSqlite } from "../../src/core/sqlite.js";
import { spawnAsync } from "../fixtures/spawn-async.js";
import { fileNeedsPackagePayload, selectedTestFiles } from "./run-scope.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

export function ensureUiBundle(root = repoRoot): void {
  // Two cold starts would both let Vite empty the shared output. Check for
  // index.html under the lock as Vite can write it before the last asset.
  const cache = join(root, ".cache");
  mkdirSync(cache, { recursive: true });
  const guard = openSqlite(join(cache, "test-ui-build.guard"));
  const timeout = 180_000;
  try {
    guard.exec(`PRAGMA busy_timeout = ${timeout}; BEGIN IMMEDIATE`);
    const index = join(root, "src", "ui", "app", "dist", "index.html");
    if (existsSync(index)) return;
    const built = spawnSync(npmCmd, ["run", "build:ui"], { cwd: root, encoding: "utf8", timeout });
    if (built.status !== 0) {
      // A waiting suite must rebuild if Vite wrote the index before failing.
      rmSync(index, { force: true });
      throw new Error(`npm run build:ui failed (exit ${built.status}):\n${built.stderr}`);
    }
  } finally {
    guard.close();
  }
}

export async function ensureUiBundleAsync(root = repoRoot): Promise<void> {
  const cache = join(root, ".cache");
  mkdirSync(cache, { recursive: true });
  const guard = openSqlite(join(cache, "test-ui-build.guard"));
  const timeout = 180_000;
  try {
    guard.exec(`PRAGMA busy_timeout = ${timeout}; BEGIN IMMEDIATE`);
    const index = join(root, "src", "ui", "app", "dist", "index.html");
    if (existsSync(index)) return;
    const built = await spawnAsync(npmCmd, ["run", "build:ui"], { cwd: root, encoding: "utf8", timeout });
    if (built.status !== 0) {
      rmSync(index, { force: true });
      throw new Error(`npm run build:ui failed (exit ${built.status}):\n${built.stderr}`);
    }
  } finally {
    guard.close();
  }
}

/** Every run's payload lives in `<tmpdir>/staple-test-package-<vitest pid>-<random>`. */
export const PAYLOAD_PREFIX = "staple-test-package-";

export default async function setup(project: TestProject): Promise<() => void> {
  if (process.env.STAPLE_TEST_SKIP_PACKAGE_PAYLOAD === "1") {
    return () => {};
  }
  const selected = await selectedTestFiles(project);
  if (selected !== null && !selected.some(fileNeedsPackagePayload)) {
    return () => {};
  }
  const [{ buildPackage, removeStaleScratch }, { buildViews }] = await Promise.all([
    import("../../scripts/build-package.js"),
    import("../../scripts/build-views.js"),
  ]);
  // UI and MCP views have disjoint inputs and outputs (matching scripts/build-package-all.mjs).
  await Promise.all([ensureUiBundleAsync(), buildViews()]);
  // A run stopped by Ctrl-C (or killed) never reaches its teardown, and its
  // payload stays in the temp directory. Remove the ones whose run is gone; a
  // run that is still going, in this checkout or another, keeps its own.
  removeStaleScratch(tmpdir(), PAYLOAD_PREFIX);
  const root = realpathSync(mkdtempSync(join(tmpdir(), `${PAYLOAD_PREFIX}${process.pid}-`)));
  const { outDir } = await buildPackage({ outDir: join(root, "dist-package") });
  project.provide("stapleTestPackage", outDir);

  // Watch mode: a rerun tests the source as it is now, not as it was when the
  // watcher started. buildPackage() swaps the new tree in whole.
  project.onTestsRerun(async () => {
    await Promise.all([ensureUiBundleAsync(), buildViews()]);
    await buildPackage({ outDir });
  });

  return () => rmSync(root, { recursive: true, force: true });
}
