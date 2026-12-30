/**
 * Splits the suite into `--shard=i/N` slices of about equal running time, schedules the
 * heaviest files first (LPT) so long stragglers never start late, and optionally partitions
 * CI runs into two disjoint lanes via `STAPLE_TEST_LANE=unit|browser`.
 *
 * Why two lanes in CI:
 *   - Only ~103 of ~1,082 test files need Chromium (Playwright) or the full packaged payload
 *     (`dist-package` / UI bundle / MCP views).
 *   - Running those in the `browser` lane lets the `unit` shards skip installing Chromium
 *     and skip building the UI/views/package payload in globalSetup.
 *   - Because both lanes filter the exact same collected file list using the complement of
 *     one predicate (`isBrowserOrPackageFile`), every test file runs in exactly one lane
 *     with zero manual list to keep in sync.
 *
 * Without `STAPLE_TEST_LANE`, every file runs (unchanged local `npm test` behaviour).
 * Without `--shard`, vitest never calls `shard()`, though `sort()` still honours
 * `STAPLE_TEST_LANE` and heaviest-first ordering.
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
 * Approximate relative weights (seconds) for test files >= 3s so LPT bin-packing
 * balances shards by runtime and heaviest-first sorting avoids late stragglers.
 * Missing entries default to DEFAULT_SECONDS.
 */
export const SECONDS: Record<string, number> = {
  // Browser / package lane (median measured on GitHub Actions Releases #24-#26,
  // with PR #550's sped-up browser/update/MCP-view suites scaled accordingly)
  "test/ui-navigation.test.ts": 104,
  "test/ui-flow-editor.test.ts": 97,
  "test/ui-milestones-page.test.ts": 68,
  "test/ui-issue-link.test.ts": 66,
  "test/mcp-views-progress.test.ts": 56,
  "test/ui-record-page.test.ts": 55,
  "test/ui-phone-back-overlays.test.ts": 53,
  "test/ui-phone-back.test.ts": 49,
  "test/ui-rail-runs.test.ts": 49,
  "test/ui-page-controls.test.ts": 47,
  "test/mcp-views-queue.test.ts": 45,
  "test/ui-inbox-autopilot.test.ts": 44,
  "test/mcp-thread-workflow.test.ts": 39,
  "test/ui-add-workspace-dialog.test.ts": 36,
  "test/ui-flows-page.test.ts": 34,
  "test/mcp-views-thread.test.ts": 32,
  "test/ui-flow-ticket-surfaces.test.ts": 32,
  "test/ui-milestone-coordination.test.ts": 32,
  "test/ui-unified-nav.test.ts": 31,
  "test/mcp-views-thread-actions.test.ts": 29,
  "test/mcp-views-open-in-staple.test.ts": 28,
  "test/updates-restart.test.ts": 28,
  "test/plugin-examples.test.ts": 27,
  "test/ui-lifecycle.test.ts": 26,
  "test/ui-flow-settings.test.ts": 24,
  "test/updates-e2e-drill.test.ts": 24,
  "src/ui/app/src/views/analytics/wrapped/wrapped-live.test.ts": 22,
  "test/mcp-views-ticket.test.ts": 22,
  "test/ui-relate.test.ts": 22,
  "test/ui-plan-owner-tweaks.test.ts": 21,
  "test/ui-row-nested-keys.test.ts": 21,
  "test/ui-plan-toolbar.test.ts": 20,
  "test/updates-engine.test.ts": 19,
  "src/ui/app/src/components/update/updates-ui.test.tsx": 18,
  "test/ui-analytics-flows.test.ts": 18,
  "test/ui-empty-state-behavior.test.ts": 18,
  "test/ui-milestone-page.test.ts": 17,
  "test/ui-queue-reliability.test.ts": 17,
  "test/mcp-views-host.test.ts": 16,
  "test/mcp-views-ticket-pull-requests.test.ts": 16,
  "test/ui-empty-states.test.ts": 16,
  "test/ui-features-roadmap.test.ts": 16,
  "test/ui-inbox-overlap.test.ts": 16,
  "test/ui-nav-order.test.ts": 16,
  "test/mcp-views-retract.test.ts": 15,
  "test/ui-subtree-pull-requests.test.ts": 15,
  "test/build-package.test.ts": 14,
  "test/ui-actor-retraction.test.ts": 14,
  "test/ui-files-gallery.test.ts": 14,
  "test/ui-first-visit-labs.test.ts": 14,
  "test/ui-workspaces-page.test.ts": 14,
  "test/ui-idea-drawer.test.ts": 13,
  "test/ui-legacy-urls.test.ts": 13,
  "test/ui-lens-and-create.test.ts": 13,
  "test/ui-plan-folds.test.ts": 13,
  "test/install-schema-matrix.test.ts": 12,
  "test/ui-empty-states-more.test.ts": 12,
  "test/ui-feature-page-tabs.test.ts": 12,
  "test/ui-plugin-providers.test.ts": 12,
  "test/ui-queue-keyboard.test.ts": 12,
  "test/ui-queue-row-menu.test.ts": 12,
  "test/install-real-package.test.ts": 11,
  "test/ui-sources.test.ts": 11,
  "test/ui-startup-workspace.test.ts": 11,
  "test/unscaffold-ui.test.ts": 11,
  "test/ui-plan-horizons.test.ts": 10,
  "test/mcp-views-unscaffold.test.ts": 9,
  "test/ui-comment-retraction.test.ts": 9,
  "test/ui-phase4-coordination.test.ts": 9,
  "test/ui-tasks-lens-cues.test.ts": 9,
  "test/void-ui.test.ts": 9,
  "test/plugin-runtime-process.test.ts": 8,
  "test/ui-phase2-coordination.test.ts": 8,
  "test/ui-row-status.test.ts": 8,
  "test/ui-selection-actions.test.ts": 8,
  "test/ui-inbox-flows.test.ts": 7,
  "src/ui/app/src/components/analytics/widgets-browser.test.tsx": 6,
  "src/ui/app/src/settings/computers-section.test.tsx": 6,
  "src/ui/app/src/settings/updates-section.test.tsx": 6,
  "test/explain-blockers.test.ts": 6,
  "test/guided-demo-gateway.test.ts": 6,
  "test/quiet-stderr.test.ts": 6,
  "test/ui-plan-ideas.test.ts": 6,
  "test/updates-cli.test.ts": 6,
  "src/ui/app/src/views/analytics/flows-lens.test.tsx": 5,
  "test/ui-create-deleted-project.test.ts": 5,
  "test/ui-create-shortcut.test.ts": 5,
  "test/characterize-ui-server.test.ts": 4,
  "test/ui-add-folder-param.test.ts": 4,
  "test/ui-horizon-chip.test.ts": 4,
  "test/package-tarball.test.ts": 3,
  "test/ui-phase3-coordination.test.ts": 3,
  "test/ui-plugins.test.ts": 3,
  // Unit lane (median measured on GitHub Actions Releases #25-#26 & CI #1967)
  "test/run-hook.test.ts": 188,
  "test/workspace-backup.test.ts": 136,
  "test/flow-runs-stages.test.ts": 120,
  "test/voided-read-channels.test.ts": 113,
  "test/run-drive.test.ts": 94,
  "test/plan-lifecycle-surfaces.test.ts": 73,
  "test/flow-guard.test.ts": 60,
  "test/labs-surfaces.test.ts": 58,
  "test/plugin-commands.test.ts": 55,
  "test/plugin-watch.test.ts": 54,
  "test/cloud-flows.test.ts": 48,
  "src/ui/app/src/detail/actions-audit.test.tsx": 45,
  "test/characterize-cli-surface.test.ts": 45,
  "test/session-usage-e2e.test.ts": 45,
  "test/path-migration-crash.test.ts": 44,
  "test/cloud-move.test.ts": 43,
  "test/network-silence.test.ts": 43,
  "test/path-migration.test.ts": 42,
  "test/phase4-review-tasks-cli-mcp.test.ts": 42,
  "test/gates-surfaces.test.ts": 41,
  "test/cli-settings.test.ts": 38,
  "test/cloud-learned-writes.test.ts": 38,
  "test/doctor.test.ts": 38,
  "test/sync-mutation-convergence.test.ts": 38,
  "test/run-surfaces.test.ts": 36,
  "test/contract-estimate-surfaces.test.ts": 35,
  "test/command-help.test.ts": 34,
  "test/skill-cli-examples.test.ts": 34,
  "test/hub-unregister-surfaces.test.ts": 32,
  "test/ticket-flow-surfaces.test.ts": 29,
  "test/agents-guide.test.ts": 28,
  "test/session-identity.test.ts": 26,
  "test/flow-read-cost.test.ts": 25,
  "test/flow-evidence-surfaces.test.ts": 24,
  "test/phase3-queue-checkout-attention.test.ts": 24,
  "test/contract-stale-claim.test.ts": 23,
  "test/queue-surfaces.test.ts": 23,
  "test/attempts-surfaces.test.ts": 22,
  "test/hide-voided-surfaces.test.ts": 22,
  "test/characterize-env-contract.test.ts": 21,
  "test/cli-config.test.ts": 21,
  "test/cloud-renumber-holders.test.ts": 21,
  "test/contract-labs-gates.test.ts": 21,
  "test/mcp-cli-parity.test.ts": 20,
  "test/member-pickup.test.ts": 20,
  "test/cloud-error-codes.test.ts": 19,
  "test/discovery.test.ts": 19,
  "test/plan-surfaces.test.ts": 19,
  "test/bare-yes.test.ts": 17,
  "test/contract-milestones.test.ts": 17,
  "test/flow-surfaces.test.ts": 17,
  "test/milestones-e2e.test.ts": 17,
  "test/plugin-activation-cli.test.ts": 17,
  "test/same-machine-copy.test.ts": 17,
  "test/budget-surfaces.test.ts": 16,
  "test/coordination-resolver.test.ts": 16,
  "test/instructions-surfaces.test.ts": 16,
  "test/ticket-criterion-marks-surfaces.test.ts": 16,
  "test/comment-retraction-surfaces.test.ts": 15,
  "test/milestone-streams.test.ts": 15,
  "test/relate.test.ts": 15,
  "test/worklog-handoff-surfaces.test.ts": 15,
  "test/characterize-cli-human-output.test.ts": 14,
  "test/cloud-hub-registry-cli.test.ts": 14,
  "test/cloud-plan-sync.test.ts": 14,
  "test/contract-mcp.test.ts": 14,
  "test/labs-person-only.test.ts": 14,
  "test/stage-gates-surfaces.test.ts": 14,
  "test/actor-retraction-surfaces.test.ts": 13,
  "test/cloud-cli.test.ts": 13,
  "test/cloud-seed.test.ts": 13,
  "test/cloud-timing-convergence.test.ts": 13,
  "test/queue-concurrency.test.ts": 13,
  "test/queue-lifecycle.test.ts": 13,
  "test/telemetry-read-surfaces.test.ts": 13,
  "test/timing-quality-surfaces.test.ts": 13,
  "test/checkpoint-surfaces.test.ts": 12,
  "test/cli-global-flags.test.ts": 12,
  "test/cloud-fold-parity.test.ts": 12,
  "test/cloud-restore-identity.test.ts": 12,
  "test/settings-verification.test.ts": 12,
  "test/budget-live-poll.test.ts": 11,
  "test/characterize-hub-contract.test.ts": 11,
  "test/cloud-idea-numbers.test.ts": 11,
  "test/cloud-restore-removed-holder.test.ts": 11,
  "test/conflict-surfaces.test.ts": 11,
  "test/document-retraction-surfaces.test.ts": 11,
  "test/flow-attention-surfaces.test.ts": 11,
  "test/plan-scaffold-surfaces.test.ts": 11,
  "test/unscaffold-surfaces.test.ts": 11,
  "test/catchup-surfaces.test.ts": 10,
  "test/cloud-claim-scope.test.ts": 10,
  "test/cloud-document-revisions.test.ts": 10,
  "test/contract-cli.test.ts": 10,
  "test/contract-settings-surfaces.test.ts": 10,
  "test/controlled-runs.test.ts": 10,
  "test/integration-operations.test.ts": 10,
  "test/migrations-concurrency.test.ts": 10,
  "test/plan-accounting-surfaces.test.ts": 10,
  "test/source-revisions.test.ts": 10,
  "test/verify-source.test.ts": 10,
  "test/void-surfaces.test.ts": 10,
  "test/calibration-surfaces.test.ts": 9,
  "test/cli-input-file.test.ts": 9,
  "test/cloud-competing-decisions.test.ts": 9,
  "test/cloud-conflict-resolution-matrix.test.ts": 9,
  "test/cloud-flow-outcomes.test.ts": 9,
  "test/cloud-retraction.test.ts": 9,
  "test/edit-criteria-and-move-surfaces.test.ts": 9,
  "test/finding-surfaces.test.ts": 9,
  "test/flow-stage-surfaces.test.ts": 9,
  "test/init-lifecycle.test.ts": 9,
  "test/plan-review-cli-scenarios.test.ts": 9,
  "test/plan-rollup.test.ts": 9,
  "test/plugin-doctor.test.ts": 9,
  "test/worktree-workspace-resolution.test.ts": 9,
  "test/actor-retraction.test.ts": 8,
  "test/cloud-fleet-sweep.test.ts": 8,
  "test/cloud-ticket-flow.test.ts": 8,
  "test/cloud-void.test.ts": 8,
  "test/contract-cross-surface.test.ts": 8,
  "test/install-launcher.test.ts": 8,
  "test/milestone-goal-surfaces.test.ts": 8,
  "test/plan-provenance-surfaces.test.ts": 8,
  "test/planning-feature-surfaces.test.ts": 8,
  "test/plugin-install-cli.test.ts": 8,
  "test/plugin-provider-bridge.test.ts": 8,
  "test/typed-relations.test.ts": 8,
  "test/attention-surfaces.test.ts": 7,
  "test/budget-bindings-http.test.ts": 7,
  "test/budget-forget.test.ts": 7,
  "test/cli-wait.test.ts": 7,
  "test/cloud-determinism.test.ts": 7,
  "test/cloud-status-decisions.test.ts": 7,
  "test/cloud-unscaffold.test.ts": 7,
  "test/flow-replay.test.ts": 7,
  "test/forecast-budget.test.ts": 7,
  "test/hub-cross-blocker-holds.test.ts": 7,
  "test/hub-repair.test.ts": 7,
  "test/plan-convert-ticket-surfaces.test.ts": 7,
  "test/plan-horizon-archive.test.ts": 7,
  "test/plan-idea-blockers-surfaces.test.ts": 7,
  "test/plan-steps-surfaces.test.ts": 7,
  "test/sources.test.ts": 7,
  "test/telemetry-read.test.ts": 7,
  "test/unified-workflow-flag.test.ts": 7,
  "test/cloud-attempts.test.ts": 6,
  "test/cloud-document-retraction.test.ts": 6,
  "test/cloud-join-derived-ownership.test.ts": 6,
  "test/cloud-surfaces.test.ts": 6,
  "test/contract-kind-appearance.test.ts": 6,
  "test/flow-test-surfaces.test.ts": 6,
  "test/forecast-surfaces.test.ts": 6,
  "test/hub-absent-row-paths.test.ts": 6,
  "test/legacy-evidence.test.ts": 6,
  "test/mcp-thread-follow.test.ts": 6,
  "test/plain-epic-horizon.test.ts": 6,
  "test/plan-import-file-surfaces.test.ts": 6,
  "test/plugin-update.test.ts": 6,
  "test/ui-branch-discovery-notice.test.ts": 6,
  "test/ui-workspace-reconcile.test.ts": 6,
  "test/updates-process-safety.test.ts": 6,
  "test/attachments.test.ts": 5,
  "test/azure-devops-operations.test.ts": 5,
  "test/block-descriptor-surfaces.test.ts": 5,
  "test/characterize-mcp-startup.test.ts": 5,
  "test/characterize-mutation-seam.test.ts": 5,
  "test/cli-json.test.ts": 5,
  "test/cloud-auto-sync.test.ts": 5,
  "test/cloud-coordination.test.ts": 5,
  "test/cloud-lease-heartbeat-signal.test.ts": 5,
  "test/cloud-share-cli.test.ts": 5,
  "test/flow-settings.test.ts": 5,
  "test/flow-stored-form.test.ts": 5,
  "test/instructions.test.ts": 5,
  "test/issue-kind.test.ts": 5,
  "test/member-pickup-no-cache.test.ts": 5,
  "test/phase4-scope-narrowing.test.ts": 5,
  "test/plan-discovery.test.ts": 5,
  "test/planning-default.test.ts": 5,
  "test/store-queue.test.ts": 5,
  "test/subtree-pull-requests-surfaces.test.ts": 5,
  "test/takeover-drill.test.ts": 5,
  "test/thread-snapshot.test.ts": 5,
  "test/acp.test.ts": 4,
  "test/attempts-budget-link.test.ts": 4,
  "test/budget-collection.test.ts": 4,
  "test/characterize-layout.test.ts": 4,
  "test/checkout-milestone.test.ts": 4,
  "test/cli-kind-glyph.test.ts": 4,
  "test/cloud-flow-actions.test.ts": 4,
  "test/cloud-plan-breakdown-sync.test.ts": 4,
  "test/cloud-plan-promotion-identity.test.ts": 4,
  "test/cloud-quarantine-superseded.test.ts": 4,
  "test/comment-window.test.ts": 4,
  "test/coordination-standing-http.test.ts": 4,
  "test/derived-status-doors.test.ts": 4,
  "test/event-loop-starvation.test.ts": 4,
  "test/guided-demo.test.ts": 4,
  "test/milestone-checkpoints.test.ts": 4,
  "test/milestone-references.test.ts": 4,
  "test/phase3-milestone-runs-http.test.ts": 4,
  "test/plan-tree-payload.test.ts": 4,
  "test/plugin-install.test.ts": 4,
  "test/stage-gates.test.ts": 4,
  "test/thread-selections.test.ts": 4,
  "test/ticket-pull-requests-surfaces.test.ts": 4,
  "test/updates-fleet.test.ts": 4,
  "test/updates-skills.test.ts": 4,
  "test/cloud-backup-cli.test.ts": 3,
  "test/cloud-plan-blockers-sync.test.ts": 3,
  "test/cloud-restore-rewind.test.ts": 3,
  "test/flow-attention-cost.test.ts": 3,
  "test/phase4-verdicts-checkpoints-gates.test.ts": 3,
  "test/ticket-criterion-marks-sync.test.ts": 3,
  "test/ui-agent-context.test.ts": 3,
  "test/ui-cloud-hub-verbs.test.ts": 3,
  "test/usage-ledger.test.ts": 3,
};

/** About the mean of every file not in the table. */
export const DEFAULT_SECONDS = 1;

function relativePosix(root: string, moduleId: string): string {
  return relative(root, moduleId).split(sep).join("/");
}

export class BalancedShardSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const scoped = filterByLane(files);
    const { root } = this.ctx.config;
    // Schedule heaviest files first (LPT) so long stragglers start at t=0 rather
    // than near the end of a shard; ties break deterministically by relative path.
    return [...scoped].sort((a, b) => {
      const pathA = relativePosix(root, a.moduleId);
      const pathB = relativePosix(root, b.moduleId);
      const diff = (SECONDS[pathB] ?? DEFAULT_SECONDS) - (SECONDS[pathA] ?? DEFAULT_SECONDS);
      if (diff !== 0) return diff;
      return pathA < pathB ? -1 : pathA > pathB ? 1 : 0;
    });
  }

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const scoped = filterByLane(files);
    const { root, shard } = this.ctx.config;
    if (!shard) return scoped;
    const weighed = scoped.map((spec) => {
      const path = relativePosix(root, spec.moduleId);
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
