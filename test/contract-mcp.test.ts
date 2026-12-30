/**
 * H10 — MCP contract goldens.
 *
 * Pins, for a real staple MCP server over stdio:
 *  - the exact tool inventory (names, annotations, which tools declare an
 *    outputSchema), so adding or removing a tool is a deliberate diff;
 *  - the full JSON shape of structuredContent for a successful call to EVERY
 *    one of the 20 tools, plus the invariant that the text block parses to the
 *    same payload;
 *  - the error envelope for every StapleError class the surface can produce,
 *    checked against the ONE canonical table in fixtures/error-contract.ts.
 *
 * Determinism: one scratch STAPLE_HOME per run, workspaces created through the
 * `init` TOOL (never initWorkspace()), a server cwd that contains no workspace
 * so resolution must go through `ws`, and a fresh hub so the minted prefixes
 * (CON, then CONA) and issue numbers (CON-3..CON-6) are fixed.
 *
 * Cost: two server spawns (one with STAPLE_AGENT, one without for the
 * missing-actor projection) and ONE scripted pass whose results every test then
 * asserts against — no test depends on another test having run.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CONTRACT_AGENT,
  CURSOR,
  ISO,
  ISO_RE,
  PATH,
  SECONDS,
  UUID,
  UUID_RE,
  asStructured,
  claimGolden,
  openAttemptsGolden,
  noOrchestrationGolden,
  timingGolden,
  parentBucketsGolden,
  commentGolden,
  decodeCursorForAssertion,
  issueGolden,
  mcpEnvelope,
  mcpErrorProse,
  normalize,
  startMcpClient,
  toolPayload,
  type McpHarness,
  type ToolCallResult,
} from "./fixtures/contract-support.js";
import { ERROR_CONTRACT, tripleOf } from "./fixtures/error-contract.js";

const WS = "contract";
const OTHER_AGENT = "other-agent";

let home: string;
let emptyDir: string;
let harness: McpHarness;
let anon: McpHarness;
let tempRoots: string[];
const rec = new Map<string, ToolCallResult>();
/** The cursor list_tasks handed back on page 1 — replayed verbatim, never parsed. */
let page1Cursor: string;
/** The last event init's planning setup journaled; the fixture's own events follow it. */
let setupSeq: number;

function norm(value: unknown): unknown {
  return normalize(value, tempRoots);
}

function got(label: string): ToolCallResult {
  const result = rec.get(label);
  if (!result) throw new Error(`no recorded call "${label}"`);
  return result;
}

/**
 * The two assertions every tool owes its callers: structuredContent matches the
 * golden exactly, and the text block carries the same payload (arrays wrap to
 * {items}, mirroring mcp.ts structured()).
 */
/** The worklog reminder CON-3's holder gets on its writes until it checkpoints. */
const missingWorklog = {
  state: "missing",
  tenureSince: ISO,
  revision: null,
  writtenAt: null,
  author: null,
  action:
    'CON-3 has no worklog yet. Write a current worklog with Done, Next, and Files touched sections, each with content (say "none" when appropriate): staple checkpoint CON-3 --done "..." --next "..." --files "..." --json (or staple doc CON-3 worklog --put <file>). Update it at every milestone and before handoff; comments alone are not a checkpoint.',
};

function assertGolden(label: string, expected: Record<string, unknown>): void {
  const result = got(label);
  expect(result.isError, `${label} unexpectedly failed: ${JSON.stringify(result.content)}`).toBeFalsy();
  expect(norm(result.structuredContent), `${label} structuredContent`).toEqual(expected);
  expect(norm(asStructured(toolPayload(result))), `${label} text block`).toEqual(expected);
}

/**
 * The attempt a claim tool returns beside its unchanged issue payload
 * (`design/execution-telemetry.md`, "Surfaces"): as it reads, every derived field included.
 */
function attemptGolden(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: UUID,
    issueId: UUID,
    identifier: "CON-3",
    agent: CONTRACT_AGENT,
    role: "worker",
    ordinal: 1,
    state: "running",
    storedState: "running",
    outcome: null,
    endReason: null,
    endDetection: null,
    endedBy: null,
    openedBy: "checkout",
    resumesAttemptId: null,
    startedAt: ISO,
    endedAt: null,
    endedAtSource: null,
    deviceId: null,
    claim: { scope: "local", fencingToken: null },
    harness: null,
    providerBinding: null,
    estimateAtStart: { estimatedSeconds: null, source: "none" },
    idempotencyKey: null,
    provenance: "recorded",
    lastActivityAt: ISO,
    activeSeconds: SECONDS,
    pausedSeconds: 0,
    countedThrough: ISO,
    idleSeconds: SECONDS,
    contested: false,
    chain: [UUID],
    missing: { harness: "not_supplied", providerBinding: "not_supplied" },
    // Claimed and read within the same few milliseconds: under the floor.
    effortSeconds: SECONDS,
    quality: { state: "timing-floor", reasons: ["timing_floor"] },
    ...over,
  };
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-contract-mcp-home-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-contract-mcp-cwd-"));
  tempRoots = [home, emptyDir];

  harness = await startMcpClient({ home, cwd: emptyDir, agent: CONTRACT_AGENT });
  anon = await startMcpClient({ home, cwd: emptyDir });

  const call = async (label: string, name: string, args: Record<string, unknown>) => {
    rec.set(label, await harness.call(name, args));
  };

  // --- workspaces (via the init TOOL, per the ticket) ---
  await call("init", "init", { global: true, slug: "contract" });
  await call("init_two", "init", { global: true, slug: "contract-two" });
  // Init's planning setup (the idea and milestone kinds, the horizons Now and Next) journals
  // the first events; events_since below starts after them, at the fixture's own creates.
  const setupEvents = toolPayload(await harness.call("events_since", { since: 0, limit: 100, ws: WS })) as Array<{ seq: number }>;
  setupSeq = setupEvents.at(-1)!.seq;

  // --- fixture tree: CON-3 root, CON-4 idempotent, CON-5 blocker, CON-6 child ---
  await call("create", "create_task", {
    title: "Contract root task",
    description: "Root of the contract fixture tree",
    priority: "high",
    labels: ["contract", "golden"],
    acceptance_criteria: ["shape is pinned"],
    ws: WS,
  });
  await call("create_idem", "create_task", {
    title: "Contract idempotent",
    idempotency_key: "idem-1",
    ws: WS,
  });
  await call("create_replay", "create_task", {
    title: "Contract idempotent",
    idempotency_key: "idem-1",
    ws: WS,
  });
  await call("create_blocker", "create_task", { title: "Contract blocker", ws: WS });
  await call("create_child", "create_task", { title: "Contract child", parent: "CON-3", ws: WS });
  await call("create_remote", "create_task", { title: "Remote dependency", ws: "contract-two" });

  await call("set_blocked_by", "set_blocked_by", { ref: "CON-6", blockers: ["CON-5"], ws: WS });
  await call("checkout", "checkout_task", { ref: "CON-3", ws: WS });
  // Linked after the checkout: a cross-repository blocker refuses a fresh one.
  await call("cross_link", "cross_link", {
    blocker_identifier: "CONA-3",
    blocked_identifier: "CON-3",
  });
  await call("add_comment", "add_comment", {
    ref: "CON-3",
    body: "contract comment",
    idempotency_key: "c-1",
    ws: WS,
  });
  await call("add_comment_replay", "add_comment", {
    ref: "CON-3",
    body: "contract comment",
    idempotency_key: "c-1",
    ws: WS,
  });
  await call("list_comments", "list_comments", { ref: "CON-3", ws: WS });
  await call("put_document", "put_document", {
    ref: "CON-3",
    key: "plan",
    body: "# plan v1\n",
    title: "Plan",
    ws: WS,
  });
  await call("get_document", "get_document", { ref: "CON-3", key: "plan", ws: WS });

  // Read views, captured while CON-3 is held so the claim fields are non-null.
  await call("get_task", "get_task", { ref: "CON-3", include_documents: true, ws: WS });
  await call("compare_plans", "compare_plans", { refs: ["CON-3", "CON-6"], ws: WS });
  // Over the fixture's own tasks, so the two pages hold all four and the second ends the
  // list: the default horizons Now and Next are milestone-kind rows of the same list.
  await call("list_tasks", "list_tasks", { ws: WS, limit: 2, kind: ["task"] });
  page1Cursor = (toolPayload(got("list_tasks")) as { nextCursor: string }).nextCursor;
  await call("list_tasks_p2", "list_tasks", { ws: WS, limit: 2, kind: ["task"], cursor: page1Cursor });
  await call("inbox", "inbox", { ws: WS, limit: 2 });
  await call("events_since", "events_since", { since: setupSeq, limit: 4, ws: WS });
  await call("hub_overview", "hub_overview", { ref: "CON-3", events_limit: 5 });

  // Conflicts must be observed while CON-3 is still held.
  await call("err_conflict_held", "checkout_task", { ref: "CON-3", actor: OTHER_AGENT, ws: WS });
  await call("err_conflict_blocked", "checkout_task", { ref: "CON-6", actor: OTHER_AGENT, ws: WS });

  await call("update_task", "update_task", {
    ref: "CON-3",
    priority: "low",
    comment: "via update",
    ws: WS,
  });
  // The holder hands CON-3 back with a worklog: release_task refuses a holder without one.
  await call("checkpoint_before_release", "checkpoint", { ref: "CON-3", done: "Pinned shapes.", next: "none", filesTouched: "none", ws: WS });
  await call("release_task", "release_task", { ref: "CON-3", ws: WS });

  await call("err_revision", "put_document", {
    ref: "CON-3",
    key: "plan",
    body: "x",
    base_revision: 99,
    ws: WS,
  });
  await call("err_duplicate", "create_task", { title: "Contract root task", ws: WS });
  await call("err_not_found", "get_task", { ref: "CON-999", ws: WS });
  await call("err_cursor", "list_tasks", { ws: WS, limit: 2, cursor: page1Cursor, q: "different" });

  // A server with no STAPLE_AGENT: an unattributable write is refused (H8).
  rec.set(
    "err_missing_actor",
    await anon.call("create_task", { title: "No actor here", ws: WS }),
  );

  /**
   * The vocabulary tools (STA-140) run LAST, and that placement is the point:
   * `update_statuses` changes the order every list above is sorted by, so
   * capturing it earlier would make the other goldens depend on when it ran.
   */
  await call("list_statuses", "list_statuses", { ws: WS });
  await call("list_kinds", "list_kinds", { ws: WS });
  await call("update_statuses", "update_statuses", {
    // `needs_qa`, not `awaiting_approval`: the gated row is SEEDED since the
    // approval-gates merge, so adding it would capture a duplicate-id refusal
    // instead of an add. A `review` status is also one `update_task` may write,
    // which the gated category deliberately is not.
    ops: [{ op: "add", id: "needs_qa", category: "review", after: "in_review" }],
    ws: WS,
  });
  await call("update_kinds", "update_kinds", {
    ops: [
      // Not milestone: init adds it with the planning setup, so its add is a duplicate.
      { op: "add", id: "research" },
      { op: "rename", id: "research", label: "Research" },
    ],
    ws: WS,
  });
  // R6d (STA-179): the registered settings — a default read, then the write that
  // moves the source from default to workspace, captured in that order.
  await call("get_setting", "get_setting", { key: "queue.policy", ws: WS });
  await call("set_setting", "set_setting", { key: "queue.policy", value: "strict", ws: WS });

  /**
   * The explicit estimate write, last and on CON-4 (backlog, unclaimed) so no golden
   * above reads an estimate it wrote. A set, the identical repeat, the clear, and the
   * store's refusal of zero.
   */
  await call("set_estimate", "set_estimate", { ref: "CON-4", estimate_seconds: 7200, ws: WS });
  await call("set_estimate_repeat", "set_estimate", { ref: "CON-4", estimate_seconds: 7200, ws: WS });
  await call("set_estimate_clear", "set_estimate", { ref: "CON-4", estimate_seconds: null, ws: WS });
  await call("err_estimate_zero", "set_estimate", { ref: "CON-4", estimate_seconds: 0, ws: WS });
}, 60_000);

afterAll(async () => {
  await harness?.close();
  await anon?.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(emptyDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- inventory

describe("tool inventory", () => {
  /**
   * ONE golden for the whole surface. Adding, removing, renaming, or
   * re-annotating a tool changes this object, which is exactly the review
   * moment this ticket is buying. Read-only tools deliberately omit
   * destructiveHint (the MCP spec only defines it when readOnlyHint is false).
   */
  // STA-75: the title said 45 while the array below held 46 and `src/mcp.ts`
  // registered 46 — the count in the title was simply never updated when the
  // conflict pair landed, so it asserted nothing and quietly disagreed with
  // `characterize-mcp-startup` and `package-tarball`, which both pin 46. The
  // array was always right; only the sentence was stale. Corrected, not moved:
  // this ticket adds no tool.
  // Budget ingestion added record_budget_sample: 46 -> 47. Execution attempts added
  // record_attempt_event: 47 -> 48. The telemetry reads added list_attempts,
  // get_attempt, get_budget and list_budget_samples: 48 -> 52. The explicit estimate
  // write added set_estimate: 52 -> 53. The certified plan read added compare_plans: 53 -> 54.
  // The timing quality read added timing_quality: 54 -> 55. The calibration read added
  // calibration_cohorts: 55 -> 56. The forecast read added forecast: 56 -> 57. Removing
  // wrong budget readings added forget_budget_samples: 57 -> 58. Autopilot runs added
  // start_run, run_status and stop_run: 58 -> 61. The run's driver loop added pause_run,
  // resume_run and continue_run: 61 -> 64. Milestone goal mode added
  // mark_milestone_criterion: 64 -> 65. Typed files added list_files, attach_file,
  // export_file and remove_file: 65 -> 69. The MCP Apps about view added show_about: 69 -> 70.
  // The ticket card added show_ticket: 70 -> 71. The progress view added show_progress: 71 -> 72.
  // The queue view added show_queue: 72 -> 73. A person's click in a view added the app-only
  // approve_gate_from_view and request_changes_from_view: 73 -> 75. The ticket branch added
  // set_branch: 88 -> 89. The one-call handoff added checkpoint: 89 -> 90. Creating an idea from a
  // file added import_idea: 91 -> 92. Following work in a conversation added follow_items,
  // unfollow_items and list_thread: 92 -> 95. What changed since the last read added
  // thread_snapshot and mark_thread_read: 95 -> 97. The In this thread card added show_thread: 97 -> 98. Planning from the card added the app-only
  // capture_idea_from_view, ask_question_from_view and answer_question_from_view: 98 -> 101.
  // A person's comment and edit from the In this thread card added the app-only comment_from_view
  // and edit_from_view: 101 -> 103.
  // Open in Staple's Remember on this machine added the app-only set_open_destination_from_view: 103 -> 104.
  // CLI/MCP parity added list_document_revisions, check_guide, list_settings, dismiss_attention and list_acp_usage: 104 -> 109.
  // STA-780 added the read-only catch_up briefing tool: 109 -> 110.
  // Marking any ticket's criterion added mark_criterion: 119 -> 120.
  // Taking back a mistaken comment added retract_comment and the app-only restore_comment: 120 -> 122.
  // Voiding a mistake added void_issue and the app-only void_from_view and restore_from_view: 122 -> 125.
  // Taking a document back added revert_document, retract_document and the app-only restore_document: 125 -> 128.
  // Agent flows added flow_read and flow_write: 128 -> 130.
  // Reviews, checks and findings added record_flow_evidence: 130 -> 131.
  // Recording what came of a stage added record_flow_outcome: 131 -> 132.
  // Undoing a scaffold added unscaffold_idea and the app-only unscaffold_from_view: 132 -> 134.
  // Taking an actor's work back added retract_actor and the app-only retract_actor_from_view: 134 -> 136.
  it("exposes exactly these 147 tools with these annotations and output schemas", async () => {
    const tools = await harness.listTools();
    const inventory = tools.map((t) => ({
      name: t.name,
      annotations: t.annotations,
      hasOutputSchema: Boolean(t.outputSchema),
    }));
    expect(inventory).toEqual([
      { name: "integration_read", annotations: { title: "Read integrations", readOnlyHint: true, idempotentHint: true, openWorldHint: true }, hasOutputSchema: true },
      { name: "integration_write", annotations: { title: "Update external links", readOnlyHint: false, destructiveHint: false, openWorldHint: true }, hasOutputSchema: true },
      { name: "configure_integration", annotations: { title: "Configure integration", readOnlyHint: false, destructiveHint: false, openWorldHint: false }, hasOutputSchema: true },
      {
        name: "inbox",
        annotations: { title: "Inbox: ready work", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "list_tasks",
        annotations: { title: "List tasks", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "get_task",
        annotations: { title: "Get task context", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "explain_blockers",
        annotations: { title: "Explain blockers", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      // The certified plan of named issues: labor, coverage, critical path. A read.
      {
        name: "compare_plans",
        annotations: { title: "Compare plans", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      // One quality state per timing record and cohort coverage. A read.
      {
        name: "timing_quality",
        annotations: { title: "Timing quality", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      // Calibration cohorts over trusted samples. A read.
      {
        name: "calibration_cohorts",
        annotations: { title: "Calibration cohorts", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      // Completion and budget forecasts, side by side. A read.
      {
        name: "forecast",
        annotations: { title: "Forecast", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "create_task",
        annotations: {
          title: "Create task",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "verify_source",
        annotations: { title: "Verify source", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: false,
      },
      { name: "source_change", annotations: { title: "See what changed", readOnlyHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "answer_source", annotations: { title: "Answer source review", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "check_flow_gate", annotations: { title: "Check flow gate", readOnlyHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "record_flow_evidence", annotations: { title: "Record flow evidence", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }, hasOutputSchema: false },
      { name: "record_flow_outcome", annotations: { title: "Record flow outcome", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }, hasOutputSchema: false },
      { name: "reconcile_reviews", annotations: { title: "Reconcile source reviews", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      {
        name: "update_task",
        annotations: {
          title: "Update task",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      /**
       * The explicit estimate write. Idempotent by value: the identical repeat is a
       * no-op answering changed: false. Not destructive, like update_task, which can
       * clear an estimate too.
       */
      {
        name: "set_estimate",
        annotations: {
          title: "Set estimate",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      /** The ticket branch: an absolute set like set_estimate, idempotent by value. */
      {
        name: "set_branch",
        annotations: { title: "Set branch", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      /** The handoff: a new worklog revision on every call, so not idempotent. */
      {
        name: "checkpoint",
        annotations: { title: "Checkpoint", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * C1 moved BOTH claim tools to destructiveHint: true. With
       * steal_if_idle_seconds / if_idle_seconds they can revoke a claim that is
       * not the caller's, and MCP's destructiveHint is "may perform destructive
       * updates" vs "only additive updates". Annotations are static per tool, so
       * each must describe its worst case — here, a takeover. Clients that gate
       * destructive tools behind confirmation will now confirm a steal, which is
       * the intended posture for a human-initiated action.
       *
       * checkout_task keeps idempotentHint: true, and it is still true: repeating
       * the identical steal finds the caller already holding the issue and
       * returns via the crash-recovery re-claim branch — no second event, no
       * additional effect. Destructive-but-idempotent is an ordinary pairing.
       */
      {
        name: "checkout_task",
        annotations: {
          title: "Claim task",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "release_task",
        annotations: {
          title: "Release task",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      /**
       * Execution attempts: a report on the attempt the caller holds. Never destructive —
       * it opens and clears no claim — and not idempotent: a second milestone is a
       * second transition.
       */
      {
        name: "record_attempt_event",
        annotations: {
          title: "Record attempt event",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      /**
       * The three gate verbs (STA-143), in registration order, sitting between
       * the claim tools and the comment tools because that is where they sit in
       * a ticket's life.
       *
       * The hints are not uniform, and the split is the interesting part.
       * `gate_task` and `request_changes` are DESTRUCTIVE: both revoke the
       * parent's claim, and gating additionally takes a whole subtree out of
       * circulation — nothing about that is an additive update. `approve_task`
       * is NOT: approving only ever widens what may be worked on.
       *
       * All three are idempotentHint: false. A second gate is refused while one
       * is pending, and a second whole-gate approve is refused once it is
       * resolved — refused, not absorbed, so a repeat is not a no-op.
       */
      {
        name: "gate_task",
        annotations: {
          title: "Gate task for approval",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "approve_task",
        annotations: {
          title: "Approve gate",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "request_changes",
        annotations: {
          // STA-154: the human-facing title says what the tool does to the ticket.
          // The TOOL NAME is unchanged — renaming a shipped verb to fix a label
          // would break every agent that calls it.
          title: "Send back with note",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      /**
       * A person's click in a view: the ticket card's and the queue's Approve, the card's
       * Request changes. App-only (`_meta.ui.visibility: ["app"]`), so a host keeps them
       * out of the model's tool list; recorded under the person, never STAPLE_AGENT. The
       * annotations match approve_task and request_changes: same writes, different actor.
       */
      {
        name: "approve_gate_from_view",
        annotations: {
          title: "Approve gate (from a view)",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "request_changes_from_view",
        annotations: {
          title: "Send back (from a view)",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      // Voiding: the agent's proposal reads; the ticket card's Void and Restore are the person's, app-only.
      {
        name: "void_issue",
        annotations: { title: "Propose a void", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "void_from_view",
        annotations: { title: "Void (from a view)", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "restore_from_view",
        annotations: { title: "Restore (from a view)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      // Undoing a scaffold: the agent's proposal reads; the undo card's button is the person's, app-only.
      {
        name: "unscaffold_idea",
        annotations: { title: "Propose undoing a scaffold", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "unscaffold_from_view",
        annotations: { title: "Undo a scaffold (from a view)", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      // Taking back everything one actor wrote: the agent's proposal reads; the card's button is the person's, app-only.
      {
        name: "retract_actor",
        annotations: { title: "Propose taking an actor's work back", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "retract_actor_from_view",
        annotations: { title: "Take an actor's work back (from a view)", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * A person's comment and edit from the In this thread card: app-only, recorded under the
       * person. Idempotent: a comment names its retry key, an edit the values it started from.
       */
      {
        name: "comment_from_view",
        annotations: {
          title: "Comment (from a view)",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "edit_from_view",
        annotations: {
          title: "Edit (from a view)",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      // Remember on this machine, in a card's Open in Staple chooser: app-only, a machine setting.
      {
        name: "set_open_destination_from_view",
        annotations: {
          title: "Remember Open in Staple destination (from a view)",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "add_comment",
        annotations: {
          title: "Add comment",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "list_comments",
        annotations: { title: "List comments", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      // Hides what somebody wrote from every agent's read, so a host asks first; a person gives it back.
      {
        name: "retract_comment",
        annotations: { title: "Retract comment", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "restore_comment",
        annotations: { title: "Restore comment (from a view)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "link_tasks",
        annotations: { title: "Relate tickets", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: false,
      },
      { name: "relate", annotations: { title: "Relate tickets", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }, hasOutputSchema: false },
      {
        name: "set_blocked_by",
        annotations: {
          title: "Replace blockers",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      { name: "search_pages", annotations: { title: "Search pages", readOnlyHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "get_page", annotations: { title: "Read page", readOnlyHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "put_page", annotations: { title: "Write page", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }, hasOutputSchema: false },
      { name: "link_page", annotations: { title: "Link page", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      {
        name: "put_document",
        annotations: {
          title: "Write document",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      {
        name: "get_document",
        annotations: { title: "Read document", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: false,
      },
      {
        name: "list_document_revisions",
        annotations: { title: "List document revisions", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "revert_document",
        annotations: { title: "Revert document", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "retract_document",
        annotations: { title: "Retract document", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "restore_document",
        annotations: { title: "Restore document (from a view)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "list_files",
        annotations: { title: "List files", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "attach_file",
        annotations: {
          title: "Attach file",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "export_file",
        annotations: {
          title: "Export file",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "remove_file",
        annotations: {
          title: "Remove file",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "events_since",
        annotations: { title: "Events since cursor", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: false,
      },
      // ------ the vocabulary surface (STA-140) ------
      {
        name: "list_statuses",
        annotations: { title: "List statuses", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "list_kinds",
        annotations: { title: "List kinds", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        // destructiveHint: removing a status rewrites the status of every issue
        // that carried it. idempotentHint: false — replaying an `add` is a
        // duplicate error, and replaying a `remove` is a not_found.
        name: "update_statuses",
        annotations: {
          title: "Update statuses",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "update_kinds",
        annotations: {
          title: "Update kinds",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "cross_link",
        annotations: {
          title: "Cross-workspace link",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      {
        name: "hub_overview",
        annotations: { title: "Hub overview", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: false,
      },
      // ------ registry cleanup (STA-249) ------
      // `hub_prune` is NOT readOnlyHint even though a bare call writes nothing:
      // the same tool with apply:true deletes rows, and an annotation that
      // depends on an argument is worse than no annotation.
      {
        name: "hub_unregister",
        annotations: {
          title: "Unregister workspace",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      {
        name: "hub_prune",
        annotations: {
          title: "Prune hub registry",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      {
        name: "cross_unlink",
        annotations: {
          title: "Remove cross-workspace link",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      {
        name: "init",
        annotations: {
          title: "Initialize workspace",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "check_guide",
        annotations: { title: "Check agent guide", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      // ------ milestones (STA-172) ------
      {
        name: "list_milestones",
        annotations: { title: "List milestones", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "get_milestone",
        annotations: { title: "Get milestone", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        // No output schema: a preview and a commit are two shapes on purpose,
        // and the SDK validates structuredContent against one.
        name: "create_milestone",
        annotations: {
          title: "Create milestone",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: false,
      },
      {
        // idempotentHint: setting the same dates (or goal) twice is the same state.
        name: "update_milestone",
        annotations: {
          title: "Update milestone",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        // A mark is replaced, not appended, but a follow-up creates a ticket each time.
        name: "mark_milestone_criterion",
        annotations: {
          title: "Mark milestone criterion",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        // Any issue's criterion. No follow-up, so marking again only replaces the mark.
        name: "mark_criterion",
        annotations: {
          title: "Mark criterion",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        // Never destructive: membership touches nothing about the member, and a
        // member is only ever removed by a human naming it.
        name: "add_milestone_member",
        annotations: {
          title: "Add milestone member",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "remove_milestone_member",
        annotations: {
          title: "Remove milestone member",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "move_milestone_member",
        annotations: {
          title: "Move milestone member",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "reorder_milestone_members",
        annotations: {
          title: "Reorder milestone members",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      // ------ the plan layer (design/plan.md): pinned in test/plan-surfaces.test.ts ------
      {
        name: "list_ideas",
        annotations: { title: "List ideas", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: false,
      },
      {
        name: "get_idea",
        annotations: { title: "Get idea", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: false,
      },
      {
        name: "list_horizons",
        annotations: { title: "List horizons", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: false,
      },
      ...["Capture idea", "Import idea", "Update idea", "Scaffold idea", "Start idea", "Unlink idea", "Convert ticket to idea", "Reset idea baseline (from a view)"].map((title, index) => ({
        name: ["capture_idea", "import_idea", "update_idea", "scaffold_idea", "start_idea", "unlink_idea", "convert_to_idea", "reset_idea_baseline"][index]!,
        annotations: { title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: false,
      })),
      // ------ registered workspace settings (R6d, STA-179) ------
      {
        name: "list_settings",
        annotations: { title: "List settings", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "get_setting",
        annotations: { title: "Get setting", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        // idempotentHint: the same key and value twice leaves the workspace as it
        // was. destructiveHint: false — a setting write rewrites no issue.
        name: "set_setting",
        annotations: {
          title: "Set setting",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      // ------ the pickup queue (R2c, STA-168) ------
      // Two reads and five verbs over ONE service. `enqueue_task` and
      // `prune_queue` are idempotent and the other three are not, which is the
      // honest reading: enqueueing a present issue with no position is a replay
      // and pruning a clean plan is a no-op, while a second `mv` moves again.
      {
        name: "list_queue",
        annotations: { title: "List queue", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "overlaps",
        annotations: { title: "List overlaps", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "overlap_decide",
        annotations: { title: "Decide overlap", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "next_task",
        annotations: { title: "Next task", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "enqueue_task",
        annotations: {
          title: "Enqueue task",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "dequeue_task",
        annotations: {
          title: "Dequeue task",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "move_queue_entry",
        annotations: {
          title: "Move queue entry",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "reorder_queue",
        annotations: {
          title: "Reorder queue",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      {
        name: "prune_queue",
        annotations: {
          title: "Prune queue",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      // Autopilot runs: start and stop write this machine's run record, status reads it.
      // A second stop changes nothing, so stop is idempotent and start is not.
      {
        name: "start_run",
        annotations: { title: "Start run", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "run_status",
        annotations: { title: "Run status", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "stop_run",
        annotations: { title: "Stop run", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      // Pausing twice changes nothing; continue takes a new ticket each time it answers take.
      {
        name: "pause_run",
        annotations: { title: "Pause run", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "resume_run",
        annotations: { title: "Resume run", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "continue_run",
        annotations: { title: "Continue run", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * STA-71: the ONE cloud tool, and deliberately the only one.
       *
       * Connect, disconnect, revoke and purge are not exposed over MCP. Each is
       * a human consent decision whose preview or typed confirmation only means
       * something to a person at a terminal — `design/sync.md` makes the connect
       * preview the consent mechanism, and an MCP tool has no human to show it
       * to. So an agent can ask whether this repository is connected, and
       * everything that changes that answer needs a person.
       */
      {
        name: "cloud_status",
        annotations: { title: "Cloud status", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * The conflict lane's two, and the ONE cloud write an agent may make.
       *
       * The paragraph above holds because connect, disconnect, revoke and purge
       * are consents. Resolving is not: `design/sync.md` says outright that
       * *"resolving it is a decision a human or an agent makes on the record"*.
       * It touches the local database only, spends no credential, and destroys
       * nothing — the losing value stays on the record — so `destructiveHint` is
       * false, and `idempotentHint` is true because resolving the same conflict
       * the same way twice is a no-op by construction rather than by luck.
       */
      {
        name: "conflict_list",
        annotations: { title: "List conflicts", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      // The paragraph above always said destructiveHint is false; the tool left the hint out
      // until the MCP Apps work made every write state it.
      {
        name: "conflict_resolve",
        annotations: {
          title: "Resolve conflict",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      /**
       * The first MCP Apps view tool: what this server is, as a card in a host that
       * renders views and as text elsewhere. A read.
       */
      {
        name: "show_about",
        annotations: { title: "Show about", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * The ticket card: one ticket as a card in a host that renders views, and as text
       * elsewhere. A read; its buttons call approve_task and request_changes through the host.
       */
      {
        name: "show_ticket",
        annotations: { title: "Show ticket", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * The progress view: one ticket's attempt, live. A read, which is what lets the view
       * call it again through the host to refresh without anyone being asked.
       */
      {
        name: "show_progress",
        annotations: { title: "Show progress", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * The queue view: the pickup queue in lanes. A read; Take posts a message through the
       * host and Approve calls approve_task through it, so the view itself writes nothing.
       */
      // The work waiting on a person, as rows: a read.
      {
        name: "attention",
        annotations: { title: "Attention: waiting on a person", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "dismiss_attention",
        annotations: {
          title: "Dismiss attention item",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      // Read-only catch-up briefing for stale or drifted work: a read.
      {
        name: "catch_up",
        annotations: { title: "Catch up on stale or drifted work", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "show_queue",
        annotations: { title: "Show queue", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * What a conversation follows, in this machine's hub. Following is not idempotent (without
       * a thread each call saves a new selection); unfollowing removes rows from one selection,
       * so it is destructive, and a second call removes nothing more. Listing is a read.
       */
      {
        name: "follow_items",
        annotations: { title: "Follow items", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "unfollow_items",
        annotations: { title: "Unfollow items", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "list_thread",
        annotations: { title: "List thread", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * Budget ingestion writes one machine-local row per reading into hub.db. It is
       * idempotent (a replay stores nothing twice, by dedup key) and never destructive
       * (samples are only ever added).
       */
      {
        name: "record_budget_sample",
        annotations: {
          title: "Record budget sample",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      /**
       * Removing readings from hub.db: destructive (rows go, and a window a reading
       * opened goes with its last one) and not idempotent (the second call finds
       * nothing and is refused with not_found). Without confirm it only previews.
       */
      {
        name: "forget_budget_samples",
        annotations: {
          title: "Forget budget samples",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        hasOutputSchema: true,
      },
      /**
       * The telemetry reads (design/execution-telemetry.md, "Surfaces"): two per workspace
       * (attempts), two per machine (budget). All read-only, all bounded.
       */
      {
        name: "list_attempts",
        annotations: { title: "List attempts", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "get_attempt",
        annotations: { title: "Get attempt", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "get_budget",
        annotations: { title: "Get budget", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "list_budget_samples",
        annotations: { title: "List budget samples", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "list_acp_usage",
        annotations: { title: "List ACP usage", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * What changed on a conversation's followed items since the last read. The snapshot never
       * writes the tracker; a saved item's first read records its baseline in this machine's hub,
       * write-once. Marking read writes only this machine's read positions, forward only.
       */
      {
        name: "thread_snapshot",
        annotations: { title: "Thread snapshot", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      // The In this thread card: the same read as thread_snapshot, drawn as the thread view.
      {
        name: "show_thread",
        annotations: { title: "Show thread", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      {
        name: "mark_thread_read",
        annotations: { title: "Mark thread read", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        hasOutputSchema: true,
      },
      /**
       * A person planning from the In this thread card: app-only, recorded under the machine's
       * humanName, never STAPLE_AGENT. Capture and Ask are idempotent (a draft key, an open
       * question); an answer names the question it answers and is refused once it is answered.
       */
      {
        name: "capture_idea_from_view",
        annotations: { title: "Capture idea (from a view)", readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true },
        hasOutputSchema: false,
      },
      {
        name: "ask_question_from_view",
        annotations: { title: "Ask a question (from a view)", readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true },
        hasOutputSchema: false,
      },
      {
        name: "answer_question_from_view",
        annotations: { title: "Answer a question (from a view)", readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
        hasOutputSchema: false,
      },
      { name: "flow_read", annotations: { title: "Read flows", readOnlyHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "flow_write", annotations: { title: "Change flows", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }, hasOutputSchema: false },
      { name: "list_plugins", annotations: { title: "List plugins", readOnlyHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "get_plugin", annotations: { title: "Get plugin", readOnlyHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "plugin_doctor", annotations: { title: "Diagnose plugin", readOnlyHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "disable_plugin", annotations: { title: "Disable plugin", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }, hasOutputSchema: false },
      { name: "run_plugin_read_command", annotations: { title: "Run plugin read command", readOnlyHint: true, idempotentHint: false, openWorldHint: true }, hasOutputSchema: false },
      { name: "run_plugin_write_command", annotations: { title: "Run plugin write command", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }, hasOutputSchema: false },
    ]);
  });

  it("marks exactly the read tools readOnlyHint: true", async () => {
    const tools = await harness.listTools();
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
    expect(readOnly).toEqual([
      "integration_read",
      "inbox",
      "list_tasks",
      "get_task",
      "explain_blockers",
      // The certified plan of named issues: a read.
      "compare_plans",
      // Timing quality and cohort coverage: a read.
      "timing_quality",
      // Calibration cohorts: a read.
      "calibration_cohorts",
      // Forecasts: a read.
      "forecast",
      "source_change",
      "check_flow_gate",
      // What a void, undoing a scaffold, and taking an actor's work back would take: reads.
      "void_issue",
      "unscaffold_idea",
      "retract_actor",
      "list_comments",
      "search_pages",
      "get_page",
      "get_document",
      "list_document_revisions",
      "list_files",
      "events_since",
      // STA-140: reading the workspace vocabulary is as read-only as reading a task.
      "list_statuses",
      "list_kinds",
      "hub_overview",
      // Comparing the repository's AGENTS.md guide against the installed template is read-only.
      "check_guide",
      // STA-172: reading a plan is as read-only as reading a task.
      "list_milestones",
      "get_milestone",
      // Reading the plan layer writes nothing either (design/plan.md).
      "list_ideas",
      "get_idea",
      "list_horizons",
      // R6d (STA-179): so is reading registered settings.
      "list_settings",
      "get_setting",
      // R2c (STA-168): reading the plan, and asking what to take next, write
      // nothing — `next_task` resolves the order, it does not claim anything.
      "list_queue",
      "overlaps",
      "next_task",
      // Autopilot runs: reading a run and its stop decision ends nothing.
      "run_status",
      // STA-71: reading whether this MACHINE has connected the repository is as
      // read-only as reading a task, and it makes no network request either.
      "cloud_status",
      // Listing what two devices disagree about is a read of one local table.
      "conflict_list",
      // MCP Apps: the about view reads the server and the workspace's counts.
      "show_about",
      // MCP Apps: the ticket card reads one ticket.
      "show_ticket",
      // MCP Apps: the progress view reads one ticket's attempt, and polls itself with it.
      "show_progress",
      // The attention list: the work waiting on a person.
      "attention",
      // Catch-up briefing for stale or drifted work: a read.
      "catch_up",
      // MCP Apps: the queue view reads the effective queue in lanes.
      "show_queue",
      // What a conversation follows: a read of this machine's hub and the items' rows.
      "list_thread",
      // Execution telemetry: reading attempts and this machine's budget writes nothing,
      // a stored orphan end included.
      "list_attempts",
      "get_attempt",
      "get_budget",
      "list_budget_samples",
      "list_acp_usage",
      // What changed on a conversation's followed items: the tracker is never written.
      "thread_snapshot",
      // MCP Apps: the In this thread card reads the same page as thread_snapshot.
      "show_thread",
      // Agent flows: every read of them.
      "flow_read",
      "list_plugins", "get_plugin", "plugin_doctor", "run_plugin_read_command",
    ]);
  });

  it("never marks a read tool destructive and never omits openWorldHint", async () => {
    const tools = await harness.listTools();
    for (const tool of tools) {
      expect(tool.annotations?.openWorldHint, tool.name).toBe(["integration_read", "integration_write", "run_plugin_read_command", "run_plugin_write_command"].includes(tool.name));
      if (tool.annotations?.readOnlyHint === true) {
        expect(tool.annotations?.destructiveHint, tool.name).toBeUndefined();
      }
    }
  });

  /**
   * A host decides from these two hints whether to ask a person before a call, and a button
   * in an MCP Apps view calls tools through the host. The registerTool wrapper in
   * `src/mcp.ts` refuses to start without them; this pins the result.
   */
  it("states readOnlyHint on every tool and destructiveHint on every write", async () => {
    const tools = await harness.listTools();
    for (const tool of tools) {
      expect(typeof tool.annotations?.readOnlyHint, tool.name).toBe("boolean");
      if (tool.annotations?.readOnlyHint === false) {
        expect(typeof tool.annotations?.destructiveHint, tool.name).toBe("boolean");
      }
    }
  });
});

// ----------------------------------------------------------- success shapes

describe("tool response shapes (31/31)", () => {
  it("init", () => {
    // Both fixtures are global workspaces, which get no AGENTS.md — the guide
    // belongs beside a repo's .staple. test/agents-guide.test.ts covers the repo case.
    assertGolden("init", {
      slug: "contract",
      prefix: "CON",
      dbPath: PATH,
      created: true,
      guidePath: null,
      guideWritten: false,
      planning: true,
    });
    // A second workspace proves the prefix collision suffix is part of the contract.
    assertGolden("init_two", {
      slug: "contract-two",
      prefix: "CONA",
      dbPath: PATH,
      created: true,
      guidePath: null,
      guideWritten: false,
      planning: true,
    });
  });

  it("create_task", () => {
    assertGolden(
      "create",
      issueGolden({
        identifier: "CON-3",
        title: "Contract root task",
        description: "Root of the contract fixture tree",
        priority: "high",
        labels: ["contract", "golden"],
        acceptanceCriteria: ["shape is pinned"],
        replayed: false,
      }),
    );
    // Same key, second call: the ORIGINAL row, flagged replayed (H8).
    assertGolden(
      "create_replay",
      issueGolden({
        identifier: "CON-4",
        title: "Contract idempotent",
        idempotencyKey: "idem-1",
        replayed: true,
      }),
    );
  });

  it("checkout_task", () => {
    assertGolden(
      "checkout",
      issueGolden({
        identifier: "CON-3",
        title: "Contract root task",
        description: "Root of the contract fixture tree",
        status: "in_progress",
        statusVersion: 1,
        priority: "high",
        assignee: CONTRACT_AGENT,
        labels: ["contract", "golden"],
        acceptanceCriteria: ["shape is pinned"],
        checkoutAgent: CONTRACT_AGENT,
        checkoutAt: ISO,
        startedAt: ISO,
        attempt: attemptGolden(),
        // The instructions it is worked under (core/instructions.ts). CON-3 inherits none.
        instructions: [],
        // The holder has written no worklog this tenure: what to do about it (core/worklog-standing.ts).
        worklog: missingWorklog,
        // The card the ticket view draws, carried so the view never reads it back.
        ticket: {
          workspace: WS,
          identifier: "CON-3",
          title: "Contract root task",
          status: { id: "in_progress", label: "In Progress", category: "active" },
          kind: { id: "task", label: "Task" },
          priority: "high",
          assignee: CONTRACT_AGENT,
          criteria: [{ text: "shape is pinned", mark: "open" }],
          gate: null,
          queuedBy: null,
          decision: null,
          attempt: { ordinal: 1, agent: CONTRACT_AGENT, state: "running", current: true, startedAt: ISO, endedAt: null, outcome: null },
          branch: null,
          timing: { estimatedSeconds: null, elapsedSeconds: null },
          url: `http://127.0.0.1:4400/?ws=${WS}&issue=CON-3`,
          // A local-only machine: one loopback destination, used without asking.
          destinations: {
            preferred: "local",
            reason: null,
            options: [{ id: "local", url: `http://127.0.0.1:4400/?ws=${WS}&issue=CON-3`, loopback: true }],
          },
          actions: { approve: false, requestChanges: false, restoreComments: false },
          // CON-3 has no pull request of its own, and none in its subtree.
          pullRequests: [],
          subtreePullRequests: [],
          // What the In this thread card shows and edits: the description, the comments, the person.
          description: "Root of the contract fixture tree",
          comments: { total: 0, latest: [], retracted: { total: 0, latest: [] } },
          person: null,
          // When the card was read: the snapshot time its Refresh reads again.
          voided: null,
          asOf: ISO,
        },
      }),
    );
  });

  it("update_task", () => {
    assertGolden(
      "update_task",
      issueGolden({
        identifier: "CON-3",
        title: "Contract root task",
        description: "Root of the contract fixture tree",
        status: "in_progress",
        statusVersion: 1,
        priority: "low",
        assignee: CONTRACT_AGENT,
        labels: ["contract", "golden"],
        acceptanceCriteria: ["shape is pinned"],
        checkoutAgent: CONTRACT_AGENT,
        checkoutAt: ISO,
        startedAt: ISO,
        // A priority edit opens, ends and keeps no attempt.
        attempt: null,
      }),
    );
  });

  it("set_estimate: the issue plus what the call did to its estimate", () => {
    const con2 = { identifier: "CON-4", title: "Contract idempotent", idempotencyKey: "idem-1" };
    assertGolden(
      "set_estimate",
      issueGolden({ ...con2, estimatedSeconds: 7200, estimateChange: { from: null, to: 7200, changed: true } }),
    );
    // The identical repeat writes nothing and says so.
    assertGolden(
      "set_estimate_repeat",
      issueGolden({ ...con2, estimatedSeconds: 7200, estimateChange: { from: 7200, to: 7200, changed: false } }),
    );
    assertGolden(
      "set_estimate_clear",
      issueGolden({ ...con2, estimatedSeconds: null, estimateChange: { from: 7200, to: null, changed: true } }),
    );
    const refused = mcpEnvelope(got("err_estimate_zero"));
    expect(refused.code).toBe("validation");
    expect(String(refused.message)).toMatch(/positive whole number of seconds/);
    expect(refused.retryable).toBe(false);
  });

  it("release_task", () => {
    assertGolden(
      "release_task",
      issueGolden({
        identifier: "CON-3",
        title: "Contract root task",
        description: "Root of the contract fixture tree",
        // Release keeps the assignee and clears the claim, and bumps statusVersion.
        status: "todo",
        statusVersion: 2,
        priority: "low",
        assignee: CONTRACT_AGENT,
        labels: ["contract", "golden"],
        acceptanceCriteria: ["shape is pinned"],
        startedAt: ISO,
        attempt: attemptGolden({
          state: "ended",
          storedState: "ended",
          outcome: "yielded",
          endReason: "released",
          endDetection: "reported",
          endedBy: CONTRACT_AGENT,
          endedAt: ISO,
          endedAtSource: "mutation",
          countedThrough: null,
          idleSeconds: null,
        }),
      }),
    );
  });

  it("set_blocked_by", () => {
    assertGolden(
      "set_blocked_by",
      issueGolden({
        identifier: "CON-6",
        title: "Contract child",
        parentId: UUID,
        depth: 1,
      }),
    );
  });

  it("add_comment", () => {
    // The holder's comment carries the worklog it still owes (core/worklog-standing.ts).
    assertGolden("add_comment", commentGolden({ body: "contract comment", idempotencyKey: "c-1", replayed: false, worklog: missingWorklog }));
    assertGolden(
      "add_comment_replay",
      commentGolden({ body: "contract comment", idempotencyKey: "c-1", replayed: true, worklog: missingWorklog }),
    );
  });

  it("list_comments", () => {
    assertGolden("list_comments", {
      items: [commentGolden({ body: "contract comment", idempotencyKey: "c-1" })],
      nextCursor: null,
      hasMore: false,
    });
  });

  it("put_document", () => {
    // `instructions`: whether the new revision is an instruction document (migration 019).
    assertGolden("put_document", { key: "plan", revision: 1, instructions: false, worklog: missingWorklog });
  });

  it("get_document", () => {
    assertGolden("get_document", {
      key: "plan",
      revision: 1,
      body: "# plan v1\n",
      title: "Plan",
      author: CONTRACT_AGENT,
      createdAt: ISO,
      instructions: false,
    });
  });

  const UNPLANNED_CON1 = {
    labor: { seconds: null, source: "none", ownSeconds: null, descendantsSeconds: null },
    coverage: { planned: 0, unplanned: 1, units: 1, partial: true, unplannedRefs: ["CON-6"], cancelled: 0 },
    criticalPath: {
      seconds: null,
      partial: true,
      missing: ["no_plan"],
      // No plan, so no chain: a null path names no units.
      chain: [],
      chainLength: 0,
      exceedsLabor: false,
      edgeCount: 0,
      cycle: [],
      // CON-6 waits on CON-5, outside CON-3's subtree: listed, not followed.
      crossSubtreeBlockers: [{ blocked: "CON-6", blocker: "CON-5", blockerStatus: "backlog", resolved: false }],
      crossSubtreeBlockerCount: 1,
      unresolvedCrossSubtreeBlockerCount: 1,
    },
    remainingPath: { seconds: null, partial: true, missing: ["no_plan"], chain: [], chainLength: 0, exceedsLabor: false },
  };

  it("get_task", () => {
    assertGolden("get_task", {
      issue: issueGolden({
        identifier: "CON-3",
        title: "Contract root task",
        description: "Root of the contract fixture tree",
        status: "in_progress",
        statusVersion: 1,
        priority: "high",
        assignee: CONTRACT_AGENT,
        labels: ["contract", "golden"],
        acceptanceCriteria: ["shape is pinned"],
        checkoutAgent: CONTRACT_AGENT,
        checkoutAt: ISO,
        startedAt: ISO,
      }),
      ancestors: [],
      children: [issueGolden({ identifier: "CON-6", title: "Contract child", parentId: UUID, depth: 1 })],
      blockedBy: [],
      blocks: [],
      // Not filed for a finding, and none filed against it.
      foundIn: null,
      findings: [],
      // Not scaffolded from an idea, not an idea, and it sparked none.
      scaffoldedFrom: null,
      sparkedBy: null,
      sparked: [],
      comments: [commentGolden({ body: "contract comment", idempotencyKey: "c-1" })],
      documents: [
        { issueId: UUID, key: "plan", currentRevision: 1, title: "Plan", updatedAt: ISO, instructions: false, body: "# plan v1\n" },
      ],
      // File metadata, never the bytes. CON-3 has none.
      attachments: [],
      // The instructions that reach it, nearest first. Its plan is not one, and nothing above it has any.
      instructions: [],
      // H9: the hub merge the web UI does, surfaced to agents.
      crossBlockers: [
        { identifier: "CONA-3", workspace: "contract-two", status: "backlog", resolved: false, unresolvable: false },
      ],
      // C1: liveness of the claim, so a caller can tell a working agent from a
      // dead one. CON-3 is held by the contract agent.
      claim: claimGolden(),
      /**
       * STA-143: the gate pair, siblings of the issue exactly like `claim`.
       * Both null here — CON-3 has never been gated and has nothing gated above
       * it — and both PRESENT rather than omitted, so a caller never has to tell
       * "no gate" from "field missing".
       */
      gate: null,
      queuedBy: null,
      /**
       * STA-81/STA-90: estimate vs actual, derived at read time. CON-3 has no
       * estimate but IS in_progress with an open interval, so `ownActiveSeconds`
       * is a reading (tokenized, like the claim durations beside it) and
       * `countedThrough` names the instant it was counted through — the ISO
       * token, never `now`.
       *
       * `activeSeconds` stays NULL even so, and that is the whole of STA-90 on
       * one line: CON-3 has a child, so its headline is the aggregation of its
       * children, and CON-6 has never run. A parent gets no stopwatch of its own
       * however busy it looks.
       *
       * `childrenEstimatedSeconds` is null rather than 0: no child recorded an
       * estimate, and "none recorded" is not "estimated at nothing".
       */
      timing: timingGolden({
        ownActiveSeconds: SECONDS,
        childCount: 1,
        childStatusCounts: {
          backlog: 1,
          todo: 0,
          in_progress: 0,
          in_review: 0,
          awaiting_approval: 0,
          done: 0,
          blocked: 0,
          cancelled: 0,
        },
        // STA-192: one unestimated descendant, so the plan is `none` over 1.
        subtreePlan: {
          estimatedSeconds: null,
          source: "none",
          descendantsEstimatedSeconds: null,
          contributingCount: 0,
          unplannedCount: 1,
          totalCount: 1,
        },
        // A parent's work is its children's, and its one child never started: nothing owed.
        // Its own checkout is an attempt of its own (ownWorkSeconds), and its elapsed span
        // runs in the parent buckets.
        ownWorkSeconds: SECONDS,
        leadSeconds: SECONDS,
        wall: { startAt: ISO, endAt: null, through: ISO, seconds: SECONDS, buckets: parentBucketsGolden() },
        quality: {
          work: { state: "missing", inputs: [], reasons: ["never_started"], coverage: { known: 0, total: 0, partial: false }, missingInputs: [] },
          wall: { state: "exact", inputs: [], reasons: [] },
        },
        missing: { workSeconds: "never_started", orchestrationSeconds: "no_orchestrator_attempt" },
      }),
      // Keyed by IDENTIFIER, not uuid — which is why this line is readable.
      childrenTiming: { "CON-6": timingGolden() },
      /**
       * Execution attempts, worker lane, as they read now (design/execution-telemetry.md,
       * "Surfaces"). CON-3's checkout opened one; it is running, so it is `current`,
       * and nothing has ended, so `last` is null rather than omitted. The agent
       * reported no harness and no account, so both are null with `not_supplied`.
       */
      attempts: openAttemptsGolden("CON-3"),
      orchestration: noOrchestrationGolden(),
      // The certified plan of a parent: its one child is an unplanned unit, so labor and
      // path are null with a reason, never 0.
      planSummary: UNPLANNED_CON1,
      // A parent's pull requests and its descendants': CON-3 has a child and no pull request.
      subtreePullRequests: [],
    });
  });

  it("compare_plans: each ref's labor, coverage and path, and the overlap", () => {
    assertGolden("compare_plans", {
      plans: [
        { ref: "CON-3", title: "Contract root task", kind: "task", status: "in_progress", ...UNPLANNED_CON1 },
        {
          ref: "CON-6",
          title: "Contract child",
          kind: "task",
          status: "backlog",
          ...UNPLANNED_CON1,
        },
      ],
      overlaps: [{ ref: "CON-6", within: "CON-3" }],
    });
  });

  it("list_tasks", () => {
    assertGolden("list_tasks", {
      items: [
        {
          identifier: "CON-3",
          title: "Contract root task",
          status: "in_progress",
          // STA-124: the summary carries the kind too — "is this an epic"
          // is a picking question, and picking is what this shape is for.
          kind: "task",
          priority: "high",
          assignee: CONTRACT_AGENT,
          parentId: null,
          /**
           * STA-81: the SCALAR estimate rides on this trimmed summary, and the
           * `timing` object deliberately does not. This shape exists to make
           * choosing a task cheap, and seven per-status counts per row is bulk
           * nobody picking work reads — get_task is where the analysis lives.
           */
          estimatedSeconds: null,
          // C1: the only held row on this page carries its liveness.
          claim: claimGolden(),
          gate: null,
          queuedBy: null,
        },
        {
          identifier: "CON-4",
          title: "Contract idempotent",
          status: "backlog",
          kind: "task",
          priority: "medium",
          assignee: null,
          parentId: null,
          estimatedSeconds: null,
          claim: null,
          gate: null,
          queuedBy: null,
        },
      ],
      nextCursor: CURSOR,
      hasMore: true,
    });
    // The cursor is honoured: page 2 continues, and ends the list.
    assertGolden("list_tasks_p2", {
      items: [
        {
          identifier: "CON-5",
          title: "Contract blocker",
          status: "backlog",
          kind: "task",
          priority: "medium",
          assignee: null,
          parentId: null,
          estimatedSeconds: null,
          claim: null,
          gate: null,
          queuedBy: null,
        },
        {
          identifier: "CON-6",
          title: "Contract child",
          status: "backlog",
          kind: "task",
          priority: "medium",
          assignee: null,
          parentId: UUID,
          estimatedSeconds: null,
          claim: null,
          gate: null,
          queuedBy: null,
        },
      ],
      nextCursor: null,
      hasMore: false,
    });
  });

  it("inbox", () => {
    assertGolden("inbox", {
      ready: [
        issueGolden({
          identifier: "CON-4",
          title: "Contract idempotent",
          idempotencyKey: "idem-1",
          unresolvedBlockers: [],
          claim: null,
          gate: null,
          queuedBy: null,
          // A leaf, so it IS an effective row: first in the unqueued band.
          band: "unqueued",
          followUp: null,
          ridesWith: null,
          position: 1,
          planPosition: null,
        }),
      ],
      // ready+queued+blocked partition ONE page (H9).
      queued: [],
      blocked: [
        issueGolden({
          identifier: "CON-3",
          title: "Contract root task",
          description: "Root of the contract fixture tree",
          status: "in_progress",
          statusVersion: 1,
          priority: "high",
          assignee: CONTRACT_AGENT,
          labels: ["contract", "golden"],
          acceptanceCriteria: ["shape is pinned"],
          checkoutAgent: CONTRACT_AGENT,
          checkoutAt: ISO,
          startedAt: ISO,
          // Held, and blocked across repositories by CONA-3 (`cross_link` above): BLOCKED, as a
          // local blocker would put it, named by its hub identifier.
          unresolvedBlockers: ["CONA-3"],
          claim: claimGolden(),
          // STA-143: additive, and present-as-null rather than omitted.
          gate: null,
          queuedBy: null,
          /**
           * STA-168, additive and present-as-null for the same reason. `position`
           * is null because CON-3 HAS OPEN CHILDREN: the resolver never emits a
           * container as an effective row, so an epic is in the inbox but is
           * never something an agent can be told to take. `planPosition` is null
           * because this fixture's queue is empty — which is also why every row
           * here is still in exactly its old presentation order.
           */
          band: null,
          followUp: null,
          ridesWith: null,
          position: null,
          planPosition: null,
        }),
      ],
      nextCursor: CURSOR,
      hasMore: true,
    });
  });

  it("events_since", () => {
    // KNOWN: events_since is the one list tool that returns a BARE ARRAY, so its
    // structuredContent is {items} with no nextCursor/hasMore — it does not follow
    // the {items, nextCursor, hasMore} page contract the other lists adopted in H9.
    // Pinned as-is; fixing it is a source change and belongs to its own ticket.
    assertGolden("events_since", {
      items: [
        {
          seq: setupSeq + 1,
          kind: "issue_created",
          issueId: UUID,
          actor: CONTRACT_AGENT,
          payload: { identifier: "CON-3", title: "Contract root task", status: "backlog" },
          dedupKey: "<dedup-key>",
          createdAt: ISO,
        },
        {
          seq: setupSeq + 2,
          kind: "issue_created",
          issueId: UUID,
          actor: CONTRACT_AGENT,
          payload: { identifier: "CON-4", title: "Contract idempotent", status: "backlog" },
          dedupKey: "<dedup-key>",
          createdAt: ISO,
        },
        {
          seq: setupSeq + 3,
          kind: "issue_created",
          issueId: UUID,
          actor: CONTRACT_AGENT,
          payload: { identifier: "CON-5", title: "Contract blocker", status: "backlog" },
          dedupKey: "<dedup-key>",
          createdAt: ISO,
        },
        {
          seq: setupSeq + 4,
          kind: "issue_created",
          issueId: UUID,
          actor: CONTRACT_AGENT,
          payload: { identifier: "CON-6", title: "Contract child", status: "backlog" },
          dedupKey: "<dedup-key>",
          createdAt: ISO,
        },
      ],
    });
  });

  it("cross_link", () => {
    assertGolden("cross_link", {
      blockerWs: "contract-two",
      blockerIdentifier: "CONA-3",
      blockedWs: "contract",
      blockedIdentifier: "CON-3",
      type: "blocks",
    });
  });

  it("hub_overview", () => {
    /**
     * GOLDEN, moved TWICE by STA-283, and the second move is the interesting one.
     *
     * First it gained the `repositoryId` field. Then the value changed from `null` to a
     * real uuid — because until this ticket **nothing on any user-facing path wrote
     * `workspaces.repository_id`**. `Hub.register()` runs before the manifest exists and
     * `performConnect` never touched the column, so every hub row on every real machine
     * reported `null`. This golden was pinning that bug: two workspaces, both initialised
     * the ordinary way, both reporting no sync identity.
     *
     * `openWorkspace` now records it after reconciling the identity from the manifest, so
     * the honest value here is a uuid. The tool COUNT is unmoved at 46 — this was a field
     * on an existing shape and then a corrected value, never a new tool.
     */
    //
    // Passed through rather than stripped, deliberately. `workspaces` here is
    // `hub.list()` verbatim, and a projection that dropped one column would be a
    // second place that has to be kept in step with `WorkspaceEntry` — which is
    // the drift this pin exists to catch, reintroduced in the act of hiding it.
    // The value is not a secret either: it is read from `.staple/repository.json`,
    // a tracked file any caller with the checkout already has.
    assertGolden("hub_overview", {
      workspaces: [
        {
          slug: "contract",
          prefix: "CON",
          path: PATH,
          kind: "global",
          addedAt: ISO,
          lastSeenAt: ISO,
          available: true,
          repositoryId: UUID,
        },
        {
          slug: "contract-two",
          prefix: "CONA",
          path: PATH,
          kind: "global",
          addedAt: ISO,
          lastSeenAt: ISO,
          available: true,
          repositoryId: UUID,
        },
      ],
      crossLinks: [
        {
          blockerWs: "contract-two",
          blockerIdentifier: "CONA-3",
          blockedWs: "contract",
          blockedIdentifier: "CON-3",
          type: "blocks",
        },
      ],
      crossBlockers: [
        { identifier: "CONA-3", workspace: "contract-two", status: "backlog", resolved: false, unresolvable: false },
      ],
      hubEvents: { items: [], nextCursor: null, hasMore: false },
    });
  });

  /**
   * STA-140. Two things are pinned here beyond the field names: the SEED itself
   * — a workspace `init` created answers with exactly these eight statuses, in
   * this order, with these categories — and the `sortOrder` spacing of ten that
   * makes `after` an insert rather than a rewrite of the column.
   *
   * `awaiting_approval` is the eighth, at 50, in category `gated` and
   * `isBuiltin: true`: STA-143's approval gate is not a status a caller adds, it
   * is one staple ships. Its POSITION between `in_review` and `done` is the life
   * of a ticket, and its CATEGORY is where all of its behaviour comes from.
   */
  it("list_statuses", () => {
    assertGolden("list_statuses", {
      statuses: [
        { id: "backlog", label: "Backlog", category: "unstarted", sortOrder: 10, isBuiltin: true },
        { id: "todo", label: "Todo", category: "ready", sortOrder: 20, isBuiltin: true },
        { id: "in_progress", label: "In Progress", category: "active", sortOrder: 30, isBuiltin: true },
        { id: "in_review", label: "In Review", category: "review", sortOrder: 40, isBuiltin: true },
        {
          id: "awaiting_approval",
          label: "Awaiting Approval",
          category: "gated",
          sortOrder: 50,
          isBuiltin: true,
        },
        { id: "done", label: "Done", category: "done", sortOrder: 60, isBuiltin: true },
        { id: "blocked", label: "Blocked", category: "blocked", sortOrder: 70, isBuiltin: true },
        { id: "cancelled", label: "Cancelled", category: "cancelled", sortOrder: 80, isBuiltin: true },
      ],
    });
  });

  it("list_kinds", () => {
    // Each row carries its resolved appearance (R5a, STA-181): the built-in
    // Lucide key and terminal fallback, labelled with the configured label.
    const mark = (value: string, label: string, fallback: string) => ({ source: "lucide", value, label, fallback });
    assertGolden("list_kinds", {
      kinds: [
        { id: "epic", label: "Epic", sortOrder: 10, isBuiltin: true, appearance: mark("layers", "Epic", "◆") },
        { id: "task", label: "Task", sortOrder: 20, isBuiltin: true, appearance: mark("square-check", "Task", "◇") },
        { id: "bug", label: "Bug", sortOrder: 30, isBuiltin: true, appearance: mark("bug", "Bug", "✱") },
        { id: "chore", label: "Chore", sortOrder: 40, isBuiltin: true, appearance: mark("wrench", "Chore", "↻") },
        { id: "spike", label: "Spike", sortOrder: 50, isBuiltin: true, appearance: mark("zap", "Spike", "↯") },
        // The planning kinds init adds: idea has no built-in mark, milestone has one.
        { id: "idea", label: "Idea", sortOrder: 60, isBuiltin: false, appearance: { source: "none", value: "", label: "Idea", fallback: "•" } },
        { id: "milestone", label: "Milestone", sortOrder: 70, isBuiltin: false, appearance: mark("milestone", "Milestone", "⚑") },
      ],
    });
  });

  /**
   * The write tools answer with the FULL new list, not an ack — a reorder or an
   * insert is only verifiable against the whole thing, and a caller that had to
   * make a second `list_statuses` call to see what it did would race anyone else
   * writing. `needs_qa` lands at 45: strictly between `in_review` (40) and
   * `awaiting_approval` (50), which is `after` doing arithmetic instead of a
   * rewrite of the column.
   */
  it("update_statuses", () => {
    assertGolden("update_statuses", {
      statuses: [
        { id: "backlog", label: "Backlog", category: "unstarted", sortOrder: 10, isBuiltin: true },
        { id: "todo", label: "Todo", category: "ready", sortOrder: 20, isBuiltin: true },
        { id: "in_progress", label: "In Progress", category: "active", sortOrder: 30, isBuiltin: true },
        { id: "in_review", label: "In Review", category: "review", sortOrder: 40, isBuiltin: true },
        {
          id: "needs_qa",
          // No --label was passed: the id is title-cased into one.
          label: "Needs Qa",
          category: "review",
          sortOrder: 45,
          isBuiltin: false,
        },
        {
          id: "awaiting_approval",
          label: "Awaiting Approval",
          category: "gated",
          sortOrder: 50,
          isBuiltin: true,
        },
        { id: "done", label: "Done", category: "done", sortOrder: 60, isBuiltin: true },
        { id: "blocked", label: "Blocked", category: "blocked", sortOrder: 70, isBuiltin: true },
        { id: "cancelled", label: "Cancelled", category: "cancelled", sortOrder: 80, isBuiltin: true },
      ],
    });
  });

  it("update_kinds", () => {
    // Two ops, one call, applied IN ORDER: the rename sees the row the add made.
    assertGolden("update_kinds", {
      kinds: [
        { id: "epic", label: "Epic", sortOrder: 10, isBuiltin: true },
        { id: "task", label: "Task", sortOrder: 20, isBuiltin: true },
        { id: "bug", label: "Bug", sortOrder: 30, isBuiltin: true },
        { id: "chore", label: "Chore", sortOrder: 40, isBuiltin: true },
        { id: "spike", label: "Spike", sortOrder: 50, isBuiltin: true },
        { id: "idea", label: "Idea", sortOrder: 60, isBuiltin: false },
        { id: "milestone", label: "Milestone", sortOrder: 70, isBuiltin: false },
        { id: "research", label: "Research", sortOrder: 80, isBuiltin: false },
      ],
    });
  });

  /**
   * R6d (STA-179): one shape for a setting on every surface — the store's
   * `SettingValueView`, which `staple settings get --json` prints and
   * `/api/settings` serves under `values`. `source` is the provenance: default
   * until the write, workspace after it.
   */
  it("get_setting", () => {
    assertGolden("get_setting", {
      key: "queue.policy",
      scope: "workspace",
      value: "advisory",
      source: "default",
      version: 1,
    });
  });

  it("set_setting", () => {
    assertGolden("set_setting", {
      key: "queue.policy",
      scope: "workspace",
      value: "strict",
      source: "workspace",
      version: 1,
    });
  });

  it("covers every registered tool exactly once", async () => {
    const tools = (await harness.listTools()).map((t) => t.name);
    const covered = new Set([
      // Independent plugin processes and both dispatchers in plugin-commands.test.ts.
      "list_plugins", "get_plugin", "plugin_doctor", "disable_plugin", "run_plugin_read_command", "run_plugin_write_command",
      // Shared integration behavior is pinned in integration-operations.test.ts.
      "integration_read", "integration_write", "configure_integration",
      "init",
      "explain_blockers", // CLI, MCP and HTTP parity in explain-blockers.test.ts.
      "compare_plans",
      // Pinned in test/timing-quality-surfaces.test.ts, value for value against
      // `staple timing quality --json` and `/api/timing/quality`.
      "timing_quality",
      // Pinned in test/calibration-surfaces.test.ts, value for value against
      // `staple calibrate --json` and `/api/calibration`.
      "calibration_cohorts",
      // Pinned in test/forecast-surfaces.test.ts, value for value against
      // `staple forecast --json` and `/api/forecast`.
      "forecast",
      "create_task",
      // Verified against CLI and HTTP in verify-source.test.ts.
      "verify_source",
      // Exercised over stdio in phase4-review-tasks-cli-mcp.test.ts.
      "source_change", "answer_source", "check_flow_gate", "reconcile_reviews", "relate",
      // Pinned in test/flow-evidence-surfaces.test.ts, against `staple flow review|evidence|finding --json`.
      "record_flow_evidence",
      // Pinned in test/flow-guard.test.ts, against `staple flow record --json`.
      "record_flow_outcome",
      "update_task",
      "set_estimate",
      // Pinned in test/ticket-pull-requests-surfaces.test.ts, against `staple branch --json`.
      "set_branch",
      // Pinned in test/checkpoint-surfaces.test.ts, against `staple checkpoint --json`.
      "checkpoint",
      "checkout_task",
      "release_task",
      "link_tasks",
      "set_blocked_by",
      "add_comment",
      "list_comments",
      // Workspace pages are exercised over stdio in pages-cli-mcp.test.ts.
      "search_pages", "get_page", "put_page", "link_page",
      "put_document",
      "get_document",
      // The MCP Apps about view: pinned in test/mcp-views-host.test.ts, shape, text and view.
      "show_about",
      // The ticket card: pinned in test/mcp-views-ticket.test.ts, shape, text and view.
      "show_ticket",
      // The progress view: pinned in test/mcp-views-progress.test.ts, shape, text and view.
      "show_progress",
      // The attention list: pinned in test/attention-surfaces.test.ts, against the CLI and HTTP rows.
      "attention",
      // Catch-up briefing: pinned in test/catchup-surfaces.test.ts, against `staple catchup --json`.
      "catch_up",
      // The queue view: pinned in test/mcp-views-queue.test.ts, against the resolver, text and view.
      "show_queue",
      // What a conversation follows: pinned in test/mcp-thread-follow.test.ts, over a real server.
      "follow_items",
      "unfollow_items",
      "list_thread",
      // Typed files: pinned in test/attachments.test.ts, against the store, the CLI and these tools.
      "list_files",
      "attach_file",
      "export_file",
      "remove_file",
      "get_task",
      "list_tasks",
      "inbox",
      "events_since",
      "cross_link",
      "hub_overview",
      // STA-249: the three registry-cleanup tools are pinned in
      // test/hub-unregister-surfaces.test.ts, against the CLI projection of the
      // same hub rows.
      "hub_unregister",
      "hub_prune",
      "cross_unlink",
      "gate_task",
      "approve_task",
      "request_changes",
      // A person's click in a view: pinned in test/mcp-view-actions.test.ts (actor, fallback,
      // visibility) and through the views in test/mcp-views-ticket.test.ts and -queue.test.ts.
      "approve_gate_from_view",
      "request_changes_from_view",
      // Voiding a mistake: pinned in test/void-surfaces.test.ts (preview, actor, fingerprint, gate).
      "void_issue",
      "void_from_view",
      "restore_from_view",
      // Undoing a scaffold: pinned in test/unscaffold-surfaces.test.ts.
      "unscaffold_idea",
      "unscaffold_from_view",
      // Taking back everything one actor wrote: pinned in test/actor-retraction-surfaces.test.ts.
      "retract_actor",
      "retract_actor_from_view",
      // A person's comment and edit from the In this thread card: pinned in
      // test/mcp-view-thread-actions.test.ts (actor, retry, stale base, visibility).
      "comment_from_view",
      "edit_from_view",
      // Taking back a comment, and the card's Restore: pinned in test/comment-retraction-surfaces.test.ts.
      "retract_comment",
      "restore_comment",
      // Remember on this machine: pinned in test/mcp-view-actions.test.ts (config write, refusals, visibility).
      "set_open_destination_from_view",
      "list_statuses",
      "list_kinds",
      "update_statuses",
      "update_kinds",
      // STA-172: the eight milestone tools are pinned in contract-milestones.test.ts,
      // against the CLI and HTTP projections of the same shape.
      "list_milestones",
      "get_milestone",
      "create_milestone",
      "update_milestone",
      "add_milestone_member",
      "remove_milestone_member",
      "move_milestone_member",
      "reorder_milestone_members",
      // The plan layer's eleven are pinned in test/plan-surfaces.test.ts (convert_to_idea in test/plan-convert-ticket.test.ts, import_idea in test/plan-import-file-surfaces.test.ts) and, for Scaffold, in
      // test/plan-scaffold-surfaces.test.ts, against the CLI and HTTP projections of the same
      // plan, refusals and the app-only baseline reset included.
      "list_ideas",
      "get_idea",
      "list_horizons",
      "capture_idea",
      "import_idea",
      "update_idea",
      "scaffold_idea",
      "start_idea",
      "unlink_idea",
      "convert_to_idea",
      "reset_idea_baseline",
      // Goal mode: pinned in test/milestone-goal-surfaces.test.ts against `milestone criterion --json`.
      "mark_milestone_criterion",
      // Pinned in test/ticket-criterion-marks-surfaces.test.ts against `criteria --mark --json`.
      "mark_criterion",
      "get_setting",
      "set_setting",
      // STA-168: the seven queue tools are pinned in test/queue-surfaces.test.ts,
      // against the CLI and HTTP projections of the same shape.
      "list_queue",
      "overlaps",
      "overlap_decide",
      "next_task",
      "enqueue_task",
      "dequeue_task",
      "move_queue_entry",
      "reorder_queue",
      "prune_queue",
      // Autopilot runs: the six tools are pinned in test/run-surfaces.test.ts, against
      // the CLI's `staple run ... --json` payloads from the same `RunStore`.
      "start_run",
      "run_status",
      "stop_run",
      "pause_run",
      "resume_run",
      "continue_run",
      // STA-71: the cloud status projection is pinned in test/cloud-connect.test.ts
      // against the same `localCloudStatus` the CLI and HTTP surfaces render.
      //
      // STA-75 moved WHAT it returns without moving the tool: it now emits
      // `CloudSurfaceReport` verbatim — the same object `staple cloud status
      // --json` prints and `/api/cloud/status` answers — instead of a nine-field
      // literal this file used to build for itself. `test/cloud-surfaces.test.ts`
      // asserts the three payloads equal key-for-key, and `src/mcp.ts` carries an
      // `Equals<>` proof that the zod schema cannot drift from the type. No tool
      // was added: the count above is 46 before and after.
      "cloud_status",
      // Agent flows are pinned in test/flow-surfaces.test.ts, against the CLI and HTTP projections.
      "flow_read",
      "flow_write",
      // The conflict lane's two are pinned in test/conflict-surfaces.test.ts,
      // against the CLI and HTTP projections of the same record — including that
      // no surface will resolve without an explicit choice.
      "conflict_list",
      "conflict_resolve",
      // Budget ingestion is pinned in test/budget-surfaces.test.ts, against the CLI's
      // `staple budget ingest --json` payload from the same `ingestBudget`.
      "record_budget_sample",
      // Removing readings is pinned in test/budget-forget.test.ts: the MCP preview equals
      // the CLI's and the HTTP route's, all from the same `forgetBudgetSamples`.
      "forget_budget_samples",
      // Execution attempts: pinned in test/attempts-surfaces.test.ts, against the CLI's
      // `staple attempt ... --json` payload from the same `recordAttemptEvent`.
      "record_attempt_event",
      // The telemetry reads: pinned in test/telemetry-read-surfaces.test.ts, value for
      // value against `staple attempts|attempt|budget|budget history --json`.
      "list_attempts",
      "get_attempt",
      "get_budget",
      "list_budget_samples",
      // What changed since the last read: pinned in test/thread-snapshot.test.ts, the core
      // snapshot and acknowledgement, and both tools over stdio.
      "thread_snapshot",
      "mark_thread_read",
      // The In this thread card: pinned in test/mcp-views-thread.test.ts, shape, text and view.
      "show_thread",
      // Planning from the card: pinned in test/mcp-plan-view-actions.test.ts (person, visibility,
      // idempotence, refusals) and through the view in test/mcp-views-thread.test.ts.
      "capture_idea_from_view",
      "ask_question_from_view",
      "answer_question_from_view",
      // CLI/MCP parity tools: pinned in test/mcp-cli-parity.test.ts against their CLI `--json` outputs.
      "list_document_revisions",
      "check_guide",
      "list_settings",
      "dismiss_attention",
      "list_acp_usage",
      // Taking a document back: pinned in test/document-retraction-surfaces.test.ts, and the
      // card's Restore through the view in test/mcp-views-ticket.test.ts.
      "revert_document",
      "retract_document",
      "restore_document",
    ]);
    expect([...covered].sort()).toEqual([...tools].sort());
  });
});

// ------------------------------------------------------- volatile formats

describe("volatile fields keep their documented format", () => {
  it("ids are uuids and timestamps are ISO-8601 with millis and Z", () => {
    const issue = got("create").structuredContent as Record<string, unknown>;
    expect(issue.id).toMatch(UUID_RE);
    expect(issue.createdAt).toMatch(ISO_RE);
    expect(issue.updatedAt).toMatch(ISO_RE);
    const comment = got("add_comment").structuredContent as Record<string, unknown>;
    expect(comment.id).toMatch(UUID_RE);
    expect(comment.issueId).toMatch(UUID_RE);
    expect(comment.createdAt).toMatch(ISO_RE);
  });

  it("cursors are base64url and decode to a tagged payload", () => {
    expect(page1Cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursorForAssertion(page1Cursor)).toMatchObject({ k: "o" });
  });

  it("init reports an absolute dbPath under STAPLE_HOME", () => {
    const summary = got("init").structuredContent as Record<string, unknown>;
    expect(summary.dbPath).toBe(join(home, "workspaces", "contract.db"));
  });
});

// ---------------------------------------------------------- error envelopes

describe("error envelopes (MCP projection)", () => {
  const cases: Array<{ label: string; recorded: string; expected: ReturnType<typeof ERROR_CONTRACT.notFound> }> = [
    { label: "checkout conflict", recorded: "err_conflict_held", expected: ERROR_CONTRACT.checkoutConflict(CONTRACT_AGENT) },
    {
      label: "checkout refused by blockers",
      recorded: "err_conflict_blocked",
      expected: ERROR_CONTRACT.checkoutBlocked("backlog", ["CON-5"]),
    },
    { label: "revision_conflict", recorded: "err_revision", expected: ERROR_CONTRACT.revisionConflict(1) },
    { label: "duplicate", recorded: "err_duplicate", expected: ERROR_CONTRACT.duplicate("CON-3") },
    { label: "not_found", recorded: "err_not_found", expected: ERROR_CONTRACT.notFound() },
    { label: "validation (missing actor)", recorded: "err_missing_actor", expected: ERROR_CONTRACT.missingActor() },
    { label: "validation (cursor scope)", recorded: "err_cursor", expected: ERROR_CONTRACT.cursorScopeMismatch() },
  ];

  it.each(cases)("$label projects the canonical triple with isError", ({ recorded, expected }) => {
    const result = got(recorded);
    expect(result.isError).toBe(true);
    // An error result carries no structuredContent — the envelope rides the text block.
    expect(result.structuredContent).toBeUndefined();
    const envelope = mcpEnvelope(result);
    expect(tripleOf(envelope)).toEqual(expected);
    expect(typeof envelope.message).toBe("string");
    expect((envelope.message as string).length).toBeGreaterThan(0);
  });

  it.each(cases)("$label leads with a greppable ERROR(code) prose line", ({ recorded, expected }) => {
    expect(mcpErrorProse(got(recorded)).startsWith(`ERROR(${expected.code}): `)).toBe(true);
  });

  it("checkout conflict names the holder so the caller can pick another task", () => {
    const envelope = mcpEnvelope(got("err_conflict_held"));
    expect(envelope.message).toContain(CONTRACT_AGENT);
    expect(envelope.retryable).toBe(false);
  });

  it("revision_conflict is the ONLY retryable code on this surface", () => {
    const retryable = cases.filter((c) => mcpEnvelope(got(c.recorded)).retryable === true);
    expect(retryable.map((c) => c.recorded)).toEqual(["err_revision"]);
  });

  it("a missing workspace points the caller at the init tool, in protocol", async () => {
    // Fresh alias, so the lazy resolver actually tries and fails (H7).
    const result = await harness.call("list_tasks", { ws: "no-such-workspace" });
    expect(result.isError).toBe(true);
    const envelope = mcpEnvelope(result);
    expect(tripleOf(envelope)).toEqual(ERROR_CONTRACT.notFound());
    expect(envelope.message).toContain('"init"');
    expect(envelope.message).toContain("hub_overview");
  });
});
