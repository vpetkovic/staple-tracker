/**
 * Classifies `src/ui/` unit test files that are pure and stateless so Vitest can run them
 * in a shared-module-graph `threads` project (`isolate: false`) instead of booting an
 * isolated worker/module graph for each of ~280 tiny render/model test files.
 *
 * Conservative by design: any file that mocks modules, stubs env or globals, uses fake
 * timers, spies, mutates module-level registries/stores, touches `process.env`, opens a
 * database or server, spawns subprocesses, or belongs to the browser/package lane stays in
 * the default isolated `forks` project.
 *
 * Because `vitest.config.ts` uses the exact same list for `ui-pure.include` and
 * `default.exclude`, the partition is disjoint and exhaustive with zero manual list to
 * keep in sync.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isBrowserOrPackageFile } from "./shard-sequencer.js";

const TEST_FILE_RE = /\.test\.[tj]sx?$/;

/** Matches relative or aliased imports of another test file (e.g. `from "./foo.test"`). */
const CROSS_TEST_IMPORT_RE = /\bfrom\s+["']([^"']*\.test(?:\.[tj]sx?)?)["']/g;

/**
 * Any construct that mutates process/module/global state or touches I/O beyond static
 * fixture reads disqualifies a UI test from running without per-file isolation.
 */
const STATEFUL_UI_TEST_RE =
  /\b(?:vi\.(?:mock|doMock|unmock|hoisted|resetModules|importActual|importMock|stubEnv|stubGlobal|unstubAllEnvs|unstubAllGlobals|useFakeTimers|setSystemTime|spyOn)|process\.(?:env|chdir|exit)|setClock|openDb|openWorkspace|initWorkspace|openSqlite|Hub\.|spawnSync|spawnAsync|child_process|createServer|startUiServer|globalThis|registerFlowBlock|registerViewGate|registerViewPreloaders|publishWorkspaceSettings|resetWorkspaceSettings|resetRecordPageForTests|setShowVoided|markInboxCleared|markInboxUnread|keepCheckedRows|forgetCheckedRows|publishWorkspaceInventory|setPendingRequests)\b|@vitest-environment|\bglobals\.(?:window|document|localStorage|sessionStorage|location|fetch|navigator)\b/;

export function isPureUiTestFile(filePath: string): boolean {
  if (isBrowserOrPackageFile(filePath)) return false;
  try {
    return !STATEFUL_UI_TEST_RE.test(readFileSync(filePath, "utf8"));
  } catch {
    return false;
  }
}

function walkUiTestFiles(dir: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      walkUiTestFiles(full, out);
    } else if (TEST_FILE_RE.test(entry.name)) {
      out.push(full);
    }
  }
}

function stripTestExtension(filePath: string): string {
  return filePath.replace(/\.[tj]sx?$/, "");
}

/**
 * Under `isolate: false`, if test file A imports test file B, Vitest evaluates B during
 * A's collection and caches it — causing B to register zero tests when collected next.
 * Keep both ends of any cross-test import in the isolated project.
 */
function findCrossTestImportFiles(repoRoot: string, candidates: readonly string[]): Set<string> {
  const byStem = new Map<string, string>();
  for (const filePath of candidates) byStem.set(stripTestExtension(filePath), filePath);

  const uiSrcRoot = join(repoRoot, "src", "ui", "app", "src");
  const excluded = new Set<string>();
  for (const filePath of candidates) {
    let source: string;
    try {
      source = readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    for (const match of source.matchAll(CROSS_TEST_IMPORT_RE)) {
      const spec = match[1];
      if (!spec) continue;
      excluded.add(filePath);
      const target = spec.startsWith("@/")
        ? resolve(uiSrcRoot, spec.slice(2))
        : resolve(dirname(filePath), spec);
      const resolved = byStem.get(stripTestExtension(target));
      if (resolved) excluded.add(resolved);
    }
  }
  return excluded;
}

/**
 * Returns repo-relative POSIX paths (e.g. `src/ui/app/src/...`) for every verified pure
 * stateless UI unit test file.
 */
export function collectPureUiTestFiles(repoRoot: string): string[] {
  const candidates: string[] = [];
  walkUiTestFiles(join(repoRoot, "src", "ui"), candidates);
  const crossTest = findCrossTestImportFiles(repoRoot, candidates);
  return candidates
    .filter((filePath) => !crossTest.has(filePath) && isPureUiTestFile(filePath))
    .map((filePath) => relative(repoRoot, filePath).split(sep).join("/"))
    .sort();
}
