/**
 * Splits the suite into `--shard=i/N` slices of about equal running time, and optionally
 * partitions CI runs into two disjoint lanes via `STAPLE_TEST_LANE=unit|browser`.
 *
 * Why two lanes in CI:
 *   - Only ~38 of ~695 test files need Chromium (Playwright) or the full packaged payload
 *     (`dist-package` / UI bundle / MCP views).
 *   - Running those in the `browser` lane lets the `unit` shards skip installing Chromium
 *     and skip building the UI/views/package payload in globalSetup.
 *   - Because both lanes filter the exact same collected file list using the complement of
 *     one predicate (`isBrowserOrPackageFile`), every test file runs in exactly one lane
 *     with zero manual list to keep in sync.
 *
 * Without `STAPLE_TEST_LANE`, every file runs (unchanged local `npm test` behaviour).
 * Without `--shard`, vitest never calls `shard()`, though `sort()` still honours
 * `STAPLE_TEST_LANE` if set.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

const BROWSER_OR_PACKAGE_RE =
  /\b(?:playwright-core|browser-support|updates-browser|mcp-apps-harness|testPackageDir|uiBundleExists|startDemoGateway)\b/;
const PACKAGE_BUILDER_TEST_RE = /(?:^|[/\\])build-package\.test\.ts$/;
const laneCache = new Map<string, boolean>();

export function isBrowserOrPackageFile(filePath: string): boolean {
  const cached = laneCache.get(filePath);
  if (cached !== undefined) return cached;
  let matches = PACKAGE_BUILDER_TEST_RE.test(filePath);
  if (!matches) {
    try {
      matches = BROWSER_OR_PACKAGE_RE.test(readFileSync(filePath, "utf8"));
    } catch {
      matches = false;
    }
  }
  laneCache.set(filePath, matches);
  return matches;
}

function filterByLane(files: TestSpecification[]): TestSpecification[] {
  const lane = process.env.STAPLE_TEST_LANE;
  if (lane === "browser") return files.filter((spec) => isBrowserOrPackageFile(spec.moduleId));
  if (lane === "unit") return files.filter((spec) => !isBrowserOrPackageFile(spec.moduleId));
  return files;
}

/**
 * Approximate relative weights (seconds) for the heaviest test files so greedy bin-packing
 * balances shards by runtime rather than file count. Missing entries default to DEFAULT_SECONDS.
 */
const SECONDS: Record<string, number> = {
  // Browser / package lane (measured on GitHub Actions)
  "test/ui-phone-back.test.ts": 83,
  "test/ui-milestones-page.test.ts": 62,
  "test/ui-issue-link.test.ts": 48,
  "test/ui-navigation.test.ts": 37,
  "test/mcp-views-progress.test.ts": 33,
  "test/ui-lifecycle.test.ts": 20,
  "test/ui-plan-toolbar.test.ts": 20,
  "test/mcp-views-ticket.test.ts": 18,
  "test/ui-row-nested-keys.test.ts": 18,
  "test/mcp-views-queue.test.ts": 17,
  "test/install-schema-matrix.test.ts": 16,
  "test/mcp-views-host.test.ts": 16,
  "test/ui-empty-states-more.test.ts": 16,
  "test/ui-empty-states.test.ts": 16,
  "test/ui-plan-owner-tweaks.test.ts": 16,
  "test/ui-queue-reliability.test.ts": 16,
  "test/ui-subtree-pull-requests.test.ts": 16,
  "test/ui-empty-state-behavior.test.ts": 15,
  "test/ui-plan-folds.test.ts": 15,
  "test/mcp-views-ticket-pull-requests.test.ts": 13,
  "test/ui-queue-keyboard.test.ts": 13,
  "test/build-package.test.ts": 12,
  "test/ui-idea-drawer.test.ts": 11,
  "test/ui-files-gallery.test.ts": 9,
  "test/ui-queue-row-menu.test.ts": 9,
  "test/install-real-package.test.ts": 8,
  "test/ui-plan-horizons.test.ts": 8,
  "test/ui-selection-actions.test.ts": 7,
  "src/ui/app/src/components/analytics/widgets-browser.test.tsx": 6,
  "test/ui-inbox-autopilot.test.ts": 6,
  "test/ui-inbox-flows.test.ts": 6,
  // Unit lane (measured on GitHub Actions)
  "test/plan-lifecycle-surfaces.test.ts": 88,
  "test/run-drive.test.ts": 57,
  "test/run-hook.test.ts": 52,
  "test/path-migration-crash.test.ts": 39,
  "test/path-migration.test.ts": 35,
  "test/cloud-learned-writes.test.ts": 32,
  "test/characterize-cli-surface.test.ts": 29,
  "test/cli-settings.test.ts": 25,
  "test/gates-surfaces.test.ts": 24,
  "test/run-surfaces.test.ts": 23,
  "src/ui/app/src/detail/actions-audit.test.tsx": 22,
  "test/sync-mutation-convergence.test.ts": 20,
  "test/network-silence.test.ts": 19,
  "test/contract-estimate-surfaces.test.ts": 18,
  "test/queue-surfaces.test.ts": 18,
  "test/plan-rollup.test.ts": 17,
  "test/budget-live-poll.test.ts": 16,
  "test/skill-cli-examples.test.ts": 16,
  "test/command-help.test.ts": 15,
  "test/hub-unregister-surfaces.test.ts": 15,
  "test/integration-operations.test.ts": 14,
  "test/milestones-e2e.test.ts": 14,
  "test/contract-stale-claim.test.ts": 13,
  "test/doctor.test.ts": 13,
  "test/queue-concurrency.test.ts": 13,
  "test/cli-config.test.ts": 12,
  "test/discovery.test.ts": 12,
  "test/queue-lifecycle.test.ts": 12,
  "test/attempts-surfaces.test.ts": 11,
  "test/cloud-cli.test.ts": 11,
  "test/cloud-renumber-holders.test.ts": 11,
  "test/cloud-restore-removed-holder.test.ts": 11,
  "test/plan-surfaces.test.ts": 11,
  "test/cloud-hub-registry-cli.test.ts": 10,
  "test/cloud-idea-numbers.test.ts": 10,
  "test/cloud-plan-sync.test.ts": 10,
  "test/member-pickup.test.ts": 10,
  "test/migrations-concurrency.test.ts": 10,
  "test/agents-guide.test.ts": 9,
  "test/bare-yes.test.ts": 9,
  "test/characterize-env-contract.test.ts": 9,
  "test/cloud-error-codes.test.ts": 9,
  "test/cloud-fold-parity.test.ts": 9,
  "test/contract-milestones.test.ts": 9,
  "test/controlled-runs.test.ts": 9,
  "test/plan-accounting-surfaces.test.ts": 9,
  "test/plan-scaffold-surfaces.test.ts": 9,
  "test/telemetry-read-surfaces.test.ts": 9,
  "test/budget-surfaces.test.ts": 8,
  "test/characterize-hub-contract.test.ts": 8,
  "test/contract-cli.test.ts": 8,
  "test/finding-surfaces.test.ts": 8,
  "test/settings-verification.test.ts": 8,
  "test/worklog-handoff-surfaces.test.ts": 8,
  "test/checkpoint-surfaces.test.ts": 7,
  "test/cloud-claim-scope.test.ts": 7,
  "test/cloud-restore-identity.test.ts": 7,
  "test/cloud-seed.test.ts": 7,
  "test/edit-criteria-and-move-surfaces.test.ts": 7,
  "test/instructions-surfaces.test.ts": 7,
  "test/same-machine-copy.test.ts": 7,
};

/** About the mean of every file not in the table. */
const DEFAULT_SECONDS = 1;

export class BalancedShardSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return super.sort(filterByLane(files));
  }

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const scoped = filterByLane(files);
    const { root, shard } = this.ctx.config;
    if (!shard) return scoped;
    const weighed = scoped.map((spec) => {
      const path = relative(root, spec.moduleId).split(sep).join("/");
      return {
        spec,
        weight: SECONDS[path] ?? DEFAULT_SECONDS,
        hash: createHash("sha1").update(path).digest("hex"),
      };
    });
    weighed.sort((a, b) => b.weight - a.weight || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));

    const load: number[] = new Array(shard.count).fill(0);
    const mine: TestSpecification[] = [];
    for (const file of weighed) {
      const lightest = load.indexOf(Math.min(...load));
      load[lightest] = Math.min(...load) + file.weight;
      if (lightest === shard.index - 1) mine.push(file.spec);
    }
    return mine;
  }
}
