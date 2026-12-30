import "./quiet-sqlite-warning.js";
import "./require-node.js";
import { explainBlockers } from "./core/explain-blockers.js";
import { relationHelp } from "./core/coordination/relation-questions.js";
import { listWorkspaceOverlaps } from "./core/coordination/overlap.js";
import { hubWorkspaces } from "./core/integrations/mapping.js";
import { IntegrationOperations, integrationCommandSchema, INTEGRATION_READ_ACTIONS, INTEGRATION_WRITE_ACTIONS, INTEGRATION_CONFIG_ACTIONS } from "./core/integrations/operations.js";
/**
 * staple MCP server (stdio) — the whole agent surface.
 *
 * Register with Claude Code:
 *   claude mcp add staple -- npx tsx <this-repo>/src/mcp.ts
 * Env: STAPLE_DB (explicit workspace file), STAPLE_WS (hub slug/prefix),
 *      STAPLE_AGENT (default agent identity — every write tool can override it
 *      per call with `actor`, and a write with neither is refused), STAPLE_HOME
 *      (hub location).
 * Without STAPLE_DB/STAPLE_WS the workspace resolves by walking up from cwd.
 * Resolution is lazy (see workspaceFor): the server starts and answers
 * tools/list from ANY directory, so a missing workspace surfaces as an
 * in-protocol not_found envelope pointing at the init tool, never as an opaque
 * connection failure. Individual calls may target another workspace with `ws`.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { enableListToolsCache } from "./mcp-tools-cache.js";
import { findLaunchWorkspace, initWorkspace, normalizePath, resolveWorkspace } from "./core/workspace.js";
import type { OpenedWorkspace } from "./core/workspace.js";
import { compareWorkspaceGuide } from "./core/guide-check.js";
import { checkCoordinationFlowGates, COORDINATION_FLOW_GATE_BLOCKS } from "./core/coordination/flow-gates.js";
import { markAnyCriterion, primeReviewContext, reconcileSourceReviewTasks } from "./core/coordination/review-tasks.js";
import { readSourceChange } from "./core/coordination/source-change.js";
import { answerRefs, bulkAnswerSource, checkpointRevisions } from "./core/coordination/verify.js";
import type { VocabularyOp, WorkspaceStore } from "./core/store.js";
import { MILESTONE_STATES, assertNotReservedActor } from "./core/milestones.js";
import { visibleSql } from "./core/visibility.js";
import { shownRun } from "./core/run-references.js";
import { CRITERION_VERDICTS, EVIDENCE_KINDS, PACE_VERDICTS, type GoalCriterion } from "./core/milestone-goal.js";
import { KIND_APPEARANCE_SOURCES, type KindWithAppearance } from "./core/kind-appearance.js";
import { writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { McpWorkspaceCache } from "./mcp-workspace-cache.js";
import { readInputFile } from "./core/input-file.js";
import { stapleHome } from "./config/home.js";
import { readWorkspaceManifest } from "./core/repo-identity.js";
import { SurfaceAutoSync } from "./core/cloud/auto-triggers.js";
import { VIEWS, RESOURCE_MIME_TYPE, linkToolView, readViewHtml, viewToolMeta, viewUri } from "./mcp-views.js";
import { unscaffoldPreviewText } from "./core/unscaffold-words.js";
import type { ActorRetractionPreview } from "./core/actor-retraction.js";
import { actorPreviewText } from "./core/actor-retraction-words.js";
import { previewText } from "./core/void-words.js";
import { ticketCard, ticketCardText, type TicketCard } from "./mcp-ticket-card.js";
import { subtreePullRequestsField } from "./core/subtree-pull-requests.js";
import { setTicketBranch } from "./core/ticket-branch.js";
import { writeCheckpoint } from "./core/checkpoint.js";
import { DECISION_VIEW_IDS, approvalComment, configuredHumanName, personFor, personForWrite, rememberOpenDestination, sendBackComment } from "./mcp-view-actions.js";
import { queueLanes, queueText, type QueueLanes } from "./mcp-queue.js";
import {
  assertThreadInput,
  followItems,
  followOutputShape,
  listThread,
  threadInputSchema,
  threadListOutputShape,
  threadRefsSchema,
  threadTrackingSchema,
  trackWrite,
  trackingNote,
  unfollowItems,
  unfollowOutputShape,
} from "./mcp-threads.js";
import { FOLLOW_UP_PROXIMITIES, FOLLOW_UP_RUN_CAP_MAX, FOLLOW_UP_RUN_POLICIES } from "./core/follow-ups.js";
import { ATTENTION_KINDS, attentionList, scopedAttention, attentionText, dismissAttention, hubAttentionSources } from "./core/attention.js";
import { CATCHUP_POSTURES, CATCHUP_SIGNAL_CODES, catchupReport, catchupText } from "./core/catchup.js";
import { restartNotice, updateStanding, updateStandingSchema } from "./mcp-update-notice.js";
import { progressText, ticketProgress, type TicketProgress } from "./mcp-progress.js";
import {
  attemptEndFields,
  attemptOpenFields,
  attemptOptionsFromInput,
  attemptOutputField,
  recordAttemptEvent,
  recordAttemptEventInput,
  withAttemptResult,
} from "./mcp-attempts.js";
import { listConflicts, resolveConflict } from "./core/cloud/conflicts.js";
import { registerPluginTools } from "./mcp-plugins.js";
import { registerFlowTools } from "./mcp-flows.js";
import { LAB_KEY_PREFIX, flagStates, labFlag } from "./core/labs-registry.js";
import { personOnlyRefusal } from "./core/settings-registry.js";
import { localCloudStatus } from "./core/cloud/status.js";
import {
  cloudSurfaceReport,
  noIdentityReport,
  type CloudSurfaceReport,
} from "./core/cloud/surface.js";
import { Hub, notifyHubResolvedSafe } from "./core/hub.js";
import { registerBudgetTools } from "./core/telemetry/mcp-tools.js";
import { registerTelemetryReadTools } from "./core/telemetry/mcp-read-tools.js";
import { registerThreadSnapshotTools } from "./mcp-thread-snapshot.js";
import { registerPlanViewActions } from "./mcp-plan-view-actions.js";
import type { PlanComparison, PlanSummary } from "./core/plan-rollup.js";
import { takeRenumberNotices, withRenumberAcknowledged } from "./core/identifier-moves.js";
import { PLAN_KINDS_MISSING_MESSAGE, publicOutput, publicValue } from "./core/plan.js";
import type { PlanPatch } from "./core/plan-sections.js";
import { PLAN_STEP_NEEDS, type PlanStep } from "./core/plan-steps.js";
import { IDEA_STATES } from "./core/plan-lifecycle-table.js";
import { ideasOnHorizon } from "./core/plan-store.js";
import type { CrossBlockerState } from "./core/hub.js";
import { requireMineLens } from "./core/cloud/member-lens.js";
import { CONTINUE_STOP_REASONS, RUN_STATES, RUN_STOP_REASONS, RUN_TICKET_OUTCOMES, RUN_WAIT_REASONS } from "./core/run-store.js";
import { COORDINATION_GUIDANCE, INSTRUCTION_SOURCE_KINDS, type InstructionChange, type ResolvedInstruction } from "./core/instructions.js";
import { attachHolderSession, sessionStamp } from "./core/session-identity.js";
import { evaluateStageGates } from "./core/stage-gates.js";
import { flowDecides, throughFlow } from "./core/flow-guard.js";
import { stageBlock } from "./core/flow-stage-block.js";
import { decideAtStage, recordOutcome, type OutcomeRecorder } from "./core/flow-outcomes.js";
import { flowRecordsField, recordFlowEvidence, recordFlowEvidenceInput } from "./mcp-flow-records.js";
import { assertHandoffStatus, assertHandoffWorklog, worklogNudge } from "./core/worklog-standing.js";
import { pageLinkMetadata, taskPages } from "./core/page-context.js";
import { assertFeatureGate, featureGate, labsNotice, surfaceFlagSources } from "./core/labs-gates.js";
import { unifiedWorkflowOn } from "./core/unified-workflow.js";
import {
  COMMENT_AUTHOR_TYPES,
  COMMENT_PAGE_LIMITS,
  GATE_STATES,
  HUB_EVENT_PAGE_LIMITS,
  ISSUE_PAGE_LIMITS,
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  STATUS_CATEGORIES,
  StapleError,
  clampLimit,
  cursorScope,
  decodeOffsetCursor,
  decodeSeqCursor,
  encodeOffsetCursor,
  encodeSeqCursor,
  errorEnvelope,
} from "./core/types.js";
import type {
  ClaimActivity,
  Issue,
  IssueComment,
  RetractedComment,
  RetractedOutput,
  IssueGate,
  IssueStatus,
  IssueTiming,
  PageLimits,
  QueuedBy,
  WorkspaceKind,
  WorkspaceStatus,
} from "./core/types.js";

/**
 * Agent identity, resolved per call (never captured at startup — a long-lived
 * server is shared by more than one agent). Precedence:
 *
 *   explicit `actor` > the tool's legacy alias (`agent`/`author`) > STAPLE_AGENT
 *
 * There is deliberately NO placeholder fallback: an unattributable write is
 * refused, because a log full of "agent" is worse than an error the caller can
 * fix in one retry. Read tools never call this, and neither does tools/list, so
 * the server still starts and lists tools with no STAPLE_AGENT set (H6).
 */
function requireActor(actor?: string, alias?: string): string {
  const resolved = actor?.trim() || alias?.trim() || process.env.STAPLE_AGENT?.trim();
  assertNotReservedActor(resolved);
  if (resolved) return resolved;
  throw new StapleError(
    "validation",
    'This write needs an agent identity. Pass "actor" (your agent name, e.g. "claude-code") on this call, or start the server with STAPLE_AGENT set. Writes are never attributed to a placeholder.',
  );
}

/**
 * Core's resolution errors are phrased for the CLI ("run staple init", --ws).
 * An MCP caller has no shell, so point it at the tools it actually has.
 */
function asMcpResolutionError(error: unknown, ws?: string): unknown {
  if (!(error instanceof StapleError) || error.code !== "not_found") return error;
  /**
   * An absent row IS registered: `hub_overview` lists it. Its own sentence says the
   * database isn't on this machine and names the verbs that attach it. Replacing that
   * with "is not registered, call init" contradicts the overview and points at the
   * one verb that can't help unless it runs inside a clone.
   */
  if (error.detail?.absentRow !== undefined) return error;
  // A refused git worktree: `init` there would create a workspace inside the worktree and fork it
  // from the repository's own.
  if (error.detail?.worktreeRefusal !== undefined) return error;
  const cause = ws
    ? `No workspace "${ws}" is registered in the hub.`
    : "No staple workspace found at or above this server's working directory.";
  return new StapleError(
    "not_found",
    `${cause} Call the "init" tool to create one, or pass "ws" (a hub-registered workspace slug or identifier prefix) on this call. "hub_overview" lists the registered workspaces.`,
  );
}

/**
 * Lazily resolved workspaces, held in a bounded LRU cache (max 16 open SQLite handles)
 * with `(dev, ino)` existence validation so deleted or replaced DBs are evicted immediately
 * and never served from stale unlinked inodes, plus a lazy persistent `Hub` handle.
 */
const workspaceCache = new McpWorkspaceCache({
  resolve: (ws) => {
    try {
      // STAPLE_DB pins the default workspace, but an explicit per-call ws must
      // never be silently redirected into the pinned file: a write landing in a
      // workspace other than the one named is the failure class per-call
      // targeting exists to remove. Explicit ws resolves through the hub alone.
      return ws
        ? resolveWorkspace({ ws })
        : resolveWorkspace({ db: process.env.STAPLE_DB, ws: process.env.STAPLE_WS });
    } catch (error) {
      throw asMcpResolutionError(error, ws);
    }
  },
  isRepositoryBusy: (repositoryId) => autoSync.isRepositoryBusy(repositoryId),
});

/** Resolve (and cache) the workspace a single tool call should operate on. */
function workspaceFor(ws?: string): OpenedWorkspace {
  return workspaceCache.workspaceFor(ws);
}

function storeFor(ws?: string): WorkspaceStore {
  return workspaceFor(ws).store;
}

function sharedHub(): Hub {
  return workspaceCache.sharedHub();
}

function sharedHubSafe(): Hub | null {
  return workspaceCache.sharedHubSafe();
}

function sharedHubDb() {
  return sharedHubSafe()?.db;
}

/** Drop cached handles so the next call re-resolves (a new workspace may exist). */
function resetWorkspaceCache(): void {
  workspaceCache.reset();
}

/** Replaced at build time by scripts/build-package.ts. Absent when run from source. */
declare const __STAPLE_VERSION__: string;
const STAPLE_VERSION = typeof __STAPLE_VERSION__ === "string" ? __STAPLE_VERSION__ : "0.0.0-dev";

const server = new McpServer({ name: "staple", version: STAPLE_VERSION }, {
  instructions: "Every workspace has planning: ideas, horizons and the Plan view. Ideas have their own numbers, I-<PREFIX>-<n>, and are never pickup work. A brainstorm or a new, unplanned capability found while working a ticket is an idea (capture_idea), a defect is a ticket (create_task), and what the ticket you hold needs is fixed in that ticket. In the rare workspace where issues already use the kind idea for other work, planning is not set up and plan tools refuse; show_about says so.",
});
const toolsListCache = enableListToolsCache(server);
const PLANNING_TOOLS = new Set(["list_ideas", "get_idea", "list_horizons", "capture_idea", "import_idea", "update_idea", "scaffold_idea", "start_idea", "unlink_idea", "convert_to_idea", "reset_idea_baseline"]);

/**
 * What a tool is gated by, checked on every call before it runs, in this order: the Labs
 * experiment it belongs to (`core/labs-gates.ts`, the declarative table), then planning being
 * set up in its workspace. The tool is registered either way, so the tool list never changes
 * with a flag; a call while it is off answers the refusal instead.
 */
function gatedBy(name: string): Array<(ws: string | undefined) => void> {
  const gates: Array<(ws: string | undefined) => void> = [];
  const flag = featureGate("mcp", name);
  if (flag) gates.push((ws) => assertFeatureGate(flag, () => storeFor(ws)));
  if (PLANNING_TOOLS.has(name)) gates.push((ws) => storeFor(ws).plan().assertEnabled());
  return gates;
}

/**
 * S10: this server's automatic-sync registration.
 *
 * Contract: `design/sync.md`, "Three consents" — *"After automatic — bounded
 * triggers only: startup, post-write, long-running session."* An MCP server is
 * the canonical long-running session: one process, many writes, an agent at the
 * other end that will not think to synchronize.
 *
 * `resolve` reuses this file's own `workspaceFor`/`storeFor`, and reads the
 * identity the same way `cloud_status` does. A workspace with no manifest returns
 * null and nothing fires — which is also what happens on every workspace that has
 * not consented, one file read later, inside the gate.
 */
const autoSync = new SurfaceAutoSync({
  home: () => stapleHome(),
  resolve: (ws) => {
    const manifest = readWorkspaceManifest(workspaceFor(ws).dbPath);
    return manifest === null ? null : { db: storeFor(ws).db, repositoryId: manifest.repositoryId };
  },
});

/**
 * The post-write trigger, for all forty-six tools, in one place.
 *
 * `registerTool` is wrapped ONCE, here, before the first tool is registered, and
 * the decision of whether a tool is a write is read from the `readOnlyHint`
 * annotation every tool already declares to the protocol. That annotation is not
 * decoration — a client uses it to decide whether to ask a human — so a tool that
 * lies about it has a bigger problem than this trigger, and a tool that tells the
 * truth needs nothing added to it.
 *
 * The alternative was a second `run()` for writes, which meant editing forty-odd
 * call sites to encode a fact each of them had already stated one line above.
 * This is a monkey-patch and monkey-patches are usually a smell; it earns its
 * place by being the only shape in which "every write, and only a write" is one
 * statement rather than forty-six.
 *
 * **Nothing is awaited.** The tool's result is returned untouched and the sync is
 * fired beside it, so an agent's call is exactly as fast on a connected machine
 * as on a disconnected one. And a failed tool fires nothing: `run()` reports
 * failure as `isError` rather than by throwing, so the check is on the value.
 */
// `start_run` is not here: a goal run gates its milestone at start, a write that replicates.
// Following and unfollowing write a conversation's selection in hub.db, never the workspace; so does
// marking it read.
const MACHINE_LOCAL_WRITES = new Set(["put_page", "disable_plugin", "configure_integration","record_budget_sample", "stop_run", "pause_run", "resume_run", "follow_items", "unfollow_items", "mark_thread_read"]);
{
  type ToolConfig = {
    description?: string;
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    inputSchema?: Record<string, unknown>;
    outputSchema?: unknown;
    _meta?: Record<string, unknown>;
  };
  type ToolCallback = (...args: unknown[]) => unknown;
  const direct = server.registerTool.bind(server) as unknown as (
    name: string,
    config: ToolConfig,
    cb: ToolCallback,
  ) => unknown;

  const afterWrite =
    (name: string, cb: ToolCallback): ToolCallback =>
    (...args: unknown[]) => {
      const result = cb(...args);
      const first = args[0] as { ws?: unknown; action?: unknown } | undefined;
      // A local page link needs the issue renumber guard, but has no sync operation.
      if (name === "link_page") return result;
      if ((name === "link_tasks" || name === "relate") && first?.action === "check") return result;
      const ws = typeof first?.ws === "string" ? first.ws : undefined;
      const fire = (value: unknown) => {
        if ((value as { isError?: boolean } | null)?.isError !== true) autoSync.postWrite(ws);
        return value;
      };
      // Every tool here is synchronous today. Handling a thenable anyway costs one
      // branch and means the first async tool does not silently lose its trigger.
      return result instanceof Promise ? result.then(fire) : fire(result);
    };

  /**
   * An identifier the call used was renumbered on this device: the result says so, in a
   * text block beside the answer and as `renumbered` on an object answer, because an
   * agent reads the result and nothing else (`identifier-moves.ts`, `RenumberNotice`).
   * Stale notices from outside a call are dropped first, so a notice is always this call's.
   */
  const withNotices =
    (cb: ToolCallback): ToolCallback =>
    (...args: unknown[]) => {
      takeRenumberNotices();
      const attach = (value: unknown) => {
        const notices = takeRenumberNotices();
        if (notices.length === 0 || value === null || typeof value !== "object") return value;
        const result = value as { content?: Array<{ type: string; text: string }>; structuredContent?: Record<string, unknown> };
        const lines = notices.map((notice) => `note: ${notice.message}`).join("\n");
        return {
          ...result,
          content: [...(result.content ?? []), { type: "text" as const, text: lines }],
          ...(result.structuredContent ? { structuredContent: { ...result.structuredContent, renumbered: notices } } : {}),
        };
      };
      const result = cb(...args);
      return result instanceof Promise ? result.then(attach) : attach(result);
    };

  /**
   * Every answer, as a tool sends it: no unpromoted idea's draft identifier leaves in a text block
   * or the structured result (design/plan.md, "Idea numbers"; `publicOutput`, `publicValue`).
   */
  const published =
    (cb: ToolCallback): ToolCallback =>
    (...args: unknown[]) => {
      const shown = (value: unknown) => {
        if (value === null || typeof value !== "object") return value;
        const result = value as { content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown> };
        return {
          ...result,
          ...(result.content ? { content: result.content.map((block) => (typeof block.text === "string" ? { ...block, text: publicOutput(block.text) } : block)) } : {}),
          ...(result.structuredContent ? { structuredContent: publicValue(result.structuredContent) } : {}),
        };
      };
      const result = cb(...args);
      return result instanceof Promise ? result.then(shown) : shown(result);
    };

  /**
   * Once an update has replaced the installed runtime, every answer ends with one line saying
   * this session must restart to load it. A text block only: a new key on every structured
   * answer would have to be declared in every output schema. While nothing has changed the
   * answer is returned as it was.
   */
  const withRestartNotice =
    (cb: ToolCallback): ToolCallback =>
    (...args: unknown[]) => {
      const attach = (value: unknown) => {
        const text = restartNotice();
        if (text === null || value === null || typeof value !== "object") return value;
        const result = value as { content?: Array<{ type: string; text?: string }> };
        return { ...result, content: [...(result.content ?? []), { type: "text" as const, text }] };
      };
      const result = cb(...args);
      return result instanceof Promise ? result.then(attach) : attach(result);
    };
  const withCallPins =
    (cb: ToolCallback): ToolCallback =>
    (...args: unknown[]) =>
      workspaceCache.runWithCallScope(() => cb(...args));

  const answering = (cb: ToolCallback): ToolCallback => withCallPins(withRestartNotice(published(withNotices(cb))));

  /**
   * Every write takes `acknowledgeRenumber`: the caller knows a number it uses may have moved
   * on this device, and means the issue that holds it now. Without it a write through a
   * number this device's issue moved off is refused while that issue may be the one meant
   * (`WorkspaceStore.requireTarget`); naming the issue by id needs no acknowledgement.
   */
  const acknowledging =
    (cb: ToolCallback): ToolCallback =>
    (...args: unknown[]) =>
      withRenumberAcknowledged((args[0] as { acknowledgeRenumber?: unknown } | undefined)?.acknowledgeRenumber === true, () => cb(...args));
  const ACKNOWLEDGE = z
    .boolean()
    .optional()
    .describe(
      "Write through an issue number even if it was renumbered on this device and the issue that moved off it may be the one you mean. Prefer naming the issue by its id.",
    );

  /**
   * `withNotices` adds `renumbered` to an object answer, so every output schema declares it
   * (optional): a client that validates structured results against the listed schema (the
   * SDK Client, Claude Code) would otherwise reject any answer that carries a notice. A tool
   * whose answer already has its own `renumbered` keeps its declaration.
   */
  const RENUMBERED = z
    .array(
      z.object({
        identifier: z.string(),
        renumberedAt: z.string(),
        issueId: z.string(),
        nowIdentifier: z.string().nullable(),
        removedByRestore: z.object({ title: z.string() }).optional(),
        nowNames: z.object({ id: z.string(), identifier: z.string(), title: z.string() }).optional(),
        nowNamesAnother: z.boolean(),
        message: z.string(),
      }),
    )
    .optional()
    .describe("Identifiers this call used that were renumbered on this device, and what each names now");
  const declaringNotices = (config: ToolConfig): ToolConfig => {
    const output = config.outputSchema;
    if (output === undefined || output === null) return config;
    if (output instanceof z.ZodObject) {
      return "renumbered" in output.shape ? config : { ...config, outputSchema: output.extend({ renumbered: RENUMBERED }) };
    }
    if (output instanceof z.ZodType) return config;
    return "renumbered" in (output as Record<string, unknown>) ? config : { ...config, outputSchema: { ...(output as Record<string, unknown>), renumbered: RENUMBERED } };
  };

  /**
   * Every tool states whether it writes, and every write states whether it can destroy. A host
   * decides from these hints whether to ask a person first, which matters most for a view: a
   * button in a rendered view calls a tool through the host, and the host prompts only for a
   * tool that is not read-only. A tool that leaves either hint out fails here, at startup.
   */
  const assertAnnotated = (name: string, config: ToolConfig): void => {
    const annotations = config.annotations;
    if (typeof annotations?.readOnlyHint !== "boolean") {
      throw new Error(`tool ${name} must declare annotations.readOnlyHint`);
    }
    if (!annotations.readOnlyHint && typeof annotations.destructiveHint !== "boolean") {
      throw new Error(`write tool ${name} must declare annotations.destructiveHint`);
    }
  };

  (server as unknown as { registerTool: unknown }).registerTool = (
    name: string,
    rawConfig: ToolConfig,
    rawCb: ToolCallback,
  ) => {
    assertAnnotated(name, rawConfig);
    const gates = gatedBy(name);
    if (gates.length > 0) {
      const gatedCallback = rawCb;
      rawCb = (...args: unknown[]) => {
        const ws = (args[0] as { ws?: string } | undefined)?.ws;
        try {
          for (const gate of gates) gate(ws);
        } catch (error) {
          return fail(error);
        }
        return gatedCallback(...args);
      };
    }
    // A tool behind an experiment says so in its description: fixed text, never the flag's
    // state, which a person changes long after a host has read the list.
    const flag = featureGate("mcp", name);
    if (flag) rawConfig = { ...rawConfig, description: `${labsNotice(flag)}${rawConfig.description ?? ""}` };
    // A tool that declares an MCP Apps view: checked, both meta spellings, results stamped.
    const [viewConfig, cb] = linkToolView(name, rawConfig, rawCb);
    const config = declaringNotices(viewConfig);
    // A machine-local write (budget samples in hub.db, autopilot runs) changes nothing that
    // synchronizes and writes through no issue number, so it gets neither the renumber flag
    // nor a post-write sync.
    return config.annotations?.readOnlyHint === true || MACHINE_LOCAL_WRITES.has(name)
      ? direct(name, config, answering(cb))
      : direct(
          name,
          // A tool that takes no arguments names no issue, and keeps the signature it has.
          config.inputSchema === undefined ? config : { ...config, inputSchema: { ...config.inputSchema, acknowledgeRenumber: ACKNOWLEDGE } },
          answering(afterWrite(name, acknowledging(cb))),
        );
  };
}

/**
 * structuredContent must be a JSON object (CallToolResult uses a string record),
 * so arrays are wrapped as {items} and scalars as {value}. The text block keeps
 * the original unwrapped payload, compact — same shape as before, minus indent.
 */
function structured(payload: unknown): Record<string, unknown> {
  if (Array.isArray(payload)) return { items: payload };
  if (payload !== null && typeof payload === "object") return payload as Record<string, unknown>;
  return { value: payload };
}

function ok(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: structured(payload),
  };
}

function fail(error: unknown) {
  const envelope = errorEnvelope(error);
  // Prose line first (existing callers grep it), machine-readable envelope below.
  const text = `ERROR(${envelope.code}): ${envelope.message}\n${JSON.stringify({ error: envelope })}`;
  return { content: [{ type: "text" as const, text }], isError: true as const };
}

type ToolResult = ReturnType<typeof ok> | ReturnType<typeof fail>;

async function runAsync(fn: () => Promise<unknown>): Promise<ToolResult> {
  try { return ok(await fn()); }
  catch (error) { return fail(error); }
}

function run(fn: () => unknown): ToolResult {
  try {
    return ok(fn());
  } catch (error) {
    return fail(error);
  }
}

/**
 * `run` for a write that may follow its item in a conversation (`mcp-threads.ts`): a tracking
 * failure keeps the write's result and adds a text note with the recovering call, so a reader
 * of the text alone sees it too.
 */
function runTracked(fn: () => { thread?: Parameters<typeof trackingNote>[0] } & object): ToolResult {
  const result = run(fn);
  if (!("structuredContent" in result)) return result;
  const note = trackingNote((result.structuredContent as { thread?: Parameters<typeof trackingNote>[0] }).thread);
  return note === null ? result : { ...result, content: [...result.content, { type: "text" as const, text: note }] };
}

function notifyHubIfResolved(store: WorkspaceStore, ref: string, status?: string) {
  // Category, not the two literals (STA-140): a workspace that renamed `done` to
  // `shipped` must still wake its cross-workspace dependents.
  if (!status || !store.isResolvedStatus(status)) return;
  try {
    const hub = sharedHubSafe();
    if (hub) hub.notifyResolved(store.slug, store.getIssue(ref).identifier);
    else notifyHubResolvedSafe(store.slug, store.getIssue(ref).identifier);
  } catch {
    // hub is optional at runtime
  }
}

/**
 * A status id — `z.string()`, not `z.enum`, since STA-140.
 *
 * The vocabulary is per-workspace data now, and a single MCP server answers for
 * several workspaces, so there is no one enum it could be. On INPUT the store
 * validates against the calling workspace's own list and refuses with a sentence
 * that names the valid ids (`list_statuses` returns the same list). On OUTPUT the
 * widening is not a nicety but a correctness fix: zod strips what an enum does
 * not recognise, so a custom status would have vanished off the wire silently.
 *
 * The built-ins are named in the description so a client with no `list_statuses`
 * call behind it still has somewhere to start.
 */
const statusEnum = z
  .string()
  .describe(
    `Status id, configurable per workspace. Built-in: ${ISSUE_STATUSES.join(", ")}. ` +
      "Call list_statuses for this workspace's actual set.",
  );
/**
 * Kind id — `z.string()` for exactly the reason `statusEnum` above is one, and
 * it is a correctness fix rather than a nicety: a `z.enum` STRIPS what it does
 * not recognise, so an operator who ran `staple kinds add milestone` would watch
 * that kind vanish off the wire in silence on every read. The built-in seed is
 * named in the description so a client with no `list_kinds` call behind it still
 * has somewhere to start.
 */
const kindSchema = z
  .string()
  .describe(
    `Kind id, configurable per workspace. Built-in: ${ISSUE_KINDS.join(", ")}. ` +
      "Call list_kinds for this workspace's actual set.",
  );
const priorityEnum = z.enum(ISSUE_PRIORITIES);
const refSchema = z
  .string()
  .describe("Issue reference: identifier like GAR-12, bare number, an idea number like I-GAR-3, or uuid");
/** Shared by every workspace-scoped tool; the hub-wide tools deliberately omit it. */
const wsSchema = z
  .string()
  .optional()
  .describe(
    "Target workspace: hub-registered slug or identifier prefix. Defaults to the workspace discovered from the server's working directory.",
  );
const cursorSchema = z
  .string()
  .optional()
  .describe(
    "Opaque cursor from a previous page's nextCursor. Send the SAME filters back with it; a cursor from different arguments is rejected.",
  );
/**
 * Plan-time estimate, in seconds. Three-state, exactly like `assignee`: absent
 * leaves it alone, a number sets it, an explicit null clears it.
 *
 * Range and integrality are checked by the store (`assertEstimateSeconds`), not
 * duplicated here as zod constraints — one refusal sentence, spoken by one
 * place, on every surface. Zod only pins the TYPE, which is what the SDK needs
 * to validate the call shape.
 */
const estimateSchema = z
  .number()
  .nullable()
  .optional()
  .describe(
    "Plan-time estimate in SECONDS (90m = 5400, 2h = 7200). Record it when you plan, before you start — that is what makes the estimate-vs-actual comparison honest. Must be a positive whole number of seconds, at most 365d. Pass null to clear; omit to leave unchanged.",
  );
function limitSchema(limits: PageLimits) {
  return z
    .number()
    .int()
    .positive()
    .max(limits.max)
    .optional()
    .describe(`Page size (default ${limits.default}, max ${limits.max})`);
}

/**
 * Cursor plumbing for the offset-paged lists. `scopeArgs` is everything that
 * defines the result set (tool name, target workspace, filters) — a cursor is
 * only valid for the arguments it was issued for.
 */
function pageWindow(
  scopeArgs: Record<string, unknown>,
  input: { limit?: number; cursor?: string },
  limits: PageLimits,
): { scope: string; limit: number; offset: number } {
  const scope = cursorScope(scopeArgs);
  return {
    scope,
    limit: clampLimit(input.limit, limits),
    offset: input.cursor ? decodeOffsetCursor(input.cursor, scope) : 0,
  };
}

/** null exactly when there is no next page, so callers can loop on either field. */
function nextCursorFor(
  window: { scope: string; offset: number },
  consumed: number,
  hasMore: boolean,
): string | null {
  return hasMore ? encodeOffsetCursor(window.offset + consumed, window.scope) : null;
}

const pageTailShape = {
  nextCursor: z.string().nullable().describe("Pass back as cursor for the next page; null at the end"),
  hasMore: z.boolean(),
};

/** Shared by every write tool. Required in effect: no actor and no STAPLE_AGENT is an error. */
const actorSchema = z
  .string()
  .optional()
  .describe(
    "Who is performing this write (your agent name). Falls back to the server's STAPLE_AGENT; if neither is set the call is refused rather than attributed to a placeholder.",
  );

/** An issue's ticket number, or an unpromoted idea's idea number; null only for an earlier build's unnumbered draft (design/plan.md). */
const issueIdentifierSchema = z.string().nullable();
const draftSchema = z.boolean().optional().describe("True for an unpromoted idea an earlier build left without a number");

/**
 * Output schema for tools returning an Issue. The SDK validates structuredContent
 * against this at call time and fails the call on mismatch, so the shape is pinned
 * to the Issue interface below — drift breaks typecheck, not a live tool call.
 */
const pathsSchema = z.array(z.string()).optional().describe("Relative paths or patterns this ticket may change. An empty list clears them.");
const overlapTicketSchema = z.object({
  repositoryId: z.string(), workspace: z.string(), issueId: z.string(), identifier: z.string(),
  title: z.string(), checkoutAgent: z.string().nullable(),
});
const overlapsSchema = z.array(z.object({
  pairKey: z.string(), issue: overlapTicketSchema, other: overlapTicketSchema, files: z.array(z.string()),
  matches: z.array(z.record(z.unknown())),
}));
const progressFeedbackShape = {
  overlapWarnings: overlapsSchema.optional(),
  releaseRequested: z.object({
    otherIdentifier: z.string(), otherWorkspace: z.string(), files: z.array(z.string()),
    by: z.string(), at: z.string(), message: z.string(),
  }).nullable().optional(),
};
const sourceReviewShape = z.object({
  consumerId: z.string(), consumerRef: z.string(), sourceRepositoryId: z.string(), sourceIssueId: z.string(),
  sourceRef: z.string(), sourceName: z.string(), fromLabel: z.string(), toLabel: z.string(),
  matched: z.number().nullable(), total: z.number().nullable(), watches: z.array(z.string()),
});
const guidanceShape = {
  reviews: z.array(sourceReviewShape).optional(),
  speculative: z.array(z.object({
    producerIssueId: z.string().optional(), producerRepositoryId: z.string().nullable().optional(), producerStatus: z.string().nullable().optional(),
    producerIdentifier: z.string(), producerWorkspace: z.string().nullable(), sourceName: z.string(),
    revisionLabel: z.string().nullable(), commitSha: z.string().nullable(),
  })).optional(),
  guidanceLines: z.array(z.string()).optional(),
};
const pickupFeedbackShape = {
  coordination: z.object({ ...guidanceShape, overlapWarnings: overlapsSchema.optional() }).optional(),
  overlapWarnings: overlapsSchema.optional(),
  predictionSkipped: z.literal("no_declared_paths_or_branch").optional(),
};

const voidedShape = z
  .object({ at: z.string(), by: z.string().nullable(), reason: z.string().nullable(), root: z.string() })
  .optional()
  .describe("Present on a voided record: a person declared it should never have existed. Do not work on it or read it as context; every write is refused until a person restores it. root is the id of the record it was voided with");

const issueShape = {
  paths: pathsSchema,
  id: z.string(),
  identifier: issueIdentifierSchema,
  draft: draftSchema,
  title: z.string(),
  description: z.string().nullable(),
  status: statusEnum,
  statusVersion: z.number(),
  kind: kindSchema,
  priority: priorityEnum,
  parentId: z.string().nullable(),
  depth: z.number(),
  assignee: z.string().nullable(),
  createdBy: z.string().nullable(),
  labels: z.array(z.string()),
  acceptanceCriteria: z.array(z.string()).nullable(),
  blockParentUntilDone: z.boolean(),
  pickupHold: z.object({ owner: z.string(), action: z.string() }).optional(),
  unblockOwner: z.string().nullable(),
  unblockAction: z.string().nullable(),
  originKind: z.string(),
  originId: z.string().nullable(),
  idempotencyKey: z.string().nullable(),
  checkoutAgent: z.string().nullable(),
  checkoutAt: z.string().nullable(),
  blockedTransitionAt: z.string().nullable(),
  estimatedSeconds: z
    .number()
    .nullable()
    .describe("Plan-time estimate in seconds; null when none was recorded (NOT zero)"),
  projectId: z.string().nullable().describe("The project this issue is filed under; null for none"),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ideaNumber: z.string().optional().describe("The permanent idea number, I-<PREFIX>-<n>, on a plan record: an idea's, kept once it is promoted"),
  ticketNumber: z.string().optional().describe("The ticket number an idea kept when a ticket was converted into it (convert_to_idea); the old number still names the idea"),
  voided: voidedShape,
};

/** Plan provenance (`core/plan-provenance.ts`). */
const scaffoldedFromShape = {
  ideaId: z.string(),
  ideaNumber: z.string().nullable().describe("The idea's permanent number, I-<PREFIX>-<n>"),
  identifier: z.string().nullable().describe("The idea's ticket number since it was scaffolded into an epic; null while it is an idea"),
  title: z.string(),
  rowId: z.string(),
  rowKey: z.string().nullable().describe("The breakdown row's key as the plan holds it now; null once the row was removed"),
  parentUnsettled: z
    .object({
      ideaId: z.string(),
      ideaNumber: z.string().nullable(),
      identifier: z.string().nullable(),
      title: z.string(),
      maturity: z.enum(["raw", "exploring", "dropped"]),
    })
    .nullable()
    .describe("The flag that an idea above the one this came from went back to exploring (or raw) or was dropped since it was scaffolded: the ticket stays, flagged; null otherwise and once the ticket is resolved"),
};
const sparkedByShape = { identifier: z.string(), title: z.string(), status: z.string() };
const sparkedIdeaShape = {
  id: z.string(),
  ideaNumber: z.string().nullable(),
  identifier: z.string().nullable().describe("Its ticket number once promoted; null while it is an idea"),
  title: z.string(),
  maturity: z.string().nullable(),
};

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
/** A value as the tools send it: an unpromoted idea's identifier is null, and it says it is a draft (`publicValue`). */
type Flat<T> = { [K in keyof T]: T[K] };
type Published<T> = Flat<Omit<T, "identifier"> & { identifier: string | null; draft?: boolean | undefined }>;
type _IssueShapeMatchesInterface = Expect<Equals<Flat<z.infer<z.ZodObject<typeof issueShape>>>, Published<Issue>>>;

/**
 * Derived liveness for a held issue, so a caller can tell a working agent from
 * one that died hours ago. Null whenever nobody holds the issue. Deliberately a
 * sibling of the issue rather than a field on it — see ClaimActivity in
 * core/types.ts for why a now-relative number must not live on a cached entity.
 */
const claimShape = {
  heldBy: z.string().describe("Agent currently holding the claim"),
  checkoutAt: z.string(),
  lastActivityAt: z
    .string()
    .describe("Newest event or comment BY THE HOLDER on this issue, floored at the checkout"),
  heldSeconds: z.number().describe("Seconds since the claim was taken"),
  idleSeconds: z
    .number()
    .describe("Seconds since the holder last did anything here — the staleness signal"),
  /**
   * STA-75. The field that stops an agent over-claiming exclusivity it does not
   * have — and the description is the whole mechanism, because this is read by a
   * model rather than by code with a `switch` in it.
   */
  scope: z
    .enum(["local", "lease"])
    .describe(
      'How exclusive this claim actually is. "local" means THIS DATABASE ONLY: no global ' +
        "exclusivity is claimed and another machine may be holding the same work right now — " +
        "coordinate before assuming you are the only one on it. \"lease\" means a fenced server " +
        "lease is held and the claim IS globally exclusive. An unconnected workspace always " +
        'reports "local", which is not a degraded answer but the true one.',
    ),
  lease: z
    .object({
      fencingToken: z.number().describe("Monotonic server-issued token; higher always wins"),
      serverExpiresAt: z
        .string()
        .describe("When the SERVICE says the lease expires. Client clocks have no authority here"),
    })
    .nullable()
    .describe('The lease backing scope="lease", so it can be confirmed rather than trusted. Null when scope="local"'),
};
type _ClaimShapeMatchesInterface = Expect<
  Equals<z.infer<z.ZodObject<typeof claimShape>>, ClaimActivity>
>;

const claimField = {
  claim: z
    .object(claimShape)
    .nullable()
    .describe("Liveness of the current claim; null when the issue is not held"),
};

/**
 * Estimate vs actual. A sibling of the issue for the same reason `claim` is one:
 * these are derived at read time and must not be frozen onto an entity a client
 * will hold for a session. See `IssueTiming` in core/types.ts.
 *
 * The actual is a sum of reconstructed `in_progress` intervals, not two
 * timestamps subtracted, so blocked and parked windows cost nothing and an open
 * interval stops at the holder's last activity rather than at `now`.
 */
const timingShape = {
  estimatedSeconds: z.number().nullable().describe("Plan-time estimate; null when none recorded"),
  ownActiveSeconds: z
    .number()
    .nullable()
    .describe(
      "Seconds this issue itself was in_progress, summed over intervals, EXCLUDING intervals opened by any derived flip (a parent status derived from its children). Usually null for an epic",
    ),
  activeSeconds: z
    .number()
    .nullable()
    .describe(
      "THE ACTUAL to compare against the estimate: ownActiveSeconds for a leaf, childrenActiveSeconds for a parent (a parent has no stopwatch), null when cancelled",
    ),
  reviewSeconds: z
    .number()
    .nullable()
    .describe(
      "Seconds spent in in_review, summed over intervals and deliberately NOT part of activeSeconds; null when never reviewed",
    ),
  approximate: z
    .boolean()
    .describe(
      "True when the event log could not be replayed and these numbers fell back to completedAt/startedAt — treat them as an estimate of an estimate",
    ),
  countedThrough: z
    .string()
    .nullable()
    .describe(
      "Instant an open interval was counted through (the holder's last activity), never now; null when nothing is accumulating — including an epic flipped by a child",
    ),
  childCount: z.number().describe("Direct children only"),
  childrenEstimatedSeconds: z
    .number()
    .nullable()
    .describe("Sum over DIRECT children that have an estimate; null when none do"),
  childrenActiveSeconds: z
    .number()
    .nullable()
    .describe(
      "Sum over DIRECT children of each child's activeSeconds, so a child that is itself a parent contributes its own aggregate; null when none contributed",
    ),
  /**
   * A RECORD, not a fixed seven-key object, since STA-140: the key set is the
   * workspace's configured vocabulary. For a default workspace the emitted keys
   * and their order are byte-identical to what the fixed object produced — only
   * the schema widened, so no existing consumer sees a different payload.
   */
  childStatusCounts: z
    .record(z.string(), z.number())
    .describe(
      "Direct children per status; every CONFIGURED status present, zeros included (see list_statuses)",
    ),
  /**
   * STA-192: the recursive plan, BESIDE the depth-1 childrenEstimatedSeconds
   * rather than instead of it. See `SubtreePlan` in core/types.ts for the one
   * contribution rule that keeps it from counting anything twice.
   */
  subtreePlan: z
    .object({
      estimatedSeconds: z
        .number()
        .nullable()
        .describe(
          "THE EFFECTIVE PLAN an ancestor counts this issue as: the own estimate when recorded, otherwise descendantsEstimatedSeconds; null when neither exists",
        ),
      source: z
        .enum(["own", "descendants", "none"])
        .describe("Which of the two fed estimatedSeconds; none when it is null"),
      descendantsEstimatedSeconds: z
        .number()
        .nullable()
        .describe(
          "BOTTOM-UP: sum of the DIRECT children's contributions (a cancelled child's own estimate drops out; live work beneath it still counts), the recursive counterpart of childrenEstimatedSeconds; null when no live descendant at any depth has an estimate. Present even when an own estimate wins, so the two can be compared",
        ),
      contributingCount: z
        .number()
        .describe(
          "PLANNED UNITS: descendants at any depth whose own estimate is a term of descendantsEstimatedSeconds; a descendant shadowed by an estimated ancestor beneath this issue is covered by it, not counted",
        ),
      unplannedCount: z
        .number()
        .describe(
          "UNPLANNED UNITS: live descendants with no live work beneath them, no own estimate and no estimated ancestor beneath this issue. Coverage is contributingCount of contributingCount + unplannedCount; cancelled subtrees are neither",
        ),
      totalCount: z.number().describe("Descendants at any depth, whatever their status, shadowed and cancelled included; 0 for a leaf"),
    })
    .describe(
      "Recursive, non-double-counting plan for the subtree: an issue contributes its own estimate if it has one, otherwise its children's contributions — never both",
    ),
  /**
   * The effort and elapsed fields of `design/timing-semantics.md`. `workSeconds` is the estimate
   * ratio's actual and reads the same on every device; `wall` is device-local.
   */
  workSeconds: z
    .number()
    .nullable()
    .describe(
      "AGENT WORK: worker-lane attempts only, measured from replicated data (attempt rows, transitions, the agent's comments and doc revisions), pauses excluded. Leaf: ownWorkSeconds; parent: sum of direct children's; null when cancelled or unmeasured (reason in missing.workSeconds). The estimate ratio's actual",
    ),
  ownWorkSeconds: z.number().nullable().describe("This issue's own worker attempts, any status; null when it has none"),
  orchestrationSeconds: z
    .number()
    .nullable()
    .describe("Orchestrator-lane attempts on this issue plus its children's; never part of workSeconds; null when none in the subtree"),
  leadSeconds: z.number().nullable().describe("createdAt to wall.startAt: time before any work began"),
  estimateRatio: z
    .number()
    .nullable()
    .describe("workSeconds / estimatedSeconds, only for an issue with its own estimate, resolved done, with work quality exact"),
  wall: z
    .object({
      startAt: z.string(),
      endAt: z.string().nullable(),
      through: z.string().nullable(),
      seconds: z.number(),
      buckets: z.record(z.string(), z.number()),
    })
    .nullable()
    .describe(
      "Elapsed span and its partition, device-local: leaf buckets work, paused, silent, interrupted, unattributed, review, gated, blocked, queued, resolved; parent buckets active, review, gated, blocked, queued, resolved. Null: missing.wall says never_started or replay_unavailable",
    ),
  resumeGaps: z
    .array(
      z.object({
        attemptId: z.string().describe("The interrupted worker attempt"),
        resumedByAttemptId: z.string().describe("The attempt whose resumesAttemptId names it"),
        endedAt: z.string().describe("The interrupted attempt's end: stored endedAt, or the orphan's endedAtBound"),
        resumedAt: z.string().describe("The resuming attempt's startedAt"),
        resumeGapSeconds: z.number().describe("resumedAt - endedAt: how long the interrupted work waited to be picked up again"),
        clockSkew: z.boolean().describe("The gap runs backwards by more than a second (the two devices' clocks disagree): resumeGapSeconds is a clamped 0, not a measurement"),
      }),
    )
    .nullable()
    .describe("This issue's worker-lane chain links, oldest first: each interrupted attempt that was resumed, and how long it waited. Empty when nothing was resumed"),
  quality: z
    .object({
      work: z.object({
        state: z.enum(["missing", "reconstructed", "approximate", "timing-floor", "exact"]).nullable(),
        inputs: z.array(z.string()),
        reasons: z.array(z.string()).describe("Every reason that produced the state, highest precedence first: the missing code, reconstructed, the approximate inputs, timing_floor"),
        coverage: z.object({ known: z.number(), total: z.number(), partial: z.boolean() }).nullable(),
        missingInputs: z.array(z.string()),
      }),
      wall: z.object({
        state: z.enum(["missing", "approximate", "exact"]).nullable(),
        inputs: z.array(z.string()),
        reasons: z.array(z.string()).describe("missing.wall's code when wall is null, else the inputs (and timing_approximate)"),
      }),
    })
    .describe("One quality state per record (work: missing > reconstructed > approximate > timing-floor > exact, from replicated inputs only; wall: missing > approximate > exact) and the reasons that produced it"),
  missing: z.record(z.string(), z.string()).describe("Why each null effort or elapsed field is null"),
};
type _TimingShapeMatchesInterface = Expect<
  Equals<z.infer<z.ZodObject<typeof timingShape>>, IssueTiming>
>;

/**
 * The certified plan (`core/plan-rollup.ts`): `planSummary` on get_task, one entry per ref of
 * compare_plans. Typed against the interface, like `timingShape`, so the schema cannot drift.
 */
const pathShape = {
  seconds: z
    .number()
    .nullable()
    .describe("The longest chain's weight; null (no_plan) when no counted unit is planned, never a silent 0"),
  partial: z.boolean().describe("A counted unit is unplanned, or a cycle was broken: a lower bound"),
  missing: z.array(z.string()).describe("no_plan, unplanned_units, dependency_cycle"),
  chain: z
    .array(z.object({ ref: z.string(), seconds: z.number().nullable(), status: z.string() }))
    .describe("The chain first to last, at most 100 steps; empty when seconds is null; step seconds null = an unplanned unit, unknown, not 0"),
  chainLength: z.number(),
  exceedsLabor: z
    .boolean()
    .describe("labor.source is own and this path is longer than that own estimate: the structure beneath says more than the estimate"),
};
const planSummaryShape = {
  labor: z
    .object({
      seconds: z
        .number()
        .nullable()
        .describe("TOTAL LABOR: every planned unit once — the own estimate if set, else the sum of the units beneath; never a parent's estimate on top of its descendants'. Cancelled work is excluded. Null when nothing is planned"),
      source: z.enum(["own", "descendants", "none"]).describe("own = this issue's own estimate; descendants = the sum of its units"),
      ownSeconds: z.number().nullable(),
      descendantsSeconds: z.number().nullable().describe("The bottom-up sum of the planned units beneath, kept beside an own estimate"),
    })
    .describe("= timing.subtreePlan"),
  coverage: z
    .object({
      planned: z.number(),
      unplanned: z.number(),
      units: z.number().describe("planned + unplanned. A unit is a live issue with its own estimate (shadowing everything under it) or a live issue with no estimate and no live work beneath"),
      partial: z.boolean().describe("Some unit is unplanned: labor (when source is descendants) and the paths are lower bounds"),
      unplannedRefs: z.array(z.string()).describe("At most 20"),
      cancelled: z.number().describe("Issues beneath whose own status is cancelled; their estimates are no labor, while live work under a cancelled parent still counts"),
    })
    .describe("Estimate coverage over plan units"),
  criticalPath: z
    .object({
      ...pathShape,
      edgeCount: z.number().describe("In-subtree dependency edges the paths were computed over"),
      cycle: z.array(z.string()).describe("Units on a dependency cycle broken to compute the paths; normally empty"),
      crossSubtreeBlockers: z
        .array(z.object({ blocked: z.string(), blocker: z.string(), blockerStatus: z.string(), resolved: z.boolean() }))
        .describe("Blockers OUTSIDE the subtree on issues inside it, unresolved first, at most 20; listed, never folded into a path"),
      crossSubtreeBlockerCount: z.number(),
      unresolvedCrossSubtreeBlockerCount: z.number(),
    })
    .describe(
      "The PLANNED path: the longest in-subtree blockedBy chain of units, every unit at its estimate (done ones included), parallel branches taking the max. A plan figure, not a forecast",
    ),
  remainingPath: z
    .object(pathShape)
    .describe(
      "The REMAINING path: the longest chain over the same graph, with done units weighing 0 (and left off chain); it can follow a different chain from the planned path. 0 when every unit is done; a unit in progress still weighs its full estimate",
    ),
};
type _PlanSummaryShapeMatchesInterface = Expect<Equals<z.infer<z.ZodObject<typeof planSummaryShape>>, PlanSummary>>;
const comparePlansShape = {
  plans: z.array(
    z.object({
      ref: z.string(),
      title: z.string(),
      kind: z.string(),
      status: z.string(),
      ...planSummaryShape,
    }),
  ),
  overlaps: z
    .array(z.object({ ref: z.string(), within: z.string() }))
    .describe("A compared issue that lies inside another compared issue: its labor is already part of the other's, so never add the two"),
};
type _ComparePlansShapeMatchesInterface = Expect<Equals<z.infer<z.ZodObject<typeof comparePlansShape>>, PlanComparison>>;

/**
 * Attached to the DETAIL surface only, never to `list_tasks`/`inbox`.
 *
 * The trimmed summary shapes exist to keep choosing a task cheap; seven
 * per-status counts on every row of a 50-issue page is bulk nobody picking work
 * reads. `estimatedSeconds` still rides along on those surfaces, because it is a
 * scalar on the entity and genuinely answers "what is a 30m task I could take".
 */
const timingField = {
  predictionsAtStart: z.object({
    estimateSeconds: z.number().positive().nullable(),
    forecastSeconds: z.number().positive().nullable(),
  }).optional().describe("Completed leaf only. Predictions saved at first worker checkout, null when unavailable. Compare with exact timing.workSeconds."),
  timing: z.object(timingShape).describe("Estimate vs actual for this issue, derived at read time"),
  childrenTiming: z
    .record(z.string(), z.object(timingShape))
    .describe("Estimate vs actual per DIRECT child, keyed by child IDENTIFIER (e.g. STA-42)"),
};

/**
 * The review gate ON this issue (STA-143). A sibling of the issue for the same
 * reason `claim` is one — see `IssueGate` in core/types.ts.
 *
 * Present on every issue-bearing surface, resolved or not: "VP approved this an
 * hour ago" is exactly what a caller re-reading a ticket needs, and a gate that
 * disappeared the moment it was answered would leave no trace of the review.
 */
const gateReleasesSchema = z.array(z.object({
  id: z.string(), identifier: z.string(), title: z.string(), inherited: z.boolean(),
  state: z.enum(["unstarted", "claimed", "started", "completed"]), claimedBy: z.string().nullable(),
})).optional();

const gateShape = {
  state: z.enum(GATE_STATES).describe("pending = parked and queueing; approved / changes_requested = resolved"),
  owner: z.string().describe("The human who must act (or did)"),
  requestedBy: z.string().nullable(),
  requestedAt: z.string(),
  resolvedBy: z.string().nullable(),
  resolvedAt: z.string().nullable(),
};
type _GateShapeMatchesInterface = Expect<Equals<z.infer<z.ZodObject<typeof gateShape>>, IssueGate>>;

/** The gate this issue is QUEUED BEHIND — derived by walking ancestors, never stored. */
const queuedByShape = {
  identifier: z.string().describe("The nearest ancestor holding an unresolved gate"),
  owner: z.string().describe("Who must approve before this becomes pickable"),
};
type _QueuedByShapeMatchesInterface = Expect<
  Equals<z.infer<z.ZodObject<typeof queuedByShape>>, QueuedBy>
>;

/**
 * The pair, together, on every surface that carries either.
 *
 * They are complementary and a caller needs both to act: `gate` says "this row
 * is holding a queue", `queuedBy` says "this row is standing in one". At most
 * one is ever non-null for a given row, but which one it is changes the advice
 * completely — chase the owner, or wait for the row above you.
 */
const gateFields = {
  gate: z
    .object(gateShape)
    .nullable()
    .describe("The review gate on THIS issue; null when none was ever requested"),
  queuedBy: z
    .object(queuedByShape)
    .nullable()
    .describe(
      "The gate this issue is queued behind. NON-NULL means checkout_task will be refused with code `gated` — a human has to approve; retrying and waiting are equally useless.",
    ),
};

const followUpShape = {
  foundIn: z.string(), priority: priorityEnum, proximity: z.enum(FOLLOW_UP_PROXIMITIES), createdAt: z.string(),
};
const pickupFields = {
  band: z.enum(["plan", "follow_up", "unqueued"]),
  followUp: z.object(followUpShape).nullable(),
  ridesWith: z.string().nullable().describe("Identifier of the ticket this finding blocks"),
};
const inboxEntryShape = {
  ...pickupFields,
  band: pickupFields.band.nullable(),
  ...issueShape,
  unresolvedBlockers: z.array(z.string()),
  contractHolds: z.array(z.string()).optional(),
  ...claimField,
  ...gateFields,
  /**
   * The pickup queue's two numbers (STA-168). `position` is where the shared
   * resolver put this row in EFFECTIVE order — the number `next_task` and an
   * `out_of_order` refusal speak — and is null for a container, which is never a
   * pickup target. `planPosition` is where a human put it in the plan, or the
   * queued container it came from; null for unqueued work.
   */
  position: z.number().nullable(),
  planPosition: z.number().nullable(),
};

/** Same drift protection as issueShape, for the comment surface. */
const commentShape = {
  id: z.string(),
  issueId: z.string(),
  author: z.string(),
  authorType: z.enum(COMMENT_AUTHOR_TYPES),
  body: z.string(),
  idempotencyKey: z.string().nullable(),
  deletedAt: z.string().nullable(),
  createdAt: z.string(),
};
type _CommentShapeMatchesInterface = Expect<
  Equals<z.infer<z.ZodObject<typeof commentShape>>, IssueComment>
>;

const retractedCommentShape = {
  ...commentShape,
  deletedAt: z.string().nullable().describe("When it was retracted"),
  retractedBy: z.string().nullable(),
  retractionReason: z.string().nullable(),
};
type _RetractedCommentShapeMatchesInterface = Expect<Equals<Flat<z.infer<z.ZodObject<typeof retractedCommentShape>>>, Flat<RetractedComment>>>;
const retractedDocumentShape = {
  key: z.string(),
  title: z.string().nullable(),
  revision: z.number().int().describe("The revision that retracted it"),
  by: z.string().nullable(),
  at: z.string(),
  reason: z.string().nullable(),
  restores: z.number().int().nullable().describe("The revision a restore copies forward"),
};
/** What `get_task retracted: true` adds, one list per type of retracted output. */
const retractedOutputShape = {
  comments: z.array(z.object(retractedCommentShape)).describe("The newest retraction first"),
  documents: z.array(z.object(retractedDocumentShape)).describe("By key, without their text"),
};
type _RetractedDocumentShapeMatchesInterface = Expect<Equals<z.infer<z.ZodObject<typeof retractedDocumentShape>>, RetractedOutput["documents"][number]>>;

/** The trimmed row list_tasks returns — enough to choose a task, not the whole issue. */
const taskSummaryShape = {
  identifier: z.string(),
  title: z.string(),
  status: statusEnum,
  kind: kindSchema,
  priority: priorityEnum,
  assignee: z.string().nullable(),
  parentId: z.string().nullable(),
  /**
   * The scalar, not the whole timing object: "what is a 30m task I could take"
   * is a picking question, while rollups and per-status counts are an analysis
   * question that belongs on get_task.
   */
  estimatedSeconds: z.number().nullable(),
  ...claimField,
  // On the picking surface for the same reason `claim` is: "can I take this"
  // is the question list_tasks exists to answer, and a queued row is one an
  // agent must not even try.
  ...gateFields,
  voided: voidedShape,
};

const issueRefShape = { identifier: issueIdentifierSchema, draft: draftSchema, title: z.string(), status: statusEnum };
/** A finding and the ticket it was found in: a blocker while it blocks that ticket or a scope above it, else a follow-up. */
const findingRefShape = { ...issueRefShape, disposition: z.enum(["blocker", "follow-up"]) };

const documentMetaShape = {
  issueId: z.string(),
  key: z.string(),
  currentRevision: z.number(),
  title: z.string().nullable(),
  updatedAt: z.string(),
  instructions: z
    .boolean()
    .describe("The head revision is an instruction document: delivered to every ticket beneath this issue and to runs that take them"),
  body: z.string().optional().describe("Current revision body; only with include_documents"),
};

/** Where one instruction comes from (`core/instructions.ts`). */
const instructionSourceShape = {
  kind: z.enum(INSTRUCTION_SOURCE_KINDS).describe("self: this issue's own; parent: an ancestor's; milestone: the issue's milestone's; run: the run's own"),
  ref: z.string().nullable(),
  issueId: z.string().nullable(),
  title: z.string().nullable(),
  runId: z.string().nullable(),
};

/** One resolved instruction, proven equal to `ResolvedInstruction` below. */
const resolvedInstructionShape = {
  key: z.string(),
  revision: z.number().nullable(),
  title: z.string().nullable(),
  body: z.string(),
  author: z.string().nullable(),
  updatedAt: z.string().nullable(),
  source: z.object(instructionSourceShape),
  effective: z.boolean().describe("False when a nearer source sets the same key; follow the effective one"),
  shadowedBy: z.object(instructionSourceShape).nullable(),
};
type _ResolvedInstructionShapeMatchesInterface = Expect<Equals<z.infer<z.ZodObject<typeof resolvedInstructionShape>>, ResolvedInstruction>>;

/** A holder's worklog reminder on its progress writes: present only while the worklog is not current. */
const worklogField = {
  worklog: z
    .object({
      state: z.enum(["missing", "incomplete", "behind"]),
      tenureSince: z.string().describe("When your claim was taken; a worklog older than this is a predecessor's"),
      revision: z.number().int().nullable(),
      writtenAt: z.string().nullable(),
      author: z.string().nullable(),
      action: z.string().describe("What to do: checkpoint Done, Next and Files touched"),
    })
    .optional()
    .describe(
      "Present when you hold this ticket and its worklog is not current: missing for your tenure, incomplete, or behind (you kept working an hour past it). Call checkpoint now. Handing the ticket on (any move out of active work but a cancel, or release_task) is refused until it is current.",
    ),
};

const instructionsField = {
  instructions: z
    .array(z.object(resolvedInstructionShape))
    .describe(
      "Instruction documents that apply to this ticket, nearest first: its own, its parents' (nearest first), its milestone's, then the run's. On a key two sources share, the nearest wins (effective). Follow them for as long as you work the ticket.",
    ),
};

const flowVersionShape = { flowId: z.string(), name: z.string().nullable(), versionId: z.string(), number: z.number().nullable() };
const flowPlaceShape = z.object({ ...flowVersionShape, stage: z.string(), stageName: z.string().nullable() });
const flowSourceShape = z.object({ kind: z.string(), ref: z.string().nullable() });
const flowStageName = z.object({ id: z.string(), name: z.string() });
/** A ticket's place in its flow and the stage it is in (`core/flow-stage-block.ts`). Absent on a ticket that is on none. */
const ticketFlowField = {
  flow: flowPlaceShape.extend({
    source: flowSourceShape.nullable(),
    shadowed: z.array(z.object({ ...flowVersionShape, source: flowSourceShape })),
    round: z.number(), cap: z.number().nullable(), capExtra: z.number(), stateVersion: z.number(),
  }).optional().describe("Where the ticket is in the flow it is on: the pinned version, its stage and its round of the cap. Absent on a ticket that is on none"),
  flowChanged: z.object({ from: z.object(flowVersionShape), to: z.object(flowVersionShape), source: flowSourceShape }).optional()
    .describe("Another flow applies to the ticket now. It stays on `from` until a person moves it"),
  flowMoved: z.object({ by: z.string(), at: z.string(), from: flowPlaceShape.nullable(), to: flowPlaceShape }).optional()
    .describe("A person moved the ticket while you held it: work from `to`"),
  floorChanged: z.object({ stage: z.string(), gates: z.array(z.object({ id: z.string(), label: z.string() })) }).optional()
    .describe("The workspace asks for these gates at the ticket's stage beside the ones its version has. They hold for it too"),
  stage: z.object({
    id: z.string(), name: z.string().nullable(), kind: z.string().nullable(),
    instructions: z.string().nullable(), command: z.string().optional(), suggestedAgent: z.string().nullable(),
    reviewers: z.array(z.object({ id: z.string(), name: z.string(), suggestedAgent: z.string().nullable(), independence: z.string() })).nullable().optional(),
    newSession: z.boolean().describe("A review here counts only from another session, or another provider, than did the work"),
    waitsOn: z.string().nullable().describe("Why no agent takes it on: a person decides here, or the ticket is at its round cap. Stop there"),
    fix: z.array(z.object({ review: z.string(), number: z.number(), reviewer: z.string(), note: z.string().nullable(), unanswered: z.literal(true).optional() }))
      .describe("The findings to fix this round. unanswered: nobody has classified it yet (record_flow_evidence, type finding)"),
    gates: z.array(z.object({ gate: z.string(), label: z.string(), state: z.enum(["met", "missing", "unverifiable"]), message: z.string(), floor: z.literal(true).optional() }))
      .describe("What it takes to leave, as it stands now, each with what to do. Only met opens a gate"),
    outcomes: z.array(z.object({
      outcome: z.string(), command: z.string(), to: flowStageName.nullable(), person: z.boolean(), pastCap: z.object({ waitsOn: z.string().nullable() }).optional(),
      paths: z.array(z.object({ to: flowStageName.nullable(), when: z.array(z.string().nullable()) })).optional(),
    })).describe("What to record when the stage's work is over (record_flow_outcome): where each leads this ticket as it is now, and `paths` when conditions decide. person: only a person records it"),
    merge: z.enum(["person", "agent-when-gates-pass", "not-here"]).describe("Who merges the work. agent-when-gates-pass: you, at this stage, once every gate above is met. not-here: you, but at another stage"),
  }).optional().describe("The stage of its flow the ticket is in: do what `instructions` say, meet `gates`, then record one of `outcomes`. Absent on a ticket that is on no flow"),
};

/** One plan step (design/plan.md, "Plan steps"): derived, never claimed. */
const planStepShape = {
  ideaId: z.string(),
  title: z.string(),
  parentId: z.string().nullable(),
  parentTitle: z.string().nullable(),
  horizonId: z.string().nullable().describe("The horizon that carries the record; null only on a classify step of a record no horizon carries"),
  state: z.enum(IDEA_STATES),
  need: z.enum(PLAN_STEP_NEEDS),
  who: z.enum(["person", "agent", "nobody"]).describe("Who acts next; an agent takes only a step whose who is agent, and never scaffolds a waiting idea"),
  instruction: z.string(),
  questions: z.array(z.string()).optional().describe("answer_questions: the open questions, deferred ones left out"),
  missing: z.array(z.string()).optional().describe("write_plan and fix_plan: what the shaped gate names"),
  waitingOn: z
    .object({
      start: z.string().optional(),
      records: z.array(z.object({ id: z.string(), title: z.string(), state: z.enum(IDEA_STATES) })).optional(),
      parents: z.array(z.object({ id: z.string(), title: z.string(), maturity: z.enum(["raw", "exploring", "shaped", "dropped"]) })).optional(),
    })
    .optional()
    .describe("wait: the planned start it waits for, the records it depends on that have not shipped (those it or an idea above it is blocked by, and those its text names), and the ideas above it that are not shaped yet"),
};
type _PlanStepShapeMatchesInterface = Expect<Equals<z.infer<z.ZodObject<typeof planStepShape>>, PlanStep>>;
const planStepsField = z
  .array(z.object(planStepShape))
  .optional()
  .describe(
    "With planning on only: the plan steps of the horizons this answer concerns, in plan order (the scope's horizon, the horizon of the ticket answered and, unscoped, every queued horizon). Tickets come first; with none eligible take the first step whose who is agent and stop for the person on the rest. An idea is never claimable.",
  );

const instructionChangeShape = {
  seq: z.number(),
  ref: z.string().nullable(),
  issueId: z.string(),
  key: z.string(),
  revision: z.number().nullable(),
  instructions: z.boolean().describe("False when the document stopped being instructions or the ticket lost the key after a move"),
  actor: z.string().nullable(),
  at: z.string(),
};
type _InstructionChangeShapeMatchesInterface = Expect<Equals<z.infer<z.ZodObject<typeof instructionChangeShape>>, InstructionChange>>;

/** What get_task and list_files return. Never the bytes. */
const attachmentMetaShape = {
  id: z.string(),
  issueId: z.string(),
  filename: z.string(),
  mediaType: z.string(),
  size: z.number().int(),
  sha256: z.string(),
  author: z.string().nullable(),
  caption: z.string().nullable(),
  byteSync: z.enum(["inline", "local"]),
  createdAt: z.string(),
};

/** Mirrors hub.CrossBlockerState: status null + unresolvable = file not on this machine. */
const crossBlockerShape = {
  identifier: z.string(),
  workspace: z.string(),
  status: z.string().nullable(),
  resolved: z.boolean(),
  unresolvable: z.boolean(),
};
type _CrossBlockerShapeMatchesInterface = Expect<
  Equals<z.infer<z.ZodObject<typeof crossBlockerShape>>, CrossBlockerState>
>;

const linkedPullRequestShape = z.object({
  headSha: z.string().optional().describe("The head commit at the last read, when known"),
  mergedAt: z.string().optional(),
  mergeCommit: z.string().optional(),
  resourceId: z.string(),
  providerId: z.string(),
  ref: z
    .object({ providerId: z.string(), host: z.string(), scopeId: z.string(), containerId: z.string(), id: z.string(), kind: z.literal("pull_request") })
    .describe("The provider identity, as an external link's resource ref: which connection reads it"),
  key: z.string().describe("owner/repo#12"),
  url: z.string(),
  number: z.number().nullable(),
  state: z.string().nullable().describe("draft, open, merged or closed; null when no state was read on this machine or shared"),
  title: z.string().nullable(),
  checks: z
    .object({ state: z.enum(["passing", "failing", "pending"]), failing: z.array(z.string()), completedAt: z.string().nullable() })
    .nullable()
    .describe("The checks on the head commit at the last read; null for a merged or closed PR or a head with no checks"),
  fetchedAt: z.string().nullable(),
  linkedAt: z.string(),
});
/**
 * A pull request of a parent's subtree (core/subtree-pull-requests.ts): one per pull request,
 * however many tickets of the subtree it is linked on.
 */
const subtreePullRequestShape = linkedPullRequestShape.extend({
  own: z.boolean().describe("Linked on the parent itself; false when only its descendants carry it"),
  tickets: z
    .array(
      z.object({
        id: z.string(),
        identifier: z.string(),
        title: z.string(),
        childId: z.string().nullable().describe("The parent's direct child this ticket sits under: its own id for a direct child, null for the parent itself"),
      }),
    )
    .describe("Every ticket of the subtree it is linked on: the parent first when own, then in tree order"),
});
const subtreePullRequestsDescription =
  "A parent's pull requests and every descendant's, done and cancelled ones included: its own first, then its descendants' in tree order, each once with the tickets it is linked on";

/** Where Open in Staple may go for one item (core/ui-destinations.ts): every destination's link and the one used without asking. */
const openDestinationsShape = z
  .object({
    preferred: z
      .enum(["configured", "local", "tailnet"])
      .nullable()
      .describe("The option url carries: configured (STAPLE_UI_URL), local or tailnet; null when the reader chooses or there is none"),
    reason: z
      .enum(["off", "invalid", "choose", "unconfigured"])
      .nullable()
      .describe("Why nothing is preferred: off (STAPLE_UI_URL=off), invalid (an unusable STAPLE_UI_URL or config.json), choose (local and tailnet, no preference), unconfigured (tailnet preferred, no tailnet address); null when one is"),
    options: z
      .array(
        z.object({
          id: z.enum(["configured", "local", "tailnet"]),
          url: z.string().describe("This item's deep link there. Never carries a credential, token, signed query or fragment"),
          loopback: z.boolean().describe("True for a loopback address, which opens only on the computer running Staple"),
        }),
      )
      .describe("Every destination, tailnet before local; [] when the link is off or unusable"),
  })
  .describe("This item's link on every Open in Staple destination this machine is configured with");

/** The ticket card. show_ticket answers with it; checkout_task and the from-view gate tools carry it too, so the view never reads it back. */
const ticketCardShape = {
  workspace: z.string().describe("The workspace slug: the web UI's ws parameter"),
  identifier: issueIdentifierSchema,
  draft: draftSchema,
  title: z.string(),
  status: z.object({ id: z.string(), label: z.string(), category: z.string() }),
  kind: z.object({ id: z.string(), label: z.string() }),
  priority: z.string(),
  assignee: z.string().nullable(),
  criteria: z
    .array(z.object({ text: z.string(), mark: z.enum(["met", "unmet", "open"]) }))
    .describe("Acceptance criteria. A milestone's marks are its goal check; any other ticket's are its criteria's marks once one was marked, and until then met once it is done"),
  ...gateFields,
  decision: z
    .object({
      state: z.enum(["approved", "changes_requested"]),
      by: z.string().nullable().describe("Who the decision is recorded under"),
      via: z
        .string()
        .nullable()
        .describe("The view a person decided in (ticket_card, queue); null for an agent's approve_task / request_changes, the CLI or the web UI"),
      at: z.string(),
    })
    .nullable()
    .describe("How the gate was decided, while it stands decided; null while pending or never gated"),
  attempt: z
    .object({
      ordinal: z.number().int(),
      agent: z.string(),
      state: z.string(),
      current: z.boolean().describe("False when this is the newest ended attempt and none is open"),
      startedAt: z.string(),
      endedAt: z.string().nullable(),
      outcome: z.string().nullable(),
    })
    .nullable(),
  branch: z
    .object({ name: z.string(), base: z.string().nullable(), author: z.string(), at: z.string() })
    .nullable()
    .describe("The newest branch pointer comment (\"Branch pointer: branch <name>, base <sha>.\"), read apart"),
  timing: z.object({ estimatedSeconds: z.number().nullable(), elapsedSeconds: z.number().nullable() }),
  url: z
    .string()
    .nullable()
    .describe(
      "The web UI deep link on the preferred destination, <base>?ws=<slug>&issue=<REF>. The base is STAPLE_UI_URL, else the configured UI port on 127.0.0.1 or the tailnet address (config tailnetUrl) as config openDestination picks; null when STAPLE_UI_URL=off or unusable, or when both are configured and the reader chooses",
    ),
  destinations: openDestinationsShape,
  actions: z.object({
    approve: z.boolean(),
    requestChanges: z.boolean(),
    restoreComments: z.boolean().describe("The card offers Restore on each retracted comment: some are, and the retraction experiment is on"),
  }),
  pullRequests: z.array(linkedPullRequestShape).describe("The ticket's own linked pull requests, newest link last; [] when none"),
  subtreePullRequests: z.array(subtreePullRequestShape).nullable().describe(`${subtreePullRequestsDescription}; null on a ticket with no children`),
  description: z.string().nullable().describe("The ticket's description as stored; null when it has none"),
  comments: z
    .object({
      total: z.number().int().describe("How many comments the ticket has"),
      latest: z
        .array(
          z.object({
            id: z.string(),
            author: z.string(),
            authorType: z.string(),
            body: z.string().describe("The comment, cut at 2000 characters"),
            truncated: z.boolean().describe("The body was cut; list_comments has the whole comment"),
            at: z.string(),
          }),
        )
        .describe("The newest 5 comments, oldest first"),
      retracted: z
        .object({
          total: z.number().int(),
          latest: z.array(z.object({ id: z.string(), author: z.string(), at: z.string(), retractedBy: z.string().nullable(), retractedAt: z.string(), reason: z.string().nullable() })),
        })
        .describe("The comments retracted on the ticket: the count and the newest 5, the newest first, without their text (get_task retracted: true has it all)"),
    })
    .describe("The ticket's comments: the count and the newest few"),
  person: z
    .string()
    .nullable()
    .describe("The person on this machine (config humanName) a click in a view is recorded under; null when unset: a gate decision then falls to the gate's owner, a comment or edit from a view is refused"),
  voided: z
    .object({
      by: z.string().nullable(),
      at: z.string(),
      reason: z.string().nullable(),
      root: z.string().describe("The record to restore: this one, or the one it was voided with"),
      scaffoldUndone: z.string().nullable().describe("The idea to scaffold again when the scaffold that made it was undone, and no restore brings it back; else null"),
      restorable: z.boolean().describe("Whether the card offers Restore: the retraction experiment is on, and a restore brings it back"),
    })
    .nullable()
    .describe("Set on a voided record: a person declared it should never have existed. Do not work on it"),
  retracted: z
    .object({ documents: retractedOutputShape.documents, restore: z.boolean().describe("Whether the card offers Restore: the retraction experiment is on") })
    .optional()
    .describe("The documents retracted on the ticket; only when asked for with retracted. Its retracted comments are on comments.retracted"),
  asOf: z.string().describe("When the card was read: the snapshot time the card shows as its Refresh control"),
};
type _TicketCardShapeMatchesInterface = Expect<Equals<Flat<z.infer<z.ZodObject<typeof ticketCardShape>>>, Published<TicketCard>>>;

/** The queue lanes. show_queue answers with them; approve_gate_from_view from the queue carries them too. */
const queueLaneRowShape = {
  ...pickupFields,
  identifier: z.string(),
  title: z.string(),
  position: z.number().int().describe("1-based position in EFFECTIVE order, as next_task and staple queue next speak it"),
  planPosition: z.number().int().nullable().describe("The plan row this came from; null in the unqueued band"),
  path: z.array(z.string()).describe("The milestone, then the ancestor epics, outermost first"),
};

const queueLanesShape = {
  workspace: z.string().describe("The workspace slug: the web UI's ws parameter"),
  revision: z.number().int(),
  scope: z.object({ identifier: z.string(), title: z.string(), kind: z.string() }).nullable(),
  policy: z.enum(["advisory", "strict"]).describe("queue.policy: under strict, checkout_task takes only `expected`"),
  expected: z
    .object({ identifier: z.string(), title: z.string(), position: z.number().int() })
    .nullable()
    .describe("Under strict, the row checkout_task accepts now, checked against the WHOLE plan; null under advisory or when no plan row is ready"),
  next: z.string().nullable().describe("What next_task answers for the same scope: the first ready row"),
  ready: z
    .array(z.object({ ...queueLaneRowShape, takeable: z.boolean().describe("checkout_task accepts it now") }))
    .describe("Eligible rows in pickup order"),
  gated: z
    .array(
      z.object({
        identifier: z.string().describe("The ticket that carries the gate"),
        title: z.string(),
        state: z
          .enum(["pending", "changes_requested"])
          .nullable()
          .describe("pending waits on the owner; changes_requested on the rework asked for; null when no gate is recorded"),
        owner: z.string().nullable(),
        requestedBy: z.string().nullable(),
        requestedAt: z.string().nullable(),
        resolvedBy: z.string().nullable().describe("Who sent it back, while changes_requested"),
        resolvedVia: z
          .string()
          .nullable()
          .describe("The view a person sent it back from (ticket_card), while changes_requested; null for an agent"),
        behind: z
          .object({ identifier: z.string(), owner: z.string() })
          .nullable()
          .describe("An outer gate this gate's own ticket waits behind: approving this one moves its rows there"),
        holds: z.array(z.object(queueLaneRowShape)).describe("The queue rows this gate holds, in effective order; at most 20"),
        heldTotal: z.number().int().describe("How many rows it holds in all"),
        approve: z
          .boolean()
          .describe("The gate is active (pending or changes_requested): approve_task on `identifier` releases it (the view's Approve calls approve_gate_from_view)"),
      }),
    )
    .describe("Gated rows, grouped by the gate that holds them"),
  inProgress: z
    .array(
      z.object({
        ...queueLaneRowShape,
        heldBy: z.string(),
        idleSeconds: z.number().nullable(),
        attempt: z.object({ ordinal: z.number().int(), state: z.string(), startedAt: z.string() }).nullable(),
        milestoneCount: z.number().int(),
        lastMilestone: z.string().nullable(),
        timing: z.object({ estimatedSeconds: z.number().nullable(), elapsedSeconds: z.number().nullable() }),
      }),
    )
    .describe("Claimed rows, with who holds each and how its current attempt is going"),
  blocked: z.array(z.object({ identifier: z.string(), title: z.string(), blockers: z.array(z.string()) })),
  unavailable: z.array(z.object({ identifier: z.string(), title: z.string(), status: z.string() })),
  totals: z
    .object({
      ready: z.number().int(),
      gated: z.number().int(),
      gates: z.number().int(),
      inProgress: z.number().int(),
      blocked: z.number().int(),
      unavailable: z.number().int(),
    })
    .describe("Each lane's full length in tickets (gates: how many gates hold the gated ones); a lane carries at most 20 entries"),
  asOf: z.string(),
  url: z
    .string()
    .nullable()
    .describe("The web UI's queue page for this workspace, <base>?ws=<slug>&view=queue, the base as on show_ticket; null when STAPLE_UI_URL=off or unusable, or when both local and tailnet are configured and the reader chooses"),
  destinations: openDestinationsShape,
};
type _QueueLanesShapeMatchesInterface = Expect<Equals<z.infer<z.ZodObject<typeof queueLanesShape>>, QueueLanes>>;

/**
 * Idempotent writes say so. `replayed: true` means the key had been used before
 * and this is the ORIGINAL row — the retry was absorbed, nothing was written
 * twice. Always present (false on a fresh write) so a caller can branch on it
 * without distinguishing "absent" from "false".
 */
const replayedShape = {
  replayed: z
    .boolean()
    .describe("True when an idempotency key replayed an earlier write; false when this call wrote."),
};

for (const spec of [
  { name: "integration_read", actions: INTEGRATION_READ_ACTIONS, readOnly: true,
    description: "Read local provider connections with their last known health and the gh accounts this machine is already signed in to (detected), check health (cached for pollIntervalSeconds; force=true probes now; a failure is a state, not an error), discover repositories, search provider issues/PRs, resolve exact URLs, preview migration matches, list links or get batched counts. Search never creates execution work. Without a connection, cached context remains readable. Pass connectionId for live reads." },
  { name: "integration_write", actions: INTEGRATION_WRITE_ACTIONS, readOnly: false,
    description: "Link or unlink provider issues and PR references, refresh cached context, create local work from an issue with a requestKey, explicitly share source context, set an explicit PR stack, or discover: find the pull requests whose head is each open ticket's branch (or ref's; see set_branch) in the GitHub repositories mapped to the workspace, link them, and read the tickets' open linked PRs again for state and checks. Discover never changes a ticket's status, and a connection that is not working is reported in failures, not thrown. Linking needs ref and confirmed=true; create requires additionalWork=true when matches already exist. No remote writes or PR operations." },
  { name: "configure_integration", actions: INTEGRATION_CONFIG_ACTIONS, readOnly: false,
    description: "Configure or remove a machine-local integration. GitHub uses host/account and existing gh authentication. Linear uses providerId linear and credentialEnv naming a server-side personal API key environment variable; the key's user and organization UUIDs are read and saved, and an optional account (user UUID) and scopeId (organization UUID) are checked against the key and refuse any other. A missing or rejected key is refused with the health state and action in detail.state and detail.action. Azure DevOps uses providerId azure_devops, organization (the dev.azure.com/<organization> name, or an Azure DevOps Server collection path with host set to the Server host) and credentialEnv naming a server-side personal access token variable; account and scopeId are read from the token when omitted, and integration_read action organizations lists the organizations or collections the token reaches. ClickUp uses providerId clickup, scopeId the numeric workspace id, and credentialEnv naming a server-side personal API token environment variable; the token's user is read and bound, and an optional account (expected user id) refuses any other. monday.com uses providerId monday and credentialEnv naming a server-side personal API token environment variable; the token's user id, account id and <slug>.monday.com address are read and saved, an optional account (user id) and scopeId (account id) refuse any other, and boards (containerKind board) are its sources. Jira Cloud uses providerId jira, host naming the Atlassian site (acme or acme.atlassian.net), email naming the Atlassian account the API token belongs to, and credentialEnv naming a server-side API token environment variable; the site's cloud id and the token's account id are read and saved, an optional account (account id) and scopeId (cloud id) refuse any other, and projects are its sources (search them by key, like ENG-123, with containerId the cloud id). connectionId edits a binding. Only a person connects or edits a plugin provider. Never pass secret values." },
] as const) {
  server.registerTool(spec.name, {
    description: spec.description,
    inputSchema: { ...integrationCommandSchema.omit({ action: true }).shape, action: z.enum(spec.actions), ws: wsSchema },
    outputSchema: { result: z.unknown() },
    annotations: { title: spec.name === "integration_read" ? "Read integrations" : spec.name === "integration_write" ? "Update external links" : "Configure integration", readOnlyHint: spec.readOnly, ...(spec.readOnly ? { idempotentHint: true } : { destructiveHint: false }), openWorldHint: spec.name !== "configure_integration" },
  }, async ({ ws, ...command }) => {
    try {
      // The fields name environment variables that a program Staple did not write will read.
      if (command.action === "configure" && command.providerId?.includes("/"))
        throw new StapleError("forbidden", "A person connects a plugin provider, in Settings > Integrations or with staple integrations configure --provider " + command.providerId + ". Existing connections can be read, mapped, searched and linked here.");
      return ok({result: await new IntegrationOperations(storeFor(ws), { workspaces: () => { try { return hubWorkspaces(storeFor, sharedHub()); } catch { const store = storeFor(ws); return [{ slug: store.slug, store }]; } } }).execute({ ...command, actor: command.actor ?? process.env.STAPLE_AGENT })}); }
    catch(error) { return fail(error); }
  });
}

server.registerTool(
  "inbox",
  {
    description:
      "Ready work in EFFECTIVE pickup order, dependency-aware. `ready` is not a presentation sort you may re-rank: it is the pickup queue resolved — the plan a human wrote, with every queued container expanded to its open leaf work, then the optional follow_up band, then remaining unqueued work in the ordinary sort (in_progress -> in_review -> todo -> backlog). Each entry carries its effective `position`, and a row the plan reaches carries `planPosition` too; `list_queue` shows the raw plan beside it. Three buckets: `ready` (take the FIRST one, or call next_task), `queued` (a HUMAN must approve a gate above it — checkout_task is refused with code `gated`, and retrying or waiting will not help), and `blocked` (waiting on other WORK, with its unresolved blockers). Start every session here. Paginated: the three buckets partition ONE page of open issues, so a page can be entirely one of them.",
    inputSchema: {
      assignee: z.string().optional().describe("Filter to one assignee (e.g. your agent name)"),
      mine: z
        .boolean()
        .optional()
        .describe("Shared workspaces: leave out work assigned to ANOTHER member (yours, unassigned and agents' stay). Refused with validation when this machine has no member list"),
      limit: limitSchema(ISSUE_PAGE_LIMITS),
      cursor: cursorSchema,
      ws: wsSchema,
    },
    outputSchema: {
      ready: z.array(z.object(inboxEntryShape)),
      queued: z
        .array(z.object(inboxEntryShape))
        .describe(
          "Gate-held work: entries with `queuedBy` are waiting on the gate it names; an entry with a pending `gate` and no `queuedBy` IS the gate. Never ready.",
        ),
      blocked: z.array(z.object(inboxEntryShape)),
      ...pageTailShape,
    },
    annotations: { title: "Inbox: ready work", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ assignee, mine, limit, cursor, ws }) =>
    run(() => {
      const window = pageWindow({ t: "inbox", ws, assignee, ...(mine ? { mine } : {}) }, { limit, cursor }, ISSUE_PAGE_LIMITS);
      const store = storeFor(ws);
      const excludeAssignees = mine ? store.otherMemberAssignees(requireMineLens(store.members(), "mine")) : undefined;
      const { ready, queued, blocked, hasMore } = store.inbox(assignee, window, excludeAssignees);
      const claims = store.claimActivityFor([...ready, ...queued, ...blocked].map((i) => i.id));
      // `gate`/`queuedBy` already ride on the entries — store.inbox() computes
      // them as part of the bucketing decision, so there is nothing to re-derive
      // here and no way for the bucket and the field to disagree.
      const withClaim = <T extends { id: string }>(entry: T) => ({
        ...entry,
        claim: claims.get(entry.id) ?? null,
      });
      return {
        ready: ready.map(withClaim),
        queued: queued.map(withClaim),
        blocked: blocked.map(withClaim),
        nextCursor: nextCursorFor(
          window,
          ready.length + queued.length + blocked.length,
          hasMore,
        ),
        hasMore,
      };
    }),
);

server.registerTool(
  "list_tasks",
  {
    description:
      "List issues in this workspace with optional filters (open issues by default), newest-relevant first. Paginated: pass nextCursor back with the SAME filters to continue.",
    inputSchema: {
      status: z.array(statusEnum).optional(),
      kind: z.array(kindSchema).optional().describe("Restrict to these kinds, e.g. [\"epic\"]"),
      assignee: z.string().optional(),
      q: z
        .string()
        .optional()
        .describe(
          "Case-insensitive substring match on what is written on a ticket: title, identifier, description, assignee, labels, acceptance criteria, comments and current documents (plan, worklog, ...)",
        ),
      include_resolved: z.boolean().optional(),
      mine: z
        .boolean()
        .optional()
        .describe("Shared workspaces: leave out work assigned to ANOTHER member (yours, unassigned and agents' stay). Refused with validation when this machine has no member list"),
      voided: z
        .boolean()
        .optional()
        .describe("List the voided records instead, whatever their status, ideas included, each with who voided it, when and why: for finding what was taken out by mistake, never for work or context. No other argument lists one, include_resolved included"),
      limit: limitSchema(ISSUE_PAGE_LIMITS),
      cursor: cursorSchema,
      ws: wsSchema,
    },
    outputSchema: { items: z.array(z.object(taskSummaryShape)), ...pageTailShape },
    annotations: { title: "List tasks", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ status, kind, assignee, q, include_resolved, mine, voided, limit, cursor, ws }) =>
    run(() => {
      const window = pageWindow(
        // `mine` and `voided` join the cursor key only when set, so an existing cursor stays valid.
        { t: "list_tasks", ws, status, kind, assignee, q, include_resolved, ...(mine ? { mine } : {}), ...(voided ? { voided } : {}) },
        { limit, cursor },
        ISSUE_PAGE_LIMITS,
      );
      const store = storeFor(ws);
      return store.readScope(() => {
        const excludeAssignees = mine ? store.otherMemberAssignees(requireMineLens(store.members(), "mine")) : undefined;
        const { items, hasMore } = store.listIssuesPage(
          { status, kind, assignee, q, includeResolved: include_resolved, voided, ...(excludeAssignees ? { excludeAssignees } : {}) },
          window,
        );
        // One batched query per fact for the whole page, never one per row.
        const ids = items.map((i) => i.id);
        const claims = store.claimActivityFor(ids);
        const gates = store.gateFor(ids);
        const queued = store.queuedByFor(ids);
        return {
          items: items.map((i) => ({
            identifier: i.identifier,
            title: i.title,
            status: i.status,
            kind: i.kind,
            priority: i.priority,
            assignee: i.assignee,
            parentId: i.parentId,
            estimatedSeconds: i.estimatedSeconds,
            claim: claims.get(i.id) ?? null,
            gate: gates.get(i.id) ?? null,
            queuedBy: queued.get(i.id) ?? null,
            ...(i.voided ? { voided: i.voided } : {}),
          })),
          nextCursor: nextCursorFor(window, items.length, hasMore),
          hasMore,
        };
      });
    }),
);

/** An issue's criteria with their marks (`criterion-marks.ts`): a ticket's `criteriaMarks`, and the criteria half of a milestone's goal. */
const criteriaMarksShape = {
  criteria: z.array(
    z.object({
      position: z.number().describe("1-based"),
      text: z.string(),
      verdict: z.enum(CRITERION_VERDICTS).describe("What the mark is worth now; unknown unless one stands"),
      marked: z.enum(CRITERION_VERDICTS).nullable().describe("What was marked; differs from verdict when the mark no longer stands"),
      evidence: z.array(
        z.object({
          kind: z.enum(EVIDENCE_KINDS),
          value: z.string(),
          ref: z.string().nullable(),
          document: z.string().nullable(),
          target: z.string().optional().describe("The attachment id, or <ref>@<revision> for a revision"),
          status: z.string().nullable(),
          holds: z.boolean().describe("A ticket while done, a document or file while it exists, anything else always"),
          problem: z.string().nullable(),
          lapsed: z.boolean().describe("Does not hold now but did since the mark"),
        }),
      ),
      note: z.string().nullable(),
      markedBy: z.string().nullable(),
      markedAt: z.string().nullable(),
      runId: z.string().nullable(),
      why: z.string().nullable().describe("Why the verdict is unknown over a mark, or that nothing was marked"),
      criterionId: z.string().optional().describe("A milestone checkpoint's"),
      waitingOn: z.array(z.string()).optional().describe("A milestone checkpoint's"),
      toReverify: z.boolean().optional().describe("A milestone checkpoint's: a source it was judged against moved"),
    }),
  ),
  counts: z.object({ met: z.number(), unmet: z.number(), unknown: z.number(), total: z.number() }),
  met: z.boolean().describe("Every criterion met"),
  cleared: z
    .array(z.object({ criterion: z.string(), verdict: z.enum(CRITERION_VERDICTS), markedBy: z.string(), markedAt: z.string(), reason: z.enum(["removed", "superseded"]) }))
    .optional()
    .describe("Marks that count for nothing: judged while another device removed the criterion, or replaced by a later one"),
};

server.registerTool(
  "get_task",
  {
    description:
      "Full context for one issue: the issue, ancestors (the why), children, blockers/dependents, latest 20 comments (when commentPage is present, use list_comments for history), document list, file metadata, and cross-workspace blockers. Pass include_documents to inline document bodies. File bytes are never included. " +
      COORDINATION_GUIDANCE,
    inputSchema: {
      ref: refSchema,
      include_documents: z
        .boolean()
        .optional()
        .describe("Inline the current body of every document (default false: metadata only)"),
      retracted: z
        .boolean()
        .optional()
        .describe("Add `retracted`: what was retracted on this issue, with who, when and why. Somebody took it back as mistaken: never act on it"),
      run_id: z
        .string()
        .optional()
        .describe("A run (full id or 8+ character prefix): its own instructions are added to `instructions`, last. continue_run's take already carries them"),
      records_before: z.number().int().positive().optional().describe("Read the page of flowRecords before this one: its flowRecords.page.before"),
      ws: wsSchema,
    },
    outputSchema: {
      issue: z.object(issueShape),
      ancestors: z.array(z.object(issueShape)),
      children: z.array(z.object(issueShape)),
      blockedBy: z.array(z.object(issueRefShape)),
      blocks: z.array(z.object(issueRefShape)),
      foundIn: z
        .object(findingRefShape)
        .nullable()
        .describe("The ticket this one was filed from as a finding, with its disposition; null when it is not a finding"),
      findings: z
        .array(z.object(findingRefShape))
        .describe("Tickets filed for findings in this one, oldest first, each a blocker or a follow-up"),
      scaffoldedFrom: z
        .object(scaffoldedFromShape)
        .nullable()
        .describe("The idea and breakdown row Scaffold made this ticket from; null for any other ticket, and while planning is not set up"),
      sparkedBy: z
        .object(sparkedByShape)
        .nullable()
        .describe("On an idea (or the epic it became): the ticket whose work sparked it; null when none was named, and while planning is not set up"),
      sparked: z
        .array(z.object(sparkedIdeaShape))
        .describe("The ideas this ticket's work sparked, oldest first; [] while planning is not set up"),
      comments: z.array(z.object(commentShape)),
      gateReleases: gateReleasesSchema,
      commentPage: z.object({ total: z.number(), before: z.number() }).optional(),
      pages: z.array(z.object({
        name: z.string(), title: z.string(), state: z.enum(["active", "archived", "retracted"]),
        linkKind: z.enum(["live", "pinned"]), revision: z.number(), revisionId: z.string(),
        latestRevision: z.number(), behind: z.number(), changeSummary: z.string().nullable(),
        retractedReason: z.string().optional(), tokens: z.number(),
      }).strict()).optional().describe("Linked page metadata only, even with include_documents. Read text with get_page."),
      documents: z.array(z.object(documentMetaShape)),
      attachments: z
        .array(z.object(attachmentMetaShape))
        .describe("Files on this issue. Metadata only; the bytes are a separate call."),
      ...instructionsField,
      ...ticketFlowField,
      ...flowRecordsField,
      criteriaMarks: z
        .object(criteriaMarksShape)
        .optional()
        .describe("The acceptance criteria with their marks (mark_criterion). Absent while none was marked, and on a milestone, whose goal get_milestone carries"),
      crossBlockers: z
        .array(z.object(crossBlockerShape))
        .describe("Hard blockers across workspaces. Unreadable producers still hold the ticket."),
      coordination: z.object({
        ...guidanceShape,
        overlaps: overlapsSchema.optional(),
        agreementRevoked: z.array(z.record(z.unknown())).optional(),
        releaseRequested: progressFeedbackShape.releaseRequested,
        execution: z.enum(["Not started", "Running", "Done", "Stopped"]).optional(),
        dependencies: z.enum(["Clear", "Waiting", "Blocked"]).optional(),
        waitingOn: z.array(z.string()).optional(),
        contracts: z.array(z.string()).optional(),
      }).optional().describe("Execution and dependency verdicts, with hard blockers separate from contract holds."),
      ...claimField,
      ...gateFields,
      ...timingField,
      attempts: z
        .object({
          current: z.record(z.string(), z.unknown()).nullable(),
          last: z.record(z.string(), z.unknown()).nullable(),
          count: z.number(),
        })
        .describe(
          "Execution attempts on this issue, worker lane, as they read now: the effectively open one, the newest ended one, and how many. list_attempts pages them all.",
        ),
      orchestration: z
        .object({
          current: z.record(z.string(), z.unknown()).nullable(),
          count: z.number(),
        })
        .describe(
          "The orchestrator lane on this issue (design/timing-semantics.md): the effectively open orchestrator attempt, and how many. Opened only by record_attempt_event event=open role=orchestrator; never part of workSeconds.",
        ),
      planSummary: z
        .object(planSummaryShape)
        .nullable()
        .describe(
          "The certified plan of a parent: total labor, estimate coverage and critical path, as compare_plans reports them. Null for an issue with no children, whose plan is its own estimate on timing.",
        ),
      subtreePullRequests: z
        .array(subtreePullRequestShape)
        .optional()
        .describe(`${subtreePullRequestsDescription}. Absent on an issue with no children`),
      retracted: z.object(retractedOutputShape).optional().describe("With retracted: true only"),
    },
    annotations: { title: "Get task context", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, include_documents, retracted, run_id, records_before, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      await primeReviewContext(store, ref);
      return store.readScope(() => {
        const context = store.context(ref, {
          includeDocuments: include_documents,
          runId: run_id === undefined ? null : store.runs().get(run_id).id,
          recordsBefore: records_before,
          readers: workspaceCache.peerReaders(),
        });
        return {
          ...context,
          ...taskPages(store, context.issue.id),
          ...store.agentContextCoordination(context.issue),
          claim: store.claimActivity(context.issue.id),
          /*
           * NO `kindAppearance` HERE, unlike `staple show --json` (R5e, STA-185).
           *
           * Not an oversight and not a disagreement about what an agent needs: this
           * payload is held byte-equal to /api/agent-context by the test below, and the
           * pane's whole claim is that it shows exactly what an agent receives. A field
           * added here alone would break that claim, and the appearance an agent would
           * use it for is already one `list_kinds` call away — a record about the KIND,
           * fetched once, not repeated on every issue payload.
           */
          // Expression-for-expression identical to the /api/agent-context handler
          // in src/ui/server.ts — test/ui-agent-context.test.ts asserts deep
          // equality between the two, so these two lines must be added in both
          // places or in neither.
          gate: store.gate(context.issue.id),
          queuedBy: store.queuedBy(context.issue.id),
          ...store.detailTiming(context.issue.id),
          attempts: store.attemptSummary(context.issue.id),
          orchestration: store.orchestrationSummary(context.issue.id),
          planSummary: store.planSummary(context.issue.id),
          ...subtreePullRequestsField(store, context.issue.id),
          ...(retracted ? { retracted: store.retractedOutput(context.issue.id) } : {}),
        };
      });
    }),
);

server.registerTool(
  "explain_blockers",
  {
    description: "Why a ticket is blocked. Each path starts at the ticket and follows open blockers to a root with its status and owner. Stops at cycles and other workspaces. An empty list with truncated false means no open blockers. Same as staple explain <ref> --json.",
    inputSchema: { ref: refSchema, ws: wsSchema },
    outputSchema: {
      identifier: z.string(),
      chains: z.array(z.object({
        path: z.array(z.string()),
        end: z.enum(["root", "cycle", "external", "unavailable", "limit"]),
        title: z.string().nullable(),
        status: z.string().nullable(),
        owner: z.string().nullable(),
        workspace: z.string(),
      })),
      truncated: z.boolean(),
    },
    annotations: { title: "Explain blockers", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, ws }) => run(() => {
    const store = storeFor(ws);
    return store.readScope(() => explainBlockers(store, ref, workspaceCache.peerReaders()));
  }),
);

server.registerTool(
  "compare_plans",
  {
    description:
      "Compare named issues (epics) as plans, with no tree dump. Per ref: labor (total labor, every planned unit once: an issue's own estimate over its descendants, never both; a cancelled issue's own estimate excluded, live work beneath it still counted), coverage (planned of units, unplanned refs; partial means a lower bound, never a silent 0), criticalPath (the PLANNED path: the longest blockedBy chain inside the subtree weighted by estimate, done units included, parallel branches taking the max, plus blockers from outside the subtree listed separately) and remainingPath (the longest chain over the same graph, with done units weighing 0; it can follow a different chain). exceedsLabor flags a path longer than an own estimate. overlaps names a ref that lies inside another ref, whose labor must not be added to it. Same payload as `staple compare <ref> <ref> --json`.",
    inputSchema: {
      refs: z.array(z.string()).min(1).max(20).describe("1 to 20 issue identifiers or ids"),
      ws: wsSchema,
    },
    outputSchema: comparePlansShape,
    annotations: { title: "Compare plans", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ refs, ws }) => run(() => storeFor(ws).comparePlans(refs)),
);

server.registerTool(
  "timing_quality",
  {
    description:
      "How much of a population's timing can be trusted, for analytics filtering (design/timing-semantics.md, \"Quality states\"). Every timing record has exactly one quality state with the reasons that produced it: work (the estimate ratio's actual) is exact, timing-floor (under 60 s: quick, and little more), approximate (sparse, capture_gap, contested, partial, ...), reconstructed (backfilled before capture) or missing; wall is exact, approximate or missing. Eligible population, the denominator of every coverage figure: the leaves resolved done in the filter. Returns counts and coverage per state, how many records carry each reason, the estimate ratio over done issues with their own estimate and no estimated descendant (exact records only, and over the admitted states), and the eligible records themselves, bounded and cursored. include names the states kept (default all) and exclude the states dropped; a record is kept only when its state and the level of every reason it carries are kept, so exclude [\"approximate\"] also drops a reconstructed record that is sparse, and include [\"exact\"] is exact records only. exclude_reasons drops records carrying a reason code whatever their state (e.g. [\"sparse\"]). Dropped records leave items and the admitted ratio; counts and coverage never change, and nothing is dropped by default, so timing-floor records stay listed. Same payload as `staple timing quality --json`.",
    inputSchema: {
      kind: z.array(z.string()).optional().describe("Only these kinds"),
      parent: z.string().optional().describe("Only issues beneath this issue (identifier or id)"),
      since: z.string().optional().describe("Resolved at or after: an ISO-8601 instant, or a duration meaning that long ago (7d, 12h)"),
      include: z.array(z.string()).optional().describe("Work states the analysis keeps (default all): a record is kept only when its state and the level of every reason it carries are kept. [\"exact\"] is exact records only; [\"exact\", \"reconstructed\"] adds reconstructed records with nothing approximate, missing or under a minute about them"),
      exclude: z.array(z.string()).optional().describe("Work states to drop from the analysis: every record whose state or any reason is at that level (exclude approximate also drops a reconstructed record that is sparse). missing, reconstructed, approximate, timing-floor, exact"),
      exclude_reasons: z.array(z.string()).optional().describe("Reason codes to drop from the analysis, whatever the record's state: sparse, capture_gap, timing_floor, ..."),
      limit: z.number().optional().describe("Records listed: a positive integer, default 50, at most 500 (a larger value is clamped)."),
      cursor: z.string().optional().describe("Opaque cursor from the previous page's nextCursor, with the same other arguments."),
      ws: wsSchema,
    },
    outputSchema: {
      asOf: z.string(),
      filter: z.record(z.string(), z.unknown()),
      population: z.record(z.string(), z.unknown()),
      work: z.record(z.string(), z.unknown()),
      wall: z.record(z.string(), z.unknown()),
      ratio: z.record(z.string(), z.unknown()),
      excluded: z.record(z.string(), z.unknown()),
      items: z.array(z.record(z.string(), z.unknown())),
      truncated: z.boolean().describe("Stated, never inferred: true when more records follow this page."),
      nextCursor: z.string().nullable(),
    },
    annotations: { title: "Timing quality", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ kind, parent, since, include, exclude, exclude_reasons, limit, cursor, ws }) =>
    run(() => storeFor(ws).timingQuality({ kind, parent, since, include, exclude, excludeReasons: exclude_reasons, limit, cursor })),
);

server.registerTool(
  "calibration_cohorts",
  {
    description:
      "Calibration cohorts: how long work of a class takes against its estimate, from trusted samples only (design/timing-semantics.md, \"Calibration cohorts\"). Samples are done issues with their own estimate and no estimated descendant whose work is exact; approximate, timing-floor and missing records are never samples, and are counted under excluded. Each sample divides its workSeconds by the first worker attempt's estimateAtStart, else the current estimate, and says which. A cohort key is kind, priority, workType (label type:<x>), area (label area:<x>) and model (the worker attempts' harness model; unknown when none). A key with fewer than method.minSamples (5) samples falls back, dropping model, then area, then work type, then priority, then kind, to the first class with enough; each cohort reports the level read, the path with the count at each level, n, coverage (samples over the eligible issues in the class, denominator named), the median and pooled ratio, the median workSeconds, bounded member refs and the exclusions by state and reason. include [\"reconstructed\"] adds backfilled history as a separate set with its own cohorts, never pooled with exact. snapshot.id identifies the data the report came from: the same data gives the same id on every device. list \"samples\" lists the samples instead of the cohorts. Confidence ranges (design/timing-semantics.md, \"Confidence ranges\"): ratio and workSeconds each carry quantiles p10/p25/p50/p75/p90 (the lower quantile, index floor(p(n-1))), a distribution-free order-statistic interval for each at method.confidence (0.9), and bounds, the prediction interval for one more sample; every interval states the confidence it reaches and reached=false below the target, never a wider claim. tail tests ln(ratio) for a heavy tail from 10 samples (modified z-score over 3.5, and more than ln 1.05 from the median, on at least 3 samples and 5% of them); a heavy-tailed cohort's ratio.expected is the pooled ratio clipped at the fences (fence_clipped_pooled), never the mean, and it reads low on that class. floors lists the class's timing-floor members (work under 60s, never samples): more floors than samples, with at least 5 of the two, reads floor_dominated. warnings is a closed list: small_sample, bounds_below_confidence, quantile_below_confidence, fallback_used, heavy_tail, floor_dominated, floors_excluded, reconstructed_only, no_samples. for [refs] adds forecasts: per issue and evidence set, the cohort its key reads times its own estimate (seconds p10..p90, bounds, expected), state floor for a floor-dominated class (expected 60s, floor_bound), with the cohort's warnings; an issue with no attempt yet matches any model unless model pins one. Along a path only expected.seconds adds: quantiles and bounds of a sum are not the sums of quantiles or bounds. Same payload as `staple calibrate --json`.",
    inputSchema: {
      kind: z.array(z.string()).optional().describe("Only these kinds"),
      priority: z.array(z.string()).optional().describe("Only these priorities"),
      parent: z.string().optional().describe("Only issues beneath this issue (identifier or id)"),
      since: z.string().optional().describe("Resolved at or after: an ISO-8601 instant, or a duration meaning that long ago (7d, 12h)"),
      include: z.array(z.string()).optional().describe("Evidence sets beyond exact, which is always read: [\"reconstructed\"] adds reconstructed history (with nothing approximate, missing or under a minute about it) as its own cohorts"),
      list: z.enum(["cohorts", "samples"]).optional().describe("What items lists: cohorts (default) or samples"),
      limit: z.number().optional().describe("Rows listed: a positive integer, default 50, at most 500 (a larger value is clamped)."),
      cursor: z.string().optional().describe("Opaque cursor from the previous page's nextCursor, with the same other arguments."),
      for: z.array(z.string()).optional().describe("Issues (identifier or id) to forecast a duration for: forecasts lists one per issue and evidence set. An issue with no worker attempt yet matches any model"),
      model: z.string().optional().describe("With for: the model the work will run on, pinned in each forecast's key (as --model on checkout names it)"),
      ws: wsSchema,
    },
    outputSchema: {
      asOf: z.string(),
      filter: z.record(z.string(), z.unknown()),
      snapshot: z.record(z.string(), z.unknown()).describe("{id, algorithm, repositoryId, members, samples}: the identity of the data the report came from"),
      method: z.record(z.string(), z.unknown()),
      population: z.record(z.string(), z.unknown()),
      sets: z.array(z.record(z.string(), z.unknown())),
      list: z.enum(["cohorts", "samples"]),
      items: z.array(z.record(z.string(), z.unknown())),
      forecasts: z.array(z.record(z.string(), z.unknown())).describe("One duration forecast per issue in for and per evidence set read; empty without for"),
      truncated: z.boolean().describe("Stated, never inferred: true when more rows follow this page."),
      nextCursor: z.string().nullable(),
      missing: z.record(z.string(), z.string()),
    },
    annotations: { title: "Calibration cohorts", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ kind, priority, parent, since, include, list, limit, cursor, for: forecast, model, ws }) =>
    run(() => storeFor(ws).calibration({ kind, priority, parent, since, include, list, limit, cursor, for: forecast, model })),
);

server.registerTool(
  "forecast",
  {
    description:
      "Forecast an issue's completion and, separately, what that work costs this machine's provider budget (design/timing-semantics.md, \"Forecasts\"). completion: the certified plan's units beneath ref (a leaf is its own unit), each forecast from its calibrated duration (the exact set, the class calibration_cohorts for [ref] reads) less the work already done: done units weigh 0, units in review or gated weigh 0 and are listed (review waits and rework are not forecast), a unit with no samples, no estimate or worked past every sample of its class is unknown, never 0, and turns sums partial. labor is the remaining work added; path is the longest dependency chain of remaining work (effort along the chain, not calendar time). expectedSeconds adds each unit's expected remainder (the calibrated figure when unworked, the mean of the admissible remainders once work has started); simulated is from resampling each unit's class sample ratios (conditioned on the unit not being done) with a fixed seed (method.seed, method.draws), so the same data reads the same everywhere: mean, p10/p50/p90 and band (p5-p95, nominal 0.9). confidence.achieved is the lowest prediction-bounds confidence of the classes drawn from; label high/medium/low with reasons; warnings carry the calibration warnings and unknown_units, beyond_class_range, overrun, few_admissible, awaiting_review, independent_draws, dependency_cycle, unresolved_outside_blockers. budget (machine-local, never blended with completion): per account and limit, the current window's high-water remainingPercent, resetsAt, pace (%/hour of wall clock over the window's readings), exhaustion at that pace before or after the reset, workRate (%/work-hour: the window's rise over the union of this workspace's worker attempt spans, per hour of their work, so concurrent attempts count once, spans with another session's readings or a reading naming no session (shared_use) left out when unshared ones exist, sparse edge readings flagged; its own bootstrap band and confidence), otherUse (%/hour outside those spans, from at least 30 minutes and 2 readings there, with a confidence; withOtherUse adds it only for the hours the work is not running), and for the remaining labor run serially from now through the reset and the windows after it: consumedPercent, beforeResetPercent, remainingAtResetPercent, outlastsResetProbability, exhaustionProbability, and reserve.breachProbability (the work alone, any window it runs in), currentWindowBreachProbability and withOtherUse. completion.settled is false while a unit is in review; completion.review lists those units. reserve is a parameter; without it a provisional default applies and says so (the admission policy will define it). A stale, elapsed or sliding window, no attempt burn or unknown labor reads null with the reason in missing (input_missing lists missingInputs), never 0. snapshot.id identifies the completion inputs (the same on every device, over calibration snapshot.id); snapshot.budget.id this machine's budget data. Same payload as `staple forecast <ref> --json`.",
    inputSchema: {
      ref: refSchema,
      reserve: z.union([z.string(), z.number()]).optional().describe("The protected reserve, a percent of each limit (20 or \"20%\"); a provisional default otherwise"),
      account: z.string().optional().describe("Only this provider account's budget"),
      model: z.string().optional().describe("The model the work will run on, pinned in every unit's key (as --model on checkout names it)"),
      ws: wsSchema,
    },
    outputSchema: {
      asOf: z.string(),
      subject: z.record(z.string(), z.unknown()),
      filter: z.record(z.string(), z.unknown()),
      snapshot: z.record(z.string(), z.unknown()).describe("{id, algorithm, calibration: {id, ...}, budget: {id, machineLocal}}: what the forecast read"),
      method: z.record(z.string(), z.unknown()),
      completion: z.record(z.string(), z.unknown()).describe("{set, units, plan, labor, path, confidence, warnings}"),
      budget: z.record(z.string(), z.unknown()).describe("{machineLocal, budgetCapture, reserve, work, accounts, missing}"),
    },
    annotations: { title: "Forecast", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, reserve, account, model, ws }) => run(() => storeFor(ws).forecast({ ref, reserve, account, model })),
);

server.registerTool(
  "create_task",
  {
    description:
      "Create an issue. Defaults: status todo when assigned, backlog otherwise; medium priority. Duplicate open titles are rejected unless allow_duplicate; pass idempotency_key for safe retries (same key replays the original). Use parent for subtasks and blocked_by for dependencies. For a review finding pass found_in (and blocks for a blocker). File a ticket for a defect (kind bug), for work a ticket's or its epic's plan already calls for that the ticket is correct without (a review finding takes found_in), for research or a POC on an idea (a spike, then start_idea with research) or for settled work (a shaped idea scaffolds its tickets with scaffold_idea). What the ticket you hold needs to meet its criteria or outcome is no new ticket: fix it in that ticket. A brainstorm, or a new capability nobody planned found while working a ticket, is an idea instead: capture_idea, with sparked_by naming the ticket. Never a ticket to hold a brainstorm; an unstarted ticket that should have been an idea converts with convert_to_idea. An idea starts raw, moves to exploring as its plan, questions, decisions or research are written, and only the person marks it shaped (propose it with update_idea propose_shaped).",
    inputSchema: {
      title: z.string(),
      description: z.string().optional(),
      status: statusEnum.optional(),
      kind: kindSchema.optional().describe("Declared kind; defaults to task."),
      priority: priorityEnum.optional(),
      parent: refSchema.optional(),
      assignee: z.string().optional(),
      paths: pathsSchema,
      labels: z.array(z.string()).optional(),
      acceptance_criteria: z.array(z.string()).max(20).optional(),
      blocked_by: z.array(refSchema).optional(),
      block_parent_until_done: z.boolean().optional(),
      found_in: refSchema
        .optional()
        .describe("File this as a finding: the ticket it was found in (same workspace). For a follow-up use found_in alone, without a parent or placement. Set urgent findings high or critical."),
      blocks: z
        .union([z.boolean(), refSchema])
        .optional()
        .describe(
          "With found_in, make the finding a blocker: true blocks the found-in ticket; a ref blocks that scope instead (an ancestor or the milestone of the found-in ticket). Added to the scope's blockers in the same write. A resolved scope is refused, naming the open scope to block instead.",
        ),
      estimate_seconds: estimateSchema,
      idempotency_key: z.string().optional(),
      allow_duplicate: z.boolean().optional(),
      thread: threadInputSchema.optional(),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: { ...issueShape, ...replayedShape, thread: threadTrackingSchema },
    annotations: {
      title: "Create task",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  (input) =>
    runTracked(() => {
      assertThreadInput(input.thread);
      const store = storeFor(input.ws);
      const { issue, replayed } = store.createIssueResult({
        title: input.title,
        description: input.description,
        status: input.status,
        kind: input.kind,
        priority: input.priority,
        parent: input.parent,
        assignee: input.assignee,
        paths: input.paths,
        labels: input.labels,
        acceptanceCriteria: input.acceptance_criteria,
        blockedBy: input.blocked_by,
        blockParentUntilDone: input.block_parent_until_done,
        foundIn: input.found_in,
        blocks: input.blocks,
        estimatedSeconds: input.estimate_seconds,
        idempotencyKey: input.idempotency_key,
        allowDuplicate: input.allow_duplicate,
        createdBy: requireActor(input.actor),
      });
      // A replay is the original write answered again: it follows nothing new.
      const thread = trackWrite(store, input.thread, issue, "created", replayed ? "replayed" : undefined, sharedHubDb());
      return { ...issue, replayed, ...(thread ? { thread } : {}) };
    }),
);

server.registerTool(
  "verify_source",
  {
    description: "Verify one ref or several refs against a source with evidence, or record not_affected with a reason. Pass expected from the review to refuse a moved revision. Bulk answers report refusals per ticket.",
    inputSchema: {
      ref: refSchema.optional(), refs: z.array(refSchema).min(1).optional(), source: refSchema,
      kind: z.enum(["verify", "not_affected"]).optional(), evidence: z.array(z.string()).optional(),
      reason: z.string().optional(), note: z.string().optional(), expected: z.string().optional(),
      actor: actorSchema, ws: wsSchema,
    },
    annotations: { title: "Verify source", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async (input) => {
    try {
      if ((input.ref === undefined) === (input.refs === undefined)) throw new StapleError("validation", "Supply either ref or refs.");
      const actor = requireActor(input.actor);
      return ok(await answerRefs(storeFor(input.ws), input.refs ?? input.ref!, { source: input.source, expected: input.expected },
        { kind: input.kind ?? "verify", evidence: input.evidence, reason: input.reason, note: input.note }, actor));
    } catch (error) { return fail(error); }
  },
);

server.registerTool(
  "source_change",
  {
    description: "See what changed between source revisions. Pass for to narrow to one consumer or several. Set all to include files outside their watched paths.",
    inputSchema: {
      source: refSchema, from: z.string().optional(), to: z.string().optional(),
      for: z.union([refSchema, z.array(refSchema).min(1)]).optional(), all: z.boolean().optional(), ws: wsSchema,
    },
    annotations: { title: "See what changed", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws, source, from, to, for: selection, all }) => runAsync(async () => {
    const change = await readSourceChange(storeFor(ws), { source, from, to, includeAll: all,
      forConsumers: typeof selection === "string" ? [selection] : selection });
    if (change.files && !all) change.files = change.files.filter(file => file.inScope);
    return change;
  }),
);

const sourceAnswer = {
  kind: z.enum(["verify", "follow_up", "not_affected"]),
  evidence: z.array(z.string()).optional(), reason: z.string().optional(), note: z.string().optional(),
  title: z.string().optional(), description: z.string().optional(),
};
server.registerTool(
  "answer_source",
  {
    description: "Answer a source review on the consumer ref or refs. Verify requires evidence, follow_up files work, not_affected requires a reason. Pass expected to guard against a newer revision. Use answers for individual bulk decisions.",
    inputSchema: {
      ...sourceAnswer, kind: sourceAnswer.kind.optional(), source: refSchema,
      ref: refSchema.optional(), refs: z.array(refSchema).min(1).optional(),
      answers: z.array(z.object({ consumer: refSchema, workspace: wsSchema, ...sourceAnswer })).min(1).optional(),
      expected: z.union([z.string(), z.number()]).optional(), actor: actorSchema, ws: wsSchema,
    },
    annotations: { title: "Answer source review", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  ({ ws, actor, source, expected, ref, refs, answers, kind, ...answer }) => runAsync(async () => {
    if ([ref, refs, answers].filter(value => value !== undefined).length !== 1) throw new StapleError("validation", "Supply ref, refs or answers.");
    const by = requireActor(actor);
    const store = storeFor(ws);
    if (answers) return bulkAnswerSource(store, { source, expected, answers }, by);
    if (!kind) throw new StapleError("validation", "Choose verify, follow_up or not_affected.");
    return answerRefs(store, refs ?? ref!, { source, expected }, { ...answer, kind }, by);
  }),
);

server.registerTool(
  "check_flow_gate",
  {
    description:
      "Check coordination gate blocks for a ticket or milestone. Defaults to all three blocks. For a claimed ticket that is on a flow, without blocks, the answer also carries `stage`: every gate to leave the stage it is in, each met, missing or unverifiable with a message saying what to do, and the facts it was judged from. Only met opens a gate. This reads what is held here: a pull request's saved copy past 10 minutes is unverifiable.",
    inputSchema: { ref: refSchema, blocks: z.array(z.enum(COORDINATION_FLOW_GATE_BLOCKS)).min(1).optional(), ws: wsSchema },
    annotations: { title: "Check flow gate", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, blocks, ws }) => runAsync(async () => {
    const store = storeFor(ws);
    const checked = await checkCoordinationFlowGates(store, ref, blocks ?? COORDINATION_FLOW_GATE_BLOCKS);
    // What the stage's own coordination gates read was loaded for the ones above.
    const stage = blocks ? null : evaluateStageGates(store, store.getIssue(ref).id);
    return { ...checked, ...(stage ? { stage } : {}) };
  }),
);

server.registerTool(
  "record_flow_evidence",
  {
    description:
      "Record a review of a ticket's work, a check that was run on it, or how a review's finding was answered. Anyone may, not only the ticket's holder: a reviewer records its own review. Records are never changed; to answer a finding differently, record it again. Each is stamped with the harness session and program this server runs in, hashed, as its environment reports them. That is a guard against accidental self-review, not proof: a review written by a sub-agent carries its parent's stamp, so it does not count as an independent one, and one with no known session is unverified. Returns the record with its id, which a finding names as review. get_task lists them under flowRecords. This is separate from filing a ticket for a finding (create_task with found_in).",
    inputSchema: { ref: refSchema, ...recordFlowEvidenceInput, actor: actorSchema, ws: wsSchema },
    annotations: { title: "Record flow evidence", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  ({ ref, actor, ws, ...input }) =>
    run(() => recordFlowEvidence(storeFor(ws), ref, input, requireActor(actor), server.server.getClientVersion()?.name)),
);

/** What this server knows of whoever calls it, for a write that carries an outcome. Never a person's decision. */
const recorderFor = (store: WorkspaceStore, actor: string): OutcomeRecorder => ({
  actor, stamp: () => sessionStamp({ clientName: server.server.getClientVersion()?.name }),
  operations: () => new IntegrationOperations(store, { workspaces: () => { try { return hubWorkspaces(storeFor, sharedHub()); } catch { return [{ slug: store.slug, store }]; } } }),
});

server.registerTool(
  "record_flow_outcome",
  {
    description:
      "Record what came of the stage a ticket is in on its flow, which is how it leaves that stage. Only the ticket's holder may, at a stage where an agent works, checks or reviews; a stage that waits on a person is a person's, and always refused here. outcome is one the stage has (pass, changes, fail, needs_info, escalate, merged, or the flow's own name for one). An outcome that sends the work on is held to every gate of the stage: while one is not met the call is refused with validation, detail.gates says what to do for each, and the ticket stays where it is. Do that, then record it again. One that sends the work back needs a current worklog alone. Returns the path taken and where the ticket is now: its stage, its round of the cap, its status and whether you still hold it, which you do unless it finished or waits on somebody. check_flow_gate reads the gates without recording anything.",
    inputSchema: {
      ref: refSchema,
      outcome: z.string().describe("The outcome's name in the flow, or its kind"),
      note: z.string().optional().describe("What the next one on the ticket has to know. Kept with the outcome and as a comment"),
      state_version: z.number().int().nonnegative().optional().describe("The ticket's flow.stateVersion as you read it. Refused with conflict when it moved since"),
      actor: actorSchema, ws: wsSchema,
    },
    annotations: { title: "Record flow outcome", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  ({ ref, outcome, note, state_version, actor, ws }) => runAsync(async () => {
    const store = storeFor(ws);
    const { issue, outcome: recorded } = await recordOutcome(store, ref, { outcome, note, stateVersion: state_version }, recorderFor(store, requireActor(actor)));
    notifyHubIfResolved(store, ref, issue.status);
    return recorded;
  }),
);

server.registerTool(
  "reconcile_reviews",
  {
    description: "Create or refresh queued reviews for confirmed changes in this workspace and retire stale reviews. Active claimants receive guidance directly.",
    inputSchema: { actor: actorSchema, ws: wsSchema },
    annotations: { title: "Reconcile source reviews", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws, actor }) => runAsync(() => reconcileSourceReviewTasks(storeFor(ws), { actor: requireActor(actor) })),
);

server.registerTool(
  "update_task",
  {
    description:
      "Patch an issue. Guards: in_progress needs an assignee and zero unresolved blockers; unblock_owner/unblock_action only with status blocked, and together: both non-blank (a missing, null or blank half is refused with validation; the descriptor clears when the ticket leaves blocked); pass expected_status_version for optimistic concurrency. Optional comment lands in the same transaction. When scope changes, edit the ticket rather than recreating it: acceptance_criteria replaces the criteria whole, or remove_criteria (1-based positions) then add_criteria edit them in place (criteriaChange {from, to, changed, marks} says what changed; a milestone criterion's met/unmet mark follows its words, and marks.cleared names any the change removed); parent moves the ticket and its subtree under another parent, or to the top level with null (parentChange {from, to, changed}); a loop, the depth cap, an idea and the tree of a pending gate are refused. The claim holder moving its ticket out of active work (except to a cancelled status) is refused with validation until its worklog is current (checkpoint). On a ticket that is on a flow, a review, done or cancelled status is recorded as the one outcome that takes the work there (flowOutcome), or refused naming the outcomes there are: use record_flow_outcome. One that waits on a person, or is blocked at its round cap, takes no status from an agent. After you hand a ticket on for review (in_review), show_ticket shows the person what waits on them.",
    inputSchema: {
      ref: refSchema,
      title: z.string().optional(),
      description: z.string().optional(),
      status: statusEnum.optional(),
      behind_reason: z.string().optional().describe("Why it is safe to close while behind a source."),
      kind: kindSchema.optional().describe("Re-declare the kind. Omit to leave unchanged."),
      parent: refSchema
        .nullable()
        .optional()
        .describe("Move the ticket, with everything under it, under this parent; null makes it top-level. Omit to leave it."),
      priority: priorityEnum.optional(),
      assignee: z.string().nullable().optional(),
      paths: pathsSchema,
      labels: z.array(z.string()).optional(),
      acceptance_criteria: z
        .array(z.string())
        .max(20)
        .optional()
        .describe("Replace the acceptance criteria whole; [] clears them. Not with add_criteria or remove_criteria."),
      add_criteria: z.array(z.string()).max(20).optional().describe("Append criteria, after any remove_criteria in the same write."),
      remove_criteria: z
        .array(z.number().int().positive())
        .optional()
        .describe("Remove criteria by 1-based position in the list as it stands now."),
      unblock_owner: z.string().nullable().optional(),
      unblock_action: z.string().nullable().optional(),
      pickup_hold: z.object({ owner: z.string(), action: z.string() }).nullable().optional()
        .describe("Stop pickup of an open, unclaimed leaf. Pass null with a resolution comment to lift the hold."),
      /**
       * Its own description: update_task still takes an estimate beside other fields, but
       * an estimate-only change has one documented form, set_estimate.
       */
      estimate_seconds: estimateSchema.describe(
        "Plan-time estimate in SECONDS (90m = 5400, 2h = 7200), written in the same patch as the other fields. Must be a positive whole number of seconds, at most 365d. Pass null to clear; omit to leave unchanged. To change only the estimate, use set_estimate.",
      ),
      expected_status_version: z.number().int().optional(),
      comment: z.string().optional(),
      ...attemptOpenFields,
      ...attemptEndFields,
      actor: actorSchema,
      ws: wsSchema,
    },
    annotations: {
      title: "Update task",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  async (input) => {
    try {
      const actor = requireActor(input.actor);
      const store = storeFor(input.ws);
      const change = {
        ref: input.ref, status: input.status, unblocks: input.unblock_owner !== undefined || input.unblock_action !== undefined, note: input.comment, behindReason: input.behind_reason,
      };
      if (!flowDecides(store, change, { actor })) {
        assertHandoffStatus(store, input.ref, input.status, actor);
        if (input.status && store.categoryOf(input.status) === "done") await primeReviewContext(store, input.ref);
      }
      const { written: { issue: updated, criteriaChange, parentChange }, outcome } = await throughFlow(store, change, recorderFor(store, actor), (flow) => store.updateIssueResult(
        input.ref,
        {
          title: input.title,
          description: input.description,
          status: input.status,
          kind: input.kind,
          parent: input.parent,
          priority: input.priority,
          assignee: input.assignee,
          paths: input.paths,
          labels: input.labels,
          acceptanceCriteria: input.acceptance_criteria,
          addCriteria: input.add_criteria,
          removeCriteria: input.remove_criteria,
          unblockOwner: input.unblock_owner,
          unblockAction: input.unblock_action,
          pickupHold: input.pickup_hold,
          estimatedSeconds: input.estimate_seconds,
          expectedStatusVersion: input.expected_status_version,
          comment: input.comment,
          ...flow.patch,
        },
        actor,
        attemptOptionsFromInput(input, server.server.getClientVersion()?.name),
        flow.internal,
      ));
      notifyHubIfResolved(store, input.ref, input.status);
      return ok(withAttemptResult(store, {
        ...updated,
        ...(outcome ? { flowOutcome: outcome } : {}),
        ...(criteriaChange === null ? {} : { criteriaChange }),
        ...(parentChange === null ? {} : { parentChange }),
      }));
    } catch (error) { return fail(error); }
  },
);

/**
 * The explicit estimate write: `WorkspaceStore.setEstimate`, the same method as
 * `staple estimate` and the HTTP `estimate` action.
 *
 * `estimate_seconds` is REQUIRED, unlike on update_task where absence means "leave
 * it alone": this tool exists only to change the estimate, so a missing value is a
 * refused call (the SDK's schema check), never a clear. Null is the clear — the
 * same explicit value update_task and create_task already use for it.
 *
 * idempotentHint is TRUE and honest: the write is an absolute set, and repeating it
 * finds the value already there and returns `estimateChange.changed: false` with
 * no event and nothing to sync.
 */
server.registerTool(
  "set_estimate",
  {
    description:
      "Change ONLY an issue's plan-time estimate — no status to restate, no claim needed (like a status write, any actor may; the estimate_changed event records who). estimate_seconds is required: a number sets it, null clears it. Repeating the same value is a no-op that answers estimateChange.changed: false. Returns the issue plus estimateChange {from, to, changed}.",
    inputSchema: {
      ref: refSchema,
      estimate_seconds: z
        .number()
        .nullable()
        .describe(
          "Plan-time estimate in SECONDS (90m = 5400, 2h = 7200): a positive whole number, at most 365d. null clears it. Required — there is no 'leave unchanged' here.",
        ),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: {
      ...issueShape,
      estimateChange: z
        .object({
          from: z.number().nullable().describe("The estimate before this call, in seconds; null when none was recorded"),
          to: z.number().nullable().describe("The estimate after this call; null when cleared"),
          changed: z.boolean().describe("False when the issue already carried `to`: nothing was written"),
        })
        .describe("What this call did to the estimate"),
    },
    annotations: {
      title: "Set estimate",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ({ ref, estimate_seconds, actor, ws }) =>
    run(() => {
      const result = storeFor(ws).setEstimate(ref, estimate_seconds, requireActor(actor));
      return { ...result.issue, estimateChange: { from: result.from, to: result.to, changed: result.changed } };
    }),
);

/**
 * The branch a ticket is worked on (core/ticket-branch.ts). Like set_estimate, an absolute
 * set: the identical repeat answers changed: false and writes nothing.
 */
server.registerTool(
  "set_branch",
  {
    description:
      "Record the git branch a ticket is worked on and the commit it was cut from, at checkout; branch null clears it. A changed branch drops the old base unless base_commit comes with it. Never changes status or the claim. Pull requests whose head is this branch are then found and linked by integration_write action discover (and by the web UI's poll); you do not link them by hand. While the field is empty, an existing 'Branch pointer: ... branch <name>, base <sha>' comment answers (source: comment). Returns the branch and every linked pull request with its state (draft, open, merged, closed) and checks.",
    inputSchema: {
      ref: refSchema,
      branch: z.string().nullable().describe("The branch as git names it (feat/sta-42); null clears the field"),
      base_commit: z
        .string()
        .nullable()
        .optional()
        .describe("The commit the branch was cut from (git rev-parse --short HEAD); null clears it; omit to keep it while the branch is unchanged"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: {
      ...progressFeedbackShape,
      ref: z.string(),
      branch: z
        .object({
          name: z.string(),
          base: z.string().nullable(),
          source: z.enum(["field", "comment"]),
          setBy: z.string().nullable(),
          setAt: z.string().nullable(),
        })
        .nullable(),
      changed: z.boolean().describe("False when the ticket already carried these values: nothing was written"),
      pullRequests: z.array(linkedPullRequestShape),
    },
    annotations: { title: "Set branch", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, branch, base_commit, actor, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const result = setTicketBranch(store, ref, { branch, ...(base_commit !== undefined ? { base: base_commit } : {}) }, requireActor(actor));
      const issue = store.getIssue(ref);
      return { ref: issue.identifier, ...result, pullRequests: store.externalLinks().pullRequests().get(issue.id) ?? [] };
    }),
);

server.registerTool(
  "checkpoint",
  {
    description:
      "Write a session's handoff in one call: replaces the ticket's worklog document with one new revision whose whole body is '## Done', '## Next' and '## Files touched', in that order, and with branch also records the ticket's branch as set_branch does. Use it after each step and before you stop, instead of composing the worklog for put_document. A second call replaces the first (the earlier one stays in the revision history). A section left out is written as its heading with nothing under it and the call still succeeds, but the handoff check wants content under all three: say 'none' when a section has nothing to report. While you hold the ticket, update_task out of active work (any status but a cancel) and release_task are refused until your worklog was written since you took it, is complete, and you have not kept working an hour past it. Branch left out keeps the ticket's branch; a blank branch is refused. Branch and worklog are written together or not at all. Never changes status or the claim.",
    inputSchema: {
      ref: refSchema,
      done: z.string().optional().describe("What this session finished"),
      next: z.string().optional().describe("Where the next session picks up"),
      filesTouched: z.string().optional().describe("The files this session changed"),
      branch: z.string().optional().describe("The branch as git names it (feat/sta-42); omit to keep the ticket's branch"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: {
      ...progressFeedbackShape,
      ref: z.string(),
      key: z.literal("worklog"),
      revision: z.number().int().describe("The worklog revision this checkpoint wrote"),
      body: z.string().describe("The worklog body as stored"),
      branch: z
        .object({
          name: z.string(),
          base: z.string().nullable(),
          source: z.enum(["field", "comment"]),
          setBy: z.string().nullable(),
          setAt: z.string().nullable(),
        })
        .nullable()
        .describe("The ticket's branch after the call, whether or not this call set it"),
      branchChanged: z.boolean().describe("True when this call changed the branch field"),
    },
    // Revisions are append-only, so nothing is destroyed, but each call mints a new one.
    annotations: { title: "Checkpoint", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  ({ ref, done, next, filesTouched, branch, actor, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const who = requireActor(actor);
      const checkpoint = writeCheckpoint(store, ref, { done, next, filesTouched, ...(branch !== undefined ? { branch } : {}) }, who);
      attachHolderSession(store, ref, who, { clientName: server.server.getClientVersion()?.name });
      return checkpoint;
    }),
);

server.registerTool(
  "checkout_task",
  {
    description:
      "Atomically claim an issue (forces in_progress). Re-claiming an issue you already hold is idempotent (crash recovery). Refused while blockers are unresolved. Under queue.overlapPolicy = hold a predicted overlap returns conflict with detail.code overlap_hold. Only a person may override it with a reason. Read coordination.guidanceLines and overlapWarnings on success. Three refusal codes, none of them retryable, each naming what to do instead: `conflict` — somebody got there first, pick a DIFFERENT task now, never retry the same one; `gated` — a human must approve a gate above it, take something else from inbox `ready`; `out_of_order` — under queue.policy = strict, the plan puts an eligible row earlier, so take `detail.expected[0]`. Waiting clears none of them and steal_if_idle_seconds routes around none of them. Call next_task first and you will not see the third. A queued epic or milestone is not claimable work: it expands to its open leaves, which are what you take. An answer with waitsOnPerson is no claim: the ticket's flow begins with a person, who has it now. Use steal_if_idle_seconds ONLY when a human has told you to take over a task whose holder is dead. In a host with MCP Apps the result renders as the ticket card, so do not follow it with show_ticket.",
    inputSchema: {
      ref: refSchema,
      actor: actorSchema,
      agent: z.string().optional().describe("Legacy alias for actor (actor wins when both are sent)"),
      expected_statuses: z.array(statusEnum).optional(),
      steal_if_idle_seconds: z
        .number()
        .nonnegative()
        .optional()
        .describe(
          "Explicit takeover: also claim an issue held by ANOTHER agent when that holder's last activity (get_task/inbox `claim.idleSeconds`) is at least this old. Nothing expires claims on its own — this is the only path, and it exists for resuming work after an agent died mid-task. Refused if the holder is fresher than this, naming them and their last activity.",
        ),
      override: z.boolean().optional().describe("Only on a person's instruction, with override_reason. Also applies to overlap_hold."),
      override_reason: z
        .string()
        .optional()
        .describe(
          "HUMAN OVERRIDE — do not send this on your own initiative. Takes a row out of turn under queue.policy = strict, recording who did it and why in a `queue_overridden` event. The reason is mandatory (an empty one is refused), it skips the out_of_order check and steps over a cross-repository blocker (`staple link`, recorded as `cross_blocker_overridden`), and it never bypasses a local blocker, a gate or a live claim. If you hit out_of_order, take `detail.expected[0]` instead; if a cross-repository blocker refuses you, pick a different task; either way let a human decide to override.",
        ),
      ...attemptOpenFields,
      thread: threadInputSchema.optional(),
      ws: wsSchema,
    },
    outputSchema: {
      ...pickupFeedbackShape,
      ...issueShape,
      waitsOnPerson: z.string().optional().describe("The ticket's flow begins with a person, so the claim put it in their Inbox and you do NOT hold it: why, and who decides. Pick a different task"),
      ...attemptOutputField,
      ...instructionsField,
      ...ticketFlowField,
      ...worklogField,
      ticket: z.object(ticketCardShape).describe("The claimed ticket as show_ticket would answer it: what the ticket card draws"),
      thread: threadTrackingSchema,
    },
    /**
     * destructiveHint: TRUE since steal_if_idle_seconds exists. MCP defines the
     * hint as "may perform destructive updates" vs "only additive updates", and
     * revoking another agent's live claim is not additive. Annotations are static
     * per tool, so this one must describe the tool's worst case — a takeover.
     * Clients that gate destructive tools behind confirmation will now confirm a
     * steal, which is exactly the intended posture for a human-initiated action.
     *
     * idempotentHint stays TRUE and is still honest: repeating the identical
     * steal call finds you already holding the issue and returns via the
     * crash-recovery re-claim branch — no second event, no additional effect.
     * Destructive-but-idempotent is an ordinary combination.
     */
    annotations: {
      title: "Claim task",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    // The claimed ticket, as a card in a host with MCP Apps. The card rides in the payload, so
    // the view never calls back through the host (hosts such as T3 Code confirm every call).
    _meta: viewToolMeta("ticket"),
  },
  async ({ ref, actor, agent, expected_statuses, steal_if_idle_seconds, override, override_reason, thread: threadInput, ws, ...attempt }) => {
    try { await primeReviewContext(storeFor(ws), ref); }
    catch (error) { return fail(error); }
    return runTracked(() => {
      assertThreadInput(threadInput);
      const store = storeFor(ws);
      let onFlow = false;
      const issue = store.checkoutIssue(ref, requireActor(actor, agent), expected_statuses as IssueStatus[] | undefined, {
        onFlow: () => { onFlow = true; },
        stealIfIdleSeconds: steal_if_idle_seconds,
        override, overrideReason: override_reason,
        attempt: attemptOptionsFromInput(attempt, server.server.getClientVersion()?.name),
        stamp: () => sessionStamp({ clientName: server.server.getClientVersion()?.name }),
      });
      // A re-claim follows too: another conversation may be resuming the work, and a retry in
      // this one finds the item held and adds nothing.
      const thread = trackWrite(store, threadInput, issue, "claimed", undefined, sharedHubDb());
      return {
        ...withAttemptResult(store, issue),
        instructions: store.instructions(issue.id),
        ...(onFlow ? stageBlock(store, issue.id) : {}),
        ...worklogNudge(store, issue.identifier, issue.checkoutAgent),
        ticket: ticketCard(store, issue.identifier),
        ...(thread ? { thread } : {}),
      };
    });
  },
);

server.registerTool(
  "release_task",
  {
    description:
      "Release a held issue back to todo (keeps the assignee, clears the claim). Pass if_idle_seconds to free a claim held by ANOTHER agent that has gone silent for at least that long — the explicit counterpart to checkout_task's steal. Releasing your own claim is a handoff: refused with validation until your worklog is current (checkpoint).",
    inputSchema: {
      ref: refSchema,
      actor: actorSchema,
      agent: z.string().optional().describe("Legacy alias for actor (actor wins when both are sent)"),
      if_idle_seconds: z
        .number()
        .nonnegative()
        .optional()
        .describe(
          "Release only if the CURRENT holder's last activity is at least this old. Replaces the ownership check, so a caller can free a dead agent's claim without impersonating it. Refused if the holder is fresher than this, naming them and their last activity.",
        ),
      ...attemptEndFields,
      ws: wsSchema,
    },
    // destructiveHint: TRUE for the same reason as checkout_task — with
    // if_idle_seconds this tool can revoke a claim that is not the caller's.
    annotations: {
      title: "Release task",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ref, actor, agent, if_idle_seconds, ws, outcome, reason, role }) =>
    run(() => {
      // An issue a restore removed has no checkout or lease left: said, not refused.
      const gone = storeFor(ws).removedByRestore(ref);
      if (gone !== null) return { released: false, removedByRestore: gone };
      const store = storeFor(ws);
      assertHandoffWorklog(store, ref, requireActor(actor, agent), "release");
      const released = store.releaseIssue(ref, requireActor(actor, agent), {
        ifIdleSeconds: if_idle_seconds,
        attempt: attemptOptionsFromInput({ outcome, reason, role }),
      });
      return withAttemptResult(store, released);
    }),
);

server.registerTool(
  "record_attempt_event",
  {
    description:
      "Report on the attempt you hold on an issue (design/execution-telemetry.md): pause it before a usage-limit reset, resume it, record a milestone that points at your latest checkpoint, or report that it was interrupted. A worker attempt opens when you check out (or move an issue into an active status) and ends when the claim is cleared; this tool never opens or closes a claim. An ORCHESTRATOR coordinating work it does not claim opens its own lane with event open and role orchestrator on the issue it coordinates (design/timing-semantics.md), and ends it with event end; that time is orchestrationSeconds, never workSeconds. Refused with `conflict` when there is no open attempt in the state the event needs, and with `validation` for a reason the event cannot carry. After a milestone, show_progress shows the person where the attempt stands (once: they refresh that view for later milestones).",
    inputSchema: {
      ref: refSchema,
      ...recordAttemptEventInput,
      actor: actorSchema,
      ws: wsSchema,
    },
    annotations: {
      title: "Record attempt event",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ref, actor, ws, ...input }) =>
    run(() => {
      const store = storeFor(ws);
      const who = requireActor(actor);
      const attempt = recordAttemptEvent(store, ref, who, input, server.server.getClientVersion()?.name);
      // A milestone is the protocol's moment to checkpoint: remind a holder whose worklog is not current.
      return input.event === "milestone" ? { ...(attempt as object), ...worklogNudge(store, ref, who) } : attempt;
    }),
);

/**
 * The three gate verbs (STA-143).
 *
 * All three return the PARENT issue plus its gate, rather than a bespoke result
 * object, so a caller can treat them exactly like `update_task` — one issue in
 * hand afterwards, no new shape to learn.
 */
server.registerTool(
  "gate_task",
  {
    description:
      "Park a PARENT behind a human review gate. It moves to awaiting_approval, its claim is cleared (nobody is working it), and open descendants without prior approval become QUEUED: they leave the inbox `ready` bucket and checkout_task on them is refused with code `gated`. Only OPEN work is queued — done and cancelled issues are never queued, and neither is a parent that has nothing open left underneath it, because there is nothing there to release. Refused on an issue with no children (use status in_review for a leaf awaiting a human) and while a gate is already pending. A milestone with members is gateable: its gate holds the milestone's own close for review and queues nothing through membership (members stay workable; only issues parented under it are queued). Re-gating after request_changes is how you resubmit for a second read. Then show_ticket on the parent shows the person the gate, with Approve and Request changes. Surviving releases appear in gateReleases. To withdraw selected unstarted approvals on the existing gate, provide recall and the current owner.",
    inputSchema: {
      ref: refSchema,
      owner: z
        .string()
        .describe("The human who must approve. Required — a gate with nobody to chase is a dead end."),
      recall: z.array(refSchema).min(1).optional().describe("Withdraw only these unstarted releases from the current gate."),
      expected_requested_at: z.string().optional().describe("For recall, the gate requestedAt from get_task."),
      comment: z.string().optional().describe("Optional note stored as a comment on the issue"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: { ...issueShape, gateReleases: gateReleasesSchema, gate: z.object(gateShape).nullable() },
    /**
     * destructiveHint: TRUE. Gating clears the parent's claim and takes an
     * entire subtree out of circulation — the opposite of an additive update,
     * and exactly the kind of thing a client should be able to confirm first.
     * idempotentHint: FALSE, because the second call is refused rather than
     * absorbed: a pending gate belongs to the reviewer reading it.
     */
    annotations: {
      title: "Gate task for approval",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ref, owner, comment, recall, expected_requested_at, actor, ws }) =>
    run(() => {
      const store = storeFor(ws);
      if ((recall && comment !== undefined) || (!recall && expected_requested_at !== undefined)) {
        throw new StapleError("validation", "Use recall with the current owner and optional expected_requested_at only.");
      }
      const issue = recall
        ? store.recallGate(ref, recall, requireActor(actor), expected_requested_at, owner)
        : store.gateIssue(ref, { owner, comment }, requireActor(actor));
      const gateReleases = store.gateReleasesOf(issue.id);
      return { ...issue, gate: store.gate(issue.id), ...(gateReleases.length ? { gateReleases } : {}) };
    }),
);

server.registerTool(
  "approve_task",
  {
    description:
      "Approve a gate. With no `children`: the gate is resolved, the whole subtree is released, and the parent's status is re-derived from its children. With `children`: only those refs (and everything underneath them) are released, and the parent STAYS parked with the gate still pending — granular approval, for letting one thread proceed without ending the review. Refused when there is no unresolved gate, and for a ticket that waits on a person at a stage of its flow, which a person decides; a `changes_requested` gate can be approved, which is one of the two ways that queue ends.",
    inputSchema: {
      ref: refSchema,
      children: z
        .array(refSchema)
        .optional()
        .describe(
          "Release ONLY these (must be descendants of ref) and leave the parent parked. Omit to approve the whole gate.",
        ),
      comment: z.string().optional().describe("Optional note stored as a comment on the issue"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: { ...issueShape, gate: z.object(gateShape).nullable() },
    /**
     * destructiveHint: FALSE — approving only ever widens what may be worked on,
     * which is as additive as this server gets. idempotentHint: FALSE, since a
     * second whole-gate approve is refused rather than absorbed.
     */
    annotations: {
      title: "Approve gate",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ref, children, comment, actor, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      // A ticket that waits on a person at its stage: refused, with what the person does.
      if (!children?.length) await decideAtStage(store, ref, "approve", comment, recorderFor(store, requireActor(actor)));
      const issue = store.approveGate(ref, { children, comment }, requireActor(actor));
      return { ...issue, gate: store.gate(issue.id) };
    }),
);

server.registerTool(
  "request_changes",
  {
    description:
      "Send a gated parent back. Posts your note as a comment on `ref`, returns it to todo for the next agent, and keeps the queued children parked until you approve. Pickable by anyone afterwards, with no automatic re-checkout: 'changes requested' is not 'released', so the queue holds until an approve_task or a fresh gate_task cycle. The note is required. Refused for a ticket that waits on a person at a stage of its flow, which a person decides. (Surfaced to humans as 'Send back'; the tool name is unchanged.)",
    inputSchema: {
      ref: refSchema,
      comment: z
        .string()
        .describe(
          "Your note to the next agent. Stored as a real comment on the issue. Required — approve instead if there is nothing to say.",
        ),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: { ...issueShape, gate: z.object(gateShape).nullable() },
    // destructiveHint: TRUE — it revokes the parent's claim and keeps a subtree
    // out of circulation.
    annotations: {
      title: "Send back with note",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ref, comment, actor, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      await decideAtStage(store, ref, "request_changes", comment, recorderFor(store, requireActor(actor)));
      const issue = store.requestChanges(ref, { comment }, requireActor(actor));
      return { ...issue, gate: store.gate(issue.id) };
    }),
);

/**
 * ---------------------------------------------------------------- a person's click in a view
 *
 * The ticket card's Approve and Request changes and the queue's Approve call these two, not
 * approve_task / request_changes. They are APP-ONLY (`_meta.ui.visibility: ["app"]`): a host
 * that renders MCP Apps lets the view call them and leaves them out of the model's tool list.
 * They take no `actor`: the decision is recorded under the machine's `humanName`, else the
 * gate's owner, never under STAPLE_AGENT. The comment is the person's and says which view it
 * came from, and the gate event carries `via` (src/mcp-view-actions.ts says why, and where
 * the trust boundary is). An agent that approves calls approve_task and is recorded as itself.
 */
const decisionShape = {
  ...issueShape,
  gate: z.object(gateShape).nullable(),
  decision: z.object({
    by: z.string().describe("The person the decision is recorded under"),
    source: z.enum(["config", "gate_owner"]).describe("config: the machine's humanName; gate_owner: humanName is unset"),
    via: z.enum(DECISION_VIEW_IDS).describe("The view the person clicked in"),
  }),
  ticket: z.object(ticketCardShape).describe("The ticket as it now stands, as show_ticket answers it, so the card redraws without reading it back"),
};
const appOnly = { ui: { visibility: ["app"] } };
const viewSchema = z.enum(DECISION_VIEW_IDS).describe("The view the person clicked in: ticket_card, queue or thread");
const expectedGateSchema = z
  .enum(["pending", "changes_requested"])
  .optional()
  .describe("The gate state the view showed. When the gate stands otherwise (decided since, a second click, a retry after a lost answer) the call is refused with conflict and nothing is written");
const expectedGateRequestedAtSchema = z
  .string()
  .optional()
  .describe("With expected_gate_state: when the gate the view showed was requested. A gate requested again since (decided, then re-gated) is another gate: refused with conflict, nothing written");

server.registerTool(
  "approve_gate_from_view",
  {
    description:
      "App-only: the Approve button on the ticket card, the queue view and the In this thread card. Approves the whole gate on `ref` and records it under the person on this machine (config humanName, else the gate's owner), never the agent. Hosts hide it from the model; an agent approves with approve_task.",
    inputSchema: {
      ref: refSchema,
      view: viewSchema,
      scope: z.string().optional().describe("The queue view's scope, so the lanes it gets back match the ones on screen"),
      expected_gate_state: expectedGateSchema,
      expected_gate_requested_at: expectedGateRequestedAtSchema,
      ws: wsSchema,
    },
    outputSchema: {
      ...decisionShape,
      queue: z
        .object(queueLanesShape)
        .nullable()
        .describe("The lanes after the approval, as show_queue answers them, when the person approved from the queue; null from the card"),
    },
    annotations: {
      title: "Approve gate (from a view)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: appOnly,
  },
  ({ ref, view, scope, expected_gate_state, expected_gate_requested_at, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      const person = personFor(store, ref);
      const decided = await decideAtStage(store, ref, "approve", approvalComment(person.name, view), { ...recorderFor(store, person.name), person: { via: view } });
      if (decided) notifyHubIfResolved(store, ref, decided.issue.status);
      const issue = decided?.issue ?? store.approveGate(
        ref,
        { comment: approvalComment(person.name, view), person: { via: view }, expectGateState: expected_gate_state, expectGateRequestedAt: expected_gate_requested_at },
        person.name,
      );
      return {
        ...issue,
        gate: store.gate(issue.id),
        decision: { by: person.name, source: person.source, via: view },
        ticket: ticketCard(store, issue.identifier),
        queue: view === "queue" ? queueLanes(store, { scope }) : null,
      };
    }),
);

server.registerTool(
  "request_changes_from_view",
  {
    description:
      "App-only: Request changes on the ticket card and the In this thread card. Sends the gate on `ref` back with the person's note and records it under the person on this machine (config humanName, else the gate's owner), never the agent. Hosts hide it from the model; an agent sends back with request_changes.",
    inputSchema: {
      ref: refSchema,
      comment: z.string().describe("The person's note to the next agent. Required."),
      view: viewSchema,
      expected_gate_state: expectedGateSchema,
      expected_gate_requested_at: expectedGateRequestedAtSchema,
      ws: wsSchema,
    },
    outputSchema: decisionShape,
    annotations: {
      title: "Send back (from a view)",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: appOnly,
  },
  ({ ref, comment, view, expected_gate_state, expected_gate_requested_at, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      if (!comment?.trim()) {
        throw new StapleError("validation", "Request changes needs a note: say what has to change, or approve instead.");
      }
      const person = personFor(store, ref);
      const decided = await decideAtStage(store, ref, "request_changes", sendBackComment(comment, person.name, view), { ...recorderFor(store, person.name), person: { via: view } });
      const issue = decided?.issue ?? store.requestChanges(
        ref,
        { comment: sendBackComment(comment, person.name, view), person: { via: view }, expectGateState: expected_gate_state, expectGateRequestedAt: expected_gate_requested_at },
        person.name,
      );
      return {
        ...issue,
        gate: store.gate(issue.id),
        decision: { by: person.name, source: person.source, via: view },
        ticket: ticketCard(store, issue.identifier),
      };
    }),
);

/**
 * Voiding a record that should never have existed, and restoring it (`core/void-store.ts`).
 *
 * The agent's half is `void_issue`: it reads what a void would take and draws it on the ticket
 * card with the reason it proposes. The person's half is the card's own two buttons, app-only like
 * the gate tools above and recorded under the machine's humanName (refused while it is unset). A
 * host that draws no views gets the preview as text, naming the command and the page to use.
 */
const voidedRecordShape = z.object({
  id: z.string(),
  identifier: issueIdentifierSchema,
  title: z.string(),
  kind: z.string(),
  from: z.string().describe("Its status before"),
  to: z.string().describe("Its status after; the same on an idea and on a ticket already cancelled"),
});
const voidRootShape = z.object({ id: z.string(), identifier: issueIdentifierSchema, title: z.string(), kind: z.string() });
const voidReasonSchema = z.string().describe("Why it should never have existed. Required; the person reads it, and may change it, before they confirm");

server.registerTool(
  "void_issue",
  {
    description:
      "Propose voiding a ticket, epic or idea that should never have existed (filed, scaffolded or captured by mistake), with everything under it. A void is not a cancel: cancelled work was decided against and stays as context, a voided record is a mistake and leaves what agents read. This call writes NOTHING: it answers what would be taken (`preview.records`, and `preview.removes`: the dependencies, queue entries, memberships and links it holds) and, in `preview.blockers`, every reason it is refused (claimed, started, done, gated, on a branch, linked to an external issue or pull request, in a live run). Only the person voids: a host with MCP Apps draws the ticket card with your reason and a Void button; in any other host tell them to void it in the ticket's detail in the web UI or with the command in the text. Never cancel a mistake as a substitute, and never ask for a void of work that was real.",
    inputSchema: { ref: refSchema, reason: voidReasonSchema, ws: wsSchema },
    outputSchema: {
      reason: z.string(),
      preview: z.object({
        root: voidRootShape,
        records: z.array(voidedRecordShape).describe("The record and everything under it, a parent before its children"),
        blockers: z.array(z.object({ identifier: issueIdentifierSchema, title: z.string(), problems: z.array(z.string()) })).describe("Why it is refused, by record; [] when the person may void it"),
        removes: z.array(z.string()).describe("What leaves the rest of the workspace; a restore puts it back"),
        fingerprint: z.string().describe("Names this preview: the confirmation is refused if anything in it changed since"),
      }),
      ticket: z.object(ticketCardShape),
    },
    annotations: { title: "Propose a void", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    _meta: viewToolMeta("ticket"),
  },
  ({ ref, reason, ws }) => {
    try {
      const store = storeFor(ws);
      if (!reason?.trim()) throw new StapleError("validation", "Say why it should never have existed: a void needs a reason.");
      const preview = store.voids().preview(ref);
      const answer = { reason: reason.trim(), preview, ticket: ticketCard(store, preview.root.id) };
      const confirm = preview.blockers.length > 0 ? "" : `\nYour reason: ${answer.reason}\nThe person confirms it on this card where the host draws one, else in the ticket's detail in the web UI or with that command.`;
      return { content: [{ type: "text" as const, text: `${previewText(preview)}${confirm}` }], structuredContent: { ...answer } };
    } catch (error) {
      return fail(error);
    }
  },
);

const voidDecisionShape = {
  by: z.string().describe("The person it is recorded under"),
  records: z.array(voidedRecordShape),
  notes: z.array(z.string()).describe("What could not be done as asked, each as a sentence; [] when all of it was"),
  ticket: z.object(ticketCardShape).describe("The ticket as it now stands, as show_ticket answers it"),
};

server.registerTool(
  "void_from_view",
  {
    description:
      "App-only: the Void button on the ticket card void_issue draws. Voids `ref` and everything under it, recorded under the person on this machine (config humanName; refused while unset), never the agent. `expect` is the preview's fingerprint: refused with revision_conflict when anything in it changed since. The person decision is what permits the write; marking the tool app-only is a hint that asks hosts to keep it from the model, not a guarantee, so call it only for a person's click.",
    inputSchema: { ref: refSchema, reason: voidReasonSchema, expect: z.string().min(1).describe("The fingerprint of the preview the person confirmed"), ws: wsSchema },
    outputSchema: voidDecisionShape,
    annotations: { title: "Void (from a view)", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    _meta: appOnly,
  },
  ({ ref, reason, expect, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const by = personForWrite();
      const { root, records, warnings } = store.voids().void(ref, { reason, expect }, by, { person: { via: "ticket_card" } });
      return { by, records, notes: warnings, ticket: ticketCard(store, root.id) };
    }),
);

server.registerTool(
  "restore_from_view",
  {
    description:
      "App-only: the Restore button on a voided ticket's card. Brings back `ref` with everything voided with it, recorded under the person on this machine (config humanName; refused while unset), never the agent, and says what could not come back. The person decision is what permits the write; marking the tool app-only is a hint that asks hosts to keep it from the model, not a guarantee, so call it only for a person's click.",
    inputSchema: { ref: refSchema, ws: wsSchema },
    outputSchema: voidDecisionShape,
    annotations: { title: "Restore (from a view)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: appOnly,
  },
  ({ ref, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const by = personForWrite();
      const { root, records, notes } = store.voids().restore(ref, by, { person: { via: "ticket_card" } });
      return { by, records, notes, ticket: ticketCard(store, root.id) };
    }),
);

/**
 * Undoing a scaffold made by mistake (`core/unscaffold.ts`). As for a void: the agent's half reads
 * what it would take and draws it, on a view of its own, and the person's half is that view's
 * button, app-only and recorded under the machine's humanName.
 */
const unscaffoldedRecordShape = z.object({
  id: z.string(),
  title: z.string(),
  identifier: z.string().nullable().describe("Its ticket number before; null on an idea that holds none"),
  number: z.string().nullable().describe("Its permanent idea number, which it goes back to"),
  becomesIdea: z.boolean().describe("Scaffold made it an epic, so it goes back to being an idea; false: it stays an epic and loses its tasks"),
});
const unscaffoldShape = {
  root: unscaffoldedRecordShape,
  subIdeas: z.array(unscaffoldedRecordShape).describe("The sub-ideas scaffolded under it as child epics, undone with it"),
  records: z.array(voidedRecordShape).describe("Every task the scaffolds made, voided"),
  removes: z.array(z.string()).describe("What else goes: the documents and criteria the scaffold wrote, and what named its work elsewhere"),
  keeps: z.array(z.string()).describe("What the scaffold touched and this leaves, each with why"),
};
const scaffoldedRefSchema = refSchema.describe("The scaffolded idea: its epic's ticket number, its idea number (I-APP-12) or its id");
const unscaffoldReasonSchema = z.string().describe("What was wrong with the scaffold. Required; the person reads it, and may change it, before they confirm");

server.registerTool(
  "unscaffold_idea",
  {
    description:
      "Propose undoing a scaffold made by mistake (the wrong breakdown, or an idea that was not ready). It voids every task the scaffold made, here and under the sub-ideas scaffolded with it, takes back the plan document and acceptance criteria it wrote unless somebody changed them, and makes the epic the idea it was, under its idea number, so its plan can be corrected and scaffolded again into fresh tickets. This call writes NOTHING: it answers what would go (`preview.records`, `preview.removes`), what stays (`preview.keeps`) and, in `preview.blockers`, every reason it is refused (a task claimed, started, done, gated, on a branch or linked to an external issue or pull request; work somebody added under the epic; delivery links). Only the person undoes it: a host with MCP Apps draws a card with your reason and an Undo button; in any other host tell them to do it in the epic's ⋯ menu in the web UI or with the command in the text. Never cancel a scaffold's tasks as a substitute.",
    inputSchema: { ref: scaffoldedRefSchema, reason: unscaffoldReasonSchema, ws: wsSchema },
    outputSchema: {
      reason: z.string(),
      preview: z.object({
        ...unscaffoldShape,
        blockers: z.array(z.object({ identifier: z.string(), title: z.string(), problems: z.array(z.string()) })).describe("Why it is refused, by record; [] when the person may undo it"),
        fingerprint: z.string().describe("Names this preview: the confirmation is refused if anything in it changed since"),
      }),
      person: z.string().nullable().describe("The person on this machine (config humanName) the undo is recorded under; null when unset, and then it is refused"),
    },
    annotations: { title: "Propose undoing a scaffold", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    _meta: viewToolMeta("unscaffold"),
  },
  ({ ref, reason, ws }) => {
    try {
      const store = storeFor(ws);
      if (!reason?.trim()) throw new StapleError("validation", "Say what was wrong with it: undoing a scaffold needs a reason.");
      const preview = store.unscaffolds().preview(ref);
      const answer = { reason: reason.trim(), preview, person: configuredHumanName() };
      const confirm = preview.blockers.length > 0 ? "" : `\nYour reason: ${answer.reason}\nThe person confirms it on this card where the host draws one, else in the epic's ⋯ menu in the web UI or with that command.`;
      return { content: [{ type: "text" as const, text: `${unscaffoldPreviewText(preview)}${confirm}` }], structuredContent: { ...answer } };
    } catch (error) {
      return fail(error);
    }
  },
);

server.registerTool(
  "unscaffold_from_view",
  {
    description:
      "App-only: the Undo scaffold button on the card unscaffold_idea draws. Undoes the scaffold of `ref`, recorded under the person on this machine (config humanName; refused while unset), never the agent. `expect` is the preview's fingerprint: refused with revision_conflict when anything in it changed since. The person decision is what permits the write; marking the tool app-only is a hint that asks hosts to keep it from the model, not a guarantee, so call it only for a person's click.",
    inputSchema: { ref: scaffoldedRefSchema, reason: unscaffoldReasonSchema, expect: z.string().min(1).describe("The fingerprint of the preview the person confirmed"), ws: wsSchema },
    outputSchema: {
      by: z.string().describe("The person it is recorded under"),
      reason: z.string(),
      ...unscaffoldShape,
      notes: z.array(z.string()).describe("What could not be done as asked, each as a sentence; [] when all of it was"),
    },
    annotations: { title: "Undo a scaffold (from a view)", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    _meta: appOnly,
  },
  ({ ref, reason, expect, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const by = personForWrite();
      const { warnings, ...undone } = store.unscaffolds().unscaffold(ref, { reason, expect }, by, { person: { via: "unscaffold_card" } });
      return { by, ...undone, notes: warnings };
    }),
);

/**
 * Taking back everything one actor wrote in a time window (`core/actor-retraction.ts`). As for a
 * scaffold: the agent's half reads what it would take and draws it, on a view of its own, and the
 * person's half is that view's button. The actor is `target_actor`, since `actor` on every other
 * tool is who is writing.
 */
const RETRACT_LISTED = 50;
const retractItem = { issueId: z.string(), identifier: issueIdentifierSchema, title: z.string() };
const retractCount = z.number().int();
const actorRetractionShape = {
  actor: z.string(),
  since: z.string().describe("The start of the window, as an instant"),
  until: z.string().nullable().describe("Its end; null: open"),
  except: z.array(z.string()).describe("The records left standing"),
  counts: z
    .object({ records: retractCount, voided: retractCount.describe("Every record the voids take, those under them included"), scaffolds: retractCount, comments: retractCount, documents: retractCount, removes: retractCount, hidden: retractCount, left: retractCount })
    .describe(`How many there are of each. A list below holds the first ${RETRACT_LISTED}`),
  records: z
    .array(
      z.object({
        ...retractItem,
        kind: z.string(),
        size: retractCount.describe("How many records the void takes: it and everything under it"),
        records: z.array(voidedRecordShape),
        others: z.array(z.object({ identifier: issueIdentifierSchema, title: z.string(), createdBy: z.string().nullable() })).describe("Those under it that somebody else created"),
        restore: z.string(),
      }),
    )
    .describe("Records they created: each voided with everything under it"),
  scaffolds: z.array(z.object({ ...retractItem, ...unscaffoldShape, size: retractCount.describe("How many tasks it voids"), restore: z.string() })).describe("Scaffolds they confirmed: undone, as unscaffold_idea does"),
  comments: z
    .array(z.object({ ...retractItem, commentId: z.string(), at: z.string(), excerpt: z.string(), warning: z.string().nullable(), restore: z.string() }))
    .describe("Comments they wrote: retracted"),
  documents: z
    .array(
      z.object({
        ...retractItem,
        key: z.string(),
        revision: retractCount,
        inverse: z.enum(["revert", "retract"]),
        to: retractCount.nullable().describe("The revision a revert goes back to"),
        toAuthor: z.string().nullable(),
        restore: z.string(),
      }),
    )
    .describe("Documents whose current revision is theirs: put back to the newest revision that is not from the window, or retracted when there is none"),
  covered: z.object({ comments: retractCount, documents: retractCount }).describe("Theirs on what is voided: out of sight with it, and back with it"),
  onTasks: z.object({ comments: retractCount, documents: retractCount }).describe("Theirs on the tasks of an undone scaffold: gone with them. They do not come back; scaffolding again makes the tasks afresh"),
  hidden: z
    .array(z.object({ ...retractItem, kind: z.enum(["comment", "document", "file"]), what: z.string(), by: z.string().nullable(), at: z.string() }))
    .describe("What somebody else, or they at another time, wrote on the records that go: hidden with them. Tell the person"),
  removes: z.array(z.string()).describe("What the voids take out of the rest of the workspace"),
  left: z.array(z.object({ ...retractItem, what: z.string(), why: z.string() })).describe("What they wrote that stays, each with why"),
  changes: z
    .object({
      items: z.array(z.object({ kind: z.string(), identifier: issueIdentifierSchema.nullable(), title: z.string().nullable(), count: retractCount, at: z.string() })),
      groups: retractCount,
      total: retractCount,
      disclosure: z.string().describe("How far this device can see. Tell the person"),
    })
    .describe("What they changed on work that stands, which nothing here reverses"),
};
const retractWindowShape = {
  target_actor: z.string().describe("Whose work to take back: the name on it, exactly (an agent's STAPLE_AGENT, or a person's). Not who is asking"),
  since: z.string().describe("The start of the window: an ISO-8601 instant with a zone, or a duration back from now (90m, 2h, 3d)"),
  until: z.string().optional().describe("Its end, the same way. Left out, everything since"),
  except: z.array(refSchema).optional().describe("Records to leave standing, as when one in preview.blockers with `leave: true` cannot be settled. What is above one stands with it, and so does the whole scaffold that made one"),
};
const retractReasonSchema = z.string().describe("What was wrong with the work. Required; the person reads it, and may change it, before they confirm");

/** The lists as an answer carries them: the first of each, and how many there are. */
function listedRetraction<T extends Omit<ActorRetractionPreview, "blockers" | "fingerprint">>({ records, scaffolds, comments, documents, removes, hidden, left, changes, ...rest }: T) {
  const first = <R>(rows: readonly R[]): R[] => rows.slice(0, RETRACT_LISTED);
  return {
    ...rest,
    counts: { records: records.length, voided: records.reduce((sum, item) => sum + item.records.length, 0), scaffolds: scaffolds.length, comments: comments.length, documents: documents.length, removes: removes.length, hidden: hidden.length, left: left.length },
    records: first(records).map((item) => ({ ...item, size: item.records.length, records: first(item.records), others: first(item.others) })),
    scaffolds: first(scaffolds).map((item) => ({ ...item, size: item.records.length, records: first(item.records) })),
    comments: first(comments),
    documents: first(documents),
    removes: first(removes),
    hidden: first(hidden),
    left: first(left),
    changes: { ...changes, items: first(changes.items) },
  };
}

server.registerTool(
  "retract_actor",
  {
    description:
      "Propose taking back everything one actor wrote in a time window, as when an agent misread its brief and left a trail: the records it created are voided, the scaffolds it confirmed undone, its comments retracted, and its documents put back to what they said before. This call writes NOTHING: it answers each item with its inverse, what stays and why (`preview.left`), what it changed that nothing reverses (`preview.changes`, with how far this device can see) and, in `preview.blockers`, every record in the way (claimed, started, done, gated, on a branch or linked to an external issue or pull request). It is all or none; name in `except` the records to leave standing, which clears those with `leave: true`, and tell the person what the others need (`needs`). Only the person takes it back: a host with MCP Apps draws a card with your reason and the button; in any other host tell them to do it from the actor's name on a ticket's Activity tab in the web UI or with the command in the text. For one mistake, take back that one instead: retract_comment, revert_document, void_issue, unscaffold_idea.",
    inputSchema: { ...retractWindowShape, reason: retractReasonSchema, ws: wsSchema },
    outputSchema: {
      reason: z.string(),
      preview: z.object({
        ...actorRetractionShape,
        blockers: z
          .array(
            z.object({
              identifier: z.string(),
              title: z.string(),
              problems: z.array(z.string()),
              leave: z.boolean().describe("Naming it in `except` clears it"),
              needs: z.string().nullable().describe("What has to happen first when naming it in `except` would not do; tell the person"),
            }),
          )
          .describe("What is in the way, by record; [] when the person may take it back"),
        fingerprint: z.string().describe("Names this preview: the confirmation is refused if anything in it changed since"),
      }),
      person: z.string().nullable().describe("The person on this machine (config humanName) it is recorded under; null when unset, and then it is refused"),
    },
    annotations: { title: "Propose taking an actor's work back", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    _meta: viewToolMeta("retract"),
  },
  ({ target_actor, since, until, except, reason, ws }) => {
    try {
      const store = storeFor(ws);
      if (!reason?.trim()) throw new StapleError("validation", "Say what was wrong with it: taking an actor's work back needs a reason.");
      const person = configuredHumanName();
      const preview = store.actorRetractions().preview({ actor: target_actor, since, until, except }, person);
      const { blockers, fingerprint, ...taken } = preview;
      const answer = { reason: reason.trim(), preview: { ...listedRetraction(taken), blockers, fingerprint }, person };
      const confirm = blockers.length > 0 ? "" : `\nYour reason: ${answer.reason}\nThe person confirms it on this card where the host draws one, else from the actor's name on a ticket's Activity tab in the web UI or with that command.`;
      return { content: [{ type: "text" as const, text: `${actorPreviewText(preview, RETRACT_LISTED)}${confirm}` }], structuredContent: { ...answer } };
    } catch (error) {
      return fail(error);
    }
  },
);

server.registerTool(
  "retract_actor_from_view",
  {
    description:
      "App-only: the Take it back button on the card retract_actor draws. Takes back everything `target_actor` wrote in the window, all of it or none, recorded under the person on this machine (config humanName; refused while unset), never the agent. `expect` is the preview's fingerprint: refused with revision_conflict when anything in it changed since. The person decision is what permits the write; marking the tool app-only is a hint that asks hosts to keep it from the model, not a guarantee, so call it only for a person's click.",
    inputSchema: { ...retractWindowShape, reason: retractReasonSchema, expect: z.string().min(1).describe("The fingerprint of the preview the person confirmed"), ws: wsSchema },
    outputSchema: {
      by: z.string().describe("The person it is recorded under"),
      reason: z.string(),
      ...actorRetractionShape,
      notes: z.array(z.string()).describe("What could not be done as asked, each as a sentence; [] when all of it was"),
    },
    annotations: { title: "Take an actor's work back (from a view)", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    _meta: appOnly,
  },
  ({ target_actor, since, until, except, reason, expect, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const by = personForWrite();
      const { warnings, reason: said, ...taken } = store.actorRetractions().retract({ actor: target_actor, since, until, except }, { reason, expect }, by, { person: { via: "retract_card" } });
      return { by, reason: said, ...listedRetraction(taken), notes: warnings };
    }),
);

/**
 * A person's comment and edit from the In this thread card. App-only like the gate tools above,
 * and recorded under the machine's humanName (refused while it is unset: there is no gate owner to
 * fall back on), never STAPLE_AGENT. Both are safe to retry: a comment names an idempotency key, so
 * a retry after a lost answer replays it; an edit names the values the card showed, so a retry that
 * finds them already saved writes nothing, and one that finds somebody else's change is refused.
 */
server.registerTool(
  "comment_from_view",
  {
    description:
      "App-only: Comment on a ticket from the In this thread card. Records the comment under the person on this machine (config humanName; refused while unset), never the agent. idempotency_key is required: a retry with the same key replays the first comment (replayed: true) instead of posting twice. Hosts hide it from the model; an agent comments with add_comment.",
    inputSchema: {
      ref: refSchema,
      body: z.string().describe("The person's comment"),
      idempotency_key: z.string().min(8).max(200).describe("The card's token for this one comment: a retry sends the same one"),
      view: viewSchema,
      ws: wsSchema,
    },
    outputSchema: {
      comment: z.object(commentShape),
      ...replayedShape,
      by: z.string().describe("The person the comment is recorded under"),
      via: z.enum(DECISION_VIEW_IDS),
      ticket: z.object(ticketCardShape).describe("The ticket as it now stands, as show_ticket answers it"),
    },
    annotations: {
      title: "Comment (from a view)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: appOnly,
  },
  ({ ref, body, idempotency_key, view, ws }) =>
    run(() => {
      const store = storeFor(ws);
      if (!body?.trim()) throw new StapleError("validation", "A comment needs some text. Nothing was written.");
      const person = personForWrite();
      // The person's words as they wrote them: a leading indent may be a code block.
      const { comment, replayed } = store.addCommentResult(ref, body, person, "user", {
        idempotencyKey: idempotency_key,
        person: { via: view },
      });
      // A replay answers with whoever the first comment is recorded under.
      return { comment, replayed, by: comment.author, via: view, ticket: ticketCard(store, ref) };
    }),
);

server.registerTool(
  "edit_from_view",
  {
    description:
      "App-only: Edit a ticket's title or description from the In this thread card, recorded under the person on this machine (config humanName; refused while unset), never the agent. `base` is what the card showed for each field it changes: a field still at its base is written; a field already at the new value is left (a retry after a lost answer writes nothing, changed: false); a field somebody changed since is refused with conflict and nothing is written. Hosts hide it from the model; an agent edits with update_task.",
    inputSchema: {
      ref: refSchema,
      title: z.string().optional().describe("The new title"),
      description: z.string().optional().describe("The new description; an empty string clears it"),
      base: z
        .object({ title: z.string().optional(), description: z.string().nullable().optional() })
        .describe("What the card showed for each field it changes (null or empty: no description)"),
      view: viewSchema,
      ws: wsSchema,
    },
    outputSchema: {
      changed: z.array(z.enum(["title", "description"])).describe("The fields this call wrote; [] when they already stood at the new values"),
      by: z.string().describe("The person the edit is recorded under"),
      via: z.enum(DECISION_VIEW_IDS),
      ticket: z.object(ticketCardShape).describe("The ticket as it now stands, as show_ticket answers it"),
    },
    annotations: {
      title: "Edit (from a view)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: appOnly,
  },
  ({ ref, title, description, base, view, ws }) =>
    run(() => {
      const store = storeFor(ws);
      if (title === undefined && description === undefined) throw new StapleError("validation", "Nothing to edit: send a title, a description or both.");
      if (title !== undefined && title.trim() === "") throw new StapleError("validation", "A title cannot be empty. Nothing was written.");
      const person = personForWrite();
      // The compare and the write are one transaction: nobody's edit lands between them.
      const changed = store.journaled(() => {
        const current = store.getIssue(ref);
        const text = (value: string | null | undefined) => (value ?? "").trim();
        const fields = [
          title === undefined ? null : { name: "title" as const, now: text(current.title), next: text(title), base: base.title },
          description === undefined ? null : { name: "description" as const, now: text(current.description), next: text(description), base: base.description, raw: description },
        ].filter((field) => field !== null);
        const stale = fields.filter((field) => field.now !== field.next && (field.base === undefined || field.now !== text(field.base)));
        if (stale.length > 0) {
          throw new StapleError(
            "conflict",
            `${current.identifier}'s ${stale.map((field) => field.name).join(" and ")} changed since the card read it. Nothing was written; read it again and reapply your edit.`,
            { identifier: current.identifier, fields: stale.map((field) => field.name) },
          );
        }
        const write = fields.filter((field) => field.now !== field.next);
        if (write.length > 0) {
          // Compared trimmed; a description is stored as the person wrote it.
          const patch: { title?: string; description?: string; person: { via: string } } = { person: { via: view } };
          for (const field of write) patch[field.name] = field.name === "description" && "raw" in field ? field.raw : field.next;
          store.updateIssue(ref, patch, person);
        }
        return write.map((field) => field.name);
      });
      return { changed, by: person, via: view, ticket: ticketCard(store, ref) };
    }),
);

/**
 * "Remember on this machine" in a card's Open in Staple chooser. APP-ONLY, like the view tools
 * above: a person's pick in a view, never the model's. It writes this machine's openDestination
 * (config.json), nothing in the workspace, and refuses a destination with no address here.
 */
server.registerTool(
  "set_open_destination_from_view",
  {
    description:
      "App-only: Remember on this machine, in a card's Open in Staple chooser. Saves where Open in Staple goes without asking on this machine (config openDestination: local or tailnet), the same setting as staple config set openDestination. Refused when STAPLE_UI_URL is set or the destination has no address here; the same value twice changes nothing. Hosts hide it from the model.",
    inputSchema: {
      destination: z.enum(["local", "tailnet"]).describe("The destination the person picked"),
    },
    outputSchema: {
      openDestination: z.enum(["local", "tailnet"]).describe("Where Open in Staple now goes without asking"),
      previous: z.enum(["ask", "local", "tailnet"]).describe("What it was before"),
      changed: z.boolean().describe("False when it already was this destination: nothing was written"),
    },
    annotations: {
      title: "Remember Open in Staple destination (from a view)",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: appOnly,
  },
  ({ destination }) => run(() => rememberOpenDestination(destination)),
);

server.registerTool(
  "add_comment",
  {
    description:
      "Comment on an issue (author_type: agent|user|system). Pass idempotency_key for safe retries — the same key on the same issue replays the original comment instead of double-posting, and the reply says replayed: true.",
    inputSchema: {
      ref: refSchema,
      body: z.string(),
      actor: actorSchema,
      author: z.string().optional().describe("Legacy alias for actor (actor wins when both are sent)"),
      author_type: z.enum(["user", "agent", "system"]).optional(),
      idempotency_key: z
        .string()
        .optional()
        .describe("Retry token, unique per issue: a repeat returns the original comment, with deletedAt set when it was retracted since (it stays retracted)"),
      ws: wsSchema,
    },
    outputSchema: { ...commentShape, ...replayedShape, ...worklogField },
    annotations: {
      title: "Add comment",
      readOnlyHint: false,
      destructiveHint: false,
      // Not idempotent in general — only when the caller supplies idempotency_key.
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ref, body, actor, author, author_type, idempotency_key, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const who = requireActor(actor, author);
      const { comment, replayed } = store.addCommentResult(ref, body, who, author_type ?? "agent", { idempotencyKey: idempotency_key });
      // A replay writes nothing now, so it says nothing about who holds the ticket now.
      if (!replayed) attachHolderSession(store, ref, who, { clientName: server.server.getClientVersion()?.name });
      return { ...comment, replayed, ...worklogNudge(store, ref, comment.author) };
    }),
);

server.registerTool(
  "list_comments",
  {
    description: "List comments on an issue, oldest first. Paginated: pass nextCursor back to continue.",
    inputSchema: {
      ref: refSchema,
      limit: limitSchema(COMMENT_PAGE_LIMITS),
      cursor: cursorSchema,
      ws: wsSchema,
    },
    outputSchema: { items: z.array(z.object(commentShape)), ...pageTailShape },
    annotations: { title: "List comments", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, limit, cursor, ws }) =>
    run(() => {
      const window = pageWindow({ t: "list_comments", ws, ref }, { limit, cursor }, COMMENT_PAGE_LIMITS);
      const { items, hasMore } = storeFor(ws).listCommentsPage(ref, window);
      return { items, nextCursor: nextCursorFor(window, items.length, hasMore), hasMore };
    }),
);

server.registerTool(
  "retract_comment",
  {
    description:
      "Retract a comment you wrote that is wrong: it leaves get_task, search, events_since and the other reads, and the history keeps it with who, when and why. Yours only, on a ticket you hold; any other is a person's to retract. A comment that records a gate approval or a send-back is refused, since retracting it would not undo the decision; so is one on a ticket that has been through a gate, unless it was posted with an idempotency_key, since it may record one. Only a person brings it back (staple comment restore, or the web UI). Comment ids are in get_task and list_comments.",
    inputSchema: {
      comment_id: z.string().describe("The comment's id"),
      reason: z.string().describe("Why it should not be read. Required; kept with the comment"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: retractedCommentShape,
    annotations: { title: "Retract comment", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  ({ comment_id, reason, actor, ws }) => run(() => storeFor(ws).retractComment(comment_id, { reason }, requireActor(actor))),
);

server.registerTool(
  "restore_comment",
  {
    description:
      "App-only: Restore on the ticket card. Brings a retracted comment back and records it under the person on this machine (config humanName; refused while unset), never the agent. Hosts hide it from the model: restoring is a person's decision, made with staple comment restore <comment-id> --person, or in the web UI.",
    inputSchema: {
      comment_id: z.string().describe("The retracted comment's id"),
      view: viewSchema,
      ws: wsSchema,
    },
    outputSchema: {
      comment: z.object(commentShape),
      by: z.string().describe("The person the restore is recorded under"),
      via: z.enum(DECISION_VIEW_IDS),
      ticket: z.object(ticketCardShape).describe("The ticket as it now stands, as show_ticket answers it"),
    },
    annotations: { title: "Restore comment (from a view)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: appOnly,
  },
  ({ comment_id, view, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const person = personForWrite();
      const comment = store.restoreComment(comment_id, { person: { via: view } }, person);
      return { comment, by: person, via: view, ticket: ticketCard(store, comment.issueId) };
    }),
);

for (const name of ["link_tasks", "relate"]) server.registerTool(
  name,
  {
    description: relationHelp + "\nUse the consumer or milestone workspace. Choose check to preview, set to save, or remove to unlink. Supply replace only when changing a ticket relation. Use scope to edit watched paths, [] to clear.",
    inputSchema: {
      producer: refSchema, consumer: refSchema, type: z.enum(["blocks", "contract", "verified-with", "may-affect"]).optional(),
      scope: z.array(z.string()).nullable().optional(),
      action: z.enum(["check", "set", "remove", "scope"]).optional().describe("Defaults to set"),
      checkpoint: z.union([z.number().int().positive(), z.string()]).optional().describe("One-based position or stable checkpoint ID for verified-with only"),
      replace: z.enum(["blocks", "contract", "may-affect"]).optional(), actor: actorSchema, ws: wsSchema,
    },
    annotations: { title: "Relate tickets", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  ({ ws, actor, action, ...link }) => run(() => storeFor(ws).relation(action ?? "set", link, action === "check" ? null : requireActor(actor))),
);

server.registerTool(
  "set_blocked_by",
  {
    description:
      "Replace the FULL blocked-by set of an issue (empty array clears). Rejects cycles and self-blocking. Emits a blockers_resolved event when the new set is already fully resolved.",
    inputSchema: { ref: refSchema, blockers: z.array(refSchema), actor: actorSchema, ws: wsSchema },
    // Destructive: replaces the FULL set, so it can drop edges the caller never named.
    annotations: {
      title: "Replace blockers",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ({ ref, blockers, actor, ws }) =>
    run(() => storeFor(ws).setBlockedBy(ref, blockers, requireActor(actor))),
);

const pageRevision = z.union([z.number().int().positive().safe(), z.string().uuid().toLowerCase()]).describe("Revision number or immutable revision UUID");
const pageName = z.string().min(1).describe("Stable workspace page name");

server.registerTool(
  "search_pages",
  {
    description: "Search active workspace pages with ranked snippets. An omitted or blank query lists the latest pages. Ticket document matches are separate and require a nonblank query. Use get_page for text.",
    inputSchema: {
      ws: wsSchema, query: z.string().optional(), project: z.string().optional(), tag: z.string().optional(),
      limit: z.number().int().nonnegative().safe().optional(), include_ticket_docs: z.boolean().optional(),
    },
    annotations: { title: "Search pages", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws, query, project, tag, limit = 50, include_ticket_docs }) => run(() => {
    const pages = storeFor(ws).pages();
    if (query?.trim()) return pages.searchPages(query, { project, tag, limit, includeTicketDocs: include_ticket_docs });
    const latest = pages.listPages({ project, tag });
    return { ...latest, pages: latest.pages.slice(0, limit), ticketDocuments: [] };
  }),
);

server.registerTool(
  "get_page",
  {
    description: "Read one workspace page at its head or a chosen revision. Optionally include history with pins and linked work. Task context only names linked pages.",
    inputSchema: {
      ws: wsSchema, name: pageName, revision: pageRevision.optional(),
      include_revisions: z.boolean().optional(), include_links: z.boolean().optional(),
    },
    annotations: { title: "Read page", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws, name, revision, include_revisions, include_links }) => run(() => {
    const store = storeFor(ws);
    const pages = store.pages();
    return store.readScope(() => ({
      ...pages.getPage(name, revision),
      ...(include_revisions ? { revisions: pages.listRevisions(name) } : {}),
      ...(include_links ? { links: pages.listPageLinks(name).map(pageLinkMetadata) } : {}),
    }));
  }),
);

server.registerTool(
  "put_page",
  {
    description: "Create a workspace page or append a revision. Once the name exists, supply base_revision from get_page. Re-read on revision_conflict.",
    inputSchema: {
      ws: wsSchema, actor: actorSchema, name: pageName, body: z.string(), title: z.string().optional(),
      project: z.string().optional(), tags: z.array(z.string()).optional(), base_revision: pageRevision.optional(), summary: z.string().optional(),
    },
    annotations: { title: "Write page", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  ({ ws, actor, name, body, title, project, tags, base_revision, summary }) => run(() =>
    storeFor(ws).pages().putPage(name, body, {
      author: requireActor(actor), title, projectId: project, tags, baseRevision: base_revision ?? 0, changeSummary: summary,
    }),
  ),
);

server.registerTool(
  "link_page",
  {
    description: "Link a page to a ticket, feature or milestone, or unlink it. New links follow the latest. Set mode explicitly to change a link. Pinned links default to the current head.",
    inputSchema: {
      ws: wsSchema, actor: actorSchema, name: pageName, ref: refSchema,
      action: z.enum(["link", "unlink"]).optional(), mode: z.enum(["live", "pinned"]).optional(), revision: pageRevision.optional(),
    },
    annotations: { title: "Link page", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  ({ ws, actor, name, ref, action, mode, revision }) => run(() => {
    const author = requireActor(actor);
    const pages = storeFor(ws).pages();
    if (action === "unlink") {
      if (mode || revision !== undefined) throw new StapleError("validation", "Only a link takes a mode or revision.");
      return { unlinked: pages.unlinkPage(name, ref) };
    }
    return pageLinkMetadata(pages.linkPage(name, ref, { mode, revision, author }));
  }),
);

server.registerTool(
  "put_document",
  {
    description:
      "Create or update a keyed, revisioned document on an issue (e.g. key 'plan', 'notes'). Pass base_revision for optimistic concurrency — a stale base returns revision_conflict with the current revision; re-read and merge, don't overwrite. This replaces loose plan.md files.",
    inputSchema: {
      ref: refSchema,
      key: z.string(),
      body: z.string(),
      base_revision: z.number().int().optional(),
      change_summary: z.string().optional(),
      title: z.string().optional(),
      instructions: z
        .boolean()
        .optional()
        .describe(
          "true: this revision is an instruction document, delivered to every ticket beneath this issue (descendants, milestone members) and to every run that takes one, and an instructions_changed event is raised. false: it stops being one. Omitted: keeps what the current revision says",
        ),
      actor: actorSchema,
      ws: wsSchema,
    },
    // Revisions are append-only, so nothing is destroyed, but each call mints a new one.
    annotations: {
      title: "Write document",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ref, key, body, base_revision, change_summary, title, instructions, actor, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const author = requireActor(actor);
      const result = store.putDocument(ref, key, body, {
        baseRevision: base_revision,
        changeSummary: change_summary,
        title,
        instructions,
        author,
      });
      return { ...result, ...worklogNudge(store, ref, author) };
    }),
);

server.registerTool(
  "get_document",
  {
    description: "Read an issue document (latest revision unless one is specified).",
    inputSchema: { ref: refSchema, key: z.string(), revision: z.number().int().optional(), ws: wsSchema },
    annotations: { title: "Read document", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, key, revision, ws }) => run(() => storeFor(ws).getDocument(ref, key, revision)),
);

server.registerTool(
  "list_document_revisions",
  {
    description:
      "Revision history of one keyed document on an issue, newest revision first (revision number, author, change summary, timestamp). Pass a revision number to get_document to read that revision. An unknown document key returns an empty list, not an error. Same rows as `staple doc <ref> <key> --revisions --json`.",
    inputSchema: {
      ref: refSchema,
      key: z.string().describe("Document key (e.g. 'plan', 'worklog', 'notes')"),
      ws: wsSchema,
    },
    outputSchema: {
      revisions: z.array(
        z.object({
          revision: z.number().int(),
          author: z.string().nullable(),
          changeSummary: z.string().nullable(),
          createdAt: z.string(),
          retracted: z.boolean().describe("This revision retracted the document; its changeSummary is the reason"),
        }),
      ),
    },
    annotations: { title: "List document revisions", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, key, ws }) =>
    run(() => {
      if (!key.trim()) throw new StapleError("validation", "list_document_revisions needs a document key.");
      return { revisions: storeFor(ws).listDocumentRevisions(ref, key) };
    }),
);

const takeBackShape = {
  ref: refSchema,
  key: z.string().describe("Document key (e.g. 'plan', 'notes')"),
};
const readRevisionSchema = z.number().int().optional().describe("The revision you read: a newer one refuses the write with revision_conflict");

server.registerTool(
  "revert_document",
  {
    description:
      "Put a document of yours back to an earlier revision: writes that revision's text and its instruction flag forward as a new revision, with your reason, and keeps every revision in the history. For your own wrong document only: on a ticket you hold, whose current revision you wrote, and with no revision of anyone else's after the one you name. Anything else is refused with validation and is the person's to do. Retracting the document altogether is retract_document. A document the plan writes itself (breakdown, shape-proposal, classify, import-source, delivered-note) is refused. In a synced workspace a refusal may ask for a sync first (detail.syncFirst); nothing was written, so sync and try again. Same as `staple doc <ref> <key> --revert N --reason R`.",
    inputSchema: {
      ...takeBackShape,
      revision: z.number().int().min(1).describe("The revision to go back to (list_document_revisions)"),
      reason: z.string().describe("Why the current text is wrong. Required"),
      base_revision: readRevisionSchema,
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: { key: z.string(), revision: z.number().int(), instructions: z.boolean(), revertedTo: z.number().int(), ...worklogField },
    // Append-only, but it changes what every reader takes the document to say.
    annotations: { title: "Revert document", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  ({ ref, key, revision, reason, base_revision, actor, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const who = requireActor(actor);
      return { ...store.revertDocument(ref, key, revision, { reason, baseRevision: base_revision }, who), ...worklogNudge(store, ref, who) };
    }),
);

server.registerTool(
  "retract_document",
  {
    description:
      "Take a document of yours that should not exist out of everything that reads it: get_task, search, the plan, and the instructions of every ticket beneath. It writes an empty revision marked retracted, with your reason; the history keeps the text. Only on a ticket you hold, and only a document whose every revision is yours: when someone else wrote part of it, use revert_document to go back to theirs. Anything else is refused with validation and is the person's to do. Only the person can restore it, and only if it still fits the record: show_ticket with retracted: true gives them a Restore button, or they run `staple doc <ref> <key> --restore --person`. In a synced workspace a refusal may ask for a sync first (detail.syncFirst); nothing was written, so sync and try again. Same as `staple doc <ref> <key> --retract --reason R`.",
    inputSchema: {
      ...takeBackShape,
      reason: z.string().describe("Why the document is wrong. Required"),
      base_revision: readRevisionSchema,
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: {
      key: z.string(),
      revision: z.number().int().describe("The revision that retracted it"),
      restores: z.number().int().describe("The revision a restore copies forward"),
      ...worklogField,
    },
    annotations: { title: "Retract document", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  ({ ref, key, reason, base_revision, actor, ws }) =>
    run(() => {
      const store = storeFor(ws);
      const who = requireActor(actor);
      return { ...store.retractDocument(ref, key, { reason, baseRevision: base_revision }, who), ...worklogNudge(store, ref, who) };
    }),
);

server.registerTool(
  "restore_document",
  {
    description:
      "App-only: the Restore button beside a retracted document on the ticket card. Brings the document back as it last read, instruction flag included, recorded under the person on this machine (config humanName; refused while unset), never the agent. Hosts hide it from the model: restoring is the person's, here, on the Documents tab in the web UI, or with staple doc <ref> <key> --restore --person.",
    inputSchema: {
      ...takeBackShape,
      base_revision: z.number().int().optional().describe("The retraction the card showed: a newer revision refuses the write with revision_conflict"),
      view: viewSchema,
      ws: wsSchema,
    },
    outputSchema: {
      key: z.string(),
      revision: z.number().int(),
      instructions: z.boolean(),
      restoredFrom: z.number().int(),
      by: z.string().describe("The person the restore is recorded under"),
      via: z.enum(DECISION_VIEW_IDS),
      ticket: z.object(ticketCardShape).describe("The ticket as it now stands, as show_ticket answers it with retracted"),
    },
    annotations: { title: "Restore document (from a view)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: appOnly,
  },
  ({ ref, key, base_revision, view, ws }) =>
    run(() => {
      const person = personForWrite(undefined, "A restore from a card");
      const store = storeFor(ws);
      const restored = store.restoreDocument(ref, key, { baseRevision: base_revision, person: { via: view } }, person);
      return { ...restored, by: person, via: view, ticket: ticketCard(store, ref, undefined, undefined, { retracted: true }) };
    }),
);

server.registerTool(
  "list_files",
  {
    description:
      "List the files attached to an issue. Metadata only: filename, sniffed media type, size, SHA-256, and whether the bytes travelled. Never the bytes.",
    inputSchema: { ref: refSchema, ws: wsSchema },
    outputSchema: { files: z.array(z.object(attachmentMetaShape)) },
    annotations: { title: "List files", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, ws }) => run(() => ({ files: storeFor(ws).listFiles(ref) })),
);

server.registerTool(
  "attach_file",
  {
    description:
      "Attach a file to an issue. Pass path (a file on this machine) or bytes_base64, and a filename when the bytes are not a path. The media type is sniffed from the bytes, not the name. A file over 32 MiB is refused and nothing is written. A file small enough to inline syncs its bytes; a larger one syncs metadata only.",
    inputSchema: {
      ref: refSchema,
      path: z.string().optional().describe("Path of the file on this machine"),
      bytes_base64: z.string().optional().describe("The file, base64, when it is not a path"),
      filename: z.string().optional().describe("Name to store. Required with bytes_base64; defaults to the path's base name"),
      caption: z.string().max(280).optional(),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: attachmentMetaShape,
    annotations: {
      title: "Attach file",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ref, path, bytes_base64, filename, caption, actor, ws }) =>
    run(() => {
      if ((path === undefined) === (bytes_base64 === undefined)) {
        throw new StapleError("validation", "attach_file needs a path or bytes_base64, and not both.");
      }
      const bytes = path !== undefined ? readInputFile(path, "attach_file path") : Buffer.from(bytes_base64!, "base64");
      const name = filename ?? (path !== undefined ? basename(path) : "");
      if (!name) throw new StapleError("validation", "attach_file needs a filename when the bytes are base64.");
      return storeFor(ws).attachFile(ref, {
        filename: name,
        bytes,
        caption: caption ?? null,
        author: requireActor(actor),
      });
    }),
);

server.registerTool(
  "export_file",
  {
    description:
      "Write one attachment's bytes to a path on this machine. The result is the metadata plus that path, never the bytes. A file whose bytes did not travel with sync is not_found and says so.",
    inputSchema: {
      id: z.string().describe("Attachment id"),
      out: z.string().describe("Path to write"),
      ws: wsSchema,
    },
    outputSchema: { ...attachmentMetaShape, out: z.string() },
    annotations: {
      title: "Export file",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ({ id, out, ws }) =>
    run(() => {
      const file = storeFor(ws).readFile(id);
      writeFileSync(out, file.bytes);
      return { ...file.meta, out };
    }),
);

server.registerTool(
  "remove_file",
  {
    description: "Remove an attachment. A second call finds nothing and is refused with not_found.",
    inputSchema: { id: z.string(), actor: actorSchema, ws: wsSchema },
    outputSchema: attachmentMetaShape,
    annotations: {
      title: "Remove file",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ id, actor, ws }) => run(() => storeFor(ws).removeFile(id, requireActor(actor))),
);

server.registerTool(
  "events_since",
  {
    description:
      "Workspace event log after a cursor (seq). Poll at session start to learn what changed: blockers_resolved and children_complete events tell you which of your issues became workable. A comment_added event of a comment retracted since has preview null and retracted true.",
    inputSchema: {
      since: z.number().int().optional().describe("Last seq you have seen (default 0)"),
      limit: z.number().int().positive().max(500).optional(),
      ws: wsSchema,
    },
    annotations: { title: "Events since cursor", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ since, limit, ws }) => run(() => storeFor(ws).listEvents(since ?? 0, limit ?? 200)),
);

/**
 * ---------------------------------------------------------------- vocabulary
 *
 * The workspace's statuses and kinds are DATA (STA-140), so an agent has to be
 * able to read them before it sets one, and a human's agent has to be able to
 * change them without a shell. Four tools: two reads, two ordered write batches.
 */
const statusRowShape = {
  id: z.string(),
  label: z.string(),
  category: z.enum(STATUS_CATEGORIES).describe("Fixed behaviour class; NOT configurable"),
  sortOrder: z.number(),
  isBuiltin: z.boolean().describe("True for a row staple seeded. Informational — built-ins are editable."),
};
type _StatusRowMatchesInterface = Expect<
  Equals<z.infer<z.ZodObject<typeof statusRowShape>>, WorkspaceStatus>
>;

const kindRowShape = {
  id: z.string(),
  label: z.string(),
  sortOrder: z.number(),
  isBuiltin: z.boolean(),
};
type _KindRowMatchesInterface = Expect<
  Equals<z.infer<z.ZodObject<typeof kindRowShape>>, WorkspaceKind>
>;

/**
 * A kind's resolved appearance (R5a, STA-181), the same record `staple kinds
 * ls --json` and `/api/settings` serve. No colour field, on purpose: hue is a
 * status-category property and a kind glyph is monochrome.
 */
const kindAppearanceShape = z.object({
  source: z
    .enum(KIND_APPEARANCE_SOURCES)
    .describe('Where the web icon comes from; "none" means the built-in mark'),
  value: z.string().describe('A canonical Lucide key, an emoji, or "" for none'),
  label: z.string().describe("Accessible name — the kind label unless the operator set one"),
  fallback: z.string().describe("What a terminal prints instead of the icon"),
});
const kindWithAppearanceShape = { ...kindRowShape, appearance: kindAppearanceShape };
type _KindWithAppearanceMatchesInterface = Expect<
  Equals<z.infer<z.ZodObject<typeof kindWithAppearanceShape>>, KindWithAppearance>
>;

/**
 * One registered workspace setting with its provenance (R6d, STA-179) — the
 * registry's `SettingValueView`, which `/api/settings` serves under `values`
 * and `staple settings get` prints, so every surface answers the same object.
 */
const settingValueShape = {
  key: z.string(),
  scope: z.enum(["workspace", "global"]),
  value: z.unknown().optional().describe("Absent when redacted"),
  source: z.enum(["default", "workspace", "config", "env"]).describe("Where the effective value came from; env: a labs.<id> experiment forced by this process's STAPLE_LABS, never stored"),
  version: z.number(),
  redacted: z.literal(true).optional(),
  lockedBy: z.literal("env").optional().describe("source env only: set by the environment, not changeable here"),
  stored: z.unknown().optional().describe("source env only: the stored value (null when nothing is), which applies again without STAPLE_LABS"),
};

/**
 * One op. A BATCH rather than a tool per verb because "add awaiting_approval and
 * put it after in_review" is a single intention, and splitting it over two calls
 * leaves a window where every board in the workspace is visibly wrong. Applied
 * in order, in one transaction: all of it lands or none of it does.
 */
const vocabularyOpSchema = z
  .object({
    op: z.enum(["add", "rename", "recategorize", "reorder", "remove"]),
    id: z.string().optional().describe("Target id; required for every op except reorder"),
    label: z.string().optional().describe("Display label. Required for rename; derived from the id on add."),
    category: z
      .enum(STATUS_CATEGORIES)
      .optional()
      .describe("Statuses only. Required for add; the behaviour the status inherits."),
    after: z
      .string()
      .nullable()
      .optional()
      .describe("add only: place directly after this id. Omit or null to append."),
    ids: z.array(z.string()).optional().describe("reorder only: EVERY id, in the order you want."),
    migrateTo: z
      .string()
      .nullable()
      .optional()
      .describe("remove only: move every issue that still carries this id onto that one. Required when any do."),
  })
  .describe("One vocabulary edit; ops apply in order, in a single transaction");

/** zod's optional-everything shape, narrowed to what the store's union demands. */
function toVocabularyOp(raw: z.infer<typeof vocabularyOpSchema>): VocabularyOp {
  const need = (value: string | undefined, field: string): string => {
    if (value === undefined || value.trim() === "") {
      throw new StapleError("validation", `"${raw.op}" needs "${field}"`);
    }
    return value;
  };
  switch (raw.op) {
    case "add":
      return { op: "add", id: need(raw.id, "id"), label: raw.label, category: raw.category, after: raw.after };
    case "rename":
      return { op: "rename", id: need(raw.id, "id"), label: need(raw.label, "label") };
    case "recategorize":
      return { op: "recategorize", id: need(raw.id, "id"), category: need(raw.category, "category") };
    case "reorder":
      if (!raw.ids) throw new StapleError("validation", '"reorder" needs "ids"');
      return { op: "reorder", ids: raw.ids };
    case "remove":
      return { op: "remove", id: need(raw.id, "id"), migrateTo: raw.migrateTo };
  }
}

server.registerTool(
  "list_statuses",
  {
    description:
      "This workspace's status vocabulary, in configured order — the order the board, tree and group headers use. Every status carries a CATEGORY from a fixed set (unstarted, ready, active, review, gated, blocked, done, cancelled) and ALL behaviour keys off that category, never off the id: checkout claims from ready/unstarted/blocked, a claim only ever sits in active, done/cancelled mean resolved. Read this before setting a status you did not get from a task.",
    inputSchema: { ws: wsSchema },
    outputSchema: { statuses: z.array(z.object(statusRowShape)) },
    annotations: { title: "List statuses", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws }) => run(() => ({ statuses: storeFor(ws).getStatuses() })),
);

server.registerTool(
  "list_kinds",
  {
    description:
      "This workspace's issue-kind vocabulary (epic, task, bug, chore, spike by default), in configured order, each with its resolved appearance (icon source and value, accessible label, terminal fallback). Kinds are a label for what a ticket IS; unlike statuses they carry no behaviour.",
    inputSchema: { ws: wsSchema },
    outputSchema: { kinds: z.array(z.object(kindWithAppearanceShape)) },
    annotations: { title: "List kinds", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws }) => run(() => ({ kinds: storeFor(ws).getKindsWithAppearance() })),
);

server.registerTool(
  "update_statuses",
  {
    description:
      "Change the status vocabulary: add, rename, recategorize, reorder, remove. Ops apply IN ORDER in one transaction. Removing a status that issues still carry requires migrateTo, and removing the last status of a category staple writes into (unstarted, ready, active, blocked, done, cancelled) is refused outright. Returns the full new list. This reorders every board and tree in the workspace — do it because a human asked.",
    inputSchema: { ops: z.array(vocabularyOpSchema).min(1), actor: z.string().optional(), ws: wsSchema },
    outputSchema: { statuses: z.array(z.object(statusRowShape)) },
    annotations: {
      title: "Update statuses",
      readOnlyHint: false,
      // Removal rewrites the status of every issue that carried it.
      destructiveHint: true,
      // add/remove of the same id are not; a reorder of the same list is. Say no.
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ops, actor, ws }) =>
    run(() => ({
      statuses: storeFor(ws).applyStatusOps(ops.map(toVocabularyOp), requireActor(actor)),
    })),
);

server.registerTool(
  "update_kinds",
  {
    description:
      "Change the issue-kind vocabulary: add, rename, reorder, remove. Same batch semantics as update_statuses; recategorize is not valid here because kinds have no category. Removing a kind issues still carry requires migrateTo. Returns the full new list.",
    inputSchema: { ops: z.array(vocabularyOpSchema).min(1), actor: z.string().optional(), ws: wsSchema },
    outputSchema: { kinds: z.array(z.object(kindRowShape)) },
    annotations: {
      title: "Update kinds",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ ops, actor, ws }) =>
    run(() => ({ kinds: storeFor(ws).applyKindOps(ops.map(toVocabularyOp), requireActor(actor)) })),
);

server.registerTool(
  "cross_link",
  {
    description:
      "Cross-workspace dependency via the hub: blocker_identifier blocks blocked_identifier (identifiers like GAR-12 resolve through workspace prefixes). Use for work that depends on another repo.",
    // No `ws`: this is hub-wide by construction — both sides are named by their
    // prefixed identifier and nothing here opens a workspace store. It therefore
    // also works from a directory that has no workspace at all.
    inputSchema: {
      blocker_identifier: z.string(),
      blocked_identifier: z.string(),
    },
    // INSERT OR IGNORE against a UNIQUE constraint, so re-linking is a no-op.
    annotations: {
      title: "Cross-workspace link",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ({ blocker_identifier, blocked_identifier }) =>
    run(() => sharedHub().addCrossLink(blocker_identifier, blocked_identifier)),
);

server.registerTool(
  "hub_overview",
  {
    description:
      "Holistic view across all registered workspaces: workspaces (with availability), cross-workspace links, this issue's cross blockers if ref given, and recent hub events (cross_blockers_resolved). Also the way to discover slugs/prefixes to pass as ws elsewhere.",
    // No `ws`: reporting on every registered workspace IS the point — scoping it
    // to one would defeat the tool. Reads the hub only, so no workspace needed.
    inputSchema: {
      ref: z.string().optional().describe("Optional identifier to report cross-blocker readiness for"),
      events_limit: limitSchema(HUB_EVENT_PAGE_LIMITS),
      events_cursor: cursorSchema,
    },
    annotations: { title: "Hub overview", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, events_limit, events_cursor }) =>
    run(() => {
      // The hub event log has a monotonic seq, so its cursor seeks rather than
      // skips. This is a snapshot view: for continuous polling use events_since.
      const limit = clampLimit(events_limit, HUB_EVENT_PAGE_LIMITS);
      const since = events_cursor ? decodeSeqCursor(events_cursor) : 0;
      const hub = sharedHub();
      const rows = hub.listHubEvents(since, limit + 1);
      const items = rows.slice(0, limit);
      const hasMore = rows.length > limit;
      return {
        workspaces: hub.list(),
        crossLinks: hub.shownCrossLinks(),
        crossBlockers: ref ? hub.crossBlockersOf(ref) : undefined,
        hubEvents: {
          items,
          nextCursor: hasMore ? encodeSeqCursor(items[items.length - 1]!.seq) : null,
          hasMore,
        },
      };
    }),
);

/**
 * STA-249 — the three verbs that let an agent clean up after itself.
 *
 * `init` registered a workspace and nothing ever removed it, so every scratch
 * directory an agent initialised stayed in the machine registry forever. These
 * are on MCP and not just the CLI because the agents doing schema and probe work
 * are the ones creating the rows, and a capability they cannot reach is one they
 * will not use.
 *
 * All three touch the hub database only. Unregistering a workspace never opens,
 * moves or deletes the workspace database — see `deleteHubRegistration`, whose
 * signature is what makes that structural.
 */
server.registerTool(
  "hub_unregister",
  {
    description:
      "Remove ONE workspace from the machine registry, addressed by slug or identifier prefix. Deletes the hub row and releases its prefix for reuse; the workspace database and every file beside it are left untouched, so calling init in that directory registers it again. Refuses while cross-workspace links name the workspace — pass remove_cross_links to delete those edges too, or drop them one at a time with cross_unlink. Use for scratch and temporary workspaces; hub_prune is the bulk form for entries whose path is already gone.",
    // No `ws`: the registry is machine-global and the target is named here.
    inputSchema: {
      workspace: z.string().describe("Workspace slug or identifier prefix, as shown by hub_overview"),
      remove_cross_links: z
        .boolean()
        .optional()
        .describe("Also delete every cross-workspace link naming this workspace (default false: refuse instead)"),
    },
    annotations: {
      title: "Unregister workspace",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ workspace, remove_cross_links }) =>
    run(() => sharedHub().unregister(workspace, { withLinks: remove_cross_links === true })),
);

server.registerTool(
  "hub_prune",
  {
    description:
      "Sweep every registry entry whose recorded path no longer exists on this machine. PREVIEWS BY DEFAULT: without apply it reports what it would remove and writes nothing, so call it once to look and again with apply to act. Rows whose file is present are never candidates. A dead row still named by cross-workspace links is reported under skipped rather than removed, unless remove_cross_links is set. Workspace databases are never touched.",
    inputSchema: {
      apply: z
        .boolean()
        .optional()
        .describe("Perform the removal. Omit or false to preview; nothing is written without it"),
      remove_cross_links: z
        .boolean()
        .optional()
        .describe("Also remove dead rows that cross-workspace links name, deleting those edges"),
    },
    // Not readOnlyHint even though the default call writes nothing: the same
    // tool with apply:true deletes rows, and an annotation that depends on an
    // argument is worse than no annotation.
    annotations: {
      title: "Prune hub registry",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ({ apply, remove_cross_links }) =>
    run(() => sharedHub().prune({ apply: apply === true, withLinks: remove_cross_links === true })),
);

server.registerTool(
  "cross_unlink",
  {
    description:
      "Remove ONE cross-workspace dependency previously created by cross_link. The inverse of that tool, and the non-destructive way out of a hub_unregister that is refusing because links name the workspace. A link that does not exist is not_found, so a mistyped identifier is reported rather than silently succeeding.",
    inputSchema: {
      blocker_identifier: z.string(),
      blocked_identifier: z.string(),
    },
    annotations: {
      title: "Remove cross-workspace link",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ blocker_identifier, blocked_identifier }) =>
    run(() => {
      const removed = sharedHub().removeCrossLink(blocker_identifier, blocked_identifier);
      if (!removed) {
        throw new StapleError(
          "not_found",
          `No cross-workspace link where ${blocker_identifier.toUpperCase()} blocks ${blocked_identifier.toUpperCase()}. ` +
            "Call hub_overview to see the links that exist.",
        );
      }
      return removed;
    }),
);

server.registerTool(
  "init",
  {
    description:
      "Create a staple workspace so the other tools have somewhere to write. Call this when a tool reports not_found for the workspace. Defaults to a repo workspace at <dir>/.staple/staple.db; a repository that still uses the legacy <dir>/.tasks/tasks.db layout is adopted as-is rather than forked (run `staple migrate` to move it). Pass global with a slug for a shared workspace under STAPLE_HOME instead. Refuses (validation) to create a workspace in /, the home folder, the staple home or inside a .staple/.tasks folder; one this computer already lists there keeps opening. Returns the slug and identifier prefix — pass either as ws on later calls to target this workspace. A repo workspace also gets AGENTS.md beside the database, the working protocol for agents on this repo (worklog checkpoints, branch pointers, claim continuity): read it via guidePath before you start working. An existing guide is never overwritten.",
    inputSchema: {
      dir: z
        .string()
        .optional()
        .describe("Repo directory to initialize; defaults to the server's working directory"),
      global: z
        .boolean()
        .optional()
        .describe("Create a shared workspace under STAPLE_HOME instead of a repo .tasks dir (requires slug)"),
      slug: z
        .string()
        .optional()
        .describe("Workspace slug; defaults to the directory name, required when global"),
    },
    outputSchema: {
      slug: z.string(),
      prefix: z.string(),
      dbPath: z.string(),
      created: z.boolean().describe("false when the workspace already existed and was only re-registered"),
      guidePath: z
        .string()
        .nullable()
        .describe("Path to the AGENTS.md working protocol for this repo; null for global workspaces"),
      guideWritten: z
        .boolean()
        .describe("false when a guide was already there and was kept unchanged"),
      planning: z.boolean().describe("Whether planning is set up in the workspace as init leaves it (ideas, and the horizons Now and Next); false only while issues use the reserved idea kind for other work"),
    },
    // initWorkspace is documented idempotent: re-running an existing workspace
    // refreshes its hub registration and keeps the already-minted prefix.
    annotations: {
      title: "Initialize workspace",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ({ dir, global: isGlobal, slug }) =>
    run(() => {
      const opened = initWorkspace({ dir, global: isGlobal, slug });
      const summary = {
        slug: opened.store.slug,
        prefix: opened.store.prefix,
        dbPath: opened.dbPath,
        created: opened.created,
        guidePath: opened.guidePath,
        guideWritten: opened.guideWritten,
        planning: opened.store.planningOn(),
      };
      // Hand back a serializable summary, drop the handle init just opened, and
      // reset the caches so the next call re-resolves and can see this workspace.
      opened.store.db.close();
      resetWorkspaceCache();
      return summary;
    }),
);

function guideTargetFor(ws?: string): { dbPath: string; worktreeRoot?: string } {
  if (!ws && !process.env.STAPLE_DB && !process.env.STAPLE_WS) {
    let found: ReturnType<typeof findLaunchWorkspace>;
    try {
      found = findLaunchWorkspace(process.cwd());
    } catch (error) {
      throw asMcpResolutionError(error, undefined);
    }
    if (!found) {
      throw asMcpResolutionError(
        new StapleError("not_found", "No staple workspace found at or above this server's working directory."),
        undefined,
      );
    }
    return { dbPath: found.dbPath, worktreeRoot: found.worktreeRoot };
  }
  const opened = workspaceFor(ws);
  let worktreeRoot: string | undefined;
  try {
    const launch = findLaunchWorkspace(process.cwd());
    if (launch && normalizePath(launch.dbPath) === normalizePath(opened.dbPath)) {
      worktreeRoot = launch.worktreeRoot;
    }
  } catch {
    // Explicit ws / STAPLE_DB / STAPLE_WS already resolved; ignore an unrelated cwd problem.
  }
  return { dbPath: opened.dbPath, worktreeRoot };
}

server.registerTool(
  "check_guide",
  {
    description:
      "Compare a repository workspace's AGENTS.md protocol guide against the installed template without modifying files or running migrations. Reports status (`current`, `different`, or `missing`) and a unified diff when `different` or `missing` (keep local repo rules when updating; a removed line may be a local rule). Refused on global workspaces, which have no AGENTS.md file. Same comparison as `staple guide --json`.",
    inputSchema: { ws: wsSchema },
    outputSchema: {
      guidePath: z.string(),
      slug: z.string(),
      prefix: z.string(),
      status: z.enum(["current", "different", "missing"]),
      diff: z.string(),
    },
    annotations: { title: "Check agent guide", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws }) =>
    run(() => {
      const { guidePath, slug, prefix, status, diff } = compareWorkspaceGuide(guideTargetFor(ws));
      return { guidePath, slug, prefix, status, diff };
    }),
);

// ---------- milestones (design/milestones.md, STA-172) ----------

/**
 * One shape for every milestone tool, and the same one the CLI prints under
 * `--json` and the UI server answers: the milestone half (its issue fields plus
 * dates and derived state), the count-each-leaf-once progress, the members
 * revision (the CAS base), and the members in rank order. `planPosition` and
 * `next` are the queue's two fields on it and R3d (STA-174) fills them: the
 * milestone's own row in the pickup plan, and the first eligible effective row
 * that reports the milestone in its `milestonePath`.
 */
const milestoneSummaryShape = {
  id: z.string().describe("The milestone's issue id — name it by this in a write"),
  identifier: z.string(),
  title: z.string(),
  status: statusEnum,
  kind: kindSchema,
  assignee: z.string().nullable(),
  description: z.string().nullable().describe("The issue's own description: what the milestone is for"),
  acceptanceCriteria: z.array(z.string()).describe("The issue's own acceptance criteria: the milestone's goal"),
  targetDate: z.string().nullable().describe("YYYY-MM-DD, due by the END of that UTC day"),
  startDate: z.string().nullable(),
  state: z.enum(MILESTONE_STATES).describe("Derived on every read: done | cancelled | overdue | active | planned"),
  planPosition: z.number().nullable().describe("The milestone's own row in the pickup plan; null when it is not queued"),
  closedAt: z.string().nullable().describe("When it was closed: completedAt when done, cancelledAt when cancelled; else null"),
};
const milestoneMemberShape = {
  issueId: z.string().describe("The member's issue id — name it by this in a write"),
  identifier: z.string(),
  title: z.string(),
  kind: kindSchema,
  status: statusEnum,
  position: z.number().describe("1-based, in rank order"),
  rank: z.number().describe("The sparse encoding behind position; never type it"),
  parent: z.string().nullable().describe("The member's real parent, untouched by membership"),
  nestedUnder: z.string().nullable().describe("The nearest ancestor that is also a direct member here"),
  addedBy: z.string(),
  addedAt: z.string(),
  note: z.string().nullable(),
};
const milestoneProgressShape = {
  total: z.number(),
  countable: z.number().describe("total minus cancelled leaves — the denominator"),
  counts: z.record(z.string(), z.number()),
  percent: z.number().nullable().describe("floor(done·100/countable), or for a horizon with planning on floor(done·100/(countable+planned)); null when nothing is countable"),
  complete: z.boolean().describe("Something is counted and all of it is done; for a horizon with planning on, also no idea holds it (a planned, unsized or unshipped idea it carries), so a percent of 100 may be incomplete"),
  planned: z
    .number()
    .optional()
    .describe("A horizon's only, with planning on: breakdown rows of the ideas it carries (scheduled on it, or sub-ideas of those scheduled on no horizon) that have no tickets yet, counted as work items beside the countable leaves"),
  unsized: z.number().optional().describe("A horizon's only, with planning on: ideas it carries with no work, no rows and no sub-ideas yet (never counted as zero work)"),
  delivered: z.number().optional().describe("A horizon's only, with planning on: done work items of the ideas it carries that were delivered outside the tracker (their breakdown rows, at least one each), counted in percent's numerator beside counts.done since no leaf counts them"),
};
/** The goal check (`milestone-goal.ts`): each criterion's verdict with its evidence, and the pace. */
const milestoneGoalShape = z
  .object({
    ...criteriaMarksShape,
    pace: z.object({
      targetDate: z.string().nullable(),
      daysToTarget: z.number().nullable(),
      leaves: z.object({ done: z.number(), countable: z.number(), percent: z.number().nullable() }),
      laborSeconds: z.number().nullable(),
      remainingSeconds: z.number().nullable(),
      partial: z.boolean(),
      unplannedRefs: z.array(z.string()),
      verdict: z.enum(PACE_VERDICTS),
      message: z.string(),
    }),
  })
  .describe("The goal check: each acceptance criterion's verdict with its evidence, and the pace against the target date");

/** The published goal schema expresses a lapse through marked, verdict and why. */
function goalPayload<T extends { goal: { criteria: GoalCriterion[] } | null }>(payload: T) {
  const { goal } = payload;
  if (!goal?.criteria.some(criterion => criterion.toReverify)) return payload;
  const criteria = goal.criteria.map(({ toReverify, ...criterion }) => criterion);
  return { ...payload, goal: { ...goal, criteria } };
}

/** The open work left in a milestone, from its estimates (`MilestoneRemaining`). */
const milestoneRemainingShape = z
  .object({
    estimated: z.number().describe("Open leaves (not done, not cancelled) with an estimate"),
    unestimated: z.number().describe("Open leaves without one"),
    unknown: z.number().describe("Open leaves forecast cannot weigh (no estimate, no samples, beyond range): forecastSeconds is then a lower bound"),
    estimateSeconds: z.number().nullable().describe("Their own estimates, summed; null when none has one"),
    forecastSeconds: z
      .number()
      .nullable()
      .describe("Their remaining work exactly as `forecast` adds its units: scaled estimates, the remainder once started, 0 while in review; null when none can be weighed"),
  })
  .describe("The work still open in the milestone, from its estimates; derived on every read");

const milestoneStreamShape = z.object({
  key: z.string(), name: z.string(), kind: z.enum(["workspace", "epic"]), repositoryId: z.string(),
  epicIssueId: z.string().nullable(), epicIdentifier: z.string().nullable(), rank: z.number(),
  workspace: z.string().nullable(), members: z.array(z.string()),
});

const milestoneViewShape = {
  checkpointLinks: z.array(z.object({
    criterionId: z.string(), position: z.number(), criterionText: z.string(), checkpoint: z.number().nullable(),
    repositoryId: z.string(), issueId: z.string(), identifier: z.string(), addedBy: z.string(), addedAt: z.string(),
    workspace: z.string().nullable(), title: z.string().nullable(), status: z.string().nullable(), done: z.boolean(),
    problem: z.string().nullable(), unavailable: z.string().nullable(),
  })).optional(),
  coordination: z.object({ checkpointEdges: z.array(z.object({ from: z.string(), checkpoint: z.number() })) }).optional(),
  milestone: z.object(milestoneSummaryShape),
  progress: z.object(milestoneProgressShape),
  revision: z.number().describe("The members revision; pass it back as base_revision to reorder safely"),
  members: z.array(z.object(milestoneMemberShape)),
  inactiveStreams: z.array(milestoneStreamShape).optional().describe("Saved stream rules with no visible tickets."),
  streams: z.array(milestoneStreamShape).optional().describe("Display groups in stream order, with member identifiers in each group. Membership and pickup order are unchanged."),
  references: z.array(z.object({
    repositoryId: z.string(), issueId: z.string(), identifier: z.string(),
    streamKey: z.string().nullable(), rank: z.number(), note: z.string().nullable(),
    addedAt: z.string(), addedBy: z.string(), workspace: z.string().nullable(),
    title: z.string().nullable(), kind: z.string().nullable(), status: z.string().nullable(),
    unavailable: z.enum(["Not on this computer", "Ticket not found"]).nullable(),
  })).optional().describe("Tickets referenced without changing their home membership. Use issueId to remove an offline reference."),
  next: z
    .object({ identifier: z.string(), position: z.number() })
    .nullable()
    .describe("The first eligible row of the effective queue planned under this milestone; null when nothing under it is takeable"),
  goal: milestoneGoalShape,
  remaining: milestoneRemainingShape,
  heldByPlan: z
    .number()
    .optional()
    .describe("A horizon's only, present only while ideas on its plan keep it from shipping (not dropped, not shipped): how many. Present while planning is not set up too, where those ideas are hidden; its status cannot derive done until they ship, are dropped or move off it"),
  planSteps: z
    .array(z.object(planStepShape))
    .optional()
    .describe("A horizon's only, with planning on only: what its planned work still needs, in plan order ([] when nothing does)"),
};
const milestoneRefSchema = z.string().describe("The milestone's reference (an issue of the `milestone` kind)");
const dateSchema = z
  .string()
  .nullable()
  .optional()
  .describe("YYYY-MM-DD (a UTC calendar day); null clears it; omit to leave it alone");
const memberPositionShape = {
  before: refSchema.optional().describe("Place it before this member"),
  after: refSchema.optional().describe("Place it after this member"),
  at: z.number().int().min(1).optional().describe("1-based position"),
};
const baseRevisionSchema = z
  .number()
  .int()
  .optional()
  .describe("The `revision` you last read; a stale base is refused with revision_conflict and the order stands");
const milestoneWriteAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

server.registerTool(
  "list_milestones",
  {
    description:
      "Every open plain milestone and dated horizon (undated horizons stay in Plan), with dates, derived state, progress (a horizon's, with planning on, counts its ideas' planned rows too, as get_milestone says) and members revision, sorted by plan position, then target date, then identifier. Milestones are issues of the reserved `milestone` kind; a workspace without that kind refuses with validation naming the `kinds add` that enables it.",
    inputSchema: {
      all: z.boolean().optional().describe("Include done and cancelled milestones"),
      ws: wsSchema,
    },
    outputSchema: {
      items: z.array(
        z.object({
          milestone: z.object(milestoneSummaryShape),
          progress: z.object(milestoneProgressShape),
          revision: z.number(),
          memberCount: z.number(),
          next: z.object({ identifier: z.string(), position: z.number() }).nullable(),
          remaining: milestoneRemainingShape,
        }),
      ),
    },
    annotations: { title: "List milestones", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ all, ws }) => runAsync(async () => {
    const store = storeFor(ws);
    await primeReviewContext(store);
    return store.milestones().list({ all });
  }),
);

server.registerTool(
  "get_milestone",
  {
    description:
      "One milestone: dates, derived state, count-each-leaf-once progress (for a horizon with planning on, progress also carries planned: its scheduled ideas' breakdown rows with no tickets yet, in percent's denominator, and unsized: its ideas with nothing to count yet; the same numbers list_horizons gives, and planSteps: its plan steps in plan order), the members revision and every member in rank order with its real parent and `nestedUnder`. A non-milestone reference is refused with validation naming its kind; an unknown one is not_found.",
    inputSchema: { ref: milestoneRefSchema, ws: wsSchema },
    outputSchema: milestoneViewShape,
    annotations: { title: "Get milestone", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, ws }) => runAsync(async () => {
    const store = storeFor(ws);
    await primeReviewContext(store);
    return goalPayload(store.milestones().get(ref));
  }),
);

server.registerTool(
  "create_milestone",
  {
    description:
      "Create a milestone, optionally from an epic: the epic becomes the ONE member and its children come along by descent — nothing is re-parented, ever. With preview: true nothing is written and the exact plan comes back as {preview, milestone: {title, targetDate, startDate}, members: [{identifier, position}], hierarchyChanges: []}; the commit returns the same milestone view every other milestone tool does, plus hierarchyChanges: []. Title defaults to the epic's.",
    inputSchema: {
      title: z.string().optional(),
      description: z.string().optional(),
      acceptance_criteria: z.array(z.string()).optional().describe("The milestone's goal: its acceptance criteria"),
      target_date: dateSchema,
      start_date: dateSchema,
      from_epic: refSchema.optional().describe("The epic to plan; it becomes the one member"),
      preview: z.boolean().optional().describe("Return the plan and write nothing"),
      thread: threadInputSchema.optional().describe("The conversation to follow the new milestone in: exactly one of binding or collection. A preview follows nothing."),
      actor: actorSchema,
      ws: wsSchema,
    },
    annotations: { title: "Create milestone", ...milestoneWriteAnnotations },
  },
  ({ title, description, acceptance_criteria, target_date, start_date, from_epic, preview, thread: threadInput, actor, ws }) =>
    runTracked(() => {
      assertThreadInput(threadInput);
      const store = storeFor(ws);
      const created = store
        .milestones()
        .create(
          { title, description, acceptanceCriteria: acceptance_criteria, targetDate: target_date, startDate: start_date, fromEpic: from_epic, preview },
          requireActor(actor),
        );
      if (created.preview) return created;
      const thread = trackWrite(store, threadInput, created.milestone, "created", undefined, sharedHubDb());
      return { ...created, ...(thread ? { thread } : {}) };
    }),
);

server.registerTool(
  "update_milestone",
  {
    description:
      "Set a milestone's target and/or start date (YYYY-MM-DD, UTC calendar days; null clears one; the start may not be after the target) and/or its goal: description (null clears it) and acceptance_criteria (the whole list; [] clears them). The goal is the issue's own description and acceptance criteria, so it replicates like any issue edit; a criterion reworded after it was judged reads unknown again. Title, assignee and status are edited with update_task like any issue.",
    inputSchema: {
      ref: milestoneRefSchema,
      target_date: dateSchema,
      start_date: dateSchema,
      description: z.string().nullable().optional().describe("What the milestone is for; null clears it; omit to leave it alone"),
      acceptance_criteria: z.array(z.string()).optional().describe("The milestone's goal, whole; [] clears it; omit to leave it alone"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: milestoneViewShape,
    annotations: { title: "Update milestone", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, target_date, start_date, description, acceptance_criteria, actor, ws }) =>
    run(() =>
      goalPayload(
        storeFor(ws)
          .milestones()
          .update(ref, { targetDate: target_date, startDate: start_date, description, acceptanceCriteria: acceptance_criteria }, requireActor(actor)),
      ),
    ),
);

server.registerTool(
  "mark_milestone_criterion",
  {
    description:
      "Judge one acceptance criterion of a milestone (its goal; design/milestones.md \"Goal\"): verdict met, unmet or unknown, with evidence. The tracker never judges a criterion itself; it records yours and decides at each check what it is still worth: unmarked is unknown, a criterion reworded since is unknown, and a met criterion whose cited ticket is not done (or cited document is gone) reads unknown until it is. Evidence items are a ticket (ABC-12), a document (ABC-12:plan) or free text; met needs at least one, and a cited ticket or document must exist. follow_up (unmet only) files a ticket through your live goal run over this milestone (or run_id): attributed to the run, made a member, counted against its cap (refused past it). A mark replicates to every device (as the milestone field criterion<n>); two devices judging the same criterion at once are a preserved field conflict (conflict_list / conflict_resolve). Returns the milestone view with its goal. Same payload as `staple milestone criterion --json`.",
    inputSchema: {
      ref: milestoneRefSchema,
      position: z.number().int().min(1).describe("The criterion's 1-based number"),
      verdict: z.enum(CRITERION_VERDICTS),
      evidence: z.array(z.string()).optional().describe("Tickets (ABC-12, any registered workspace with coordination on), local documents (ABC-12:plan) or text"),
      note: z.string().optional(),
      follow_up: z
        .object({ title: z.string(), description: z.string().optional() })
        .optional()
        .describe("For an unmet criterion: the ticket that would meet it, created by your goal run"),
      run_id: z.string().optional().describe("The goal run; else your live run over this milestone"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: milestoneViewShape,
    annotations: { title: "Mark milestone criterion", ...milestoneWriteAnnotations },
  },
  ({ ref, position, verdict, evidence, note, follow_up, run_id, actor, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      const who = requireActor(actor);
      await primeReviewContext(store);
      const snapshot = verdict === "met" && store.labFlagState("coordination").effective
        ? await checkpointRevisions(store, ref, position) : undefined;
      return goalPayload(store.milestones().markCriterion(
        ref,
        position,
        { ...snapshot, verdict, evidence: evidence ?? [], note: note ?? null, followUp: follow_up ?? null, run: run_id ?? null },
        who,
      ));
    }),
);

server.registerTool(
  "mark_criterion",
  {
    description:
      "Judge one acceptance criterion of any issue: verdict met, unmet or unknown, with evidence. The tracker records your verdict and decides at each read what it is still worth: unmarked or reworded since is unknown, and a met criterion whose cited ticket is not done (or cited document or file is gone) reads unknown until it is. met needs at least one piece of evidence. Marking again replaces the mark; a mark follows its words when the criteria are edited (update_task). It replicates to every device; two devices judging the same criterion at once are a preserved conflict (conflict_list / conflict_resolve). On a milestone it is mark_milestone_criterion, which can also file a follow-up. Same payload as `staple criteria <ref> --mark N met --json`.",
    inputSchema: {
      ref: refSchema,
      position: z.number().int().min(1).describe("The criterion's 1-based number in acceptanceCriteria"),
      verdict: z.enum(CRITERION_VERDICTS),
      evidence: z
        .array(z.string())
        .optional()
        .describe("Each a ticket (ABC-12, counts while done), a document (ABC-12:plan), a file (attachment:<id>), an https URL (a CI run) or free text"),
      note: z.string().optional(),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: {
      identifier: z.string(),
      acceptanceCriteria: z.array(z.string()),
      criteriaMarks: z.object(criteriaMarksShape),
    },
    annotations: { title: "Mark criterion", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, position, verdict, evidence, note, actor, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      const criteriaMarks = await markAnyCriterion(store, ref, position, { verdict, evidence: evidence ?? [], note: note ?? null }, requireActor(actor));
      const { identifier, acceptanceCriteria } = store.getIssue(ref);
      return { identifier, acceptanceCriteria: acceptanceCriteria ?? [], criteriaMarks };
    }),
);

server.registerTool(
  "add_milestone_member",
  {
    description:
      "Add an epic or task to a milestone at a position (before/after another member, at a 1-based position, or appended). Membership never changes the issue's parent, blockers, status or claim. An issue is a direct member of at most one milestone: adding it to a second is refused naming the first (use move_milestone_member). A present member with no position is an idempotent replay (`replayed: true`); with a position it is a move.",
    inputSchema: {
      reference: z.boolean().optional().describe("Reference a local ticket without moving it. Foreign numbers always add a reference. Requires coordination in the milestone workspace."),
      milestone: milestoneRefSchema,
      ref: refSchema,
      ...memberPositionShape,
      base_revision: baseRevisionSchema,
      note: z.string().optional(),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: { ...milestoneViewShape, replayed: z.boolean() },
    annotations: { title: "Add milestone member", ...milestoneWriteAnnotations },
  },
  ({ milestone, ref, reference, before, after, at, base_revision, note, actor, ws }) =>
    run(() =>
      goalPayload(
        storeFor(ws)
          .milestones()
          .addMember(milestone, ref, { reference, before, after, at, baseRevision: base_revision, note }, requireActor(actor)),
      ),
    ),
);

server.registerTool(
  "remove_milestone_member",
  {
    description:
      "Remove a member from a milestone. The member itself is untouched; the other members keep their ranks. A non-member is not_found.",
    inputSchema: {
      reference: z.boolean().optional().describe("Remove a reference by local number or saved issueId, leaving home membership unchanged. Foreign numbers always remove a reference."),
      milestone: milestoneRefSchema,
      ref: refSchema,
      base_revision: baseRevisionSchema,
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: milestoneViewShape,
    annotations: { title: "Remove milestone member", ...milestoneWriteAnnotations },
  },
  ({ milestone, ref, reference, base_revision, actor, ws }) =>
    run(() => goalPayload(storeFor(ws).milestones().removeMember(milestone, ref, { reference, baseRevision: base_revision }, requireActor(actor)))),
);

server.registerTool(
  "move_milestone_member",
  {
    description:
      "Move a member within its milestone (before/after/at) or to another milestone (`to`, optionally positioned). Returns the milestone it ended up in. base_revision is checked against the destination for `to`, else the member's own milestone.",
    inputSchema: {
      ref: refSchema,
      ...memberPositionShape,
      to: milestoneRefSchema.optional().describe("Move it into this milestone instead"),
      base_revision: baseRevisionSchema,
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: milestoneViewShape,
    annotations: { title: "Move milestone member", ...milestoneWriteAnnotations },
  },
  ({ ref, before, after, at, to, base_revision, actor, ws }) =>
    run(() => goalPayload(storeFor(ws).milestones().moveMember(ref, { before, after, at, to, baseRevision: base_revision }, requireActor(actor)))),
);

server.registerTool(
  "reorder_milestone_members",
  {
    description:
      "Replace a milestone's member order with the given list — every member, once, in the new order — atomically, bumping the revision once. Pass base_revision from your last read so a concurrent edit is refused rather than overwritten.",
    inputSchema: {
      milestone: milestoneRefSchema,
      order: z.array(refSchema).describe("Every member, in the new order"),
      base_revision: baseRevisionSchema,
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: milestoneViewShape,
    annotations: { title: "Reorder milestone members", ...milestoneWriteAnnotations },
  },
  ({ milestone, order, base_revision, actor, ws }) =>
    run(() => goalPayload(storeFor(ws).milestones().reorderMembers(milestone, order, { baseRevision: base_revision }, requireActor(actor)))),
);

/**
 * The plan layer (design/plan.md): ideas and horizons above the tracker. An agent captures
 * raw ideas, edits titles and briefs, adds and resolves questions, adds decisions, adopts and
 * unlinks work, and starts an idea the person has marked shaped. Its plan sections, rows,
 * questions, decisions and research move a raw idea to exploring on their own, and it may
 * propose an idea shaped for the person to accept. Maturity, horizons, dates and
 * the baseline are the person's: these tools carry no person, so the store refuses those
 * fields with `validation` saying so. The one person path here is the app-only baseline reset.
 */
const ideaRefSchema = refSchema.describe("An idea: its idea number (I-STA-12, or I-12 in its own workspace), its ticket number once promoted, or its id");
const planDateSchema = z.string().nullable().optional().describe("A UTC calendar day, YYYY-MM-DD; null clears it");

server.registerTool(
  "list_ideas",
  {
    description:
      "The plan: every horizon in order (a horizon is a milestone shown as a column: name, date, status, shipped, units, progress, percent, complete, unsizedCount and records as list_horizons gives them, member count, idea count, late and not-started counts) and every plan record with its maturity, briefLine (its brief's first written line, null for none; get_idea has the whole brief), derived stage (raw, exploring, shaped, scheduled, started, shipped, dropped), horizon, parent, planned window, baseline, linked issues, units (its rollup's work items: done and open ticket leaves of its and its sub-ideas' work, and planned breakdown rows of itself and every non-dropped sub-idea with no work yet), unsized (its own size is unknown: no work, no rows, no sub-ideas), own (its own work items without its sub-ideas': its tickets' leaves done and open, else its breakdown rows planned; none for an umbrella), umbrella (no own work, over sub-ideas that are not dropped, which carry its size), carriedBy (the horizon that carries it: the one it is scheduled on, else its nearest scheduled parent's; null for none), progress (done over those units; null before any of its work is started), percent (progress as a whole percent, rounded down), actual dates, the late / notStarted flags, and its lifecycle state with the actions that state offers (state, actions: id, label, who: anyone or person, disabledReason), and nextStep: what it needs next from planning while a horizon carries it (the step list_horizons lists), else null, except that an idea imported from a file with no maturity chosen reads classify wherever it is (horizonId null when no horizon carries it); shapeProposal: an agent's standing proposal that it is ready to be marked shaped {by, at, note}, else null; blockedBy (the plan records it is blocked by, its structured edges, by id), dependsOn (those, then the records its plan's text names) and heldBy (null, or what holds its Scaffold and Promote back: parents, the ideas above it not shaped, and blockers, its own and its ancestors' not shipped; a shaped one held reads shaped · waiting on parent; on a promoted record it flags that an idea above went back to exploring or was dropped, and its tickets stay). A write the state does not offer is refused with validation naming the state and what it offers. Every record has number, its permanent idea number I-<PREFIX>-<n> (I-STA-12), kept once it is promoted. An unpromoted idea has identifier null (it holds no ticket number; refer to it by its number, I-12 in its own workspace, or its id) and never appears in list_tasks, the queue or next_task; a promoted one is an ordinary epic with its ticket number, and its idea number still resolves. Filter with maturity or horizon (an identifier or name; the records it carries, as its column shows them: scheduled on it or following a parent that is, and the dropped ones scheduled on it; a name that matches no horizon, or several, is refused). A voided record is in none of it. A workspace not set up for planning refuses with validation.",
    inputSchema: {
      maturity: z.enum(["raw", "exploring", "shaped", "dropped"]).optional(),
      horizon: z.string().optional().describe("A horizon's identifier or name"),
      voided: z
        .boolean()
        .optional()
        .describe("List the voided records instead, each with voided {at, by, reason, root}: for finding what was taken out by mistake, never for work or context"),
      ws: wsSchema,
    },
    annotations: { title: "List ideas", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ maturity, horizon, voided, ws }) =>
    run(() => {
      const view = storeFor(ws).plan().view({ voided });
      const on = horizon === undefined ? view.ideas : ideasOnHorizon(view, horizon);
      return { ...view, ideas: on.filter((idea) => maturity === undefined || idea.maturity === maturity) };
    }),
);

server.registerTool(
  "get_idea",
  {
    description:
      "One idea, everything an agent needs to build from it: its view (lifecycle state and the actions it offers, maturity, stage, windows, flags, units, own, umbrella and carriedBy as list_ideas gives them, nextStep: what it needs next from planning while a horizon carries it, else null (an idea imported from a file with no maturity chosen reads classify wherever it is: read its file under Files, fill the plan, propose it shaped or leave it raw with update_idea classified), shapeProposal: an agent's standing proposal that it is ready to be marked shaped {by, at, note}, else null, and planIncomplete: what a shaped plan edited since it was shaped now lacks, which holds Scaffold and Promote back), parent, sub-ideas, horizon, brief, questions (open, resolved, deferred), decisions, each linked issue with its progress and the milestone (and live run) holding it; its plan sections (plan: goal, context, breakdown rows {id, key, title, estimate, dependsOn, acceptance, owner, notes}, acceptance, dependencies, outOfScope, risks, sources), completeness, missingForShaped (what the shaped gate still needs; a sub-idea that is not dropped stands in for the breakdown), planWarnings (estimates that are not durations), breakdownRevision (pass it to update_idea as breakdown_base to refuse a stale breakdown edit), and while its state offers Scaffold the scaffold preview (scaffold_idea without confirm answers the same): the epic, every task with estimate, blockers, acceptance (inherited from the plan when its row has none, flagged), context and the task it already made, problems that hold the confirm back, warnings, and the fingerprint the confirm names. sparkedBy is the ticket whose work sparked it (null for none); sparked lists the ideas its own work sparked once it is an epic. blockedBy names the records it is blocked by and blocks the records it blocks ({id, number, identifier, title, state, missing}). A task scaffolded from it names this idea and its row in get_task's scaffoldedFrom, whose parentUnsettled flags that an idea above went back to exploring or was dropped since.",
    inputSchema: { ref: ideaRefSchema, ws: wsSchema },
    annotations: { title: "Get idea", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ref, ws }) => run(() => storeFor(ws).plan().detail(ref)),
);

server.registerTool(
  "list_horizons",
  {
    description: "The horizons in order. A horizon is a milestone the plan shows as a column, so it can be queued (enqueue_task) like a task; its members are the work of its ideas, derived, plus any added by hand. Each has name, optional date (a dated horizon is a release line), status, shipped (its milestone is done; never while an idea it carries is not shipped: an idea scheduled on it, or a sub-idea of one that is scheduled on no horizon), units (work items: done and open ticket leaves under its members, and planned: breakdown rows of the ideas it carries that have no tickets yet; total), progress (done over total; null when it has none), percent (progress as a whole percent, rounded down: the number every surface prints), complete (all its units are done and no idea holds it; a percent of 100 that is not complete is incomplete), unsizedCount (ideas it carries with no work, no rows and no sub-ideas: size unknown, never zero), records (the non-dropped leaf ideas it carries by state: shipped, started, shaped, exploring, raw, and parentCount: the parents among its ideas, never counted as one of their children), member count, idea count (every non-dropped idea on it, parents included), the shipped, late and not-started counts, its lifecycle state (planned: no work yet; active: holds work and may be queued; shipped) with the actions that state offers, planSteps (what the ideas it carries still need, in plan order: ideaId, title, parent, state, need: answer_questions | write_plan | mark_shaped | fix_plan | wait | scaffold | brainstorm | classify, who: person | agent | nobody, instruction, and questions, missing or waitingOn; reaches you as the horizon-plan instruction too), needsYou (how many of those steps wait on the person: who is person), and its run setting: runMode (how far agents take it: work, until its work is done; goal, until its goal is met; epic, stop for review after each epic; null when unset), goal (its acceptance criteria) and awaitingApproval. The run setting is the person's and reaches you as the horizon-run instruction on every ticket of the horizon (next_task, get_task, continue_run); a goal run (start_run) over a horizon is refused unless it is set to goal. Also openWork (members not resolved), held (ideas on it keeping it from shipping), queued, shippedAt (when its milestone closed, while shipped; else null), and its archive: archived (the person archived it; it is still a horizon, its ideas stay on it and its members stay its members), effectivelyArchived (archived and finished with: no open work, no hold, no approval waiting, not queued; nothing is scheduled onto it until the person restores it) and reopened (archived, and work or a hold came back to it since). Horizons are defined, archived and restored by the person.",
    inputSchema: { ws: wsSchema },
    annotations: { title: "List horizons", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws }) => run(() => storeFor(ws).plan().view().horizons),
);

server.registerTool(
  "capture_idea",
  {
    description:
      "Capture a raw idea: a title, optionally a brief, a parent idea, and sparked_by, the ticket whose work turned it up. It takes the next idea number, I-<PREFIX>-<n>, and stays out of the task list and the queue. Capture a brainstorm (something to discuss, a what-if, an outcome nobody has settled) or a new capability nobody planned that turned up while working a ticket (pass sparked_by); never file a ticket to hold either. What the ticket you hold needs to meet its criteria or outcome is fixed in that ticket, not captured. A defect, work a ticket's or its epic's plan already calls for (a review finding takes found_in), research or a POC for an idea (a spike linked with start_idea research) and settled work are tickets instead (create_task). Maturity: capture makes it raw (an import and title or brief edits keep it raw); writing a plan section or breakdown row, asking, answering or deferring a question, recording a decision or linking research moves it to exploring by itself; shaped (details settled, enough context and plan for an agent to start) is only the person's, so propose it with update_idea propose_shaped once its plan passes the gate. A shaped sub-idea may sit on any horizon but is not scaffolded until every idea above it is shaped and every idea it or one above it waits on has shipped or been dropped. Maturity, horizon and dates are the person's to set in the Plan view; this tool always captures raw.",
    inputSchema: {
      title: z.string(),
      brief: z.string().optional().describe("What it is, who it is for, what done looks like"),
      parent: refSchema.optional().describe("The idea this one is part of"),
      sparked_by: refSchema
        .optional()
        .describe("The ticket whose work turned this idea up (a new, unplanned capability found while working it). Kept on the idea and listed on the ticket as an idea it sparked"),
      thread: threadInputSchema.optional().describe("The conversation to follow the new idea in: exactly one of binding or collection."),
      actor: actorSchema,
      ws: wsSchema,
    },
    annotations: { title: "Capture idea", ...milestoneWriteAnnotations },
  },
  ({ title, brief, parent, sparked_by, thread: threadInput, actor, ws }) =>
    runTracked(() => {
      assertThreadInput(threadInput);
      const store = storeFor(ws);
      const plan = store.plan();
      const captured = plan.capture({ title, brief: brief ?? null, parent: parent ?? null, sparkedBy: sparked_by ?? null }, requireActor(actor));
      const detail = plan.detail(captured.id);
      const thread = trackWrite(store, threadInput, { id: captured.id, identifier: captured.number ?? captured.id }, "created", undefined, sharedHubDb());
      return { ...detail, ...(thread ? { thread } : {}) };
    }),
);

server.registerTool(
  "import_idea",
  {
    description:
      "Create an idea from a file: a plan written as Markdown (.md), or a chat export or design kept as HTML (.html) or JSX (.jsx). Pass path (a file on this machine), or content (its text) or bytes_base64 with a filename. Markdown maps to the idea's sections: the first # heading is its title, the text before the first ## its brief, and headings such as Goal, Task breakdown (a table or a 42.1 — Title list), Acceptance criteria, Out of scope, Risks, Open questions, Dependencies, Decisions and Sources fill those sections; any other heading's text lands in Context under its own heading, and warnings name what a known section could not hold. An HTML file gives its <title> (else its first <h1>), a JSX file its name. The original is attached to the idea under Files. It is captured raw and waits to be classified: its nextStep is classify, for an agent to read the file, fill the plan from it (which moves it to exploring) and propose it shaped once it passes the gate, or leave it raw with update_idea classified: true. Maturity and horizon are the person's (the Plan view's Import, or staple idea import --maturity --person): given here, they are refused. Any other file type, a file that is not UTF-8 text or is empty, or one over 32 MiB is refused and nothing is written. Answers the idea's detail, rows (breakdown rows read) and warnings.",
    inputSchema: {
      path: z.string().optional().describe("Path of the file on this machine"),
      content: z.string().optional().describe("The file's text, when it is not a path"),
      bytes_base64: z.string().optional().describe("The file, base64, when it is not a path"),
      filename: z.string().optional().describe("Its name, ending .md, .html or .jsx. Required with content or bytes_base64; defaults to the path's base name"),
      parent: refSchema.optional().describe("The idea this one is part of"),
      maturity: z.string().optional().describe("Accepted only to be refused: the stage an import starts at is the person's"),
      horizon: z.string().optional().describe("Accepted only to be refused: scheduling is the person's"),
      thread: threadInputSchema.optional().describe("The conversation to follow the imported idea in: exactly one of binding or collection."),
      actor: actorSchema,
      ws: wsSchema,
    },
    annotations: { title: "Import idea", ...milestoneWriteAnnotations },
  },
  ({ path, content, bytes_base64, filename, parent, maturity, horizon, thread: threadInput, actor, ws }) =>
    runTracked(() => {
      assertThreadInput(threadInput);
      if (maturity !== undefined || horizon !== undefined) {
        throw new StapleError(
          "validation",
          "The stage an imported idea starts at and its horizon are the person's call (the Plan view's Import, or staple idea import --maturity --person). Import it without them: it starts raw and its classify step is yours to take.",
        );
      }
      const given = [path, content, bytes_base64].filter((value) => value !== undefined).length;
      if (given !== 1) throw new StapleError("validation", "import_idea needs one of path, content or bytes_base64.");
      const bytes = path !== undefined ? readInputFile(path, "import_idea path") : content !== undefined ? content : Buffer.from(bytes_base64!, "base64");
      const name = filename ?? (path !== undefined ? basename(path) : "");
      if (!name) throw new StapleError("validation", "import_idea needs a filename when the file is given as content or bytes_base64.");
      const store = storeFor(ws);
      const imported = store.plan().importPlan({ name, content: bytes }, { parent: parent ?? null }, requireActor(actor));
      const thread = trackWrite(store, threadInput, { id: imported.idea.idea.id, identifier: imported.idea.idea.number ?? imported.idea.idea.id }, "created", undefined, sharedHubDb());
      return { ...imported, ...(thread ? { thread } : {}) };
    }),
);

server.registerTool(
  "update_idea",
  {
    description:
      "Edit an idea as an agent may: title, brief, its plan sections (plan: goal, context, breakdown rows {key, title, estimate, dependsOn, acceptance, owner, notes, paths}, acceptance, dependencies, outOfScope, risks, sources; each section given replaces that section whole), add_question, resolve_question (1-based; reopen with resolved: false), defer_question (left open on purpose, it no longer holds shaping back), add_decision, add_blockers and remove_blockers (the plan records it waits on: until each has shipped or been dropped, its Scaffold and Promote are refused and its plan step waits; refused for itself, an idea above or beneath it, or a loop; text in plan.dependencies keeps naming records it waits on, and only these edges hold Scaffold back), as its lifecycle state offers them (a shipped or dropped idea offers no edits; see the record's actions). A plan section, breakdown row, question or decision written on a raw idea moves it to exploring (so does research linked with start_idea); a capture and title or brief edits do not. propose_shaped proposes a raw or exploring idea shaped, held to the shaped gate as the plan stands after this call: the idea shows it as shapeProposal {by, at, note} under the person's Needs you until they accept it (Mark shaped) or dismiss it; it never shapes the idea. classified: true settles the classify step of an idea imported from a file (import_idea): you read the file and it stays raw on purpose; filling its plan (it moves to exploring) or proposing it shaped settles that step too. maturity, horizon, parent, planned_start and planned_target are accepted only to be refused with validation: they are the person's, set in the Plan view. So are delivered_on, delivered_note and undelivered: marking an idea delivered outside the tracker (it then reads shipped with no ticket) is the person's; to record work that landed in the tracker, adopt its ticket with start_idea. With the unifiedWorkflow experiment on, ref may be a plain epic (an epic with no idea behind it): its horizon is the person's too (set in the app or with staple idea set --horizon --person), so horizon is refused like an idea's, and any other field is refused: edit the epic with update_task. Answers the idea's detail.",
    inputSchema: {
      ref: ideaRefSchema,
      title: z.string().optional(),
      brief: z.string().optional(),
      add_question: z.string().optional(),
      resolve_question: z.number().int().min(1).optional(),
      resolved: z.boolean().optional().describe("With resolve_question: false reopens it"),
      add_decision: z.string().optional(),
      defer_question: z.number().int().min(1).optional().describe("The 1-based question to defer; with resolved: false it is reopened instead"),
      add_blockers: z.array(ideaRefSchema).optional().describe("Plan records this idea waits on, each added as a structured edge (get_idea's blockedBy)"),
      remove_blockers: z.array(ideaRefSchema).optional().describe("Plan records it no longer waits on, each edge removed; removals run before additions, and the whole call is one write, refused whole"),
      plan: z
        .object({
          goal: z.string().nullable().optional(),
          context: z.string().nullable().optional(),
          breakdown: z
            .array(
              z.object({
                id: z.string().optional().describe("The row's id from get_idea; left out, a row keeps the id of the stored row with its key, or is new"),
                key: z.string(),
                title: z.string(),
                estimate: z.string().nullable().optional(),
                dependsOn: z.array(z.string()).optional(),
                acceptance: z.string().nullable().optional(),
                owner: z.string().nullable().optional(),
                notes: z.string().nullable().optional(),
                paths: z.array(z.string()).optional(),
              }),
            )
            .optional(),
          acceptance: z.array(z.string()).optional(),
          dependencies: z.array(z.string()).optional(),
          outOfScope: z.string().nullable().optional(),
          risks: z.string().nullable().optional(),
          sources: z.array(z.string()).optional(),
        })
        .optional()
        .describe("Plan sections to replace; a section left out is left alone"),
      breakdown_base: z
        .string()
        .optional()
        .describe("The breakdownRevision you read (get_idea). With plan.breakdown, the edit is refused with revision_conflict when the breakdown changed since; re-read and redo it"),
      propose_shaped: z
        .object({ note: z.string().optional().describe("Why it is ready: what is settled, what you checked") })
        .optional()
        .describe("Propose it shaped for the person to accept; refused, naming what is missing, while its plan fails the shaped gate"),
      classified: z
        .boolean()
        .optional()
        .describe("true: you read the file an idea was imported from and it stays raw on purpose, which settles its classify step. Refused when no classify step stands"),
      maturity: z.enum(["raw", "exploring", "shaped", "dropped"]).optional(),
      horizon: z.string().nullable().optional(),
      parent: z.string().nullable().optional(),
      planned_start: planDateSchema,
      planned_target: planDateSchema,
      delivered_on: z.string().optional().describe("Accepted only to be refused: the person marks an idea delivered outside the tracker, on this YYYY-MM-DD day"),
      delivered_note: z.string().optional().describe("Accepted only to be refused: the note kept with the person's delivered mark"),
      undelivered: z.boolean().optional().describe("Accepted only to be refused: true clears the person's delivered mark"),
      actor: actorSchema,
      ws: wsSchema,
    },
    annotations: { title: "Update idea", ...milestoneWriteAnnotations },
  },
  (input) =>
    run(() => {
      const store = storeFor(input.ws);
      const plan = store.plan();
      const actor = requireActor(input.actor);
      // The unified workflow lists a plain epic as a feature; its horizon is the person's, as an idea's is.
      if (plan.isPlainEpic(input.ref) && unifiedWorkflowOn()) {
        const given = Object.entries(input).filter(([key, value]) => value !== undefined && !["ref", "actor", "ws", "horizon"].includes(key)).map(([key]) => key);
        if (given.length > 0 || input.horizon === undefined) {
          throw new StapleError(
            "validation",
            `${input.ref} is a plain epic (no idea behind it): update_idea sets only its horizon, which is the person's${given.length > 0 ? `, not ${given.join(", ")}` : ""}. Edit the epic itself with update_task.`,
          );
        }
        return plan.scheduleEpic(input.ref, input.horizon, actor);
      }
      // One write: a refusal anywhere (a blocker that would close a loop, say) leaves the idea as it was.
      store.journaled(() => {
        const fields = {
          title: input.title,
          brief: input.brief,
          maturity: input.maturity,
          horizon: input.horizon,
          parent: input.parent,
          plannedStart: input.planned_start,
          plannedTarget: input.planned_target,
          plan: input.plan as PlanPatch | undefined,
          breakdownBase: input.breakdown_base,
          proposeShaped: input.propose_shaped === undefined ? undefined : { note: input.propose_shaped.note ?? null },
          classified: input.classified === true ? true : undefined,
          // The person's mark, taken only so its refusal can say whose it is and what to do instead.
          delivered: input.undelivered === true ? null : input.delivered_on !== undefined || input.delivered_note !== undefined ? { on: input.delivered_on ?? "", note: input.delivered_note ?? null } : undefined,
        };
        if (Object.values(fields).some((value) => value !== undefined)) plan.update(input.ref, fields, actor);
        if (input.add_question !== undefined) plan.addQuestion(input.ref, input.add_question, actor);
        if (input.resolve_question !== undefined) plan.resolveQuestion(input.ref, input.resolve_question, actor, input.resolved !== false);
        if (input.defer_question !== undefined) plan.deferQuestion(input.ref, input.defer_question, actor, input.resolved !== false);
        if (input.add_decision !== undefined) plan.addDecision(input.ref, input.add_decision, actor);
        for (const blocker of input.remove_blockers ?? []) plan.unblock(input.ref, blocker, actor);
        for (const blocker of input.add_blockers ?? []) plan.block(input.ref, blocker, actor);
      });
      return plan.detail(input.ref);
    }),
);

server.registerTool(
  "scaffold_idea",
  {
    description:
      "Scaffold a shaped idea, in two calls. First without confirm: the preview, writing nothing: the epic it becomes (promoted in place; its goal, context, decisions, scope and risks become the epic's plan document, its acceptance criteria the epic's), every task its breakdown rows become (estimate, blockers from depends-on, acceptance, a context document that names the idea number and row it came from, kept on the task as get_task's scaffoldedFrom; a row with no \"done when\" inherits the plan's acceptance criteria and its task is labelled acceptance-inherited to be sharpened), each shaped sub-idea as a child epic the same way (an umbrella with no rows of its own makes its epic and its shaped sub-ideas' epics, and no task of its own), problems (what the plan lacks; while any is listed the confirm is refused), warnings (estimates that are not durations) and a fingerprint. Then confirm: true with that fingerprint creates exactly what the preview showed; a confirm without a fingerprint is refused, and one whose plan changed since the preview is refused with revision_conflict (preview again). Idempotent: each task's identity follows from the idea and its row, so a retry, a scaffold after rows were added, or another device scaffolding the same idea creates each task once; it adds the blockers depends-on names and never removes one someone set. Only a shaped idea offers it (or one scaffolded before); a raw or exploring idea or a plain task is refused, preview included.",
    inputSchema: {
      ref: ideaRefSchema,
      confirm: z.boolean().optional().describe("true creates what the preview with this fingerprint showed; absent or false only previews"),
      fingerprint: z.string().optional().describe("The preview's fingerprint; required with confirm: true"),
      actor: actorSchema,
      ws: wsSchema,
    },
    annotations: { title: "Scaffold idea", ...milestoneWriteAnnotations },
  },
  ({ ref, confirm, fingerprint, actor, ws }) =>
    run(() => {
      const plan = storeFor(ws).plan();
      if (confirm !== true) return { preview: true, scaffold: plan.scaffoldPreview(ref) };
      return { preview: false, scaffold: plan.scaffold(ref, fingerprint ?? null, requireActor(actor)) };
    }),
);

server.registerTool(
  "start_idea",
  {
    description:
      "Take an idea into the tracker. Without adopt: promote it in place, so the same record becomes an epic and takes its ticket number now (an idea has none before); its brief, questions, decisions, comments, files and history stay on it, and on a horizon its work joins that horizon's milestone. An agent may promote only an idea the person has marked shaped; a sub-idea promotes on its own, and its epic moves under its parent's epic when the parent is promoted. With adopt: link that existing issue (an epic or a ticket) instead; an exploring or shaped idea offers it, a raw one does not, and an exploring idea keeps its maturity, so the person can still mark it shaped and its questions are still asked, answered and deferred. Either way the idea reads started and its progress and actual dates come from the work. A parent's own state never moves with its sub-ideas' work: that work is its rollup (progress, dates, late). With research: link that existing issue as exploration work (research, a proof of concept) instead; a raw, exploring, shaped, started or shipped idea offers it, and linking it to a raw idea moves that idea to exploring. It is listed in the idea's own exploration list and does not start the idea, count toward its progress or dates, or join its horizon; an issue already linked the other way is relinked for this purpose. Answers the idea's detail.",
    inputSchema: {
      ref: ideaRefSchema,
      adopt: refSchema.optional().describe("An existing issue to link instead of promoting the idea"),
      research: refSchema.optional().describe("An existing issue to link as research or a POC: it does not start the idea or count as its delivery"),
      actor: actorSchema,
      ws: wsSchema,
    },
    annotations: { title: "Start idea", ...milestoneWriteAnnotations },
  },
  ({ ref, adopt, research, actor, ws }) =>
    run(() => {
      const plan = storeFor(ws).plan();
      const who = requireActor(actor);
      if (adopt !== undefined && research !== undefined) throw new StapleError("validation", "start_idea takes adopt or research, not both.");
      if (research !== undefined) {
        plan.adopt(ref, research, who, { purpose: "exploration" });
        return { idea: plan.detail(ref), promoted: null };
      }
      if (adopt !== undefined) {
        plan.adopt(ref, adopt, who);
        return { idea: plan.detail(ref), promoted: null };
      }
      const promoted = plan.promote(ref, who);
      return { idea: plan.detail(ref), promoted: { id: promoted.id, identifier: promoted.identifier, kind: promoted.kind } };
    }),
);

server.registerTool(
  "unlink_idea",
  {
    description: "Remove one linked issue from an idea, work or research. The issue itself is untouched.",
    inputSchema: { ref: ideaRefSchema, issue: refSchema, actor: actorSchema, ws: wsSchema },
    annotations: { title: "Unlink idea", ...milestoneWriteAnnotations },
  },
  ({ ref, issue, actor, ws }) =>
    run(() => {
      const plan = storeFor(ws).plan();
      plan.unlink(ref, issue, requireActor(actor));
      return plan.detail(ref);
    }),
);

server.registerTool(
  "convert_to_idea",
  {
    description:
      "Convert a ticket that should have been an idea (a brainstorm, or a new unplanned capability filed as work) into a raw idea on the same record. Its comments, documents, files, history and external links stay; it takes an idea number, I-<PREFIX>-<n>, and its ticket number still names it (ticketNumber on the issue). Its children become its sub-ideas, each the same way. Refused, with every reason, when it or anything under it is claimed, started, done or cancelled, blocks or waits on other work, is queued, is in a milestone or is linked to an idea; a parent that is ordinary tracker work is left, since an idea's parent is an idea. Answers the idea, what was converted (from, to) and the parent it left, if any.",
    inputSchema: { ref: refSchema, actor: actorSchema, ws: wsSchema },
    annotations: { title: "Convert ticket to idea", ...milestoneWriteAnnotations },
  },
  ({ ref, actor, ws }) =>
    run(() => {
      const plan = storeFor(ws).plan();
      const result = plan.convertTicket(ref, requireActor(actor));
      return { ...result, idea: plan.detail(result.idea.id) };
    }),
);

server.registerTool(
  "reset_idea_baseline",
  {
    description:
      "The Reset baseline button in a Staple view: the idea's current planned window becomes its baseline, recorded as a person decision under this machine's config humanName. The person decision is what permits the write; marking the tool app-only is a hint that asks hosts to keep it from the model, not a guarantee, so call it only for a person's click.",
    inputSchema: { ref: ideaRefSchema, ws: wsSchema },
    annotations: { title: "Reset idea baseline (from a view)", ...milestoneWriteAnnotations },
    _meta: appOnly,
  },
  ({ ref, ws }) =>
    run(() => {
      const name = configuredHumanName();
      if (name === null) {
        throw new StapleError("validation", 'Resetting a baseline is recorded as the person\'s, so it needs their name: run `staple config set humanName "Your Name"`.');
      }
      const plan = storeFor(ws).plan();
      plan.resetBaseline(ref, name, { person: { via: "mcp_view" } });
      return plan.detail(ref);
    }),
);

/**
 * Registered workspace settings (R6d, STA-179). `list_settings` / `get_setting` /
 * `set_setting` are the MCP face of `staple settings ls|get|set` and of `/api/settings`
 * `values`: all three answer the store's `SettingValueView`, so an agent, a shell and the
 * page never disagree about a value or where it came from. A global key is
 * refused by the store with the sentence naming `staple config set`.
 */
server.registerTool(
  "list_settings",
  {
    description:
      "Every registered workspace setting with its effective value and provenance (`default`, `workspace`, or `env` for a `labs.<id>` experiment forced by STAPLE_LABS). Global machine preferences are not listed here. Same entries as `staple settings ls --json`.",
    inputSchema: { ws: wsSchema },
    outputSchema: { settings: z.array(z.object(settingValueShape)) },
    annotations: { title: "List settings", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws }) => run(() => ({ settings: storeFor(ws).settingValues() })),
);

server.registerTool(
  "get_setting",
  {
    description:
      "The effective value of ONE registered workspace setting with its provenance: source is default (nothing stored) or workspace (a human or agent set it), or env for a labs.<id> experiment this server's STAPLE_LABS forces (lockedBy env, with the stored value beside it; never set STAPLE_LABS yourself). Keys are namespaced category.name — queue.policy (advisory | strict, default advisory) says whether the pickup queue is advisory or refuses an out-of-order checkout; kinds.default is the kind a new task gets. A global machine preference is not readable here.",
    inputSchema: { key: z.string().describe("Setting key, e.g. queue.policy"), ws: wsSchema },
    outputSchema: settingValueShape,
    annotations: { title: "Get setting", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ key, ws }) => run(() => storeFor(ws).settingValue(key)),
);

server.registerTool(
  "set_setting",
  {
    description:
      "Write ONE registered workspace setting. The value is validated against the registry's schema (queue.policy takes advisory or strict) and the change is logged with actor, previous and new value. Answers the new effective value with source workspace. Changing queue.policy to strict changes what every agent's checkout is allowed to do — do it because a human asked. A labs.<id> key (an experiment) is the person's and is always refused here, as is any person-only setting: read it with get_setting or show_about; a person turns it on or off in Settings → Labs or with staple labs on|off <id> --person.",
    inputSchema: {
      key: z.string().describe("Setting key, e.g. queue.policy"),
      value: z.union([z.string(), z.number(), z.boolean()]).describe("The typed value the setting's schema expects"),
      actor: z.string().optional(),
      ws: wsSchema,
    },
    outputSchema: settingValueShape,
    annotations: {
      title: "Set setting",
      readOnlyHint: false,
      destructiveHint: false,
      // The same key and value twice leaves the workspace as it was.
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ({ key, value, actor, ws }) =>
    run(() => {
      const store = storeFor(ws);
      // An agent never moves an experiment, a key this build does not know included; the store
      // refuses every other person-only setting, as no MCP write carries a person's decision.
      if (key.startsWith(LAB_KEY_PREFIX)) throw personOnlyRefusal(key, store.slug);
      return store.setSetting(key, value, requireActor(actor));
    }),
);

/**
 * ────────────────────────────────────────────────────────────────────────────
 * THE PICKUP QUEUE — R2c (STA-168), design/queue.md "Operations, by surface".
 *
 * Seven tools over ONE service. Every mutation calls `QueueStore.mutate`, the
 * same method `staple queue` and `/api/queue/*` call, and every one of them
 * answers the SAME `{revision, entries, effective}` the CLI prints under
 * `--json` — so an agent, a shell and the page can never disagree about the
 * plan or about the order it resolves to.
 * ────────────────────────────────────────────────────────────────────────────
 */
const reviewRowShape = {
  originKind: z.literal("source_review").optional(), review: sourceReviewShape.optional(), reviewSummary: z.string().optional(),
};
const queueEntryShape = {
  ...reviewRowShape,
  issueId: z.string(),
  identifier: z.string(),
  title: z.string(),
  kind: kindSchema,
  status: statusEnum,
  planPosition: z.number().describe("1-based position in the plan, resolved rows included"),
  rank: z.number(),
  parent: z.string().nullable(),
  resolved: z.boolean(),
  addedBy: z.string(),
  addedAt: z.string(),
  note: z.string().nullable(),
};

const effectiveRowShape = {
  ...reviewRowShape,
  ...pickupFeedbackShape,
  ...pickupFields,
  ridesBefore: z.string().nullable().optional(),
  ridesBeforeEntry: z.string().nullable().optional(),
  foreign: z.boolean().optional(),
  workspace: z.string().nullable().optional(),
  streamKey: z.string().nullable().optional(),
  streamName: z.string().nullable().optional(),
  issueId: z.string(),
  identifier: z.string(),
  title: z.string(),
  kind: kindSchema,
  status: statusEnum,
  position: z.number().describe("1-based position in EFFECTIVE order — what checkout enforces under strict"),
  planPosition: z.number().nullable().describe("The plan row this came from; null in the unqueued band"),
  via: z.string().nullable().describe("The queued container this row was expanded out of"),
  unqueued: z.boolean().describe("True for a row after the last plan row: still work, just later"),
  eligibility: z
    .enum(["resolved", "gated", "blocked", "claimed", "unavailable", "assigned_to_other_member", "eligible"])
    .describe("First rule that matches: resolved, gated, blocked, claimed, unavailable, assigned_to_other_member (pickup answers in a shared workspace only: another member's ticket), else eligible. Only `eligible` is takeable."),
  ...claimField,
  reason: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()).nullable(),
  dueAt: z.string().nullable().describe("The milestone target date this row inherits; explains urgency, never reorders"),
  milestonePath: z
    .array(z.string())
    .describe("The milestone this row is planned under — its own membership, else the nearest ancestor's; empty when none"),
  epicPath: z.array(z.string()).describe("The row's ancestor epics, outermost first; empty for a top-level row"),
  parent: z.string().nullable(),
};

const queueViewShape = {
  overlapPolicy: z.enum(["warn", "hold"]),
  revision: z.number().describe("The `base_revision` a mutation is checked against"),
  entries: z.array(z.object(queueEntryShape)).describe("PLAN order: what a human wrote, containers included"),
  effective: z.array(z.object(effectiveRowShape)).describe("EFFECTIVE order: what an agent receives"),
};

const queueWriteAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

server.registerTool(
  "list_queue",
  {
    description:
      "The pickup plan and the effective agent order it resolves to, at one revision. `entries` is PLAN order — what a human queued, containers and milestones included. `effective` is what agents actually receive: every container expanded depth-first to its open leaf work, then the optional follow_up band and the unqueued band. Finding blockers ride before their targets (ridesWith), every row classified resolved | gated | blocked | claimed | unavailable | eligible with a reason and full claim metadata. Resolved entries are hidden unless `all`.",
    inputSchema: {
      all: z.boolean().optional().describe("Include done and cancelled plan entries"),
      actor: z.string().optional().describe("Whose view; every held row is `claimed`, including this actor's"),
      ws: wsSchema,
    },
    outputSchema: queueViewShape,
    annotations: { title: "List queue", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ all, actor, ws }) => runAsync(async () => {
    const store = storeFor(ws);
    await primeReviewContext(store);
    return store.queue().view({ all, actor });
  }),
);

const overlapDecisionShape = {
  pairKey: z.string(), repositoryId: z.string(), issueId: z.string(), otherRepositoryId: z.string(),
  otherIssueId: z.string(), otherIdentifier: z.string(), files: z.array(z.string()),
  decision: z.enum(["defer", "proceed"]), actor: z.string(), at: z.string(),
};

server.registerTool(
  "overlaps",
  {
    description: "List live file overlaps, the pickup policy, unchecked branches and current decisions.",
    inputSchema: { ws: wsSchema },
    outputSchema: {
      policy: z.enum(["warn", "hold"]), overlaps: overlapsSchema,
      uncheckedBranches: z.array(z.record(z.unknown())),
      decisions: z.array(z.object({ ...overlapDecisionShape, otherWorkspace: z.string() })),
    },
    annotations: { title: "List overlaps", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws }) => run(() => listWorkspaceOverlaps(storeFor(ws))),
);

server.registerTool(
  "overlap_decide",
  {
    description: "Record a person's decision to defer ref for the other ticket or proceed with these shared files. Never decide as an agent.",
    inputSchema: {
      ref: refSchema, with: refSchema, files: z.array(z.string()), decision: overlapDecisionShape.decision,
      person: z.boolean().optional().describe("Only set after a person explicitly confirms this decision."),
      actor: actorSchema, ws: wsSchema,
    },
    outputSchema: overlapDecisionShape,
    annotations: { title: "Decide overlap", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  ({ ref, with: other, files, decision, person, actor, ws }) => run(() =>
    storeFor(ws).decideOverlap(ref, other, files, decision,
      (person && configuredHumanName()) || requireActor(actor), person ? { via: "mcp" } : undefined)),
);

server.registerTool(
  "next_task",
  {
    description:
      "The ONE fresh leaf you should take next and everything it stepped over. Read next.coordination.guidanceLines for speculative work and next.overlapWarnings for shared files. next.predictionSkipped means the candidate has no file evidence. `next` is the first eligible row in effective order; `skipped` lists what came before it with why (resolved, gated, blocked, claimed, unavailable, and in a shared workspace assigned_to_other_member: another member's ticket, which `anyAssignee: true` stops skipping). Each row carries full claim metadata or null. Under queue.policy = strict this is exactly what checkout_task will let you claim — call it before claiming and you will never see out_of_order. Scope follow-ups orders detached findings by priority, proximity and age without planSteps. Container scopes pull mandatory finding blockers. With a container `scope` the answer is limited to the work inside one container (an epic, a milestone, or any issue with children; a milestone means its members plus their descendants; inside means whatever queueing the scope would reach), queued or not: rows the plan reaches keep their effective order, then the scope's unqueued work in the order queueing the scope would give it, and the answer echoes `scope`. A null `next` with nothing unresolved in `skipped` means the scope has no open work left. An unknown scope is not_found; a leaf is validation. Under queue.policy = strict checkout_task still checks a scoped `next` against the WHOLE plan, so it is refused out_of_order whenever an eligible plan row outside the scope comes first — queued or not. With planning on the answer also carries planSteps: the plan steps of the scope's horizon, of the horizon of `next` and, unscoped, of every queued horizon, in plan order. `next` is still a ticket or null, never an idea; with next null and planSteps non-empty, take the first step whose who is agent and stop for the person on the rest.",
    inputSchema: {
      actor: z.string().optional().describe("Whose view (defaults to unattributed)"),
      scope: z
        .string()
        .optional()
        .describe("Use follow-ups for detached findings without plan steps, or limit to one container: an epic, a milestone, or any issue with children (identifier, bare number, or uuid)"),
      anyAssignee: z
        .boolean()
        .optional()
        .describe("Shared workspaces skip a ticket assigned to ANOTHER member (assigned_to_other_member); true turns that rule off for this answer"),
      ws: wsSchema,
    },
    outputSchema: {
      revision: z.number(),
      scope: z
        .union([
          z.object({ issueId: z.string(), identifier: z.string(), title: z.string(), kind: kindSchema, status: statusEnum }),
          z.object({ issueId: z.null(), identifier: z.literal("follow-ups"), title: z.literal("Follow-ups"), kind: z.literal("follow_ups"), status: z.null(), virtual: z.literal("follow_ups") }),
        ])
        .optional(),
      next: z.object(effectiveRowShape).nullable(),
      skipped: z.array(z.object(effectiveRowShape)),
      instructions: instructionsField.instructions.describe(
        "The instructions that apply to `next`, nearest first ([] when next is null): what you work it under once you claim it",
      ),
      ...ticketFlowField,
      planSteps: planStepsField,
    },
    annotations: { title: "Next task", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ actor, scope: scopeRef, anyAssignee, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      await primeReviewContext(store);
      const { revision, scope, next, skipped, nextOnFlow } = store
        .queue()
        .effectiveQueue({ actor, scope: scopeRef, pickup: anyAssignee === true ? null : store.members() });
      const instructions = next ? store.instructions(next.issueId) : [];
      const steps = store.queue().pickupSteps(scope, next?.issueId ?? null);
      const stage = nextOnFlow ? stageBlock(store, next!.issueId) : null;
      return scope ? { revision, scope, next, skipped, instructions, ...stage, ...steps } : { revision, next, skipped, instructions, ...stage, ...steps };
    }),
);

server.registerTool(
  "enqueue_task",
  {
    description:
      "Put an issue in the plan at a position, or append it. Queueing an epic or a milestone is how a human says \"this whole thing next\" — a container is never picked up itself, it expands to its open leaf work. An issue already in the plan with no position is an idempotent replay (`replayed: true`, nothing written); with a position it is a move. A foreign workspace's identifier is refused with validation. With queue.requireEstimate on (off by default), a new entry with no estimate is refused with validation naming it (detail.unestimated): a task by its own estimate, a container by the open leaves it expands to; estimate them (set_estimate) and retry. Reordering the plan is a HUMAN's job — do not reorder work you were told to do.",
    inputSchema: {
      ref: refSchema,
      ...memberPositionShape,
      base_revision: baseRevisionSchema,
      note: z.string().optional(),
      override_reason: z
        .string()
        .optional()
        .describe(
          "HUMAN OVERRIDE — do not send this on your own initiative. Queues work queue.requireEstimate would refuse for having no estimate, recording who did it and why in a `queue_estimate_overridden` event; the reason is also the entry's note when none is given. The reason is mandatory (an empty one is refused). If you hit the refusal, estimate the named tickets or let a person decide to override.",
        ),
      all: z.boolean().optional(),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: { ...queueViewShape, replayed: z.boolean() },
    annotations: { title: "Enqueue task", ...queueWriteAnnotations, idempotentHint: true },
  },
  ({ ref, before, after, at, base_revision, note, override_reason, all, actor, ws }) =>
    run(() =>
      storeFor(ws)
        .queue()
        .mutate("add", { ref, before, after, at, baseRevision: base_revision, note, overrideReason: override_reason, all }, requireActor(actor)),
    ),
);

server.registerTool(
  "dequeue_task",
  {
    description:
      "Take an issue out of the plan. The issue itself is untouched and the other entries keep their positions; an issue that is not in the plan is not_found. Removing a resolved entry is what `prune_queue` does in bulk.",
    inputSchema: { ref: refSchema, base_revision: baseRevisionSchema, all: z.boolean().optional(), actor: actorSchema, ws: wsSchema },
    outputSchema: queueViewShape,
    annotations: { title: "Dequeue task", ...queueWriteAnnotations },
  },
  ({ ref, base_revision, all, actor, ws }) =>
    run(() => storeFor(ws).queue().mutate("rm", { ref, baseRevision: base_revision, all }, requireActor(actor))),
);

server.registerTool(
  "move_queue_entry",
  {
    description:
      "Move one entry to a new plan position (before/after another entry, or at a 1-based position). Exactly one of before/after/at is required. The entry keeps its original attribution — moving a row does not make you its author.",
    inputSchema: {
      ref: refSchema,
      ...memberPositionShape,
      base_revision: baseRevisionSchema,
      all: z.boolean().optional(),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: queueViewShape,
    annotations: { title: "Move queue entry", ...queueWriteAnnotations },
  },
  ({ ref, before, after, at, base_revision, all, actor, ws }) =>
    run(() =>
      storeFor(ws)
        .queue()
        .mutate("mv", { ref, before, after, at, baseRevision: base_revision, all }, requireActor(actor)),
    ),
);

server.registerTool(
  "reorder_queue",
  {
    description:
      "Replace the whole plan order with the given list — every entry, once, in the new order — atomically, bumping the revision once. A partial list is refused by name rather than interpreted. Pass base_revision from your last read so a concurrent edit is refused rather than overwritten.",
    inputSchema: {
      order: z.array(refSchema).describe("Every queue entry, in the new order"),
      base_revision: baseRevisionSchema,
      all: z.boolean().optional(),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: queueViewShape,
    annotations: { title: "Reorder queue", ...queueWriteAnnotations },
  },
  ({ order, base_revision, all, actor, ws }) =>
    run(() => storeFor(ws).queue().mutate("reorder", { order, baseRevision: base_revision, all }, requireActor(actor))),
);

server.registerTool(
  "prune_queue",
  {
    description:
      "Drop every done or cancelled entry from the plan in one transaction, emitting one dequeue event per row. Until this runs, a reopened issue resumes its old plan position; after it runs that issue is unqueued. Pruning an already-clean plan changes nothing.",
    inputSchema: { base_revision: baseRevisionSchema, all: z.boolean().optional(), actor: actorSchema, ws: wsSchema },
    outputSchema: queueViewShape,
    annotations: { title: "Prune queue", ...queueWriteAnnotations, idempotentHint: true },
  },
  ({ base_revision, all, actor, ws }) =>
    run(() => storeFor(ws).queue().mutate("prune", { baseRevision: base_revision, all }, requireActor(actor))),
);

/**
 * ────────────────────────────────────────────────────────────────────────────
 * Autopilot runs (`src/core/run-store.ts`). Six tools over one `RunStore`, answering
 * the objects `staple run start|status|stop|pause|resume|continue --json` print. Runs are
 * machine-local and never synchronized, so start, stop, pause and resume are in
 * `MACHINE_LOCAL_WRITES`. `continue_run` is not: a take claims the ticket, a write that
 * synchronizes like any checkout.
 * ────────────────────────────────────────────────────────────────────────────
 */
const runScopeShape = z
  .object({
    kind: z.enum(["queue", "follow_ups", "issue", "milestone", "milestone-ref"]),
    issueId: z.string().optional(),
    identifier: z.string().nullable().optional(),
    repositoryId: z.string().optional().describe("milestone-ref only: the repository of the workspace that owns the milestone"),
    ownerWorkspace: z.string().nullable().optional().describe("milestone-ref only: the owner workspace's name when the run started"),
  })
  .describe("queue, or the epic/parent (`issue`) or milestone the run works, or this workspace's part of a milestone another workspace owns (`milestone-ref`, never a goal run); identifier is resolved on every read");

/** A contract built against while agreed and not done (`resolver.ts` SpeculativeContract). */
const speculativeContractShape = z.object({
  producerIssueId: z.string(),
  producerRepositoryId: z.string().nullable(),
  producerWorkspace: z.string().nullable(),
  producerIdentifier: z.string(),
  sourceName: z.string(),
  revisionLabel: z.string().nullable(),
  commitSha: z.string().nullable(),
  producerStatus: z.string().nullable(),
});

const runFollowUps = {
  policy: z.enum(FOLLOW_UP_RUN_POLICIES), cap: z.number().int().min(0).max(FOLLOW_UP_RUN_CAP_MAX), drained: z.array(z.string()), invalid: z.boolean().optional(),
};
const drainRow = {
  ...followUpShape, issueId: z.string(), identifier: z.string(), eligible: z.boolean(), held: z.boolean(),
};
const runShape = {
  followUps: z.object(runFollowUps).optional(),
  id: z.string(),
  actor: z.string(),
  startedBy: z.string().nullable().describe("The person who started the run (machine.humanName), else null"),
  scope: runScopeShape,
  state: z.enum(RUN_STATES).describe("active and paused are live; stopped and completed are ended"),
  budget: z.object({
    maxTickets: z.number().nullable(),
    until: z.string().nullable(),
    ceilingPercent: z.number().nullable(),
    ceilingAccount: z.string().nullable(),
  }),
  override: z.string().nullable().describe("Why a person let this run step over the pickup plan, or null"),
  instructions: z
    .array(z.object({ key: z.string(), body: z.string() }))
    .describe("The run's own instructions (start_run instructions), handed to every ticket it takes after the ticket's own, its parents' and its milestone's"),
  tickets: z.array(
    z.object({
      seq: z.number(),
      issueId: z.string(),
      identifier: z.string(),
      takenAt: z.string(),
      outcome: z.enum(RUN_TICKET_OUTCOMES).nullable().describe("null while the ticket is being worked"),
      reason: z.string().nullable(),
      attemptId: z.string().nullable(),
      recordedAt: z.string().nullable(),
      workspace: z.string().nullable().describe("The workspace the ticket was taken in"),
      speculative: z.array(speculativeContractShape).nullable().describe("The contracts it was built against speculatively when taken; kept after the producer finishes"),
    }),
  ),
  counts: z.object({
    tickets: z.number().describe("Distinct tickets taken: what max_tickets caps (a retry is not another)"),
    taken: z.number().describe("Every take, retries included"),
    done: z.number(),
    failed: z.number(),
    open: z.number(),
  }),
  goal: z
    .object({
      gateOwner: z.string(),
      childCap: z.number(),
      children: z.array(z.object({ identifier: z.string(), title: z.string(), status: z.string(), purpose: z.enum(["goal_check", "follow_up"]) })),
      gatedAt: z.string().nullable().describe("gate_requested_at of the gate the run opened on its milestone"),
    })
    .nullable()
    .describe("A run over a milestone is a goal run; null otherwise"),
  stop: z
    .object({
      reason: z.enum(RUN_STOP_REASONS),
      detail: z.record(z.string(), z.unknown()),
      by: z.string().nullable().describe("Who stopped it; null when a stop rule did"),
      note: z.string().nullable(),
      at: z.string(),
    })
    .nullable(),
  startedAt: z.string(),
  updatedAt: z.string(),
  endedAt: z.string().nullable(),
};

const runWaitShape = z.object({
  reason: z.enum(RUN_WAIT_REASONS),
  detail: z.record(z.string(), z.unknown()),
  message: z.string(),
});

const stopDecisionShape = z
  .object({
    stop: z.boolean(),
    wait: runWaitShape.optional().describe("On {stop:false}: nothing is workable now but unresolved work remains (waiting_on_others)"),
    goalCheck: z
      .object({ counts: z.object({ met: z.number(), unmet: z.number(), unknown: z.number(), total: z.number() }), message: z.string() })
      .optional()
      .describe("On {stop:false} of a goal run: the scope is empty short of the goal, so the next take is a new goal-check ticket"),
    reason: z.enum(RUN_STOP_REASONS).optional(),
    state: z.enum(["stopped", "completed"]).optional(),
    detail: z.record(z.string(), z.unknown()).optional(),
    message: z.string().optional(),
  })
  .describe("What the stop rules answer now: {stop:false} (with `wait` when nothing is workable yet the scope is not empty), or the first reason that trips, the state it ends the run in, its detail and a sentence");

const runFactsShape = z
  .object({
    now: z.string(),
    followUps: z.object({ ...runFollowUps, parked: z.array(z.object({
      ...drainRow, why: z.enum(["policy", "cap", "not_eligible", "out_of_order"]),
    })) }).optional(),
    drainable: z.array(z.object(drainRow)).optional(),
    workable: z.array(z.object({ issueId: z.string(), identifier: z.string(), held: z.boolean() })),
    waiting: z.array(z.object({ issueId: z.string(), identifier: z.string(), eligibility: z.string(), reason: z.string().nullable() })),
    pendingGates: z.array(z.object({ issueId: z.string(), identifier: z.string(), owner: z.string().nullable(), state: z.string().optional().describe("pending, or a person's changes_requested") })),
    personBlocks: z.array(z.object({ issueId: z.string(), identifier: z.string(), owner: z.string(), action: z.string().nullable() })),
    sessions: z.object({ identifier: z.string(), handed: z.number(), limit: z.number() }).optional()
      .describe("The run's current ticket, on a flow: how often it went to a fresh session for a review, and how often it may"),
    ceiling: z
      .object({ usedPercent: z.number().nullable(), accountRef: z.string().nullable(), limitKey: z.string().nullable(), missing: z.string().nullable() })
      .nullable(),
    scopeGone: z.string().nullable().optional().describe("Why the scope no longer resolves (the run stops scope_gone), or null"),
    goal: z
      .object({
        milestone: z.string(),
        counts: z.object({ met: z.number(), unmet: z.number(), unknown: z.number(), total: z.number() }),
        met: z.boolean(),
        childCap: z.number(),
        childrenCreated: z.number(),
      })
      .nullable()
      .optional(),
    planSteps: z
      .array(z.object(planStepShape))
      .optional()
      .describe("With planning on only: the plan steps of the horizons in scope; pending steps with nothing to take stop the run planning_needed"),
    foreignWaiting: z
      .array(z.object({ workspace: z.string(), repositoryId: z.string(), issueId: z.string(), identifier: z.string(), status: z.string().nullable() }))
      .optional()
      .describe("A milestone run with nothing left here: the milestone's members still open in other workspaces; the run waits for them"),
    notHere: z
      .array(z.object({ status: z.literal("not_here"), workspace: z.string(), repositoryId: z.string() }))
      .optional()
      .describe("Workspaces the milestone needs that this computer cannot read; the run waits, never ends, on them"),
  })
  .nullable()
  .describe("The facts the decision was read from; null once the run has ended");

/** The `staple run drive` process attached to a run (`run-attachment.ts`), or null. */
const runDriverShape = z
  .object({
    pid: z.number(),
    host: z.string(),
    agent: z.string(),
    startedAt: z.string(),
    heartbeatAt: z.string(),
    ticket: z.string().nullable(),
    sessionPid: z.number().nullable(),
    sessionStartedAt: z.string().nullable().optional().describe("When the session working the ticket started; null between sessions"),
    logDir: z.string(),
    alive: z.boolean().nullable(),
  })
  .nullable();

/** A goal run's goal, on every run answer: the milestone's goal check, the run's tickets against its cap, and the gate. */
const runGoalReportShape = milestoneGoalShape
  .extend({
    milestone: z.object({ identifier: z.string(), title: z.string(), status: z.string() }),
    children: z.object({ cap: z.number(), created: z.number(), left: z.number(), refs: z.array(z.string()) }),
    gate: z
      .object({
        state: z.string(),
        owner: z.string(),
        requestedAt: z.string(),
        requestedBy: z.string().nullable(),
        byGoalRun: z.boolean().describe("A goal run's gate (requestedBy goal-run:<actor>): it holds the milestone's close, never its children"),
        ownedByRun: z.boolean().describe("This run opened it"),
      })
      .nullable(),
  })
  .nullable()
  .describe("A goal run's goal check now; null on any other run");

const runStatusShape = {
  run: z.object(runShape),
  decision: stopDecisionShape,
  facts: runFactsShape,
  driver: runDriverShape,
  goal: runGoalReportShape,
  instructionsChanged: z
    .array(z.object(instructionChangeShape))
    .describe("Instruction edits and inheritance changes in the run's scope since its last take; the next take reports them. [] once the run has ended"),
};

const runWriteAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

server.registerTool(
  "start_run",
  {
    description:
      "Start an autopilot run: you (actor) work a scope ticket after ticket until the tracker's stop rules say stop. scope is `follow-ups` (detached findings as primary work, no plan steps), `queue` (the whole pickup queue) or the ref of an epic, a parent or a milestone; a leaf or a resolved issue is refused with validation. Optional budget: max_tickets, until (ISO instant with a zone, or a duration from now: 90m, 2h, 1d), ceiling_percent (stop once a current rate-limit window on this machine reaches that % used; ceiling_account narrows it to one account). One live run per actor per scope: a second start is refused with `conflict` whose detail.runId names the existing run. A run over a milestone is a GOAL run (design/runs.md \"Goal mode\"): it gates the milestone to gate_owner (default VP) so it never closes unreviewed, may create up to goal_cap tickets itself (default 5: goal checks and follow-ups), and ends goal_met once every acceptance criterion is met. Runs are machine-local and never synchronized; the gate a goal run opens is an ordinary gate and replicates. Same payload as `staple run start --json`.",
    inputSchema: {
      scope: z.string().optional().describe("`queue`, `follow-ups`, or an epic / parent / milestone reference (including `<ws>:<ID>` for a cross-workspace milestone)"),
      milestone: z.string().optional().describe("Alias for `scope` when targeting a local or cross-workspace milestone (`<ws>:<ID>` or `<ID>`)"),
      started_by: z.string().optional().describe("The person starting the run (defaults to machine.humanName when configured)"),
      max_tickets: z.number().optional(),
      until: z.string().optional(),
      ceiling_percent: z.number().optional(),
      ceiling_account: z.string().optional(),
      gate_owner: z.string().optional().describe("A milestone run: the person the milestone is gated to (default VP)"),
      followups: z.enum(FOLLOW_UP_RUN_POLICIES).optional().describe("Issue or milestone scope only. A person's choice; never set on your own initiative. Override optional follow-up pickup for this run."),
      followup_cap: z.number().int().min(0).max(FOLLOW_UP_RUN_CAP_MAX).optional().describe("A person's choice; never set on your own initiative. Distinct optional follow-ups this run can take"),
      goal_cap: z.number().int().min(0).optional().describe("A milestone run: how many tickets it may create itself (default 5)"),
      override_reason: z
        .string()
        .optional()
        .describe("Under queue.policy strict, let the run step over the pickup plan for this reason; each such take is recorded as queue_overridden. Without it the run follows the whole plan and waits (out_of_order) when its next row is later than an eligible plan row elsewhere"),
      instructions: z
        .array(z.object({ key: z.string().describe("Its name, like a document key: rules, review-policy"), body: z.string() }))
        .optional()
        .describe(
          "The run's own instructions, for the life of the run: every ticket it takes carries them in continue_run's take, after the ticket's own, its parents' and its milestone's instruction documents (a nearer source with the same key wins). Machine-local, like the run",
        ),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: runShape,
    annotations: { title: "Start run", ...runWriteAnnotations, idempotentHint: false },
  },
  ({ scope, milestone, started_by, max_tickets, until, ceiling_percent, ceiling_account, override_reason, gate_owner, goal_cap, followups, followup_cap, instructions, actor, ws }) =>
    run(() => {
      if (scope !== undefined && milestone !== undefined) {
        throw new StapleError("validation", "Give scope or milestone, not both.");
      }
      const targetScope = scope ?? milestone;
      if (targetScope === undefined) {
        throw new StapleError("validation", "start_run needs scope (or milestone).");
      }
      return storeFor(ws)
        .runs()
        .start({
          actor: requireActor(actor),
          scope: targetScope,
          ...(started_by !== undefined ? { startedBy: started_by } : {}),
          maxTickets: max_tickets,
          until,
          ceilingPercent: ceiling_percent,
          ceilingAccount: ceiling_account,
          gateOwner: gate_owner,
          goalChildCap: goal_cap,
          followUps: followups,
          followUpCap: followup_cap,
          override: override_reason,
          instructions,
        });
    }),
);

server.registerTool(
  "run_status",
  {
    description:
      "Autopilot runs, their followUps policy, cap, drained and parked findings, and what the stop rules make of them now, without changing anything. A run whose scope no longer resolves reads decision scope_gone rather than failing. With run_id (full id, or a prefix of 8+ characters): that run. Without: actor's live (active or paused) runs; with all: every run of every actor, newest first. Each entry is {run, decision, facts}. decision.reason is one of, first match wins: stopped_by_human, touched_main_line (run drive saw a session move master or main), budget (detail.budget tickets | time | ceiling | goal_children | sessions), failure_streak (two failed tickets in a row), scope_gone (the scope issue was deleted or holds nothing any more), vp_blocked (a ticket the run took is blocked on a person, or nothing is workable and something in scope is), gate_pending (the scope issue holds a person's open gate, pending or with changes requested, or nothing is workable and something in scope does; detail.gates[].state says which; a goal run's gate on its milestone is not one), planning_needed (with planning on: nothing left to take but a horizon in scope still lists plan steps, in detail.planSteps, with detail.earliestWait when every one waits), goal_met (a goal run: nothing left and every criterion met; ends completed, the milestone left gated), scope_empty (nothing left; the run ends completed). A goal run with its scope empty short of its goal answers {stop:false, goalCheck}: the next continue_run creates and takes a goal-check ticket; past its cap it stops budget (detail.budget goal_children). goal is the goal run's goal check (criteria with verdicts and evidence, pace, the run's tickets against its cap, the gate), null on any other run. driver is the `staple run drive` process working the run ({pid, host, agent, heartbeatAt, ticket, sessionPid, logDir, alive}), or null when none is attached; stop_run stops it mid-ticket. Same payload as `staple run status --json`.",
    inputSchema: {
      run_id: z.string().optional(),
      all: z.boolean().optional().describe("Every run, any actor or state"),
      actor: z.string().optional().describe("Whose live runs to list when run_id is absent; defaults to the server's STAPLE_AGENT"),
      ws: wsSchema,
    },
    outputSchema: { runs: z.array(z.object(runStatusShape)) },
    annotations: { title: "Run status", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ run_id, all, actor, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      await primeReviewContext(store);
      const runs = store.runs();
      const statuses = run_id !== undefined ? [runs.status(run_id)]
        : runs.statuses({ actor: actor?.trim() || process.env.STAPLE_AGENT?.trim() || null, all: all === true });
      return { runs: statuses.map(goalPayload) };
    }),
);

server.registerTool(
  "stop_run",
  {
    description:
      "Stop an autopilot run: it ends `stopped` with reason stopped_by_human, recording who (actor) and why (note). The ticket the run is working, if its actor still holds it, is recorded failed (stopped_by_human: <note>) and released. Without run_id, actor's one live run (refused naming them when there are several). Stopping a run that already ended changes nothing and returns it as it stands. Same payload as `staple run stop --json`.",
    inputSchema: {
      run_id: z.string().optional(),
      note: z.string().optional().describe("Why the run was stopped"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: runShape,
    annotations: { title: "Stop run", ...runWriteAnnotations, idempotentHint: true },
  },
  ({ run_id, note, actor, ws }) =>
    run(() => {
      const who = requireActor(actor);
      const store = storeFor(ws);
      const runs = store.runs();
      return shownRun(store, runs.stop(run_id ?? runs.liveRunOf(who).id, who, note ?? null));
    }),
);

server.registerTool(
  "pause_run",
  {
    description:
      "Pause a live autopilot run without ending it: continue_run then answers {action:\"wait\", reason:\"paused\"} and takes nothing until resume_run. Without run_id, actor's one live run. Pausing a paused run changes nothing; an ended run is refused with conflict. Same payload as `staple run pause --json`.",
    inputSchema: { run_id: z.string().optional(), actor: actorSchema, ws: wsSchema },
    outputSchema: runShape,
    annotations: { title: "Pause run", ...runWriteAnnotations, idempotentHint: true },
  },
  ({ run_id, actor, ws }) =>
    run(() => {
      const who = requireActor(actor);
      const store = storeFor(ws);
      const runs = store.runs();
      return shownRun(store, runs.setState(run_id ?? runs.liveRunOf(who).id, "paused", who));
    }),
);

server.registerTool(
  "resume_run",
  {
    description:
      "Resume a paused autopilot run: the next continue_run takes again. Without run_id, actor's one live run. Resuming an active run changes nothing; an ended run is refused with conflict. Same payload as `staple run resume --json`.",
    inputSchema: { run_id: z.string().optional(), actor: actorSchema, ws: wsSchema },
    outputSchema: runShape,
    annotations: { title: "Resume run", ...runWriteAnnotations, idempotentHint: true },
  },
  ({ run_id, actor, ws }) =>
    run(() => {
      const who = requireActor(actor);
      const store = storeFor(ws);
      const runs = store.runs();
      return shownRun(store, runs.setState(run_id ?? runs.liveRunOf(who).id, "active", who));
    }),
);

server.registerTool(
  "continue_run",
  {
    description:
      "Follow-up takes carry followUp context. Optional drains count against the distinct ticket budget and park on strict refusal. THE call an autopilot agent makes after finishing or failing each ticket; the tracker decides, never the prompt. It records how the run's current ticket ended (outcome if you state it; else read off your ended attempt; else the ticket's status: done/review/gated count as done, anything else you no longer hold as failed; a ticket you still hold is handed back to resume), evaluates the stop rules and answers one action. take: {ref, issueId, title, why, resumed, instructions, instructionsChanged} and the ticket is ALREADY CLAIMED for you (do not check it out again); work it under its `instructions` (its own, its parents', its milestone's and the run's instruction documents, nearest first; on a shared key the nearest wins), then call continue_run again. instructionsChanged lists instruction edits and inheritance changes in the run's scope since its last take. With planning on a take also carries planSteps: the plan steps of the horizons it concerns, in plan order; they are never claimed. wait: {reason: paused | waiting_on_others | out_of_order, message, retryAfterSeconds}; take nothing, ask again later or end your session (out_of_order: under queue.policy strict the run's next row is later than an eligible plan row elsewhere and the run has no override). stop: {reason, detail, message}; the run has ended (stopped_by_human, touched_main_line, budget, failure_streak, scope_gone, vp_blocked, gate_pending, planning_needed, goal_met, scope_empty; planning_needed, with planning on: nothing is left to take but a horizon in scope still lists plan steps, in detail.planSteps, with detail.earliestWait when every one waits: take the first step whose who is agent, stop for the person on the rest) or you have no live run (no_run, run null); end your loop. With no live run, your most recently ended run that still has an unsettled ticket is the one continued: the ticket is settled and that run's stop reason answered. Every answer carries `recorded` (the outcome this call recorded, or null), `run`, and `goal`: on a goal run (a run over a milestone) the goal check (each criterion met/unmet/unknown with its evidence, the pace, the run's tickets against its cap, the gate), else null. On a goal run whose scope empties short of its goal, the take is a goal-check ticket the run created: judge each criterion with mark_milestone_criterion (follow_up for unmet ones), comment `review: …`, then close it. outcome failed on a ticket you still hold also releases it with that reason; outcome done on a ticket you still hold is refused (move it to review or done first). Same payload as `staple run continue --json`.",
    inputSchema: {
      run_id: z.string().optional().describe("The run; without it, actor's one live run"),
      outcome: z.enum(RUN_TICKET_OUTCOMES).optional().describe("How the current ticket ended, when you know"),
      reason: z.string().optional().describe("Why, for a failed outcome"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: {
      action: z.enum(["take", "wait", "stop"]),
      ref: z.string().optional(),
      issueId: z.string().optional(),
      title: z.string().optional(),
      why: z.string().optional(),
      followUp: z.object(followUpShape).optional(),
      resumed: z.boolean().optional(),
      reason: z.union([z.enum(CONTINUE_STOP_REASONS), z.enum(RUN_WAIT_REASONS)]).optional(),
      detail: z.record(z.string(), z.unknown()).optional(),
      message: z.string().optional(),
      retryAfterSeconds: z.number().optional(),
      recorded: z
        .object({ ref: z.string(), outcome: z.enum(RUN_TICKET_OUTCOMES), reason: z.string().nullable(), source: z.enum(["stated", "attempt", "status"]) })
        .nullable(),
      run: z.object(runShape).nullable(),
      goal: runGoalReportShape,
      instructions: instructionsField.instructions
        .optional()
        .describe("take only: every instruction you work this ticket under, nearest first, the run's own last. Follow the effective ones"),
      instructionsChanged: z
        .array(z.object(instructionChangeShape))
        .optional()
        .describe("take only: instruction edits and inheritance changes in the run's scope since its last take (what run_status listed as pending); `instructions` already holds the new text for this ticket"),
      ...ticketFlowField,
      planSteps: planStepsField,
      coordination: z
        .object({
          ref: z.string(),
          reviews: z.array(sourceReviewShape).optional(),
          guidanceLines: z.array(z.string()).optional(),
          milestoneTitle: z.string().nullable().optional(),
          streamName: z.string().nullable().optional(),
          speculative: z.array(z.object({ producerIdentifier: z.string(), sourceName: z.string(), revisionLabel: z.string().nullable(), commitSha: z.string().nullable() }).passthrough()).nullable().optional(),
          overlaps: z.array(z.object({ otherRef: z.string(), otherAgent: z.string().nullable(), files: z.array(z.string()) })).nullable().optional(),
          agreementRevoked: z.array(z.object({ producerIdentifier: z.string(), sourceName: z.string().nullable(), state: z.enum(["revoked", "cancelled"]), by: z.string().nullable(), reason: z.string().nullable() }).passthrough()).nullable().optional(),
          releaseRequested: z.object({ by: z.string(), otherRef: z.string(), files: z.array(z.string()) }).nullable().optional(),
        })
        .optional()
        .describe("take only, when any applies: working speculatively, other live tickets changing the same files, a contract revoked mid-claim, a release a person asked for"),
      releaseRequested: z
        .object({ otherIdentifier: z.string(), otherWorkspace: z.string(), files: z.array(z.string()), by: z.string(), at: z.string(), message: z.string() })
        .optional()
        .describe("take only: a person deferred this ticket for an overlap; checkpoint and release it at your next handoff, the run will not hand it back"),
    },
    annotations: { title: "Continue run", ...runWriteAnnotations, idempotentHint: false },
  },
  ({ run_id, outcome, reason, actor, ws }) =>
    runAsync(async () => {
      const store = storeFor(ws);
      await primeReviewContext(store);
      return goalPayload(store.runs().continue({ actor: run_id === undefined ? requireActor(actor) : (actor?.trim() || null), run: run_id ?? null, outcome, reason: reason ?? null, stamp: () => sessionStamp({ clientName: server.server.getClientVersion()?.name }) }));
    }),
);

/**
 * `cloud_status` — and, deliberately, NOTHING ELSE from `staple cloud`.
 *
 * Connect, disconnect, revoke and purge are not exposed over MCP, and that is a
 * decision rather than an omission. `design/sync.md` makes the connect preview the
 * consent mechanism: the command shows the endpoint, the repository id and where
 * the credential will be stored, and *then* asks a human. An MCP tool has no
 * human to show it to. A `cloud_connect` tool would either skip the preview —
 * which is the whole privacy claim — or render it into a transcript nobody reads
 * before the model answers yes on the operator's behalf. Neither is consent.
 *
 * Purge is worse again: an irreversible remote deletion, reachable by a model,
 * behind a confirmation string the model can read off the disclosure it was just
 * handed. The typed confirmation exists precisely to require a person.
 *
 * So an agent can find out whether this repository is connected, and everything
 * that changes that answer requires a person at a terminal.
 *
 * Read-only and network-free: `localCloudStatus` reads files. There is no
 * `refresh` parameter, because "let the agent probe the endpoint" is how a
 * silent tracker acquires a heartbeat.
 */
/**
 * The MCP projection of `CloudSurfaceReport`, proven equal to it at compile time.
 *
 * This tool used to build its own nine-field object literal, and `/api/cloud/status`
 * built the same one again — the duplication STA-75 exists to remove. Now both
 * return the core report verbatim, and `_CloudStatusShapeMatchesInterface` below
 * makes the schema incapable of drifting from the type: add a field to
 * `CloudSurfaceReport` without adding it here and `tsc` fails, rather than the
 * MCP SDK silently stripping it from `structuredContent` at runtime.
 */
const cloudStatusShape = {
  state: z.enum(["disconnected", "manual", "automatic", "offline", "revoked", "removed", "auth_failed"]),
  mode: z
    .enum(["disconnected", "manual", "automatic"])
    .describe("What this surface may OFFER — offline/revoked/auth_failed are still connected"),
  detail: z.string().describe("One human sentence for state. The values below are authoritative"),
  repositoryId: z.string().nullable(),
  endpoint: z.string().nullable(),
  deviceId: z.string().nullable(),
  label: z.string().nullable(),
  credentialMechanism: z.enum(["keychain", "secret-tool", "file"]).nullable(),
  credentialPresent: z.boolean().describe("Whether a credential is retrievable, not merely recorded"),
  auto: z.boolean().describe("THIS device's automatic-sync consent"),
  backup: z.boolean().describe("THIS device's backup consent — a separate decision from auto"),
  shared: z
    .object({
      members: z.array(z.object({ name: z.string(), memberId: z.string(), self: z.boolean() })),
      autoSync: z.literal("locked-on"),
    })
    .nullable()
    .describe("The current members when the workspace is shared (2+); automatic sync is then on for every device and cannot be turned off. Null when not shared"),
  connectedAt: z.string().nullable(),
  checked: z.boolean().describe("True only after a live probe. Always false here: this tool cannot probe"),
  pending: z.number().describe("Operations journalled locally and not yet acknowledged by the server"),
  cursor: z.string().nullable().describe("Last successful pull cursor; null before first bootstrap"),
  epoch: z.number().nullable(),
  lastSyncAt: z.string().nullable(),
  conflicts: z.object({ open: z.number(), resolved: z.number() }),
  quarantined: z.number().describe("Entities set aside because they name something this device does not hold yet; each lands once it arrives"),
  leases: z.object({ held: z.number() }).describe("Leases THIS device holds"),
  warnings: z.array(z.string()),
  failure: z
    .object({
      code: z.enum(["offline", "revoked", "removed", "auth_failed", "no_identity", "sync_failing"]),
      summary: z.string(),
      remedy: z.string().describe("The command that fixes it"),
    })
    .nullable()
    .describe("Present only when there is something to be done about it"),
  autoSyncFailing: z
    .object({
      attempts: z.number(),
      since: z.string(),
      at: z.string(),
      code: z.string().nullable(),
      message: z.string(),
    })
    .nullable()
    .describe("Automatic sync failing on this device: failed runs in a row, since when, and the last run's error. Null unless failure.code is sync_failing"),
  hint: z
    .string()
    .nullable()
    .describe("Static text, and only when disconnected. Never a prompt on a connected repository"),
};
type _CloudStatusShapeMatchesInterface = Expect<
  Equals<z.infer<z.ZodObject<typeof cloudStatusShape>>, CloudSurfaceReport>
>;

server.registerTool(
  "cloud_status",
  {
    description:
      "Whether THIS MACHINE has connected this repository to a sync service, and in what mode. States: disconnected (no credential, no endpoint, no cloud state here), manual (connected; nothing syncs until a human runs `staple cloud sync`), automatic (this device consented to background sync), offline, revoked, auth_failed. Reads local files only — it makes no network request and cannot be made to. Connecting, joining, approving or denying a join, renaming or removing a member, disconnecting, revoking a device and purging remote state are deliberately NOT available as tools: each is a human consent decision whose preview and typed confirmation only mean something to a person at a terminal.",
    inputSchema: { ws: wsSchema },
    outputSchema: cloudStatusShape,
    annotations: { title: "Cloud status", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ ws }) =>
    run(() => {
      const store = storeFor(ws);
      const manifest = readWorkspaceManifest(workspaceFor(ws).dbPath);
      // No manifest means no sync identity — one wording, in core, shared with
      // the HTTP route that used to spell out its own.
      if (!manifest) return noIdentityReport(workspaceFor(ws).dbPath);
      return cloudSurfaceReport(localCloudStatus(stapleHome(), manifest.repositoryId), store.db);
    }),
);

/**
 * `conflict_list` and `conflict_resolve` — the two cloud writes an agent MAY do.
 *
 * The reasoning above holds that connect, disconnect, revoke and purge are human
 * consent decisions and stay off MCP. Resolving a conflict is a different kind of
 * thing and `design/sync.md` says so directly: *"resolving it is a decision a human
 * or an agent makes on the record."* It touches only the local database, makes no
 * network request, cannot store or spend a credential, and cannot destroy
 * anything — the losing value stays on the record forever, so the worst outcome
 * of a wrong call is a field that has to be set again, which is what every other
 * write tool here can already do.
 *
 * What the agent is NOT given is a way to avoid deciding. There is no "resolve
 * all", no "prefer newest" and no default side, because a bulk apply-the-latest
 * would be exactly the last-write-wins the whole design removes, wearing an
 * agent's name instead of the transport's.
 */
const conflictShape = {
  id: z.string(),
  entity: z.string(),
  entityId: z.string(),
  field: z.string(),
  baseValue: z.unknown().optional(),
  localValue: z.unknown(),
  remoteValue: z.unknown(),
  localDeviceId: z.string().nullable(),
  remoteDeviceId: z.string().nullable(),
  localOpId: z.string().nullable(),
  remoteOpId: z.string().nullable(),
  localAt: z.string().nullable(),
  remoteAt: z.string().nullable(),
  detectedAt: z.string(),
  resolvedAt: z.string().nullable(),
  resolvedBy: z.string().nullable(),
  resolvedValue: z.unknown().optional(),
  resolvedChoice: z.enum(["local", "remote", "custom"]).nullable(),
};

server.registerTool(
  "conflict_list",
  {
    description:
      "Fields two devices changed to different things while offline. Both values are retained in full and NEITHER has been applied — a conflict is data, not an error, and everything else in the repository keeps synchronizing around it. localValue is what this database holds, remoteValue is what arrived and was withheld, baseValue is what they diverged from when that is still recoverable. Reads the local database only; makes no network request. Pass include_resolved for the audit trail of what was already settled and by whom.",
    inputSchema: { include_resolved: z.boolean().optional(), ws: wsSchema },
    outputSchema: { items: z.array(z.object(conflictShape)) },
    annotations: { title: "List conflicts", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ include_resolved, ws }) =>
    run(() => listConflicts(storeFor(ws).db, { includeResolved: include_resolved === true })),
);

server.registerTool(
  "conflict_resolve",
  {
    description:
      "Settle one conflict by choosing a value, explicitly. take='local' keeps what this database holds, take='remote' adopts what arrived, and passing value instead writes a third answer. Emits a NEW operation carrying the choice, so every other device converges on it; it never rewrites the two operations that disagreed and never picks a winner on your behalf. Resolving the same conflict the same way twice is a no-op; resolving it a DIFFERENT way after it is settled is refused — edit the field instead, which is its own decision on the record. Resolving an identifier collision frees the contested number, renumbering whichever issue was holding it, and reports that. A conflict on a labs.<id> setting (an experiment) is the person's to settle, in Settings → Labs, and is refused here.",
    inputSchema: {
      id: z.string(),
      take: z.enum(["local", "remote"]).optional(),
      value: z.unknown().optional(),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: {
      conflict: z.object(conflictShape),
      changed: z.boolean(),
      renumbered: z.array(z.object({ issueId: z.string(), from: z.string(), to: z.string() })),
    },
    annotations: { title: "Resolve conflict", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  ({ id, take, value, actor, ws }) =>
    run(() => {
      if (take !== undefined && value !== undefined) {
        throw new StapleError("validation", "take and value are two different decisions. Pass one.");
      }
      if (take === undefined && value === undefined) {
        throw new StapleError(
          "validation",
          'Nothing chosen. Pass take="local", take="remote", or a value to write instead.',
        );
      }
      // No person's decision: a conflict on an experiment (labs.<id>) is refused by resolveConflict.
      return resolveConflict(storeFor(ws).db, {
        id,
        choice: take ?? "custom",
        value,
        actor: requireActor(actor),
      });
    }),
);

// ---------- MCP Apps views ----------

/**
 * Each view is a `ui://staple/<name>` resource: one self-contained HTML file an MCP Apps host
 * renders inline in the thread when a tool that declares it is called (`mcp-views.ts`).
 * Listing them costs nothing; the file is read on resources/read only.
 */
for (const view of VIEWS) {
  const uri = viewUri(view.name);
  server.registerResource(
    view.name,
    uri,
    { title: view.title, description: view.description, mimeType: RESOURCE_MIME_TYPE },
    () => ({ contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: readViewHtml(view.name) }] }),
  );
}

const aboutStatusShape = {
  id: z.string(),
  label: z.string(),
  category: z.string(),
  count: z.number().int(),
};

/** One experiment in `show_about.labs`: what an agent needs to know it is on, and nothing to switch. */
const aboutLabShape = {
  id: z.string(),
  scope: z.enum(["computer", "workspace"]),
  stage: z.enum(["experimental", "beta"]),
  title: z.string(),
  effective: z.boolean().describe("Whether its behaviour is on here and now"),
  source: z.enum(["default", "workspace", "config", "env"]).describe("default (nothing stored), workspace (the workspace's setting), config (this computer's config.json), env (this server's STAPLE_LABS)"),
  stored: z.boolean().nullable().describe("The stored value; null when nothing is stored"),
  lockedBy: z.enum(["env", "requires"]).optional().describe("env: forced by STAPLE_LABS; requires: a flag it needs is off"),
  paused: z.literal(true).optional().describe("Stored on, and off until a flag it needs is on again"),
  ws: z.string().optional().describe("The workspace a workspace experiment was read in"),
};

/**
 * `show_about.labs`: every experiment still in Labs, this computer's, then the workspace's, as
 * the gates read them (this computer's config.json, the workspace's settings snapshot, this
 * server's STAPLE_LABS).
 */
function aboutLabs(store: WorkspaceStore | null): Array<{
  id: string;
  scope: "computer" | "workspace";
  stage: "experimental" | "beta";
  title: string;
  effective: boolean;
  source: "default" | "workspace" | "config" | "env";
  stored: boolean | null;
  lockedBy?: "env" | "requires";
  paused?: true;
  ws?: string;
}> {
  const sources = surfaceFlagSources();
  const states = [
    ...flagStates(sources, "computer"),
    ...(store === null ? [] : store.labFlagStates(sources).filter((state) => state.scope === "workspace")),
  ];
  return states.flatMap((state) => {
    if (state.stage !== "experimental" && state.stage !== "beta") return [];
    if (state.source === "graduated" || state.source === "retired") return [];
    return [
      {
        id: state.id,
        scope: state.scope,
        stage: state.stage,
        title: labFlag(state.id)!.title,
        effective: state.effective,
        source: state.source,
        stored: state.stored,
        ...(state.lockedBy ? { lockedBy: state.lockedBy } : {}),
        ...(state.paused ? { paused: true as const } : {}),
        ...(state.scope === "workspace" && store !== null ? { ws: store.slug } : {}),
      },
    ];
  });
}

server.registerTool(
  "show_about",
  {
    description:
      "Show what this staple server is: its version (update: the build running, the one installed, and whether this session must restart to load it), the workspace this call resolves to with its tickets by status, the Labs experiments in effect (labs: this computer's and that workspace's, each with its effective value and where it came from), and the views staple can render. In a host with MCP Apps it renders as a card in the thread (the about view); any other host gets the same facts as text. Call it when the user asks which staple this is, or to check that staple's views render in this host. Only a person turns an experiment on or off: read labs, never set it, and never set STAPLE_LABS.",
    inputSchema: { ws: wsSchema },
    outputSchema: {
      server: z.object({ name: z.string(), version: z.string() }),
      update: updateStandingSchema.describe("This server's version against the installed one, from local files. No tool checks for, installs or loads an update"),
      features: z.object({ planning: z.boolean() }).nullable().describe("Whether planning is set up in the workspace; not an experiment. Experiments are in labs"),
      labs: z
        .array(z.object(aboutLabShape))
        .describe("Every Labs experiment of this build, this computer's first, then the workspace's (none when no workspace resolves). Read only: a person turns one on or off in Settings, under Labs, or with staple labs"),
      workspace: z
        .object({ slug: z.string(), prefix: z.string(), total: z.number().int(), statuses: z.array(z.object(aboutStatusShape)) })
        .nullable()
        .describe("Null when no workspace resolves for this call"),
      views: z.array(z.object({ name: z.string(), uri: z.string(), title: z.string() })),
    },
    annotations: { title: "Show about", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    _meta: viewToolMeta("about"),
  },
  ({ ws }) => {
    let workspace: { slug: string; prefix: string; total: number; statuses: Array<{ id: string; label: string; category: string; count: number }> } | null;
    try {
      const store = storeFor(ws);
      // Tickets only: the plan's records (ideas, and the horizons every workspace has) are not.
      const tickets = new Map(
        (store.db
          .prepare(`SELECT status, COUNT(*) AS n FROM issues WHERE kind <> 'idea' AND NOT (kind = 'milestone' AND plan_rank IS NOT NULL) AND ${visibleSql(store.db)} GROUP BY status`)
          .all() as Array<{ status: string; n: number }>).map((row) => [row.status, row.n]),
      );
      const statuses = store.getStatuses().map((status) => ({
        id: status.id,
        label: status.label,
        category: status.category,
        count: tickets.get(status.id) ?? 0,
      }));
      workspace = { slug: store.slug, prefix: store.prefix, total: statuses.reduce((sum, status) => sum + status.count, 0), statuses };
    } catch (error) {
      // No workspace here is an answer about this server, not a failure of the call. Any
      // other error (an explicit ws that does not resolve is still not_found) is a failure.
      if (ws !== undefined || !(error instanceof StapleError) || error.code !== "not_found") return fail(error);
      workspace = null;
    }
    const views = VIEWS.map((view) => ({ name: view.name, uri: viewUri(view.name), title: view.title }));
    const features = workspace === null ? null : { planning: storeFor(ws).planningOn() };
    const labs = aboutLabs(workspace === null ? null : storeFor(ws));
    const update = updateStanding();
    const payload = { server: { name: "staple", version: STAPLE_VERSION }, update, workspace, views, features, labs };
    // The text is the whole answer for a host without MCP Apps, so it is prose, not JSON.
    const lines = [
      `staple ${STAPLE_VERSION}`,
      update.available ? `Update available: v${update.available.version} (${update.available.channel}). Only a person installs it.` : null,
      workspace === null
        ? "No workspace resolves for this server. Call init to create one, or pass ws."
        : `Workspace ${workspace.slug} (${workspace.prefix}): ${workspace.total} ticket${workspace.total === 1 ? "" : "s"}` +
          (workspace.total === 0
            ? "."
            : `: ${workspace.statuses
                .filter((status) => status.count > 0)
                .map((status) => `${status.count} ${status.label.toLowerCase()}`)
                .join(", ")}.`),
      features?.planning === false ? PLAN_KINDS_MISSING_MESSAGE : null,
      labs.length === 0
        ? null
        : `Labs: ${labs.map((lab) => `${lab.id} ${lab.paused ? "paused" : lab.effective ? "on" : "off"} (${lab.ws ?? "this computer"})`).join(", ")}. Only a person turns these on or off.`,
      `Views: ${views.map((view) => `${view.name} (${view.uri})`).join(", ")}.`,
    ];
    return { content: [{ type: "text" as const, text: lines.filter((line) => line !== null).join("\n") }], structuredContent: payload };
  },
);

server.registerTool(
  "show_ticket",
  {
    description:
      "Show one ticket to the person in the thread: status, kind, assignee, acceptance criteria with their marks, the gate and its owner, the current attempt, the branch pointer, estimate against time spent, and a link to it in the web UI. In a host with MCP Apps it renders as the ticket card, with the decision beside the criteria and the snapshot time as a Refresh button; its Approve and Request changes buttons (shown while a gate is pending) are the person's: the host asks them first and the decision is recorded under their name, not yours, marked as from the card. To decide a gate yourself, call approve_task or request_changes. Any other host gets the same facts as text. Display only. Call it once right after you claim a ticket with the CLI (staple checkout); do not follow checkout_task with it, since that claim already drew this card. Call it when work waits on the person (a ticket you hand on for review, a parent you gate), and when a person asks to see a ticket. Not for reading a ticket yourself: get_task has the full context.",
    inputSchema: {
      ref: refSchema,
      retracted: z.boolean().optional().describe("true: the card also lists the documents retracted on the ticket, each with a Restore button for the person"),
      ws: wsSchema,
    },
    outputSchema: { ticket: z.object(ticketCardShape) },
    annotations: { title: "Show ticket", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    _meta: viewToolMeta("ticket"),
  },
  ({ ref, retracted, ws }) => {
    try {
      const card = ticketCard(storeFor(ws), ref, undefined, undefined, { retracted });
      // The text is the whole answer for a host without MCP Apps, so it is prose, not JSON.
      return { content: [{ type: "text" as const, text: ticketCardText(card) }], structuredContent: { ticket: card } };
    } catch (error) {
      return fail(error);
    }
  },
);

/** One entry of a progress timeline. */
const progressEntryShape = z.object({
  kind: z.enum(["started", "milestone", "paused", "resumed", "interrupted", "ended", "comment"]),
  at: z.string(),
  actor: z.string().nullable(),
  text: z.string().describe("A milestone's label, a comment's first line, or what happened"),
  detail: z.string().nullable().describe("What a milestone points at: a comment's first line, or document <key> r<n>"),
});

const progressShape = {
  workspace: z.string().describe("The workspace slug: the web UI's ws parameter"),
  identifier: z.string(),
  title: z.string(),
  status: z.object({ id: z.string(), label: z.string(), category: z.string() }),
  assignee: z.string().nullable(),
  attempt: z
    .object({
      id: z.string(),
      ordinal: z.number().int(),
      agent: z.string(),
      state: z.string(),
      current: z.boolean().describe("False when this is the newest ended attempt and none is open"),
      startedAt: z.string(),
      endedAt: z.string().nullable(),
      outcome: z.string().nullable(),
      endReason: z.string().nullable(),
    })
    .nullable(),
  timeline: z
    .array(progressEntryShape)
    .describe("The attempt's milestones, other transitions and the comments posted while it ran, oldest first; the newest 20"),
  earlier: z.number().int().describe("How many older timeline entries were left out"),
  latestMilestone: progressEntryShape
    .nullable()
    .describe("The newest milestone, even when later entries pushed it out of timeline; null before the first"),
  milestoneCount: z.number().int(),
  timing: z.object({ estimatedSeconds: z.number().nullable(), elapsedSeconds: z.number().nullable() }),
  lastActivityAt: z.string().nullable(),
  live: z.boolean().describe("True while an attempt is open (running or paused)"),
  asOf: z.string(),
  url: z.string().nullable().describe("The web UI deep link on the preferred destination, as on show_ticket; null when STAPLE_UI_URL=off or the reader chooses"),
  destinations: openDestinationsShape,
};
type _ProgressShapeMatchesInterface = Expect<Equals<z.infer<z.ZodObject<typeof progressShape>>, TicketProgress>>;

server.registerTool(
  "show_progress",
  {
    description:
      "Show a person, in the thread, how one ticket's current attempt is going: status, the attempt and its agent, a timeline of the milestones recorded with record_attempt_event (and the comments posted while it runs), estimate against time spent, and the last activity. In a host with MCP Apps it renders as the progress card, which leads with the newest milestone and shows the progress as of this call; its snapshot time is the Refresh button, which reads it again when the person clicks it. Any other host gets the status and the milestones as text. Display only. Call it after you record a milestone, unless you already showed this ticket's progress since the person last wrote (they can refresh that view), and when a person asks how a ticket is going or wants to watch it. Do not call it in a loop to keep a view current.",
    inputSchema: { ref: refSchema, ws: wsSchema },
    outputSchema: { progress: z.object(progressShape) },
    annotations: { title: "Show progress", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    _meta: viewToolMeta("progress"),
  },
  ({ ref, ws }) => {
    try {
      const progress = ticketProgress(storeFor(ws), ref);
      // The text is the whole answer for a host without MCP Apps, so it is prose, not JSON.
      return { content: [{ type: "text" as const, text: progressText(progress) }], structuredContent: { progress } };
    } catch (error) {
      return fail(error);
    }
  },
);

const attentionRowShape = {
  triage: z.record(z.unknown()).optional(),
  meta: z.record(z.unknown()).optional(),
  key: z.string().describe("Stable row key: <workspace>/<kind>/<id>"),
  workspace: z.string(),
  kind: z.enum(ATTENTION_KINDS.map((spec) => spec.kind) as [string, ...string[]]),
  label: z.string().describe("The kind's heading, as every surface prints it"),
  ref: z.string().nullable().describe("The ticket the row is about; null for a run over the whole queue"),
  runId: z.string().nullable(),
  conflictId: z.string().nullable(),
  conflict: z
    .object({ entity: z.string(), field: z.string(), localValue: z.unknown(), remoteValue: z.unknown() })
    .nullable()
    .describe("A sync conflict's field and both devices' values; null on every other row"),
  title: z.string(),
  detail: z.string().describe("Why it waits, in one line"),
  since: z.string().describe("When it started waiting"),
  ageSeconds: z.number(),
  action: z.object({
    verb: z.enum(["decide", "review", "open", "unblock", "inspect", "resolve", "assess", "view_run"]),
    label: z.string(),
    command: z.string().describe("The CLI command that acts on it"),
  }),
  dismissible: z.boolean(),
  group: z.string().optional(),
  children: z.array(z.object({
    workspace: z.string().nullable(),
    issueId: z.string(),
    identifier: z.string(),
    title: z.string().nullable(),
    status: z.string().nullable(),
    category: z.string().nullable(),
    matchSummary: z.string().optional(),
    narrowed: z.object({ matched: z.number(), total: z.number(), spared: z.boolean(), watches: z.array(z.string()) }).optional(),
    fromRevision: z.string().nullable(),
    toRevision: z.string().nullable(),
    pillState: z.enum(["current", "behind", "may_be_behind", "not_tracked_here", "unknown"]),
    verifiedAt: z.string().nullable(),
    isDone: z.boolean(),
    claimedBy: z.string().nullable().optional(),
  })).optional(),
  stage: z.object({
    name: z.string(), flow: z.string(), version: z.number(), owner: z.string(), asked: z.string().nullable(), note: z.string().nullable(),
    round: z.number(), cap: z.number().nullable(), atCap: z.boolean(), stateVersion: z.number(),
    gates: z.array(z.object({ gate: z.string(), label: z.string(), state: z.string(), message: z.string() })),
    pullRequests: z.array(z.record(z.unknown())), openFindings: z.number(),
    decisions: z.array(z.object({ outcome: z.string(), label: z.string(), back: z.boolean(), approves: z.literal(true).optional() })),
  }).optional().describe("On stage_reached: the stage of its flow a ticket waits at, and what a person can record there. Never an agent's to record"),
  proposal: z.object({
    flowId: z.string(), flow: z.string(), proposalId: z.string(), by: z.string(), note: z.string().nullable(), stale: z.boolean(), summary: z.string(), changes: z.array(z.string()),
  }).optional().describe("On flow_proposal: the version of a flow an agent proposed and what it changes. A person publishes or dismisses it"),
};

server.registerTool(
  "attention",
  {
    description:
      "The work waiting on a PERSON, as rows: tickets that reached a person's stage of their flow, pending gates, versions of a flow an agent proposed, resubmitted gates, blockers whose unblock owner is a person, tickets in review, pull requests with failing checks, open tickets whose pull request merged, tickets made ready because their cross-workspace blockers closed, stopped autopilot runs, live autopilot runs whose driver process on this machine stopped, claims silent past queue.silentClaimMinutes, urgent and stale detached findings, completed runs with open parked findings, and sync conflicts. Each row names its workspace, how long it has waited and one action. A person's stage, gates and person-owned blockers first; within a kind the longest waiting first. The same rows as `staple attention` and the web view's Attention page. A ready ticket is never on it because it is in the pickup queue (that is inbox/list_queue). A silent claim is shown, never something to steal from here. Call it when a person asks what is waiting on them; it is not where an agent picks work.",
    inputSchema: {
      hub: z.boolean().optional().describe("Every workspace this machine's hub knows, instead of one"),
      ws: wsSchema,
    },
    outputSchema: {
      rows: z.array(z.object(attentionRowShape)),
      workspaces: z.array(z.string()),
      failed: z.array(z.object({ workspace: z.string(), message: z.string() })),
      now: z.string(),
    },
    annotations: { title: "Attention: waiting on a person", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  async ({ hub, ws }) => {
    try {
      if (hub && ws) throw new StapleError("validation", "hub reads every workspace; it does not combine with ws.");
      const { primeStanding } = await import("./core/coordination/standing.js");
      let list;
      if (hub) {
        const opened: WorkspaceStore[] = [];
        const sources = hubAttentionSources((slug) => {
          const s = storeFor(slug);
          opened.push(s);
          return s;
        }, sharedHub());
        await primeStanding(opened);
        list = attentionList(sources);
      } else {
        const store = storeFor(ws);
        await primeStanding([store]);
        list = scopedAttention(store, storeFor, sharedHubSafe() ?? undefined);
      }
      return { content: [{ type: "text" as const, text: attentionText(list) }], structuredContent: { ...list } };
    } catch (error) {
      return fail(error);
    }
  },
);

server.registerTool(
  "dismiss_attention",
  {
    description:
      "Take a dismissible row off the attention list without acting on it, recording an `attention_dismissed` event. Dismiss urgent and stale follow-ups, unblocked tickets and run notices by exact row key. gates, reviews, blockers, pull request rows, silent claims, incoming external issues and sync conflicts are refused with validation because they leave the list when someone acts on them. Same payload as `staple attention dismiss --json`.",
    inputSchema: {
      target: z.string().describe("The ticket ref, run id, or row key from `attention`"),
      actor: actorSchema,
      ws: wsSchema,
    },
    outputSchema: {
      dismissed: z.object(attentionRowShape),
    },
    annotations: {
      title: "Dismiss attention item",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  ({ target, actor, ws }) =>
    run(() => {
      if (!target.trim()) {
        throw new StapleError("validation", "dismiss_attention needs a ticket ref, a run id, or a row key.");
      }
      return { dismissed: dismissAttention(storeFor(ws), target, requireActor(actor), { home: stapleHome() }) };
    }),
);

const catchupEntryShape = {
  ref: z.string(),
  title: z.string(),
  kind: z.string(),
  status: z.string(),
  statusCategory: z.enum(STATUS_CATEGORIES).nullable(),
  parent: z.string().nullable(),
  updatedAt: z.string(),
  ageSeconds: z.number(),
  claim: z
    .object({
      heldBy: z.string(),
      heldSeconds: z.number(),
      idleSeconds: z.number(),
      lastActivityAt: z.string(),
      silent: z.boolean(),
    })
    .nullable(),
  worklog: z.object({
    revision: z.number().nullable(),
    writtenAt: z.string().nullable(),
    author: z.string().nullable(),
    standing: z.enum(["missing", "incomplete", "behind", "current"]).nullable(),
    filesTouched: z.array(z.string()),
  }),
  hasPlan: z.boolean(),
  blockedBy: z.array(z.string()),
  blocks: z.array(z.string()),
  branch: z
    .object({
      name: z.string(),
      base: z.string().nullable(),
      source: z.enum(["field", "comment"]),
      setBy: z.string().nullable(),
      setAt: z.string().nullable(),
    })
    .nullable(),
  git: z
    .object({
      defaultBranch: z.string(),
      baseFound: z.boolean(),
      branchExists: z.boolean(),
      behindBase: z.number().nullable(),
      aheadOfDefault: z.number().nullable(),
      behindDefault: z.number().nullable(),
      overlappingFiles: z.array(z.string()),
    })
    .nullable(),
  pullRequests: z.array(
    z.object({
      key: z.string(),
      url: z.string(),
      state: z.string().nullable(),
      title: z.string().nullable(),
      checks: z.object({ state: z.string(), failing: z.array(z.string()) }).nullable(),
      fetchedAt: z.string().nullable(),
    }),
  ),
  signals: z.array(
    z.object({
      code: z.enum(CATCHUP_SIGNAL_CODES),
      severity: z.enum(["high", "medium", "info"]),
      summary: z.string(),
    }),
  ),
  posture: z.enum(CATCHUP_POSTURES),
};

server.registerTool(
  "catch_up",
  {
    description:
      "Read-only catch-up briefing for stale, drifted, or paused work: one ticket, an epic/parent with its open descendants, or the whole workspace. Reports linked pull-request state (merged, closed without merging, failing checks), local zero-network git drift against the default branch, overlapping files between the default branch and the ticket's worklog or branch, silent claims, worklog standing, unresolved blockers, open dependents (`blocks`, the blast radius before dropping a ticket), signals, and triage posture (`likely_done`, `review_drop`, `needs_reconcile`, `resume`, `fresh`). Never mutates tickets, git, or external providers. Same payload as `staple catchup --json`.",
    inputSchema: {
      ref: z
        .string()
        .optional()
        .describe("Ticket or parent/epic ref to brief (omit to scan the workspace for open tickets with catch-up signals)"),
      all: z.boolean().optional().describe("In workspace mode, include open tickets with no signals (`fresh`) too"),
      behind: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Minimum commits behind the default branch to flag `branch_drifted` (default 5)"),
      ws: wsSchema,
    },
    outputSchema: {
      workspace: z.string(),
      scope: z.union([
        z.object({ kind: z.literal("workspace") }),
        z.object({ kind: z.literal("issue"), ref: z.string(), title: z.string() }),
      ]),
      asOf: z.string(),
      behindThreshold: z.number(),
      defaultBranch: z.string().nullable(),
      counts: z.object({
        total: z.number(),
        likely_done: z.number(),
        review_drop: z.number(),
        needs_reconcile: z.number(),
        resume: z.number(),
        fresh: z.number(),
      }),
      entries: z.array(z.object(catchupEntryShape)),
    },
    annotations: {
      title: "Catch up on stale or drifted work",
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  ({ ref, all, behind, ws }) => {
    try {
      const report = catchupReport(storeFor(ws), {
        ...(ref !== undefined ? { ref } : {}),
        ...(all !== undefined ? { all } : {}),
        ...(behind !== undefined ? { behindThreshold: behind } : {}),
      });
      return { content: [{ type: "text" as const, text: catchupText(report) }], structuredContent: { ...report } };
    } catch (error) {
      return fail(error);
    }
  },
);

server.registerTool(
  "show_queue",
  {
    description:
      "Use scope follow-ups for detached findings ordered by priority, proximity and age. Show a person the pickup queue in the thread, in lanes: Ready in pickup order (the first is what next_task answers), Gated with the gate's owner, and In progress with who holds each ticket and how its attempt is going; blocked work is counted. Under queue.policy strict it shows the one row checkout_task accepts now. In a host with MCP Apps it renders as the queue card, which leads with the next ticket (under strict, the row checkout_task accepts, even when the scope hides it) and the gates waiting on a person, folds In progress and Blocked away, and has the snapshot time as its Refresh button: Take on a ready row posts \"Work <REF>\" into the thread as the person's message (the host asks them first), and Approve on a gated row is the person's: the host asks them first and the approval is recorded under their name, marked as from the queue. Any other host gets the lanes as text. Display only: call it when a person asks what is in the queue or what to work on next; to pick work for yourself call next_task. For everything waiting on a person in the workspace, call attention.",
    inputSchema: {
      scope: z
        .string()
        .optional()
        .describe("Use follow-ups for detached findings, or limit the lanes to one container: an epic, a milestone, or any issue with children (identifier, bare number, or uuid)"),
      ws: wsSchema,
    },
    outputSchema: { queue: z.object(queueLanesShape) },
    annotations: { title: "Show queue", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    _meta: viewToolMeta("queue"),
  },
  ({ scope, ws }) => {
    try {
      const lanes = queueLanes(storeFor(ws), { scope });
      // The text is the whole answer for a host without MCP Apps, so it is prose, not JSON.
      return { content: [{ type: "text" as const, text: queueText(lanes) }], structuredContent: { queue: lanes } };
    } catch (error) {
      return fail(error);
    }
  },
);

/**
 * What a conversation follows (`mcp-threads.ts`): a person or agent follows existing work, stops
 * following it, and resumes or opens the list. Machine-local: these never write the workspace.
 */
server.registerTool(
  "follow_items",
  {
    description:
      "Follow existing work in this conversation: tickets, epics, milestones, ideas (by idea number) and pull requests linked to a record here (by URL). Pass thread with the host's conversation identifier (binding) or a selection key (collection); without thread the items are saved as a new selection and its key comes back for you to carry as thread.collection. Following an item already followed changes nothing. A reference that names nothing comes back in missing and adds nothing. Use it after work you did outside this server (the CLI, the web UI) that this conversation should follow; create_task, capture_idea, create_milestone and checkout_task follow their item themselves when they carry thread. Changes no ticket, gate or queue order.",
    inputSchema: { thread: threadInputSchema.optional(), refs: threadRefsSchema, ws: wsSchema },
    outputSchema: followOutputShape,
    annotations: { title: "Follow items", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  ({ thread, refs, ws }) => run(() => followItems(storeFor(ws), thread, refs, sharedHubDb())),
);

server.registerTool(
  "unfollow_items",
  {
    description:
      "Stop following items in one conversation's selection: refs removes those, all: true clears the selection and keeps its key. Only the selection changes: the tickets, their gates, the queue order and every other conversation's selection stay as they are. Removing an item that is not followed changes nothing.",
    inputSchema: {
      thread: threadInputSchema,
      refs: threadRefsSchema.optional(),
      all: z.boolean().optional().describe("Clear the whole selection instead of naming refs"),
      ws: wsSchema,
    },
    outputSchema: unfollowOutputShape,
    annotations: { title: "Unfollow items", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ thread, refs, all, ws }) => run(() => unfollowItems(storeFor(ws), thread, refs, all === true, sharedHubDb())),
);

server.registerTool(
  "list_thread",
  {
    description:
      "What this conversation follows, one page at a time: each item's identifier, title, kind and status (a pull request's key, URL and ticket), and how it was added. Pass thread (binding or collection) to resume a saved selection, or refs to open a one-off list for a host with no conversation identifier; a one-off list is not saved and has no read history until follow_items saves it. A read: a binding nothing was followed under yet answers an empty list. An item whose record has gone stays listed with available: false.",
    inputSchema: {
      thread: threadInputSchema.optional(),
      refs: threadRefsSchema.optional(),
      after: z.number().int().nonnegative().optional().describe("The next of an earlier page"),
      limit: z.number().int().positive().optional().describe("Page size, default 50, at most 200"),
      ws: wsSchema,
    },
    outputSchema: threadListOutputShape,
    annotations: { title: "List thread", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ thread, refs, after, limit, ws }) => run(() => listThread(storeFor(ws), { thread, refs, after, limit }, sharedHubDb())),
);

registerBudgetTools(server, { run });
registerTelemetryReadTools(server, { run, storeFor, wsSchema, refSchema });
registerThreadSnapshotTools(server, { storeFor, sharedHubDb, wsSchema, fail, destinationsShape: openDestinationsShape });
registerPlanViewActions(server, { storeFor, wsSchema, refSchema, run, runTracked });
registerFlowTools(server, { storeFor, requireActor, run, wsSchema, actorSchema });

registerPluginTools(server, { storeFor, requireActor, runAsync, wsSchema, actorSchema });

const transport = new StdioServerTransport();
toolsListCache.attachStdioTransport(transport);
await server.connect(transport);
/**
 * S10: startup and the long-running-session tick, after the transport is up.
 *
 * After `connect`, not before, so that a server which failed to attach to stdio
 * has not started a session. Both are silent on a machine that has not consented
 * — `startup` returns after one `existsSync` on a fresh install — and the
 * interval is `unref`'d, so it can never be the reason this process outlives the
 * client that spawned it.
 */
autoSync.startup();
autoSync.startSession();
const workspaceSource = process.env.STAPLE_DB
  ? `STAPLE_DB ${process.env.STAPLE_DB}`
  : process.env.STAPLE_WS
    ? `STAPLE_WS ${process.env.STAPLE_WS}`
    : `walking up from ${process.cwd()}`;
// Identity, like the workspace, is resolved per call — this only reports the default.
const agentSource = process.env.STAPLE_AGENT?.trim()
  ? `default agent "${process.env.STAPLE_AGENT.trim()}"`
  : "no STAPLE_AGENT — every write must pass actor";
console.error(
  `staple mcp ready — ${agentSource}, workspace resolved per call (${workspaceSource}); pass ws to target another, or call init if there is none`,
);
