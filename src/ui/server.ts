import { referenceCandidate } from "../core/workspace-tickets.js";
import { explainBlockers } from "../core/explain-blockers.js";
import { visibleSql } from "../core/visibility.js";
import { milestonePage, milestoneSnapshots, milestoneStandingRequest } from "../core/coordination/milestone-page.js";
import { issueStandingFields, issueStandingOf, primeIssueStanding } from "../core/coordination/issue-standing.js";
import { gatherStanding, loadRevisions, primeStanding, readStanding, standingFromMemory, ticketKey, type Standing } from "../core/coordination/standing.js";
import { milestoneWork, pageRelations } from "../core/coordination/page-relations.js";
import { ticketConnections } from "../core/coordination/connections.js";
import { SourceRefScanner } from "../core/ref-scanner.js";
import { answerSource, bulkAnswerSource, checkpointRevisions, type Answer, type BulkAnswerResult } from "../core/coordination/verify.js";
import { readSourceChange } from "../core/coordination/source-change.js";
import { FLOW_READ_ACTIONS, readFlows, writeFlows } from "../core/flow-actions.js";
import { lastTests } from "../core/flow-test.js";
import { flowEditorContext } from "../core/flow-editor.js";
import { flowRow, onFlow } from "../core/ticket-flow.js";
import { allowRound, decideAtStage, recordOutcome, type OutcomeRecorder } from "../core/flow-outcomes.js";
import { rowFlows, stapleTrail } from "../core/flow-rows.js";
import { flowsWaiting, flowTickets, flowTrail } from "../core/flow-tickets.js";
import { COORDINATION_FLOW_GATE_BLOCKS, checkCoordinationFlowGates } from "../core/coordination/flow-gates.js";
import { listRetractableActions, retractAction } from "../core/coordination/retract.js";
import { primeReviewContext } from "../core/coordination/review-tasks.js";
import { stageBlock } from "../core/flow-stage-block.js";
import { bumpSource, editSource, sourceView } from "../core/sources.js";
import { dataVersion, stmt } from "../core/db.js";
import { ProducerVersions } from "./producer-versions.js";
import { ticketCoordination } from "../core/coordination/resolver.js";
import { listGroupedMilestoneRuns, pauseMilestoneRunGroup, repositoryOf, stopMilestoneRunGroup, type MilestoneRunGroup } from "../core/coordination/milestone-runs.js";
import { detectObservedOverlaps, listWorkspaceOverlaps, recordOverlapDecision, validateWebOverlap, type OverlapPair, type OverlapScan } from "../core/coordination/overlap.js";
import type { OverlapNotice } from "../core/coordination/standing.js";
import { attentionList, dismissAttention } from "../core/attention.js";
import { runReferences } from "../core/run-references.js";
import { throughFlow } from "../core/flow-guard.js";
import { flowSettingChoices } from "../core/flow-settings.js";
import { applyBatch, parseBatchItems, parseBatchOp, writeRowStatus } from "./batch-actions.js";
import { IncomingIssues } from "./incoming.js";
import { IssueInbox } from "../core/integrations/issue-inbox.js";
import { pluginSettings, turnOffPlugin } from "./plugin-settings.js";
import { disposeProviderPool } from "../core/plugins/provider-adapter.js";
import { IntegrationOperations, INTEGRATION_READ_ACTIONS, INTEGRATION_WRITE_ACTIONS, INTEGRATION_CONFIG_ACTIONS, type AdapterFactory } from "../core/integrations/operations.js";
import { branchDiscoveryNotice, DISCOVERY_ACTOR, type DiscoveryReport, discoveryOutcome, discoveryRuns, rowPullRequests } from "../core/integrations/pr-discovery.js";
import { subtreePullRequestsField, subtreePullRequestsFor } from "../core/subtree-pull-requests.js";
import { ticketBranch } from "../core/ticket-branch.js";
/**
 * staple ui — tiny local web server, alive only while you use the page.
 * Serves the single-page UI plus a JSON API over the workspace file(s).
 * No websockets, no daemon: the page polls a cheap change fingerprint.
 *
 * Loopback is not a security boundary. Any page the user visits can reach
 * 127.0.0.1 on a guessable port, so every /api/* route is gated by a
 * per-process bearer token; a write must also come from this server's own
 * loopback Origin or carry the token in the `X-Staple-Token` header (`writeAllowed`),
 * and both read and write routes pin their HTTP method.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { hostname } from "node:os";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, brotliCompressSync, constants as zlibConstants, gzip, gzipSync } from "node:zlib";
import { Hub, describeAbsentRow, isAbsentRow, notifyHubResolvedSafe, type WorkspaceEntry } from "../core/hub.js";
import { readAnalytics, readFlowFigure, readFlowInsights, readRoi, readRoiTickets, readWrapped, readWrappedYears, type AnalyticsScope } from "../core/analytics/service.js";
import { readCostModel, writeCostModel, type HomeCandidate } from "../core/analytics/home.js";
import type { CostModelWrite, LocalBillingAccount } from "../core/analytics/contract.js";
import { withRenumberAcknowledged } from "../core/identifier-moves.js";
import { openWorkspace, resolveWorkspace } from "../core/workspace.js";
import {
  StapleError,
  errorEnvelope,
  nowIso,
  type Issue,
  type IssuePriority,
  type PersonDecision,
  type ProjectKind,
  type ProjectSourceKind,
} from "../core/types.js";
// O7b (STA-141): the closed category set and the categories the code writes into,
// both served verbatim on /api/settings so the browser never hand-keeps a copy.
import { REQUIRED_STATUS_CATEGORIES, STATUS_CATEGORIES, type StatusCategory } from "../core/types.js";
import type { CreateIssueInput, SettingOp, UpdateIssueInput, VocabularyOp, WorkspaceStore } from "../core/store.js";
import type { QueueVerb } from "../core/queue-store.js";
import { workspaceQueueSummary } from "../core/queue-summary.js";
import type { QueuePolicy } from "../core/settings-registry.js";
// R6a (STA-176): the settings registry and the global values it defines, served
// beside the workspace ones so the page can say which scope each setting has.
import { coerceGlobalBrowserOps, settingDefinitionsFor, settingRegistryView, settingValueView } from "../core/settings-registry.js";
import { contentDisposition, servedFileHeaders, sniffMediaType } from "../core/attachments.js";
import { evidenceFilename, parseEvidenceDocument, summarizeEvidence } from "../core/legacy-evidence.js";
import { sanitizeSvg } from "../core/svg-sanitize.js";
import { compareMilestones } from "../core/milestone-store.js";
import { MILESTONE_KIND, assertNotReservedActor } from "../core/milestones.js";
import type { CriterionVerdict, RevisionSnapshot } from "../core/milestone-goal.js";
import { readStoredRepositoryId } from "../core/repo-identity.js";
import { taskSession } from "../core/hook-pairing.js";
import { hookOverview } from "../core/hook-health.js";
import {
  HookConsentStore,
  applyHookPlan,
  managedHookOverview,
  managedHookRow,
  planHookChange,
  probeHook,
  type HookAction,
  type HookManagedMode,
} from "../core/hook-manager.js";
import { HOOK_PROVIDERS } from "../core/run-hook-providers.js";
import { readAcpUsage } from "../core/telemetry/acp-usage.js";
import { readBudget } from "../core/telemetry/read-budget.js";
import { deleteAccountMapping, readUsageAccountsWithMappings, upsertAccountMapping } from "../core/telemetry/account-mappings.js";
import { readUsage } from "../core/telemetry/read-usage.js";
import { forgetBudgetSamples } from "../core/telemetry/budget-forget.js";
import { SurfaceAutoSync, type SurfaceAutoSyncOptions } from "../core/cloud/auto-triggers.js";
import { autoSyncConsented } from "../core/cloud/auto.js";
import { listConflicts, resolveConflict } from "../core/cloud/conflicts.js";
import { localCloudStatus } from "../core/cloud/status.js";
import {
  cloudSurfaceReport,
  missingIdentityRemedy,
  noIdentityReport,
} from "../core/cloud/surface.js";
import {
  hubCloudReport,
  type HubCloudReport,
  type HubWorkspaceOutcome,
  type HubWorkspaceReport,
} from "../core/cloud/hub-surface.js";
import { adoptRegistry, exportRegistry } from "../core/cloud/hub-registry.js";
/**
 * S17/S19/S21 (STA-278, STA-280, STA-282): the per-row half of the cloud surface.
 *
 * ## Why a row is a fan-out of size one, rather than a new kind of operation
 *
 * `buildHubConnectPreview`, `syncAllWorkspaces` and `performHubDisconnect` each
 * take `workspaces?: readonly HubWorkspace[]` — an injection point that
 * "replaces the hub enumeration". Handing one of them a single-element array is
 * therefore not a hack around a hub-wide API; it is the API, scoped. Everything
 * the fan-out was built to get right comes with it unchanged: the preview cannot
 * reach the network, the enumeration opens no workspace database, a failure is a
 * ROW rather than a thrown error, and the outcome is already per-workspace
 * because a fan-out had no other way to report.
 *
 * The alternative was six new core functions differing from these only in taking
 * a slug — six more places for "what counts as skippable" to drift from
 * `skipReasonFor`, which `hub-scope.ts` says in as many words is the thing it
 * exists to prevent.
 *
 * ## Why these routes do not go through `handleFor`, and must not
 *
 * `handleFor(slug)` is this server's workspace resolution, and in HUB mode it
 * does resolve a slug. In single-workspace mode — which is how `staple ui` runs
 * for a repository, and therefore the common case — it ignores the argument
 * entirely and returns the one workspace it was started on. Every existing
 * `/api/cloud/*` mutation takes `ws` and resolves it that way, which is correct
 * for those routes because they are ABOUT the workspace the dialog was opened
 * on. Reusing them for a per-row press would mean a button on the `bravo` row
 * disconnecting `alpha`, silently, on the ordinary configuration — exactly the
 * failure STA-280 names ("an action on one row does not act on another").
 *
 * So these routes address the MACHINE REGISTRY by slug and never touch `stores`.
 * `test/ui-cloud-workspace-actions.test.ts` drives them in single-workspace mode
 * for that reason and no other.
 */
import { describeWorkspace, listHubWorkspaces, reconcileRepositoryIds, type HubWorkspace } from "../core/cloud/hub-scope.js";
import { buildHubConnectPreview, type HubConnectEntry } from "../core/cloud/hub-preview.js";
import { performHubConnect, performHubDisconnect } from "../core/cloud/hub-connect.js";
import { syncAllWorkspaces } from "../core/cloud/hub-sync.js";
/**
 * S22 (STA-283): the hub's own consent.
 *
 * ONE name is taken, and deliberately not the disclosure constant: this route
 * forwards the acknowledgement the CLIENT sent rather than supplying one, so
 * having the sentence in scope here would be an invitation to satisfy the check
 * on the client's behalf. See the route for why that would spend the check
 * rather than honour it.
 *
 * Importing `hub-registry-service.js` does NOT give this file a way to publish
 * anything. Every egress path in that module begins with
 * `requireRegistryConsent`, and `setRegistryConsent` writes one file in the
 * staple home and makes no request.
 */
import {
  adoptRegistryIdentity,
  buildHubRegistryPreview,
  connectHubRegistry,
  createHubBackup,
  describeIdentityReplacement,
  listHubBackups,
  publishRegistry,
  readPublishedRegistry,
  requireHubRegistryConnection,
  requireRegistryConsent,
  restoreRegistry,
  setHubBackupConsent,
  setRegistryConsent,
} from "../core/cloud/hub-registry-service.js";
import type { AdoptionReport } from "../core/cloud/hub-registry.js";
/**
 * S13 (STA-258): the cloud MUTATIONS, which until now had no HTTP surface at all.
 *
 * `buildConnectPreview` and `ConsentTicketStore` are the pre-consent half and
 * neither can reach the network — see `core/cloud/consent.ts` for why the
 * two-step exchange below is the property and not the ceremony. `connect.js` is
 * the post-consent half and DOES import `client.ts`; every function it exports
 * takes an already-shown preview or an existing connection record as its
 * subject, so importing it here does not give this file a way to reach a service
 * nobody named.
 */
import { buildConnectPreview } from "../core/cloud/preview.js";
import { ConsentTicketStore, MAX_OUTSTANDING_CONSENTS, previewDigest } from "../core/cloud/consent.js";
import { fetchDevices, performConnect, performDisconnect, performRevoke } from "../core/cloud/connect.js";
import { readConnection, setConsent } from "../core/cloud/connection.js";
/** Settings → Members, the approval toast and the join card (`cloud-members-routes.ts`). */
import { createMemberRoutes, MEMBER_POST_ROUTES } from "./cloud-members-routes.js";
/** Folder browsing, inspect/add, locate and Find in a folder (`workspace-routes.ts`). */
import { BodyError, createWorkspaceRoutes, inventoryRow, WORKSPACE_SETUP_POST_ROUTES } from "./workspace-routes.js";
import { membersCachePath, readMembersCache } from "../core/cloud/members-cache.js";
import { runningBuild } from "../package/version.js";
import { startFleetSyncLoop } from "../core/cloud/fleet.js";
import { runtimePollReader } from "../core/updates/status.js";
import { updateMethod, updateRoutes } from "./update-routes.js";
import { startLocalAutoUpdates } from "../core/updates/auto.js";
import { startUpdateChecks } from "../core/updates/registry.js";
import { DEFAULT_CONFIG, configFileFingerprint, configPath, readConfig, stapleHome, updateConfig } from "../config/index.js";
import { attemptLinkerFor } from "../core/telemetry/attempt-link.js";
import { claudeConfigDir, codexHome } from "../core/telemetry/bindings.js";
import { isKnownBinding, proxySourcesOf } from "../core/telemetry/config.js";
import { readDriver } from "../core/run-attachment.js";
import { LIVE_RUN_STATES, type RunStatus } from "../core/run-store.js";
import {
  applyBudgetSetup,
  applyBudgetUnsetup,
  budgetCollectionStatus,
  collectBudgetNow,
  planBudgetSetup,
  planBudgetUnsetup,
  type SetupOptions,
} from "../core/telemetry/collection/service.js";
import { PlanConsentStore } from "../core/telemetry/collection/plan-consent.js";
import {
  accountRequired,
  bindBudgetSource,
  budgetConfig,
  parseBindingSource,
  setBudgetCapture,
  setLivePolling,
  unbindBudgetSource,
  type BindingHome,
} from "../core/telemetry/budget-config.js";
import { usagePollingStatus } from "../core/telemetry/polling/run.js";
import { proxySourcesStatus, runProxyPollers, testProxyConnection } from "../core/telemetry/polling/cliproxy-run.js";
import { deleteProxySource, hasProxyKey, saveProxySource } from "../core/telemetry/proxy-sources.js";
import { PROMOTED_KIND, hideDraftIdentifiers } from "../core/plan.js";
import { horizonTreeRecords, RAIL_FEATURE_LIMIT, type PlanStore, type PlanView, type ScheduleReport, type PlainEpicFeature, type StartedFeature, type StartedFeatures, type VoidedEpic } from "../core/plan-store.js";
import { workspaceRootOf } from "../core/plan-discovery.js";
import { assertFeatureGate, featureGate } from "../core/labs-gates.js";
import { taskPages } from "../core/page-context.js";
import { issuePages, readPages, writePages, PAGE_ACTIONS } from "./pages-routes.js";
import { LabsRunningValues, labsReport, noteLabsServed, writeLabFlag } from "../core/labs-report.js";
import { STAPLE_RELEASE, findAllWorkspacesServer, readHomeUiToken, readServerRecords, type HealthReport, type RestartAnnouncement, type RestartReply, type RunningServer } from "./running-server.js";
import { configuredHumanName } from "../mcp-view-actions.js";
import { flagStates, labFlag, type FlagState } from "../core/labs-registry.js";
import { unifiedWorkflowOn } from "../core/unified-workflow.js";
import { scopeFactsOf, scopeGraph } from "../core/scoped-graph.js";
import { computerFlagReader } from "../config/labs.js";

export interface UiServerOptions {
  port: number;
  hub: boolean;
  db?: string;
  ws?: string;
  /**
   * Hub mode: the path the startup line names, `/?ws=<slug>` when the page opens on one
   * workspace. `/` when absent. Only the banner reads it; every route is unchanged.
   */
  landing?: string;
  /** How this process restarts for an update. Absent (an embedder, a test): it says it cannot. */
  restart?: ServerRestart;
  /**
   * This server takes over from one an update stopped. Until `/api/health` has answered it opens
   * no database, for itself or for a page, so a runtime that fails that check has migrated none.
   */
  afterUpdate?: boolean;
  /** Caller-managed credential (the CLI's persistent ~/.staple/ui-token). Absent = per-process random. */
  token?: string;
  /** Tests only: the automatic-sync timing and transport. Production passes nothing. */
  autoSync?: Pick<SurfaceAutoSyncOptions, "sessionIntervalMs" | "sharedSessionIntervalMs" | "scheduler" | "now">;
  /** Collect configured usage sources every five minutes by default. Nonpositive disables the timer. */
  budgetCollectIntervalMs?: number;
  /**
   * Whether the page's poll also looks for the pull requests of each open ticket's branch
   * (`integrations discover`, at most every two minutes per workspace). On unless false.
   */
  discoverPullRequests?: boolean;
  /** Tests only: the provider adapters discovery and the integration routes read through. Production uses the installed gh. */
  discoveryFactories?: ReadonlyMap<string, AdapterFactory>;
}

/** What `POST /api/update/restart` needs from whoever owns the process. */
export interface ServerRestart {
  /** Whether a launcher that starts the next runtime itself runs this process. */
  supervised: boolean;
  /**
   * The step that ends this process for the selected runtime, or null when a person has to
   * restart it. Asked when the request arrives; run once the announcement had time to be seen.
   */
  plan(): (() => void) | null;
  /** Tests only: how long the announcement stands before the server stops. */
  graceMs?: number;
}

/**
 * How long a restarting server still answers. A page asks every 1.5 seconds, so each open one
 * hears that this is an update and not a lost connection.
 */
const RESTART_GRACE_MS = 1_750;
/** How long requests in progress may take to finish once the server stops accepting new ones. */
const RESTART_DRAIN_MS = 1_000;
/** When a server that took over opens its databases if nobody asked for its health. */
const AFTER_UPDATE_WAIT_MS = 10_000;

interface StoreHandle {
  /** Monotonic per-server open sequence so reopened handles never collide in response caches. */
  seq?: number;
  slug: string;
  prefix: string;
  store: WorkspaceStore;
  /**
   * The database this handle was opened from.
   *
   * Carried so a refusal can say something true about WHERE this workspace is:
   * whether its identity would be recorded on the next open or has to be
   * committed from a checkout depends on the path, and a message that guessed
   * would be the wrong advice half the time. See `missingIdentityRemedy`.
   */
  dbPath: string;
}

export interface UiHandle {
  /** Per-process bearer token. A new process means a new token by design. */
  token: string;
  server: Server;
  /** The update restart this server was asked for and is about to make, or null. */
  restartAnnounced(): RestartAnnouncement | null;
  close(): void;
}

/**
 * Where the built Vite app lives, relative to whatever file is actually running.
 *
 * Two layouts ship, and the difference is not knowable from the source tree alone:
 *
 *   repository — this module is src/ui/server.ts and `npm run build:ui` writes the
 *                bundle beside it at src/ui/app/dist/.
 *   package    — esbuild has collapsed this module into one staple.mjs at the package
 *                root and the same bundle was copied next to it as assets/. There is
 *                no src/ or app/ directory left to point at.
 *
 * Probing for the packaged layout first keeps the repository answer byte-identical:
 * src/ui/assets/index.html does not exist in a checkout, so the fallback is the only
 * reachable branch there — including before the first build, so UI_BUILD_HINT still
 * names src/ui/app/dist and still tells a developer to run `npm run build:ui`.
 */
export function resolveUiDistDir(runtimeDir: string): string {
  const packaged = resolve(runtimeDir, "assets");
  if (existsSync(join(packaged, "index.html"))) return packaged;
  const parentPackaged = resolve(runtimeDir, "..", "assets");
  if (existsSync(join(parentPackaged, "index.html"))) return parentPackaged;
  return resolve(runtimeDir, "app", "dist");
}

/** The built Vite app. Read-only here — nothing in the app's toolchain is a runtime dependency. */
export const UI_DIST_DIR = resolveUiDistDir(dirname(fileURLToPath(import.meta.url)));

/** True when `npm run build:ui` has been run. */
export function uiBundleExists(): boolean {
  return existsSync(join(UI_DIST_DIR, "index.html"));
}

export const UI_BUILD_HINT =
  "The staple UI bundle is missing. Build it once with:\n\n  npm run build:ui\n\n" +
  `(expected ${join(UI_DIST_DIR, "index.html")})`;

/**
 * Shown at / when the bundle is absent, so a missing build reads as an instruction
 * rather than a blank page or a stack trace. Inline and dependency-free by necessity:
 * the thing that would serve a stylesheet is exactly what has not been built.
 */
const UNBUILT_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>staple — UI not built</title>
<style>
  body { margin:0; padding:3rem 1.5rem; background:#0f1620; color:#e4ebf3;
         font:14px/1.6 ui-monospace, Menlo, Consolas, monospace; }
  main { max-width:34rem; margin:0 auto; }
  h1 { font-size:1rem; margin:0 0 0.75rem; }
  code { background:#1c2734; border-radius:4px; padding:0.15rem 0.4rem; }
  p { color:#97a6b6; }
  @media (prefers-color-scheme: light) { body { background:#f4f6f9; color:#1b2531; }
    code { background:#ecf0f5; } p { color:#5b6c7d; } }
</style></head>
<body><main>
  <h1>staple &mdash; the UI bundle has not been built</h1>
  <p>The web UI ships as a static bundle. Build it once:</p>
  <p><code>npm run build:ui</code></p>
  <p>Then reload this page. The API is already running and already authenticated &mdash;
     only the page itself is missing.</p>
</main></body></html>`;

/**
 * The queue's write routes (STA-168), one per mutating verb, spelled the same as
 * the CLI subcommands and the MCP tools. A set rather than a prefix test because
 * `/api/queue` and `/api/queue/next` share that prefix and are reads.
 */
const QUEUE_VERBS: Record<string, QueueVerb> = {
  "/api/queue/enqueue": "add",
  "/api/queue/remove": "rm",
  "/api/queue/move": "mv",
  "/api/queue/reorder": "reorder",
  "/api/queue/prune": "prune",
};
const QUEUE_WRITE_PATHS = new Set(Object.keys(QUEUE_VERBS));

/** Each flow read by its path, all GET. */
const FLOW_READS: Readonly<Record<string, (typeof FLOW_READ_ACTIONS)[number]>> = {
  "/api/flows": "list",
  "/api/flow": "show",
  "/api/flow/resolve": "resolve",
  "/api/flow/versions": "versions",
  "/api/flow/version": "version",
  "/api/flow/compare": "compare",
  "/api/flow/moves": "moves",
  "/api/flow/test": "test",
};

/**
 * A queue write's `overrideReason`: absent or null is no override, a string is one (the
 * store refuses an empty one), and anything else is refused rather than coerced, so a
 * stray `null` or number can never pass as a reason.
 */
function optionalOverrideReason(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new StapleError("validation", "overrideReason must be a string: why a person is queueing this anyway.");
  return value;
}

/** How many ended runs per workspace `/api/runs` answers besides the live ones, unless `limit` says. */
const RUN_HISTORY_LIMIT = 50;

/**
 * The categories whose tickets carry a clock that runs without anyone writing: the claim's
 * idle reading, time in status, the forecast. Their readings are computed at response time,
 * so while one of these exists the page must refetch on a timer, not only on a write.
 */
const STARTED_CATEGORIES: readonly StatusCategory[] = ["active", "review", "gated"];

/** How often those server-side clock readings refresh on an open page while work is started. */
const STARTED_REFRESH_MS = 30_000;

/**
 * The cloud writes that must NOT arm the post-write sync trigger (S10).
 *
 * Every one of them changes this machine's relationship to the service rather
 * than the tracker's contents: there is no journalled operation behind them for a
 * sync to carry, so a trigger would produce a request with nothing in it.
 *
 * `/api/cloud/disconnect` is the one that would actually be wrong rather than
 * merely pointless — *"a person who has decided to stop talking to a service must
 * not need that service's permission to stop"* — and `/api/cloud/consent` is
 * excluded because the consent route fires its own, deliberately, and only in the
 * direction that turns automatic sync ON.
 */
const CLOUD_LIFECYCLE_WRITES = new Set([
  "/api/plugins/disable",
  "/api/integrations/read",
  "/api/integrations/configure",
  "/api/cloud/connect/preview",
  "/api/cloud/connect",
  "/api/cloud/disconnect",
  "/api/cloud/consent",
  "/api/cloud/devices",
  "/api/cloud/devices/revoke",
  /**
   * S17/S19/S21: the per-row routes, all six, for the same reason and one more.
   *
   * None of them journals an operation, so a post-write trigger behind them
   * would produce a request with nothing in it. `/api/cloud/workspace/sync` is
   * the one that would be actively wrong: it has just synchronized, and arming
   * the trigger would queue a second run of the thing that just finished.
   *
   * And the trigger reads its workspace from the QUERY STRING, because the body
   * has not been parsed yet and cannot be read twice (see the note where it is
   * registered). Every route here names its workspace in the BODY, so a trigger
   * on one of them would fire at the DEFAULT workspace — a sync of `alpha`
   * caused by pressing a button on `bravo`, which is the exact confusion S19
   * exists to remove.
   */
  "/api/cloud/workspace/connect/preview",
  "/api/cloud/workspace/connect",
  /** members and joining. None journals an operation (`cloud-members-routes.ts`). */
  ...MEMBER_POST_ROUTES,
  "/api/cloud/workspace/consent",
  "/api/cloud/workspace/disconnect",
  "/api/cloud/workspace/sync",
  "/api/hub/unregister",
  // A hub backup reads the registry and writes a file. It changes no issue, so
  // a sync trigger would be a wake-up about nothing.
  "/api/hub/backup",
  /**
   * S18 (STA-279): the four hub-wide verbs, and this is the list they most
   * belong on.
   *
   * None of them journals an operation, so a post-write trigger behind any of
   * them would produce a request with nothing in it. Two would be actively
   * wrong rather than merely pointless:
   *
   * `/api/hub/sync` has just synchronized EVERY connected workspace. Arming the
   * trigger would queue a second run of the thing that just finished, across
   * the whole machine.
   *
   * `/api/hub/disconnect` is the stronger case, and it is the same one
   * `/api/cloud/disconnect` is here for said N times over: *"a person who has
   * decided to stop talking to a service must not need that service's
   * permission to stop."* A trigger fired in the act of disconnecting every
   * workspace would be a request made in the act of ceasing to make them.
   *
   * And the trigger reads its workspace from the QUERY STRING, which none of
   * these routes has — they are about the whole registry, so there is no `ws`
   * for it to read. It would therefore fire at the DEFAULT workspace: a sync of
   * `alpha` caused by disconnecting the hub.
   */
  "/api/hub/connect/preview",
  "/api/hub/connect",
  "/api/hub/sync",
  "/api/hub/disconnect",
  /**
   * S22 (STA-283). Writes one file in the staple home and journals nothing, so a
   * post-write trigger behind it would produce a request with nothing in it —
   * and the same argument `/api/cloud/consent` is on this list for applies with
   * more force: this consent is the one that decides whether the registry may be
   * published at all, and firing a sync in the act of granting it would be a
   * request made before the thing the consent authorizes.
   */
  "/api/hub/consent",
  /**
   * STA-289: the rest of the hub registry leg. None of them journals a WORKSPACE
   * operation — they change the hub's identity, its connection, its consents, what
   * the service holds, or `hub.db` — so a post-write trigger behind any of them would
   * sync the DEFAULT workspace (the trigger reads `ws` from the query string, and
   * these have none) about nothing. Publish and restore would be actively wrong: a
   * workspace sync fired in the act of rewinding the registry is a second, unrelated
   * request riding on the most destructive one.
   */
  "/api/hub/registry/identity/mint",
  "/api/hub/registry/identity",
  "/api/hub/registry/connect/preview",
  "/api/hub/registry/connect",
  "/api/hub/registry/disconnect",
  "/api/hub/registry/publish",
  "/api/hub/registry/backup/consent",
  "/api/hub/registry/backups",
  "/api/hub/registry/backup/create",
  "/api/hub/registry/restore",
  "/api/hub/registry/adopt",
]);

/**
 * Automatic budget collection, machine-local. The four writes change this
 * machine's staple home, its Claude settings file and its launch agents, never the
 * tracker, so they journal nothing and must not arm the post-write sync trigger: the
 * contract is that budget collection makes no network call, and a sync fired on the
 * way out of a setup would be one. `GET /api/budget/collection` is the read.
 *
 * `plan` only reads (a POST because it takes the options as a body) and returns, with
 * the plan, a single-use consent ticket bound to its digest. `setup` and `unsetup`
 * apply only with that ticket and digest, the page's equivalent of `--yes`; without it
 * they answer 400 and change nothing, and a plan that changed since it was shown is
 * refused (409).
 */
/** The setup options a request body may carry, each checked for its type. */
function budgetSetupOptions(body: Record<string, unknown>): SetupOptions {
  const text = (key: string): string | undefined => {
    const value = body[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") throw new StapleError("validation", `${key} must be a string`);
    return value;
  };
  const flag = (key: string): boolean | undefined => {
    const value = body[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "boolean") throw new StapleError("validation", `${key} must be true or false`);
    return value;
  };
  const interval = body.intervalMinutes;
  if (interval !== undefined && interval !== null && typeof interval !== "number") throw new StapleError("validation", "intervalMinutes must be a number");
  return {
    claudeAccount: text("claudeAccount"),
    codexAccount: text("codexAccount"),
    claudeConfigDir: text("claudeConfigDir"),
    codexHome: text("codexHome"),
    statusline: flag("statusline"),
    watcher: flag("watcher"),
    intervalMinutes: typeof interval === "number" ? interval : undefined,
    livePolling: flag("livePolling"),
  };
}

const BUDGET_COLLECTION_WRITES = new Set([
  "/api/budget/collection/plan",
  "/api/budget/collection/setup",
  "/api/budget/collection/unsetup",
  "/api/budget/collection/collect",
]);

/**
 * Budget capture and source bindings, the web Settings' "Usage & budget" section:
 * `staple budget capture on|off`, `bind` and `unbind`, each the same store method
 * (`core/telemetry/budget-config.ts`) with the same validation. They write
 * `<staple home>/config.json`, machine-local and never synced, so like the collection
 * writes they journal nothing and must not arm the post-write sync trigger.
 * `GET /api/budget/bindings` is the read (`staple budget bindings --json`).
 *
 * No consent ticket: the CLI's `bind` and `capture on` take no `--yes`, and a binding
 * only names which account a harness home spends from. What the page shows before
 * turning capture on is its own confirmation; the token and the Origin check are what
 * keep a foreign page from doing it.
 */
const BUDGET_CONFIG_WRITES = new Set(["/api/budget/capture", "/api/budget/live", "/api/budget/bindings/bind", "/api/budget/bindings/unbind"]);
const HOOK_WRITES = new Set(["/api/hooks/plan", "/api/hooks/apply", "/api/hooks/verify"]);

/**
 * CLIProxyAPI hubs, the web Settings' "CLIProxyAPI hubs" group: save, delete, test and
 * refresh. Machine-local like the capture and binding writes: `save` and `delete` write
 * `<staple home>/config.json` and the hub's key file, `refresh` writes readings to this
 * machine's hub.db, and none journals anything, so none arms the post-write sync trigger.
 * `GET /api/budget/proxies` is the read.
 *
 * A management key goes IN through `save` and `test` and never comes out: every answer
 * says `hasKey` and nothing else about it. All four are Origin-checked like every write
 * (`writeAllowed`); `test` and `refresh` are the two that make this server call another
 * host, and only the hub the operator saved or typed.
 */
const BUDGET_PROXY_WRITES = new Set(["/api/budget/proxies/save", "/api/budget/proxies/delete", "/api/budget/proxies/test", "/api/budget/proxies/refresh"]);

/**
 * The Usage page's Refresh: one collection now (the passive scan, then the live poll when
 * it is on, then the saved CLIProxyAPI hubs), the same `collectBudgetNow` `staple budget
 * collect` runs. POST because it writes readings and, with live polling on or a hub saved,
 * asks the bound providers and those hubs.
 *
 * THE ONE WRITE EXEMPT FROM THE ORIGIN CHECK, on purpose. The operator's phone reaches
 * this server through a tailnet forwarder that sends the phone's own Origin, so every
 * other write is refused there by design. Refresh is the one the phone needs, and it is
 * safe to accept from any page that holds the token: it takes no input at all (the body is
 * never read), it can only do what the 5-minute schedule already does (plus asking a saved
 * hub while capture is off, which names no host the operator did not save), and a provider
 * or hub is asked at most once a minute however often it is pressed (`polling/run.ts`,
 * `polling/cliproxy-run.ts`).
 *
 * So the TOKEN ALONE gates it. It is accepted in any of its transports, `?token=` included,
 * and a `?token=` POST is a simple request a page can send cross-origin without a
 * preflight, so the Origin check is the only thing a foreign page lacks here, and this
 * route waives it. Any page that knows the token can press Refresh; a page that does not
 * gets 401. That is acceptable only because of what the route can do (above), and is why
 * no other write may join it. `test/budget-refresh-http.test.ts` pins that every other
 * write still refuses a foreign Origin.
 */
const BUDGET_REFRESH_ROUTE = "/api/budget/collection/refresh";
const ACCOUNT_MAPPINGS_ROUTE = "/api/analytics/account-mappings";

/** A binding home out of a request body: `source` spelled as at the CLI, and its directory. */
function bindingHomeOf(body: Record<string, unknown>, what: string): BindingHome {
  const text = (key: string): string | undefined => {
    const value = body[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") throw new StapleError("validation", `${what}${key} must be a string`);
    return value;
  };
  // As at the CLI, the directory that is not the source's own is ignored rather than refused.
  return { source: parseBindingSource(body.source, what === "" ? "--source" : `${what}source`), configDir: text("configDir"), codexHome: text("codexHome") };
}

/**
 * What the page shows before a hub restore — the CLI's own disclosure (`runRestore` in
 * `src/commands/hub-registry.ts`), carried to the page on the backup list and repeated
 * in the refusal a confirm-less restore gets.
 *
 * The headline and the three bullets about the SERVICE are the CLI's words verbatim;
 * `test/ui-hub-registry.test.ts` runs the CLI and compares, so the two cannot drift.
 * The last bullet is the one sentence that has to differ, because the CLI names a flag:
 * here the local half is the separate "apply" press that follows.
 */
export const HUB_RESTORE_NOTICE: { readonly headline: string; readonly bullets: readonly string[] } = {
  headline: "Restoring rewinds the registry ON THE SERVICE to this backup.",
  bullets: [
    "the service moves to a new epoch; work published since is discarded",
    "every machine on this hub id is affected, not just this one",
    "a pre-restore copy is taken first, and this prints its id",
    "your local hub is only changed if you apply the adoption that follows",
  ],
};

/**
 * The identities whose opt-out applying this adoption would retire.
 *
 * An opt-out and a registered row for one identity are contradictory records, and
 * `adoptRegistry` clears the opt-out when it applies (`decide` in
 * `src/core/cloud/hub-registry.ts`: a row holds the identity AND it is declined). That
 * write happens on a `current` row, whose outcome says "nothing to do", so without this
 * list the page announced "Nothing to apply" about an apply that still writes.
 *
 * The rule is `decide`'s, restated over the same two reads — a row holds the identity,
 * and the opt-out list names it — and `test/ui-hub-registry.test.ts` applies an
 * adoption this names and asserts the opt-out is gone, so the two cannot disagree
 * without a failing test.
 */
function optOutsAdoptionRetires(hub: Hub, report: AdoptionReport): string[] {
  const optedOut = new Set(hub.listOptOuts().map((optOut) => optOut.repositoryId));
  return report.decisions.flatMap((decision) => {
    const id = decision.entry.repositoryId;
    return id !== null && optedOut.has(id) && hub.findByRepositoryId(id) !== undefined ? [id] : [];
  });
}

/**
 * A fingerprint of an adoption PREVIEW, which is what an apply has to hand back.
 *
 * The same one-way-then-back shape as the connect ticket, sized to what adoption is:
 * it only ever writes `hub.db` and never deletes, so a digest is enough — the apply
 * re-previews, compares, and refuses if what the service holds or this machine's list
 * moved while the screen was up. Consent to a list of decisions that is no longer the
 * list is not consent.
 *
 * `capturedAt` is the one field two previews of the same state disagree on, so it is
 * the one field left out. Everything else — each decision, its sentence, the
 * cross-link counts and decisions, whatever the report grows — is in, with keys
 * sorted, so a restore's preview and the adopt route's preview of the same state
 * produce the same digest.
 */
function adoptionDigest(report: AdoptionReport): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([key]) => key !== "capturedAt")
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, inner]) => [key, canonical(inner)]),
      );
    }
    return value;
  };
  return createHash("sha256").update(JSON.stringify(canonical(report))).digest("hex");
}

/**
 * How many events GET /api/events?issue= returns — the newest N, oldest first.
 * Higher than the unfiltered route's 100 because one issue's whole life is usually
 * well under this, and a timeline that starts mid-story is worse than a long one.
 */
const ISSUE_EVENT_LIMIT = 500;

/** Extension -> content type, for the handful of things Vite actually emits. */
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

/**
 * A JSON body field that should be a list of non-empty strings — labels, blocker refs.
 *
 * Returns undefined for anything that is not an array, which is what the store's
 * inputs already mean by "the caller did not say". Non-strings and blanks are dropped
 * rather than rejected: `["", "ui"]` from a form that split a trailing comma is a
 * one-label list, not a validation error worth a 409.
 */
/**
 * Optional idleness threshold off a JSON body. Absent stays absent (old
 * behaviour); present but not a finite number is a loud validation error rather
 * than a silent undefined, which would quietly turn an intended steal into a
 * plain checkout and report success.
 */
function optionalSeconds(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new StapleError("validation", `${name} must be a non-negative number of seconds`);
  }
  return seconds;
}

/** The document revision a page believed current, off a JSON body. Absent and null both leave it unchecked. */
function optionalBase(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(Number(value))) throw new StapleError("validation", "baseRevision must be an integer when provided");
  return Number(value);
}

/** What is malformed in a document take-back's body, or null: a key is a name, and a reason is text or null for none. */
function documentBodyProblem(body: Record<string, unknown>): string | null {
  if (typeof body.key !== "string" || body.key.trim() === "") return "key must name the document.";
  if (body.reason !== undefined && body.reason !== null && typeof body.reason !== "string") return "reason must be text, or null for none.";
  return null;
}

/**
 * `estimateSeconds` off a JSON body.
 *
 * Deliberately NOT `optionalSeconds`: that one collapses null to undefined,
 * which is right for an idleness threshold ("not asked for") and wrong here,
 * where null is the CLEAR. This returns undefined only for a genuinely absent
 * key and lets the store own every range refusal — one sentence, one place.
 */
function optionalEstimate(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) {
    throw new StapleError("validation", "estimateSeconds must be a number of seconds or null");
  }
  return seconds;
}

/**
 * `estimateSeconds` for the `estimate` action: present, and either a number or null.
 * The store owns every range refusal; this only refuses what is not a value at all.
 */
function requiredEstimate(body: Record<string, unknown>): number | null {
  if (!("estimateSeconds" in body) || body.estimateSeconds === undefined) {
    throw new StapleError(
      "validation",
      "estimate requires estimateSeconds: a number of seconds, or null to clear the estimate",
    );
  }
  const value = body.estimateSeconds;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new StapleError("validation", "estimateSeconds must be a number of seconds, or null to clear the estimate");
  }
  return value;
}

/**
 * Who a write from the page acts as: `body.actor`, else `ui`. The goal-run gate marker is
 * reserved here as on the CLI and over MCP (`assertNotReservedActor`), so no HTTP field can
 * name an actor `goal-run:…`.
 */
/**
 * The bootstrap's `labs`: whether each experiment is in effect in this server, `id -> on`, on this
 * computer and in each workspace served. A flag that applies at the next start answers the value
 * this server runs with, not the one stored since. Read through each workspace's settings
 * snapshot and this computer's parsed `config.json`, so it costs what any settings read costs.
 */
function labsBootstrap(
  handles: readonly StoreHandle[],
  running: LabsRunningValues,
): { computer: Record<string, boolean>; workspaces: Record<string, Record<string, boolean>> } {
  const sources = { computer: computerFlagReader(stapleHome()) };
  const on = (states: readonly FlagState[]) => Object.fromEntries(states.map((state) => [state.id, state.running ?? state.effective]));
  const computerRunning = running.forComputer(() => flagStates(sources, "computer"));
  return {
    computer: on(flagStates({ ...sources, running: computerRunning }, "computer")),
    workspaces: Object.fromEntries(
      handles.map((h) => {
        const wsRunning = running.forWorkspace(h.slug, () => h.store.labFlagStates(sources).filter((state) => state.scope === "workspace"));
        return [h.slug, on(h.store.labFlagStates({ ...sources, running: wsRunning }).filter((state) => state.scope === "workspace"))];
      }),
    ),
  };
}

function bodyActor(body: Record<string, unknown>): string {
  const actor = (body.actor as string) || "ui";
  assertNotReservedActor(actor);
  return actor;
}

/**
 * Who a setting's change is recorded under. The page is this computer's person: their configured
 * name, as the CLI's `--person` records, unless the page names somebody.
 */
function settingAuthor(body: Record<string, unknown>): string {
  const actor = bodyActor(body);
  return actor === "ui" ? (configuredHumanName() ?? actor) : actor;
}

/**
 * One answer read back from a one-row bulk answer, in `answerSource`'s shape: a refusal is
 * thrown again as the error it was, so the page reads the same envelope either way.
 */
function singleAnswer(result: BulkAnswerResult) {
  if (result.status === "refused") {
    const error = result.error!;
    if (error.code === "unknown") throw new Error(error.message);
    throw new StapleError(error.code, error.message, error.detail);
  }
  if (result.status === "already_decided") return { status: result.status, existing: result.existing! };
  return {
    status: result.status,
    verdict: result.verdict!,
    ...(result.issue ? { issue: result.issue } : {}),
    ...(result.warnings?.length ? { warnings: result.warnings } : {}),
  };
}

/**
 * Whether a write to a ticket is a person's own decision: the page says so with `person: true`, and a
 * write that names no agent is the page's. An agent's own write names it, and is held to a ticket's flow.
 */
function pageDecision(body: Record<string, unknown>): { person?: PersonDecision } {
  const named = typeof body.actor === "string" && body.actor !== "" && body.actor !== "ui";
  return body.person === true || !named ? { person: { via: "ui" } } : {};
}

/**
 * The person a page decision is recorded under: the body's `actor`, else this machine's
 * `humanName`, else VP. Reserved names are refused as everywhere else.
 */
function personActor(body: Record<string, unknown>): string {
  const named = typeof body.actor === "string" ? body.actor.trim() : "";
  const actor = named || readConfig(stapleHome()).config.humanName?.trim() || "VP";
  assertNotReservedActor(actor);
  return actor;
}

/** The record this one was voided with, when it is another's void that took it along, and whether a restore brings it back. */
function voidedWith(store: WorkspaceStore, issue: Pick<Issue, "id" | "voided">): { voidedWith?: { id: string; identifier: string; title: string }; scaffoldUndone?: string } {
  const root = issue.voided && issue.voided.root !== issue.id ? store.issuesById([issue.voided.root]).get(issue.voided.root) : undefined;
  // The idea to scaffold again, when that and not a restore is the way back.
  const undone = issue.voided ? store.scaffoldUndone(issue.id) : null;
  return { ...(root ? { voidedWith: { id: root.id, identifier: root.identifier, title: root.title } } : {}), ...(undone === null ? {} : { scaffoldUndone: undone }) };
}

/** A required string field of a POST body, refused as `validation` when it is missing. */
function bodyText(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") throw new StapleError("validation", `${field} is required.`, { field });
  return value.trim();
}

/** The overlap a decision names, from a POST body: two tickets and their shared files. */
function overlapInput(body: Record<string, unknown>) {
  if (!Array.isArray(body.files) || !body.files.every((file) => typeof file === "string")) {
    throw new StapleError("validation", "files is the list of shared file paths.", { field: "files" });
  }
  return {
    issueId: bodyText(body, "issueId"),
    otherRepositoryId: bodyText(body, "otherRepositoryId"),
    otherIssueId: bodyText(body, "otherIssueId"),
    otherIdentifier: bodyText(body, "otherIdentifier"),
    files: body.files as string[],
  };
}

/** An `actor` query parameter, refused like {@link bodyActor} when it is reserved. */
function queryActor(value: string | null): string | undefined {
  assertNotReservedActor(value);
  return value ?? undefined;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
}

function contentTypeFor(path: string): string {
  const dot = path.lastIndexOf(".");
  return (dot === -1 ? undefined : CONTENT_TYPES[path.slice(dot).toLowerCase()]) ?? "application/octet-stream";
}

/**
 * Resolve a URL path inside the bundle directory, or null.
 *
 * Normalizing before the prefix check is the whole guard: `/assets/../../../etc/passwd`
 * collapses to something outside UI_DIST_DIR and is refused. The `sep` suffix matters —
 * without it a sibling directory whose name merely starts with "dist" would pass.
 */
/**
 * The host a remote page's door names: its own origin's host name (`URL.hostname`, an IPv6
 * address already in brackets), when it is a plain DNS name or address, else this computer's
 * name. The origin is the page's own say-so, so nothing else from it reaches the address.
 */
function doorHost(origin: string | undefined): string {
  try {
    if (typeof origin === "string") {
      const name = new URL(origin).hostname;
      if (/^[a-z0-9.-]+$/i.test(name) || /^\[[0-9a-f:.]+\]$/i.test(name)) return name;
    }
  } catch {
    // not a URL
  }
  return hostname();
}

/** Hosts the browser was actually pointed at locally — the DNS-rebinding gate. */
function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return name === "127.0.0.1" || name === "localhost" || name === "::1";
}

function resolveAsset(pathname: string): string | null {
  const decoded = (() => {
    try {
      return decodeURIComponent(pathname);
    } catch {
      return null; // malformed percent-encoding is not a path we serve
    }
  })();
  if (decoded === null || decoded.includes("\0")) return null;
  const candidate = resolve(UI_DIST_DIR, `.${normalize(decoded)}`);
  if (candidate !== UI_DIST_DIR && !candidate.startsWith(UI_DIST_DIR + sep)) return null;
  // The page itself is only served by the no-store branch above. Reaching it here
  // (e.g. /index%2ehtml) would cache a token-bearing URL to disk for a year.
  if (candidate === resolve(UI_DIST_DIR, "index.html")) return null;
  if (!existsSync(candidate) || !statSync(candidate).isFile()) return null;
  return candidate;
}

/**
 * How long an idle kept-alive connection is held. Every handler shares one event loop, and a
 * synchronous one (a write waiting out SQLite's five-second busy timeout, say) stalls the rest.
 * Node's default of five seconds let the idle timer of a socket a client had just reused run out
 * during such a stall, before the server read the request already on it, and the client got a
 * reset. Held well past any stall the server can be put through, a reused socket is answered.
 */
export const KEEP_ALIVE_MS = 65_000;
/** Upper bound on a single HTTP request's lifetime (tighter than Node's 300s default, above headersTimeout). */
export const REQUEST_TIMEOUT_MS = 75_000;
/** Maximum JSON request body accepted by API write routes (4 MiB). */
export const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024;

/**
 * The workspaces a write route asks the post-write sync trigger to sync, recorded once the
 * route knows where it wrote. Keyed by the response, so it lives exactly as long as the
 * request; `undefined` in the list means the default workspace.
 */
const SYNC_TARGETS = new WeakMap<ServerResponse, readonly (string | undefined)[]>();
const REQ_META = new WeakMap<
  ServerResponse,
  { req: IncomingMessage; method: string; pathname: string; acceptEncoding: string; ifNoneMatch: string | null }
>();

function syncTargets(res: ServerResponse, targets: readonly (string | undefined)[]): void {
  SYNC_TARGETS.set(res, targets);
}

const COMPRESS_MIN_BYTES = 1024;
const ASYNC_COMPRESS_MIN_BYTES = 16 * 1024;
const ETAG_MIN_BYTES = 512;
const RESPONSE_CACHE_MAX_ENTRIES = 32;
const RESPONSE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const DOOR_PROBE_TIMEOUT_MS = 50;
const DOOR_HUNG_TTL_MS = 10_000;
/** Matches draft idea identifiers (`~<32 hex>`) without re-serializing descriptions containing `~`. */
const DRAFT_HEX_RE = /~[0-9a-f]{32}(?![0-9a-f])/i;
const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Choose the best response encoding supported by the client, preferring Brotli over gzip. */
function pickEncoding(acceptEncoding: string): "br" | "gzip" | null {
  if (!acceptEncoding) return null;
  let allowBr = false;
  let allowGzip = false;
  for (const rawPart of acceptEncoding.split(",")) {
    const part = rawPart.trim().toLowerCase();
    if (!part) continue;
    const semi = part.indexOf(";");
    const enc = (semi === -1 ? part : part.slice(0, semi)).trim();
    if (enc !== "br" && enc !== "gzip") continue;
    if (semi !== -1 && /;\s*q\s*=\s*0(?:\.0*)?(?:\s*;|$)/.test(part.slice(semi))) continue;
    if (enc === "br") allowBr = true;
    else if (enc === "gzip") allowGzip = true;
  }
  return allowBr ? "br" : allowGzip ? "gzip" : null;
}

function brotliParams(length: number) {
  return {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
      [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: length,
    },
  };
}

function compressBufferSync(buf: Buffer, encoding: "br" | "gzip"): Buffer {
  return encoding === "br" ? brotliCompressSync(buf, brotliParams(buf.length)) : gzipSync(buf, { level: 1 });
}

function compressBufferAsync(buf: Buffer, encoding: "br" | "gzip"): Promise<Buffer> {
  return encoding === "br"
    ? (brotliCompressAsync(buf, brotliParams(buf.length)) as Promise<Buffer>)
    : (gzipAsync(buf, { level: 1 }) as Promise<Buffer>);
}

function serializePayload(payload: unknown): Buffer {
  // Fast-path V8's C++ JSON serializer; only re-run with the JS draft-identifier replacer
  // when the serialized payload actually contains a draft identifier (~<32 hex> or "identifier":"~).
  let body = JSON.stringify(payload);
  if (body.includes("~") && (DRAFT_HEX_RE.test(body) || body.includes('"identifier":"~'))) {
    body = JSON.stringify(payload, hideDraftIdentifiers);
  }
  return Buffer.from(body, "utf8");
}

function cacheKeyFor(url: URL): string {
  if (!url.search) return url.pathname;
  const params: Array<[string, string]> = [];
  for (const [k, v] of url.searchParams) {
    if (k === "token") continue;
    params.push([k, v]);
  }
  if (params.length === 0) return url.pathname;
  params.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  return `${url.pathname}?${params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`;
}

function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  return Boolean(ifNoneMatch && ifNoneMatch.split(",").some((tag) => tag.trim() === etag));
}

/** How long a listed database that would not open is left alone before it is tried again. */
const UNREADABLE_RETRY_MS = 30_000;

export function startUiServer(options: UiServerOptions): UiHandle {
  /** When this server started: `/api/health` reports it, so a restart reads as a new server. */
  const startedAt = new Date().toISOString();
  const build = runningBuild();
  const handleUpdate = updateRoutes(build);
  const pollRuntime = runtimePollReader(build);
  let restartAnnounced: RestartAnnouncement | null = null;
  let closed = false;
  /** Drops the restart that is under way, whichever of its two waits it is in. */
  let cancelRestart: (() => void) | null = null;
  const stores = new Map<string, StoreHandle>();
  /** The list path each hub-mode store was opened from, by slug: what `reconcile` compares. */
  const openedFrom = new Map<string, string>();
  /**
   * Listed workspaces whose database would not open, by slug: the path tried, why, and when.
   * One such database never takes the page down: it is skipped wherever every workspace is
   * read (bootstrap, the poll, every all-workspaces route) and `GET /api/hub/workspaces`
   * reports it `unreadable` with the reason. Tried again on a fresh read of the list (the
   * Workspaces page opening) or once {@link UNREADABLE_RETRY_MS} has passed, never on every
   * poll; {@link reconcile} forgets a record whose row left the list or now points elsewhere.
   */
  const unreadable = new Map<string, { path: string; problem: string; conflict?: StapleError; at: number }>();
  /**
   * The values this server runs with for experiments that apply at the next start: this
   * computer's now, each workspace's when this server opens it (`labs-report.ts`). A change
   * after that reads "on at next start" until this process is started again.
   */
  const labsRunning = new LabsRunningValues();
  labsReport({ home: stapleHome(), workspaces: [], running: labsRunning });
  // An open SQLite handle survives a rename or unlink. Only lend it for the file it opened.
  const openedFiles = new WeakMap<WorkspaceStore, string>();
  function fileIdentity(path: string) {
    try {
      const file = statSync(path, { bigint: true });
      return `${file.dev}:${file.ino}`;
    } catch { return null; }
  }

  let nextHandleSeq = 1;
  function opened(handle: StoreHandle): StoreHandle {
    handle.seq = nextHandleSeq++;
    const identity = fileIdentity(handle.dbPath);
    if (identity) openedFiles.set(handle.store, identity);
    noteLabsServed(labsRunning, stapleHome(), handle.store);
    return handle;
  }

  /**
   * Bounded LRU cache of pre-serialized and pre-compressed GET responses keyed by canonical
   * route + query (without token) and validated by cheap SQLite/hub/config versions before
   * running expensive route handlers.
   */
  interface CachedResponse {
    version: string;
    etag: string | null;
    identity: Buffer;
    br?: Buffer;
    gzip?: Buffer;
    bytes: number;
  }
  const responseCache = new Map<string, CachedResponse>();
  let responseCacheBytes = 0;

  function clearResponseCache(): void {
    responseCache.clear();
    responseCacheBytes = 0;
  }

  function evictResponseCache(neededBytes = 0): void {
    for (const [key, entry] of responseCache) {
      if (responseCache.size < RESPONSE_CACHE_MAX_ENTRIES && responseCacheBytes + neededBytes <= RESPONSE_CACHE_MAX_BYTES) break;
      responseCache.delete(key);
      responseCacheBytes -= entry.bytes;
    }
  }

  function storeCachedResponse(key: string, entry: CachedResponse): void {
    const existing = responseCache.get(key);
    if (existing) {
      responseCache.delete(key);
      responseCacheBytes -= existing.bytes;
    }
    if (entry.bytes > RESPONSE_CACHE_MAX_BYTES / 2) return;
    evictResponseCache(entry.bytes);
    responseCache.set(key, entry);
    responseCacheBytes += entry.bytes;
  }

  function isRequestAborted(req: IncomingMessage, res: ServerResponse): boolean {
    return closed || res.destroyed || res.closed || res.writableEnded || Boolean(req.socket?.destroyed);
  }

  let heavyReadRanInTurn = false;
  let heavyReadResetTimer: ReturnType<typeof setTimeout> | null = null;
  function markHeavyRead(): void {
    heavyReadRanInTurn = true;
    if (heavyReadResetTimer === null) {
      heavyReadResetTimer = setTimeout(() => {
        setImmediate(() => {
          heavyReadResetTimer = null;
          heavyReadRanInTurn = false;
        });
      }, 0);
      heavyReadResetTimer.unref();
    }
  }

  function yieldForIoPoll(): Promise<void> {
    // setTimeout(0) advances to libuv's Timers phase; scheduling setImmediate from there
    // guarantees one full Poll phase runs (processing socket RSTs and /api/health) before
    // resuming in Check.
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        setImmediate(resolve);
      }, 0);
      timer.unref();
    });
  }

  async function yieldIfBusy(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    if (isRequestAborted(req, res)) return true;
    if (heavyReadRanInTurn) {
      await yieldForIoPoll();
      if (isRequestAborted(req, res)) return true;
    }
    return false;
  }
  const staticAssetCache = new Map<
    string,
    { raw: Buffer; compressible: boolean; gzip?: Buffer; br?: Buffer; contentType: string }
  >();
  let cachedIndexHtml: { path: string; mtimeMs: number; body: string } | null = null;

  // Persistent Hub handle for this server lifetime, eliminating repeated openDb + migrateHub
  // + close on every /api/poll and hub route. Reopens automatically if STAPLE_HOME changes.
  let cachedHub: Hub | null = null;
  let cachedHubEntries: WorkspaceEntry[] | null = null;
  let cachedHubDv = -1;
  let cachedHubChanges = -1;
  let cachedHubCheckedAt = 0;

  function sharedHub(): Hub {
    const targetPath = Hub.hubPath();
    if (cachedHub && (!cachedHub.db.isOpen || cachedHub.path !== targetPath)) {
      try {
        cachedHub.close();
      } catch {
        /* already closed */
      }
      cachedHub = null;
      cachedHubEntries = null;
    }
    if (!cachedHub) {
      cachedHub = Hub.open();
      cachedHubEntries = null;
    }
    return cachedHub;
  }

  function sharedHubSafe(): Hub | null {
    try {
      return sharedHub();
    } catch {
      return null;
    }
  }

  function hubEntries(freshAvailability = false): WorkspaceEntry[] {
    const hub = sharedHub();
    const dv = (stmt(hub.db, "PRAGMA data_version").get() as { data_version: number }).data_version;
    const changes = (stmt(hub.db, "SELECT total_changes() AS n").get() as { n: number }).n;
    const now = Date.now();
    if (
      !freshAvailability &&
      cachedHubEntries !== null &&
      dv === cachedHubDv &&
      changes === cachedHubChanges &&
      now - cachedHubCheckedAt < 250
    ) {
      return cachedHubEntries;
    }
    cachedHubEntries = hub.list();
    cachedHubDv = dv;
    cachedHubChanges = changes;
    cachedHubCheckedAt = now;
    reconcile(cachedHubEntries);
    return cachedHubEntries;
  }

  /**
   * The list of workspaces as {@link reconcile} last applied it, and a short digest of it: the
   * `registryVersion` that `/api/bootstrap` and `/api/poll` carry, so every open tab sees the
   * list change (a workspace added, removed, moved, or gone missing) on its next poll.
   */
  let reconciledSignature: string | null = null;
  let registryVersion: string | null = null;

  /**
   * Bring what this server holds open in line with the list of workspaces, without a restart.
   *
   * Runs each time {@link hubEntries} reads the list afresh, which its `data_version` /
   * `total_changes` gate (and the 250 ms availability window) already keeps rare; when the list
   * reads the same as last time it compares one string and returns. Otherwise every workspace
   * that was removed from the list, now points at another database, or whose database is gone
   * from this computer is closed and forgotten: its store (hub mode), its integration store,
   * its poll fingerprint and its pull request discovery state. Newly listed workspaces need
   * nothing here: {@link handleFor} opens them on first use.
   */
  function reconcile(entries: readonly WorkspaceEntry[]): void {
    const signature = entries
      .map((e) => `${e.slug}\u0000${e.prefix}\u0000${e.path}\u0000${e.available ? 1 : 0}`)
      .join("\n");
    if (signature === reconciledSignature) return;
    reconciledSignature = signature;
    clearResponseCache();

    const available = new Map(entries.filter((e) => e.available).map((e) => [e.slug, e]));
    for (const [slug, record] of unreadable) if (available.get(slug)?.path !== record.path) unreadable.delete(slug);
    stampRegistryVersion();
    if (options.hub) {
      for (const [slug, handle] of stores) {
        const entry = available.get(slug);
        if (entry && entry.prefix === handle.prefix && openedFrom.get(slug) === entry.path) continue;
        stores.delete(slug);
        openedFrom.delete(slug);
        forgetHandle(handle);
      }
    }
    const paths = new Set([...available.values()].map((e) => e.path));
    for (const [path, store] of integrationStores) {
      if (paths.has(path)) continue;
      integrationStores.delete(path);
      closeQuietly(store);
    }
  }

  /**
   * `registryVersion`: the list as last reconciled, and which of its databases would not open,
   * so a database that breaks or is mended moves it as an added or removed row does, and every
   * open tab re-reads the list (and bootstrap) on its next poll.
   */
  function stampRegistryVersion(): void {
    const broken = [...unreadable.keys()].sort().join("\n");
    registryVersion = createHash("sha256").update(`${reconciledSignature ?? ""}\u0001${broken}`).digest("base64url").slice(0, 16);
  }

  function coordinationReaders() {
    if (options.hub) allHandles();
    return new Map([...stores.values()].map(peer => [peer.dbPath, peer.store.db]));
  }

  function milestoneReaders() {
    const openByPath = coordinationReaders();
    for (const peer of stores.values()) {
      if (openedFiles.get(peer.store) !== fileIdentity(peer.dbPath)) openByPath.delete(peer.dbPath);
    }
    return { openByPath, borrowedHub: options.hub ? sharedHub().db : undefined };
  }

  function milestoneRequest(store: WorkspaceStore, id: string, readers: ReturnType<typeof milestoneReaders>) {
    const work = milestoneWork([store], id);
    const index = pageRelations(store, readers.openByPath, work, readers.borrowedHub);
    return { index, request: milestoneStandingRequest(index, work, milestoneSnapshots(store, [id])) };
  }

  /**
   * A milestone's page read. Where it stands against its sources (STA-797) needs the revisions
   * read first: `milestoneDetailRead` reads them; a synchronous caller (the drawer's milestone
   * plan) uses what this process last read.
   */
  function milestoneDetail(handle: StoreHandle, ref: string) {
    const readers = milestoneReaders();
    const unified = unifiedWorkflowOn();
    const view = handle.store.milestones({ memberOrigins: unified }).get(ref, readers);
    if (!unified) return view;
    const { index, request } = milestoneRequest(handle.store, view.milestone.id, readers);
    return milestonePage(handle.store, view, index, standingFromMemory(handle.store, request, readers));
  }

  /** Async milestone page read: gather once, read git revisions once, assemble the page once. */
  async function milestoneDetailRead(handle: StoreHandle, ref: string) {
    const readers = milestoneReaders();
    const unified = unifiedWorkflowOn();
    const view = handle.store.milestones({ memberOrigins: unified }).get(ref, readers);
    if (!unified) return view;
    const { index, request } = milestoneRequest(handle.store, view.milestone.id, readers);
    const standing = await readStanding(handle.store, request, readers)
      .catch(() => standingFromMemory(handle.store, request, readers));
    return milestonePage(handle.store, view, index, standing);
  }

  /** Read a milestone's source revisions off the database, so its synchronous page read sees them. */
  async function primeMilestoneStanding(handle: StoreHandle, id: string): Promise<void> {
    if (!unifiedWorkflowOn()) return;
    const readers = milestoneReaders();
    const { request } = milestoneRequest(handle.store, id, readers);
    await loadRevisions(gatherStanding(handle.store, request, readers));
  }

  function openStoreMap(): Map<string, WorkspaceStore> {
    const map = new Map<string, WorkspaceStore>();
    for (const h of stores.values()) map.set(h.slug, h.store);
    return map;
  }

  // 32 random bytes, base64url so it survives a query string untouched. This module
  // never persists it; the CLI may pass a token it keeps in a 0600 file so that
  // bookmarks survive restarts.
  const token = options.token ?? randomBytes(32).toString("base64url");
  const tokenBytes = Buffer.from(token);

  function closeQuietly(store: WorkspaceStore): void {
    try {
      store.db.close();
    } catch {
      /* already closed */
    }
  }

  /** Close a store this server no longer serves, and drop everything kept about it. */
  function forgetHandle(handle: StoreHandle): void {
    closeQuietly(handle.store);
    fpCache.delete(handle.dbPath);
    lastDiscovery.delete(handle.dbPath);
    discoveryRuns.delete(handle.dbPath);
    clearResponseCache();
  }

  /** Whether `handle` is still one this server serves (not evicted by {@link reconcile}). */
  function stillServed(handle: StoreHandle): boolean {
    for (const held of stores.values()) if (held === handle) return true;
    return false;
  }

  /**
   * Hub mode: open every available workspace on the list that is not open yet, and answer the
   * available entries that are open. Never throws for an empty list: zero workspaces is a state
   * the page boots into, not an error. Nor for a database that will not open: that row is left
   * out here (and reported by `GET /api/hub/workspaces`), so the others are still served.
   */
  function openListed(freshAvailability = false): WorkspaceEntry[] {
    const entries = hubEntries(freshAvailability).filter((e) => e.available);
    return entries.filter((entry) => !("problem" in openEntry(entry)));
  }

  /**
   * Hub mode: the store for one available row, opened on first use, or why its database will
   * not open (kept in {@link unreadable}, so a broken database is not reopened on every read).
   */
  function openEntry(entry: WorkspaceEntry, retry = false): StoreHandle | { problem: string } {
    const held = stores.get(entry.slug);
    if (held) return held;
    const failed = unreadable.get(entry.slug);
    if (failed && failed.path === entry.path && !retry && Date.now() - failed.at < UNREADABLE_RETRY_MS) return { problem: failed.problem };
    try {
      const ws = openWorkspace(entry.path);
      const handle = opened({ slug: entry.slug, prefix: entry.prefix, store: ws.store, dbPath: ws.dbPath });
      stores.set(entry.slug, handle);
      openedFrom.set(entry.slug, entry.path);
      if (unreadable.delete(entry.slug)) stampRegistryVersion();
      return handle;
    } catch (error) {
      const known = unreadable.has(entry.slug);
      const problem = rememberProblem(entry, error);
      if (!known) stampRegistryVersion();
      return { problem };
    }
  }

  function rememberProblem(entry: WorkspaceEntry, error: unknown): string {
    const problem = error instanceof Error ? error.message : String(error);
    const conflict = error instanceof StapleError && error.code === "conflict" ? error : undefined;
    unreadable.set(entry.slug, { path: entry.path, problem, conflict, at: Date.now() });
    return problem;
  }

  /** One workspace's whole dependency graph, as `/api/graph` answers it off the hub. */
  function workspaceGraph(handle: StoreHandle) {
    const issues = handle.store.listGraphNodes({ includeResolved: true });
    /**
     * `parent`, for the graph's epic clusters (G3).
     *
     * IT IS THE PARENT'S IDENTIFIER, NOT `issue.parentId`. Every id in this
     * payload — node ids, both ends of every edge — is an identifier (`STA-12`),
     * while `parentId` is the internal uuid. Sending the uuid would give the
     * client a foreign key that joins to nothing in the document it arrived in.
     *
     * The map is built from the rows this route already read, so grouping the
     * whole graph by epic costs one extra pass over a list we have in hand and
     * no second query. A parent outside the list cannot happen (the list is
     * unfiltered), but `?? null` keeps a missing one as "no parent" — an
     * ungrouped node — rather than a dangling cluster key.
     *
     * Additive: every field that was here is still here, unchanged. On All
     * workspaces the route answers `Hub.graph()` instead, which builds the same
     * shape, parents included, workspace by workspace.
     */
    const identifierOf = new Map(issues.map((issue) => [issue.id, issue.identifier]));
    return {
      nodes: issues.map((issue) => ({
        id: issue.identifier,
        workspace: handle.slug,
        title: issue.title,
        status: issue.status,
        // Both graph producers send this one (STA-124) — see the note in
        // Hub.graph(). Unlike `parent`, there is no degraded branch.
        kind: issue.kind,
        parent: issue.parentId ? (identifierOf.get(issue.parentId) ?? null) : null,
      })),
      edges: handle.store.edges().map((edge) => ({ from: edge.blocker, to: edge.blocked, cross: false })),
    };
  }

  /**
   * The workspace a request acts on.
   *
   * In hub mode a request names it (`ws`). One that names none resolves only when this
   * computer lists exactly one available workspace; with none or several it is refused as
   * `validation` naming `ws`, rather than acting on whichever workspace sorts first.
   */
  function handleFor(slug?: string): StoreHandle {
    if (options.hub) {
      const entries = openListed();
      if (slug === undefined || slug === "") {
        if (entries.length === 1) return stores.get(entries[0]!.slug)!;
        throw new StapleError(
          "validation",
          entries.length === 0
            ? "No workspace is on this computer's list yet; add one first."
            : `This server shows ${entries.length} workspaces: name one with ws (${entries.map((e) => e.slug).join(", ")}).`,
          { field: "ws", workspaces: entries.map((e) => e.slug) },
        );
      }
      const handle = stores.get(slug);
      if (!handle) {
        const failed = unreadable.get(slug);
        if (failed?.conflict) throw failed.conflict;
        const problem = failed?.problem;
        throw new StapleError("not_found", problem === undefined ? `No available workspace "${slug}"` : `Workspace "${slug}" cannot be opened: ${problem}`);
      }
      return handle;
    }
    let handle = stores.get("__single__");
    if (!handle) {
      const ws = resolveWorkspace({ db: options.db, ws: options.ws });
      handle = opened({
        slug: ws.store.slug,
        prefix: ws.store.prefix,
        store: ws.store,
        dbPath: ws.dbPath,
      });
      stores.set("__single__", handle);
    }
    return handle;
  }

  /**
   * The workspaces integration scope reads: every available one this machine's hub knows, even when
   * this server shows a single workspace, so an unmapped workspace inherits what the computer maps
   * exactly as the CLI and MCP do. The served workspace reuses its own handle.
   */
  const incoming = new IncomingIssues(new IssueInbox(
    () => allHandles().map(({ slug, store }) => ({ slug, store })),
    new IntegrationOperations(null, { factories: options.discoveryFactories }), integrationWorkspaces,
  ));
  const integrationStores = new Map<string, WorkspaceStore>();
  /** Who records what came of a stage: the page's person under their own name, or the agent the body names. */
  function stageRecorder(store: WorkspaceStore, body: Record<string, unknown>): OutcomeRecorder {
    const { person } = pageDecision(body);
    const actor = person ? personActor(body.actor === "ui" ? {} : body) : bodyActor(body);
    return { actor, person, operations: () => new IntegrationOperations(store, { workspaces: integrationWorkspaces, factories: options.discoveryFactories }) };
  }
  function integrationWorkspaces(): Array<{ slug: string; store: WorkspaceStore }> {
    if (options.hub) return allHandles().map((h) => ({ slug: h.slug, store: h.store }));
    const current = handleFor();
    const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };
    const served = real(current.dbPath);
    try {
      const entries = hubEntries().filter((e) => e.available);
      const listed = entries.flatMap((entry) => {
        if (real(entry.path) === served) return [{ slug: entry.slug, store: current.store }];
        let store = integrationStores.get(entry.path);
        if (!store) {
          const failed = unreadable.get(entry.slug);
          if (failed && failed.path === entry.path && Date.now() - failed.at < UNREADABLE_RETRY_MS) return [];
          try {
            store = openWorkspace(entry.path).store;
          } catch (error) {
            // Its database will not open: the others still answer, and it is not retried at once.
            rememberProblem(entry, error);
            return [];
          }
          unreadable.delete(entry.slug);
          integrationStores.set(entry.path, store);
        }
        return [{ slug: entry.slug, store }];
      });
      return listed.some((w) => w.store === current.store) ? listed : [{ slug: current.slug, store: current.store }, ...listed];
    } catch {
      return [{ slug: current.slug, store: current.store }]; // no hub on this machine: this workspace is all there is
    }
  }

  /**
   * The store an integration request acts on: the workspace it names, else this server's one.
   * On an all-workspaces server showing none or several, no store: connections, their health
   * and containers belong to this computer (`IntegrationOperations` answers those without a
   * workspace, and refuses the rest as `validation`).
   */
  function integrationStoreFor(slug: string | undefined): WorkspaceStore | null {
    if (!options.hub || (slug !== undefined && slug !== "")) return handleFor(slug).store;
    const entries = openListed();
    return entries.length === 1 ? stores.get(entries[0]!.slug)!.store : null;
  }

  function allHandles(): StoreHandle[] {
    if (!options.hub) return [handleFor()];
    return openListed().map((entry) => stores.get(entry.slug)!);
  }

  /**
   * The workspaces an Analytics read covers (`scope` on `/api/analytics*`): one named
   * workspace, or `hub` (the default in hub mode) for every workspace this machine's hub
   * registers. A registered workspace that cannot be opened is still named, `available:
   * false`, so the page can say its figures are missing rather than silently smaller.
   */
  function analyticsScope(wanted: string | null): AnalyticsScope {
    const one = (handle: StoreHandle): AnalyticsScope => ({
      kind: "workspace",
      sources: [{ slug: handle.slug, prefix: handle.prefix, db: handle.store.db }],
      refs: [{ slug: handle.slug, prefix: handle.prefix, available: true }],
    });
    if (!options.hub) return one(handleFor());
    if (wanted !== null && wanted !== "" && wanted !== "hub") return one(handleFor(wanted));
    openListed(true);
    const entries = hubEntries();
    const opened = entries.map((entry) => ({ entry, handle: entry.available ? stores.get(entry.slug) : undefined }));
    return {
      kind: "hub",
      sources: opened.flatMap(({ handle }) => (handle ? [{ slug: handle.slug, prefix: handle.prefix, db: handle.store.db }] : [])),
      refs: opened.map(({ entry, handle }) => ({ slug: entry.slug, prefix: entry.prefix, available: handle !== undefined })),
    };
  }

  /** Every open workspace that could hold the cost model: the hub's available ones, or the one. */
  function costModelCandidates(): HomeCandidate[] {
    return allHandles().map((handle) => ({ slug: handle.slug, prefix: handle.prefix, store: handle.store }));
  }

  /** The workspace an Analytics scope is about, for the cost model's suggested home; null for the hub. */
  function scopeSlugOf(scope: AnalyticsScope): string | null {
    return scope.kind === "workspace" ? (scope.refs[0]?.slug ?? null) : null;
  }

  /** The one cost model, as a read about `scope` sees it. */
  function costModelFor(scope: AnalyticsScope) {
    return readCostModel(costModelCandidates(), scopeSlugOf(scope));
  }

  /** The period part of an Analytics query string. */
  function analyticsQuery(query: URLSearchParams) {
    return {
      from: query.get("from") ?? undefined,
      to: query.get("to") ?? undefined,
      tz: query.get("tz") ?? undefined,
      bucket: query.get("bucket") ?? undefined,
      now: nowIso(),
    };
  }

  /** The workspace's `queue.policy`, which every queue answer carries so a page can say it. */
  function queuePolicyOf(handle: StoreHandle): QueuePolicy {
    return handle.store.getSetting("queue.policy") as QueuePolicy;
  }

  /**
   * One workspace's queue listing, as `GET /api/queue` answers it: the `{revision, entries,
   * effective}` view every surface shares, plus the policy. `pickup=1` asks for the member
   * rung `queue next` applies (`assigned_to_other_member`), so a page whose next pick skips
   * another member's ticket can show the row it skipped and the store's reason for it.
   */
  function queueListing(handle: StoreHandle, params: URLSearchParams) {
    return {
      ...withOrigins(handle.store, handle.store.queue().view({ all: params.get("all") === "1", ...queueReader(handle, params) })),
      policy: queuePolicyOf(handle),
      followUps: handle.store.getSetting("queue.followUps"),
    };
  }

  /** Whose eligibility a queue read answers for: the actor asking, and the member rung with `pickup=1`. */
  function queueReader(handle: StoreHandle, params: URLSearchParams) {
    return { actor: queryActor(params.get("actor")), pickup: params.get("pickup") === "1" ? handle.store.members() : null };
  }

  /** One workspace's section of `GET /api/queues`. */
  function queueSection(handle: StoreHandle, params: URLSearchParams) {
    return { slug: handle.slug, prefix: handle.prefix, ...queueListing(handle, params) };
  }

  /** The same workspace as `summary=1` answers it. */
  function queueNumbers(handle: StoreHandle, params: URLSearchParams) {
    return workspaceQueueSummary(handle, handle.store.queue().effectiveQueue({ ...queueReader(handle, params), summaryOnly: true }));
  }

  /**
   * Where each local row came from (`origin_kind`, `origin_id`), so the Queue can word a
   * `source_review` row as a review rather than as work. A foreign row is another workspace's
   * and is left as it is; a field core already set wins.
   */
  function withOrigins<View extends { effective: Array<{ issueId: string; foreign?: boolean }> }>(store: WorkspaceStore, view: View): View {
    const ids = view.effective.filter((row) => !row.foreign).map((row) => row.issueId);
    if (!ids.length) return view;
    const rows = store
      .stmt("SELECT id, origin_kind, origin_id FROM issues WHERE id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(ids)) as Array<{ id: string; origin_kind: string; origin_id: string | null }>;
    const origins = new Map(rows.map((row) => [row.id, { originKind: row.origin_kind, originId: row.origin_id }]));
    return {
      ...view,
      effective: view.effective.map((row) => {
        const origin = row.foreign ? undefined : origins.get(row.issueId);
        return origin ? { ...origin, ...row } : row;
      }),
    };
  }

  function readCacheVersion(
    targets: readonly StoreHandle[],
    opts: { includeHub?: boolean; includeMembers?: boolean; includeUnified?: boolean; includeClockWhenStarted?: boolean } = {},
  ): string {
    let hasStarted = false;
    const parts = targets.map((h) => {
      const fp = workspaceFpEntry(h);
      if (fp.hasStarted) hasStarted = true;
      let part = `${h.seq ?? 0}:${fp.dataVersion}:${fp.totalChanges}:${fp.dbPart}`;
      if (opts.includeMembers && fp.repositoryId !== null) {
        try {
          const stat = statSync(membersCachePath(stapleHome(), fp.repositoryId), { throwIfNoEntry: false });
          if (stat) part += `:m${Math.floor(stat.mtimeMs)}`;
        } catch {
          /* ignore */
        }
      }
      return part;
    });
    let version = parts.join("|");
    if (opts.includeHub) {
      if (options.hub) {
        const hub = sharedHubSafe();
        if (hub) {
          const dv = (stmt(hub.db, "PRAGMA data_version").get() as { data_version: number }).data_version;
          const ch = (stmt(hub.db, "SELECT total_changes() AS n").get() as { n: number }).n;
          version += `|h${dv}:${ch}|r${registryVersion ?? ""}`;
        }
      } else {
        version += hubFingerprint(targets[0]);
      }
    }
    if (opts.includeUnified) {
      version += `|u${unifiedWorkflowOn() ? 1 : 0}${configFingerprint()}`;
    }
    if (opts.includeClockWhenStarted && hasStarted) {
      // Claim heldSeconds / idleSeconds tick once per second while work is started.
      version += `|s${Math.floor(Date.now() / 1000)}`;
    }
    return version;
  }

  async function serveCachedEntry(req: IncomingMessage, res: ServerResponse, cacheKey: string, entry: CachedResponse): Promise<void> {
    if (isRequestAborted(req, res)) return;
    const meta = REQ_META.get(res);
    if (entry.etag && etagMatches(meta?.ifNoneMatch ?? null, entry.etag)) {
      res.writeHead(304, {
        "content-type": "application/json; charset=utf-8",
        etag: entry.etag,
        "cache-control": "no-cache",
        vary: "accept-encoding",
      });
      res.end();
      return;
    }

    const outHeaders: Record<string, string> = { "content-type": "application/json; charset=utf-8" };
    if (entry.etag) {
      outHeaders["etag"] = entry.etag;
      outHeaders["cache-control"] = "no-cache";
    }
    if (meta && entry.identity.length >= COMPRESS_MIN_BYTES) {
      outHeaders["vary"] = "accept-encoding";
      const encoding = pickEncoding(meta.acceptEncoding);
      if (encoding !== null) {
        let compressed = encoding === "br" ? entry.br : entry.gzip;
        if (!compressed) {
          compressed =
            entry.identity.length >= ASYNC_COMPRESS_MIN_BYTES
              ? await compressBufferAsync(entry.identity, encoding)
              : compressBufferSync(entry.identity, encoding);
          if (isRequestAborted(req, res)) return;
          if (encoding === "br") entry.br = compressed;
          else entry.gzip = compressed;
          if (responseCache.get(cacheKey) === entry) {
            entry.bytes += compressed.length;
            responseCacheBytes += compressed.length;
            if (responseCacheBytes > RESPONSE_CACHE_MAX_BYTES) {
              // Keep this entry hot while evicting older entries if compression pushed past budget.
              responseCache.delete(cacheKey);
              responseCacheBytes -= entry.bytes;
              if (entry.bytes <= RESPONSE_CACHE_MAX_BYTES / 2) {
                evictResponseCache(entry.bytes);
                responseCache.set(cacheKey, entry);
                responseCacheBytes += entry.bytes;
              }
            }
          }
        }
        outHeaders["content-encoding"] = encoding;
        res.writeHead(200, outHeaders);
        res.end(compressed);
        return;
      }
    }

    res.writeHead(200, outHeaders);
    res.end(entry.identity);
  }

  async function tryServeCached(
    req: IncomingMessage,
    res: ServerResponse,
    cacheKey: string,
    version: string,
    etagOnly = false,
  ): Promise<boolean> {
    if (isRequestAborted(req, res)) return true;
    const entry = responseCache.get(cacheKey);
    if (!entry || entry.version !== version) return false;
    if (etagOnly) {
      const meta = REQ_META.get(res);
      if (!entry.etag || !etagMatches(meta?.ifNoneMatch ?? null, entry.etag)) return false;
    }
    // Touch LRU order.
    responseCache.delete(cacheKey);
    responseCache.set(cacheKey, entry);
    await serveCachedEntry(req, res, cacheKey, entry);
    return true;
  }

  async function sendCachedJson(
    req: IncomingMessage,
    res: ServerResponse,
    cacheKey: string,
    version: string,
    payload: unknown,
  ): Promise<void> {
    if (isRequestAborted(req, res)) return;
    const buf = serializePayload(payload);
    const etag = buf.length >= ETAG_MIN_BYTES ? `W/"${createHash("sha256").update(buf).digest("base64url").slice(0, 22)}"` : null;
    const entry: CachedResponse = { version, etag, identity: buf, bytes: buf.length };
    storeCachedResponse(cacheKey, entry);
    await serveCachedEntry(req, res, cacheKey, entry);
  }

  function json(res: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void {
    const meta = REQ_META.get(res);
    if (meta && isRequestAborted(meta.req, res)) return;
    const buf = serializePayload(payload);
    const outHeaders: Record<string, string> = { "content-type": "application/json; charset=utf-8", ...headers };

    // A poll always has a validator so tabs can cheaply detect runtime changes.
    if (meta && meta.method === "GET" && status === 200 && (meta.pathname === "/api/poll" || buf.length >= ETAG_MIN_BYTES)) {
      const etag = `W/"${createHash("sha256").update(buf).digest("base64url").slice(0, 22)}"`;
      outHeaders["etag"] = etag;
      outHeaders["cache-control"] ??= "no-cache";
      if (etagMatches(meta.ifNoneMatch, etag)) {
        outHeaders["vary"] = "accept-encoding";
        res.writeHead(304, outHeaders);
        res.end();
        return;
      }
    }

    if (meta && buf.length >= COMPRESS_MIN_BYTES) {
      outHeaders["vary"] = "accept-encoding";
      const encoding = pickEncoding(meta.acceptEncoding);
      if (encoding !== null) {
        if (buf.length >= ASYNC_COMPRESS_MIN_BYTES) {
          void compressBufferAsync(buf, encoding)
            .then((compressed) => {
              if (isRequestAborted(meta.req, res)) return;
              outHeaders["content-encoding"] = encoding;
              res.writeHead(status, outHeaders);
              res.end(compressed);
            })
            .catch(() => {
              if (isRequestAborted(meta.req, res)) return;
              res.writeHead(status, outHeaders);
              res.end(buf);
            });
          return;
        }
        const compressed = compressBufferSync(buf, encoding);
        outHeaders["content-encoding"] = encoding;
        res.writeHead(status, outHeaders);
        res.end(compressed);
        return;
      }
    }

    res.writeHead(status, outHeaders);
    res.end(buf);
  }

  /** Same envelope shape as errorEnvelope(), for the codes HTTP owns rather than the core. */
  function deny(
    res: ServerResponse,
    status: number,
    code: string,
    message: string,
    headers: Record<string, string> = {},
  ): void {
    json(res, status, { error: message, message, code, retryable: false }, headers);
  }

  /**
   * Three accepted transports. The custom header is the load-bearing one: a
   * cross-origin page cannot set it without a CORS preflight we never answer.
   * Bearer is for conventional clients, ?token= is for curl and for the page's
   * own first load.
   */
  function presentedToken(req: IncomingMessage, url: URL): string | null {
    const header = req.headers["x-staple-token"];
    if (typeof header === "string" && header) return header;
    const auth = req.headers.authorization;
    if (typeof auth === "string" && auth.startsWith("Bearer ")) return auth.slice(7);
    return url.searchParams.get("token");
  }

  /** THE token comparison, constant-time, for every place a request presents one. */
  function tokenMatches(presented: string | null | undefined): boolean {
    if (!presented) return false;
    const bytes = Buffer.from(presented);
    return bytes.length === tokenBytes.length && timingSafeEqual(bytes, tokenBytes);
  }

  function authorized(req: IncomingMessage, url: URL): boolean {
    return tokenMatches(presentedToken(req, url));
  }

  /** Read from the live socket so --port 0 (tests) reports the port it actually got. */
  function boundPort(): number {
    const address = server.address();
    return typeof address === "object" && address ? address.port : options.port;
  }

  /**
   * An absent Origin is allowed: curl and the CLI never send one, and the token
   * already gated the request. A browser always sends Origin on a cross-origin
   * POST, which is precisely the case being rejected here. localhost is accepted
   * alongside 127.0.0.1 because both name the loopback socket this server is
   * bound to — an attacker's page is on neither.
   */
  /** The page origins this server accepts writes from: its own loopback socket, by either name. */
  function writeOrigins(): string[] {
    const port = boundPort();
    return [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  }

  /**
   * Whether the page that sent `req` is open from somewhere other than this server's own
   * loopback origin. A page's own reads are same-origin GETs, which carry no Origin, and the
   * page sends no Referer (`no-referrer`), and the tailnet forwarder rewrites Host to loopback;
   * so the page says where it is open (`X-Staple-Page-Origin`, its `location.origin`), and a
   * request's Origin answers when it has one. A display hint only: it opens nothing, so a
   * spoofed value costs nothing. A request with neither (curl, the CLI) is local.
   */
  function viewedRemotely(req: IncomingMessage): boolean {
    const said = req.headers["x-staple-page-origin"];
    const origin = typeof said === "string" && said !== "" ? said : req.headers.origin;
    return typeof origin === "string" && origin !== "" && origin !== "null" && !writeOrigins().includes(origin);
  }

  /**
   * Whether this computer itself sent `req`: over loopback, to a loopback name, and neither from
   * a page open on another device nor through a forwarder that says whom it speaks for.
   */
  function fromThisComputer(req: IncomingMessage): boolean {
    const address = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    const forwarded = ["forwarded", "x-forwarded-for", "x-forwarded-host"].some((name) => req.headers[name] !== undefined);
    return isLoopbackHost(address) && isLoopbackHost(req.headers.host) && !forwarded && !viewedRemotely(req);
  }

  /**
   * `POST /api/update/restart`: the updater asking this server to make way for the runtime it
   * selected. The answer goes out first, then the announcement stands for a moment, then the
   * server finishes what it is doing and the process ends. A server that cannot restart itself
   * announces nothing and keeps serving: its pages would wait for an update that never comes.
   */
  async function restartForUpdate(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const header = req.headers["x-staple-token"];
    if (typeof header !== "string" || !tokenMatches(header) || !fromThisComputer(req)) {
      deny(res, 403, "forbidden", "A restart can only be asked for from this computer, with the UI token in X-Staple-Token.");
      return;
    }
    let body: Record<string, unknown> | null;
    try {
      body = await readBody(req);
    } catch (error) {
      if (error instanceof StapleError && error.code === "payload_too_large") throw error;
      body = null;
    }
    const { targetVersion, targetCommit = null, startedAt: asked = new Date().toISOString() } = body ?? {};
    if (typeof targetVersion !== "string" || targetVersion === "" || (targetCommit !== null && typeof targetCommit !== "string") || typeof asked !== "string") {
      deny(res, 400, "validation", "Expected { targetVersion, targetCommit?, startedAt? }.");
      return;
    }
    const end = options.restart?.plan() ?? null;
    const reply: RestartReply = {
      ok: true,
      supervised: options.restart?.supervised ?? false,
      restarting: end !== null,
      pid: process.pid,
    };
    if (end !== null && restartAnnounced === null && !closed) {
      restartAnnounced = { targetVersion, targetCommit, startedAt: asked };
      const grace = setTimeout(() => stopAccepting(end), options.restart?.graceMs ?? RESTART_GRACE_MS);
      cancelRestart = () => clearTimeout(grace);
    }
    json(res, 202, reply);
  }

  /** Close the listening socket, let the requests in progress finish within a bound, then `done`. */
  function stopAccepting(done: () => void): void {
    const idle = setInterval(() => server.closeIdleConnections(), 25);
    let settled = false;
    const settle = () => {
      settled = true;
      clearInterval(idle);
      clearTimeout(limit);
    };
    const finish = () => {
      if (settled) return;
      settle();
      done();
    };
    const limit = setTimeout(finish, RESTART_DRAIN_MS);
    // Closing the server drops its connections, which would otherwise finish the drain.
    cancelRestart = settle;
    server.close(finish);
  }

  /**
   * The door a one-workspace page shows to the rest: where this computer's page for every
   * workspace is, as `/api/bootstrap` `allWorkspaces` carries it. Null on an all-workspaces
   * server (this is it) and when none is running; otherwise `{ url, reachable }`.
   *
   * Running means a server this home's records name (every `staple open` writes one,
   * `running-server.ts`) answers `/api/health` as a page for every workspace, asked with the
   * home's UI token, the one this page already holds when `staple open` started both, so the
   * link needs no second sign-in. Only recorded ports are asked: a page booting never knocks
   * on a port nothing in this home claims.
   *
   * The address is built from the asking page's own host, so it is one that page can open:
   * a page on this computer gets the same loopback name it was opened at. A page open from
   * another device gets `reachable: false`, "running, not reachable from here": every staple
   * server binds 127.0.0.1 only, so the other page is not on any address that device can
   * reach unless something forwards it, and the server cannot see a forward.
   *
   * Concurrent boots share one probe; nothing is cached, so "Check again" checks again.
   */
  let doorProbe: Promise<RunningServer | null> | null = null;
  let doorHungCache: { key: string; until: number; refreshing: boolean } | null = null;
  async function allWorkspacesDoor(req: IncomingMessage): Promise<{ url: string; reachable: boolean } | null> {
    if (options.hub) return null;
    const home = stapleHome();
    const hubRecords = readServerRecords(home).filter((record) => record.mode === "hub");
    if (hubRecords.length === 0) {
      doorHungCache = null;
      return null;
    }
    const key = `${home}\0${hubRecords.map((r) => `${r.pid}:${r.port}`).sort().join(",")}`;
    const now = Date.now();
    if (doorHungCache && doorHungCache.key === key && now < doorHungCache.until) {
      if (!doorHungCache.refreshing) {
        doorHungCache.refreshing = true;
        const authToken = readHomeUiToken(home) ?? token;
        void findAllWorkspacesServer({ home, token: authToken, ports: [], timeoutMs: DOOR_PROBE_TIMEOUT_MS })
          .then((found) => {
            if (found !== null && doorHungCache?.key === key) doorHungCache = null;
          })
          .catch(() => {})
          .finally(() => {
            if (doorHungCache?.key === key) doorHungCache.refreshing = false;
          });
      }
      return null;
    }
    doorProbe ??= (async () => {
      const started = Date.now();
      const found = await findAllWorkspacesServer({
        home,
        token: readHomeUiToken(home) ?? token,
        ports: [],
        timeoutMs: DOOR_PROBE_TIMEOUT_MS,
      });
      if (found === null && Date.now() - started >= DOOR_PROBE_TIMEOUT_MS - 5) {
        doorHungCache = { key, until: Date.now() + DOOR_HUNG_TTL_MS, refreshing: false };
      } else {
        doorHungCache = null;
      }
      return found;
    })().finally(() => {
      doorProbe = null;
    });
    const found = await doorProbe;
    if (found === null) return null;
    if (viewedRemotely(req)) {
      const said = req.headers["x-staple-page-origin"];
      const origin = typeof said === "string" && said !== "" ? said : req.headers.origin;
      return { url: `http://${doorHost(origin)}:${found.port}/`, reachable: false };
    }
    // Every staple server binds 127.0.0.1, so `[::1]` would not connect: name it by its IPv4.
    const asked = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
    const local = asked === "localhost" || asked === "127.0.0.1" ? asked : isLoopbackHost(asked) ? "127.0.0.1" : "localhost";
    return { url: `http://${local}:${found.port}/`, reachable: true };
  }

  /**
   * THE WRITE RULE. A write is accepted when EITHER holds:
   *
   *   1. its Origin is absent (curl, the CLI) or this server's own loopback page; or
   *   2. it carries the UI token in the `X-Staple-Token` HEADER.
   *
   * (2) is what lets the page write when it is opened through a forwarder that keeps the
   * browser's own Origin: a phone on the tailnet, whose page holds the token because the
   * forwarder rewrites Host to loopback and the page is seeded (or because it was opened
   * with `?token=`). It is safe for the reason the header is load-bearing on reads: a
   * cross-site page cannot set a custom header without a CORS preflight, and this server
   * answers no preflight with a grant (it sets no CORS header anywhere; an
   * OPTIONS is refused by the token gate or the method gate like any other method), so a
   * forged form or `fetch` from another site arrives without it and is still refused.
   *
   * Only the header counts here. `?token=` and `Authorization: Bearer` open the READ gate
   * for curl and agents, but a query string can ride a plain cross-site form POST with no
   * preflight, so it must never stand in for the header on a write. The compare is the
   * same constant-time one the read gate uses.
   */
  function writeAllowed(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin || writeOrigins().includes(origin)) return true;
    const header = req.headers["x-staple-token"];
    return typeof header === "string" && tokenMatches(header);
  }

  /**
   * The machine's global settings with provenance, read fresh per request from
   * `<home>/config.json` — a file another process may have just rewritten. A
   * corrupt file surfaces as the config module's own refusal rather than as a
   * silently-default envelope, matching `staple config`.
   */
  function globalSettings(): {
    path: string;
    present: boolean;
    values: Record<string, ReturnType<typeof settingValueView>>;
  } {
    const loaded = readConfig(stapleHome());
    const explicit = new Set(loaded.explicitKeys);
    const config = loaded.config as unknown as Record<string, unknown>;
    return {
      path: loaded.path,
      present: loaded.present,
      values: Object.fromEntries(
        settingDefinitionsFor("global").map((definition) => {
          const field = definition.configKey!;
          return [
            definition.key,
            settingValueView(definition, config[field], explicit.has(field) ? "config" : "default"),
          ];
        }),
      ),
    };
  }

  /**
   * The pull requests of each open ticket's branch, looked for on the poll the page already
   * runs: in the background, never awaited, at most once per poll interval per workspace and
   * never twice at once (`discoveryRuns`). What it links changes the database, so the next
   * fingerprint differs and the page refetches. A failure is the connection's health, which
   * Settings shows, and the run's report is kept so the ticket detail can say why its branch has
   * no pull request (`lastDiscovery`); nothing here can fail the poll.
   */
  function schedulePullRequestDiscovery(h: StoreHandle): void {
    discoveryRuns
      .check(h.dbPath, async () => {
        // Yield out of the synchronous /api/poll handler before reading SQLite or invoking gh.
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (closed || !stillServed(h)) return Date.now();
        try {
          const report = await new IntegrationOperations(h.store, { workspaces: integrationWorkspaces, factories: options.discoveryFactories }).discover({ actor: DISCOVERY_ACTOR });
          // Removed from the list while it ran: what it found is about a workspace no longer served.
          if (stillServed(h)) rememberDiscovery(h.dbPath, report);
        } catch {
          // A closed store or an unexpected read: the next interval tries again, and the last
          // run's reason is no longer known to hold.
          if (stillServed(h)) forgetDiscovery(h.dbPath);
        }
        return Date.now();
      })
      .catch(() => {});
  }

  /**
   * Each workspace's last background discovery report, keyed by its database, with a revision
   * that moves only when what it can explain changes: which tickets came back with no pull
   * request, the note and the failures. The reason lives here, not in the database, so the
   * fingerprint carries the revision and an open detail refetches when the reason appears.
   */
  const lastDiscovery = new Map<string, { report: DiscoveryReport | undefined; outcome: string; revision: number }>();
  // Before any run, nothing is explained: a first run that explains nothing leaves the fingerprint alone.
  const NOTHING_EXPLAINED = discoveryOutcome({ tickets: [], linked: [], refreshed: 0, failures: [], note: null });
  function rememberDiscovery(dbPath: string, report: DiscoveryReport | undefined): void {
    const outcome = report ? discoveryOutcome(report) : NOTHING_EXPLAINED;
    const previous = lastDiscovery.get(dbPath) ?? { outcome: NOTHING_EXPLAINED, revision: 0 };
    lastDiscovery.set(dbPath, { report, outcome, revision: previous.outcome === outcome ? previous.revision : previous.revision + 1 });
  }
  function forgetDiscovery(dbPath: string): void {
    if (lastDiscovery.get(dbPath)?.report) rememberDiscovery(dbPath, undefined);
  }

  interface WorkspaceFpCache {
    dataVersion: number;
    totalChanges: number;
    dbPart: string;
    hasStarted: boolean;
    liveRunIds: string[];
    repositoryId: string | null;
    producerIds: string[];
    hasMilestoneWork: boolean;
  }
  const fpCache = new Map<string, WorkspaceFpCache>();

  function workspaceFpEntry(h: StoreHandle): WorkspaceFpCache {
    const dv = (h.store.stmt("PRAGMA data_version").get() as { data_version: number }).data_version;
    const changes = (h.store.stmt("SELECT total_changes() AS n").get() as { n: number }).n;
    const cached = fpCache.get(h.dbPath);
    if (cached && cached.dataVersion === dv && cached.totalChanges === changes) return cached;

    const events = h.store.stmt("SELECT COALESCE(MAX(seq),0) AS s FROM events").get() as { s: number };
    const issues = h.store
      // The count of what a page shows; the newest change of any row, so a void or a restore moves it.
      .stmt(`SELECT COALESCE(SUM(${visibleSql(h.store.db)}),0) AS c, COALESCE(MAX(updated_at),'') AS u FROM issues`)
      .get() as { c: number; u: string };
    const comments = h.store.stmt("SELECT COUNT(*) AS c FROM comments").get() as { c: number };
    const settings = h.store.stmt("SELECT value FROM meta WHERE key = 'settings_revision'").get() as
      | { value: string }
      | undefined;
    const started = h.store
      .getStatuses()
      .filter((status) => STARTED_CATEGORIES.includes(status.category))
      .map((status) => status.id);
    const hasStarted =
      started.length > 0 &&
      (
        h.store.db
          .prepare(`SELECT EXISTS(SELECT 1 FROM issues WHERE status IN (${started.map(() => "?").join(", ")})) AS any`)
          .get(...started) as { any: number }
      ).any === 1;
    const liveRunIds = (
      h.store
        .stmt(`SELECT id FROM runs WHERE state IN (${LIVE_RUN_STATES.map(() => "?").join(", ")}) ORDER BY id`)
        .all(...LIVE_RUN_STATES) as Array<{ id: string }>
    ).map((r) => r.id);
    const repositoryId = readStoredRepositoryId(h.store.db);

    const entry: WorkspaceFpCache = {
      dataVersion: dv,
      totalChanges: changes,
      dbPart: `db${dv}:${changes}:${events.s}:${issues.c}:${issues.u}:${comments.c}:s${settings?.value ?? "0"}`,
      hasStarted,
      liveRunIds,
      repositoryId,
      hasMilestoneWork: !options.hub && !!h.store.stmt(
        `SELECT 1 FROM milestone_members UNION ALL SELECT 1 FROM plan_members
         UNION ALL SELECT 1 FROM milestone_refs LIMIT 1`,
      ).get(),
      producerIds: options.hub ? [] : (h.store.stmt(
        `SELECT other_repository_id AS id FROM foreign_relations
         UNION SELECT repository_id FROM milestone_refs
         UNION SELECT repository_id FROM milestone_checkpoint_links`,
      ).all() as { id: string }[]).map(row => row.id),
    };
    fpCache.set(h.dbPath, entry);
    return entry;
  }

  // Hub mode already sampled these counters in hubEntries(). A single-workspace
  // server still reads cross-links. Keep a read-only handle so data_version
  // compares commits on the same connection, without creating an absent hub.
  let pollHub: Hub | undefined;
  const producers = new ProducerVersions();
  function closePollHub() {
    if (pollHub?.db.isOpen) pollHub.close();
    pollHub = undefined;
    producers.close();
  }

  function hubFingerprint(consumer: StoreHandle | undefined): string {
    if (options.hub) return `|h${cachedHubDv}:${cachedHubChanges}`;
    try {
      const path = Hub.hubPath();
      if (pollHub && (!pollHub.db.isOpen || pollHub.path !== path)) closePollHub();
      if (!pollHub && !existsSync(path)) return "";
      pollHub ??= Hub.openReadOnly();
      const version = dataVersion(pollHub.db);
      const entry = consumer && fpCache.get(consumer.dbPath);
      const external = consumer && entry ? producers.fingerprint(pollHub.db, consumer.slug, entry.producerIds,
        entry.hasMilestoneWork && unifiedWorkflowOn()) : "";
      return `|h${version}:${external}`;
    } catch {
      closePollHub();
      return "";
    }
  }

  const sourceRefs = new SourceRefScanner(!!options.hub);
  function fingerprint(handles: StoreHandle[] = allHandles()): string {
    return (
      handles
        .map((h) => {
          const entry = workspaceFpEntry(h);
          const driverPart =
            entry.liveRunIds.length === 0
              ? ""
              : (() => {
                  const parts = entry.liveRunIds.flatMap((id) => {
                    const driver = readDriver(h.dbPath, id);
                    return driver === null
                      ? []
                      : [`${id.slice(0, 8)}=${driver.pid}/${driver.alive === null ? "?" : driver.alive ? 1 : 0}`];
                  });
                  return parts.length === 0 ? "" : `:${parts.join(",")}`;
                })();
          let membersPart = "";
          if (entry.repositoryId !== null) {
            try {
              const stat = statSync(membersCachePath(stapleHome(), entry.repositoryId), { throwIfNoEntry: false });
              if (stat) membersPart = `:m${Math.floor(stat.mtimeMs)}`;
            } catch {
              /* ignore */
            }
          }
          return `${h.slug}:${entry.dbPart}${driverPart}${membersPart}:d${lastDiscovery.get(h.dbPath)?.revision ?? 0}`;
        })
        .join("|") +
      configFingerprint() + incoming.preferences().position + hubFingerprint(handles[0]) + `|sources${sourceRefs.revision}` +
      // The list itself: a workspace gone missing or moved changes no served database.
      (options.hub ? `|r${registryVersion ?? ""}` : "")
    );
  }

  /**
   * 30-second clock bucket sent via the `x-staple-clock` response header on `/api/poll` while any
   * workspace has active, review or gated work, and omitted (`null`) otherwise. Decoupled from
   * `fingerprint` and kept out of the JSON body so idle tabs tick elapsed/idle clocks client-side
   * without refetching the full page payload every 30s and without altering `/api/poll`'s JSON shape.
   */
  function pollClock(handles: StoreHandle[] = allHandles()): number | null {
    return handles.some((h) => workspaceFpEntry(h).hasStarted)
      ? Math.floor(Date.now() / STARTED_REFRESH_MS)
      : null;
  }

  /**
   * When this computer's config.json last changed. A machine setting the page acts on (the
   * Inbox notification) is switched by `staple config set` or another tab without a database
   * write, so without this an open page would keep the old value until something else moved.
   */
  function configFingerprint(): string {
    try {
      const stamp = configFileFingerprint(configPath(stapleHome()));
      return stamp ? `|c${stamp}` : "";
    } catch {
      return "";
    }
  }

  /**
   * A workspace's runs as `/api/runs`, `/api/run` and the run verbs answer them: the `run
   * status --json` object (`{run, decision, facts, driver}`) with the workspace it lives in,
   * the run's name and every issue it names as it stands now (core/run-references.ts), so the
   * page shows a run by its name and each ticket with its status and title.
   */
  function runEntry(h: StoreHandle, status: RunStatus): Record<string, unknown> {
    const { scope } = status.run;
    const scopeProgress = scope.kind === "issue" || scope.kind === "milestone" ? h.store.queue().scopeProgress(scope.issueId) : null;
    const ticket = status.run.tickets.find(t => t.outcome === null);
    const agentSession = ticket ? taskSession(h.store, ticket.issueId, status.run.id) : undefined;
    const overlapPolicy = h.store.getSetting("queue.overlapPolicy") as "warn" | "hold";
    return { workspace: h.slug, ...status, ...runReferences(h.store, status), scopeProgress, agentSession, overlapPolicy };
  }

  /**
   * The workspaces a milestone group can span: every listed one in hub mode; a single-workspace
   * server reads its peers as integrations do, so a group still shows the other workspaces' runs.
   */
  function groupStores(): Array<{ slug: string; store: WorkspaceStore }> {
    return options.hub ? allHandles().map((h) => ({ slug: h.slug, store: h.store })) : integrationWorkspaces();
  }

  /** Every grouped milestone run on this computer (core/coordination/milestone-runs.ts). */
  function milestoneRunGroups(): MilestoneRunGroup[] {
    return listGroupedMilestoneRuns(null, groupStores(), { openByPath: coordinationReaders() });
  }

  /** The live run working each ticket now, by `<repository>:<issue>`, with its milestone group: a `View run` target. */
  function liveTicketRuns(groups: readonly MilestoneRunGroup[]): Map<string, { runId: string; workspace: string; groupKey: string | null }> {
    const groupOf = new Map(groups.flatMap((group) => group.runs.map((run) => [run.runId, group.groupKey] as const)));
    const out = new Map<string, { runId: string; workspace: string; groupKey: string | null }>();
    for (const { slug, store } of groupStores()) {
      const repositoryId = repositoryOf(store);
      for (const run of store.runs().list({ live: true })) {
        const open = run.tickets.filter((ticket) => ticket.outcome === null).at(-1);
        if (open) out.set(`${repositoryId}:${open.issueId}`, { runId: run.id, workspace: slug, groupKey: groupOf.get(run.id) ?? null });
      }
    }
    return out;
  }

  /**
   * One ticket's observed overlaps as the drawer's notice cards (`OverlapNotice`), each naming the
   * other ticket, its workspace and agent, the shared files and where each claim on them comes
   * from, and the live run working the other ticket when one is.
   */
  function overlapNotices(scan: OverlapScan, live: ReadonlyMap<string, { runId: string; groupKey: string | null }>) {
    return scan.overlaps.map((pair: OverlapPair) => {
      const other = pair.other;
      const at = live.get(`${other.repositoryId}:${other.issueId}`) ?? null;
      const files = pair.files.length === 1 ? pair.files[0]! : `${pair.files.slice(0, -1).join(", ")} and ${pair.files.at(-1)}`;
      const notice: OverlapNotice & Record<string, unknown> = {
        kind: "overlap",
        tone: "warn",
        heading: "Overlap",
        body: `${other.identifier}${other.checkoutAgent ? ` (${other.checkoutAgent})` : ""} in ${other.workspace} is changing ${files} too.`,
        note: scan.policy === "hold" ? "This workspace holds new overlapping work until the other ticket is done." : null,
        actions: [{ verb: "open", label: `Open ${other.identifier}` }],
        link: null,
        revision: null,
        source: null,
        overlap: { ref: other.identifier, workspace: other.workspace, agent: other.checkoutAgent, files: pair.files },
        pairKey: pair.pairKey,
        policy: scan.policy,
        otherRepositoryId: other.repositoryId,
        otherIssueId: other.issueId,
        otherIdentifier: other.identifier,
        otherWorkspace: other.workspace,
        otherAgent: other.checkoutAgent,
        files: pair.files,
        provenance: pair.matches.map((match) => ({
          issue: { path: match.issue.path, source: match.issue.source, branchName: match.issue.branchName ?? null, at: match.issue.at },
          other: { path: match.other.path, source: match.other.source, branchName: match.other.branchName ?? null, at: match.other.at },
        })),
        runId: at?.runId ?? null,
        groupKey: at?.groupKey ?? null,
      };
      return notice;
    });
  }

  /**
   * A milestone's live overlaps among its members (Readiness, Worth knowing): the owner's members
   * and every open referenced workspace's part, scanned where each lives, each with its `View run`.
   */
  function milestoneOverlaps(handle: StoreHandle, milestoneId: string) {
    const readers = milestoneReaders();
    const own = repositoryOf(handle.store);
    const refs = handle.store.stmt("SELECT repository_id, issue_id FROM milestone_refs WHERE milestone_id = ?").all(milestoneId) as Array<{ repository_id: string; issue_id: string }>;
    const repositories = new Set(refs.map(ref => ref.repository_id));
    const referenced = new Set(refs.map(ref => `${ref.repository_id}:${ref.issue_id}`));
    const scanned = new Set([handle.store]);
    if (repositories.size) {
      const available = new Set(readers.openByPath.values());
      for (const { store } of groupStores()) {
        if ((!options.hub || available.has(store.db)) && repositories.has(repositoryOf(store))) scanned.add(store);
      }
    }
    // An empty scan needs no membership walk. Test only the endpoints of actual pairs.
    let contains: ((id: string) => boolean) | undefined;
    function member(side: { repositoryId: string; issueId: string }) {
      if (referenced.has(`${side.repositoryId}:${side.issueId}`)) return true;
      if (side.repositoryId !== own || side.issueId === milestoneId) return false;
      contains ??= handle.store.queue().scopeContains(milestoneId);
      return contains(side.issueId);
    }
    let live: Map<string, { runId: string; workspace: string; groupKey: string | null }> | null = null;
    const seen = new Set<string>();
    const out: Array<Record<string, unknown>> = [];
    for (const store of scanned) {
      const scan = listWorkspaceOverlaps(store, readers);
      for (const pair of scan.overlaps) {
        const sides = [pair.issue, pair.other];
        if (seen.has(pair.pairKey) || !sides.some(member)) continue;
        seen.add(pair.pairKey);
        live ??= liveTicketRuns(milestoneRunGroups());
        out.push({
          pairKey: pair.pairKey, policy: scan.policy, files: pair.files,
          tickets: sides.map((side) => {
            const run = live!.get(`${side.repositoryId}:${side.issueId}`) ?? null;
            return { repositoryId: side.repositoryId, workspace: side.workspace, issueId: side.issueId, identifier: side.identifier, title: side.title,
              agent: side.checkoutAgent, member: member(side), runId: run?.runId ?? null, groupKey: run?.groupKey ?? null };
          }),
        });
      }
    }
    return out;
  }

  /**
   * THE DETAIL PAYLOAD — what `/api/issue` returns, and what each `/api/gate/*` write
   * answers with once it has succeeded.
   *
   * Extracted from the route by Q2 (STA-144) so the two cannot drift. A gate action
   * that answered with `store.gateIssue()`'s bare `Issue` would leave the panel to
   * refetch, and the refetch would observe a database that another agent may have
   * moved in between — so the button's own result and the panel's next render could
   * disagree about the click that produced them. Answering with the whole detail is
   * one round trip AND one consistent read.
   *
   * NOT SHARED WITH `/api/agent-context`, deliberately. That route is pinned
   * byte-for-byte against the MCP `get_task` tool by test/ui-agent-context.test.ts;
   * this one carries `workspace` and now `childrenQueued`, neither of which an agent
   * sees. The divergence is the point, and sharing a builder would erase it.
   */
  function issueDetail(handle: ReturnType<typeof handleFor>, ref: string): Record<string, unknown> {
    return handle.store.readScope(() => {
    const context = handle.store.context(ref, { readers: milestoneReaders() });
    const openByPath = coordinationReaders();
    /**
     * WHAT THIS GATE IS HOLDING — the detail panel's review checklist (Q2, STA-144;
     * rewritten by Q5, STA-154).
     *
     * Q2 built this as `identifier -> QueuedBy` over the DIRECT CHILDREN, and VP's
     * review found both halves of that wrong on one screen:
     *
     *   - DIRECT CHILDREN ONLY meant a queued grandchild had no row. Approving a
     *     parent releases its whole subtree, so a checklist that cannot show the
     *     subtree cannot show what the tick actually does.
     *   - `queuedByFor` had no notion of eligibility, so done children (STA-137,
     *     STA-138 on VP's snapshot) were listed, counted, and offered as decisions
     *     that release nothing.
     *
     * It is now `store.gateQueueOf()`: a flat PRE-ORDER ARRAY of the open descendants
     * this gate still holds, each carrying the `depth` the client indents by. The name
     * is kept because the field means the same thing it always meant — the work this
     * gate has queued — and because a shared HTTP golden pins this payload key for
     * key.
     *
     * Still the SERVER's answer and not "my parent is gated", for the reason it always
     * was: per-child approval sets a release flag the client cannot see, and that flag
     * is the entire mechanism the checklist exists to drive. And still the same
     * derivation the tree's captions and the inbox's `queued` bucket read, because
     * `gateQueueOf` is written on top of the very walk `queuedByFor` runs.
     */
    const childrenQueued = handle.store.gateQueueOf(context.issue.id);
    const milestones = handle.store.milestones();
    // By id, never by number (a device holding two prefixes refuses a foreign number), and
    // a milestone read that fails costs the detail its milestone, not the whole detail.
    const orNull = <T,>(read: () => T): T | null => {
      try {
        return read();
      } catch {
        return null;
      }
    };
    const externalLinks = handle.store.externalLinks().list(context.issue.id);
    // For the person only: what an agent reads (`/api/agent-context`) never carries it.
    const retracted = handle.store.retractedOutput(context.issue.id);
    const branch = ticketBranch(handle.store, context.issue.id);
    // Why the branch has no pull request, from the poll's last discovery run; absent when there is
    // nothing to explain. Discovery reads open tickets only, so a finished one is never explained.
    const finished = context.issue.completedAt !== null || context.issue.cancelledAt !== null;
    const pullRequestDiscovery = finished ? null : branchDiscoveryNotice(
      lastDiscovery.get(handle.dbPath)?.report,
      context.issue.identifier,
      branch,
      externalLinks.filter((link) => link.resource.ref.kind === "pull_request").length,
    );
    const ticket = context.issue.kind !== "idea";
    const producer = ticket ? sourceView(handle.store, context.issue.id, openByPath) : null;
    const editing = ticket && handle.store.labFlagState("coordination").effective;
    const shownProducer = producer && (editing || producer.source || producer.usedBy.length || producer.unsupported || producer.contested) ? producer : null;
    const gates = ticketCoordination(handle.store, context.issue, { openByPath, includeRelationIds: true });
    // Another live ticket changing the same files: notice cards in their rank, and the files for Files touched.
    const observed = ticket ? orNull(() => detectObservedOverlaps(handle.store, context.issue, { openByPath })) : null;
    const overlaps = observed?.overlaps.length ? overlapNotices(observed, liveTicketRuns(milestoneRunGroups())) : [];
    // Additive (STA-797): the readiness strip, notice cards, Uses rows, Verification list and Source standing.
    const standing = ticket ? orNull(() => issueStandingFields(handle.store, context.issue, gates, shownProducer,
      milestones.effectiveMilestone(context.issue.id)?.id ?? null, { openByPath, overlaps })) : null;
    return {
      workspace: handle.slug,
      ...context,
      ...issuePages(handle.store, context.issue.id),
      ...(shownProducer ? { producer: shownProducer } : {}),
      ...gates,
      ...(standing ?? {}),
      ...(overlaps.length ? { overlapFiles: [...new Set(overlaps.flatMap((notice) => notice.files as string[]))].sort() } : {}),
      claim: handle.store.claimActivity(context.issue.id),
      ...(retracted.comments.length + retracted.documents.length > 0 ? { retracted } : {}),
      externalLinks,
      // The branch the work lives on (`staple branch`), or the newest branch-pointer comment.
      branch,
      ...(pullRequestDiscovery ? { pullRequestDiscovery } : {}),
      gate: handle.store.gate(context.issue.id),
      queuedBy: handle.store.queuedBy(context.issue.id),
      childrenQueued,
      // What a voided record was voided with, by number: `voided.root` is an id. Absent on its own void.
      ...voidedWith(handle.store, context.issue),
      // Additive: the Analytics tab's whole payload, from the one store
      // method get_task also spreads, so the two cannot drift.
      ...handle.store.detailTiming(context.issue.id),
      agentSession: taskSession(handle.store, context.issue.id),
      attempts: handle.store.attemptSummary(context.issue.id),
      orchestration: handle.store.orchestrationSummary(context.issue.id),
      planSummary: handle.store.planSummary(context.issue.id),
      // A parent's pull requests and every descendant's, for its Pull requests row; absent on a leaf.
      ...subtreePullRequestsField(handle.store, context.issue.id),
      /**
       * Membership is a relation, not hierarchy, so `ancestors` never shows it. The
       * detail names the milestone an issue counts toward (its own, else the nearest
       * ancestor's, with that ancestor as `via`), and a milestone's own detail carries
       * its plan: dates, state, progress and ordered members. UI-only, like
       * `childrenQueued`; `/api/agent-context` stays pinned to get_task.
       */
      milestone: orNull(() => milestones.effectiveMilestone(context.issue.id)),
      milestonePlan: context.issue.kind === MILESTONE_KIND ? orNull(() => milestoneDetail(handle, context.issue.id)) : null,
      ...planDetail(handle, context.issue.id),
    };
    });
  }

  /**
   * The plan's side of a detail (design/plan.md, "Lifecycle"): for a plan record, its plan detail
   * (state, offered actions, brief, questions, decisions, links); for a horizon, its view, the
   * records its tree draws (`horizonTreeRecords`) and the horizons' names, so a sub-idea carried
   * elsewhere can say where. Null outside the plan. The drawer reads its tabs, header and actions from
   * these, never from the issue's own fields, so an unpromoted idea's stored identifier is never
   * what it shows.
   */
  function planDetail(handle: ReturnType<typeof handleFor>, issueId: string): { planRecord?: unknown; horizonPlan?: unknown; epicHorizon?: unknown; epicState?: unknown } {
    const plan = handle.store.plan();
    if (!plan.enabled()) return {};
    // Ordinary tasks have neither plan_maturity nor plan_rank; skip loading the entire
    // workspace plan view on every ticket open.
    const probe = handle.store
      .stmt("SELECT kind, plan_maturity, plan_rank, voided_at FROM issues WHERE id = ?")
      .get(issueId) as { kind: string; plan_maturity: string | null; plan_rank: number | null; voided_at: string | null } | undefined;
    if (!probe || (probe.plan_maturity === null && probe.plan_rank === null)) {
      /**
       * The unified workflow: a plain epic's detail carries the horizon it is scheduled on and the
       * horizons the person may pick from (`EpicHorizonDetail`), and its state as the Roadmap lists
       * it (`PlanStore.plainEpicState`). The flag is read only for an epic.
       */
      if (probe?.kind === PROMOTED_KIND && probe.plan_maturity === null && unifiedWorkflowOn()) {
        return { planRecord: null, horizonPlan: null, epicHorizon: epicHorizonDetail(handle, issueId), epicState: plan.plainEpicState(issueId) };
      }
      return { planRecord: null, horizonPlan: null };
    }
    const view = plan.view();
    const horizon = view.horizons.find((h) => h.id === issueId) ?? null;
    if (horizon) return { planRecord: null, horizonPlan: { horizon, ideas: horizonTreeRecords(view.ideas, issueId), horizons: view.horizons.map((h) => ({ id: h.id, name: h.name })) } };
    // A voided record opened by its own ref reads as it was, with who voided it.
    const listed = (ideas: PlanView["ideas"]) => ideas.some((idea) => idea.id === issueId);
    if (!listed(view.ideas) && !(probe.voided_at !== null && listed(plan.view({ voided: true }).ideas))) return { planRecord: null, horizonPlan: null };
    return { planRecord: plan.detail(issueId), horizonPlan: null };
  }

  /**
   * A plain epic's horizon for its detail: the one a person scheduled it on, the one it sits on
   * (that, or one it takes from above it: a plan record whose work it is, an epic it is under),
   * the horizons in the plan's order, and why it cannot be scheduled here when it cannot.
   */
  function epicHorizonDetail(handle: ReturnType<typeof handleFor>, issueId: string): unknown {
    const plan = handle.store.plan();
    const refusal = plan.epicScheduleRefusal(issueId);
    const on = plan.horizonsOf([issueId], { decoupled: true }).get(issueId);
    return {
      // Kept by one a record's work since: the person may still take it off.
      horizon: plan.epicHorizon(issueId).horizon,
      effective: on ? { id: on.id, identifier: on.identifier, name: on.name, date: on.date } : null,
      horizons: plan.horizonChoices(),
      refusal,
    };
  }

  /**
   * A request's body is read from the socket once and kept for the request, so the route gate
   * can read a POST's `ws` and the route still gets the whole body.
   */
  const bodies = new WeakMap<IncomingMessage, Promise<string>>();

  function readRawBody(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<string> {
    let body = bodies.get(req);
    if (!body) {
      body = new Promise<string>((resolve, reject) => {
        const declared = req.headers["content-length"];
        if (typeof declared === "string") {
          const length = Number(declared);
          if (Number.isFinite(length) && length > maxBytes) {
            req.pause();
            reject(
              new StapleError(
                "payload_too_large",
                `Request body (${length} bytes) exceeds maximum allowed size (${maxBytes} bytes).`,
                { bytes: length, maxBytes },
              ),
            );
            return;
          }
        }
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;
        const onData = (chunk: Buffer | string) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.byteLength;
          if (total > maxBytes) {
            settled = true;
            req.off("data", onData);
            req.off("end", onEnd);
            req.off("error", onError);
            req.off("close", onClose);
            req.pause();
            reject(
              new StapleError(
                "payload_too_large",
                `Request body exceeds maximum allowed size (${maxBytes} bytes).`,
                { bytes: total, maxBytes },
              ),
            );
            return;
          }
          chunks.push(buf);
        };
        const onEnd = () => {
          if (settled) return;
          settled = true;
          resolve(Buffer.concat(chunks, total).toString("utf8"));
        };
        const onError = (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const onClose = () => {
          if (settled || req.complete) return;
          settled = true;
          reject(new Error("request aborted"));
        };
        req.on("data", onData);
        req.once("end", onEnd);
        req.once("error", onError);
        req.once("close", onClose);
      });
      bodies.set(req, body);
    }
    return body;
  }

  /** The `ws` a request's JSON body named, once the route has read it; undefined otherwise. */
  async function bodyWorkspace(req: IncomingMessage): Promise<string | undefined> {
    const raw = bodies.get(req);
    if (!raw) return undefined;
    try {
      const named = (JSON.parse(await raw) as Record<string, unknown>).ws;
      return typeof named === "string" && named !== "" ? named : undefined;
    } catch {
      return undefined;
    }
  }

  async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const raw = await readRawBody(req);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  }

  /**
   * `GET /api/plan` while the unified workflow is on. Every answer it gave before still holds, with
   * plain epics added as features (`features`, `PlanStore.plainEpics`), and two reads beside it:
   *
   * - `scope=all`: the plan of every workspace this server shows, a section per workspace in the
   *   order the server lists them, `{ scope: "all", workspaces: [{ workspace, prefix, plan }] }`.
   *   It works with no workspace named and on a server with one workspace; a workspace where
   *   planning is not set up is a section whose plan is not `enabled`. Never "name one with ws".
   * - `summary=started`: the rail's started features (`PlanStore.startedFeatures`), at most fifty,
   *   newest activity first, `{ features, more }`; with `scope=all` across every workspace, each
   *   naming its `workspace`.
   *
   * `voided=1` lists each plan's voided records instead of the rest, as on the plain read, and its
   * voided plain epics (`voidedEpics`) in place of the features; a summary never counts one.
   */
  function unifiedPlan(url: URL): unknown {
    // An empty parameter is one left out, as everywhere else the page's query strings reach.
    const scope = url.searchParams.get("scope") || null;
    const summary = url.searchParams.get("summary") || null;
    const ws = url.searchParams.get("ws") || undefined;
    if (scope !== null && scope !== "all") throw new StapleError("validation", `scope is "all" or left out; got "${scope}".`, { field: "scope" });
    if (summary !== null && summary !== "started") throw new StapleError("validation", `summary is "started" or left out; got "${summary}".`, { field: "summary" });
    if (scope === "all" && ws) throw new StapleError("validation", "Name a workspace with ws, or every workspace with scope=all, not both.", { field: "scope" });
    if (scope === "all") {
      const handles = allHandles();
      if (summary === "started") {
        const every: Array<StartedFeature & { workspace: string }> = handles.flatMap((h) =>
          h.store.plan().allStartedFeatures().map((feature) => ({ ...feature, workspace: h.slug })),
        );
        every.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || a.workspace.localeCompare(b.workspace) || a.id.localeCompare(b.id));
        const rail: StartedFeatures = { features: every.slice(0, RAIL_FEATURE_LIMIT), more: Math.max(0, every.length - RAIL_FEATURE_LIMIT) };
        return rail;
      }
      return { scope: "all", workspaces: handles.map((h) => ({ workspace: h.slug, prefix: h.prefix, plan: planWithFeatures(h.store.plan(), voidedOnes(url)) })) };
    }
    const plan = handleFor(ws).store.plan();
    plan.assertEnabled();
    return summary === "started" ? plan.startedFeatures() : planWithFeatures(plan, voidedOnes(url));
  }

  /** `voided=1`: a list's voided records instead of the rest, as `--voided` asks on the CLI. Reading them needs no experiment. */
  function voidedOnes(url: URL): boolean {
    return url.searchParams.get("voided") === "1";
  }

  /** A workspace's plan with its plain epics as features, while planning is set up there; with `voided`, the voided ones (`voidedEpics`) instead. */
  function planWithFeatures(plan: PlanStore, voided = false): PlanView & { features?: PlainEpicFeature[]; voidedEpics?: VoidedEpic[] } {
    const view = plan.view({ voided, unified: true });
    if (!view.enabled) return view;
    return voided ? { ...view, features: [], voidedEpics: plan.voidedEpics() } : { ...view, features: plan.plainEpics() };
  }

  /**
   * The HTTP Labs gate: refuse a route `core/labs-gates.ts` names while its experiment is off,
   * before the route runs. A workspace flag must be on in every workspace the request names,
   * `?ws=` and a POST body's `ws` both, since a route may act on either. A request that names
   * none acts on this server's workspace; on a hub it may act on any of them, so the flag must
   * be on in each. An unparsable body is left for the route to refuse.
   */
  async function assertRouteGate(req: IncomingMessage, url: URL): Promise<void> {
    const flag = featureGate("http", url.pathname);
    if (!flag) return;
    if (flag.scope !== "workspace") {
      assertFeatureGate(flag, () => handleFor().store);
      return;
    }
    const named = new Set<string>();
    const query = url.searchParams.get("ws");
    if (query) named.add(query);
    if (req.method === "POST") {
      try {
        const body = (await readBody(req)).ws;
        if (typeof body === "string" && body !== "") named.add(body);
      } catch (error) {
        if (error instanceof StapleError && error.code === "payload_too_large") throw error;
        // Not JSON: the route's own read says so.
      }
    }
    const handles = named.size > 0 ? [...named].map((ws) => handleFor(ws)) : options.hub ? allHandles() : [handleFor()];
    for (const handle of handles) assertFeatureGate(flag, () => handle.store);
  }

  // ------------------------------------------------------------- cloud (S13, STA-258)

  /**
   * The outstanding connect consents of THIS process. See `core/cloud/consent.ts`
   * for the whole argument; the short version is that `/api/cloud/connect` has no
   * endpoint parameter, so the only way to reach a service is to hold a ticket
   * this server minted while returning the preview that named it.
   *
   * One store per server, not per workspace: a ticket already carries the
   * repository id it was built for, and the redeem path re-derives the preview
   * from that id rather than from anything the request said.
   */
  const consents = new ConsentTicketStore();

  /** members and joining. Joins in flight hold their request secret in this process only. */
  const memberRoutes = createMemberRoutes({
    readBody,
    json,
    deny,
    hubRowFor,
    hubRepositoryId,
    recordIdentityIfOpenWould,
    consents,
  });
  /** Budget collection's plan consents: the same pattern, bound to the plan shown (`plan-consent.ts`). */
  const planConsents = new PlanConsentStore();
  const hookConsents = new HookConsentStore();

  /**
   * Setting workspaces up from the page. The list is read afresh for every preview and every
   * add (one query on the shared hub handle), and after a write the list is reconciled at once,
   * so the next request serves the new workspace and the poll carries the new `registryVersion`.
   */
  const workspaceRoutes = createWorkspaceRoutes({
    entries: () => hubEntries(true),
    reconcile: () => {
      hubEntries(true);
      return registryVersion;
    },
    host: (req) => ({ name: hostname(), remote: viewedRemotely(req) }),
  });

  /** A setup route's body: an object, or a 400 with nothing changed. */
  async function setupBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> {
    let parsed: unknown;
    try {
      const raw = await readRawBody(req);
      parsed = raw ? JSON.parse(raw) : {};
    } catch (error) {
      if (error instanceof StapleError && error.code === "payload_too_large") throw error;
      deny(res, 400, "validation", "The request body must be a JSON object.");
      return null;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      deny(res, 400, "validation", "The request body must be a JSON object.");
      return null;
    }
    return parsed as Record<string, unknown>;
  }

  /** Run one setup route: its answer as 200, a malformed body as 400; a refusal goes to the catch-all. */
  async function setupRoute(req: IncomingMessage, res: ServerResponse, run: (body: Record<string, unknown>) => unknown): Promise<void> {
    const body = await setupBody(req, res);
    if (body === null) return;
    try {
      json(res, 200, run(body));
    } catch (error) {
      if (error instanceof BodyError) {
        deny(res, 400, "validation", error.message);
        return;
      }
      /**
       * A request these routes cannot act on as asked (a relative path, a file, a consent that
       * does not match its preview) is 400 here, so that 409 means only that something changed
       * or is in the way: the folder or the list moved since the preview, or a search is busy.
       */
      if (error instanceof StapleError && error.code === "validation") {
        const envelope = errorEnvelope(error);
        json(res, 400, { error: envelope.message, message: envelope.message, code: envelope.code, detail: envelope.detail, retryable: envelope.retryable });
        return;
      }
      throw error;
    }
  }

  /**
   * `GET /api/hub/workspaces`: every row on this computer's list, with its state here. A row
   * whose database cannot be opened is `unreadable` with the reason, and the rest still answer.
   */
  function workspaceInventory(req: IncomingMessage) {
    const entries = hubEntries(true);
    const sync = new Map<string, { state: string; auto: boolean; members: number | null }>();
    try {
      // From the list already read: the report reads connection records and no hub.
      const home = stapleHome();
      const report = hubCloudReport(home, {
        workspaces: entries.map((entry) => describeWorkspace(entry)),
        crossLinks: 0,
        registry: { hubId: null, connected: false, endpoint: null, disclosure: "", consent: false, backup: false },
      });
      for (const row of report.workspaces) {
        const members = row.repositoryId === null ? null : (readMembersCache(home, row.repositoryId)?.members.length ?? null);
        sync.set(row.slug, { state: row.state, auto: row.auto, members });
      }
    } catch {
      // A list that will not report sync still lists; the rows carry `sync: null`.
    }
    const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };
    let served: StoreHandle | null = null;
    if (!options.hub) {
      try {
        served = handleFor();
      } catch {
        served = null;
      }
    }
    const servedPath = served === null ? null : real(served.dbPath);
    const rows = entries.map((entry) => {
      let opened: { store: WorkspaceStore } | { problem: string } | null = null;
      if (!isAbsentRow(entry) && entry.available) {
        if (options.hub) {
          const handle = openEntry(entry, true);
          opened = "problem" in handle ? handle : { store: handle.store };
        } else if (served !== null && real(entry.path) === servedPath) {
          opened = { store: served.store };
        }
      }
      return inventoryRow(entry, opened, sync.get(entry.slug) ?? null, (folder) => existsSync(join(folder, ".git")));
    });
    const count = (state: string) => rows.filter((row) => row.state === state).length;
    return {
      mode: options.hub ? "hub" : "workspace",
      workspaces: rows,
      counts: { total: rows.length, available: count("available"), missing: count("missing"), absent: count("absent"), unreadable: count("unreadable") },
      registryVersion,
      host: { name: hostname(), remote: viewedRemotely(req) },
    };
  }

  /**
   * S10: this server's automatic-sync registration, and all of it.
   *
   * Contract: `design/sync.md`, "Three consents" — *"After automatic — bounded
   * triggers only: startup, post-write, long-running session … Coalesced,
   * jittered backoff, cancellable, bounded timeout."*
   *
   * `resolve` hands over this server's own workspace resolution rather than
   * duplicating it: `handleFor` already knows about hub mode, and
   * `readStoredRepositoryId` is the same read `/api/cloud/status` does. A
   * workspace with no identity returns null and nothing is fired.
   *
   * Everything about *whether* it may run lives in `core/cloud/auto.ts`. Nothing
   * here checks a consent, which is the point of it being one gate rather than
   * one per surface.
   */
  const autoSync = new SurfaceAutoSync({
    ...options.autoSync,
    home: () => stapleHome(),
    resolve: (ws) => {
      const handle = handleFor(ws);
      const repositoryId = readStoredRepositoryId(handle.store.db);
      return repositoryId === null ? null : { db: handle.store.db, repositoryId };
    },
    /**
     * In hub mode the startup and session triggers cover EVERY hub workspace whose
     * connection consents to automatic sync, read again on each tick, so a workspace
     * registered after this server started (a join from a link, made in this very page) is
     * synced from its next tick. Only the consent is read here, from the hub row's identity
     * and the connection record, so a workspace nobody connected is never opened for it;
     * the gate inside each run stays the authority. A single-workspace server keeps its one.
     */
    targets: options.hub
      ? () => {
          const home = stapleHome();
          return hubEntries()
            .filter((entry) => entry.available && entry.repositoryId && autoSyncConsented(home, entry.repositoryId))
            .map((entry) => entry.slug);
        }
      : undefined,
  });

  /**
   * This workspace's sync identity, or a refusal naming why there is none.
   *
   * Same read as `/api/cloud/status` — `sync_state.repository_id`, written from
   * the manifest at open time — and the same failure mode: a workspace old enough
   * to have no table, or a global workspace that never had a manifest, has no
   * identity for a connection to be ABOUT. `/api/cloud/status` answers that with
   * `noIdentityReport()`; a mutation has to refuse, because there is nothing to
   * mutate.
   */
  function requireRepositoryId(handle: StoreHandle): string {
    let repositoryId: string | null = null;
    try {
      repositoryId = readStoredRepositoryId(handle.store.db);
    } catch {
      repositoryId = null;
    }
    if (repositoryId === null) {
      /**
       * The remedy comes from `core/cloud/surface.ts` rather than being worded
       * here, which is the whole point of that file. It used to read *"Run
       * `staple init` inside a repository to record one"* — said about a
       * workspace this server has open, whose data it is serving, and which
       * therefore plainly exists. Since STA-281 most workspaces record an
       * identity on their next open and must not be told to run anything at all.
       */
      throw new StapleError(
        "not_found",
        `This workspace is registered and its data is intact, but it has no sync identity, so ` +
          `it cannot be connected. ${missingIdentityRemedy(handle.dbPath)}`,
      );
    }
    return repositoryId;
  }

  /** The report every cloud mutation answers with, so one round trip both acts and refreshes. */
  function cloudReport(handle: StoreHandle, repositoryId: string) {
    return cloudSurfaceReport(localCloudStatus(stapleHome(), repositoryId), handle.store.db);
  }

  // ------------------------------------- the per-row cloud surface (S17/S19/S21)

  /**
   * One registered workspace, addressed by SLUG through the machine registry.
   *
   * `listHubWorkspaces()` reads the hub registry and each workspace's
   * `repository.json` and opens no workspace database — the property
   * `hub-scope.ts` exists to hold. Deliberately NOT `handleFor`: see the import
   * header. A slug that names nothing is `not_found` rather than the default
   * workspace, which is the whole difference.
   */
  function hubRowFor(res: ServerResponse, slug: unknown): HubWorkspace | null {
    const wanted = typeof slug === "string" ? slug.trim() : "";
    /**
     * A missing slug is a 400 through `deny` rather than a thrown `StapleError`,
     * and the difference is not stylistic. The catch-all at the bottom of this
     * server answers `not_found` with 404 and EVERY other staple code with 409,
     * so a thrown `validation` would arrive as "409 Conflict" for a body that is
     * simply malformed. Every other body-shape refusal on this file already uses
     * `deny(400, "validation")`; this joins them.
     *
     * There is deliberately no default. A route that fell back to "the current
     * workspace" when `slug` was absent would reintroduce, one careless client
     * call at a time, exactly the wrong-workspace defect these routes exist to
     * avoid — see the import header.
     */
    if (wanted === "") {
      deny(
        res,
        400,
        "validation",
        "A workspace slug is required. Every control on this list names the one workspace it " +
          "acts on; there is no wire spelling for 'the current one' here on purpose.",
      );
      return null;
    }
    const workspace = listHubWorkspaces().find((entry) => entry.slug === wanted);
    if (!workspace) {
      // `not_found` DOES map cleanly, so this one is thrown and lands as a 404.
      throw new StapleError(
        "not_found",
        `No workspace "${wanted}" is registered on this machine. The list is enumerated on every ` +
          `read, so a workspace unregistered a moment ago is already gone from it.`,
      );
    }
    return workspace;
  }

  /**
   * The sync identity of a row, or a refusal that says which of the two absences
   * this is.
   *
   * The single-workspace `requireRepositoryId` cannot serve here: it reads
   * `sync_state.repository_id` out of an OPEN DATABASE, and the whole point of
   * this path is that drawing and acting on a list must not open twelve of them.
   * This reads the manifest, which `listHubWorkspaces` already did.
   */
  function hubRepositoryId(workspace: HubWorkspace): string {
    if (workspace.repositoryId !== null) return workspace.repositoryId;
    throw new StapleError(
      "not_found",
      `"${workspace.slug}" has no sync identity, so there is no connection for this to act on. ` +
        /**
         * An absent row has no identity directory, and neither sentence below is
         * true of it: nothing here can be opened to record an id, and it is in no
         * checkout. Deriving one from its `""` path named the parent of the
         * server's working directory.
         */
        (workspace.identityDir === null
          ? describeAbsentRow(workspace.slug)
          : workspace.recordsIdentityOnOpen
            ? "Connecting it records one; nothing else needs doing first."
            : `It is inside a version control checkout, where ${workspace.identityDir}/repository.json ` +
              "is committed alongside the code rather than minted behind you."),
    );
  }

  /**
   * Give a row its sync identity, if opening it is what records one.
   *
   * THE ONE PLACE ON THIS PATH THAT OPENS A WORKSPACE DATABASE, and it does it
   * on a human's press, for one workspace, at the start of a connect the human
   * has asked for. `openWorkspace` reconciles the identity when the workspace is
   * not in a checkout (`src/core/open.ts`, `if (!isCheckoutBacked(dbPath))`), so
   * this is the same gesture `staple cloud connect --ws <slug>` performs — and
   * the reason the settings page can offer a plain Connect button on a row that
   * used to be told to run `staple init`.
   *
   * A no-op for every other row, including a checkout-backed one: opening that
   * would migrate a schema and produce no identity, which is a cost with no
   * benefit attached.
   */
  function recordIdentityIfOpenWould(workspace: HubWorkspace): HubWorkspace {
    if (workspace.repositoryId !== null) return workspace;
    if (!workspace.available || !workspace.recordsIdentityOnOpen) return workspace;
    const opened = openWorkspace(workspace.path);
    opened.store.db.close();
    // Re-enumerated rather than patched: the manifest is the authority for the
    // id, and reading it back is how we know the open actually recorded one.
    return listHubWorkspaces().find((entry) => entry.slug === workspace.slug) ?? workspace;
  }

  /**
   * Every per-row route's answer: what happened to this row, and the whole list
   * as it now reads.
   *
   * The refreshed list rather than the one row, for the same reason the
   * single-workspace mutations answer with a `CloudSurfaceReport`: acting and
   * re-reading are one round trip, so the page never renders the state that
   * existed before the thing it just did. It is the LIST because a per-row
   * action can change another row's rendering — the header's actionable count
   * moves, and unregistering removes a row outright.
   */
  function hubActed(res: ServerResponse, outcome: HubWorkspaceOutcome): void {
    json(res, 200, { outcome, report: hubCloudReport(stapleHome()) });
  }

  /** An outcome, stamped. Written once so six routes cannot disagree on the shape. */
  function outcomeOf(
    slug: string,
    action: HubWorkspaceOutcome["action"],
    status: HubWorkspaceOutcome["status"],
    detail: string,
  ): HubWorkspaceOutcome {
    return { slug, action, status, detail, at: new Date().toISOString() };
  }

  // ------------------------------------------- the HUB-WIDE verbs (S18, STA-279)

  /**
   * ─── WHICH ROWS A HUB-WIDE VERB WOULD VISIT ──────────────────────────────────
   *
   * Two predicates, one line each, and they deliberately do not agree with each
   * other. The disagreement is the design, and it is the same asymmetry
   * `hubRowControls` states for one row:
   *
   *   sync       needs the disk AND a connection. `syncRepository` opens the
   *              workspace database, so a row whose volume is unmounted cannot be
   *              synchronized — and `hub-scope.ts` explains at length why reaching
   *              for the missing path would be worse than useless.
   *
   *   disconnect needs a connection AND NOTHING ELSE. The record and the
   *              credential live in the staple home, so removing them for a
   *              workspace whose disk is gone is both possible and right.
   *              Refusing on `available` would leave a live credential behind for
   *              precisely the row somebody is most likely to be disconnecting.
   *
   * `row.skip` is `skipReasonFor`'s answer, decided once in `hub-scope.ts` so the
   * connect fan-out and the sync fan-out cannot drift on what "actionable" means.
   * Note it is NOT `row.actionable`, which is the broader per-BUTTON question: a
   * workspace that will record its sync identity on its next open is
   * `actionable: true` and `skip: "no_identity"`, and a fan-out will not touch it
   * because a fan-out reads files and never opens a database. Pressing that row's
   * own Connect button is what opens it. Using `actionable` here would make the
   * count promise something the fan-out then declines to do.
   *
   * ## These two predicates are stated twice, and that is a known cost
   *
   * `cloud-settings.ts` states them again, because the browser cannot import
   * `src/core` — it is a hand-kept mirror, which is the whole reason
   * `test/contract-ui-types.test.ts` exists. The page's copy decides a LABEL
   * ("Sync 2 connected workspaces"); this copy decides a REFUSAL. So a
   * divergence can only ever produce a wrong number on a button followed by an
   * honest refusal from here, never a wrong action —
   * `test/ui-cloud-hub-verbs.test.ts` asserts the two agree.
   */

  /** The rows a hub-wide SYNC would visit. */
  function hubSyncTargets(report: HubCloudReport): HubWorkspaceReport[] {
    return report.workspaces.filter((row) => row.skip === null && row.state !== "disconnected");
  }

  /** The rows a hub-wide DISCONNECT would visit. Not gated on `available`; see above. */
  function hubDisconnectTargets(report: HubCloudReport): HubWorkspaceReport[] {
    return report.workspaces.filter((row) => row.state !== "disconnected");
  }

  /**
   * Every hub-wide verb's answer: **a table, and the refreshed list.**
   *
   * A table rather than an aggregate, and this is where the recorded refusal in
   * `CloudSection.tsx` gets answered rather than overruled. The objection was
   * that a fan-out *"produces a per-workspace outcome a dialog has nowhere to
   * put"*. It is true that a toast has nowhere to put it. The remedy is not to
   * withhold the verb; it is to stop reaching for a toast.
   * `HubConnectOutcome`, `HubSyncOutcome` and `HubDisconnectOutcome` are already
   * per-workspace shapes precisely because a fan-out had no other way to report,
   * and this normalizes all three into the ONE row shape S19 already pinned —
   * so the page renders one outcome table with one renderer, and a fourth verb
   * added later cannot invent a fifth way of wording a failure.
   *
   * The refreshed report comes along for the same reason every per-row mutation
   * carries one: acting and re-reading are one round trip, so the page never
   * renders the state that existed before the thing it just did. After a
   * hub-wide verb that matters more, not less — every row's rendering moved.
   */
  function hubFanOutActed(
    res: ServerResponse,
    action: "connect" | "sync" | "disconnect",
    workspaces: HubWorkspaceOutcome[],
  ): void {
    json(res, 200, {
      fanOut: {
        action,
        at: new Date().toISOString(),
        ok: workspaces.filter((row) => row.status === "ok").length,
        skipped: workspaces.filter((row) => row.status === "skipped").length,
        failed: workspaces.filter((row) => row.status === "failed").length,
        workspaces,
      },
      report: hubCloudReport(stapleHome()),
    });
  }

  /**
   * The hub, opened for one registry route, with its stored identity — or a
   * refusal that mints nothing. STA-289.
   *
   * The service module addresses the hub through `hubRepositoryId(hub)`, which is
   * `hub.hubId()`, which MINTS when there is no id. So a publish, an adopt or a
   * connect preview on a hub with no identity would invent one on its way to
   * failing, and a later "take on the identity another machine published under"
   * would then have to replace an id nobody chose. The CLI's `requireHubId` refuses
   * up front for the same reason; this is that, for the page.
   *
   * The handle is closed however `work` ends, including across its awaits.
   */
  async function withRegistryHub<T>(work: (hub: Hub, hubId: string) => Promise<T> | T): Promise<T> {
    const hub = Hub.open();
    try {
      const hubId = hub.storedHubId();
      if (hubId === null) {
        throw new StapleError(
          "not_found",
          "This machine's hub has no registry identity yet, so there is nothing to connect, " +
            "publish, back up, restore or adopt. Mint one for an operator to provision, or take " +
            "on the identity another machine published under. Nothing was changed.",
        );
      }
      return await work(hub, hubId);
    } finally {
      hub.close();
    }
  }

  /**
   * Why a hub-wide connect has nothing to do, stated per row.
   *
   * *"Refuse with a stated reason when the fan-out would be empty, rather than
   * answering 200 with zero rows."* A 200 carrying an empty table is the worst
   * available answer: it is indistinguishable, to a reader, from a button that
   * did nothing, and it is indistinguishable to a script from success. The
   * sentences are the fan-out's own — `describeSkip`'s and `hub-preview.ts`'s —
   * because a refusal that paraphrased them would be a fifth wording of the same
   * three facts.
   */
  function hubConnectRefusal(entries: readonly HubConnectEntry[]): string {
    if (entries.length === 0) {
      return (
        "No workspaces are registered on this machine, so there is nothing to connect. " +
        "Running staple in a repository registers it, and it appears here on the next read."
      );
    }
    const rows = entries.map((entry) => `${entry.slug}: ${entry.reason}`).join(" ");
    return (
      `None of the ${entries.length} ${entries.length === 1 ? "workspace" : "workspaces"} ` +
      `registered on this machine can be connected right now, so nothing was sent. ${rows}`
    );
  }

  const server = createServer(async (req, res) => {
    if (isRequestAborted(req, res)) return;
    const url = new URL(req.url ?? "/", "http://localhost");
    REQ_META.set(res, {
      req,
      method: req.method ?? "GET",
      pathname: url.pathname,
      acceptEncoding: String(req.headers["accept-encoding"] ?? ""),
      ifNoneMatch: typeof req.headers["if-none-match"] === "string" ? req.headers["if-none-match"] : null,
    });
    try {
      // The page itself is served without a token: it has to load in order to read the
      // token out of its own URL. Everything it then asks for is gated below.
      if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
        if (url.pathname === "/" || url.pathname === "/index.html") {
          const index = join(UI_DIST_DIR, "index.html");
          let body: Buffer | string;
          const indexStat = statSync(index, { throwIfNoEntry: false });
          if (indexStat && indexStat.isFile()) {
            if (cachedIndexHtml && cachedIndexHtml.path === index && cachedIndexHtml.mtimeMs === indexStat.mtimeMs) {
              body = cachedIndexHtml.body;
            } else {
              body = readFileSync(index, "utf8");
              cachedIndexHtml = { path: index, mtimeMs: indexStat.mtimeMs, body };
            }
          } else {
            body = UNBUILT_PAGE;
          }
          // Loopback visitors get the token seeded into the page, so plain
          // http://localhost:4400 works with no ?token= ritual. Safe because:
          // cross-origin JS cannot read this document (same-origin policy), writes
          // stay Origin-checked regardless, and the Host check below is what stops
          // DNS rebinding — a page fetched as evil.example resolving to 127.0.0.1
          // presents Host: evil.example and gets the plain, tokenless page.
          if (typeof body === "string" && isLoopbackHost(req.headers.host)) {
            body = body.replace(
              "</head>",
              `<script>sessionStorage.setItem("staple:token", ${JSON.stringify(token)});</script></head>`,
            );
          }
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            // The token is in this page's URL until the app scrubs it. Caching the
            // page would put a credential in the disk cache for the next process to
            // find, and the bundle is on loopback anyway.
            "cache-control": "no-store",
          });
          res.end(body);
          return;
        }

        let cachedAsset = staticAssetCache.get(url.pathname);
        if (!cachedAsset) {
          const asset = resolveAsset(url.pathname);
          if (asset) {
            const raw = readFileSync(asset);
            const contentType = contentTypeFor(asset);
            const compressible =
              raw.length >= COMPRESS_MIN_BYTES &&
              (contentType.startsWith("text/") ||
                contentType.includes("javascript") ||
                contentType.includes("json") ||
                contentType.includes("svg"));
            cachedAsset = {
              raw,
              compressible,
              contentType,
            };
            staticAssetCache.set(url.pathname, cachedAsset);
          }
        }
        if (cachedAsset) {
          const ae = String(req.headers["accept-encoding"] ?? "");
          const headers: Record<string, string> = {
            "content-type": cachedAsset.contentType,
            // Vite fingerprints these filenames, so a hit is always the right bytes.
            "cache-control": "public, max-age=31536000, immutable",
          };
          if (cachedAsset.compressible) {
            headers["vary"] = "accept-encoding";
            if (ae.includes("br")) {
              cachedAsset.br ??= brotliCompressSync(cachedAsset.raw, {
                params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
              });
              headers["content-encoding"] = "br";
              res.writeHead(200, headers);
              res.end(cachedAsset.br);
              return;
            }
            if (ae.includes("gzip")) {
              cachedAsset.gzip ??= gzipSync(cachedAsset.raw, { level: 6 });
              headers["content-encoding"] = "gzip";
              res.writeHead(200, headers);
              res.end(cachedAsset.gzip);
              return;
            }
          }
          res.writeHead(200, headers);
          res.end(cachedAsset.raw);
          return;
        }
      }

      // One gate in front of the whole API. Auth precedes method so an
      // unauthenticated caller cannot map the surface by telling 404 from 405.
      if (url.pathname.startsWith("/api/")) {
        if (!authorized(req, url)) {
          deny(
            res,
            401,
            "unauthorized",
            "Missing or invalid token. Open the URL `staple ui` printed, or send X-Staple-Token.",
          );
          return;
        }
        /**
         * WHICH METHODS EACH ROUTE ACCEPTS — and therefore, since every POST is
         * Origin-checked below, which routes can be WRITTEN at all.
         *
         * Two widenings met here and both are load-bearing. Q2 (STA-144) turned a
         * comparison against one literal into a predicate over the `/api/gate/`
         * FAMILY, which is a security change rather than a tidying one: written as
         * `pathname === "/api/action"`, every new POST route would have defaulted
         * to GET-only, been answered with 405 for the POST it actually is, and —
         * had anyone "fixed" that by special-casing the method further down —
         * sailed past the Origin check entirely. On a loopback server that holds
         * the whole tracker, that is a cross-origin-writable endpoint. O7b
         * (STA-141) then added `/api/settings`, the one route that READS AND
         * WRITES on the same path, which is why `expected` is a LIST rather than a
         * string.
         *
         * So the rule is stated once, here, in front of everything, and a route
         * not named below is unchanged: GET only.
         * `test/ui-gate-routes.test.ts` pins all three gate refusals.
         */
        const updateVerb = updateMethod(url.pathname);
        const expected = updateVerb ? [updateVerb] :
          PAGE_ACTIONS.has(url.pathname) ||
          url.pathname === "/api/action" ||
          url.pathname === "/api/update/restart" ||
          url.pathname === "/api/issue/status" ||
          url.pathname === "/api/issue/update" ||
          url.pathname === "/api/sources/verify" ||
          url.pathname === "/api/sources/answer" ||
          /** Withdrawing a recorded decision through the retraction registry. `/api/retractable` is its read. */
          url.pathname === "/api/retract" ||
          /** Voiding a record that should never have existed, what that would take, and restoring it. */
          url.pathname === "/api/void" ||
          url.pathname === "/api/void/preview" ||
          url.pathname === "/api/void/restore" ||
          /** Undoing a scaffold made by mistake, and what that would take. */
          url.pathname === "/api/unscaffold" ||
          url.pathname === "/api/unscaffold/preview" ||
          /** Taking back everything one actor wrote in a time window, and what that would take. */
          url.pathname === "/api/retract-actor" ||
          url.pathname === "/api/retract-actor/preview" ||
          /** Every change to a flow. `/api/flows` and the `/api/flow/…` beside it are the reads. */
          url.pathname === "/api/flow/write" ||
          url.pathname === "/api/flow/record" ||
          url.pathname === "/api/flow/allow-round" ||
          /** A selection's action: Queue, Set priority, Set label, Cancel (batch-actions.ts). */
          url.pathname === "/api/batch" ||
          url.pathname === "/api/glyph/sanitize" ||
          url.pathname.startsWith("/api/gate/") ||
          url.pathname.startsWith("/api/milestone/") ||
          url.pathname === "/api/source" ||
          url.pathname === "/api/sources/bump" ||
          url.pathname.startsWith("/api/relations/") ||
          /**
           * The plan writes. The reads are `/api/plan` and `/api/plan-idea`, which do not
           * share this prefix, so the family admits no read.
           */
          url.pathname.startsWith("/api/plan/") ||
          /**
           * The project writes. `/api/projects` (plural) is the read and does not
           * share this prefix, so the family test admits no read.
           */
          url.pathname.startsWith("/api/project/") ||
          /**
           * The autopilot run verbs: stop, pause, resume. Singular prefix, like the
           * milestone and project families; the read is `/api/runs` (plural), which
           * does not share it, so the family admits no read.
           */
          url.pathname.startsWith("/api/run/") ||
          /**
           * A milestone group's Pause all and Stop all, and a person's Defer or Proceed on an
           * overlap. Named: `/api/runs` and `/api/overlaps` are the reads beside them.
           */
          url.pathname === "/api/runs/group/pause" ||
          url.pathname === "/api/runs/group/stop" ||
          url.pathname === "/api/overlaps/decide" ||
          /** Dismissing an attention row. `/api/attention` is the read and is not this path. */
          url.pathname === "/api/attention/dismiss" ||
          url.pathname === "/api/attention/resolve-hold" ||
          /**
           * The queue's mutating verbs (STA-168). `/api/queue` and
           * `/api/queue/next` are READS and are deliberately NOT in this list, so
           * naming the family by prefix the way the gate routes do would have
           * made two reads cross-origin-writable. The verbs are therefore named.
           */
          QUEUE_WRITE_PATHS.has(url.pathname) ||
          /**
           * Settling a sync conflict. Named, not prefixed, for the same reason
           * the queue's verbs are: `/api/cloud/conflicts` and
           * `/api/cloud/status` are reads sharing the prefix, and a family rule
           * would have made both cross-origin-writable.
           */
          url.pathname === "/api/cloud/conflicts/resolve" ||
          /**
           * S13 (STA-258): the cloud mutations. Named individually for the same
           * reason the conflict verb is — `/api/cloud/status` and
           * `/api/cloud/conflicts` are reads under the same prefix, and a family
           * rule would make both cross-origin-writable.
           *
           * `/api/cloud/devices` is in this list although it READS. It is here
           * because it LEAVES THE MACHINE: it presents this device's credential
           * to the endpoint and asks who else is enrolled. The GET default exists
           * for routes that touch local state, and a route that reaches
           * Cloudflare belongs behind the Origin check with the writes — a
           * cross-origin page that could make this server call out has made a
           * request the user never authorized, whether or not anything changed.
           *
           * There is deliberately NO `/api/cloud/purge`. `staple cloud purge`
           * requires the repository id typed back, and the service checks it on
           * the wire (STA-256). That proves the caller knew the id, which this
           * page knows as well as a person does; it cannot prove anybody read the
           * disclosure. A one-click irreversible remote deletion behind a browser
           * session is not a thing to add.
           */
          url.pathname === "/api/cloud/connect/preview" ||
          url.pathname === "/api/cloud/connect" ||
          url.pathname === "/api/cloud/disconnect" ||
          url.pathname === "/api/cloud/consent" ||
          url.pathname === "/api/cloud/devices" ||
          url.pathname === "/api/cloud/devices/revoke" ||
          /**
           * S17/S19/S21: the per-row routes. Named individually, like every
           * cloud route above and for the same reason — `/api/cloud/status`,
           * `/api/cloud/conflicts` and `/api/cloud/workspaces` are READS under
           * the shared prefix, and a `startsWith("/api/cloud/")` family rule
           * would make all three cross-origin-writable in one line.
           *
           * `/api/hub/unregister` is named rather than prefixed, like every
           * `/api/hub/` route, so that a `/api/hub/…` READ (`/api/hub/workspaces`)
           * does not inherit a write pin nobody asked for.
           */
          url.pathname === "/api/cloud/workspace/connect/preview" ||
          url.pathname === "/api/cloud/workspace/connect" ||
          url.pathname === "/api/cloud/workspace/consent" ||
          url.pathname === "/api/cloud/workspace/disconnect" ||
          url.pathname === "/api/cloud/workspace/sync" ||
          /**
           * members and joining, each named in `MEMBER_POST_ROUTES`. All but the
           * join preview and cancel contact the sync service, and every one is a person's
           * decision, so they sit behind the Origin check with the other cloud writes.
           */
          url.pathname === "/api/plugins/disable" ||
          ["/api/integrations/read", "/api/integrations/write", "/api/integrations/configure"].includes(url.pathname) ||
          MEMBER_POST_ROUTES.includes(url.pathname) ||
          url.pathname === "/api/hub/unregister" ||
          url.pathname === "/api/hub/backup" ||
          /**
           * Setting workspaces up from the page (`workspace-routes.ts`), each named, never by
           * a `/api/hub/` or `/api/fs/` prefix. `/api/fs/list` READS, and is a POST anyway: it
           * lists this computer's folders to whoever holds the token, so a browser must send
           * its Origin with it and the check below must see it. The discover status read is
           * a POST for the same reason: its answer names folders. `GET /api/hub/workspaces`
           * is the one read here, and it names only what is already on the list.
           */
          url.pathname === "/api/fs/list" ||
          url.pathname === "/api/hub/workspaces/inspect" ||
          url.pathname === "/api/hub/workspaces/add" ||
          url.pathname === "/api/hub/workspaces/locate" ||
          url.pathname === "/api/hub/discover" ||
          url.pathname === "/api/hub/discover/status" ||
          url.pathname === "/api/hub/discover/cancel" ||
          url.pathname === "/api/hub/discover/register" ||
          /**
           * S18 (STA-279): the four HUB-WIDE verbs. Named individually, like
           * every cloud and hub route above, and the reason is sharper here
           * than anywhere else on this list.
           *
           * `/api/hub/` now holds six routes and will hold reads later — a
           * `startsWith("/api/hub/")` family rule would pin those reads as
           * cross-origin-writable the day somebody adds one, which is a
           * security change disguised as a tidying. Worse, this family is the
           * one where a mistake is machine-wide: a cross-origin page that
           * could POST `/api/hub/disconnect` would remove every credential on
           * the machine in one request.
           *
           * `/api/hub/sync` is on this list for what it WRITES and for what it
           * SENDS. It is the third route on this server that leaves the
           * machine, after `/api/cloud/devices` and
           * `/api/cloud/workspace/sync`, and it leaves it once per connected
           * workspace — so it is the single route here with the largest
           * outbound blast radius, and the one most obviously belonging behind
           * the Origin check.
           *
           * There is deliberately NO `/api/hub/purge`, for the reason
           * `/api/cloud/purge` does not exist and more so: the confirmation
           * the service checks (STA-256) proves the caller knew an id, not
           * that a person read what it destroys, and a one-click irreversible
           * remote deletion of every workspace at once is not a thing to add.
           */
          url.pathname === "/api/hub/connect/preview" ||
          url.pathname === "/api/hub/connect" ||
          url.pathname === "/api/hub/sync" ||
          url.pathname === "/api/hub/disconnect" ||
          /**
           * S22 (STA-283). Named like its five siblings and never by prefix. It
           * writes the consent that gates publishing this machine's workspace
           * list, so a cross-origin page able to POST it could turn on the one
           * disclosure the product asks for most explicitly.
           */
          url.pathname === "/api/hub/consent" ||
          /**
           * STA-289: the rest of the hub registry leg, eleven routes, each named.
           *
           * Named rather than matched by a `/api/hub/registry/` prefix for the
           * reason every hub route above is: a family rule would pin the next READ
           * added under that prefix as cross-origin-writable. Seven of these leave
           * the machine (connect, publish, backup consent, the backup list, backup
           * create, restore, and adopt's read of the service), and a POST behind the Origin
           * check is where a route that reaches a service belongs — a cross-origin
           * page that could make this server rewind a registry has made the most
           * destructive request on the page without anybody pressing anything.
           */
          url.pathname === "/api/hub/registry/identity/mint" ||
          url.pathname === "/api/hub/registry/identity" ||
          url.pathname === "/api/hub/registry/connect/preview" ||
          url.pathname === "/api/hub/registry/connect" ||
          url.pathname === "/api/hub/registry/disconnect" ||
          url.pathname === "/api/hub/registry/publish" ||
          url.pathname === "/api/hub/registry/backup/consent" ||
          url.pathname === "/api/hub/registry/backups" ||
          url.pathname === "/api/hub/registry/backup/create" ||
          url.pathname === "/api/hub/registry/restore" ||
          url.pathname === "/api/hub/registry/adopt" ||
          /** Budget collection: named in one set; `/api/budget/collection` itself is the GET read. */
          BUDGET_COLLECTION_WRITES.has(url.pathname) ||
          /** Budget capture and bindings: machine-local config writes, named in one set. */
          BUDGET_CONFIG_WRITES.has(url.pathname) ||
          /** CLIProxyAPI hubs: machine-local writes, named in one set; `/api/budget/proxies` itself is the GET read. */
          BUDGET_PROXY_WRITES.has(url.pathname) ||
          /** User-level agent hook management: machine-local writes, never synced. */
          HOOK_WRITES.has(url.pathname) ||
          /** The Usage page's Refresh: a POST, and the one write exempt from the Origin check (below). */
          url.pathname === BUDGET_REFRESH_ROUTE ||
          url.pathname === "/api/budget/forget"
            ? ["POST"]
            : url.pathname === "/api/pages" || url.pathname === "/api/settings" || url.pathname === "/api/analytics/cost-model" || url.pathname === ACCOUNT_MAPPINGS_ROUTE || url.pathname === "/api/labs"
              ? ["GET", "POST"]
              : ["GET"];
        const allow = expected.join(", ");
        if (!expected.includes(req.method ?? "")) {
          deny(res, 405, "method_not_allowed", `${url.pathname} accepts ${allow} only`, { allow });
          return;
        }
        /**
         * Keyed on the ACTUAL method rather than on the pinned one, which is the
         * only change the settings route required here: a POST is Origin-checked
         * wherever it lands, and a GET on a read/write path is not — same guard,
         * same sentence, now stated about the request instead of about the route.
         */
        if ((req.method === "POST" || req.method === "PUT") && !writeAllowed(req) && url.pathname !== BUDGET_REFRESH_ROUTE) {
          /**
           * `detail.reason` names WHY, so the page can tell this refusal from a dead token:
           * a foreign Origin without the token header (`writeAllowed`). The app's own page
           * always sends the header, so from a phone on the tailnet it writes; what lands
           * here is a page that does not hold the token. The page words it
           * ("changes can only be made from this computer's browser") instead of treating
           * it as a credential failure.
           */
          const message = `Cross-origin request rejected (Origin: ${req.headers.origin}); send the UI token in X-Staple-Token to write from another origin`;
          json(res, 403, { error: message, message, code: "forbidden", detail: { reason: "cross_origin" }, retryable: false });
          return;
        }

        /**
         * S10: the post-write trigger, registered ONCE, for every mutating route.
         *
         * On `finish` rather than inline, which buys two properties that matter
         * more than the brevity. The response is already on the wire, so the
         * trigger cannot delay a write no matter what the link is doing — the
         * page's latency is unchanged whether this machine is in automatic mode or
         * not. And `res.statusCode` is settled, so a refused or failed write does
         * not produce a request to Cloudflare: only work that actually happened is
         * worth telling anybody about.
         *
         * `CLOUD_LIFECYCLE_WRITES` is excluded because none of them journals
         * anything. Connecting, disconnecting and listing devices change this
         * machine's relationship to the service; there is no new operation for a
         * sync to carry, and firing one on `disconnect` in particular would be a
         * request made in the act of stopping.
         *
         * Which workspace: the ones the route recorded with `syncTargets` once it
         * knew where it wrote (the Analytics cost model, written to its home), else
         * the `ws` query parameter.
         *
         * A route that records nothing has its workspace read from the query string,
         * else (on an all-workspaces server, where a request naming none is refused
         * when there are several) from the body's `ws`, which the route has read by
         * the time the response finishes. In single-workspace mode the default is exact.
         */
        if (
          req.method === "POST" &&
          !CLOUD_LIFECYCLE_WRITES.has(url.pathname) &&
          // Pages and their links are local to this computer. They produce no sync journal entries.
          url.pathname !== "/api/pages" && !PAGE_ACTIONS.has(url.pathname) &&
          !BUDGET_COLLECTION_WRITES.has(url.pathname) &&
          !BUDGET_CONFIG_WRITES.has(url.pathname) &&
          !HOOK_WRITES.has(url.pathname) &&
          !BUDGET_PROXY_WRITES.has(url.pathname) &&
          url.pathname !== ACCOUNT_MAPPINGS_ROUTE &&
          url.pathname !== BUDGET_REFRESH_ROUTE &&
          url.pathname !== "/api/budget/forget" &&
          // Adding, locating and finding workspaces change the list and folders, never a journalled operation.
          !WORKSPACE_SETUP_POST_ROUTES.includes(url.pathname) &&
          // A run is machine-local and never synchronized (core/run-store.ts): nothing to send.
          !url.pathname.startsWith("/api/run/") &&
          !url.pathname.startsWith("/api/runs/group/") &&
          // Overlap decisions belong to this computer and never travel (migration 037).
          url.pathname !== "/api/overlaps/decide" &&
          // A relation check takes a POST body but never changes the graph.
          url.pathname !== "/api/relations/check" &&
          // Nor does reading what a void, undoing a scaffold, or taking an actor's work back would take.
          url.pathname !== "/api/void/preview" &&
          url.pathname !== "/api/unscaffold/preview" &&
          url.pathname !== "/api/retract-actor/preview" &&
          // Runtime settings and jobs are local to this machine.
          !url.pathname.startsWith("/api/update/") &&
          // A dismissal is a local event, like the cross_blockers_resolved event it answers.
          url.pathname !== "/api/attention/dismiss"
        ) {
          const ws = url.searchParams.get("ws") ?? undefined;
          res.once("finish", () => {
            if (res.statusCode < 200 || res.statusCode >= 300) return;
            const recorded = SYNC_TARGETS.get(res);
            if (recorded || ws !== undefined || !options.hub) {
              for (const target of recorded ?? [ws]) autoSync.postWrite(target);
              return;
            }
            void bodyWorkspace(req).then((named) => autoSync.postWrite(named));
          });
        }
        if (options.afterUpdate && startBackground !== null && url.pathname !== "/api/health" && url.pathname !== "/api/update/restart") {
          const message = "Staple is starting after an update. Try again in a moment.";
          json(res, 503, { error: message, message, code: "starting", retryable: true }, { "retry-after": "1" });
          return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.once("finish", () => {
            if (res.statusCode >= 200 && res.statusCode < 300) clearResponseCache();
          });
        }
        // Behind a Labs experiment that is off: refused here, after who and how may call it.
        await assertRouteGate(req, url);
        if (isRequestAborted(req, res)) return;
      }

      /**
       * `GET /api/health`: which program this is, which release, which page it serves and its
       * pid, so `staple open` can tell a running page for every workspace from anything else
       * on the port and open the browser on it (`running-server.ts`). Opens no database and
       * reads no file: it answers from this process alone, before any workspace is touched,
       * and behind the same token as every other route, which is what makes the answer this
       * home's.
       */
      if (url.pathname === "/api/health") {
        const health: HealthReport = {
          app: "staple",
          version: STAPLE_RELEASE,
          commit: build.commit ?? null,
          channel: build.channel,
          mode: options.hub ? "hub" : "workspace",
          pid: process.pid,
          host: { name: hostname(), remote: viewedRemotely(req) },
          startedAt,
        };
        // Whoever asked for the restart has its answer: the databases may be opened from here on.
        res.once("finish", () => startBackground?.());
        json(res, 200, health);
        return;
      }

      if (url.pathname === "/api/update/restart") {
        await restartForUpdate(req, res);
        return;
      }
      if (updateMethod(url.pathname)) {
        const body = req.method === "GET" ? {} : await readBody(req);
        const result = await handleUpdate(stapleHome(), url, body, req.headers["if-match"]);
        json(res, url.pathname.endsWith("/apply") ? 202 : 200, result);
        return;
      }


      /**
       * Automatic budget collection. One service method per route, the same
       * ones `staple budget setup|unsetup|status|collect` call. Machine-local: nothing
       * here reads or writes a workspace, and nothing replicates.
       */
      if (url.pathname === "/api/budget/collection") {
        const hooks = hookOverview(process.cwd()).map(({ sessions, ...row }) => ({ ...row, sessionCount: sessions.length }));
        json(res, 200, { ...budgetCollectionStatus({ home: stapleHome() }), hooks });
        return;
      }
      if (url.pathname === "/api/hooks") {
        json(res, 200, { host: hostname(), hooks: managedHookOverview({ home: stapleHome(), autoProbe: true }) });
        return;
      }
      if (HOOK_WRITES.has(url.pathname)) {
        const raw = await readRawBody(req);
        let parsed: unknown = {};
        try {
          parsed = raw.trim() === "" ? {} : JSON.parse(raw);
        } catch {
          deny(res, 400, "validation", "The request body is not valid JSON.");
          return;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          deny(res, 400, "validation", "The request body must be a JSON object.");
          return;
        }
        const body = parsed as Record<string, unknown>;
        const home = stapleHome();
        if (url.pathname === "/api/hooks/plan") {
          const provider = typeof body.provider === "string" ? body.provider : "";
          const action = body.action;
          if (action !== "install" && action !== "mode" && action !== "remove" && action !== "adopt") {
            deny(res, 400, "validation", 'action must be "install", "mode", "remove", or "adopt".');
            return;
          }
          const mode = body.mode;
          if (mode !== undefined && mode !== "observe" && mode !== "assist" && mode !== "autopilot") {
            deny(res, 400, "validation", 'mode must be "observe", "assist", or "autopilot".');
            return;
          }
          const planInput = { provider, action: action as HookAction, mode: mode as HookManagedMode | undefined };
          const plan = planHookChange({ ...planInput, home });
          const consent = hookConsents.mint(plan, planInput);
          const { fileDigest: _digest, ...publicPlan } = plan;
          json(res, 200, { plan: publicPlan, consent });
          return;
        }
        if (url.pathname === "/api/hooks/apply") {
          const plan = hookConsents.redeem(body.consent, body.digest, (input) => planHookChange({ ...input, home }));
          json(res, 200, applyHookPlan(plan, { home }));
          return;
        }
        if (url.pathname === "/api/hooks/verify") {
          const providerName = typeof body.provider === "string" ? body.provider : "";
          const provider = HOOK_PROVIDERS[providerName];
          if (!provider || !Object.hasOwn(HOOK_PROVIDERS, providerName)) {
            deny(res, 400, "validation", `Unknown hook provider "${providerName}".`);
            return;
          }
          const probe = probeHook({ provider: providerName, home });
          const row = managedHookRow(provider, { home });
          json(res, 200, { probe, row });
          return;
        }
      }
      /**
       * Budget capture and source bindings (`staple budget capture|bind|unbind|bindings`),
       * one store method each. Machine-local: `<staple home>/config.json`, never a workspace.
       */
      if (url.pathname === "/api/budget/bindings") {
        json(res, 200, budgetConfig(stapleHome()));
        return;
      }
      /**
       * Live polling: on or off, and per bound account its last check (`staple budget live
       * --json`). A read of config.json and the poll state file; it asks nobody.
       */
      if (url.pathname === "/api/budget/polling") {
        json(res, 200, usagePollingStatus(stapleHome()));
        return;
      }
      // Spelled out rather than as BUDGET_REFRESH_ROUTE so the route golden (test/contract-http.test.ts) reads it.
      if (url.pathname === "/api/budget/collection/refresh") {
        const home = stapleHome();
        const result = await collectBudgetNow({ manual: true }, { home, attemptLinker: attemptLinkerFor(home) });
        json(res, 200, { collect: result, polling: usagePollingStatus(home) });
        return;
      }
      let budgetBody: Record<string, unknown> | null = null;
      /**
       * CLIProxyAPI hubs with each pooled account's last check. A read of config.json, whether
       * each key file exists, and the poll state file; it asks nobody and returns no key.
       */
      if (url.pathname === "/api/budget/proxies") {
        json(res, 200, { sources: proxySourcesStatus(stapleHome()) });
        return;
      }
      if (url.pathname === ACCOUNT_MAPPINGS_ROUTE && !fromThisComputer(req)) {
        const message = "Account mappings are only available on this computer.";
        json(res, 403, { error: message, message, code: "forbidden", detail: { reason: "local_only" }, retryable: false });
        return;
      }
      if ((url.pathname === ACCOUNT_MAPPINGS_ROUTE && req.method === "POST") ||
          BUDGET_CONFIG_WRITES.has(url.pathname) || BUDGET_COLLECTION_WRITES.has(url.pathname) || BUDGET_PROXY_WRITES.has(url.pathname) || url.pathname === "/api/budget/forget") {
        /**
         * These bodies are objects. Malformed JSON, `null`, an array or a scalar is the
         * caller's mistake and answers 400 `validation` with nothing changed, rather than the
         * 500 a property read of `null` would otherwise become.
         */
        const raw = await readRawBody(req);
        let parsed: unknown = {};
        let bad: string | null = null;
        if (raw.trim() !== "") {
          try {
            parsed = JSON.parse(raw);
          } catch {
            bad = "The request body is not valid JSON.";
          }
        }
        if (bad === null && (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))) bad = "The request body must be a JSON object.";
        if (bad !== null) {
          json(res, 400, { error: bad, message: bad, code: "validation", detail: { reason: "invalid_body" }, retryable: false });
          return;
        }
        budgetBody = parsed as Record<string, unknown>;
      }
      if (url.pathname === "/api/analytics/account-mappings") {
        const db = sharedHub().db;
        if (budgetBody) {
          const { delete: remove, ...identity } = budgetBody;
          if (remove === true) deleteAccountMapping(db, identity);
          else upsertAccountMapping(db, budgetBody);
        }
        json(res, 200, { accounts: readUsageAccountsWithMappings(db) satisfies LocalBillingAccount[] });
        return;
      }
      if (BUDGET_CONFIG_WRITES.has(url.pathname)) {
        const body = budgetBody!;
        const home = stapleHome();
        if (url.pathname === "/api/budget/capture") {
          if (typeof body.enabled !== "boolean") throw new StapleError("validation", "enabled must be true or false (budget capture on|off).");
          json(res, 200, setBudgetCapture(home, body.enabled));
          return;
        }
        /** `staple budget live on|off`: the page's toggle, which says what turning it on means before it is pressed. */
        if (url.pathname === "/api/budget/live") {
          if (typeof body.enabled !== "boolean") throw new StapleError("validation", "enabled must be true or false (budget live on|off).");
          json(res, 200, setLivePolling(home, body.enabled));
          return;
        }
        if (url.pathname === "/api/budget/bindings/unbind") {
          json(res, 200, unbindBudgetSource(home, bindingHomeOf(body, "")));
          return;
        }
        if (url.pathname === "/api/budget/bindings/bind") {
          const target = bindingHomeOf(body, "");
          if (typeof body.account !== "string") accountRequired();
          if (body.provider !== undefined && body.provider !== null && typeof body.provider !== "string") throw new StapleError("validation", "provider must be a string");
          const replacing = body.replacing;
          if (replacing !== undefined && replacing !== null && (typeof replacing !== "object" || Array.isArray(replacing))) {
            throw new StapleError("validation", "replacing must be the binding being edited: { source, configDir | codexHome }.", { reason: "invalid_body", field: "replacing" });
          }
          json(
            res,
            200,
            bindBudgetSource(home, {
              ...target,
              account: body.account,
              provider: typeof body.provider === "string" ? body.provider : undefined,
              replacing: replacing ? bindingHomeOf(replacing as Record<string, unknown>, "replacing.") : undefined,
            }),
          );
          return;
        }
      }
      if (BUDGET_PROXY_WRITES.has(url.pathname)) {
        const body = budgetBody!;
        const home = stapleHome();
        const optionalText = (key: string): string | undefined => {
          const value = body[key];
          if (value === undefined || value === null) return undefined;
          if (typeof value !== "string") throw new StapleError("validation", `${key} must be a string`, { reason: "invalid_body", field: key });
          return value;
        };
        const id = optionalText("id");
        const statusFor = (sourceId: string) => proxySourcesStatus(home).find((source) => source.id === sourceId) ?? null;
        if (url.pathname === "/api/budget/proxies/save") {
          if (body.enabled !== undefined && body.enabled !== null && typeof body.enabled !== "boolean") {
            throw new StapleError("validation", "enabled must be true or false", { reason: "invalid_body", field: "enabled" });
          }
          const saved = saveProxySource(home, {
            id,
            label: optionalText("label"),
            url: optionalText("url"),
            managementKey: optionalText("managementKey"),
            enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
          });
          json(res, 200, statusFor(saved.id));
          return;
        }
        if (url.pathname === "/api/budget/proxies/delete") {
          if (id === undefined) throw new StapleError("validation", "id is required: the hub to remove.", { reason: "invalid_body", field: "id" });
          json(res, 200, { ...deleteProxySource(home, id), sources: proxySourcesStatus(home) });
          return;
        }
        if (url.pathname === "/api/budget/proxies/test") {
          json(res, 200, await testProxyConnection(home, { id, url: body.url, managementKey: body.managementKey, label: body.label }));
          return;
        }
        if (url.pathname === "/api/budget/proxies/refresh") {
          if (id !== undefined && statusFor(id) === null) {
            throw new StapleError("validation", `No CLIProxyAPI hub "${id}" is saved on this computer.`, { reason: "unknown_source", field: "id" });
          }
          const run = await runProxyPollers({ manual: true, id }, { home, attemptLinker: attemptLinkerFor(home) });
          json(res, 200, run);
          return;
        }
      }
      /**
       * `staple budget forget` / MCP `forget_budget_samples`: remove readings from this
       * machine's hub.db through the one method all three call. POST-only, so it is
       * Origin-checked like every write. Like the collection writes, it journals nothing
       * and never arms the post-write sync trigger. `{ ids }` alone answers the preview
       * (`applied: false`); `{ ids, confirm: true }` is the consent and removes them.
       */
      if (url.pathname === "/api/budget/forget") {
        const body = budgetBody!;
        if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== "string")) {
          deny(res, 400, "validation", "ids must be an array of reading ids.");
          return;
        }
        if (body.confirm !== undefined && typeof body.confirm !== "boolean") {
          deny(res, 400, "validation", "confirm must be true or false.");
          return;
        }
        json(res, 200, forgetBudgetSamples({ ids: body.ids as string[], confirm: body.confirm === true, via: "http" }, { home: stapleHome() }));
        return;
      }
      if (BUDGET_COLLECTION_WRITES.has(url.pathname)) {
        const body = budgetBody!;
        const home = stapleHome();
        if (url.pathname === "/api/budget/collection/collect") {
          const maxFiles = body.maxFiles === undefined ? undefined : Number(body.maxFiles);
          json(res, 200, await collectBudgetNow({ maxFiles }, { home, attemptLinker: attemptLinkerFor(home) }));
          return;
        }
        const action =
          url.pathname === "/api/budget/collection/plan"
            ? body.action
            : url.pathname === "/api/budget/collection/unsetup"
              ? "unsetup"
              : url.pathname === "/api/budget/collection/setup"
                ? "setup"
                : null;
        if (action !== "setup" && action !== "unsetup") {
          deny(res, 400, "validation", 'action must be "setup" or "unsetup".');
          return;
        }
        const deps = { home, attemptLinker: attemptLinkerFor(home) };
        const planFor = (options: SetupOptions) => (action === "setup" ? planBudgetSetup(options, deps) : planBudgetUnsetup(deps));
        if (url.pathname === "/api/budget/collection/plan") {
          const options = budgetSetupOptions(body);
          const plan = planFor(options);
          // A ticket only for a plan that would change something and refuses nothing.
          const consent = plan.changes > 0 && plan.refusals === 0 ? planConsents.mint(plan, options) : null;
          json(res, 200, { plan, consent });
          return;
        }
        /**
         * The consent is the ticket minted with the plan the page showed, and its digest.
         * The options come from the ticket, not from this body, and the plan is rebuilt
         * and compared, so what is applied is what was read.
         */
        if (typeof body.consent !== "string" || body.consent === "") {
          const message = `${action} changes this machine's settings and needs consent: POST /api/budget/collection/plan, show the plan, then send back its consent id and digest. Nothing was changed.`;
          json(res, 400, { error: message, message, code: "validation", detail: { reason: "consent_required" }, retryable: false });
          return;
        }
        const { options } = planConsents.redeem(body.consent, body.digest, action, planFor);
        json(res, 200, action === "setup" ? applyBudgetSetup(options, deps) : applyBudgetUnsetup(deps));
        return;
      }

      if (url.pathname === "/api/bootstrap") {
        const handles = allHandles();
        let { startupWorkspace, navigation } = DEFAULT_CONFIG;
        try {
          ({ startupWorkspace, navigation } = readConfig(stapleHome()).config);
        } catch {
          // A corrupt config.json surfaces on /api/settings and `staple config`; do not block page boot.
        }
        json(res, 200, {
          mode: options.hub ? "hub" : "workspace",
          workspaces: handles.map((h) => ({ slug: h.slug, prefix: h.prefix })),
          /**
           * The computer this server runs on, and whether this page is open from another one
           * (through the tailnet, or a port-forward): its Origin, or failing that its Referer,
           * is not one of this server's own loopback origins. A page names the host when remote.
           */
          host: { name: hostname(), remote: viewedRemotely(req) },
          /**
           * A digest of this computer's list of workspaces as this server last read it (hub
           * mode; null on a single-workspace server, which serves one database whatever the
           * list says). It moves with the list, and the poll's fingerprint carries it.
           */
          registryVersion: options.hub ? registryVersion : null,
          /**
           * Where this computer's All workspaces page is, from a single-workspace page: null on
           * an all-workspaces server (this is it) and when none is running; `{ url, reachable }`
           * when one is, `reachable: false` for a page open from another device
           * (`allWorkspacesDoor`).
           */
          allWorkspaces: await allWorkspacesDoor(req),
          /**
           * Whether planning is set up in each workspace. Planning is not an experiment and
           * this map takes no new keys: experiments are in `labs` below.
           */
          features: Object.fromEntries(handles.map(h => [h.slug, { planning: h.store.planningOn() }])),
          /**
           * Every experiment's effective value, `id -> on`: this computer's, and each
           * workspace's. What a page gates a view or an entry on; Settings → Labs reads the
           * whole state from `/api/labs`. Refetched with the bootstrap on `session.version`.
           */
          labs: labsBootstrap(handles, labsRunning),
          startupWorkspace,
          /** The order of the pages a person saved for this computer (`machine.navigation`): known before first paint. */
          navigation,
          /**
           * The origins a write is accepted from (the Origin check below). A page compares
           * its own origin against these to know, before pressing anything, that it is
           * open somewhere writes are refused: through the tailnet, or a port-forward to
           * a different localhost port.
           */
          writeOrigins: writeOrigins(),
        });
        return;
      }

      /**
       * `GET /api/cloud/status` — read-only, and network-free by construction.
       *
       * `design/sync.md`, on what a surface may do before a repository is
       * connected: *"render 'not connected' and a static hint naming
       * `staple cloud connect`. Static text. No probe, no reachability check, no
       * 'we noticed you might want to connect'. The UI does not prompt."*
       *
       * So this route exists precisely so the UI does NOT have to guess, and it
       * deliberately has no `refresh` parameter. `localCloudStatus` reads files;
       * there is no argument that can make it call out. A polled UI with a
       * refreshing status endpoint would turn one human's page-open into a
       * heartbeat to Cloudflare every few seconds, which is a telemetry channel
       * arrived at by accident — and *"no telemetry, no update check, no
       * discovery request, ever."*
       *
       * GET-only falls out of the method table above, which defaults every route
       * not named there to GET. This one must never be named there.
       *
       * Identity comes from `sync_state.repository_id` rather than the manifest
       * because the server holds a database handle and not a path. That row is
       * written from the manifest at open time by `reconcileRepositoryIdentity`,
       * so it is the same id — and on a workspace old enough not to have the
       * table, the read fails closed to "disconnected", which is true.
       */
      if (url.pathname === "/api/cloud/status") {
        const wanted = url.searchParams.get("ws") ?? undefined;
        // Nothing on this computer's list: no workspace has an identity to be connected about.
        if (options.hub && !wanted && openListed().length === 0) {
          json(res, 200, noIdentityReport());
          return;
        }
        const handle = handleFor(wanted);
        let repositoryId: string | null = null;
        try {
          repositoryId = readStoredRepositoryId(handle.store.db);
        } catch {
          repositoryId = null;
        }
        /**
         * STA-75: both branches now return `CloudSurfaceReport` verbatim — the
         * same object `cloud_status` returns over MCP and `staple cloud status
         * --json` prints. This route used to re-map nine fields by hand and word
         * its own "no sync identity" sentence, and `src/mcp.ts` did both again,
         * slightly differently. One contract, four renderings; the mapping lives
         * in `core/cloud/surface.ts` and nowhere else.
         */
        json(
          res,
          200,
          repositoryId === null
            ? noIdentityReport(handle.dbPath)
            : cloudSurfaceReport(localCloudStatus(stapleHome(), repositoryId), handle.store.db),
        );
        return;
      }

      /**
       * `GET /api/cloud/workspaces` — every registered workspace and its own
       * connection state. STA-275.
       *
       * ## Why this is a separate route and not a field on `/api/cloud/status`
       *
       * `/api/cloud/status` is about ONE workspace and returns a
       * `CloudSurfaceReport`, which carries counters read out of that
       * workspace's database. Folding a list into it would either make the list
       * carry counters — N databases opened and migrated per poll of the
       * settings page — or make the response shape depend on a query parameter,
       * which the UI type mirror could not express.
       *
       * So the list is its own route with its own type, and everything on it
       * comes from files: the hub registry, each workspace's `repository.json`,
       * and the connection records in the staple home. No workspace database is
       * opened by this handler at all.
       *
       * ## Silent, with no `--refresh` equivalent and deliberately no way to add one
       *
       * `hubCloudReport` cannot reach the transport — nothing in its import
       * graph does — so this route is silent by construction rather than by
       * discipline. There is no `?refresh` parameter here and there must never
       * be: a refresh across a hub is one authenticated round trip per
       * workspace, and this page polls. That is *"one human's page-open into a
       * heartbeat to Cloudflare"* with a multiplier on it.
       *
       * `probeCredentials` is likewise NOT passed. Establishing whether each
       * credential is really present means a `security(1)` subprocess per
       * workspace on macOS, and this response is rendered every few seconds.
       * `credentialPresent` therefore comes back `null`, which the type says
       * means "not asked" — an honest third value. `staple cloud status --all`,
       * typed once by a human, is where the probe happens.
       */
      if (url.pathname === "/api/cloud/workspaces") {
        json(res, 200, hubCloudReport(stapleHome()));
        return;
      }

      /**
       * `GET /api/cloud/conflicts` — what two devices disagree about.
       *
       * A local read of one table, so it is available in every cloud state
       * including disconnected: a repository that has synced and then been
       * disconnected still holds its conflicts, and hiding them behind a
       * connection check would make an unsettled decision invisible for as long
       * as the credential was gone.
       */
      if (url.pathname === "/api/cloud/conflicts") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const includeResolved = url.searchParams.get("all") === "1";
        json(res, 200, {
          conflicts: listConflicts(handle.store.db, { includeResolved }),
        });
        return;
      }

      /**
       * `POST /api/cloud/conflicts/resolve` — settle one, from the page.
       *
       * `{ id, take?: "local" | "remote", value?, actor?, ws? }`. Exactly one of
       * `take` and `value` — a resolve with neither is a `validation` error
       * rather than a default, because a default here is the last-write-wins the
       * whole feature removes.
       *
       * No decision is made in this file: the refusals for "already resolved",
       * "no such conflict" and "custom with no value" all live in
       * `resolveConflict`, with one wording that every surface repeats.
       */
      if (url.pathname === "/api/cloud/conflicts/resolve") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const take = body.take as "local" | "remote" | undefined;
        if ((take === undefined) === (body.value === undefined)) {
          deny(
            res,
            400,
            "validation",
            'Pass exactly one of take ("local" or "remote") and value.',
          );
          return;
        }
        json(
          res,
          200,
          resolveConflict(handle.store.db, {
            id: body.id as string,
            choice: take ?? "custom",
            value: body.value,
            actor: bodyActor(body),
            // The page is the person: settling an experiment's conflict is theirs to do.
            person: { via: "settings" },
          }),
        );
        return;
      }

      /**
       * `POST /api/cloud/connect/preview` — step one of two, and the only place
       * an endpoint may be named.
       *
       * Local by construction: `buildConnectPreview` parses a URL, reads the
       * connection record and the device id, and probes the credential store. It
       * cannot reach the network, because `preview.ts` does not import
       * `client.ts` — *"the way to keep a consent mechanism from quietly
       * acquiring a network call is not to remember not to add one; it is to
       * build it somewhere a network call cannot be written."*
       *
       * A POST although it computes rather than commits, because it takes a body
       * and because it has one local side effect worth the Origin check: probing
       * the OS keychain writes and deletes a sentinel item, which on macOS can
       * raise an unlock prompt. That is not a page another origin gets to summon.
       *
       * The response carries the preview AND a consent ticket minted from it.
       * The ticket is the only thing `/api/cloud/connect` will accept, which is
       * what makes "shown before asked" a property of the wire rather than of the
       * client.
       */
      if (url.pathname === "/api/cloud/connect/preview") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const repositoryId = requireRepositoryId(handle);
        const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
        if (endpoint === "") {
          deny(res, 400, "validation", "An endpoint is required to preview a connection.");
          return;
        }
        /**
         * `credentialFile` is `staple cloud connect --credential-file`, offered
         * here for the same reason it is offered there: on a machine whose
         * keychain prompts, or whose keychain the user would rather staple stayed
         * out of, the honest `0600` file is a legitimate choice. The preview then
         * SAYS "a 0600 file in your staple home", so the choice is part of what
         * consent is given to rather than a setting hidden behind it.
         */
        const context = { credentialFile: body.credentialFile === true };
        const preview = buildConnectPreview({
          home: stapleHome(),
          repositoryId,
          endpoint,
          label: typeof body.label === "string" ? body.label : undefined,
          credential: { forceFile: context.credentialFile },
        });
        json(res, 200, { preview, consent: consents.mint(preview, context) });
        return;
      }

      /**
       * `POST /api/cloud/connect` — step two. **No endpoint. No repository id.**
       *
       * `{ consent, digest, token }`, and the absence of the first two fields is
       * the design. There is no wire spelling for "connect to X": the endpoint is
       * a field of the PREVIEW RESPONSE and appears in no request this server
       * accepts. The only thing a connect may carry is an id minted while a
       * preview was being returned, so the description of what is about to happen
       * was necessarily delivered to the client first.
       *
       * The preview is REBUILT here from local state rather than taken from the
       * ticket alone, and the two digests are compared: the ticket's (what the
       * human read) against the rebuilt one (what is true now). A repository that
       * was connected by another process, or a keychain that locked and pushed the
       * credential to a `0600` file, changes something the preview asserted, and
       * consent to a sentence that is no longer true is not consent.
       *
       * `token` is the enrollment credential and is the one secret on this route.
       * It is never stored by this file, never logged, and never echoed: the
       * response is the connection record and the surface report, and
       * `CloudConnection` deliberately does not contain the credential.
       */
      if (url.pathname === "/api/cloud/connect") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const repositoryId = requireRepositoryId(handle);
        const enrollmentSecret = typeof body.token === "string" ? body.token : "";

        /**
         * Redeem first, connect second. `redeem` consumes the ticket, re-derives
         * the preview THROUGH THE TICKET'S OWN endpoint — the callback is how the
         * endpoint gets here at all — and refuses on a mismatch. Every refusal on
         * this path happens before a socket is opened, which is what makes
         * "nothing was sent" a true sentence in each of those messages.
         */
        const { preview, context } = consents.redeem(body.consent, body.digest, (stored, choices) =>
          buildConnectPreview({
            home: stapleHome(),
            repositoryId,
            endpoint: stored.endpoint.origin,
            label: stored.label,
            credential: { forceFile: choices.credentialFile },
          }),
        );

        const outcome = await performConnect(preview, {
          home: stapleHome(),
          enrollmentSecret,
          credential: { forceFile: context.credentialFile },
        });

        json(res, 200, {
          connection: outcome.connection,
          capabilities: outcome.capabilities,
          credentialLocation: outcome.credentialLocation,
          report: cloudReport(handle, repositoryId),
        });
        return;
      }

      /**
       * `POST /api/cloud/disconnect` — local, and only local.
       *
       * *"Disconnect is local. It removes this device's credential, stops all
       * later cloud traffic, and preserves the entire local database including
       * pending outbox operations."* So this route makes NO network call, not
       * even a courtesy "please forget me": a person who has decided to stop
       * talking to a service must not need that service's permission to stop.
       * Revoking the device server-side is the separately named operation below.
       *
       * `confirm` is the CLI's `--yes`, restated. Nothing irreversible happens —
       * the workspace database is untouched — but the credential goes, and a
       * re-connect needs an enrollment secret the user may not have to hand.
       */
      if (url.pathname === "/api/cloud/disconnect") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const repositoryId = requireRepositoryId(handle);
        if (body.confirm !== true) {
          deny(
            res,
            400,
            "validation",
            "Disconnecting removes this machine's credential for this repository. Pass " +
              "confirm to proceed. Your local database, including pending operations, is not " +
              "touched.",
          );
          return;
        }
        const outcome = performDisconnect(stapleHome(), repositoryId);
        json(res, 200, { ...outcome, report: cloudReport(handle, repositoryId) });
        return;
      }

      /**
       * `POST /api/cloud/consent` — the two later consents, one at a time.
       *
       * `{ auto: boolean }` OR `{ backup: boolean }`, and **exactly one**. Two
       * consents are two decisions; a body carrying both would let one click
       * spend both, which is the shape `design/sync.md` separates them to prevent.
       *
       * This writes a file in the staple home — `setConsent` — and nothing else.
       * It is emphatically NOT a workspace setting and never touches
       * `/api/settings`: the workspace database synchronizes, so an `auto` flag
       * stored there would replicate and turn one laptop's decision into a fleet
       * policy. See the header of `core/cloud/connection.ts`.
       *
       * `setConsent` refuses `not_found` on an unconnected repository rather than
       * springing a record into existence, so turning automatic sync on before
       * connecting is an error and not a silent partial connection.
       */
      if (url.pathname === "/api/cloud/consent") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const repositoryId = requireRepositoryId(handle);
        const named = ["auto", "backup"].filter((key) => body[key] !== undefined);
        if (named.length !== 1 || typeof body[named[0]!] !== "boolean") {
          deny(
            res,
            400,
            "validation",
            "Pass exactly one of auto and backup, as a boolean. They are two separate consents " +
              "and are changed one decision at a time.",
          );
          return;
        }
        const key = named[0] as "auto" | "backup";
        setConsent(stapleHome(), repositoryId, { [key]: body[key] as boolean });
        json(res, 200, { report: cloudReport(handle, repositoryId) });
        /**
         * S10: **this route fires no trigger, in either direction.** It writes one
         * file and answers, exactly as it did before automatic sync existed.
         *
         * Firing one on the way ON was the obvious thing to want — a human just
         * said "keep this device up to date", and making them wait for a session
         * tick is a poor first impression. It was written, and then removed,
         * because S13 pinned this route as silent on purpose (`test/network-
         * silence.test.ts`, *"Turning a consent on and off is a local file write
         * and must say nothing to anybody"*), and a lane that quietly relaxed
         * another lane's assertion to make its own feature feel snappier would be
         * spending a guarantee it does not own. The route that SPENDS a consent
         * does one thing; the next trigger — a write, or the session tick — is
         * what acts on it.
         *
         * On the way OFF there is nothing to fire and nothing to send. Stopping is
         * the absence of requests, and the gate is what produces that absence:
         * every later trigger reads `auto: false` and returns before
         * `core/cloud/sync.js` is so much as loaded. A run already in flight is
         * bounded by its own budget. There is deliberately no "tell the service we
         * stopped" either — a device that announced its withdrawal would be making
         * a request in the act of ceasing to make them.
         */
        return;
      }

      /**
       * `POST /api/cloud/devices` — the server's device list, which is the
       * authority.
       *
       * **This route egresses.** It is the only read on this server that does, it
       * is a POST for exactly that reason (see the method gate), and it is never
       * called on mount: the settings section renders its whole connected state
       * from `/api/cloud/status`, which is network-free, and asks for devices only
       * when a human presses the button. A panel that listed devices on open would
       * turn opening settings into a request to Cloudflare — the shape
       * `design/sync.md` calls a heartbeat arrived at by accident.
       */
      if (url.pathname === "/api/cloud/devices") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const repositoryId = requireRepositoryId(handle);
        json(res, 200, { devices: await fetchDevices(stapleHome(), repositoryId) });
        return;
      }

      /**
       * `POST /api/cloud/devices/revoke` — end one device's access, from here.
       *
       * Revoking THIS device is allowed and is a real thing to want: a stolen
       * laptop is revoked from the laptop you still have. `performRevoke` reports
       * it as `self` rather than refusing, and deliberately leaves the local
       * credential in place — it is already useless, and deleting it would
       * conflate revoke with disconnect, which the contract insists on keeping
       * apart.
       *
       * `confirm` because this one is not undoable from here: a revoked device
       * re-enrols with `staple cloud connect` and an enrollment secret, which is
       * a trip to another machine.
       */
      if (url.pathname === "/api/cloud/devices/revoke") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const repositoryId = requireRepositoryId(handle);
        const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
        if (deviceId === "") {
          deny(res, 400, "validation", "A deviceId is required.");
          return;
        }
        if (body.confirm !== true) {
          deny(
            res,
            400,
            "validation",
            "Revoking ends that device's access on its very next request. Pass confirm to " +
              "proceed. Its local data and pending work are untouched.",
          );
          return;
        }
        const outcome = await performRevoke(stapleHome(), repositoryId, deviceId);
        json(res, 200, { ...outcome, report: cloudReport(handle, repositoryId) });
        return;
      }

      /**
       * ─── THE PER-ROW CLOUD SURFACE — S17/S19/S21 ────────────────────────────
       *
       * Five routes under `/api/cloud/workspace/`, each naming the ONE workspace
       * it acts on, plus `/api/hub/unregister` below. Read the import header for
       * why these exist beside the `/api/cloud/*` routes rather than replacing
       * them: those are about the workspace the dialog was opened on and resolve
       * through `handleFor`; these are about a row in a machine-wide list and
       * resolve through the registry.
       *
       * The shape is uniform on purpose. Every one of them answers
       * `{ outcome, report }` — what happened to this row, and the refreshed
       * list — so the surface has one thing to render and cannot end up with six
       * differently-worded outcome lines.
       */

      /**
       * `POST /api/cloud/workspace/connect/preview` — step one, for one row.
       *
       * The single-workspace `/api/cloud/connect/preview` remains the only OTHER
       * route that may name an endpoint, and this one inherits every property of
       * it: `buildHubConnectPreview` imports `preview.ts`, `connection.ts`,
       * `credential-store.ts`, `endpoint.ts` and `hub-scope.ts` and **nothing
       * that reaches `client.ts`** — a walk `test/cloud-hub-connect.test.ts`
       * makes transitively. So this cannot contact the service it is describing,
       * and that is a property of the import graph rather than of this handler's
       * restraint.
       *
       * A skipped row answers with `preview: null` and the fan-out's own sentence
       * for WHY, and mints no ticket. A ticket for something that will not happen
       * would be a consent with no subject.
       */
      if (await memberRoutes.handle(url, req, res)) return;

      if (url.pathname === "/api/cloud/workspace/connect/preview") {
        const body = await readBody(req);
        const addressed = hubRowFor(res, body.slug);
        if (addressed === null) return;
        const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
        if (endpoint === "") {
          deny(res, 400, "validation", "An endpoint is required to preview a connection.");
          return;
        }
        const credentialFile = body.credentialFile === true;
        /**
         * Before the preview, not after: a workspace that records its identity
         * on open has none to preview a connection FOR until it has been opened.
         * This is the whole of STA-281's remedy expressed as a button.
         */
        const workspace = recordIdentityIfOpenWould(addressed);
        const preview = buildHubConnectPreview({
          home: stapleHome(),
          endpoint,
          label: typeof body.label === "string" ? body.label : undefined,
          credential: { forceFile: credentialFile },
          workspaces: [workspace],
        });
        const entry = preview.entries[0]!;
        json(res, 200, {
          slug: workspace.slug,
          action: entry.action,
          /** The fan-out's sentence for this row, skipped or not. Never invented here. */
          reason: entry.reason,
          preview: entry.preview,
          consent: entry.preview === null ? null : consents.mint(entry.preview, { credentialFile }),
          report: hubCloudReport(stapleHome()),
        });
        return;
      }

      /**
       * `POST /api/cloud/workspace/connect` — step two. **No endpoint.**
       *
       * `{ slug, consent, digest, token }`. The absence of an endpoint field is
       * the same structural guarantee `/api/cloud/connect` gives, and it is worth
       * restating that adding a slug did not weaken it: a slug names a workspace
       * this machine already has registered, and no arrangement of registered
       * workspaces can spell a service address.
       *
       * The slug is checked AGAINST THE TICKET, in the rebuild callback. A client
       * that previewed `alpha` and posted the resulting ticket with `slug:
       * "bravo"` would otherwise reach the digest comparison and be refused with
       * "this machine's connection state changed" — true in a sense, and the
       * wrong sentence entirely. Refused here instead, by name.
       */
      if (url.pathname === "/api/cloud/workspace/connect") {
        const body = await readBody(req);
        const workspace = hubRowFor(res, body.slug);
        if (workspace === null) return;
        const repositoryId = hubRepositoryId(workspace);
        const enrollmentSecret = typeof body.token === "string" ? body.token : "";

        const { preview, context } = consents.redeem(body.consent, body.digest, (stored, choices) => {
          if (stored.repositoryId !== repositoryId) {
            throw new StapleError(
              "validation",
              `That confirmation was issued for a different workspace, so it cannot be used to ` +
                `connect "${workspace.slug}". Nothing was sent. Review the connection for this ` +
                `workspace and confirm what that shows.`,
            );
          }
          return buildConnectPreview({
            home: stapleHome(),
            repositoryId,
            endpoint: stored.endpoint.origin,
            label: stored.label,
            credential: { forceFile: choices.credentialFile },
          });
        });

        const outcome = await performConnect(preview, {
          home: stapleHome(),
          enrollmentSecret,
          credential: { forceFile: context.credentialFile },
        });
        hubActed(
          res,
          outcomeOf(
            workspace.slug,
            "connect",
            "ok",
            `Connected to ${outcome.connection.endpoint}. The credential for this machine is in ` +
              `${outcome.credentialLocation}. Automatic sync and backup are off — they are ` +
              `separate decisions.`,
          ),
        );
        return;
      }

      /**
       * `POST /api/cloud/workspace/consent` — the two later consents, for one row.
       *
       * `{ slug, auto }` OR `{ slug, backup }`, and exactly one, for the reason
       * `/api/cloud/consent` gives: two consents are two decisions and a body
       * carrying both would let one press spend both.
       *
       * Writes one file in the staple home and opens no database at all — which
       * is why a row can carry these toggles without the page paying for twelve
       * schema migrations to draw them. Fires no sync trigger, in either
       * direction; see `CLOUD_LIFECYCLE_WRITES` and the note on the
       * single-workspace consent route, which this deliberately copies rather
       * than improves on.
       */
      if (url.pathname === "/api/cloud/workspace/consent") {
        const body = await readBody(req);
        const workspace = hubRowFor(res, body.slug);
        if (workspace === null) return;
        const repositoryId = hubRepositoryId(workspace);
        const named = ["auto", "backup"].filter((key) => body[key] !== undefined);
        if (named.length !== 1 || typeof body[named[0]!] !== "boolean") {
          deny(
            res,
            400,
            "validation",
            "Pass exactly one of auto and backup, as a boolean. They are two separate consents " +
              "and are changed one decision at a time.",
          );
          return;
        }
        const key = named[0] as "auto" | "backup";
        const value = body[key] as boolean;
        // `setConsent` refuses `not_found` on an unconnected repository rather
        // than springing a record into existence, so this cannot become a silent
        // partial connection.
        setConsent(stapleHome(), repositoryId, { [key]: value });
        hubActed(
          res,
          outcomeOf(
            workspace.slug,
            key,
            "ok",
            key === "auto"
              ? value
                ? "Automatic sync is on for this workspace, on this machine only."
                : "Automatic sync is off. Nothing is uploaded until a sync is run."
              : value
                ? "Backup is on for this workspace, on this machine only. It does not turn on sync."
                : "Backup is off. No snapshot will be taken.",
          ),
        );
        return;
      }

      /**
       * `POST /api/cloud/workspace/disconnect` — local, and only local.
       *
       * `performHubDisconnect` is **not** gated on `available`, deliberately, and
       * this route inherits that: the connection record and the credential live
       * in the staple home rather than in the workspace, so disconnecting a
       * workspace whose disk is unmounted is both possible and right. Refusing
       * would leave a live credential behind for precisely the row somebody is
       * most likely to be disconnecting — which is why the surface keeps this one
       * control enabled on a row where everything else is disabled.
       */
      if (url.pathname === "/api/cloud/workspace/disconnect") {
        const body = await readBody(req);
        const workspace = hubRowFor(res, body.slug);
        if (workspace === null) return;
        if (body.confirm !== true) {
          deny(
            res,
            400,
            "validation",
            `Disconnecting removes this machine's credential for "${workspace.slug}". Pass ` +
              "confirm to proceed. Its database, including pending operations and unsettled " +
              "conflicts, is not touched, and no other device is affected.",
          );
          return;
        }
        const row = performHubDisconnect(stapleHome(), { workspaces: [workspace] }).workspaces[0]!;
        hubActed(
          res,
          outcomeOf(
            workspace.slug,
            "disconnect",
            // `failed` is reachable on a single row too — an unreadable
            // connection record — and reporting it as `skipped` would say
            // "nothing needed doing" about a credential still sitting there.
            row.status === "disconnected" ? "ok" : row.status === "failed" ? "failed" : "skipped",
            row.reason,
          ),
        );
        return;
      }

      /**
       * `POST /api/cloud/workspace/sync` — **this route egresses.**
       *
       * One of the two on this server that leave the machine, alongside
       * `/api/cloud/devices`, and it is a POST for that reason as much as for
       * what it writes. It is never called on load: `test/network-silence.test.ts`
       * drives the page's whole mount path and this is not on it.
       *
       * A row that fails answers **200 with `status: "failed"`**, and that is not
       * a swallowed error. `syncAllWorkspaces` deliberately does not throw for a
       * row — every failure becomes a row carrying the service's own message and
       * its own `cloudCode`, because folding `offline`, `revoked` and
       * `rate_limited` into one thrown error is the thing that makes a
       * multi-row table unactionable. Re-throwing here would discard exactly the
       * distinction the fan-out was built to keep.
       */
      if (url.pathname === "/api/cloud/workspace/sync") {
        const body = await readBody(req);
        const workspace = hubRowFor(res, body.slug);
        if (workspace === null) return;
        const row = (await syncAllWorkspaces({ home: stapleHome(), workspaces: [workspace] }))
          .workspaces[0]!;
        hubActed(
          res,
          outcomeOf(
            workspace.slug,
            "sync",
            row.status === "synced" ? "ok" : row.status === "skipped" ? "skipped" : "failed",
            row.reason,
          ),
        );
        return;
      }

      /**
       * `POST /api/hub/unregister` — take a row off the list. S21 (STA-282).
       *
       * ## Why this is not under `/api/cloud/`
       *
       * Because it is not a cloud operation. It deletes a row from the machine
       * registry and touches nothing else — no credential, no connection record,
       * no workspace file. Filing it under `cloud` would be a name that lied
       * about what it reaches, and the method gate's per-route reasoning is only
       * useful while the route names are honest.
       *
       * ## Previews by default, like `hub_prune`
       *
       * Without `confirm` this WRITES NOTHING and answers with what would happen:
       * the path, whether cross-workspace links name it, and whether it is still
       * connected. The surface renders that as its confirmation, which is how the
       * page can say "this unregisters and does not delete data" over a fact
       * rather than over a hope.
       *
       * ## The one refusal this route adds
       *
       * A CONNECTED workspace is refused. The connection record and credential
       * are keyed by repository id in the staple home, and the registry row is
       * the only thing on this machine that points a human at them; removing it
       * leaves a live credential nothing names. Disconnect first — which the
       * surface offers on the same row, and which the refusal says.
       *
       * `deleteHubRegistration` is what makes "never touches the workspace
       * database" structural: it is handed a database connection and a NAME, and
       * has no `fs` and no workspace opener to do damage with.
       */
      /**
       * Back up the hub — S18 (STA-279).
       *
       * Writes the registry and its cross-links, with every path dropped, to a
       * timestamped file in the staple home. Local, so it is available with no
       * connection and no consent beyond the press — which is what "the main hub
       * should always have option to backup" requires. Publishing the same
       * payload to a service is a separate, separately-consented act.
       *
       * Makes no network call, which is why it is safe to reach from a page that
       * `test/network-silence.test.ts` drives.
       */
      /**
       * Setting workspaces up from the page: list folders, preview, add, locate, find. Each one's
       * work is in `workspace-routes.ts`; the method table above pins each POST behind the
       * Origin check. Nothing here journals, and nothing leaves the machine.
       */
      if (url.pathname === "/api/hub/workspaces") {
        json(res, 200, workspaceInventory(req));
        return;
      }
      if (url.pathname === "/api/fs/list") {
        await setupRoute(req, res, (body) => workspaceRoutes.fsList(body, req));
        return;
      }
      if (url.pathname === "/api/hub/workspaces/inspect") {
        await setupRoute(req, res, (body) => workspaceRoutes.inspect(body, req));
        return;
      }
      if (url.pathname === "/api/hub/workspaces/add") {
        await setupRoute(req, res, (body) => workspaceRoutes.add(body));
        return;
      }
      if (url.pathname === "/api/hub/workspaces/locate") {
        await setupRoute(req, res, (body) => workspaceRoutes.locate(body));
        return;
      }
      if (url.pathname === "/api/hub/discover") {
        await setupRoute(req, res, (body) => workspaceRoutes.discoverStart(body));
        return;
      }
      if (url.pathname === "/api/hub/discover/status") {
        await setupRoute(req, res, (body) => workspaceRoutes.discoverStatus(body));
        return;
      }
      if (url.pathname === "/api/hub/discover/cancel") {
        await setupRoute(req, res, (body) => workspaceRoutes.discoverCancel(body));
        return;
      }
      if (url.pathname === "/api/hub/discover/register") {
        await setupRoute(req, res, (body) => workspaceRoutes.discoverRegister(body));
        return;
      }

      if (url.pathname === "/api/hub/backup") {
        const hub = Hub.open();
        try {
          const payload = exportRegistry(hub);
          const dir = join(stapleHome(), "backups");
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          const file = join(dir, `hub-${payload.capturedAt.replace(/[:.]/g, "-")}.json`);
          writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
          json(res, 200, {
            path: file,
            workspaces: payload.workspaces.length,
            crossLinks: payload.crossLinks.length,
            report: hubCloudReport(stapleHome()),
          });
        } finally {
          hub.close();
        }
        return;
      }

      if (url.pathname === "/api/hub/unregister") {
        const body = await readBody(req);
        const workspace = hubRowFor(res, body.slug);
        if (workspace === null) return;
        const connected =
          workspace.repositoryId !== null &&
          (() => {
            try {
              return readConnection(stapleHome(), workspace.repositoryId) !== null;
            } catch {
              // Unreadable is not "connected". A record nobody can parse is
              // reported by the row's own `skip`, and blocking removal on it
              // would make a broken record unremovable from here forever.
              return false;
            }
          })();

        const hub = Hub.open();
        try {
          const preview = hub.previewUnregister(workspace.slug);
          if (body.confirm !== true) {
            json(res, 200, {
              preview: {
                slug: preview.entry.slug,
                prefix: preview.entry.prefix,
                path: preview.entry.path,
                available: workspace.available,
                connected,
                crossLinks: preview.crossLinks,
              },
              report: hubCloudReport(stapleHome()),
            });
            return;
          }
          if (connected) {
            deny(
              res,
              409,
              "conflict",
              `"${workspace.slug}" is still connected on this machine. Removing it from the list ` +
                `would leave its credential here with nothing pointing at it. Disconnect it ` +
                `first — that removes the credential and keeps every byte of its data.`,
            );
            return;
          }
          // A `conflict` naming the cross-workspace links propagates from here
          // when there are links and the caller did not ask for the cascade. The
          // surface offers the cascade as a second press rather than performing
          // it behind the first: deleting a dependency edge is a decision.
          hub.unregister(workspace.slug, { withLinks: body.removeCrossLinks === true });
        } finally {
          hub.close();
        }
        // Evicted now, not on the next request: its store, integration store and discovery
        // state close with this answer, so nothing keeps the removed database open.
        hubEntries(true);
        hubActed(
          res,
          outcomeOf(
            workspace.slug,
            "remove",
            "ok",
            `Removed from this machine's list. Its database and every file beside it are ` +
              `untouched — this unregisters, it does not delete. ` +
              (workspace.available
                ? `Because its files are still here, running staple in ${dirname(workspace.path)} ` +
                  `registers it again.`
                : `Its files are not on this machine, so nothing will register it again.`),
          ),
        );
        return;
      }

      /**
       * ─── THE HUB-WIDE VERBS — S18 (STA-279) ──────────────────────────────────
       *
       * Four routes, and the acceptance criterion they close is *"Hub-wide
       * connect, sync and disconnect are performed from there"* — from the hub
       * panel, which is where the hub is now a thing in its own right.
       *
       * ## A row is a fan-out of size one; the hub is the same call unscoped
       *
       * `buildHubConnectPreview`, `syncAllWorkspaces` and `performHubDisconnect`
       * each take `workspaces?: readonly HubWorkspace[]`, an injection point that
       * replaces the hub enumeration. The `/api/cloud/workspace/*` routes above
       * pass a single-element array. **These routes pass nothing**, so the
       * enumeration is the whole registry — and that is the entire difference
       * between the two families. There is no new core function here, no second
       * definition of "skippable", and no place for the per-row and hub-wide
       * answers to drift apart, because they are the same code with a different
       * argument.
       *
       * ## THE RECORDED REFUSAL, AND WHY IT NO LONGER HOLDS
       *
       * `CloudSection.tsx` carried this, and it was right when it was written:
       *
       *   > connecting every workspace at once spends one enrollment secret
       *   > against N services and produces a per-workspace outcome a dialog has
       *   > nowhere to put, so naming `staple cloud connect --all` was more use
       *   > than a button asking for less than the CLI preview does.
       *
       * Two objections. Both are answered by building the thing properly rather
       * than by declining to build it.
       *
       * **"One secret against N services."** The remedy is that the secret is
       * never offered to a service the human has not been shown, per workspace,
       * by name. `/api/hub/connect/preview` returns the fan-out preview whose
       * every actionable row carries its own `ConnectPreview` — the endpoint, the
       * repository id, the device id, the label and the credential store that
       * row's secret is about to go into — and a row that would be skipped
       * carries `preview: null` and the fan-out's own sentence for why. A
       * workspace already talking to a DIFFERENT service is one of those skips,
       * and it says which service. Then the confirm carries ONE TICKET PER ROW,
       * so the consent is literally over the enumeration rather than over a
       * count: `willConnect: 9` is a number, and agreeing to a number is not
       * agreeing to anything. And the enumeration is re-derived and compared
       * before the secret moves, so a workspace registered or connected while the
       * screen was up is a REFUSAL, not a silent tenth connection.
       *
       * What this deliberately does NOT offer is `--reconnect`. Replacing an
       * existing credential and resetting its consents is destructive, and doing
       * it to N workspaces behind one press is the unbounded blast radius the
       * refusal above was actually worried about. An already-connected workspace
       * is skipped here and has its own Connect button on its own row.
       *
       * It equally does not open any workspace database. A row that has not
       * recorded a sync identity yet is skipped, with `describeSkip`'s sentence
       * saying that opening it records one — which its own row's Connect button
       * does, for one workspace, on one press. A hub-wide connect that took the
       * `recordIdentityIfOpenWould` door would migrate the schema of every
       * project on the machine behind a single button, which is exactly what
       * `hub-scope.ts` exists to prevent.
       *
       * **"An outcome a dialog has nowhere to put."** True of a dialog, and the
       * conclusion drawn from it was wrong. `HubConnectOutcome`, `HubSyncOutcome`
       * and `HubDisconnectOutcome` are per-workspace shapes precisely because a
       * fan-out had no other way to report; `hubFanOutActed` normalizes all three
       * into the row shape S19 already pinned, and the page renders a TABLE. A
       * toast was the wrong container, not the outcome the wrong shape.
       *
       * ## What is still not here
       *
       * No hub-wide purge, and nothing that reaches `staple cloud purge`. The
       * service checks a purge's typed confirmation (STA-256), which proves the
       * caller knew an id and not that a person read the disclosure, and a
       * one-click irreversible remote deletion is worse hub-wide than per
       * workspace by exactly the factor this whole family multiplies by.
       */

      /**
       * `POST /api/hub/connect/preview` — step one, for the whole registry.
       *
       * **Reaches no network, and that is the import graph rather than this
       * handler's restraint.** `buildHubConnectPreview` lives in `hub-preview.ts`,
       * which imports `preview.ts`, `connection.ts`, `credential-store.ts`,
       * `endpoint.ts` and `hub-scope.ts` and **nothing that reaches `client.ts`**;
       * `test/cloud-hub-connect.test.ts` walks that graph transitively and
       * asserts it, and `test/network-silence.test.ts` drives this route under a
       * real spy. It is a separate file from `hub-connect.ts` for exactly this
       * reason — if the two are ever merged, the graph walk fails, which is the
       * review moment.
       *
       * One ticket per ACTIONABLE row, and none for a skipped one: a consent for
       * something that will not happen is a consent with no subject.
       */
      if (url.pathname === "/api/hub/connect/preview") {
        const body = await readBody(req);
        const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
        if (endpoint === "") {
          deny(res, 400, "validation", "An endpoint is required to preview a hub-wide connection.");
          return;
        }
        const credentialFile = body.credentialFile === true;
        const preview = buildHubConnectPreview({
          home: stapleHome(),
          endpoint,
          label: typeof body.label === "string" ? body.label : undefined,
          credential: { forceFile: credentialFile },
          /**
           * `workspaces` OMITTED. This is the whole of "hub-wide": the fan-out
           * enumerates the registry itself, through `listHubWorkspaces()`, which
           * opens the hub READ-ONLY and opens no workspace database at all.
           */
        });

        const actionable = preview.entries.filter((entry) => entry.preview !== null);
        if (actionable.length === 0) {
          deny(res, 409, "conflict", hubConnectRefusal(preview.entries));
          return;
        }
        /**
         * A HONEST CEILING, rather than a silent one. `ConsentTicketStore` holds
         * `MAX_OUTSTANDING_CONSENTS` tickets and evicts the oldest first, so a
         * fan-out wider than that would quietly invalidate its own earliest
         * tickets and then refuse them at confirm time with "that consent has
         * expired" — a true sentence about the wrong thing. Refused up front,
         * naming the per-row route as the remedy.
         */
        if (actionable.length > MAX_OUTSTANDING_CONSENTS) {
          deny(
            res,
            409,
            "conflict",
            `${actionable.length} workspaces would be connected, and this server holds at most ` +
              `${MAX_OUTSTANDING_CONSENTS} outstanding confirmations — a wider fan-out would ` +
              `discard its own earliest consent before you could give it. Connect them from ` +
              `their own rows, or use \`staple cloud connect --all\` at a terminal, which has ` +
              `no such limit because it does not carry consent over HTTP.`,
          );
          return;
        }

        json(res, 200, {
          preview,
          consents: actionable.map((entry) => ({
            slug: entry.slug,
            // `entry.preview` is non-null by the filter above.
            consent: consents.mint(entry.preview!, { credentialFile }),
          })),
          report: hubCloudReport(stapleHome()),
        });
        return;
      }

      /**
       * `POST /api/hub/connect` — step two. **No endpoint. No repository id.**
       *
       * `{ consents: [{ slug, consent, digest }], token }`, and the absence of the
       * first two fields is structural and load-bearing. There is no wire spelling
       * for "connect everything to X": the endpoint is a field of the PREVIEW
       * RESPONSE and appears in no request this server accepts, on this route or
       * any other except the two preview routes. A ticket is minted only in the
       * act of returning a preview, so the bytes naming each service, each
       * repository, each device and each credential store were necessarily
       * delivered to the client before any ticket existed for it to send back.
       * See `src/core/cloud/consent.ts`, and the comment above
       * `/api/cloud/connect`, which this restates N times over.
       *
       * ## Three refusals, in this order, and the order is deliberate
       *
       * 1. **A blank enrollment secret, BEFORE any ticket is redeemed.**
       *    `performHubConnect` validates it too, but only after the tickets are
       *    consumed — and burning N consents over an empty password field is a
       *    materially worse failure than burning one. Checked here so the same
       *    tickets still work on the retry.
       * 2. **Each ticket, against the row it names.** `redeem` consumes it,
       *    re-derives that row's preview from local state and refuses on a
       *    mismatch, so every per-row fact the human read is re-checked. The slug
       *    is compared inside the rebuild callback, by NAME, for the reason
       *    `/api/cloud/workspace/connect` does it: without that check a ticket
       *    previewed for `alpha` and posted against `bravo` reaches the digest
       *    comparison and is refused with "this machine's connection state
       *    changed" — true in a sense, and the wrong sentence entirely.
       * 3. **The enumeration, against the one that was shown.** The fan-out
       *    preview is rebuilt and its actionable set compared to the consented
       *    set. A workspace that appeared is refused because consent to three is
       *    not consent to a fourth; one that vanished is refused because the
       *    screen described something that is no longer true. Either way nothing
       *    is sent, and the remedy is to look at the new preview.
       */
      if (url.pathname === "/api/hub/connect") {
        const body = await readBody(req);
        const enrollmentSecret = typeof body.token === "string" ? body.token : "";
        if (enrollmentSecret.trim() === "") {
          deny(
            res,
            400,
            "validation",
            "An enrollment credential is required. It is offered to each workspace in turn, and " +
              "a workspace whose service does not accept it is reported rather than aborting the " +
              "others. Nothing was sent, and the confirmations you were issued are still valid.",
          );
          return;
        }

        const offered = Array.isArray(body.consents) ? body.consents : [];
        if (offered.length === 0) {
          deny(
            res,
            400,
            "validation",
            "A hub-wide connect must carry the confirmations the preview issued, one for each " +
              "workspace it named. There is no way to name an endpoint here: connecting requires " +
              "having been shown, in a prior response, every service and repository it would bind.",
          );
          return;
        }

        const registry = listHubWorkspaces();
        /** slug -> the digest of the preview that row's consent was given to. */
        const agreed = new Map<string, string>();
        let endpoint: string | null = null;
        let label: string | null = null;
        let credentialFile: boolean | null = null;

        for (const raw of offered) {
          const ticket = raw as { slug?: unknown; consent?: unknown; digest?: unknown };
          const slug = typeof ticket.slug === "string" ? ticket.slug.trim() : "";
          if (slug === "") {
            deny(
              res,
              400,
              "validation",
              "Every confirmation in a hub-wide connect names the workspace it was issued for. " +
                "There is no wire spelling for 'the rest of them' here on purpose.",
            );
            return;
          }
          if (agreed.has(slug)) {
            deny(
              res,
              400,
              "validation",
              `"${slug}" appears twice in this confirmation. One consent buys one connection.`,
            );
            return;
          }
          const workspace = registry.find((entry) => entry.slug === slug);
          if (!workspace) {
            throw new StapleError(
              "not_found",
              `No workspace "${slug}" is registered on this machine. The registry is enumerated ` +
                `on every read, so a workspace unregistered a moment ago is already gone from it.`,
            );
          }
          const repositoryId = hubRepositoryId(workspace);

          let redeemed;
          try {
            redeemed = consents.redeem(ticket.consent, ticket.digest, (stored, choices) => {
              if (stored.repositoryId !== repositoryId) {
                throw new StapleError(
                  "validation",
                  `That confirmation was issued for a different workspace, so it cannot be used ` +
                    `to connect "${slug}". Nothing was sent. Review the hub-wide connection ` +
                    `again and confirm what that shows.`,
                );
              }
              return buildConnectPreview({
                home: stapleHome(),
                repositoryId,
                endpoint: stored.endpoint.origin,
                label: stored.label,
                credential: { forceFile: choices.credentialFile },
              });
            });
          } catch (error) {
            /**
             * **A FAN-OUT'S REFUSAL HAS TO NAME THE ROW IT IS ABOUT.**
             *
             * `ConsentTicketStore`'s own sentences are written for one
             * workspace, where the subject is unambiguous: *"This machine's
             * connection state changed while that preview was on screen."* Said
             * about a screen listing four workspaces, that is the exact failure
             * this epic keeps meeting from different directions — a true
             * sentence that leaves a reader with four directories to go and
             * check. `hub-sync.ts` makes the same argument about why `offline`
             * and `revoked` must not both fold into `conflict`.
             *
             * The code is preserved, so the HTTP status and any script reading
             * it are unchanged; only the subject is added. Re-thrown rather than
             * `deny`d because these are the codes the catch-all already maps
             * correctly, and a second mapping here would be a place for the two
             * to disagree.
             */
            if (error instanceof StapleError) {
              throw new StapleError(error.code, `Confirming "${slug}": ${error.message}`);
            }
            throw error;
          }
          const { preview, context } = redeemed;

          /**
           * ONE GESTURE, ONE SERVICE, ONE CREDENTIAL CHOICE. Every ticket came
           * out of a single preview, which has a single endpoint and a single
           * credential-store decision, so a disagreement here means two previews
           * were mixed — and a fan-out assembled out of two screens is a
           * consent nobody gave in one piece.
           */
          if (endpoint === null) {
            endpoint = preview.endpoint.origin;
            label = preview.label;
            credentialFile = context.credentialFile;
          } else if (
            preview.endpoint.origin !== endpoint ||
            preview.label !== label ||
            context.credentialFile !== credentialFile
          ) {
            deny(
              res,
              400,
              "validation",
              "These confirmations came from more than one preview, so they do not describe one " +
                "decision. Nothing was sent. Review the hub-wide connection again.",
            );
            return;
          }
          agreed.set(slug, previewDigest(preview));
        }

        /**
         * THE ENUMERATION, RE-DERIVED. `endpoint` and `label` come out of the
         * tickets and out of nothing else — the request could not name them —
         * which is why this rebuild is possible at all without a field the design
         * refuses to accept.
         */
        if (endpoint === null) {
          // Unreachable: the loop above ran at least once and every path through
          // it either sets this or returns. Stated rather than asserted away,
          // because the alternative is a `!` on the one value this whole route
          // exists to make sure the request could not supply.
          deny(res, 400, "validation", "No confirmation named a service. Nothing was sent.");
          return;
        }
        const preview = buildHubConnectPreview({
          home: stapleHome(),
          endpoint,
          label: label ?? undefined,
          credential: { forceFile: credentialFile === true },
        });
        const actionable = preview.entries.filter((entry) => entry.preview !== null);
        const appeared = actionable.filter((entry) => !agreed.has(entry.slug)).map((e) => e.slug);
        const vanished = [...agreed.keys()].filter(
          (slug) => !actionable.some((entry) => entry.slug === slug),
        );
        if (appeared.length > 0 || vanished.length > 0) {
          deny(
            res,
            409,
            "conflict",
            "This machine's workspaces changed while that preview was on screen, so it no longer " +
              "describes what would happen. Nothing was sent. " +
              (appeared.length > 0
                ? `Not covered by what you agreed to: ${appeared.join(", ")}. `
                : "") +
              (vanished.length > 0
                ? `No longer connectable: ${vanished.join(", ")}. `
                : "") +
              "Review the hub-wide connection again and read what it now says.",
          );
          return;
        }
        for (const entry of actionable) {
          if (previewDigest(entry.preview!) !== agreed.get(entry.slug)) {
            deny(
              res,
              409,
              "conflict",
              `What connecting "${entry.slug}" would do has changed since that preview was ` +
                `shown, so it no longer describes what you agreed to. Nothing was sent. Review ` +
                `the hub-wide connection again.`,
            );
            return;
          }
        }

        const outcome = await performHubConnect(preview, {
          home: stapleHome(),
          enrollmentSecret,
          credential: { forceFile: credentialFile === true },
        });
        hubFanOutActed(
          res,
          "connect",
          outcome.workspaces.map((row) =>
            outcomeOf(
              row.slug,
              "connect",
              row.status === "connected" ? "ok" : row.status === "failed" ? "failed" : "skipped",
              row.reason,
            ),
          ),
        );
        return;
      }

      /**
       * `POST /api/hub/sync` — **this route egresses, once per connected
       * workspace.**
       *
       * The widest outbound surface on this server, and it is a POST for that
       * reason as much as for what it writes. **It is not on the page's mount
       * path**: `test/network-silence.test.ts` drives every route an opening
       * settings panel touches and this is deliberately absent from all of those
       * lists, exactly as `/api/cloud/workspace/sync` and `/api/cloud/devices`
       * are. A settings page that synchronized the machine when you opened it
       * would be the heartbeat `design/sync.md` describes as arrived at by
       * accident, multiplied by the size of the registry.
       *
       * A row that fails answers **200 with `status: "failed"`**, and that is not
       * a swallowed error. `syncAllWorkspaces` deliberately does not throw for a
       * row: every failure becomes a row carrying the service's own message and
       * its own `cloudCode`, because folding `offline`, `revoked` and
       * `rate_limited` into one thrown error is the thing that makes a
       * twelve-row table unactionable. Re-throwing here would discard exactly the
       * distinction the fan-out was built to keep.
       */
      if (url.pathname === "/api/hub/sync") {
        const before = hubCloudReport(stapleHome());
        const targets = hubSyncTargets(before);
        if (targets.length === 0) {
          /**
           * Refused rather than answered 200 with an empty table, and the reason
           * distinguishes the three ways of having nothing to do. A single
           * "nothing to sync" would send somebody looking for a network problem
           * when the answer is that they have not connected anything.
           */
          const connected = hubDisconnectTargets(before);
          const detail =
            before.workspaces.length === 0
              ? "No workspaces are registered on this machine."
              : connected.length === 0
                ? `None of the ${before.workspaces.length} registered ` +
                  `${before.workspaces.length === 1 ? "workspace is" : "workspaces are"} ` +
                  `connected on this machine. Connecting is a separate consent, and a sync run ` +
                  `does not get to spend it.`
                : `${connected.length} ${connected.length === 1 ? "workspace is" : "workspaces are"} ` +
                  `connected but not available to synchronize right now. ` +
                  connected.map((row) => `${row.slug}: ${row.skipDetail ?? "unavailable"}`).join(" ");
          deny(res, 409, "conflict", `There is nothing to synchronize. ${detail}`);
          return;
        }

        /**
         * `workspaces` OMITTED — the fan-out enumerates the registry. Nothing
         * here loops over `handleFor`, which in single-workspace mode would
         * answer with the server's own workspace whatever it was asked and turn a
         * hub-wide sync into one workspace synchronized N times.
         */
        const outcome = await syncAllWorkspaces({ home: stapleHome() });
        hubFanOutActed(
          res,
          "sync",
          outcome.workspaces.map((row) =>
            outcomeOf(
              row.slug,
              "sync",
              row.status === "synced" ? "ok" : row.status === "failed" ? "failed" : "skipped",
              row.reason,
            ),
          ),
        );
        return;
      }

      /**
       * `POST /api/hub/disconnect` — local, and only local, N times over.
       *
       * `performHubDisconnect` inherits `performDisconnect`'s contract exactly:
       * **no network call**, not even a courtesy one, and the entire local
       * database of every workspace preserved including pending outbox
       * operations. A person who has decided to stop talking to a service must
       * not need that service's permission to stop, and that is no less true of
       * twelve workspaces than of one — which is why this route is **not gated on
       * service availability**, and not gated on `available` either. The
       * credential lives in the staple home, so disconnecting a workspace whose
       * disk is unmounted is both possible and right; refusing would leave a live
       * credential behind for precisely the workspace somebody is most likely to
       * be disconnecting. Same reasoning as the per-row route above.
       *
       * ## Why the empty check comes before the confirmation
       *
       * `confirm` is the CLI's `--yes`, and the confirmation NAMES THE COUNT AND
       * THE WORKSPACES — which it can only do once it knows them. So the order is
       * "is there anything to do", then "are you sure about these". Asking for a
       * confirmation of nothing, and then reporting that nothing was there, would
       * be two round trips to learn one fact.
       */
      if (url.pathname === "/api/hub/disconnect") {
        const body = await readBody(req);
        const before = hubCloudReport(stapleHome());
        const targets = hubDisconnectTargets(before);
        if (targets.length === 0) {
          deny(
            res,
            409,
            "conflict",
            "There is nothing to disconnect. " +
              (before.workspaces.length === 0
                ? "No workspaces are registered on this machine."
                : `None of the ${before.workspaces.length} registered ` +
                  `${before.workspaces.length === 1 ? "workspace is" : "workspaces are"} ` +
                  `connected on this machine, so no credential is stored for any of them.`),
          );
          return;
        }
        if (body.confirm !== true) {
          deny(
            res,
            400,
            "validation",
            `Disconnecting the hub removes this machine's credential for ${targets.length} ` +
              `connected ${targets.length === 1 ? "workspace" : "workspaces"}: ` +
              `${targets.map((row) => row.slug).join(", ")}. Pass confirm to proceed. Every ` +
              `database, including pending operations and unsettled conflicts, is untouched, no ` +
              `other device is affected, and no remote copy is deleted. Re-connecting later needs ` +
              `an enrollment credential.`,
          );
          return;
        }
        /**
         * `workspaces` OMITTED. The registry is the enumeration.
         *
         * `performHubDisconnect` reports a row it could not act on as a
         * `failed` ROW rather than throwing — a connection record this build
         * refuses to parse is the only way to get one — so a corrupt file
         * belonging to one workspace cannot abort the fan-out and hide the
         * disconnections that already happened. That per-row catch was added
         * for this route: without it, three connected workspaces and one
         * unreadable record produced two deleted credentials, an exception
         * about a JSON file, and no outcome table at all.
         */
        const outcome = performHubDisconnect(stapleHome());
        hubFanOutActed(
          res,
          "disconnect",
          outcome.workspaces.map((row) =>
            outcomeOf(
              row.slug,
              "disconnect",
              row.status === "disconnected" ? "ok" : row.status === "failed" ? "failed" : "skipped",
              row.reason,
            ),
          ),
        );
        return;
      }

      /**
       * `POST /api/hub/consent` — the HUB's own consent. S22 (STA-283).
       *
       * `{ registry: boolean }`, keyed by `hub.storedHubId()`, and it resolves no
       * workspace at all.
       *
       * ## Why this is a new route rather than a fourth key on the two that exist
       *
       * It was very nearly one. `/api/cloud/consent` and
       * `/api/cloud/workspace/consent` both take `["auto", "backup"]` and refuse
       * a body naming more than one, and adding `"registry"` to those two
       * literals is a two-character change that would have worked in hub mode.
       *
       * It would have been the wrong-subject defect this whole file is careful
       * about, in its purest form. `/api/cloud/consent` resolves through
       * `handleFor(body.ws)`, and **in single-workspace mode `handleFor` ignores
       * its argument** and returns the workspace the server was started on. A
       * consent that belongs to the HUB, posted there, would be written into
       * `~/.staple/cloud/<that workspace's repositoryId>.json` — silently, on the
       * ordinary `staple ui` configuration, under a key naming the wrong thing
       * entirely. `/api/cloud/workspace/consent` is no better: it is keyed by
       * `hubRepositoryId(workspace)` by construction.
       *
       * So the hub's consent goes where the hub's other verbs go, and its
       * subject is legible from its name.
       *
       * ## No network call, and the reason it cannot become one
       *
       * `setRegistryConsent` writes one file in the staple home. Unlike
       * `setBackupConsent` it asks the server nothing, because this consent has
       * one half rather than two: there is no wire spelling for "this machine may
       * describe itself", and every operation it gates is an ordinary push the
       * credential already authorizes. It is enforced entirely on this side, by
       * `requireRegistryConsent` at the head of every egress path in
       * `hub-registry-service.ts`.
       *
       * ## Refuses on an unconnected hub rather than creating a record
       *
       * Inherited from `setConsent`, and the surface disables the switch rather
       * than letting it error — but the route refuses regardless, because a
       * client is not the surface. *"Before a repository is connected, no cloud
       * setting, credential or request may exist at all"*, and `at all` is not
       * satisfied by a file recording a consent for a connection that is not
       * there.
       */
      if (url.pathname === "/api/hub/consent") {
        const body = await readBody(req);
        if (typeof body.registry !== "boolean") {
          deny(
            res,
            400,
            "validation",
            "Pass registry as a boolean. It is the hub's own consent — whether this machine may " +
              "publish its workspace registry — and it is separate from every workspace's " +
              "connect, automatic sync and backup consents.",
          );
          return;
        }
        /**
         * `storedHubId()`, never `hubId()`. The latter MINTS, and a route that
         * minted a permanent identity while refusing the request would leave a
         * value behind that nothing asked for. A hub with no stored id has never
         * been connected, so the refusal below is the right answer anyway.
         */
        const hub = Hub.openReadOnly();
        let hubId: string | null;
        try {
          hubId = hub.storedHubId();
        } finally {
          hub.close();
        }
        if (hubId === null) {
          throw new StapleError(
            "not_found",
            "This machine's hub has no identity yet, so it has never been connected and there " +
              "is no connection for this consent to be recorded against. Connect the hub first.",
          );
        }

        /**
         * ─── THE ACKNOWLEDGEMENT CROSSES THE WIRE, AND THAT IS THE POINT ─────
         *
         * `setRegistryConsent` refuses to ENABLE unless handed the disclosure
         * verbatim — evidence that the caller had the sentence in hand. It is
         * not authentication; a caller can look the constant up. What it removes
         * is *"somebody adds a toggle, wires it to the setter, and nobody
         * notices the screen was never built."*
         *
         * That argument means nothing here if this route supplies the constant
         * itself. A server that passed `REGISTRY_DISCLOSURE` on the client's
         * behalf would satisfy the check while proving exactly nothing about
         * whether anything was ever displayed — the check would have been
         * spent, not honoured. It is the same failure `/api/cloud/connect` would
         * have if it accepted an `endpoint`: a property that holds inside the
         * process, discarded at the last surface.
         *
         * **So the CLIENT sends it back, and this route forwards what the client
         * sent — never a constant of its own.** The browser's only source for
         * the sentence is `report.self.registry.disclosure`, which it can only
         * have by fetching the report that draws the panel. A caller that never
         * had the panel cannot produce the string, and `setRegistryConsent`
         * refuses it. The disclosure therefore travels OUT in a report and back
         * IN on the grant, which is the same one-way-then-back shape the connect
         * preview and its ticket have.
         *
         * Withdrawing carries nothing, because `setRegistryConsent` requires
         * nothing to withdraw: making it harder to turn off than on is the wrong
         * asymmetry in a revocation that has to work offline.
         */
        const acknowledgement =
          typeof body.disclosure === "string" ? body.disclosure : undefined;
        const outcome = setRegistryConsent(
          stapleHome(),
          hubId,
          body.registry,
          acknowledgement,
        );
        json(res, 200, {
          outcome: outcomeOf(
            "",
            "registry",
            "ok",
            outcome.enabled
              ? "Publishing this machine's workspace registry is on. What that discloses is " +
                "stated above the switch, and is unchanged by turning it on."
              : "Publishing this machine's workspace registry is off. Nothing about your " +
                "workspace list leaves this machine.",
          ),
          report: hubCloudReport(stapleHome()),
        });
        return;
      }

      /**
       * ─── THE HUB REGISTRY LEG — STA-289 ──────────────────────────────────────
       *
       * Identity, connect, disconnect, publish, hub backups, restore and adopt: the
       * rest of what `staple hub registry` does, so the publish switch above stops
       * being permanently disabled on a machine that never opened a terminal.
       *
       * Every one of these addresses the hub through `hub.storedHubId()` and the
       * service module, and none goes near `handleFor` — in single-workspace mode
       * that ignores its argument and returns the workspace the server booted on, so
       * a hub-scoped write through it would land under that workspace's id.
       * `test/ui-hub-registry.test.ts` runs the whole leg in that mode and asserts
       * the workspace's id never gains a connection.
       *
       * None of them mints an identity except the one route named for it. The
       * service's `hubRepositoryId` is `hub.hubId()`, which mints, so each route
       * refuses on a hub with no stored id BEFORE the service is called — see
       * `withRegistryHub`.
       */

      /** `POST /api/hub/registry/identity/mint` — `staple hub registry id`. Local. */
      if (url.pathname === "/api/hub/registry/identity/mint") {
        const hub = Hub.open();
        let hubId: string;
        let minted: boolean;
        try {
          minted = hub.storedHubId() === null;
          hubId = hub.hubId();
        } finally {
          hub.close();
        }
        json(res, 200, { hubId, minted, report: hubCloudReport(stapleHome()) });
        return;
      }

      /**
       * `POST /api/hub/registry/identity` — take on an identity another machine
       * published under. Local. `{ hubId, confirm? }`.
       *
       * Replacing an existing id asks first: without `confirm` the answer is 200
       * with `needsConfirm` and the core's own orphan notice, and nothing changes.
       * The notice is stated whenever there is a previous id, and never branched on
       * whether that id was used — a disconnect leaves no evidence either way, so
       * "was it used" is the one thing this machine cannot know.
       */
      if (url.pathname === "/api/hub/registry/identity") {
        const body = await readBody(req);
        const wanted = typeof body.hubId === "string" ? body.hubId.trim() : "";
        if (wanted === "") {
          deny(
            res,
            400,
            "validation",
            "A hub id is required. It comes from the machine that published the registry, or " +
              "from wherever it was kept with the enrollment secret. Nothing was changed.",
          );
          return;
        }
        /**
         * A confirmation names the identity its warning was about, and is refused if that
         * is no longer the stored one. The warning is `describeIdentityReplacement` of a
         * PARTICULAR id; a yes given to it after another tab or `staple hub registry
         * identity` replaced that id would replace a different one, whose orphan notice
         * nobody was shown.
         */
        const confirming = body.confirm === true;
        if (confirming && body.previousHubId !== null && typeof body.previousHubId !== "string") {
          deny(
            res,
            400,
            "validation",
            "A confirmed replacement names the identity its warning was about, as previousHubId " +
              "(null when there was none). Ask again without confirm to be shown it. Nothing " +
              "was changed.",
          );
          return;
        }
        const hub = Hub.open();
        let answer: {
          hubId: string;
          adopted: boolean;
          needsConfirm: boolean;
          previousHubId: string | null;
          notice: string | null;
        };
        try {
          const previous = hub.storedHubId();
          if (confirming && body.previousHubId !== previous) {
            throw new StapleError(
              "conflict",
              `This hub's identity is now ${previous ?? "unset"}, and the warning you confirmed ` +
                `was about ${String(body.previousHubId)} — it was changed from somewhere else ` +
                "while the warning was on screen. Nothing was changed. Take the id on again to " +
                "see what replacing the current one means.",
            );
          }
          if (previous !== null && previous !== wanted && !confirming) {
            answer = {
              hubId: wanted,
              adopted: false,
              needsConfirm: true,
              previousHubId: previous,
              notice: describeIdentityReplacement(previous),
            };
          } else {
            const outcome = adoptRegistryIdentity(stapleHome(), hub, wanted);
            answer = {
              hubId: wanted,
              adopted: outcome.adopted,
              needsConfirm: false,
              previousHubId: outcome.previousHubId,
              notice:
                outcome.adopted && outcome.previousHubId !== null
                  ? describeIdentityReplacement(outcome.previousHubId)
                  : null,
            };
          }
        } finally {
          hub.close();
        }
        json(res, 200, { ...answer, report: hubCloudReport(stapleHome()) });
        return;
      }

      /**
       * `POST /api/hub/registry/connect/preview` — step one, and the only registry
       * route that may name an endpoint. Local: `buildHubRegistryPreview` is
       * `buildConnectPreview` pointed at the hub id, and `preview.ts` cannot reach
       * the network. The ticket comes from the same `ConsentTicketStore` every
       * connect on this server uses.
       */
      if (url.pathname === "/api/hub/registry/connect/preview") {
        const body = await readBody(req);
        const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
        if (endpoint === "") {
          deny(res, 400, "validation", "An endpoint is required to preview the hub's connection.");
          return;
        }
        const credentialFile = body.credentialFile === true;
        const preview = await withRegistryHub((hub) =>
          buildHubRegistryPreview({
            home: stapleHome(),
            hub,
            endpoint,
            label: typeof body.label === "string" ? body.label : undefined,
            credential: { forceFile: credentialFile },
          }),
        );
        json(res, 200, {
          preview,
          consent: consents.mint(preview, { credentialFile }),
          report: hubCloudReport(stapleHome()),
        });
        return;
      }

      /**
       * `POST /api/hub/registry/connect` — step two. **No endpoint, no repositoryId.**
       *
       * `{ consent, digest, token }`, exactly `/api/cloud/connect`'s shape and for
       * its reason: the endpoint is a field of the PREVIEW RESPONSE and of the
       * ticket, and appears in no request this route reads. Two refusals the
       * workspace route does not need:
       *
       *  - a blank secret is refused BEFORE the ticket is redeemed, so the retry
       *    can use the same confirmation;
       *  - a ticket minted for anything but this hub's id is refused inside the
       *    rebuild. The ticket store is shared with every workspace connect on this
       *    server, so without the check a workspace's preview could be redeemed
       *    here — and the digest would then refuse it with a sentence about
       *    "connection state changed", which is true and the wrong sentence.
       */
      if (url.pathname === "/api/hub/registry/connect") {
        const body = await readBody(req);
        const enrollmentSecret = typeof body.token === "string" ? body.token : "";
        if (enrollmentSecret.trim() === "") {
          deny(
            res,
            400,
            "validation",
            "An enrollment credential is required: the secret whoever runs the service created " +
              "with the hub's repository row. Nothing was sent, and the confirmation you were " +
              "issued is still valid.",
          );
          return;
        }
        const outcome = await withRegistryHub((hub, hubId) => {
          const { preview, context } = consents.redeem(body.consent, body.digest, (stored, choices) => {
            if (stored.repositoryId !== hubId) {
              throw new StapleError(
                "validation",
                "That confirmation was issued for a different subject — a workspace's connection, " +
                  "or this hub under another identity — so it cannot connect this machine's hub. " +
                  "Nothing was sent. Review the hub's connection again.",
              );
            }
            return buildHubRegistryPreview({
              home: stapleHome(),
              hub,
              endpoint: stored.endpoint.origin,
              label: stored.label,
              credential: { forceFile: choices.credentialFile },
            });
          });
          return connectHubRegistry(preview, {
            home: stapleHome(),
            enrollmentSecret,
            credential: { forceFile: context.credentialFile },
          });
        });
        json(res, 200, {
          connection: outcome.connection,
          capabilities: outcome.capabilities,
          credentialLocation: outcome.credentialLocation,
          report: hubCloudReport(stapleHome()),
        });
        return;
      }

      /**
       * `POST /api/hub/registry/disconnect` — `staple hub registry disconnect`.
       * Local, and only local: `performDisconnect` pointed at the hub id. What was
       * published stays published; the identity stays too, so re-connecting later
       * reaches the same registry.
       */
      if (url.pathname === "/api/hub/registry/disconnect") {
        const body = await readBody(req);
        if (body.confirm !== true) {
          deny(
            res,
            400,
            "validation",
            "Disconnecting the hub removes this machine's credential for its registry. Pass " +
              "confirm to proceed. The published registry is not deleted, other machines are " +
              "unaffected, and every workspace is untouched.",
          );
          return;
        }
        const outcome = await withRegistryHub((_hub, hubId) => performDisconnect(stapleHome(), hubId));
        json(res, 200, { ...outcome, report: hubCloudReport(stapleHome()) });
        return;
      }

      /**
       * `POST /api/hub/registry/publish` — EGRESSES. `publishRegistry` begins with
       * the publish consent, so on a hub that has not granted it this refuses from
       * the connection record before a request is built.
       */
      if (url.pathname === "/api/hub/registry/publish") {
        const publish = await withRegistryHub((hub) => publishRegistry(hub, stapleHome()));
        json(res, 200, { publish, report: hubCloudReport(stapleHome()) });
        return;
      }

      /**
       * `POST /api/hub/registry/backup/consent` — `{ enabled }`. EGRESSES when
       * enabling, because the server owns half of this consent and is asked first;
       * withdrawing is local first and tells the service best-effort, returning a
       * warning rather than failing when it cannot.
       */
      if (url.pathname === "/api/hub/registry/backup/consent") {
        const body = await readBody(req);
        if (typeof body.enabled !== "boolean") {
          deny(
            res,
            400,
            "validation",
            "Pass enabled as a boolean. Hub backup is its own decision, separate from publishing.",
          );
          return;
        }
        const enabled = body.enabled;
        const backup = await withRegistryHub((_hub, hubId) =>
          setHubBackupConsent(stapleHome(), hubId, enabled),
        );
        json(res, 200, { backup, report: hubCloudReport(stapleHome()) });
        return;
      }

      /**
       * `POST /api/hub/registry/backups` — the service's hub backups. EGRESSES, so
       * it is a POST behind the Origin check although it reads, like
       * `/api/cloud/devices`, and the page asks only when a button is pressed.
       * Carries the restore disclosure, so the page has it before it offers one.
       */
      if (url.pathname === "/api/hub/registry/backups") {
        const backups = await withRegistryHub((_hub, hubId) => listHubBackups(stapleHome(), hubId));
        json(res, 200, {
          backups,
          restoreNotice: HUB_RESTORE_NOTICE,
          report: hubCloudReport(stapleHome()),
        });
        return;
      }

      /** `POST /api/hub/registry/backup/create` — `{ label? }`. EGRESSES: take one, then list. */
      if (url.pathname === "/api/hub/registry/backup/create") {
        const body = await readBody(req);
        const label =
          typeof body.label === "string" && body.label.trim() !== "" ? body.label.trim() : null;
        const answer = await withRegistryHub(async (_hub, hubId) => {
          const backup = await createHubBackup(stapleHome(), hubId, label);
          return { backup, backups: await listHubBackups(stapleHome(), hubId) };
        });
        json(res, 200, {
          ...answer,
          restoreNotice: HUB_RESTORE_NOTICE,
          report: hubCloudReport(stapleHome()),
        });
        return;
      }

      /**
       * `POST /api/hub/registry/restore` — the most destructive registry action.
       * EGRESSES. `{ backupId, epoch, entityCount, confirm }`.
       *
       * ## Confirmed over the enumeration, not over a yes
       *
       * The body carries the three facts the confirmation showed — which backup,
       * its epoch, how many entities — and the service's own list is read and
       * compared before anything moves. A backup that is not there, or whose facts
       * differ from what was agreed to, is refused and nothing is restored.
       *
       * ## The service half only
       *
       * `restoreRegistry` with `apply: false`: the service is rewound and the
       * adoption of what came back is PREVIEWED. Applying it locally is the adopt
       * route with this response's `digest`, one more press — never a second restore,
       * which would cost another epoch. The undo is `preRestoreBackupId`, an
       * ordinary backup restorable by this same route.
       */
      if (url.pathname === "/api/hub/registry/restore") {
        const body = await readBody(req);
        const backupId = typeof body.backupId === "string" ? body.backupId.trim() : "";
        const epoch = body.epoch;
        const entityCount = body.entityCount;
        if (backupId === "" || typeof epoch !== "number" || typeof entityCount !== "number") {
          deny(
            res,
            400,
            "validation",
            "A restore names the backup, its epoch and its entity count — the facts its " +
              "confirmation showed. Nothing was changed, here or on the service.",
          );
          return;
        }
        if (body.confirm !== true) {
          deny(
            res,
            400,
            "validation",
            `${HUB_RESTORE_NOTICE.headline} ${HUB_RESTORE_NOTICE.bullets.join("; ")}. Pass ` +
              "confirm to proceed. Nothing was changed, here or on the service.",
          );
          return;
        }
        const answer = await withRegistryHub(async (hub, hubId) => {
          // Both consents, checked from the record BEFORE the list is asked for, so a
          // restore that is going to be refused is refused without a request.
          // `restoreRegistry` checks them again; this is ordering, not the fence.
          requireRegistryConsent(requireHubRegistryConnection(stapleHome(), hubId));
          const listed = await listHubBackups(stapleHome(), hubId);
          const target = listed.find((backup) => backup.backupId === backupId);
          if (!target) {
            throw new StapleError(
              "not_found",
              `The service holds no hub backup ${backupId}. Nothing was restored. Show the ` +
                "backups again and pick one from what it lists.",
            );
          }
          if (target.epoch !== epoch || target.entityCount !== entityCount) {
            throw new StapleError(
              "conflict",
              `Backup ${backupId} is epoch ${target.epoch} with ${target.entityCount} entities, and ` +
                `the confirmation was for epoch ${epoch} with ${entityCount}. It no longer ` +
                "describes what would be restored, so nothing was. Show the backups again.",
            );
          }
          const restore = await restoreRegistry(hub, stapleHome(), backupId, { apply: false });
          return {
            restore,
            digest: adoptionDigest(restore.adoption),
            retiresOptOuts: optOutsAdoptionRetires(hub, restore.adoption),
            backups: await listHubBackups(stapleHome(), hubId),
          };
        });
        json(res, 200, { ...answer, report: hubCloudReport(stapleHome()) });
        return;
      }

      /**
       * `POST /api/hub/registry/adopt` — `{ apply?, digest? }`. Reads the service
       * (EGRESSES) and writes only `hub.db`.
       *
       * Without `apply` it previews: one decision per incoming entry, and the digest
       * an apply must hand back. With `apply` it previews AGAIN, compares, and only
       * then applies — so the decisions a person agreed to are the decisions that
       * are written, or nothing is.
       */
      if (url.pathname === "/api/hub/registry/adopt") {
        const body = await readBody(req);
        const apply = body.apply === true;
        const digest = typeof body.digest === "string" ? body.digest : "";
        if (apply && digest === "") {
          deny(
            res,
            400,
            "validation",
            "Applying an adoption carries the digest of the preview it was shown, so what is " +
              "written is what was agreed to. Preview the adoption first. Nothing was written.",
          );
          return;
        }
        const answer = await withRegistryHub(async (hub, hubId) => {
          /**
           * ONE READ OF THE SERVICE, and both the check and the write come from it.
           *
           * This was `adoptPublishedRegistry` twice — preview, compare, then apply — and
           * each call read the service. A publish from another machine landing between
           * the two reads was written without having been previewed:
           * `test/ui-hub-registry.test.ts` publishes a workspace from inside the second
           * read and watched it land. So this is `adoptPublishedRegistry`'s own three
           * steps, with the read done once: reconcile the identity column first (the
           * adoption keys on it), read, then preview and apply the SAME payload. Nothing
           * awaits between the preview and the apply, so this machine's hub cannot move
           * between them either.
           */
          reconcileRepositoryIds(hub);
          const { registry } = await readPublishedRegistry(stapleHome(), hubId);
          const preview = adoptRegistry(hub, registry);
          const seen = adoptionDigest(preview);
          const retiresOptOuts = optOutsAdoptionRetires(hub, preview);
          if (!apply) return { registry, adoption: preview, digest: seen, retiresOptOuts };
          if (seen !== digest) {
            throw new StapleError(
              "conflict",
              "What the service holds, or this machine's list, changed since that preview was " +
                "shown, so it no longer describes what adopting would do. Nothing was written. " +
                "Preview the adoption again.",
            );
          }
          const applied = adoptRegistry(hub, registry, { apply: true });
          return { registry, adoption: applied, digest: seen, retiresOptOuts };
        });
        json(res, 200, { ...answer, report: hubCloudReport(stapleHome()) });
        return;
      }

      if (url.pathname === "/api/plugins") {
        json(res, 200, pluginSettings(integrationWorkspaces()));
        return;
      }
      if (url.pathname === "/api/plugins/disable") {
        json(res, 200, await turnOffPlugin(await readBody(req), integrationWorkspaces()));
        return;
      }
      if (url.pathname === "/api/integrations") {
        json(res,200,await new IntegrationOperations(integrationStoreFor(url.searchParams.get("ws") ?? undefined)).execute({action:"connections"}));
        return;
      }
      if (["/api/integrations/read","/api/integrations/write","/api/integrations/configure"].includes(url.pathname)) {
        const body=await readBody(req);
        const {ws,...command}=body;
        if (typeof command.action === "string" && command.action.startsWith("incoming") && url.pathname !== "/api/integrations/configure") {
          json(res, 200, await incoming.execute(command.action, command, typeof ws === "string" ? ws : undefined, url.pathname === "/api/integrations/write"));
          return;
        }
        const allowed:readonly string[]=url.pathname==="/api/integrations/read" ? INTEGRATION_READ_ACTIONS
          : url.pathname==="/api/integrations/configure" ? INTEGRATION_CONFIG_ACTIONS : INTEGRATION_WRITE_ACTIONS;
        if(typeof command.action!=="string" || !allowed.includes(command.action)) throw new StapleError("validation","This operation belongs on a different integration route");
        const store=integrationStoreFor(typeof ws==="string" ? ws:url.searchParams.get("ws") ?? undefined);
        json(res,200,await new IntegrationOperations(store,{workspaces:integrationWorkspaces,factories:options.discoveryFactories}).execute({...command,actor:command.actor ?? "user"}));
        if (command.action === "map" || command.action === "configure") incoming.inbox.initialize();
        // A connection or mapping just changed, or was checked again on request: what the last
        // discovery said about it may no longer hold, so the next poll looks again. A connection
        // is this computer's, so with no workspace named every served one looks again.
        if (["configure","remove","map","unmap"].includes(command.action) || (command.action==="health" && command.force===true)) {
          for (const held of store ? [...stores.values()].filter((h) => h.store === store) : [...stores.values()]) discoveryRuns.expire(held.dbPath);
        }
        return;
      }

      if (url.pathname === "/api/poll") {
        const handles = allHandles();
        sourceRefs.schedule(handles.map(h => h.store));
        if (options.discoverPullRequests !== false) for (const h of handles) schedulePullRequestDiscovery(h);
        const runtime = pollRuntime(stapleHome(), restartAnnounced);
        const version = createHash("sha256").update(JSON.stringify(runtime)).digest("base64url");
        const clock = pollClock(handles);
        json(
          res,
          200,
          {
            fingerprint: fingerprint(handles) + "|runtime" + version,
            runtime,
            ...(options.hub ? { registryVersion } : {}),
          },
          clock === null ? {} : { "x-staple-clock": String(clock) },
        );
        return;
      }

      // Standalone lists stay local. The picker may look up a specific
      // registered ticket without exposing its full detail or workspace feed.
      if (url.pathname === "/api/milestone-candidate") {
        const { store } = handleFor(url.searchParams.get("ws") ?? undefined);
        store.assertLabFlag("coordination");
        const candidate = unifiedWorkflowOn() && referenceCandidate(store, url.searchParams.get("ref") ?? "");
        json(res, 200, candidate ? { workspace: candidate.workspace, issue: candidate.issue } : null);
        return;
      }

      if (url.pathname === "/api/issues") {
        const wanted = url.searchParams.get("ws") ?? undefined;
        const assignee = url.searchParams.get("assignee") ?? undefined;
        const slimList = url.searchParams.get("view") === "list";
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        const cacheKey = cacheKeyFor(url);
        const version = readCacheVersion(targets, { includeHub: true, includeUnified: true, includeClockWhenStarted: true });
        if (await tryServeCached(req, res, cacheKey, version)) return;
        if (await yieldIfBusy(req, res)) return;
        /**
         * The unified workflow reads a row's horizon and its milestones as two axes: a row put in a
         * plain milestone keeps the horizon of the epic it is under, and `milestones` names the
         * plain ones (never a horizon). Off, the row is what it always was. Read once per request.
         */
        const unified = unifiedWorkflowOn();
        const out: Array<Record<string, unknown>> = [];
        for (let idx = 0; idx < targets.length; idx++) {
          if (idx > 0) {
            await yieldForIoPoll();
            if (isRequestAborted(req, res)) return;
          }
          const h = targets[idx]!;
          const rows = h.store.readScope(() => {
            // A horizon is not a task: it shows as a heading under Group: Horizon and as each row's
            // chip. Plain milestones stay rows.
            const planningOn = h.store.planningOn();
            const horizonIds = planningOn ? h.store.plan().horizonIds() : new Set<string>();
            const issues = h.store
              .listIssues(
                {
                  includeResolved: true,
                  assignee: assignee || undefined,
                  voided: voidedOnes(url),
                },
                slimList ? { omitBody: true } : undefined,
              )
              // Nor a voided idea: the plan lists those (`/api/plan?voided=1`).
              .filter((issue) => !horizonIds.has(issue.id) && !(planningOn && issue.kind === "idea"));
            const ids = issues.map((i) => i.id);
            const claims = h.store.claimActivityFor(ids);
            const worklogs = h.store.worklogSummaryFor(ids);
            const externalSummaries = h.store.externalLinks().summaries();
            const pullRequests = h.store.externalLinks().pullRequests();
            const subtreePullRequests = subtreePullRequestsFor(h.store, ids, pullRequests);
            const blockedBy = h.store.unresolvedBlockersFor(ids);
            const blocks = h.store.openDependentsFor(ids);
            const gates = h.store.gateFor(ids);
            const queuedBy = h.store.queuedByFor(ids);
            const milestoneOf = h.store.milestones().queueSeam().milestoneOf;
            const horizons = planningOn ? h.store.plan().horizonsOf(ids, { decoupled: unified }) : new Map<string, null>();
            const milestones = unified ? h.store.milestones().milestonesOf(ids, horizonIds) : null;
            const flows = rowFlows(h.store);
            if (slimList) {
              return issues.map((issue) => {
                const compactIssue: Record<string, unknown> = {
                  id: issue.id,
                  identifier: issue.identifier,
                  title: issue.title,
                  status: issue.status,
                  kind: issue.kind,
                  priority: issue.priority,
                  createdAt: issue.createdAt,
                  updatedAt: issue.updatedAt,
                };
                if (issue.statusVersion !== 1) compactIssue.statusVersion = issue.statusVersion;
                if (issue.parentId !== null) compactIssue.parentId = issue.parentId;
                if (issue.depth !== 0) compactIssue.depth = issue.depth;
                if (issue.assignee !== null) compactIssue.assignee = issue.assignee;
                if (issue.createdBy !== null) compactIssue.createdBy = issue.createdBy;
                if (issue.labels.length > 0) compactIssue.labels = issue.labels;
                if (issue.blockParentUntilDone) compactIssue.blockParentUntilDone = true;
                if (issue.paths) compactIssue.paths = issue.paths;
                if (issue.pickupHold) compactIssue.pickupHold = issue.pickupHold;
                if (issue.unblockOwner !== null) compactIssue.unblockOwner = issue.unblockOwner;
                if (issue.unblockAction !== null) compactIssue.unblockAction = issue.unblockAction;
                if (issue.originKind !== "manual") compactIssue.originKind = issue.originKind;
                if (issue.originId !== null) compactIssue.originId = issue.originId;
                if (issue.idempotencyKey !== null) compactIssue.idempotencyKey = issue.idempotencyKey;
                if (issue.checkoutAgent !== null) compactIssue.checkoutAgent = issue.checkoutAgent;
                if (issue.checkoutAt !== null) compactIssue.checkoutAt = issue.checkoutAt;
                if (issue.blockedTransitionAt !== null) compactIssue.blockedTransitionAt = issue.blockedTransitionAt;
                if (issue.estimatedSeconds !== null) compactIssue.estimatedSeconds = issue.estimatedSeconds;
                if (issue.projectId !== null) compactIssue.projectId = issue.projectId;
                if (issue.startedAt !== null) compactIssue.startedAt = issue.startedAt;
                if (issue.completedAt !== null) compactIssue.completedAt = issue.completedAt;
                if (issue.cancelledAt !== null) compactIssue.cancelledAt = issue.cancelledAt;
                if (issue.ideaNumber !== undefined) compactIssue.ideaNumber = issue.ideaNumber;
                if (issue.ticketNumber !== undefined) compactIssue.ticketNumber = issue.ticketNumber;
                if (issue.voided !== undefined) compactIssue.voided = issue.voided;

                const claim = claims.get(issue.id);
                const gate = gates.get(issue.id);
                const qb = queuedBy.get(issue.id);
                const worklog = worklogs.get(issue.id);
                const bb = blockedBy.get(issue.id);
                const bl = blocks.get(issue.id);
                const mId = milestoneOf.get(issue.id);
                const hz = planningOn ? horizons.get(issue.id) : undefined;
                const ms = milestones ? milestones.get(issue.id) : undefined;
                const fl = flows.get(issue.id);
                const row: Record<string, unknown> = {
                  workspace: h.slug,
                  issue: compactIssue,
                };
                if (claim) row.claim = claim;
                if (gate) row.gate = gate;
                if (qb) row.queuedBy = qb;
                if (worklog) row.worklog = worklog;
                if (externalSummaries[issue.id]) row.externalLinks = externalSummaries[issue.id];
                const prs = rowPullRequests(subtreePullRequests.get(issue.id) ?? pullRequests.get(issue.id));
                if (prs.pullRequests) row.pullRequests = prs.pullRequests;
                if ((bb && bb.length > 0) || (bl && bl.length > 0)) {
                  row.deps = { blockedBy: bb ?? [], blocks: bl ?? [] };
                }
                if (mId) row.milestoneId = mId;
                if (hz) row.horizon = hz;
                // Presence of `milestones` (even `[]`) is the wire signal that unified workflow is active.
                if (milestones) row.milestones = ms ?? [];
                if (fl) row.flow = fl;
                return row;
              });
            }
            return issues.map((issue) => ({
              workspace: h.slug,
              issue,
              claim: claims.get(issue.id) ?? null,
              gate: gates.get(issue.id) ?? null,
              queuedBy: queuedBy.get(issue.id) ?? null,
              worklog: worklogs.get(issue.id) ?? null,
              ...(externalSummaries[issue.id] ? { externalLinks: externalSummaries[issue.id] } : {}),
              ...rowPullRequests(subtreePullRequests.get(issue.id) ?? pullRequests.get(issue.id)),
              deps: {
                blockedBy: blockedBy.get(issue.id) ?? [],
                blocks: blocks.get(issue.id) ?? [],
              },
              milestoneId: milestoneOf.get(issue.id) ?? null,
              ...(planningOn ? { horizon: horizons.get(issue.id) ?? null } : {}),
              ...(milestones ? { milestones: milestones.get(issue.id) ?? [] } : {}),
              // A row with no cue says nothing of a flow.
              ...(flows.has(issue.id) ? { flow: flows.get(issue.id) } : {}),
            }));
          });
          for (const row of rows) out.push(row);
          markHeavyRead();
        }
        await sendCachedJson(req, res, cacheKey, version, out);
        return;
      }

      /**
       * The toolbar search, answered by the same `listIssues({ q })` that `staple ls -q`
       * asks, so a word in a plan, worklog, comment or criterion finds the row the way the
       * CLI finds it. Only ids go back: the rows are already on the page from `/api/issues`,
       * and the client keeps every other filter. Scoped like `/api/issues`.
       */
      if (url.pathname === "/api/search") {
        const q = (url.searchParams.get("q") ?? "").trim();
        const wanted = url.searchParams.get("ws") ?? undefined;
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        const cacheKey = cacheKeyFor(url);
        const version = readCacheVersion(targets);
        if (await tryServeCached(req, res, cacheKey, version)) return;
        if (await yieldIfBusy(req, res)) return;
        const ids: string[] = [];
        if (q) {
          for (let idx = 0; idx < targets.length; idx++) {
            if (idx > 0) {
              await yieldForIoPoll();
              if (isRequestAborted(req, res)) return;
            }
            for (const issue of targets[idx]!.store.listIssues({ q, includeResolved: true })) ids.push(issue.id);
          }
          markHeavyRead();
        }
        await sendCachedJson(req, res, cacheKey, version, { q, ids });
        return;
      }

      if (url.pathname === "/api/inbox") {
        const wanted = url.searchParams.get("ws") ?? undefined;
        const assignee = url.searchParams.get("assignee") ?? undefined;
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        const cacheKey = cacheKeyFor(url);
        const version = readCacheVersion(targets, { includeHub: true, includeClockWhenStarted: true });
        if (await tryServeCached(req, res, cacheKey, version)) return;
        if (await yieldIfBusy(req, res)) return;
        const out: Array<Record<string, unknown>> = [];
        for (let idx = 0; idx < targets.length; idx++) {
          if (idx > 0) {
            await yieldForIoPoll();
            if (isRequestAborted(req, res)) return;
          }
          const h = targets[idx]!;
          const inbox = h.store.inbox(assignee || undefined);
          const entries = [...inbox.ready, ...inbox.queued, ...inbox.blocked];
          const claims = h.store.claimActivityFor(entries.map((i) => i.id));
          /**
           * The same worklog summary `/api/issues` carries (STA-113), from the same store
           * method, so the two routes cannot disagree about one ticket.
           *
           * Attached ONTO the entry beside `claim` rather than beside it, because that is
           * the shape this route already has — `claim` is spread in here while on
           * `/api/issues` it sits next to `issue`. `lib/types.ts` documents that
           * divergence deliberately ("the two endpoints genuinely differ in shape here;
           * this type follows the wire"). Following the spec's prose instead would put two
           * different shapes on one route, which is worse than the inconsistency.
           */
          const worklogs = h.store.worklogSummaryFor(entries.map((i) => i.id));
          /**
           * A derived-blocked parent (STA-98) has no unblock descriptor of its
           * own — the fact belongs to the blocking CHILD — so the card would
           * otherwise render "? must act". One batched lookup over the blocked
           * bucket hands the page what it needs to name the real owner.
           *
           * Deliberately added HERE and not inside `store.inbox()`: the MCP
           * inbox tool spreads that return value straight onto the wire, and its
           * shape is a pinned contract. This is a UI affordance, so it lives on
           * the UI's route.
           */
          const blockingChildren = h.store.blockingChildrenOf(inbox.blocked.map((i) => i.id));
          const withClaim = <T extends { id: string }>(entry: T) => ({
            ...entry,
            claim: claims.get(entry.id) ?? null,
            worklog: worklogs.get(entry.id) ?? null,
          });
          out.push({
            workspace: h.slug,
            inbox: {
              ...inbox,
              ready: inbox.ready.map((entry) => ({ ...withClaim(entry), derivedBlockers: [] })),
              /**
               * The third bucket (STA-143). `gate` and `queuedBy` already ride on
               * every entry — `store.inbox()` computes them as part of the
               * bucketing decision — so the bucket and the fields cannot disagree
               * about one ticket, and there is nothing to re-derive here.
               *
               * `derivedBlockers: []` because a gate is not a blocker: the page
               * renders the reason from `queuedBy`/`gate`, and borrowing a child's
               * unblock descriptor would say something untrue about it.
               */
              queued: inbox.queued.map((entry) => ({ ...withClaim(entry), derivedBlockers: [] })),
              blocked: inbox.blocked.map((entry) => ({
                ...withClaim(entry),
                derivedBlockers: blockingChildren.get(entry.id) ?? [],
              })),
            },
          });
          markHeavyRead();
        }
        await sendCachedJson(req, res, cacheKey, version, out);
        return;
      }

      if (url.pathname === "/api/explain") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const ref = url.searchParams.get("ref");
        if (!ref) throw new StapleError("validation", "ref is required");
        json(res, 200, explainBlockers(handle.store, ref, { openByPath: coordinationReaders() }));
        return;
      }

      if (url.pathname === "/api/connections") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const ref = url.searchParams.get("ref")!;
        const connections = ticketConnections(handle.store, ref, allHandles());
        await primeIssueStanding(handle.store, ref, { openByPath: coordinationReaders() }).catch(() => undefined);
        const issue = handle.store.getIssue(ref);
        const standing = issue.kind === "idea" ? null : issueStandingOf(handle.store, issue, { openByPath: coordinationReaders() });
        // Uses and Used by rows carry their revision pill and verdict (DESIGN-SPEC §4.7).
        const own = standing?.input.own;
        const pillOf = (edge: { pill: unknown; state: string; compatibility: { text: string }; speculative: boolean } | undefined) =>
          edge ? { pill: edge.pill, state: edge.state, compatibility: edge.compatibility.text, speculative: edge.speculative } : {};
        json(res, 200, !standing || !own ? connections : {
          ...connections,
          incoming: connections.incoming.map(row => row.type === "contract" || row.type === "may-affect"
            ? { ...row, ...pillOf(standing.uses({ repositoryId: own, issueId: issue.id }).find(edge => edge.source.ref.issueId === row.issueId)) } : row),
          outgoing: connections.outgoing.map(row => row.type === "contract" || row.type === "may-affect"
            ? { ...row, ...pillOf(standing.users(ticketKey({ repositoryId: own, issueId: issue.id }))
              .find(edge => edge.consumer.issueId === row.issueId && edge.consumer.workspace === row.workspace)) } : row),
        });
        return;
      }

      if (url.pathname === "/api/issue") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        // Read where its sources stand before the detail's one synchronous read; a failed read is the detail without it.
        const ref = url.searchParams.get("ref")!;
        await primeIssueStanding(handle.store, ref, { openByPath: coordinationReaders() }).catch(() => undefined);
        const issue = handle.store.getIssue(ref);
        if (issue.kind === MILESTONE_KIND) await primeMilestoneStanding(handle, issue.id).catch(() => undefined);
        json(res, 200, issueDetail(handle, ref));
        return;
      }

      if (url.pathname === "/api/document") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const doc = handle.store.getDocument(
          url.searchParams.get("ref")!,
          url.searchParams.get("key")!,
          url.searchParams.get("revision") ? Number(url.searchParams.get("revision")) : undefined,
        );
        const evidence = parseEvidenceDocument(doc.body);
        json(
          res,
          200,
          evidence
            ? {
                ...doc,
                evidence: {
                  ...summarizeEvidence(evidence),
                  filename: evidenceFilename(doc.key, evidence.mediaType ?? evidence.declaredMediaType),
                },
              }
            : doc,
        );
        return;
      }

      /**
       * The bytes inside a base64 evidence document (`core/legacy-evidence.ts`),
       * served the way `/api/file` serves a file. Only a document whose bytes
       * match the SHA-256 and the media type it claims is served; any other is
       * refused, so a tampered or mislabelled one never shows as valid evidence.
       */
      if (url.pathname === "/api/document-file") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const ref = url.searchParams.get("ref")?.trim() ?? "";
        const key = url.searchParams.get("key")?.trim() ?? "";
        if (ref === "" || key === "") throw new StapleError("validation", "A document file needs a ref and a key.");
        const revisionParam = url.searchParams.get("revision");
        const revision = revisionParam ? Number(revisionParam) : undefined;
        if (revision !== undefined && (!Number.isInteger(revision) || revision < 1)) {
          throw new StapleError("validation", "revision is a revision number.");
        }
        const found = handle.store.documentEvidence(ref, key, revision);
        if (!found) throw new StapleError("not_found", `Document "${key}" is not base64 evidence.`);
        const { evidence, document } = found;
        if (evidence.status !== "verified" || evidence.bytes === null) {
          throw new StapleError("validation", evidence.problem ?? "This document's bytes do not match what it claims.", {
            status: evidence.status,
          });
        }
        const served = servedFileHeaders(sniffMediaType(evidence.bytes));
        res.writeHead(200, {
          "content-type": served.contentType,
          "content-length": String(evidence.bytes.length),
          "content-disposition": contentDisposition(served.disposition, evidenceFilename(document.key, evidence.mediaType!)),
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          "referrer-policy": "no-referrer",
          "cache-control": "private, no-store",
          "cross-origin-resource-policy": "same-origin",
        });
        res.end(evidence.bytes);
        return;
      }

      /**
       * The bytes of one attachment. Metadata stays on `/api/issue`.
       *
       * The type on the response is sniffed again from the bytes, not trusted
       * from the row. SVG and HTML are stored as what they are and served as a
       * download (`application/octet-stream` plus `nosniff`), so a file cannot
       * run script in this origin by being opened here.
       */
      if (url.pathname === "/api/file") {
        const id = url.searchParams.get("id")?.trim() ?? "";
        if (id === "") throw new StapleError("validation", "A file needs an id.");
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const file = handle.store.readFile(id);
        const served = servedFileHeaders(sniffMediaType(file.bytes));
        res.writeHead(200, {
          "content-type": served.contentType,
          "content-length": String(file.bytes.length),
          "content-disposition": contentDisposition(served.disposition, file.meta.filename),
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          "referrer-policy": "no-referrer",
          "cache-control": "private, max-age=31536000, immutable",
          vary: "X-Staple-Token, Authorization",
          "cross-origin-resource-policy": "same-origin",
        });
        res.end(file.bytes);
        return;
      }

      /**
       * The EXACT payload the MCP `get_task` tool returns, for the "what the agent
       * sees" pane.
       *
       * This must stay expression-for-expression identical to the get_task handler in
       * src/mcp.ts — same store.context() call, same includeDocuments flag,
       * the same coordination and crossBlockers fields, and deliberately NO `workspace` key, which
       * /api/issue adds and get_task does not. A pane whose whole job is to show what
       * the agent really receives must not differ from it by even one field.
       *
       * test/ui-agent-context.test.ts holds the two surfaces together: it spawns a real
       * MCP server, calls get_task, calls this route, and asserts deep equality for both
       * values of include_documents. mcp.ts itself is not imported — the shared thing is
       * core/store.ts, which is what both call.
       */
      if (url.pathname === "/api/agent-context") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const ref = url.searchParams.get("ref")!;
        await primeReviewContext(handle.store, ref).catch(() => undefined);
        const payload = handle.store.readScope(() => {
          const context = handle.store.context(ref, {
            includeDocuments: url.searchParams.get("documents") === "1",
            readers: milestoneReaders(),
          });
          const openByPath = coordinationReaders();
          // get_task carries `claim` and the timing pair, so this route must too —
          // the whole point of this pane is that it differs from the agent's view
          // by exactly nothing.
          return {
            ...context,
            ...taskPages(handle.store, context.issue.id),
            ...handle.store.agentContextCoordination(context.issue, { openByPath }),
            claim: handle.store.claimActivity(context.issue.id),
            // Added here and in the get_task handler in src/mcp.ts in the same
            // change, deliberately: ui-agent-context.test.ts asserts deep equality
            // between the two, so one without the other is a red test, which is
            // exactly the guard that pin exists to be.
            gate: handle.store.gate(context.issue.id),
            queuedBy: handle.store.queuedBy(context.issue.id),
            ...handle.store.detailTiming(context.issue.id),
            attempts: handle.store.attemptSummary(context.issue.id),
            orchestration: handle.store.orchestrationSummary(context.issue.id),
            planSummary: handle.store.planSummary(context.issue.id),
            ...subtreePullRequestsField(handle.store, context.issue.id),
          };
        });
        json(res, 200, payload);
        return;
      }

      /**
       * `staple compare` / MCP `compare_plans`: the certified plan of each `ref` (repeat the
       * parameter, up to 20), from the one store method both call.
       */
      if (url.pathname === "/api/compare") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        json(res, 200, handle.store.comparePlans(url.searchParams.getAll("ref")));
        return;
      }

      /**
       * `staple timing quality` / MCP `timing_quality`: quality states and cohort coverage, from
       * the one store method both call. `kind`, `include`, `exclude` and `excludeReason` take a
       * comma list or a repeated parameter.
       */
      if (url.pathname === "/api/timing/quality") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const listOf = (name: string): string[] | undefined => {
          const values = url.searchParams.getAll(name).flatMap((value) => value.split(",")).map((value) => value.trim()).filter((value) => value !== "");
          return values.length === 0 ? undefined : values;
        };
        const limit = url.searchParams.get("limit");
        json(
          res,
          200,
          handle.store.timingQuality({
            kind: listOf("kind"),
            parent: url.searchParams.get("parent") ?? undefined,
            since: url.searchParams.get("since") ?? undefined,
            include: listOf("include"),
            exclude: listOf("exclude"),
            excludeReasons: listOf("excludeReason"),
            limit: limit === null ? undefined : Number(limit),
            cursor: url.searchParams.get("cursor") ?? undefined,
          }),
        );
        return;
      }

      /**
       * `staple calibrate` / MCP `calibration_cohorts`: calibration cohorts over trusted
       * samples, from the one store method both call. `kind`, `priority` and `include` take a
       * comma list or a repeated parameter; `list` is `cohorts` or `samples`; `for` (a comma
       * list or repeated) names the issues to forecast, and `model` pins their model.
       */
      if (url.pathname === "/api/calibration") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const listOf = (name: string): string[] | undefined => {
          const values = url.searchParams.getAll(name).flatMap((value) => value.split(",")).map((value) => value.trim()).filter((value) => value !== "");
          return values.length === 0 ? undefined : values;
        };
        const limit = url.searchParams.get("limit");
        json(
          res,
          200,
          handle.store.calibration({
            kind: listOf("kind"),
            priority: listOf("priority"),
            parent: url.searchParams.get("parent") ?? undefined,
            since: url.searchParams.get("since") ?? undefined,
            include: listOf("include"),
            list: url.searchParams.get("list") ?? undefined,
            limit: limit === null ? undefined : Number(limit),
            cursor: url.searchParams.get("cursor") ?? undefined,
            for: listOf("for"),
            model: url.searchParams.get("model") ?? undefined,
          }),
        );
        return;
      }

      /**
       * The Analytics page's metrics (`src/core/analytics/contract.ts`, `AnalyticsReport`): one
       * workspace or the hub, over `from`..`to` in `tz`. Read-only, replicated data only, so
       * two devices holding the same workspaces answer the same.
       */
      if (url.pathname === "/api/analytics") {
        const scope = analyticsScope(url.searchParams.get("scope"));
        // The person's agent-type rules come from the one cost model, wherever it is saved.
        const rules = costModelFor(scope).model.roleMapping.rules;
        json(res, 200, readAnalytics(scope, analyticsQuery(url.searchParams), rules));
        return;
      }

      /** Wrapped's year picker and promo need only the selected scope. The report also prices its share of the hub. */
      if (url.pathname === "/api/analytics/wrapped/years" || url.pathname === "/api/analytics/wrapped") {
        const params = url.searchParams;
        const scope = analyticsScope(params.get("scope"));
        const { tz, now } = analyticsQuery(params);
        if (url.pathname === "/api/analytics/wrapped/years") {
          try {
            json(res, 200, readWrappedYears(scope, { tz, now }));
          } catch (error) {
            if (!(error instanceof StapleError && error.code === "validation")) throw error;
            deny(res, 400, error.code, error.message);
          }
          return;
        }
        // Read stored cost-model settings outside the query-validation catch so a corrupt stored setting keeps its 409.
        const model = costModelFor(scope);
        const hub = scope.kind === "hub" || !options.hub ? scope : analyticsScope("hub");
        try {
          const year = params.get("year") ?? "";
          if (!/^\d{4}$/.test(year)) throw new StapleError("validation", "year is required as a four-digit calendar year.");
          const edition = params.get("edition") ?? "overall";
          if (edition !== "overall" && edition !== "workspace" && edition !== "ai") {
            throw new StapleError("validation", "edition must be overall, workspace or ai.");
          }
          json(res, 200, readWrapped({
            scope,
            hub,
            query: { year: Number(year), edition, tz, now },
            hubDb: sharedHub().db,
            model,
          }));
        } catch (error) {
          // Wrapped returns 400 for malformed queries. The server's default for validation is 409.
          if (!(error instanceof StapleError && error.code === "validation")) throw error;
          deny(res, 400, error.code, error.message);
        }
        return;
      }

      /**
       * How tickets moved through the flows people made (`FlowsReport`): the lens's query, and `flow`
       * (`<workspace>:<flow id>`) and `version` to narrow it. Replicated stage history and attempts only.
       */
      const flowsQuery = () => ({ ...analyticsQuery(url.searchParams), flow: url.searchParams.get("flow") ?? undefined, version: url.searchParams.get("version") ?? undefined });
      if (url.pathname === "/api/analytics/flows") {
        json(res, 200, readFlowInsights(analyticsScope(url.searchParams.get("scope")), flowsQuery()));
        return;
      }
      /** The tickets behind one of its figures (`FlowFigureResponse`), which a link to them in Tasks asks for. */
      if (url.pathname === "/api/analytics/flows/tickets") {
        json(res, 200, readFlowFigure(analyticsScope(url.searchParams.get("scope")), flowsQuery(), url.searchParams.get("figure") ?? ""));
        return;
      }

      /**
       * The cost model (`src/core/analytics/home.ts`): one model, saved as four workspace
       * settings in its home workspace, read by every Analytics view. GET reads it, with each
       * part's provenance and where it is saved; POST saves parts, resets them or moves the
       * model, then triggers the sync of each workspace it wrote.
       */
      if (url.pathname === "/api/analytics/cost-model") {
        const scope = analyticsScope(url.searchParams.get("scope"));
        if (req.method === "POST") {
          const body = await readBody(req);
          if (body === null || typeof body !== "object" || Array.isArray(body)) throw new StapleError("validation", "The cost model write must be a JSON object.");
          const { response, written } = writeCostModel(costModelCandidates(), body as unknown as CostModelWrite, {
            scopeSlug: scopeSlugOf(scope),
            actor: settingAuthor(body),
            now: nowIso(),
          });
          syncTargets(res, options.hub ? written : [undefined]);
          json(res, 200, response);
          return;
        }
        json(res, 200, costModelFor(scope));
        return;
      }

      /**
       * The ROI (`RoiResponse`): the scope's value under both lenses against its share of the
       * hub's AI spend and directing time, priced with the one cost model.
       */
      if (url.pathname === "/api/analytics/roi") {
        const scope = analyticsScope(url.searchParams.get("scope"));
        const hub = scope.kind === "hub" || !options.hub ? scope : analyticsScope("hub");
        json(res, 200, readRoi({ scope, hub, hubDb: sharedHub().db, query: analyticsQuery(url.searchParams), model: costModelFor(scope) }));
        return;
      }

      /** The done tickets behind one ROI role row, so a wrong guess can be seen and corrected. */
      if (url.pathname === "/api/analytics/roi/tickets") {
        const scope = analyticsScope(url.searchParams.get("scope"));
        const roleId = url.searchParams.get("roleId") ?? "";
        if (roleId === "") throw new StapleError("validation", "roleId names the role whose tickets to list.");
        const limit = url.searchParams.get("limit");
        json(
          res,
          200,
          readRoiTickets({
            scope,
            query: analyticsQuery(url.searchParams),
            model: costModelFor(scope),
            roleId,
            limit: limit === null ? undefined : Number(limit),
          }),
        );
        return;
      }

      /**
       * `staple forecast` / MCP `forecast`: the completion forecast of `ref` and, apart from it,
       * the budget forecast of that work on this machine, from the one store method both call.
       * `reserve` is a percent (`20` or `20%`), `account` one account, `model` pins the model.
       */
      if (url.pathname === "/api/forecast") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        json(
          res,
          200,
          handle.store.forecast({
            ref: url.searchParams.get("ref") ?? "",
            reserve: url.searchParams.get("reserve") ?? undefined,
            account: url.searchParams.get("account") ?? undefined,
            model: url.searchParams.get("model") ?? undefined,
          }),
        );
        return;
      }

      /**
       * `staple budget` / MCP `get_budget`: this machine's provider limits and each one's
       * provisional pressure, from the one read both call. Machine-level: it takes no `ws`
       * and reads no workspace. `account` narrows to one account, `reserve` is a percent.
       */
      if (url.pathname === "/api/usage") {
        const home = stapleHome();
        const workspaces = allHandles().map((h) => ({ slug: h.slug, store: h.store }));
        json(res, 200, readUsage(home, { workspaces, autoProbe: true }));
        return;
      }

      if (url.pathname === "/api/budget") {
        const home = stapleHome();
        const account = url.searchParams.get("account") ?? undefined;
        const budget = readBudget(home, { account, reserve: url.searchParams.get("reserve") ?? undefined });
        // Session measurements are independent of subscription limits and cannot
        // be assigned to a filtered account. Keep the overview bounded.
        const acpSessions = account ? [] : readAcpUsage(home).slice(0, 10);
        json(res, 200, acpSessions.length ? { ...budget, acpSessions } : budget);
        return;
      }

      /**
       * A document's history. A plain GET, so the token gate and the method pin above
       * already cover it — nothing about auth changed to add this.
       */
      if (url.pathname === "/api/revisions") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        json(
          res,
          200,
          handle.store.listDocumentRevisions(url.searchParams.get("ref")!, url.searchParams.get("key")!),
        );
        return;
      }

      if (req.method === "POST" && (url.pathname === "/api/pages" || PAGE_ACTIONS.has(url.pathname))) {
        const body = await readBody(req);
        json(res, 200, writePages(url.pathname, body, handleFor, settingAuthor(body)));
        return;
      }

      if (url.pathname === "/api/pages" || url.pathname === "/api/pages/search"
        || url.pathname === "/api/pages/get" || url.pathname === "/api/pages/diff") {
        json(res, 200, readPages(url, handleFor));
        return;
      }

      if (url.pathname === "/api/graph") {
        /**
         * The graph of one record (`?root=<ref>`, with `ws` on All workspaces): a feature's or a
         * milestone's Map and a ticket's neighbourhood (src/core/scoped-graph.ts), built over the
         * same full graph this route answers below. The unified workflow's read; off, `root` is
         * ignored and the route answers as it always has.
         */
        const root = url.searchParams.get("root");
        if (root && unifiedWorkflowOn()) {
          const handle = handleFor(url.searchParams.get("ws") ?? undefined);
          const facts = scopeFactsOf(handle.store, handle.slug, root);
          // The typed index already has the nodes and local blockers. Only
          // legacy hub links live outside it. Keep the older graph as a
          // fallback for workspaces without a readable portable identity.
          const index = pageRelations(handle.store, coordinationReaders());
          // Contract and may-affect lines carry where their pin stands (DESIGN-SPEC §4.4).
          const consumers = index.links.filter(link => link.type !== "blocks").flatMap(link => {
            const repositoryId = index.repositoryOf.get(link.consumer);
            return repositoryId ? [{ repositoryId, issueId: link.consumer.id }] : [];
          });
          const standing = consumers.length
            ? await readStanding(handle.store, { consumers }, { openByPath: coordinationReaders() }).catch(() => null) : null;
          const legacy = options.hub && (index.incomplete || index.repos.size < openListed().length);
          const full = legacy ? sharedHub().graph(openStoreMap()) : {
            nodes: [],
            edges: options.hub ? sharedHub().listCrossLinks().map(link => ({
              from: link.blockerIdentifier, to: link.blockedIdentifier, cross: true,
            })) : [],
          };
          const graph = scopeGraph(full, facts, index);
          if (standing) {
            const byLine = new Map(standing.edges.map(edge => [`${edge.source.ref.identifier}>${edge.consumer.identifier}`, edge]));
            graph.edges = graph.edges.map(edge => {
              if (edge.kind !== "contract" && edge.kind !== "affects") return edge;
              const at = byLine.get(`${edge.from}>${edge.to}`);
              return at ? { ...edge, revisionAt: at.baseline.label, sourceRevision: at.now.revision?.label ?? null, state: at.state, pill: at.pill.text } : edge;
            });
          }
          json(res, 200, graph);
          return;
        }
        if (options.hub) {
          const targets = allHandles();
          const cacheKey = cacheKeyFor(url);
          const version = readCacheVersion(targets, { includeHub: true });
          if (await tryServeCached(req, res, cacheKey, version)) return;
          if (await yieldIfBusy(req, res)) return;
          const payload = sharedHub().graph(openStoreMap());
          markHeavyRead();
          await sendCachedJson(req, res, cacheKey, version, payload);
        } else {
          const handle = handleFor();
          const cacheKey = cacheKeyFor(url);
          const version = readCacheVersion([handle]);
          if (await tryServeCached(req, res, cacheKey, version)) return;
          if (await yieldIfBusy(req, res)) return;
          const payload = workspaceGraph(handle);
          markHeavyRead();
          await sendCachedJson(req, res, cacheKey, version, payload);
        }
        return;
      }

      /**
       * The workspace's member list as this machine last fetched it, or `null`: what the
       * Mine/All toggle, the assignee picker and the member chips read. Local only, it
       * never contacts the service. `/api/cloud/members` is the person's refresh that does.
       */
      if (url.pathname === "/api/members-cache") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        json(res, 200, handle.store.members()?.cache ?? null);
        return;
      }

      if (url.pathname === "/api/events") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const issue = url.searchParams.get("issue");
        if (issue) {
          // The detail panel's activity timeline: one issue's window, since the workspace log's
          // newest 100 lose a ticket's first events within hours.
          json(res, 200, handle.store.listIssueEvents(issue, { since: Number(url.searchParams.get("since") ?? 0), limit: ISSUE_EVENT_LIMIT }));
          return;
        }
        json(res, 200, handle.store.listEvents(Number(url.searchParams.get("since") ?? 0), 100));
        return;
      }

      /**
       * THE GATE FAMILY — Q2 (STA-144). Method and Origin were already enforced above.
       *
       * `POST /api/gate/request`         { ref, owner?, comment? }
       * `POST /api/gate/approve`         { ref, children?, comment? }
       * `POST /api/gate/request-changes` { ref, comment }
       *
       * Each answers `200` with the same payload `/api/issue` sends, or the store's own
       * refusal through the catch at the bottom of this handler — 409 with the store's
       * `code`, exactly as every other write on this server does.
       *
       * ── WHY THREE ROUTES AND NOT THREE MORE `/api/action` BRANCHES ──────────────────
       *
       * `/api/action` is `{ type }` over a flat body, and it has grown to nine branches
       * that share exactly one thing: they all end in `handle.store.<verb>(ref, …)`.
       * A gate is not that shape. `approve` takes a LIST of child refs and means
       * something different with it than without it; `request-changes` has a mandatory
       * field that no other action has. Folding them in would have meant three more
       * `body.x as Y` casts inside a chain whose every branch can already see the
       * others' fields — and the one thing a policy surface must not be is easy to call
       * by accident with the wrong verb's body.
       *
       * Separate paths also give the family its own place in the auth predicate above,
       * which is what lets "every write is POST + same-Origin" stay one sentence.
       *
       * ── THIS FILE DOES NOT DECIDE ANYTHING ─────────────────────────────────────────
       *
       * No validation here, and no re-wording. "A leaf has nothing to queue", "a gate
       * needs an owner", "that child is not underneath this gate", "request-changes
       * needs a comment" are all guards inside Q1's store methods, with sentences
       * written to be read by whoever is stuck. Re-checking any of them here would
       * create a second opinion that can drift; the `?? ""` on `owner` and `comment`
       * below is not a default but a cast, letting the store's own emptiness check be
       * the one that speaks.
       *
       * `actor` is `body.actor || "ui"`, the same attribution every `/api/action`
       * branch uses, so a gate opened from the page is attributed rather than
       * anonymous. It reaches the event log and, for request-changes, the comment.
       */
      if (url.pathname.startsWith("/api/gate/")) {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const ref = body.ref as string;
        const actor = bodyActor(body);
        // A ticket that waits on a person at its stage is on no gate of its own: its flow takes the answer.
        const decision = url.pathname === "/api/gate/approve" && !stringList(body.children)?.length ? "approve" as const : url.pathname === "/api/gate/request-changes" ? "request_changes" as const : null;
        const decided = decision && await decideAtStage(handle.store, ref, decision, (body.comment as string) || undefined, stageRecorder(handle.store, body));
        if (decided) {
          if (handle.store.isResolvedStatus(decided.issue.status)) notifyHubResolvedSafe(handle.slug, decided.issue.identifier);
          json(res, 200, issueDetail(handle, ref));
          return;
        }

        switch (url.pathname) {
          case "/api/gate/request":
            handle.store.gateIssue(
              ref,
              { owner: (body.owner as string) ?? "", comment: (body.comment as string) || undefined },
              actor,
            );
            break;
          case "/api/gate/recall": {
            const children = stringList(body.children);
            if (!children?.length || children.length !== (body.children as unknown[]).length ||
                typeof body.requestedAt !== "string" || !body.requestedAt) {
              throw new StapleError("validation", "Recall requires the gate request time and selected children.");
            }
            handle.store.recallGate(ref, children, actor, body.requestedAt);
            break;
          }
          case "/api/gate/approve":
            handle.store.approveGate(
              ref,
              {
                // Absent and empty mean the same thing to the store — approve the
                // WHOLE gate — and they must, because a checklist with nothing ticked
                // is the page's way of saying "all of it", not a request to release
                // zero children.
                children: stringList(body.children) ?? undefined,
                comment: (body.comment as string) || undefined,
                // A gate a flow has left over lets tickets through for a person alone.
                ...(onFlow(handle.store, flowRow(handle.store.db, handle.store.getIssue(ref).id)) ? pageDecision(body) : {}),
              },
              actor,
            );
            break;
          case "/api/gate/request-changes":
            handle.store.requestChanges(ref, { comment: (body.comment as string) ?? "" }, actor);
            break;
          default:
            // An unknown member of the family is a 404, not a gate write. It falls
            // through to the same not-found the rest of this handler ends in.
            json(res, 404, { error: "not found" });
            return;
        }

        // Re-read rather than returning the store's `Issue`: the panel needs the
        // children, the comments and the refreshed `childrenQueued` to redraw the
        // checklist, and one consistent read is better than the client stitching two.
        json(res, 200, issueDetail(handle, ref));
        return;
      }

      /**
       * The SVG sanitiser over HTTP — R5d (STA-184). `POST /api/glyph/sanitize`
       * `{ svg, label? }` answers `{ svg, viewBox, label }`, the canonical document
       * `src/core/svg-sanitize.ts` writes, or the sanitiser's refusal as a 409
       * through the catch below, the way every other refusal reaches the page.
       *
       * It exists because the store accepts an `svg` appearance ONLY as the
       * sanitiser's own output and the sanitiser is core code the browser cannot
       * import: the picker sends the raw document here and stores nothing but the
       * answer. Nothing is written — no workspace handle is resolved, no event is
       * logged; it is a pure function over the body. POST all the same, and so
       * Origin-checked, because the body is markup somebody pasted, and a route
       * that reflects it must not be reachable from another origin's page.
       */
      if (url.pathname === "/api/glyph/sanitize") {
        const body = await readBody(req);
        const result = sanitizeSvg(body.svg, { label: typeof body.label === "string" ? body.label : undefined });
        if (!result.ok) throw new StapleError("validation", `Custom SVG must be ${result.problem}`);
        json(res, 200, { svg: result.svg, viewBox: result.viewBox, label: result.label });
        return;
      }

      /**
       * The workspace vocabulary — O7b (STA-141). The ONE route that both reads
       * and writes, which is why the method pin above became a list.
       *
       * GET and POST answer the SAME envelope. That is deliberate and it is what
       * lets the settings editor re-derive everything from one shape after a write
       * instead of merging a write result into a read it fetched earlier — the
       * merge is where a list quietly stops matching what the store believes.
       *
       * `usage` is the field the UI cannot do without: it is what makes the
       * migrate-to picker REQUIRED rather than merely offered, because the client
       * knows before it asks whether any issue still carries the row being removed.
       * The store remains the only authority on whether the removal is ALLOWED —
       * `removeStatus` refuses without a target and refuses to empty a required
       * category, and both refusals reach the page as the store's own sentence
       * through the catch below. The count only decides which control renders.
       */
      if (url.pathname === "/api/settings") {
        /** The whole vocabulary, plus what a removal would have to move. */
        const envelope = (h: StoreHandle) => {
          const statuses = h.store.getStatuses();
          // Each kind row carries its resolved appearance (R5a, STA-181) — the
          // same record `list_kinds` and `staple kinds ls --json` serve.
          const kinds = h.store.getKindsWithAppearance();
          return {
            workspace: h.slug,
            statuses,
            kinds,
            /**
             * THE DERIVED ORDERS, computed by the store and never by the browser.
             *
             * `statuses` above is the CONFIGURED order — what the editor's drag
             * produces and what it must paint. It is NOT the order a list groups by:
             * `statusOrder()` tiers by category (active, review, gated, blocked,
             * ready, unstarted, done, cancelled) and lets the configured order break
             * ties WITHIN a tier, which is the same rank the store's own `CASE`
             * fragment sorts rows by.
             *
             * Serving it rather than letting the client re-derive it is the whole
             * point: a browser that reimplemented the tiering would be a second
             * authority on it, and the first time the two disagreed a group header
             * would sit above rows that sorted the other way. For a default
             * workspace `groupOrder` is byte-identical to the UI mirror's old
             * `[...OPEN_STATUS_ORDER, ...RESOLVED_STATUSES]`.
             */
            groupOrder: h.store.statusOrder(),
            openOrder: h.store.openStatusOrder(),
            /** Agent-inbox pickup tiers, for a surface that wants to mirror them. */
            pickupOrder: h.store.inboxPickupOrder(),
            // Fixed and non-configurable — the category select's options, named by
            // the server so the client never hand-keeps a copy of a closed set.
            categories: [...STATUS_CATEGORIES],
            requiredCategories: [...REQUIRED_STATUS_CATEGORIES],
            usage: {
              statuses: h.store.statusUsageCounts(statuses.map((s) => s.id)),
              kinds: h.store.kindUsageCounts(kinds.map((k) => k.id)),
            },
            /**
             * THE REGISTRY (R6a, STA-176): every category and every typed setting
             * definition the Settings screen edits, so the shell enumerates its
             * navigation from this and a new setting reaches the page without a
             * client change. A `page` category (the Analytics cost model) is edited on
             * its own page and left out, though its values are in `values`. `values` are
             * this workspace's effective values with provenance; `unknownKeys`
             * are stored keys this build has no definition for — preserved,
             * reported, never rewritten. `global` is the machine's config.json,
             * read-only here: it is a different store on purpose, and its write
             * path is `staple config set`.
             */
            registry: settingRegistryView(),
            values: Object.fromEntries(h.store.settingValues().map((view) => [view.key, view])),
            unknownKeys: h.store.unknownSettingKeys(),
            global: globalSettings(),
          };
        };

        /**
         * The halves that are this computer's, not any workspace's: the registry and
         * config.json. `?all=1` carries them beside the workspaces, so Settings opens on a
         * computer with nothing on its list (no workspace envelope to take them from).
         */
        const computerEnvelope = () => ({ registry: settingRegistryView(), global: globalSettings() });

        if (req.method === "GET") {
          const wanted = url.searchParams.get("ws") ?? undefined;
          if (options.hub && !wanted && url.searchParams.get("all") === "1") {
            json(res, 200, { workspaces: allHandles().map((h) => envelope(h)), ...computerEnvelope() });
            return;
          }
          json(res, 200, envelope(handleFor(wanted)));
          return;
        }

        // POST. Method and Origin were already enforced by the gate above.
        const body = await readBody(req);
        const target = body.target;
        const ops = body.ops;
        if (target !== "statuses" && target !== "kinds" && target !== "settings" && target !== "global") {
          throw new StapleError("validation", 'settings requires target "statuses", "kinds", "settings" or "global"');
        }
        if (!Array.isArray(ops) || ops.length === 0) {
          throw new StapleError("validation", "settings requires a non-empty ops array");
        }
        /**
         * `global` writes this machine's config.json, and only the settings the registry marks
         * `browserWritable` (the Inbox notification, which only an open page can switch on with
         * the browser permission it needs). Every other machine preference is refused with the
         * sentence naming `staple config set`, exactly as before. The whole batch is checked
         * before anything is written.
         */
        if (target === "global") {
          // They are this computer's to change whichever workspaces are on its list, none of them
          // included: a write that names no workspace is answered with this computer's halves alone.
          const computerAlone = options.hub && !body.ws && openListed().length !== 1;
          const answer = computerAlone ? null : handleFor((body.ws as string) ?? undefined);
          updateConfig(stapleHome(), coerceGlobalBrowserOps(ops));
          // config.json is this machine's and journals nothing: there is nothing to sync.
          syncTargets(res, []);
          json(res, 200, answer === null ? { workspaces: [], ...computerEnvelope() } : envelope(answer));
          return;
        }
        const writeHandle = handleFor((body.ws as string) ?? undefined);
        const actor = bodyActor(body);
        // One ordered, all-or-nothing batch — the same store call `update_statuses`
        // and `update_kinds` make, so the two surfaces cannot disagree about what
        // an op means or about which of them is refused. `settings` (R6a) writes
        // registered WORKSPACE values the same way; a global key is refused by the
        // store with the sentence that names `staple config set`. The page is the person, so its
        // writes carry the person's decision, which a `personOnly` setting requires, and their
        // name.
        if (target === "settings") writeHandle.store.applySettingOps(ops as SettingOp[], settingAuthor(body), { via: "settings" });
        else if (target === "statuses") writeHandle.store.applyStatusOps(ops as VocabularyOp[], actor);
        else writeHandle.store.applyKindOps(ops as VocabularyOp[], actor);
        // The workspace is named in the body, which the post-write trigger cannot read.
        syncTargets(res, options.hub ? [writeHandle.slug] : [undefined]);
        json(res, 200, envelope(writeHandle));
        return;
      }

      /**
       * `GET /api/labs` and `POST /api/labs`: Settings → Labs (`core/labs-report.ts`).
       *
       * GET answers the report for this computer and one workspace (`?ws=`, else this
       * server's), or every workspace a hub serves with `?all=1`: each flag's own words, its
       * stored and effective value and where that came from, a lock, a pause, who changed it
       * here and when (`setting_changed`), an open sync conflict, the value this server runs
       * with for a flag that applies at the next start, and each workspace's members as this
       * computer knows them. Nothing here asks the sync service.
       *
       * POST `{ op: "set", id, value: true | false, ws? }`, `{ op: "reset", id, ws? }` or
       * `{ op: "resolve", id, take: "local" | "remote", ws? }` writes one flag in its own
       * store, behind the Origin check every POST passes. The page is the person, so each write
       * carries the person's decision, which every experiment needs. A computer flag is written
       * to this computer's `config.json` and syncs nowhere; a workspace flag to `ws`'s
       * settings, journaled and synced. `resolve` settles that flag's open sync conflict
       * through the conflict route's own resolution. Answers the report as GET would for the
       * same `ws` and `all`.
       */
      if (url.pathname === "/api/labs") {
        /** A hub with nothing on its list still has this computer's experiments: none named, none listed is every one of none. */
        const noneListed = (ws: string | undefined) => options.hub && ws === undefined && openListed().length === 0;
        const report = (ws: string | undefined, all: boolean) =>
          labsReport({
            home: stapleHome(),
            workspaces: options.hub && (all || noneListed(ws)) && !ws ? allHandles().map((h) => h.store) : [handleFor(ws).store],
            running: labsRunning,
          });
        if (req.method === "GET") {
          json(res, 200, report(url.searchParams.get("ws") ?? undefined, url.searchParams.get("all") === "1"));
          return;
        }
        const body = await readBody(req);
        const ws = typeof body.ws === "string" && body.ws !== "" ? body.ws : undefined;
        const id = body.id;
        if (typeof id !== "string" || id === "") throw new StapleError("validation", "labs requires id, the experiment's id");
        const flag = labFlag(id);
        // The workspace the answer is about is resolved before anything is written: a write is
        // never answered with a refusal. On a hub that is every workspace (`all`), or one named.
        if (!(options.hub && (body.all === true || noneListed(ws)) && ws === undefined)) handleFor(ws);
        const actor = settingAuthor(body);
        const person = { via: "settings" };
        if (body.op === "set" || body.op === "reset") {
          if (body.op === "set" && typeof body.value !== "boolean") throw new StapleError("validation", 'labs set requires value: true or false');
          writeLabFlag({
            id,
            value: body.op === "reset" ? null : (body.value as boolean),
            home: stapleHome(),
            workspace: () => handleFor(ws).store,
            actor,
            person,
            running: labsRunning,
          });
        } else if (body.op === "resolve") {
          const take = body.take;
          if (take !== "local" && take !== "remote") throw new StapleError("validation", 'labs resolve requires take: "local" or "remote"');
          if (flag?.scope !== "workspace") throw new StapleError("validation", `"${id}" is not a workspace experiment; only a workspace's settings have sync conflicts`, { flag: id });
          const store = handleFor(ws).store;
          const conflict = store.labFlagState(id, { detail: true }).conflict;
          if (!conflict) throw new StapleError("not_found", `"${id}" has no open sync conflict in workspace "${store.slug}"`, { flag: id, ws: store.slug });
          resolveConflict(store.db, { id: conflict.id, choice: take, actor, person });
        } else {
          throw new StapleError("validation", 'labs requires op "set", "reset" or "resolve"');
        }
        // A computer flag is this computer's config.json and journals nothing.
        syncTargets(res, flag?.scope === "workspace" ? (options.hub ? [handleFor(ws).slug] : [undefined]) : []);
        json(res, 200, report(ws, body.all === true));
        return;
      }

      /**
       * `POST /api/batch` `{ op, priority?, label?, items: [{ ws, ref }], actor? }`: one action over
       * a tree selection, each row on its own with the single-row write (batch-actions.ts). A bad
       * op or an empty selection refuses the request; a row the store refuses is named in
       * `unchanged` with its reason, and the others still change.
       */
      if (url.pathname === "/api/batch") {
        const body = await readBody(req);
        const op = parseBatchOp(body);
        const items = parseBatchItems(body);
        const result = applyBatch(handleFor, items, op, { actor: bodyActor(body), ...pageDecision(body) }, (resolved) => {
          const hub = sharedHubSafe();
          if (!hub) return;
          const storeMap = openStoreMap();
          for (const entry of resolved) {
            try {
              hub.notifyResolved(entry.slug, entry.identifier, storeMap);
            } catch {
              /* hub notification failure must not undo local status change */
            }
          }
        });
        // Every workspace a row lives in syncs after the write, not only the query string's.
        syncTargets(res, options.hub ? [...new Set(items.map((item) => item.ws))] : [undefined]);
        json(res, 200, result);
        return;
      }

      // Method and Origin were already enforced by the gate above.
      if (url.pathname === "/api/action" || url.pathname === "/api/issue/status" || url.pathname === "/api/issue/update") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const ref = body.ref as string;
        const actor = bodyActor(body);
        const type = url.pathname === "/api/action" ? body.type : url.pathname.slice("/api/issue/".length);
        const statusWrite = async (patch: UpdateIssueInput = {}) => {
          if (typeof body.status !== "string") throw new StapleError("validation", "Supply a status.");
          const status = body.status;
          const comment = body.comment as string | undefined;
          // Without a stamp: whoever wrote to this server runs somewhere else, and its session is not theirs.
          const by = { actor, ...pageDecision(body), operations: () => new IntegrationOperations(handle.store, { workspaces: integrationWorkspaces, factories: options.discoveryFactories }) };
          const { written, outcome } = await throughFlow(handle.store, { ref, status, note: comment, behindReason: (body.behindReason ?? body.reason) as string | undefined }, by,
            (flow) => writeRowStatus(handle, ref, status, comment, actor, undefined, patch, flow));
          return outcome ? { ...written, flowOutcome: outcome } : written;
        };
        if (type === "doc_restore" || type === "doc_retract" || type === "doc_unretract") {
          const problem = documentBodyProblem(body);
          if (problem !== null) {
            deny(res, 400, "validation", problem);
            return;
          }
        }
        let result: unknown;
        if (type === "status") {
          const updated = await statusWrite();
          // The attempt this write opened, ended or kept, as the CLI and MCP return it: same store, same handle.
          result = { ...updated, attempt: handle.store.attempts().result() };
        } else if (type === "checkout") {
          // Additive: absent stealIfIdleSeconds is exactly the old behaviour.
          const claimed = handle.store.checkoutIssue(ref, actor, undefined, {
            stealIfIdleSeconds: optionalSeconds(body.stealIfIdleSeconds, "stealIfIdleSeconds"),
            /**
             * The human override (STA-168) — the UI's confirm-with-a-reason
             * dialog. Absent is exactly the old behaviour; present and blank is
             * refused by the store, so the "a reason is mandatory" rule has one
             * implementation for all three surfaces.
             */
            overrideReason: body.overrideReason === undefined ? undefined : String(body.overrideReason),
          });
          // The instructions it is worked under, as the CLI and MCP checkouts return them.
          result = { ...claimed, attempt: handle.store.attempts().result(), instructions: handle.store.instructions(claimed.id) };
        } else if (type === "release") {
          const released = handle.store.releaseIssue(ref, actor, {
            ifIdleSeconds: optionalSeconds(body.ifIdleSeconds, "ifIdleSeconds"),
          });
          result = { ...released, attempt: handle.store.attempts().result() };
        } else if (type === "comment") {
          result = handle.store.addComment(ref, body.body as string, actor, "user");
        } else if (type === "comment_retract" || type === "comment_restore") {
          // The page's person, recorded under their configured name unless the page names one.
          const named = typeof body.actor === "string" ? body.actor.trim() : "";
          const person = named !== "" && named !== "ui" ? named : (configuredHumanName() ?? "ui");
          const id = typeof body.commentId === "string" ? body.commentId : "";
          const reason = typeof body.reason === "string" ? body.reason : "";
          result =
            type === "comment_retract"
              ? handle.store.retractComment(id, { reason, person: { via: "ui" }, acknowledgeGate: body.acknowledgeGate === true }, person)
              : handle.store.restoreComment(id, { person: { via: "ui" } }, person);
        } else if (type === "estimate") {
          /**
           * The explicit estimate write — `WorkspaceStore.setEstimate`, the same method as
           * `staple estimate` and MCP `set_estimate`, answering the same shape. The key is
           * REQUIRED and `null` is the only clear: unlike `update`'s `optionalEstimate`, a
           * missing key or `""` is refused rather than read as "leave alone" or "clear".
           */
          const change = handle.store.setEstimate(ref, requiredEstimate(body), actor);
          result = {
            ...change.issue,
            estimateChange: { from: change.from, to: change.to, changed: change.changed },
          };
        } else if (type === "assignee") {
          result = handle.store.updateIssue(ref, { assignee: (body.assignee as string) || null }, actor);
        } else if (type === "doc_restore") {
          /**
           * Restore an old revision by writing it forward as a NEW revision.
           * History is append-only: the restore itself shows up in the event log and
           * in the timeline, which is the point. A stale base throws revision_conflict,
           * which the catch below already maps to 409 / retryable.
           *
           * With a `reason` it is the recorded revert, a write of the `retraction`
           * experiment; without one it is the plain restore, behind none.
           */
          const key = body.key as string;
          const revision = Number(body.revision);
          if (!Number.isInteger(revision) || revision < 1) {
            throw new StapleError("validation", "doc_restore requires an integer revision >= 1");
          }
          const baseRevision = optionalBase(body.baseRevision);
          result = body.reason === undefined
            ? handle.store.restoreDocumentRevision(ref, key, revision, actor, { baseRevision })
            : handle.store.revertDocument(ref, key, revision, { reason: body.reason as string | null, baseRevision, person: { via: "ui" } }, actor);
        } else if (type === "doc_retract" || type === "doc_unretract") {
          // The page is a person's: either is theirs to do, whoever wrote the document.
          const options = { reason: body.reason as string | null | undefined, baseRevision: optionalBase(body.baseRevision), person: { via: "ui" } };
          result = type === "doc_retract"
            ? handle.store.retractDocument(ref, body.key as string, options, actor)
            : handle.store.restoreDocument(ref, body.key as string, options, actor);
        } else if (type === "create") {
          /**
           * The first write on this surface that does not start from a ref.
           *
           * Everything it could refuse over — an empty title, the tree depth cap, a
           * repeated open title under the same parent — is already a guard inside
           * store.createIssue(), so this branch validates nothing itself and re-words
           * nothing: it shapes the body into a CreateIssueInput and lets the store
           * speak. `duplicate` had no HTTP projection before this branch existed;
           * test/contract-http.test.ts moved it out of the gap golden because of it.
           *
           * `actor` is the same `body.actor || "ui"` every other branch uses, so a
           * task created from the page is attributed rather than anonymous.
           */
          /**
           * R8 (STA-110): refs are routed by the workspace that OWNS them.
           *
           * A blocking relation between two workspaces is a real, supported thing — the
           * hub has held that edge since M1 (`Hub.addCrossLink`, `hub link`, MCP
           * `cross_link`). It simply had no HTTP route, which R7 mistook for
           * "unsupported" and turned into a same-workspace restriction. That is
           * backwards: cross-referencing across workspaces is what a hub is FOR.
           *
           * The two kinds of edge are genuinely different tables, and the hub insists on
           * the distinction rather than papering over it — `addCrossLink` REFUSES a
           * same-workspace pair with "use the workspace-local blocked-by instead". So we
           * partition first and never hand either side the other's refs.
           *
           * A ref the hub cannot place — unparseable, or a prefix the registry does not
           * know — is treated as LOCAL. That is not a fallback so much as the old
           * behaviour preserved exactly: the store's own `requireRow` still refuses it,
           * in its own words, and non-hub mode never touches this code at all.
           */
          const hub = options.hub ? sharedHubSafe() : null;
          {
            /**
             * The page names a task it picked by id — `<slug>:<id>` for one in another
             * workspace (`src/ui/app/src/lib/write-ref.ts`) — so a number that has moved never
             * decides which task a create relates to. Its own workspace's is the bare id.
             */
            const pinned = /^([^:\s]+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
            const local = (ref: string): string => {
              const byId = pinned.exec(ref.trim());
              return byId && byId[1] === handle.slug ? byId[2]! : ref;
            };
            const owner = (ref: string): string | null => {
              const byId = pinned.exec(ref.trim());
              if (byId) return byId[1]!;
              if (!hub) return null;
              try {
                return hub.resolveIdentifier(ref).entry.slug;
              } catch {
                return null; // not an identifier, or a prefix this hub does not know
              }
            };
            const partition = (refs: string[]) => {
              const localRefs: string[] = [];
              const foreign: string[] = [];
              for (const ref of refs) {
                const slug = owner(ref);
                if (slug === null || slug === handle.slug) localRefs.push(local(ref));
                else foreign.push(ref);
              }
              return { local: localRefs, foreign };
            };

            const blockedBy = partition(stringList(body.blockedBy) ?? []);
            const blocking = partition(stringList(body.blocking) ?? []);

            /**
             * Everything createIssue() could refuse over — an empty title, the tree
             * depth cap, a repeated open title under the same parent — is already a
             * guard inside it, so this branch validates nothing itself and re-words
             * nothing: it shapes the body into a CreateIssueInput and lets the store
             * speak. Only the LOCAL blockers go in; `createIssue` resolves them with
             * `requireRow`, which cannot see another workspace's file.
             *
             * `actor` is the same `body.actor || "ui"` every other branch uses, so a
             * task created from the page is attributed rather than anonymous.
             */
            const input: CreateIssueInput = {
              title: body.title as string,
              description: (body.description as string) || null,
              priority: (body.priority as IssuePriority) || undefined,
              /**
               * O1b (STA-125). Additive, and shaped exactly like `priority` above: an
               * absent or empty value becomes `undefined`, which `createIssue` reads as
               * "use the workspace's default kind". It is NOT validated here — a kind
               * outside the configured vocabulary is refused by
               * `store.assertConfiguredKind()` in its own words, which is the same
               * bargain every other field on this branch makes.
               */
              kind: (body.kind as string) || undefined,
              parent: body.parent ? local(body.parent as string) : null,
              labels: stringList(body.labels),
              paths: body.paths as string[] | undefined,
              blockedBy: blockedBy.local,
              /**
               * A review finding: the ticket it was found in, and with `blocks` (true, or a scope
               * ref) the scope it blocks, written by the store in the same create. Same workspace
               * only; the store refuses what it cannot find or may not block, in its own words.
               */
              foundIn: typeof body.foundIn === "string" && body.foundIn.trim() !== "" ? local(body.foundIn) : undefined,
              blocks: body.blocks === true ? true : typeof body.blocks === "string" && body.blocks.trim() !== "" ? local(body.blocks) : undefined,
              estimatedSeconds: optionalEstimate(body.estimateSeconds),
              // Absent or empty means "no project"; an unknown one is the project
              // store's `not_found`, in its own words, before an issue number is spent.
              project: (body.project as string) || null,
              createdBy: actor,
            };
            // The milestone, its date and its roadmap placement share createHorizon's transaction.
            const onRoadmap = body.onRoadmap === true && input.kind === MILESTONE_KIND && unifiedWorkflowOn();
            const created = onRoadmap
              ? handle.store.getIssue(handle.store.plan().createHorizon({
                  ...input, name: input.title, date: body.targetDate as string | null | undefined,
                  acceptanceCriteria: stringList(body.acceptanceCriteria),
                }, actor, { person: { via: "plan_view" } }).id)
              : handle.store.createIssue(input);

            /**
             * Everything after the insert, in one try so one refusal reports one truth.
             *
             * NOT TRANSACTIONAL WITH THE CREATE, and deliberately not pretended to be.
             * `tx()` opens `BEGIN IMMEDIATE` and is not re-entrant, so `createIssue`,
             * each `setBlockedBy` and each `addCrossLink` (a different database
             * entirely) are separate transactions that no third one can enclose. A
             * refusal partway leaves the task created and some edges written; the catch
             * below says so rather than letting the store's sentence imply nothing
             * happened, because the user's next move would otherwise be a retry that
             * trips the duplicate-title guard.
             */
            let phase = "Blocking links";
            try {
              /**
               * LOCAL blocking — the inverse relation, from R7.
               *
               * The store has no create-time input for it and no method with these
               * semantics: `setBlockedBy` REPLACES an issue's whole blocker set
               * (`DELETE … WHERE blocked_id = ?` then re-insert), so "also let this new
               * task block T" means writing T's entire next list. This composes two
               * public store methods to get there, exactly as `doc_restore` above
               * composes `getDocument` + `putDocument`.
               *
               * It happens HERE and not in the client because a UI doing
               * read-union-write across two round trips would silently delete any
               * blocker another agent added to T in between — and several agents
               * writing at once is this tracker's normal operating condition.
               */
              for (const targetRef of blocking.local) {
                const target = handle.store.writeTarget(targetRef);
                // By id, the target's blockers and the new task: re-naming them by number
                // would make each one a write through whatever number it holds.
                const current = handle.store.blockersOf(target.id).map((row) => row.id);
                if (current.includes(created.id)) continue;
                handle.store.setBlockedBy(target.id, [...current, created.id], actor);
              }

              /**
               * CROSS-WORKSPACE, both directions. `addCrossLink(blocker, blocked)` is
               * directional, which is exactly what lets Blocking work across workspaces
               * as well as Blocked by — the new task is the blocked side in one case and
               * the blocker in the other. The hub validates that both identifiers
               * resolve, that each issue exists in its own file, and that the edge does
               * not close a cross-file cycle.
               */
              if (hub) {
                phase = "cross-workspace links";
                for (const blockerRef of blockedBy.foreign) {
                  hub.addCrossLink(blockerRef, created.identifier);
                }
                for (const blockedRef of blocking.foreign) {
                  hub.addCrossLink(created.identifier, blockedRef);
                }
              }
            } catch (error) {
              const because = error instanceof Error ? error.message : String(error);
              throw new StapleError(
                error instanceof StapleError ? error.code : "conflict",
                `${created.identifier} was created, but its ${phase} were not applied: ${because}`,
                {
                  identifier: created.identifier,
                  blockedBy: blockedBy.foreign,
                  blocking: [...blocking.local, ...blocking.foreign],
                },
              );
            }

            result = created;
          }
        } else if (type === "update") {
          /**
           * Inline property editing: title, priority, labels.
           *
           * store.updateIssue() already accepted all three — the gap was only that no
           * HTTP branch called it with them. The patch is built key by key so an
           * ABSENT key stays absent: `updateIssue` treats `undefined` as "leave alone"
           * and anything else as "set to this", so blindly copying the body would let
           * a title edit blank out the label set.
           *
           * The dedicated update route can include a status in the same mutation,
           * through the same close check and hub notification as a status write.
           */
          const patch: UpdateIssueInput = {};
          if (body.title !== undefined) patch.title = body.title as string;
          if (body.priority !== undefined) patch.priority = body.priority as IssuePriority;
          /**
           * O1b (STA-125). Presence, not truthiness, like every other key on this patch —
           * but unlike `estimateSeconds` below there is no clear to express: `kind` is
           * two-state because the column is NOT NULL with a default (see
           * `UpdateIssueInput.kind`). An unconfigured value is `assertConfiguredKind`'s
           * to refuse, not this branch's.
           */
          if (body.kind !== undefined) patch.kind = body.kind as string;
          if (body.parent !== undefined) patch.parent = body.parent as string | null;
          if (body.paths !== undefined) patch.paths = body.paths as string[];
          if (body.labels !== undefined) {
            const labels = stringList(body.labels);
            // A present-but-malformed labels value must not collapse to "delete all".
            if (labels === undefined) {
              throw new StapleError("validation", "labels must be an array of strings");
            }
            patch.labels = labels;
          }
          /**
           * Three-state, and the reason this is checked for PRESENCE rather than
           * truthiness: `null` is the clear, and `if (body.estimateSeconds)`
           * would drop it silently along with the clear the user asked for.
           */
          if (body.estimateSeconds !== undefined) {
            patch.estimatedSeconds = optionalEstimate(body.estimateSeconds) ?? null;
          }
          const changesStatus = url.pathname === "/api/issue/update" && body.status !== undefined;
          if (!changesStatus && Object.keys(patch).length === 0) {
            throw new StapleError(
              "validation",
              "update requires one of title, priority, labels, estimateSeconds",
            );
          }
          result = changesStatus ? await statusWrite(patch) : handle.store.updateIssue(ref, patch, actor);
        } else {
          throw new StapleError("validation", `Unknown action "${type}"`);
        }
        json(res, 200, result);
        return;
      }

      /**
       * Milestones — R3b (STA-172), design/milestones.md. Two reads and a POST
       * family, the gate routes' shape: every answer is the ONE milestone view
       * the CLI prints under `--json` and the MCP tools return, so the
       * Milestones page (R3c) redraws from a write result exactly as it does
       * from a read. `create` with `preview: true` writes nothing and returns
       * the plan; a stale `baseRevision` is the store's own revision_conflict.
       */
      /**
       * Autopilot runs (design/runs.md). The page WATCHES and STOPS runs; it never starts or
       * continues one, so there is no route for either: a run is started by talking to an
       * agent, and only its actor's `run continue` takes tickets.
       *
       * The read is every live run plus the most recent ended ones (`limit`, default 50,
       * per workspace), newest first, each the object `staple run status --json` prints.
       * Hub mode with no `ws` reads every workspace, as `/api/issues` does.
       */
      if (url.pathname === "/api/runs") {
        const wanted = url.searchParams.get("ws") ?? undefined;
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw === null ? RUN_HISTORY_LIMIT : Number(limitRaw);
        if (!Number.isInteger(limit) || limit < 0) {
          throw new StapleError("validation", `limit is a whole number of at least 0; got "${limitRaw}".`);
        }
        if (await yieldIfBusy(req, res)) return;
        // Explicit history expansion reads every attempt for this initiative, including older runs.
        const scopeId = url.searchParams.get("scopeId");
        const summary = url.searchParams.get("summary") === "1";
        const RUN_UP_NEXT_PREVIEW = 5;
        const slimStatus = (status: RunStatus): RunStatus => {
          if (!summary || status.facts === null) return status;
          const readyAll = status.facts.workable.filter((row) => !row.held);
          const heldOnly = status.facts.workable.filter((row) => row.held);
          const leftIds = new Set<string>();
          for (const row of status.facts.workable) leftIds.add(row.issueId);
          for (const row of status.facts.waiting) leftIds.add(row.issueId);
          const slimFacts = {
            ...status.facts,
            workable: [...heldOnly, ...readyAll.slice(0, RUN_UP_NEXT_PREVIEW)],
            waiting: [],
            counts: {
              left: leftIds.size,
              ready: readyAll.length,
              waiting: status.facts.waiting.length,
            },
            truncated: readyAll.length > RUN_UP_NEXT_PREVIEW || status.facts.waiting.length > 0,
          };
          return { ...status, facts: slimFacts };
        };
        const out: Array<Record<string, unknown>> = [];
        for (let idx = 0; idx < targets.length; idx++) {
          if (idx > 0) {
            await yieldForIoPoll();
            if (isRequestAborted(req, res)) return;
          }
          const h = targets[idx]!;
          let ended = 0;
          const rows = h.store.readScope(() =>
            h.store
              .runs()
              .statuses({
                all: true,
                filter: (run) =>
                  scopeId === null
                    ? LIVE_RUN_STATES.includes(run.state) || ended++ < limit
                    : "issueId" in run.scope && run.scope.issueId === scopeId,
              })
              .map((status) => runEntry(h, slimStatus(status))),
          );
          for (const row of rows) out.push(row);
          markHeavyRead();
        }
        if (isRequestAborted(req, res)) return;
        out.sort((a, b) => String((b.run as { startedAt: string }).startedAt).localeCompare(String((a.run as { startedAt: string }).startedAt)));
        // Additive: the live runs working one milestone across workspaces, read as one group.
        // A read of one workspace lists the groups it takes part in; hub mode without `ws`, every group.
        const slugs = new Set(targets.map((h) => h.slug));
        const scoped = wanted !== undefined || !options.hub;
        const groups = milestoneRunGroups().filter((group) => !scoped || group.workspaces.some((ws) => slugs.has(ws.slug)));
        // `now`: the server's clock, so a page counts "stopped since I first looked" against
        // the same clock that wrote `endedAt`, not against a phone's skewed one.
        json(res, 200, { runs: out, groups, now: new Date().toISOString() });
        return;
      }

      /**
       * A milestone group's Pause all and Stop all: every live run working the milestone, in every
       * workspace on this computer, through each run's own pause or stop. Body: `groupKey`, or
       * `milestoneRepositoryId` and `milestoneIssueId`; `actor`; `note` for a stop. Answers the
       * runs it acted on and the groups as they now stand.
       */
      if (url.pathname === "/api/runs/group/pause" || url.pathname === "/api/runs/group/stop") {
        const body = await readBody(req);
        let repositoryId: string;
        let issueId: string;
        if (typeof body.groupKey === "string" && body.groupKey.lastIndexOf(":") > 0) {
          const at = body.groupKey.lastIndexOf(":");
          repositoryId = body.groupKey.slice(0, at);
          issueId = body.groupKey.slice(at + 1);
        } else {
          repositoryId = bodyText(body, "milestoneRepositoryId");
          issueId = bodyText(body, "milestoneIssueId");
        }
        const by = (typeof body.actor === "string" && body.actor.trim()) || "ui";
        assertNotReservedActor(by);
        const note = typeof body.note === "string" ? body.note : null;
        const acted = url.pathname === "/api/runs/group/pause"
          ? pauseMilestoneRunGroup(groupStores(), repositoryId, issueId, by, note)
          : stopMilestoneRunGroup(groupStores(), repositoryId, issueId, by, note);
        json(res, 200, { ...acted, groups: milestoneRunGroups() });
        return;
      }

      /**
       * Files two live tickets are both changing (core/coordination/overlap.ts): one workspace
       * (`ws`), or in hub mode without it every workspace, each pair once. `workspaces` names each
       * workspace read with its `queue.overlapPolicy`; `policy` is that one workspace's.
       */
      if (url.pathname === "/api/overlaps") {
        const wanted = url.searchParams.get("ws") ?? undefined;
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        const openByPath = coordinationReaders();
        const seenPairs = new Set<string>();
        const seenBranches = new Set<string>();
        const seenDecisions = new Set<string>();
        const overlaps: Array<OverlapPair & { policy: string }> = [];
        const uncheckedBranches: OverlapScan["uncheckedBranches"] = [];
        const decisions: OverlapScan["decisions"] = [];
        const workspaces = targets.map((h) => {
          const scan = listWorkspaceOverlaps(h.store, { openByPath });
          for (const pair of scan.overlaps) if (!seenPairs.has(pair.pairKey) && seenPairs.add(pair.pairKey)) overlaps.push({ ...pair, policy: scan.policy });
          for (const branch of scan.uncheckedBranches) {
            const key = `${branch.workspace}\n${branch.identifier}\n${branch.branch}`;
            if (!seenBranches.has(key) && seenBranches.add(key)) uncheckedBranches.push(branch);
          }
          for (const decision of scan.decisions) if (!seenDecisions.has(decision.pairKey) && seenDecisions.add(decision.pairKey)) decisions.push(decision);
          return { slug: h.slug, policy: scan.policy };
        });
        json(res, 200, { ...(targets.length === 1 ? { policy: workspaces[0]!.policy } : {}), workspaces, overlaps, uncheckedBranches, decisions });
        return;
      }

      /**
       * A person's Defer or Proceed on an overlap (`recordOverlapDecision`), recorded under the
       * page's person (`actor`, else humanName, else VP) and kept on this computer. Answers the
       * decision and the workspace's overlaps as they now stand.
       */
      if (url.pathname === "/api/overlaps/decide") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) || undefined);
        if (body.decision !== "defer" && body.decision !== "proceed") {
          throw new StapleError("validation", "decision is defer or proceed.", { field: "decision" });
        }
        const input = { ...overlapInput(body), decision: body.decision, actor: personActor(body), person: { via: "web" } } as const;
        validateWebOverlap(handle.store, input, body.inboxVersion);
        const decision = recordOverlapDecision(handle.store, input);
        json(res, 200, { decision, overlaps: listWorkspaceOverlaps(handle.store, { openByPath: coordinationReaders() }).overlaps });
        return;
      }

      /**
       * One run, by id: what a link to a run opens. The list above keeps only the newest ended
       * runs, and a stopped run an Attention row names can be older than that. `ws` names the
       * workspace; in hub mode without it, the run is looked for in every workspace (run ids
       * are unique), so a link needs only the id.
       */
      if (url.pathname === "/api/run") {
        const id = url.searchParams.get("id")?.trim() ?? "";
        if (id === "") throw new StapleError("validation", "Name the run: id is required.");
        const wanted = url.searchParams.get("ws") ?? undefined;
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        // A workspace that cannot be read does not hide the run from the next one.
        let unread: unknown = null;
        for (const h of targets) {
          try {
            const status = h.store.runs().status(id);
            // `status` also takes an id prefix; a link names the whole id.
            if (status.run.id !== id) continue;
            json(res, 200, runEntry(h, status));
            return;
          } catch (error) {
            if (!(error instanceof StapleError && error.code === "not_found")) unread ??= error;
          }
        }
        if (unread !== null && targets.length === 1) throw unread;
        throw new StapleError("not_found", `No autopilot run ${id}${targets.length === 1 ? ` in ${targets[0]!.slug}` : " in any workspace"}.`);
      }

      /**
       * The attention list (core/attention.ts): the work waiting on a person. The same
       * `attentionList` `staple attention` and the `attention` MCP tool call. Hub mode with no
       * `ws` reads every workspace; each row names its own.
       */
      if (url.pathname === "/api/attention") {
        const wanted = url.searchParams.get("ws") ?? undefined;
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        // The list is synchronous: read where the sources stand first, so Behind its source is current.
        await primeStanding(targets.map((h) => h.store), { openByPath: coordinationReaders() });
        const list = attentionList(targets, { ...incoming.preferences(), peers: integrationWorkspaces() });
        // allHandles skips a database it could not open. Keep its failure in the hub read
        // so a partial result cannot claim Inbox zero or drop that workspace's reminders.
        if (options.hub && !wanted) {
          for (const [workspace, { problem }] of unreadable) {
            list.workspaces.push(workspace);
            list.failed.push({ workspace, message: problem });
          }
        }
        json(res, 200, list);
        return;
      }

      // Resolve the exact hold the person saw. The status version changes even when a
      // hold is lifted and replaced with the same wording before the next poll.
      if (url.pathname === "/api/attention/resolve-hold") {
        const { ws, issueId, statusVersion, comment, actor } = await readBody(req);
        if (typeof ws !== "string" || !ws || typeof issueId !== "string" || !issueId ||
            typeof statusVersion !== "number" || !Number.isSafeInteger(statusVersion) || typeof comment !== "string" || !comment.trim()) {
          throw new StapleError("validation", "Choose a current hold and enter a resolution note.");
        }
        const handle = handleFor(ws);
        if (handle.slug !== ws || handle.store.getIssue(issueId).id !== issueId) {
          throw new StapleError("validation", "Choose the original ticket and workspace for this hold.");
        }
        const issue = handle.store.updateIssue(issueId, {
          expectedStatusVersion: statusVersion, pickupHold: null, comment: comment.trim(),
        }, personActor({ actor }));
        syncTargets(res, options.hub ? [handle.slug] : [undefined]);
        json(res, 200, { ref: issue.identifier });
        return;
      }

      /** `POST /api/attention/dismiss` `{ ws, target, actor? }`: take a dismissible row off the list. */
      if (url.pathname === "/api/attention/dismiss") {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) || undefined);
        const target = typeof body.target === "string" ? body.target : "";
        // Older pages sent an implicit Proceed here. Only the explicit decision route
        // may authorize an overlap, even if this request still carries the entire pair.
        if (body.kind === "overlap" || body.overlap || target.startsWith(handle.slug + "/overlap/")) {
          throw new StapleError("validation", "Review the overlap to defer a ticket or allow the work to proceed.");
        }
        json(res, 200, { dismissed: dismissAttention(handle.store, target, bodyActor(body), { slug: handle.slug, allowOverlap: false }) });
        return;
      }

      /**
       * A person stops, pauses or resumes a run: `RunStore.stop` / `setState`, the methods
       * `staple run stop|pause|resume` and MCP `stop_run|pause_run|resume_run` call. `by` is
       * the page's person (`actor`, else "ui"), so the run records who pressed Stop. Stopping
       * a run that already ended changes nothing and answers it as it stands, so a second
       * press is harmless. Every route answers the run's fresh `run status` object.
       */
      if (url.pathname.startsWith("/api/run/")) {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) || undefined);
        const runs = handle.store.runs();
        if (url.pathname === "/api/run/group") {
          const { scopeId, ids, action } = body;
          if (typeof scopeId !== "string" || !scopeId || !Array.isArray(ids) || !ids.every((id) => typeof id === "string") ||
              (action !== "pause" && action !== "resume" && action !== "stop")) {
            throw new StapleError("validation", "Provide the scope ID, live worker IDs and a pause, resume or stop action.");
          }
          runs.controlScope(scopeId, ids, action, typeof body.actor === "string" && body.actor.trim() ? body.actor.trim() : "ui");
          json(res, 200, { ids, action });
          return;
        }
        const id = typeof body.id === "string" ? body.id.trim() : "";
        if (id === "") throw new StapleError("validation", "Name the run: id is required.");
        const by = (typeof body.actor === "string" && body.actor.trim()) || "ui";
        switch (url.pathname) {
          case "/api/run/stop":
            runs.stop(id, by, typeof body.note === "string" ? body.note : null);
            break;
          case "/api/run/pause":
            runs.setState(id, "paused", by);
            break;
          case "/api/run/resume":
            runs.setState(id, "active", by);
            break;
          default:
            json(res, 404, { error: "not found" });
            return;
        }
        json(res, 200, runEntry(handle, runs.status(id)));
        return;
      }

      /**
       * The plan layer (design/plan.md). Two reads and a POST family. The page is the
       * person: every write carries a person decision from the Plan view, which is what
       * lets it set maturity, horizons, dates and the baseline that an agent may not.
       * Each write answers the whole plan, and the idea's detail when it names one.
       */
      if (url.pathname === "/api/plan") {
        const unified = unifiedWorkflowOn();
        const summary = url.searchParams.get("summary") || null;
        if (summary !== "started") {
          const scope = url.searchParams.get("scope") || null;
          const ws = url.searchParams.get("ws") || undefined;
          const canCache = !unified || ((scope === null || scope === "all") && !(scope === "all" && ws));
          if (canCache) {
            const targets = unified && scope === "all" ? allHandles() : [handleFor(ws)];
            const cacheKey = cacheKeyFor(url);
            const version = readCacheVersion(targets, { includeHub: options.hub, includeUnified: true });
            if (await tryServeCached(req, res, cacheKey, version)) return;
            if (await yieldIfBusy(req, res)) return;
            const payload = unified
              ? unifiedPlan(url)
              : (() => {
                  const handle = targets[0]!;
                  handle.store.plan().assertEnabled();
                  return handle.store.plan().view({ voided: voidedOnes(url) });
                })();
            markHeavyRead();
            await sendCachedJson(req, res, cacheKey, version, payload);
            return;
          }
        }
        // The unified workflow's reads (`unifiedPlan`); off, the route answers as it always has.
        if (unified) {
          json(res, 200, unifiedPlan(url));
          return;
        }
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        handle.store.plan().assertEnabled();
        json(res, 200, handle.store.plan().view({ voided: voidedOnes(url) }));
        return;
      }

      // The Plan files tray: what discovery finds under the workspace root now, and what each is to the tracker. Reads only.
      if (url.pathname === "/api/plan-files") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        json(res, 200, handle.store.plan().discoverFiles(workspaceRootOf(handle.dbPath)));
        return;
      }

      if (url.pathname === "/api/plan-idea") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        handle.store.plan().assertEnabled();
        json(res, 200, handle.store.plan().detail(url.searchParams.get("ref") ?? ""));
        return;
      }

      if (url.pathname.startsWith("/api/plan/")) {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const plan = handle.store.plan();
        plan.assertEnabled();
        // Every write answers the plan; with the unified workflow on it carries the plain epics too, so the page keeps them.
        const unified = unifiedWorkflowOn();
        const planAnswer = () => (unified ? planWithFeatures(plan) : plan.view());
        const actor = bodyActor(body);
        const person = { person: { via: "plan_view" } };
        const ref = body.ref as string;
        const optional = <T>(key: string): T | undefined => (key in body ? (body[key] as T) : undefined);
        let idea: string | null = ref ?? null;
        let placements: ScheduleReport = {};
        switch (url.pathname) {
          case "/api/plan/capture":
            idea = plan.capture(
              {
                title: (body.title as string) ?? "",
                parent: optional<string | null>("parent"),
                brief: optional<string | null>("brief"),
                maturity: optional<string>("maturity"),
                horizon: optional<string | null>("horizon"),
                plannedStart: optional<string | null>("plannedStart"),
                plannedTarget: optional<string | null>("plannedTarget"),
                plan: optional<Record<string, unknown>>("plan") as never,
              },
              actor,
              person,
            ).id;
            break;
          case "/api/plan/import":
            // A file the person picked: its name and its bytes, base64. A maturity left out leaves it for an agent to classify.
            idea = plan.importPlan(
              { name: typeof body.filename === "string" ? body.filename : "", content: Buffer.from(typeof body.contentBase64 === "string" ? body.contentBase64 : "", "base64") },
              { parent: optional<string | null>("parent") ?? null, horizon: optional<string | null>("horizon") ?? null, maturity: optional<string>("maturity") },
              actor,
              person,
            ).idea.idea.id;
            break;
          case "/api/plan/update": {
            const updated = plan.update(
              ref,
              {
                title: optional<string>("title"),
                brief: optional<string | null>("brief"),
                maturity: optional<string>("maturity"),
                horizon: optional<string | null>("horizon"),
                parent: optional<string | null>("parent"),
                plannedStart: optional<string | null>("plannedStart"),
                plannedTarget: optional<string | null>("plannedTarget"),
                before: optional<string | null>("before"),
                plan: optional<Record<string, unknown>>("plan") as never,
                breakdownBase: optional<string>("breakdownBase"),
                delivered: optional<{ on: string; note?: string | null } | null>("delivered"),
                dismissProposal: optional<boolean>("dismissProposal"),
                proposeShaped: optional<{ note?: string | null }>("proposeShaped"),
                classified: optional<boolean>("classified"),
              },
              actor,
              { ...person, reportPlacements: unified },
            );
            if (updated.stayedOnMilestone) placements = { stayedOnMilestone: updated.stayedOnMilestone };
            break;
          }
          case "/api/plan/question":
            plan.addQuestion(ref, (body.text as string) ?? "", actor);
            break;
          case "/api/plan/resolve":
            if (body.deferred !== undefined) plan.deferQuestion(ref, Number(body.position), actor, body.deferred === true);
            else plan.resolveQuestion(ref, Number(body.position), actor, body.resolved !== false);
            break;
          case "/api/plan/files-import": {
            // The plan files the person picked in the tray, by path: only ones discovery finds now are read.
            const paths = Array.isArray(body.paths) ? body.paths.filter((path): path is string => typeof path === "string") : [];
            const result = plan.importDiscovered(workspaceRootOf(handle.dbPath), paths, { horizon: optional<string | null>("horizon") ?? null, maturity: optional<string>("maturity") }, actor, person);
            json(res, 200, { ...result, plan: planAnswer(), idea: result.imported.length === 1 ? plan.detail(result.imported[0]!.idea.id) : null });
            return;
          }
          case "/api/plan/files-ignore":
            json(res, 200, { files: plan.ignoreDiscovered(workspaceRootOf(handle.dbPath), typeof body.path === "string" ? body.path : "", body.ignored !== false, actor, person), plan: planAnswer(), idea: null });
            return;
          case "/api/plan/scaffold":
            // A preview writes nothing; the confirm creates what the preview showed.
            if (body.preview === true) {
              json(res, 200, { plan: planAnswer(), idea: plan.detail(ref), scaffold: plan.scaffoldPreview(ref) });
              return;
            }
            json(res, 200, { scaffold: plan.scaffold(ref, typeof body.fingerprint === "string" ? body.fingerprint : null, actor, person), plan: planAnswer(), idea: plan.detail(ref) });
            return;
          case "/api/plan/decision":
            plan.addDecision(ref, (body.text as string) ?? "", actor);
            break;
          case "/api/plan/promote":
            plan.promote(ref, actor, person);
            break;
          case "/api/plan/adopt":
            plan.adopt(ref, (body.issue as string) ?? "", actor, { purpose: body.purpose === "exploration" ? "exploration" : "delivery" });
            break;
          case "/api/plan/unlink":
            plan.unlink(ref, (body.issue as string) ?? "", actor);
            break;
          case "/api/plan/blocker":
            // One edge: the idea waits on `blocker`, or, with remove, no longer does.
            if (body.remove === true) plan.unblock(ref, (body.blocker as string) ?? "", actor);
            else plan.block(ref, (body.blocker as string) ?? "", actor);
            break;
          case "/api/plan/reset-baseline":
            plan.resetBaseline(ref, actor, person);
            break;
          case "/api/plan/horizon-create":
            plan.createHorizon({ name: (body.name as string) ?? "", date: optional<string | null>("date") }, actor, person);
            idea = null;
            break;
          case "/api/plan/horizon-update":
            plan.updateHorizon(
              ref,
              { name: optional<string>("name"), date: optional<string | null>("date"), before: optional<string | null>("before") },
              actor,
              person,
            );
            idea = null;
            break;
          case "/api/plan/horizon-remove":
            plan.removeHorizon(ref, actor, person);
            idea = null;
            break;
          case "/api/plan/horizon-archive": {
            // One horizon (ref), refused as any write is; or the visible ones an Archive all names (refs), each
            // its own write, the refused ones listed. Never every horizon in the workspace.
            if (!Array.isArray(body.refs)) {
              if (typeof ref !== "string" || ref.trim() === "") throw new StapleError("validation", "Archiving needs the horizons to archive: ref, or refs.", { field: "ref" });
              const archived = plan.archiveHorizon(ref, actor, person);
              json(res, 200, { plan: planAnswer(), idea: null, archived: [archived.id], refused: [] });
              return;
            }
            const { done, refused } = plan.archiveHorizons((body.refs as unknown[]).map((one) => String(one)), actor, person);
            json(res, 200, { plan: planAnswer(), idea: null, archived: done, refused });
            return;
          }
          case "/api/plan/horizon-unarchive":
            plan.unarchiveHorizon(ref, actor, person);
            idea = null;
            break;
          case "/api/plan/bulk-schedule": {
            // Many ideas and plain epics onto one horizon, or off every horizon (null); each held to its own state.
            if (!Array.isArray(body.refs)) throw new StapleError("validation", "Moving needs refs: the ideas or epics to move.", { field: "refs" });
            if (!("horizonId" in body) || (body.horizonId !== null && typeof body.horizonId !== "string")) {
              throw new StapleError("validation", "Moving needs horizonId: a horizon's id or identifier, or null to take them off.", { field: "horizonId" });
            }
            // A plain epic is scheduled on a horizon only in the unified workflow, as `epic-horizon` is: off, each is refused.
            const { done, unchanged, refused, ...report } = plan.bulkSchedule((body.refs as unknown[]).map((one) => String(one)), body.horizonId, actor, { ...person, plainEpics: unified, reportPlacements: unified });
            json(res, 200, { plan: planAnswer(), idea: null, moved: done, unchanged, refused, ...report });
            return;
          }
          case "/api/plan/horizon-run":
            // The horizon's run setting: the person's, as every horizon setting is. Nothing runs from it.
            plan.setHorizonRun(
              ref,
              {
                ...("mode" in body ? { mode: (body.mode ?? null) as never } : {}),
                ...("goal" in body ? { goal: Array.isArray(body.goal) ? (body.goal as string[]) : [] } : {}),
              },
              actor,
              person,
            );
            idea = null;
            break;
          case "/api/plan/epic-horizon": {
            /**
             * The unified workflow lists a plain epic as a feature, and the person schedules it on a
             * horizon from its detail: `horizon` names one, or null takes it off. Off, no such route.
             */
            if (!unifiedWorkflowOn()) {
              json(res, 404, { error: "not found" });
              return;
            }
            if (!("horizon" in body)) throw new StapleError("validation", "Scheduling an epic needs horizon: a horizon's id or identifier, or null to take it off.");
            const { stayedOnMilestone, ...epic } = plan.scheduleEpic(ref, (body.horizon ?? null) as string | null, actor, { ...person, reportPlacements: true });
            // The whole plan with its plain epics, so the page's Roadmap keeps every feature it lists.
            json(res, 200, { plan: planAnswer(), idea: null, epic, stayedOnMilestone });
            return;
          }
          case "/api/plan/horizon-queue":
            // A horizon is a milestone: queueing it is the queue's own enqueue, held to the horizon's lifecycle.
            handle.store.queue().enqueue(ref, {}, actor);
            idea = null;
            break;
          default:
            json(res, 404, { error: "not found" });
            return;
        }
        json(res, 200, { plan: planAnswer(), idea: idea ? plan.detail(idea) : null, ...placements });
        return;
      }

      if (url.pathname === "/api/milestones") {
        const wanted = url.searchParams.get("ws") ?? undefined;
        const all = url.searchParams.get("all") === "1";
        // One selection policy for both the standing snapshots and the delivered rows.
        const unified = unifiedWorkflowOn();
        const selection = unified ? { all, horizons: "unified" as const } : { all };
        let index: ReturnType<typeof pageRelations> | undefined;
        let standing: Standing | undefined;
        const owners = (options.hub && !wanted ? allHandles() : [handleFor(wanted)])
          .filter((h) => h.store.getKinds().some((kind) => kind.id === MILESTONE_KIND));
        if (unified && owners.length) {
          // One index and one read of where the sources stand, for every milestone listed.
          const work = milestoneWork(owners.map(handle => handle.store));
          if (work.size) {
            const readers = milestoneReaders();
            index = pageRelations(owners[0]!.store, readers.openByPath, work, readers.borrowedHub);
            const snapshots = owners.flatMap(h => milestoneSnapshots(h.store, h.store.milestones().listedIds(selection)));
            standing = await readStanding(owners[0]!.store, milestoneStandingRequest(index, work, snapshots), readers).catch(() => undefined);
          }
        }
        const listed = (h: StoreHandle) => {
          const rows = h.store.milestones().list(selection);
          if (!unified || !rows.length) return rows;
          const facts = index ??= pageRelations(h.store, coordinationReaders(),
            milestoneWork(options.hub && !wanted ? allHandles().map(handle => handle.store) : [h.store]));
          return rows.map(row => milestonePage(h.store, row, facts, standing));
        };
        if (options.hub && !wanted) {
          // Every workspace, as /api/issues and /api/projects read them. One without the
          // milestone kind has no milestones: it contributes nothing rather than refusing the hub.
          const rows = owners.flatMap(h => listed(h).map(row => ({ ...row, workspace: h.slug })));
          json(res, 200, unified ? rows.sort(compareMilestones) : rows);
          return;
        }
        json(res, 200, listed(handleFor(wanted)));
        return;
      }

      if (url.pathname === "/api/milestone") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const ref = url.searchParams.get("ref") ?? "";
        const detail = await milestoneDetailRead(handle, ref);
        // Additive, and only when there are some: live overlaps among its members, for Worth
        // knowing, each with its `View run`. Absent otherwise, so the read stays the CLI's.
        const overlaps = milestoneOverlaps(handle, detail.milestone.id);
        json(res, 200, overlaps.length ? { ...detail, overlaps } : detail);
        return;
      }

      if (url.pathname === "/api/sources/detect") {
        const { detectSource } = await import("./source-detect.js");
        json(res, 200, await detectSource(handleFor(url.searchParams.get("ws") ?? undefined).store, url.searchParams));
        return;
      }

      if (url.pathname === "/api/source-repositories") {
        handleFor(url.searchParams.get("ws") ?? undefined).store.assertLabFlag("coordination");
        const { sourceRepositories } = await import("../core/source-repositories.js");
        json(res, 200, await sourceRepositories());
        return;
      }

      /**
       * `GET /api/sources/change?source=&from=&to=&for=&all=`: the narrowed change of one source
       * for the review dialog (DESIGN-SPEC §4.10), with every consumer's own coalesced base.
       * `for` repeats or is comma-separated; `all=1` draws the files outside what they watch too.
       * A repository not on this computer answers `state: "not_here"` with no files.
       */
      if (url.pathname === "/api/sources/change") {
        const { store } = handleFor(url.searchParams.get("ws") ?? undefined);
        store.assertLabFlag("coordination");
        const source = url.searchParams.get("source")?.trim();
        if (!source) throw new StapleError("validation", "Supply a source ticket.", { field: "source" });
        const forConsumers = url.searchParams.getAll("for").flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
        const all = url.searchParams.get("all");
        json(res, 200, await readSourceChange(store, {
          source,
          from: url.searchParams.get("from")?.trim() || undefined,
          to: url.searchParams.get("to")?.trim() || undefined,
          ...(forConsumers.length ? { forConsumers } : {}),
          includeAll: all === "1" || all === "true",
          openByPath: coordinationReaders(),
        }));
        return;
      }

      /**
       * `POST /api/sources/answer` (and `/api/sources/verify`, whose kind defaults to verify): Verify
       * at rN, File follow-up, Not affected, or a person's Withdraw. `expected` (or `to`) is the
       * revision the person reviewed; a source that moved since is refused. `expectedFrom` is the
       * base the change was measured from; a consumer no longer standing there is refused. `answers`
       * or `refs` answer several at once and report each one, a refusal included, with 200.
       */
      if (url.pathname === "/api/sources/verify" || url.pathname === "/api/sources/answer") {
        const body = await readBody(req);
        const { store } = handleFor(body.ws as string | undefined);
        const revisionRef = (value: unknown) => (value ?? undefined) as string | number | undefined;
        const expectedFrom = revisionRef(body.expectedFrom);
        const target = {
          source: body.source as string,
          expected: revisionRef(body.expected ?? body.to),
          ...(expectedFrom !== undefined ? { expectedFrom } : {}),
        };
        const actor = bodyActor(body);
        // The page is a person's: only a person may withdraw a verdict.
        const person = { via: "ui" };
        const answer = (item: Record<string, unknown>) => ({
          ...item, consumer: item?.consumer ?? item?.ref,
          kind: item?.kind ?? item?.verdict ?? (url.pathname === "/api/sources/verify" ? "verify" : undefined),
        }) as Answer;
        const result = await withRenumberAcknowledged(body.acknowledgeRenumber === true, async () => {
          if (body.answers !== undefined) {
            if (!Array.isArray(body.answers)) throw new StapleError("validation", "Supply a list of answers.");
            return bulkAnswerSource(store, { ...target, answers: body.answers.map(answer) }, actor, person);
          }
          if (body.refs !== undefined) {
            if (!Array.isArray(body.refs)) throw new StapleError("validation", "Supply a list of tickets.");
            return bulkAnswerSource(store, { ...target, answers: body.refs.map(consumer => answer({ ...body, consumer })) }, actor, person);
          }
          // Only the bulk path checks the base; one answer checked against it reads as one answer.
          if (expectedFrom !== undefined) {
            const { results } = await bulkAnswerSource(store, { ...target, answers: [answer(body)] }, actor, person);
            return singleAnswer(results[0]!);
          }
          return answerSource(store, { ...answer(body), ...target }, actor, person);
        });
        json(res, 200, result);
        return;
      }

      /**
       * `GET /api/flow-gates/check?ref=&blocks=`: the coordination gate blocks a flow can compose
       * (sources-current, verified-current, checkpoints-met), on a ticket or on every ticket a
       * milestone holds, with the revisions read first. `blocks` is comma-separated; all by default.
       */
      if (url.pathname === "/api/flow-gates/check") {
        const { store } = handleFor(url.searchParams.get("ws") ?? undefined);
        const ref = url.searchParams.get("ref")?.trim();
        if (!ref) throw new StapleError("validation", "Supply a ticket or milestone.", { field: "ref" });
        const named = (url.searchParams.get("blocks") ?? "").split(",").map((block) => block.trim()).filter(Boolean);
        const blocks = named.length ? named : [...COORDINATION_FLOW_GATE_BLOCKS];
        const checked = await checkCoordinationFlowGates(store, ref, blocks as typeof COORDINATION_FLOW_GATE_BLOCKS[number][], {
          openByPath: coordinationReaders(),
        });
        json(res, 200, { ref, ...checked });
        return;
      }

      /**
       * The flows of a workspace, through the service the CLI and MCP call (`core/flow-actions.ts`).
       * `GET /api/flows` lists them; the rest take `flow`, and `resolve` a ticket's `ref`.
       */
      const flowRead = FLOW_READS[url.pathname];
      if (flowRead) {
        const { ws, token: _, all, tickets, ...query } = Object.fromEntries(url.searchParams);
        json(res, 200, readFlows(handleFor(ws).store, { ...query, action: flowRead, ...(all === "1" ? { all: true } : {}), ...(tickets ? { tickets: tickets.split(",") } : {}) }));
        return;
      }

      /** `GET /api/flow/tests?flow=<id>`: the last tests of the flow's draft on this computer, each with the text it was of, the newest first. */
      if (url.pathname === "/api/flow/tests") {
        const { store } = handleFor(url.searchParams.get("ws") ?? undefined);
        json(res, 200, { tests: lastTests(store, url.searchParams.get("flow") ?? "") });
        return;
      }

      /** `GET /api/flow/editor?ws=&flow=`: what the editor judges a flow by and offers in this workspace (`core/flow-editor.ts`). */
      if (url.pathname === "/api/flow/editor") {
        json(res, 200, flowEditorContext(handleFor(url.searchParams.get("ws") ?? undefined).store, url.searchParams.get("flow") ?? undefined));
          return;
        }

      /** `GET /api/flow-settings?ws=`: what Settings → Flows offers, and who last changed each `flows.*` setting. */
      if (url.pathname === "/api/flow-settings") {
        json(res, 200, flowSettingChoices(handleFor(url.searchParams.get("ws") ?? undefined).store));
        return;
      }

      /**
       * `POST /api/flow/write { action, ws?, actor?, person?, … }`. `person: true` is the page saying
       * a person pressed the button: what agents follow is a person's, so publish, restore, adopt,
       * dismiss, scope, remove and move are refused without it, as on the CLI without `--person`.
       */
      if (url.pathname === "/api/flow/write") {
        const { ws, actor, person, acknowledgeRenumber, ...command } = await readBody(req);
        const { store } = handleFor(ws as string | undefined);
        const by = person === true ? { actor: personActor({ actor }), person: { via: "flows" } } : { actor: bodyActor({ actor }) };
        json(res, 200, withRenumberAcknowledged(acknowledgeRenumber === true, () => writeFlows(store, command, by)));
        return;
      }

      /**
       * `GET /api/flow/tickets?flow=&since=`: the tickets on a flow, each with who has to act
       * next. `since` adds the ones finished from then on (`core/flow-tickets.ts`).
       */
      if (url.pathname === "/api/flow/tickets") {
        const { store } = handleFor(url.searchParams.get("ws") ?? undefined);
        const since = url.searchParams.get("since") ?? undefined;
        if (since !== undefined && Number.isNaN(Date.parse(since))) throw new StapleError("validation", "since is a date and time.", { field: "since" });
        json(res, 200, { tickets: flowTickets(store, { flowId: url.searchParams.get("flow") || undefined, ...(since ? { finishedSince: new Date(since).toISOString() } : {}) }) });
        return;
      }

      /** `GET /api/flow/trail?ref=`: what happened to a ticket in its flow, and what comes next. `trail` is null on no flow. */
      if (url.pathname === "/api/flow/trail") {
        const { store } = handleFor(url.searchParams.get("ws") ?? undefined);
        const ref = url.searchParams.get("ref")?.trim() ?? "";
        json(res, 200, { trail: flowTrail(store, ref) ?? stapleTrail(store, ref) });
        return;
      }

      /** `GET /api/flows/waiting`: how many tickets wait on a person, by workspace and flow. The rail's mark. */
      if (url.pathname === "/api/flows/waiting") {
        const wanted = url.searchParams.get("ws") || undefined;
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        json(res, 200, { workspaces: targets.map(({ slug, store }) => ({ workspace: slug, flows: flowsWaiting(store) })) });
        return;
      }

      /**
       * What came of a stage, by whoever the body says decided it, a person as on every write of the
       * page: `POST /api/flow/record { ws?, ref, outcome, note?, allowRound?, stateVersion }`, and
       * `POST /api/flow/allow-round { ws?, ref, note? }`.
       */
      if (url.pathname === "/api/flow/record" || url.pathname === "/api/flow/allow-round") {
        const body = await readBody(req);
        const { store } = handleFor(body.ws as string | undefined);
        const by = stageRecorder(store, body);
        const ref = bodyText(body, "ref");
        const note = typeof body.note === "string" ? body.note : null;
        if (url.pathname === "/api/flow/allow-round") {
          json(res, 200, allowRound(store, ref, by, note));
          return;
        }
        if (typeof body.stateVersion !== "number") throw new StapleError("validation", "Say where you read the ticket: its stateVersion.", { field: "stateVersion" });
        const { issue, outcome } = await recordOutcome(store, ref, { outcome: bodyText(body, "outcome"), note, stateVersion: body.stateVersion, allowRound: body.allowRound === true }, by);
        if (store.isResolvedStatus(issue.status)) notifyHubResolvedSafe(store.slug, issue.identifier);
        json(res, 200, outcome);
        return;
      }

      /** `GET /api/retractable`: what a person may withdraw, and whether only a person may. */
      if (url.pathname === "/api/retractable") {
        json(res, 200, { actions: listRetractableActions() });
        return;
      }

      /**
       * `POST /api/retract { kind, input }`: withdraw a recorded action through the retraction
       * registry. The page is a person, so a person-only action is allowed here.
       */
      if (url.pathname === "/api/retract") {
        const body = await readBody(req);
        const { store } = handleFor(body.ws as string | undefined);
        if (typeof body.kind !== "string" || !body.kind.trim()) throw new StapleError("validation", "Name what to withdraw.", { field: "kind" });
        const result = await retractAction(store, body.kind.trim(), body.input, bodyActor(body), { via: "ui" });
        json(res, 200, result);
        return;
      }

      /**
       * Voiding (`core/void-store.ts`): the ticket detail's Void and Restore, each the page's person.
       * A preview answers what a void would take and every reason it is refused, and writes nothing.
       */
      if (url.pathname === "/api/void" || url.pathname === "/api/void/preview" || url.pathname === "/api/void/restore") {
        const body = await readBody(req);
        if (typeof body.ref !== "string" || !body.ref.trim()) throw new StapleError("validation", "Name the ticket.", { field: "ref" });
        const ref = body.ref;
        const voids = handleFor(body.ws as string | undefined).store.voids();
        const person = { person: { via: "ui" } };
        const result = withRenumberAcknowledged(body.acknowledgeRenumber === true, () => {
          if (url.pathname === "/api/void/preview") return voids.preview(ref);
          if (url.pathname === "/api/void/restore") return voids.restore(ref, personActor(body), person);
          if (typeof body.expect !== "string" || body.expect === "") {
            throw new StapleError("validation", "Preview it first, and confirm with the preview's fingerprint (expect).", { field: "expect" });
          }
          return voids.void(ref, { reason: typeof body.reason === "string" ? body.reason : "", expect: body.expect }, personActor(body), person);
        });
        json(res, 200, result);
        return;
      }

      /** Undoing a scaffold (`core/unscaffold.ts`): the epic's Undo scaffold, the page's person. The preview writes nothing. */
      if (url.pathname === "/api/unscaffold" || url.pathname === "/api/unscaffold/preview") {
        const body = await readBody(req);
        const ref = bodyText(body, "ref");
        const unscaffolds = handleFor(body.ws as string | undefined).store.unscaffolds();
        const result = withRenumberAcknowledged(body.acknowledgeRenumber === true, () => {
          if (url.pathname === "/api/unscaffold/preview") return unscaffolds.preview(ref);
          if (typeof body.expect !== "string" || body.expect === "") {
            throw new StapleError("validation", "Preview it first, and confirm with the preview's fingerprint (expect).", { field: "expect" });
          }
          return unscaffolds.unscaffold(ref, { reason: typeof body.reason === "string" ? body.reason : "", expect: body.expect }, personActor(body), { person: { via: "ui" } });
        });
        json(res, 200, result);
        return;
      }

      /**
       * Taking back everything one actor wrote in a time window (`core/actor-retraction.ts`), the page's
       * person. `targetActor` is whose work it is; `actor`, as on every write, is who takes it back.
       */
      if (url.pathname === "/api/retract-actor" || url.pathname === "/api/retract-actor/preview") {
        const body = await readBody(req);
        const window = {
          actor: bodyText(body, "targetActor"),
          since: bodyText(body, "since"),
          until: typeof body.until === "string" ? body.until : null,
          except: Array.isArray(body.except) ? body.except.filter((ref): ref is string => typeof ref === "string") : [],
        };
        const retractions = handleFor(body.ws as string | undefined).store.actorRetractions();
        const by = personActor(body);
        const result = withRenumberAcknowledged(body.acknowledgeRenumber === true, () => {
          if (url.pathname === "/api/retract-actor/preview") return retractions.preview(window, by);
          return retractions.retract(window, { reason: typeof body.reason === "string" ? body.reason : "", expect: typeof body.expect === "string" ? body.expect : null }, by, { person: { via: "ui" } });
        });
        json(res, 200, result);
        return;
      }

      if (url.pathname === "/api/source" || url.pathname === "/api/sources/bump") {
        const body = await readBody(req);
        if (typeof body.ref !== "string" || !body.ref.trim()) throw new StapleError("validation", "Supply a source ticket.");
        const { store } = handleFor(body.ws as string | undefined);
        const result = withRenumberAcknowledged(body.acknowledgeRenumber === true, () =>
          url.pathname === "/api/sources/bump" ? bumpSource(store, body.ref as string, body.message, bodyActor(body)) :
            editSource(store, body.ref as string, body.edit, bodyActor(body)));
        json(res, 200, result);
        return;
      }

      if (url.pathname.startsWith("/api/relations/")) {
        const action = url.pathname.slice("/api/relations/".length);
        // `scope` sets or clears the paths a contract or may-affect edge watches (null or [] clears).
        if (action !== "check" && action !== "set" && action !== "remove" && action !== "scope") {
          json(res, 404, { error: "not found" });
          return;
        }
        const body = await readBody(req);
        const { store } = handleFor(body.ws as string | undefined);
        const result = withRenumberAcknowledged(body.acknowledgeRenumber === true, () =>
          store.relation(action, body, bodyActor(body)),
        );
        json(res, 200, result);
        return;
      }

      if (url.pathname.startsWith("/api/milestone/")) {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const milestones = handle.store.milestones({ memberOrigins: unifiedWorkflowOn() });
        if (body.reference !== undefined && typeof body.reference !== "boolean") {
          throw new StapleError("validation", "reference must be true or false.");
        }
        const actor = bodyActor(body);
        const ref = body.ref as string;
        const position = {
          before: body.before as string | undefined,
          after: body.after as string | undefined,
          at: body.at as number | undefined,
        };
        const baseRevision = body.baseRevision as number | undefined;
        let payload: unknown;
        switch (url.pathname) {
          case "/api/milestone/create":
            payload = milestones.create(
              {
                title: body.title as string | undefined,
                description: body.description as string | null | undefined,
                acceptanceCriteria: body.acceptanceCriteria as string[] | undefined,
                targetDate: body.targetDate as string | null | undefined,
                startDate: body.startDate as string | null | undefined,
                fromEpic: body.fromEpic as string | null | undefined,
                preview: body.preview === true,
              },
              actor,
            );
            break;
          case "/api/milestone/update": {
            /**
             * A horizon's date is the person's, and the page is the person: on a horizon the due
             * date goes through the plan (its lifecycle and steering rules), the rest as for any
             * milestone.
             */
            const horizon = handle.store.isHorizon(handle.store.getIssue(ref).id);
            if (horizon) handle.store.plan().assertEnabled();
            const goal = { description: body.description as string | null | undefined, acceptanceCriteria: body.acceptanceCriteria as string[] | undefined };
            if (!horizon) {
              payload = milestones.update(
                ref,
                { targetDate: body.targetDate as string | null | undefined, startDate: body.startDate as string | null | undefined, ...goal },
                actor,
              );
              break;
            }
            // Everything is checked before anything is written: a horizon has one date.
            if (body.startDate !== undefined) {
              throw new StapleError("validation", `${handle.store.getIssue(ref).title} is a horizon, and a horizon has one date, its due date. Set targetDate instead; it takes no start date.`, {
                field: "startDate",
              });
            }
            payload = handle.store.journaled(() => {
              if (body.targetDate !== undefined) {
                handle.store.plan().updateHorizon(ref, { date: body.targetDate as string | null }, actor, { person: { via: "plan_view" } });
              }
              // A date alone is done; anything else (or nothing at all) is the milestone's own update.
              const dateOnly = body.targetDate !== undefined && goal.description === undefined && goal.acceptanceCriteria === undefined;
              return dateOnly ? milestones.get(ref) : milestones.update(ref, goal, actor);
            });
            break;
          }
          case "/api/milestone/checkpoint":
            payload = withRenumberAcknowledged(body.acknowledgeRenumber === true, () => milestones.editCheckpoint(ref, {
              action: body.action, ticket: body.ticket, checkpoint: body.checkpoint, from: body.from, repositoryId: body.repositoryId, baseRevision,
            }, actor));
            break;
          case "/api/milestone/criterion": {
            const snapshot = body.verdict === "met" && body.revisions === undefined && handle.store.labFlagState("coordination").effective
              ? await withRenumberAcknowledged(body.acknowledgeRenumber === true, () => checkpointRevisions(handle.store, ref, body.position as number))
              : undefined;
            payload = withRenumberAcknowledged(body.acknowledgeRenumber === true, () => milestones.markCriterion(
              ref,
              body.position as number,
              {
                criterionId: (body.criterionId as string | undefined) ?? snapshot?.criterionId,
                revisions: snapshot?.revisions ?? (body.revisions as RevisionSnapshot[] | undefined),
                verdict: body.verdict as CriterionVerdict,
                evidence: (body.evidence as string[] | undefined) ?? [],
                note: (body.note as string | undefined) ?? null,
                followUp: (body.followUp as { title: string; description?: string | null } | undefined) ?? null,
                run: (body.run as string | undefined) ?? null,
              },
              actor,
            ));
            break;
          }
          case "/api/milestone/add":
            if (body.picks !== undefined) {
              payload = withRenumberAcknowledged(body.acknowledgeRenumber === true, () =>
                milestones.addReferences(body.milestone as string, body.picks, baseRevision, actor));
              break;
            }
            payload = withRenumberAcknowledged(body.acknowledgeRenumber === true, () => milestones.addMember(
              body.milestone as string,
              ref,
              { ...position, reference: body.reference === true, baseRevision, note: (body.note as string | undefined) ?? null },
              actor,
            ));
            break;
          case "/api/milestone/remove":
            payload = withRenumberAcknowledged(body.acknowledgeRenumber === true, () =>
              milestones.removeMember(body.milestone as string, ref, { reference: body.reference === true, baseRevision }, actor),
            );
            break;
          case "/api/milestone/move":
            payload = milestones.moveMember(ref, { ...position, to: body.to as string | undefined, baseRevision }, actor);
            break;
          case "/api/milestone/reorder":
            payload = milestones.reorderMembers(
              body.milestone as string,
              stringList(body.order) ?? [],
              { baseRevision },
              actor,
            );
            break;
          default:
            json(res, 404, { error: "not found" });
            return;
        }
        json(res, 200, payload);
        return;
      }

      /**
       * Projects — migration 009, design/web-ui.md "Projects". One read and a POST
       * family, the milestone routes' shape.
       *
       * The read answers `{ workspace, project }` rows rather than bare projects,
       * and in hub mode with no `ws` it answers for EVERY workspace at once — the
       * same bargain `/api/issues` makes, and for the same reason: the rail lists
       * projects across workspaces when the page is on "all workspaces", and two
       * projects called `docs` in two workspaces have to be tellable apart.
       *
       * `assign` answers the refreshed `/api/issue` payload, as the gate routes
       * do, so the detail panel redraws from one consistent read.
       */
      if (url.pathname === "/api/projects") {
        const wanted = url.searchParams.get("ws") ?? undefined;
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        json(
          res,
          200,
          targets.flatMap((h) => h.store.projects().list().map((project) => ({ workspace: h.slug, project }))),
        );
        return;
      }

      if (url.pathname.startsWith("/api/project/")) {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const projects = handle.store.projects();
        const actor = bodyActor(body);
        /**
         * A missing or non-string `ref` is a validation refusal in the same envelope
         * every other refusal uses — not a TypeError three frames down that arrives as
         * a 500 with a stack trace for a message.
         */
        const requireRef = (): string => {
          if (typeof body.ref !== "string" || body.ref.trim() === "") {
            throw new StapleError("validation", "ref is required: a project id or slug, or an issue identifier", {
              field: "ref",
            });
          }
          return body.ref;
        };
        const fields = {
          name: body.name as string | null | undefined,
          kind: body.kind as ProjectKind | null | undefined,
          sourceKind: body.sourceKind as ProjectSourceKind | null | undefined,
          source: body.source as string | null | undefined,
        };
        switch (url.pathname) {
          case "/api/project/create":
            json(res, 200, { workspace: handle.slug, project: projects.create(fields, actor) });
            return;
          case "/api/project/update":
            json(res, 200, { workspace: handle.slug, project: projects.update(requireRef(), fields, actor) });
            return;
          case "/api/project/delete": {
            const removal = projects.remove(requireRef(), actor);
            json(res, 200, { workspace: handle.slug, ...removal });
            return;
          }
          case "/api/project/assign": {
            const ref = requireRef();
            // `project` must be SAID: a string files the issue, null takes it out. An
            // absent key is refused rather than read as "take it out" — a body that
            // forgot the field must not unfile a task by accident.
            if (!("project" in body) || (body.project !== null && typeof body.project !== "string")) {
              throw new StapleError("validation", "project must be a project id or slug, or null to unfile", {
                field: "project",
              });
            }
            projects.assign(ref, body.project as string | null, actor);
            json(res, 200, issueDetail(handle, ref));
            return;
          }
          default:
            json(res, 404, { error: "not found" });
            return;
        }
      }

      /**
       * The pickup queue — R2c (STA-168), design/queue.md "Operations, by surface".
       * Two reads and a POST family, the milestone routes' shape: every answer is
       * the ONE `{revision, entries, effective}` view the CLI prints under
       * `--json` and the MCP tools return, so the queue editor (R2d) redraws from
       * a write result exactly as it does from a read. Every mutation goes
       * through `QueueStore.mutate`, the same method the other two surfaces call.
       */
      if (url.pathname === "/api/queue") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const cacheKey = cacheKeyFor(url);
        const version = readCacheVersion([handle], { includeHub: true, includeMembers: url.searchParams.get("pickup") === "1" });
        if (await tryServeCached(req, res, cacheKey, version)) return;
        if (await yieldIfBusy(req, res)) return;
        const payload = queueListing(handle, url.searchParams);
        markHeavyRead();
        await sendCachedJson(req, res, cacheKey, version, payload);
        return;
      }

      /**
       * EVERY WORKSPACE'S PLAN, one section each — the Queue page on All workspaces.
       * The /api/attention shape: in hub mode with no `ws` every available workspace,
       * otherwise the one; a workspace that cannot be read is named in `failed` and
       * costs the others nothing. Nothing is merged: each section is that workspace's
       * own `/api/queue` answer, with its own revision, so every write stays per
       * workspace and carries its own base.
       *
       * `summary=1` answers each plan in numbers instead, with the next pick (`core/queue-summary.ts`):
       * what the navigation says about the queue, counted by the page's own rule.
       */
      if (url.pathname === "/api/queues") {
        const wanted = url.searchParams.get("ws") ?? undefined;
        const targets = options.hub && !wanted ? allHandles() : [handleFor(wanted)];
        const isSummary = url.searchParams.get("summary") === "1";
        const cacheKey = cacheKeyFor(url);
        const version = readCacheVersion(targets, { includeHub: true, includeMembers: url.searchParams.get("pickup") === "1" });
        if (await tryServeCached(req, res, cacheKey, version, isSummary)) return;
        if (await yieldIfBusy(req, res)) return;
        const read = isSummary ? queueNumbers : queueSection;
        const workspaces: Array<ReturnType<typeof read>> = [];
        const failed: Array<{ workspace: string; message: string }> = [];
        for (let idx = 0; idx < targets.length; idx++) {
          if (idx > 0) {
            await yieldForIoPoll();
            if (isRequestAborted(req, res)) return;
          }
          const handle = targets[idx]!;
          try {
            workspaces.push(read(handle, url.searchParams));
          } catch (error) {
            failed.push({ workspace: handle.slug, message: error instanceof Error ? error.message : String(error) });
          }
          markHeavyRead();
        }
        if (failed.length === 0) {
          await sendCachedJson(req, res, cacheKey, version, { workspaces, failed });
        } else {
          json(res, 200, { workspaces, failed });
        }
        return;
      }

      if (url.pathname === "/api/queue/next") {
        const handle = handleFor(url.searchParams.get("ws") ?? undefined);
        const { revision, scope, next, skipped, nextOnFlow } = handle.store.queue().effectiveQueue({
          actor: queryActor(url.searchParams.get("actor")),
          scope: url.searchParams.get("scope") ?? undefined,
          // The member rule, as `queue next` applies it; `anyAssignee=1` turns it off.
          pickup: url.searchParams.get("anyAssignee") === "1" ? null : handle.store.members(),
        });
        // What `next` is worked under, as MCP next_task and `queue next --json` answer it, and
        // with planning on the plan steps of the horizons it concerns.
        const instructions = next ? handle.store.instructions(next.issueId) : [];
        const steps = handle.store.queue().pickupSteps(scope, next?.issueId ?? null);
        const stage = nextOnFlow ? stageBlock(handle.store, next!.issueId) : null;
        json(res, 200, scope ? { revision, scope, next, skipped, instructions, ...stage, ...steps } : { revision, next, skipped, instructions, ...stage, ...steps });
        return;
      }

      if (QUEUE_WRITE_PATHS.has(url.pathname)) {
        const body = await readBody(req);
        const handle = handleFor((body.ws as string) ?? undefined);
        const verb = QUEUE_VERBS[url.pathname]!;
        json(res, 200, {
          ...withOrigins(handle.store, handle.store.queue().mutate(
            verb,
            {
              ref: body.ref as string | undefined,
              order: stringList(body.order) ?? undefined,
              before: body.before as string | undefined,
              after: body.after as string | undefined,
              at: body.at as number | undefined,
              baseRevision: body.baseRevision as number | undefined,
              note: (body.note as string | undefined) ?? null,
              overrideReason: optionalOverrideReason(body.overrideReason),
              all: body.all === true,
              // The answer is drawn by the page that sent the write, so it is read the way
              // that page reads (`pickup=1` on its GET): with the member rung when asked.
              pickup: body.pickup === true ? handle.store.members() : null,
            },
            bodyActor(body),
          )),
          policy: queuePolicyOf(handle),
          followUps: handle.store.getSetting("queue.followUps"),
        });
        return;
      }

      json(res, 404, { error: "not found" });
    } catch (error) {
      const envelope = errorEnvelope(error);
      if (error instanceof StapleError) {
        const status = error.code === "not_found" ? 404 : error.code === "payload_too_large" ? 413 : 409;
        json(res, status, {
          error: envelope.message,
          message: envelope.message,
          code: envelope.code,
          detail: envelope.detail,
          retryable: envelope.retryable,
        }, status === 413 ? { connection: "close" } : {});
      } else {
        json(res, 500, {
          error: envelope.message,
          message: envelope.message,
          code: envelope.code,
          retryable: envelope.retryable,
        });
      }
    }
  });

  /**
   * The workspace name for the startup banner — and the one place a resolution
   * failure used to kill the process.
   *
   * A1 filed this as a pre-existing bug against A6 (the ticket that owns the UI
   * lifecycle): `handleFor()` was called directly inside the `server.listen`
   * callback, which runs on a tick with no enclosing try/catch. A `StapleError`
   * from workspace resolution therefore escaped as an uncaught exception and
   * took the whole process down — after the socket was already bound, so the
   * failure looked like a crash rather than like "there is no workspace here".
   * A5 then gave it a second trigger: resolution can now also throw `conflict`
   * when a directory holds two canonical databases.
   *
   * Catching here is the right layer, not merely the convenient one. This
   * server's contract is that resolution happens per request and a failure is
   * answered with an error envelope on that request (that is what the surviving
   * `/api/*` handlers do); the banner is decoration over the same lazily-opened
   * handle. Refusing to START because the banner cannot be written would be a
   * different, worse contract.
   *
   * The command layer is where "there is no workspace here" becomes a non-zero
   * exit: `staple open` resolves before it ever calls this function, so an
   * unresolvable directory exits 3 (or 4) without binding a socket at all. What
   * is left here is the in-process caller — a test, or an embedder — for whom a
   * live server answering 404s is the useful behaviour.
   *
   * On the success path the returned string is byte-identical to the old
   * expression, so every pinned startup line is unchanged.
   */
  function describeMode(): string {
    if (options.hub) return "all workspaces";
    // Naming the workspace opens it.
    if (options.afterUpdate) return "one workspace";
    try {
      return `workspace "${handleFor().slug}"`;
    } catch (error) {
      const envelope = errorEnvelope(error);
      return `unresolved workspace (${envelope.code}: ${envelope.message.split("\n")[0]})`;
    }
  }

  server.keepAliveTimeout = KEEP_ALIVE_MS;
  server.headersTimeout = KEEP_ALIVE_MS + 1_000;
  server.requestTimeout = REQUEST_TIMEOUT_MS;

  let stopFleetSync: (() => void) | undefined;
  let stopUpdateChecks: (() => void) | undefined;
  const budgetCollectIntervalMs = options.budgetCollectIntervalMs ?? 5 * 60 * 1000;
  let budgetTimer: ReturnType<typeof setInterval> | undefined;
  let budgetCollectInFlight = false;
  async function collectConfiguredBudget() {
    if (budgetCollectInFlight) return;
    budgetCollectInFlight = true;
    try {
      const home = stapleHome();
      const { telemetry } = readConfig(home).config;
      if (!telemetry.budgetCapture) return;
      const native = existsSync(join(claudeConfigDir(), "projects")) || existsSync(join(codexHome(), "sessions")) ||
        existsSync(join(codexHome(), "archived_sessions"));
      if (!native && !telemetry.bindings.some(isKnownBinding) && !proxySourcesOf(telemetry).some((hub) => hub.enabled && hasProxyKey(home, hub.id))) return;
      await collectBudgetNow({ manual: false }, { home, attemptLinker: attemptLinkerFor(home) });
    } catch {
      // Pollers record their own errors. A broken config can be repaired before the next tick.
    } finally {
      budgetCollectInFlight = false;
    }
  }
  let backgroundWait: NodeJS.Timeout | undefined;
  /** Set until the background work has started or the server has closed. */
  let startBackground: (() => void) | null = () => {
    startBackground = null;
    clearTimeout(backgroundWait);
    /**
     * S10: the startup and long-running-session triggers, both of them, here.
     *
     * On `listening` rather than at construction, because a server that failed to
     * bind is not a session and must not have started one. Both calls are silent
     * on a machine that has not consented — `startup` returns after one
     * `existsSync` on a fresh install — and the interval is `unref`'d, so a
     * process that has finished its work is never held open by its own heartbeat.
     */
    autoSync.startup();
    autoSync.startSession();
    stopFleetSync = startFleetSyncLoop(stapleHome(), build);
    const localUpdates = startLocalAutoUpdates(stapleHome(), build, { detached: true });
    const stopChecks = startUpdateChecks(stapleHome(), build, localUpdates.tick);
    stopUpdateChecks = () => { stopChecks(); localUpdates.stop(); };
    incoming.refresh.start(incoming.preferences().minutes);
    // No startup collection, even with an enabled hub.
    if (budgetCollectIntervalMs > 0) budgetTimer = setInterval(collectConfiguredBudget, budgetCollectIntervalMs).unref();
  };
  server.listen(options.port, "127.0.0.1", () => {
    if (options.afterUpdate) backgroundWait = setTimeout(() => startBackground?.(), AFTER_UPDATE_WAIT_MS).unref();
    else startBackground?.();
    const mode = describeMode();
    // The token rides in the URL because that URL is the only way into the page.
    const path = options.hub && options.landing ? options.landing : "/";
    console.log(`staple ui — ${mode} at http://localhost:${boundPort()}${path}`);
    console.log(`  (browser on this machine needs no token; API callers use ~/.staple/ui-token or ?token=${token.slice(0, 8)}…)`);
  });

  return {
    token,
    server,
    restartAnnounced: () => restartAnnounced,
    close() {
      closed = true;
      cancelRestart?.();
      startBackground = null;
      clearTimeout(backgroundWait);
      /**
       * S10: FIRST, before the stores are closed.
       *
       * A run in flight holds `handle.store.db` and will keep applying pulled
       * pages to it. Closing the handle underneath it would turn a routine
       * shutdown into a write against a closed database, and the abort has to
       * land before that can happen. It also stops the session interval, without
       * which a `close()` would leave a timer firing at a resolver whose stores
       * are gone.
       */
      stopFleetSync?.();
      stopUpdateChecks?.();
      clearInterval(budgetTimer);
      incoming.refresh.close();
      void disposeProviderPool();
      autoSync.stop();
      server.closeAllConnections();
      server.close();
      // Outstanding connect consents die with the process that showed them. A
      // ticket is a record that somebody was looking at a preview a moment ago,
      // not a stored permission; see `core/cloud/consent.ts`.
      consents.clear();
      planConsents.clear();
      workspaceRoutes.close();
      for (const handle of stores.values()) {
        try {
          handle.store.db.close();
        } catch {
          /* already closed */
        }
      }
      stores.clear();
      for (const store of integrationStores.values()) {
        try {
          store.db.close();
        } catch {
          /* already closed */
        }
      }
      integrationStores.clear();
      closePollHub();
      if (cachedHub) {
        try {
          cachedHub.close();
        } catch {
          /* already closed */
        }
        cachedHub = null;
      }
      cachedHubEntries = null;
      fpCache.clear();
      clearResponseCache();
      staticAssetCache.clear();
      if (heavyReadResetTimer !== null) {
        clearTimeout(heavyReadResetTimer);
        heavyReadResetTimer = null;
      }
      doorHungCache = null;
    },
  };
}
