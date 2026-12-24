/**
 * The browser app's wire types, proven equal to core's at compile time.
 *
 * ## The gap this closes
 *
 * `src/ui/app/src/lib/types.ts` is a HAND-KEPT MIRROR of `src/core/types.ts`,
 * and it says so at the top: the app builds under a DOM tsconfig with
 * `moduleResolution: bundler`, and `src/core` is Node-only (`node:crypto`,
 * `node:sqlite`), so importing core into the browser build would drag Node types
 * into it.
 *
 * The reasoning is sound and the consequence was not: **nothing verified the
 * mirror.** `npm run typecheck` compiles the two sides as two separate programs
 * that never meet. `test/ui-agent-context.test.ts` compares HTTP payloads to MCP
 * payloads at runtime and passes happily with a stale UI type, because the UI
 * type never participates in a response. So a field added to core reached the
 * wire, reached the page, and the page's own type simply did not know about it —
 * with no failing test anywhere to say so. That is exactly what happened to
 * STA-75's `scope`: the only reason it was caught is that somebody went looking.
 *
 * ## Why a test file is the right place
 *
 * `tsconfig.json` excludes `src/ui/app` from the Node program, but `exclude`
 * only prunes the entry globs — a file *imported* by an included file is still
 * pulled in and checked. `test/**` is included, so this file is the one place in
 * the repository where both type worlds are legally in scope at once. Nothing is
 * imported at runtime beyond the types themselves, so this costs the app bundle
 * nothing and the browser tsconfig stays exactly as it was.
 *
 * ## Scope
 *
 * Deliberately NOT every type in the mirror. Pinning all ~40 would be a day's
 * work and would fail constantly on fields the page genuinely does not care
 * about. These are the types where a silent divergence has a real cost: the
 * claim contract, whose whole purpose is to stop a surface implying an
 * exclusivity it does not have, and the cloud report, which four surfaces are
 * now required to render from one definition. Extend it when a type joins that
 * category, not as a matter of routine.
 */
import { describe, expect, it } from "vitest";
import type { ClaimActivity, ClaimLease, ClaimScope, TimingQuality } from "../src/core/types.js";
import type { TimingQualityReport } from "../src/core/telemetry/cohort.js";
import type { CalibrationReport } from "../src/core/telemetry/calibration.js";
import type { ForecastReport } from "../src/core/telemetry/forecast-report.js";
import type { ScopeProgress } from "../src/core/queue-store.js";
import type { RunReferences } from "../src/core/run-references.js";
import { RUN_STOP_REASONS, RUN_WAIT_REASONS, type RunStatus } from "../src/core/run-store.js";
import {
  RUN_STOP_REASONS as UI_RUN_STOP_REASONS,
  RUN_WAIT_REASONS as UI_RUN_WAIT_REASONS,
  CRITERION_VERDICTS as UI_CRITERION_VERDICTS,
  PACE_VERDICTS as UI_PACE_VERDICTS,
  type MilestoneGoal as UiMilestoneGoal,
  type RunEntry as UiRunEntry,
} from "../src/ui/app/src/lib/types.js";
import { CRITERION_VERDICTS, PACE_VERDICTS } from "../src/core/milestone-goal.js";
import type { MilestoneGoal } from "../src/core/milestone-store.js";
import type { LabsReport } from "../src/core/labs-report.js";
import type { LabsReport as UiLabsReport } from "../src/ui/app/src/lib/types.js";
import type { WorkspaceInventoryRow } from "../src/ui/workspace-routes.js";
import type { PlainEpicFeature, PlainEpicState, StartedFeature, StartedFeatures } from "../src/core/plan-store.js";
import type {
  PlainEpicFeatureData as UiPlainEpicFeatureData,
  PlainEpicState as UiPlainEpicState,
  StartedFeatureData as UiStartedFeatureData,
  StartedFeaturesData as UiStartedFeaturesData,
} from "../src/ui/app/src/lib/plan-types.js";
import type { WorkspaceInventoryRow as UiWorkspaceInventoryRow } from "../src/ui/app/src/lib/types.js";
import type { FolderListing } from "../src/core/folder-list.js";
import { WORKSPACE_CLASSIFICATIONS, type WorkspaceVerdict } from "../src/onboarding/workspace-inspect.js";
import type { DiscoverJobView } from "../src/onboarding/discover-jobs.js";
import {
  WORKSPACE_CLASSIFICATIONS as UI_WORKSPACE_CLASSIFICATIONS,
  type DiscoverJobView as UiDiscoverJobView,
  type FolderListing as UiFolderListing,
  type WorkspaceVerdict as UiWorkspaceVerdict,
} from "../src/ui/app/src/lib/types.js";
import type { CalibrationReport as UiCalibrationReport, ForecastReport as UiForecastReport } from "../src/ui/app/src/lib/types.js";
import type { TimingQuality as UiTimingQuality, TimingQualityReport as UiTimingQualityReport } from "../src/ui/app/src/lib/types.js";
import type { CloudSurfaceReport } from "../src/core/cloud/surface.js";
import type { Answer, answerSource } from "../src/core/coordination/verify.js";
import { COORDINATION_FLOW_GATE_BLOCKS, type CoordinationFlowGateBlock, type checkCoordinationFlowGates } from "../src/core/coordination/flow-gates.js";
import {
  FLOW_GATE_BLOCKS as UI_FLOW_GATE_BLOCKS,
  type FlowGateBlock as UiFlowGateBlock,
  type FlowGateCheckResponse as UiFlowGateCheckResponse,
  type SourceAnswerKind as UiSourceAnswerKind,
  type SourceAnswerResult as UiSourceAnswerResult,
  type SourceAnswerRow as UiSourceAnswerRow,
} from "../src/ui/app/src/lib/types.js";
import type { HubCloudReport, HubWorkspaceOutcome } from "../src/core/cloud/hub-surface.js";
import type { HubConnectPreview } from "../src/core/cloud/hub-preview.js";
import type { ConnectPreview } from "../src/core/cloud/preview.js";
import type { RemoteBackup, RemoteDevice } from "../src/core/cloud/client.js";
import type { AdoptionReport } from "../src/core/cloud/hub-registry.js";
import type { HubRestoreReport, PublishReport } from "../src/core/cloud/hub-registry-service.js";
import type {
  AdoptionReport as UiAdoptionReport,
  HubRestoreReport as UiHubRestoreReport,
  PublishReport as UiPublishReport,
  RemoteBackup as UiRemoteBackup,
} from "../src/ui/app/src/lib/types.js";
import type {
  ClaimActivity as UiClaimActivity,
  ClaimLease as UiClaimLease,
  ClaimScope as UiClaimScope,
  CloudSurfaceReport as UiCloudSurfaceReport,
  ConnectPreview as UiConnectPreview,
  HubCloudReport as UiHubCloudReport,
  HubConnectPreview as UiHubConnectPreview,
  HubWorkspaceOutcome as UiHubWorkspaceOutcome,
  RemoteDevice as UiRemoteDevice,
} from "../src/ui/app/src/lib/types.js";

/**
 * The same exact-equality check `src/mcp.ts` uses for its zod shapes.
 *
 * Bidirectional and modifier-sensitive: a field on one side and not the other
 * fails, a widened union fails, and an optional-vs-required difference fails.
 * Assignability alone would not — a UI type missing `scope` is still assignable
 * FROM a core type that has it, which is precisely how this drifted unnoticed.
 */
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
  ? true
  : false;
type Expect<T extends true> = T;

type _ClaimScopeMatches = Expect<Equals<ClaimScope, UiClaimScope>>;
type _ClaimLeaseMatches = Expect<Equals<ClaimLease, UiClaimLease>>;
type _ClaimActivityMatches = Expect<Equals<ClaimActivity, UiClaimActivity>>;
type _CloudReportMatches = Expect<Equals<CloudSurfaceReport, UiCloudSurfaceReport>>;
/**
 * S13 (STA-258): the two types the cloud SECTION renders, now that the page can
 * mutate cloud state and not merely read it.
 *
 * `ConnectPreview` earns its place by the file's own rule — "the types where a
 * silent divergence has a real cost" — more clearly than anything already here.
 * The preview IS the consent mechanism: *"showing the endpoint and repository
 * identity before any remote call is the consent mechanism, not a courtesy."* A
 * field dropped from the mirror is not a stale type, it is a disclosure that
 * stopped being made — `credentialFallbackReason` is the sentence explaining that
 * the secret is about to land in a file because the keychain would not open, and
 * a consent screen that silently stopped saying so is the failure this whole lane
 * is built to prevent.
 *
 * `RemoteDevice` because revoke acts on a row of it, and a mirror that had drifted
 * on `self` would put the "this is the machine you are using" warning on the wrong
 * row.
 */
type _ConnectPreviewMatches = Expect<Equals<ConnectPreview, UiConnectPreview>>;
type _RemoteDeviceMatches = Expect<Equals<RemoteDevice, UiRemoteDevice>>;

/**
 * S16 (STA-275): the hub-wide list, which the settings section renders as a
 * table of every registered workspace.
 *
 * It earns its place by the file's own rule twice over, and the second reason is
 * the load-bearing one.
 *
 * `state` here is a deliberate SUBSET of `CloudSurfaceReport["state"]` —
 * `offline` and `revoked` are absent because the route that produces this makes
 * no authenticated round trip and therefore cannot establish them. A mirror that
 * drifted wider would let the page write a branch for a state the server can
 * never send, and the natural next step from an unreachable branch is somebody
 * "fixing" it by making the route probe.
 *
 * `credentialPresent` is `boolean | null` here against `boolean` on the
 * single-workspace report, and the null means NOT ASKED. A mirror that narrowed
 * it to `boolean` would make `null` read as falsy, and the page would render
 * "no credential" for every workspace on a surface that deliberately never
 * looked — which is the difference between "your credential is gone" and "we did
 * not check".
 */
type _HubCloudReportMatches = Expect<Equals<HubCloudReport, UiHubCloudReport>>;

/**
 * S19 (STA-280): what one row's control just did.
 *
 * It earns its place by this file's rule — the page renders it and BRANCHES on
 * it — and the branch is the reason. `status` is a closed three-value union and
 * the panel draws a different mark for each, including for `failed`, which is
 * the interesting one: `syncAllWorkspaces` reports a failed workspace as a ROW
 * rather than by throwing, so a `failed` outcome arrives on a 200 and the page
 * must render it as an outcome and not as a success. A mirror that widened
 * `status` to `string` would let that branch fall through silently, and a page
 * that silently renders a failure as nothing is worse than one that crashes.
 *
 * `action` is likewise closed. Six verbs, and the page keys its per-row label
 * off them; a seventh added on the server and not here would render blank.
 */
type _HubWorkspaceOutcomeMatches = Expect<Equals<HubWorkspaceOutcome, UiHubWorkspaceOutcome>>;

/**
 * S18 (STA-279): what connecting EVERY registered workspace would do, before
 * anything has been sent.
 *
 * It earns its place by this file's rule more clearly than anything here except
 * `ConnectPreview`, and for the same reason multiplied by the size of the
 * registry. **This type IS the consent mechanism for a fan-out.** The page
 * renders one row per `entries[]` member — `preview` for the endpoint,
 * repository id and credential store that row's secret is about to go into, and
 * `reason` for why a row will be skipped instead — and the server mints one
 * consent ticket per actionable row so that the confirm is over the enumeration
 * rather than over a count.
 *
 * A field dropped from the mirror here is not a stale type. It is a disclosure
 * that stopped being made about somebody's whole machine, on a screen that then
 * still asks for agreement — which is precisely the shape this feature was twice
 * refused on rather than shipped as a button *"asking for less than the CLI
 * preview does"*.
 *
 * `entries[].preview` is `ConnectPreview | null`, and the null carries meaning:
 * a row nothing will happen to has no preview, because a placeholder would
 * describe an action that is not going to be taken. A mirror that narrowed it to
 * `ConnectPreview` would make the skipped rows unrenderable and invite somebody
 * to drop them from the screen — and the skipped rows are the answer to the
 * question a reader asks immediately ("why is my other repository not in this
 * list?").
 *
 * `autoAfterConnect` is the literal `false` on both sides, deliberately, so the
 * JSON a script reads carries the same promise the human screen prints.
 */
type _HubConnectPreviewMatches = Expect<Equals<HubConnectPreview, UiHubConnectPreview>>;

/**
 * STA-289: the hub registry leg on the page. Four types, each a thing a person agrees
 * to or decides from, which is this file's rule.
 *
 * `AdoptionReport` is the adopt preview, and an apply is agreed to over it: one
 * decision per incoming workspace and one per link. A mirror that dropped
 * `crossLinkDecisions` would be a consent screen that stopped listing the links it
 * removes. `HubRestoreReport` carries that preview for a restore, plus the undo id.
 * `RemoteBackup` is what a restore is confirmed over — its id, epoch and entity
 * count travel back and the server compares them with its own list. And
 * `PublishReport` changed shape in STA-287 while this was being built (no refusal,
 * `unadopted` instead, `renamed` reworded): pinned, the next such change fails here
 * rather than rendering a blank group.
 */
type _AdoptionReportMatches = Expect<Equals<AdoptionReport, UiAdoptionReport>>;
type _HubRestoreReportMatches = Expect<Equals<HubRestoreReport, UiHubRestoreReport>>;
type _RemoteBackupMatches = Expect<Equals<RemoteBackup, UiRemoteBackup>>;
type _PublishReportMatches = Expect<Equals<PublishReport, UiPublishReport>>;

/**
 * Timing quality: the one state per record the Analytics tab prints, and the cohort report it
 * reads beneath a parent. A mirror that drifted here would let the page name a state the server
 * never sends, or drop the reasons that say why a figure is not exact.
 */
type _TimingQualityMatches = Expect<Equals<TimingQuality, UiTimingQuality>>;
type _TimingQualityReportMatches = Expect<Equals<TimingQualityReport, UiTimingQualityReport>>;
/**
 * The calibration report and the forecast report the Analytics pages render. The forecast's
 * `method` is the rules as prose constants, which the page never reads: it is typed loosely in
 * the mirror and left out of the check; every other field, the completion and budget blocks
 * whole, must match exactly.
 */
type _CalibrationReportMatches = Expect<Equals<CalibrationReport, UiCalibrationReport>>;
type _ForecastReportMatches = Expect<Equals<Omit<ForecastReport, "method">, Omit<UiForecastReport, "method">>>;

/**
 * Autopilot runs: what `/api/runs` answers per run and every run verb answers, which is
 * `run status --json` plus the workspace. The page BRANCHES on the state, the decision and
 * the stop reason (the banner, the Stop button, the plain words for why a run ended), and
 * those codes are a public contract that is never renamed; a mirror that drifted would put
 * a reason on screen the server can never send, or miss one it does.
 */
type _RunEntryMatches = Expect<Equals<RunStatus, Omit<UiRunEntry, "workspace" | "title" | "issues" | "scopeProgress" | "agentSession" | "overlapPolicy">>>;
type _HookSessionMatches = Expect<Equals<ReturnType<typeof import("../src/core/hook-pairing.js").taskSession>, UiRunEntry["agentSession"]>>;
type _ScopeProgressMatches = Expect<Equals<ScopeProgress | null, UiRunEntry["scopeProgress"]>>;
/** The run's name and the issues it names (core/run-references.ts), which the page draws as ticket chips. */
type _RunReferencesMatch = Expect<Equals<RunReferences, Pick<UiRunEntry, "title" | "issues">>>;

/**
 * A milestone's goal check: what the milestone's detail renders criterion by criterion (the
 * verdict, the evidence, why it is unknown) and the pace against its target. The page
 * branches on the verdicts; a mirror that drifted would draw a criterion met the check never
 * said was, or drop the reason one is unknown.
 */
type _MilestoneGoalMatches = Expect<Equals<MilestoneGoal, UiMilestoneGoal>>;

/**
 * The Labs report Settings → Labs renders: each experiment's state, lock, pause, provenance and
 * open conflict, and each workspace's members for the shared-change confirmation. A mirror that
 * drifted would draw a switch that is not locked as pressable, or a confirmation that stopped
 * naming who a change reaches.
 */
type _LabsReportMatches = Expect<Equals<LabsReport, UiLabsReport>>;

/**
 * A row of `GET /api/hub/workspaces`, which the Workspaces page draws: where a workspace lives,
 * its state here, its sync and its counts. A mirror that drifted would put a missing workspace
 * under "On this computer", or a path in a row that has none.
 */
type _WorkspaceInventoryRowMatches = Expect<Equals<WorkspaceInventoryRow, UiWorkspaceInventoryRow>>;

/**
 * What the Add workspace dialog reads: a folder listing of the computer that runs Staple, the
 * verdict for a folder (the preview, and what the consent is bound to) and a Find in a folder
 * job. A drifted verdict would word one folder as another, or show a verb the add refuses.
 */
type _FolderListingMatches = Expect<Equals<FolderListing, UiFolderListing>>;
type _WorkspaceVerdictMatches = Expect<Equals<WorkspaceVerdict, UiWorkspaceVerdict>>;
type _DiscoverJobViewMatches = Expect<Equals<DiscoverJobView, UiDiscoverJobView>>;

/**
 * The unified workflow's feature reads on `/api/plan`: a plain epic as a feature, and a started
 * feature as the rail lists it, with the rail's read around it. The Features page and the rail both render from them, and a field
 * dropped from the mirror is a plain epic's state or a rail percent the page silently stops showing.
 */
type _PlainEpicFeatureMatches = Expect<Equals<PlainEpicFeature, UiPlainEpicFeatureData>>;
type _PlainEpicStateMatches = Expect<Equals<PlainEpicState, UiPlainEpicState>>;
type _StartedFeatureMatches = Expect<Equals<StartedFeature, UiStartedFeatureData>>;
type _StartedFeaturesMatches = Expect<Equals<StartedFeatures, UiStartedFeaturesData>>;

/**
 * The source review's answers and the coordination gate blocks (Phase 4). The answer row is what
 * the dialog sends for each ticket and the result is what it words afterwards: a dropped `issue`
 * would lose the follow-up it filed, a widened kind would offer an answer the store refuses. The
 * gate check is what a flow reads to decide whether to stop.
 */
type _SourceAnswerKindMatches = Expect<Equals<Answer["kind"], UiSourceAnswerKind>>;
type _SourceAnswerRowMatches = Expect<Equals<Answer, UiSourceAnswerRow>>;
type _SourceAnswerResultMatches = Expect<Equals<Awaited<ReturnType<typeof answerSource>>, UiSourceAnswerResult>>;
type _FlowGateBlockMatches = Expect<Equals<CoordinationFlowGateBlock, UiFlowGateBlock>>;
type _FlowGateCheckMatches = Expect<Equals<Awaited<ReturnType<typeof checkCoordinationFlowGates>>, Omit<UiFlowGateCheckResponse, "ref">>>;

describe("the browser app's mirror of the wire vocabulary", () => {
  /**
   * The assertions above are types, and types are erased — so `vitest` would
   * report this file as passing even if `tsc` had never been run over it. This
   * `it` exists to make the file honest about what it does: the real check is
   * `npm run typecheck`, and the body here says so rather than pretending a
   * runtime expectation is doing the work.
   *
   * The four `type _…Matches` lines above fail the BUILD, not this test. If they
   * are ever deleted to "fix" a red typecheck, this test still passes and the
   * guarantee is gone — hence the comment, and hence the count below, which at
   * least fails if somebody removes them wholesale.
   */
  it("is checked by tsc, not by this assertion", () => {
    const proofs: Array<true> = [
      true satisfies _ClaimScopeMatches,
      true satisfies _ClaimLeaseMatches,
      true satisfies _ClaimActivityMatches,
      true satisfies _CloudReportMatches,
      true satisfies _ConnectPreviewMatches,
      true satisfies _RemoteDeviceMatches,
      true satisfies _HubCloudReportMatches,
      true satisfies _HubWorkspaceOutcomeMatches,
      true satisfies _HubConnectPreviewMatches,
      true satisfies _AdoptionReportMatches,
      true satisfies _HubRestoreReportMatches,
      true satisfies _RemoteBackupMatches,
      true satisfies _PublishReportMatches,
      true satisfies _CalibrationReportMatches,
      true satisfies _ForecastReportMatches,
      true satisfies _RunEntryMatches,
      true satisfies _HookSessionMatches,
      true satisfies _ScopeProgressMatches,
      true satisfies _RunReferencesMatch,
      true satisfies _MilestoneGoalMatches,
      true satisfies _LabsReportMatches,
      true satisfies _WorkspaceInventoryRowMatches,
      true satisfies _FolderListingMatches,
      true satisfies _WorkspaceVerdictMatches,
      true satisfies _DiscoverJobViewMatches,
      true satisfies _PlainEpicFeatureMatches,
      true satisfies _PlainEpicStateMatches,
      true satisfies _StartedFeatureMatches,
      true satisfies _StartedFeaturesMatches,
      true satisfies _SourceAnswerKindMatches,
      true satisfies _SourceAnswerRowMatches,
      true satisfies _SourceAnswerResultMatches,
      true satisfies _FlowGateBlockMatches,
      true satisfies _FlowGateCheckMatches,
    ];
    // GOLDEN, moved by S13 (STA-258): 4 -> 6. The two additions are the connect
    // preview and the device row; see the comment above them.
    // GOLDEN, moved by S16 (STA-275): 6 -> 7. The addition is the hub-wide
    // workspace list; see the comment above it.
    // GOLDEN, moved by S19 (STA-280): 7 -> 8. The addition is the per-row
    // outcome every `/api/cloud/workspace/*` route answers with; see the comment
    // above it. The hub report itself did NOT need a new proof — it grew two
    // fields, and the existing equality caught both sides going out of step,
    // which is the proof doing its job rather than needing a sibling.
    // GOLDEN, moved by S18 (STA-279): 8 -> 9. The addition is the HUB-WIDE
    // connect preview — the fan-out's consent screen. See the comment above it
    // for why a response envelope like `HubActionResult` does not earn a proof
    // and this does: the envelope is a shape this repository invented, and this
    // is the disclosure a human agrees to before one secret is offered to N
    // services.
    // GOLDEN, moved by STA-289: 9 -> 13. The hub registry leg's adoption preview,
    // restore report, backup row and publish report; see the comment above them.
    // GOLDEN, moved by the forecast report: 13 -> 15. The calibration report and
    // the forecast report the Analytics pages render; see the comment above them.
    // GOLDEN, moved by autopilot runs: 15 -> 16. The run entry; see the comment above it.
    // GOLDEN, moved by milestone goal mode: 16 -> 17. The milestone's goal check; see the comment above it.
    // GOLDEN, moved by run names and references: 17 -> 18. A run's title and the issues it names; see the comment above it.
    // GOLDEN, moved by Settings → Labs: 18 -> 19. The Labs report; see the comment above it.
    // GOLDEN, moved by the Workspaces page: 19 -> 20. The inventory row; see the comment above it.
    // GOLDEN, moved by Autopilot initiative progress: 20 -> 21. The current ticket counts for a scope.
    // GOLDEN, moved by the Add workspace dialog: 21 -> 24. The folder listing, the verdict and the Find job; see the comment above them.
    // GOLDEN, moved by the unified workflow's feature reads: 24 -> 27. A plain epic as a feature, a rail row and the rail's read; see the comment above them.
    // 29 proofs, including the task and run session projection.
    // GOLDEN, moved by the source review: 29 -> 34. The answer kind, row and result, and the gate blocks and check.
    expect(proofs).toHaveLength(34);
  });

  it("names the same seventeen workspace verdicts as core, in the same order", () => {
    expect([...UI_WORKSPACE_CLASSIFICATIONS]).toEqual([...WORKSPACE_CLASSIFICATIONS]);
  });

  it("words the same stop and wait reasons as core, in the same order", () => {
    expect([...UI_RUN_STOP_REASONS]).toEqual([...RUN_STOP_REASONS]);
    expect([...UI_RUN_WAIT_REASONS]).toEqual([...RUN_WAIT_REASONS]);
  });

  it("names the same coordination gate blocks as core, in the same order", () => {
    expect([...UI_FLOW_GATE_BLOCKS]).toEqual([...COORDINATION_FLOW_GATE_BLOCKS]);
  });

  it("names the same criterion and pace verdicts as core, in the same order", () => {
    expect([...UI_CRITERION_VERDICTS]).toEqual([...CRITERION_VERDICTS]);
    expect([...UI_PACE_VERDICTS]).toEqual([...PACE_VERDICTS]);
  });
});
