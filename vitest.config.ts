/**
 * The one thing vitest needed to be able to render a component: the browser app's `@` alias.
 *
 * ADDED BY V5 (STA-97). Until now there was no config here at all, and every test under
 * `src/ui/app/` carried a comment explaining that it imports relatively *because* of that.
 * Those tests still work verbatim — a relative import does not care that an alias now
 * exists — so this is purely additive.
 *
 * WHY IT WAS NEEDED. §9.2 of the row spec requires a unit test that renders a row with a
 * mocked `pullRequests` array and asserts the PR badge appears; that is the only proof the
 * slot works before any git integration exists. Rendering a real row pulls in shared
 * components (`StaleClaimBadge` and friends) that import `@/lib/…` internally, so no amount
 * of discipline in V5's own files could have avoided the alias. One four-line config buys
 * component tests for every future ticket.
 *
 * DELIBERATELY NOT HERE: a jsdom environment, a setup file, and the React plugin. Vitest's
 * esbuild transform already handles `.tsx` with the automatic runtime, and the row tests
 * render to a string via `react-dom/server` rather than to a DOM. A string is enough to
 * assert what the spec asks about — which elements exist, which are absent, what the ARIA
 * names say — and it keeps the suite dependency-free and fast.
 */
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { localWorkers, thisMachine } from "./test/setup/pool-size.js";
import { BalancedShardSequencer } from "./test/setup/shard-sequencer.js";
import { collectPureUiTestFiles } from "./test/setup/ui-pure.js";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));
const uiAlias = { "@": fileURLToPath(new URL("./src/ui/app/src", import.meta.url)) };
const pureUiFiles = collectPureUiTestFiles(repoRoot);
const rootExclude = [...configDefaults.exclude, "worker/**"];
const defaultSetupFiles = [
  "test/setup/isolate-env.ts",
  "test/setup/turn-event-loop.ts",
  "test/setup/stall-probe.ts",
];
const pureUiSetupFiles = [
  "test/setup/isolate-env.ts",
  "test/setup/stall-probe.ts",
];

export default defineConfig({
  resolve: {
    alias: uiAlias,
  },
  test: {
    /**
     * `worker/` is a SEPARATE PACKAGE with its own runner, and this suite must not
     * collect it.
     *
     * The Cloudflare Workers Vitest integration requires vitest 4.1+; this repository
     * is on vitest 3 across 173 test files. So worker/ carries its own package.json,
     * its own lockfile and its own vitest 4, and its tests import `cloudflare:test` —
     * a module that only exists inside that runner. Without this exclusion the default
     * glob collects them and they fail on an unresolvable import.
     *
     * Run them with `npm run test:worker`, which delegates into the package.
     *
     * `configDefaults.exclude` is spread rather than replaced: it carries
     * node_modules, dist and the rest, and dropping those would change what this suite
     * collects.
     */
    exclude: rootExclude,

    /**
     * Build the packaged payload once, before any file is collected, into a
     * directory private to the run (STA-250). The suites that install or pack the
     * real artifact read it through `testPackageDir()`. None of them reads the
     * repository's `dist-package/`, which is a developer's build output and can be
     * absent, stale, or mid-rebuild.
     */
    globalSetup: ["test/setup/isolated-home.ts", "test/setup/test-bundles.ts", "test/setup/package-payload.ts"],

    /**
     * Every worker runs with the run's private HOME and STAPLE_HOME, and the run fails
     * if the operator's real hub was created, migrated or written with scratch
     * workspaces (`test/setup/isolated-home.ts`). A test that forgets its own
     * STAPLE_HOME lands in the temp home instead of the live one.
     * Both scrub every inherited STAPLE_* variable first (`test/setup/scrub-env.ts`),
     * so a run started from an agent shell cannot open the tracker its STAPLE_DB names.
     * `isolate-env.ts` stays first in this list for that reason.
     *
     * Every test starts after one turn of the worker's event loop, so a file of
     * `spawnSync` tests cannot starve vitest's RPC for longer than one test
     * (`test/setup/turn-event-loop.ts`).
     *
     * `stall-probe.ts` does nothing unless STAPLE_TEST_STALL_LOG names a file; then it
     * logs every stretch in which a worker's loop did not turn, with the tests that
     * ran in it.
     */
    setupFiles: defaultSetupFiles,

    /**
     * Vitest's default is 5000ms, which is wrong for this suite.
     *
     * Many tests here drive the real CLI by spawning it, and a single `it` can spawn
     * eight processes — `cli-settings`' "adds, renames, reorders and removes" does
     * exactly that. Each spawn pays Node and tsx startup, so the budget is roughly
     * 600ms per process. That is comfortable on a developer machine (the test above
     * runs in 1.4s) and marginal on a two-core CI runner executing 175 files in
     * parallel, where it times out while the code under test is perfectly healthy.
     *
     * This is not papering over slowness. The failure it was producing is a false
     * negative: the same test passes in isolation on the same commit, and adding
     * subprocess-heavy tests elsewhere in the suite — not changing the CLI — is what
     * pushed it over. A genuine hang still fails, just at 20s instead of 5s.
     */
    testTimeout: 20_000,
    hookTimeout: 20_000,

    /**
     * Cap the worker count.
     *
     * Vitest sizes its pool from the core count, but the cost of a file here is not
     * CPU — it is the fleet of `staple` subprocesses a file spawns. Workers multiply
     * that: N workers each spawning eight processes is N x 8 Node startups competing
     * for two cores, and the tests with the tightest timing margin lose. That is a
     * false negative, and it moves: capping the timeout above fixed one test and the
     * next-most-marginal one failed in its place.
     *
     * Local runs share the machine with whatever else is on it, so they are sized from the
     * cores and memory free when they start: see `test/setup/pool-size.ts`.
     *
     * CI splits the suite into parallel shards (below), each on its own runner, so the
     * cap holds per shard and the time comes back from the shards instead.
     */
    maxWorkers: Number(process.env.STAPLE_TEST_WORKERS) || (process.env.CI ? 4 : localWorkers(thisMachine())),
    minWorkers: 1,

    /**
     * A worker that leaks fails its own file with a heap error at 2 GB instead of growing
     * until the kernel kills something. The heaviest files measured peak under 700 MB.
     *
     * Vitest 3 keys worker isolation at the pool level (`poolOptions.<pool>.isolate`), so
     * the default project stays on isolated `forks` while verified pure stateless `src/ui/`
     * tests run in a separate non-isolated `threads` pool that reuses one module graph per
     * worker thread.
     */
    poolOptions: {
      forks: {
        isolate: true,
        execArgv: ["--max-old-space-size=2048"],
      },
      threads: {
        isolate: false,
        singleThread: true,
      },
    },

    /**
     * CI runs the suite as four `--shard=i/4` jobs. Vitest's own split gives each shard
     * the same number of files, not the same running time, and a few files here take
     * minutes. This sequencer balances the shards by time and changes nothing else; see
     * `test/setup/shard-sequencer.ts`.
     */
    sequence: { sequencer: BalancedShardSequencer },

    /**
     * Two disjoint projects partitioning the suite:
     *   - `ui-pure`: verified stateless `src/ui/` unit tests (`test/setup/ui-pure.ts`),
     *     running in a single shared-module-graph worker thread (`pool: "threads"`,
     *     `singleThread: true`, `isolate: false`) and without `turn-event-loop.ts`
     *     (they never spawn subprocesses or hold HTTP servers). Using one worker thread
     *     loads the React/UI module graph once per shard (instead of once per file or once
     *     per worker) and avoids tinypool's multi-worker `recycleWorkers()` teardown race.
     *   - `default`: every other test file (stateful UI tests, browser/package tests, and
     *     all `test/` suites), running in isolated `forks` unchanged.
     *
     * Both projects share `groupOrder: 0` so the single `ui-pure` thread runs alongside
     * the `forks` pool without delaying long-pole isolated tests, while
     * `BalancedShardSequencer` shards each pool cleanly across `--shard=i/N`. Root
     * `globalSetup` runs once and its provided context is inherited by both projects.
     */
    projects: [
      {
        resolve: { alias: uiAlias },
        test: {
          name: "ui-pure",
          include: pureUiFiles,
          exclude: rootExclude,
          pool: "threads",
          isolate: false,
          poolOptions: {
            threads: {
              isolate: false,
              singleThread: true,
            },
          },
          globalSetup: [],
          setupFiles: pureUiSetupFiles,
          testTimeout: 20_000,
          hookTimeout: 20_000,
          sequence: { groupOrder: 0, sequencer: BalancedShardSequencer },
        },
      },
      {
        resolve: { alias: uiAlias },
        test: {
          name: "default",
          exclude: [...rootExclude, ...pureUiFiles],
          pool: "forks",
          isolate: true,
          globalSetup: [],
          setupFiles: defaultSetupFiles,
          testTimeout: 20_000,
          hookTimeout: 20_000,
          sequence: { groupOrder: 0, sequencer: BalancedShardSequencer },
        },
      },
    ],
  },
});
