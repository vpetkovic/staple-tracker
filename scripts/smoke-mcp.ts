/**
 * MCP stdio smoke test.
 *
 * Phase 1 — a server pinned to a workspace via STAPLE_DB: list tools -> create
 * -> checkout -> comment -> done -> events, i.e. a real agent workflow.
 * Phase 2 — a server started in a directory with NO workspace at or above it
 * and no STAPLE_DB (STA-7): it must still connect and answer tools/list, report
 * a missing workspace in-protocol, and recover via the init tool + ws targeting.
 * Phase 3 — a server with NO STAPLE_AGENT (STA-8): reads work, writes without an
 * `actor` are refused with a validation envelope instead of being attributed to a
 * placeholder, and per-call identity (plus the legacy aliases) works.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initWorkspace } from "../src/core/workspace.js";

// Absolute, because phase 2 runs a server whose cwd is somewhere else entirely.
const repoRoot = process.cwd();
const tsxCli = join(repoRoot, "node_modules/tsx/dist/cli.mjs");
const mcpEntry = join(repoRoot, "src/mcp.ts");

const home = mkdtempSync(join(tmpdir(), "staple-smoke-"));
process.env.STAPLE_HOME = home;
const ws = initWorkspace({ global: true, slug: "smoke" });
const dbPath = ws.dbPath;
ws.store.db.close();

// Phase 2 must inherit no workspace pinning from the outer shell.
const { STAPLE_DB: _outerDb, STAPLE_WS: _outerWs, ...cleanEnv } = process.env;

function startServer(options: { env: NodeJS.ProcessEnv; cwd: string }) {
  const child = spawn(process.execPath, [tsxCli, mcpEntry], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let buffer = "";
  const pending = new Map<number, (msg: any) => void>();
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)!(msg);
        pending.delete(msg.id);
      }
    }
  });
  child.stderr.on("data", () => {});

  let nextId = 1;
  function rpc(method: string, params: unknown): Promise<any> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout on ${method}`)), 15000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  async function handshake(): Promise<void> {
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "smoke", version: "0.0.0" },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  }

  return { child, rpc, handshake, kill: () => child.kill() };
}

function toolText(result: any): string {
  return result.content[0].text as string;
}

/** Structured error envelope: JSON on the line after the prose ERROR(...) line. */
function toolError(result: any): any {
  const lines = toolText(result).split("\n");
  return JSON.parse(lines[lines.length - 1] ?? "").error;
}

function assert(cond: unknown, label: string): void {
  if (!cond) throw new Error(`SMOKE FAIL: ${label}`);
  console.log(`  ok — ${label}`);
}

const pinned = startServer({
  env: { ...cleanEnv, STAPLE_DB: dbPath, STAPLE_AGENT: "smoke-agent", STAPLE_HOME: home },
  cwd: repoRoot,
});
const rpc = pinned.rpc;

const emptyDir = mkdtempSync(join(tmpdir(), "staple-smoke-empty-"));
let cold: ReturnType<typeof startServer> | undefined;
let anon: ReturnType<typeof startServer> | undefined;

try {
  await pinned.handshake();

  const tools = await rpc("tools/list", {});
  // Following work in a conversation added follow_items, unfollow_items and list_thread: 95, and
  // what changed since the last read added thread_snapshot and mark_thread_read: 97, and the In
  // this thread card added show_thread: 98, planning from the card added the app-only
  // capture_idea_from_view, ask_question_from_view and answer_question_from_view: 101, and its
  // app-only comment_from_view and edit_from_view: 103. Open in Staple's Remember on this machine
  // added the app-only set_open_destination_from_view: 104. CLI/MCP parity added
  // list_document_revisions, check_guide, list_settings, dismiss_attention and list_acp_usage: 109.
  // STA-780 added catch_up: 110.
  // Typed relations, source changes, answers, flow gates and review reconciliation bring tools/list to 119.
  // Marking any ticket's criterion added mark_criterion: 120.
  // Taking back a mistaken comment adds retract_comment and the app-only restore_comment: 122.
  // Voiding a mistake adds void_issue and the app-only void_from_view and restore_from_view: 125.
  // Taking a document back added revert_document, retract_document and the app-only restore_document: 128.
  // Agent flows added flow_read and flow_write: 130.
  // Reviews, checks and findings add record_flow_evidence: 131.
  // Recording what came of a stage adds record_flow_outcome: 132.
  // Undoing a scaffold added unscaffold_idea and the app-only unscaffold_from_view: 134.
  // Taking an actor's work back added retract_actor and the app-only retract_actor_from_view: 136.
  assert(tools.tools.length === 147, `tools/list exposes ${tools.tools.length} tools`);

  const byName = new Map<string, any>(tools.tools.map((t: any) => [t.name, t]));
  assert(
    tools.tools.every((t: any) => t.annotations?.title),
    `all ${tools.tools.length} tools carry an annotations title`,
  );
  const readOnly = tools.tools.filter((t: any) => t.annotations?.readOnlyHint === true).map((t: any) => t.name);
  assert(
    readOnly.length === 57 &&
      [
        "integration_read",
        "inbox",
        "list_tasks",
        "get_task",
        "explain_blockers",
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
        // The attention list reads what waits on a person; it changes nothing.
        "attention",
        // Catch-up briefing reads ticket, PR and local git drift facts; it changes nothing.
        "catch_up",
        // STA-172: reading a plan is as read-only as reading a task.
        "list_milestones",
        "get_milestone",
        // R6d (STA-179): so is reading registered settings.
        "list_settings",
        "get_setting",
        // R2c (STA-168): reading the plan, and asking what to take next, write
        // nothing — next_task resolves the order, it never claims anything.
        "list_queue",
        "overlaps",
        "next_task",
        // Autopilot runs: reading a run and its stop decision ends nothing.
        "run_status",
        // S5 (STA-71) and S7 (STA-73): reading whether THIS machine is connected,
        // and reading what two devices disagree about, are both local reads. The
        // cloud one is emphatically so — it makes no request and cannot be made to.
        "cloud_status",
        "conflict_list",
        // Execution telemetry: reading attempts, this machine's budget and ACP usage writes nothing.
        "list_attempts",
        "get_attempt",
        "get_budget",
        "list_budget_samples",
        "list_acp_usage",
        // Comparing the certified plans of named issues writes nothing.
        "compare_plans",
        // Nor does reading how much of a population's timing can be trusted.
        "timing_quality",
        // Nor calibration cohorts over the trusted samples.
        "calibration_cohorts",
        // Nor a forecast of completion and budget.
        "forecast",
        // MCP Apps: the about view reads the server and the workspace's counts.
        "show_about",
        // MCP Apps: the ticket card reads one ticket.
        "show_ticket",
        // MCP Apps: the progress view reads one ticket's attempt, and polls itself with it.
        "show_progress",
        // MCP Apps: the queue view reads the effective queue in lanes.
        "show_queue",
        // What a conversation follows: a read of this machine's hub and the items' rows.
        "list_thread",
        // Reading ideas and horizons writes nothing.
        "list_ideas",
        "get_idea",
        "list_horizons",
        // What changed on a conversation's followed items: the tracker is never written.
        "thread_snapshot",
        // The In this thread card: the same read, drawn as a view.
        "show_thread",
        // Source changes and coordination flow gates are pure reads.
        "source_change",
        "check_flow_gate",
        // What voiding a mistake would take; only the person's click voids.
        "void_issue",
        "unscaffold_idea",
        "retract_actor",
        // Agent flows: every read of them.
        "flow_read",
        "list_plugins", "get_plugin", "plugin_doctor", "run_plugin_read_command",
      ].every((n) => readOnly.includes(n)),
    `exactly the 57 read-only tools flagged readOnlyHint (${readOnly.join(", ")})`,
  );
  // A host decides from these hints whether to ask a person first, including for a tool a
  // view's button calls through it.
  assert(
    tools.tools.every(
      (t: any) =>
        typeof t.annotations?.readOnlyHint === "boolean" &&
        (t.annotations.readOnlyHint || typeof t.annotations.destructiveHint === "boolean"),
    ),
    `all ${tools.tools.length} tools state readOnlyHint, and every write states destructiveHint`,
  );

  // MCP Apps: the views are ui:// resources, a view tool links to its view on the tool and
  // on the result, and its text content still answers a host that renders no views.
  const resources = (await rpc("resources/list", {})).resources;
  assert(
    ["ui://staple/about", "ui://staple/ticket", "ui://staple/progress", "ui://staple/queue", "ui://staple/thread"].every((uri) =>
      resources.some((r: any) => r.uri === uri && r.mimeType === "text/html;profile=mcp-app"),
    ),
    `resources/list lists the about, ticket, progress, queue and thread views as MCP Apps resources (${resources.map((r: any) => r.uri).join(", ")})`,
  );
  const queueHtml = (await rpc("resources/read", { uri: "ui://staple/queue" })).contents[0];
  assert(
    queueHtml.mimeType === "text/html;profile=mcp-app" &&
      /^<!doctype html>/i.test(queueHtml.text) &&
      !/<script\b[^>]*\bsrc=|<link\b[^>]*\bhref=/i.test(queueHtml.text),
    `resources/read returns the queue view as one self-contained HTML file (${queueHtml.text.length} chars)`,
  );
  assert(
    byName.get("show_queue")._meta?.ui?.resourceUri === "ui://staple/queue" &&
      byName.get("show_queue")._meta?.["ui/resourceUri"] === "ui://staple/queue" &&
      ["inbox", "list_queue"].every((name) => byName.get(name)._meta === undefined),
    "show_queue declares the queue view (both _meta spellings); inbox and list_queue draw none",
  );
  assert(
    byName.get("show_thread")._meta?.ui?.resourceUri === "ui://staple/thread" &&
      byName.get("show_thread")._meta?.["ui/resourceUri"] === "ui://staple/thread" &&
      byName.get("thread_snapshot")._meta?.ui === undefined &&
      byName.get("list_thread")._meta?.ui === undefined,
    "show_thread declares the thread view (both _meta spellings); thread_snapshot and list_thread draw none",
  );
  const progressHtml = (await rpc("resources/read", { uri: "ui://staple/progress" })).contents[0];
  assert(
    progressHtml.mimeType === "text/html;profile=mcp-app" &&
      /^<!doctype html>/i.test(progressHtml.text) &&
      !/<script\b[^>]*\bsrc=|<link\b[^>]*\bhref=/i.test(progressHtml.text),
    `resources/read returns the progress view as one self-contained HTML file (${progressHtml.text.length} chars)`,
  );
  assert(
    byName.get("show_progress")._meta?.ui?.resourceUri === "ui://staple/progress" &&
      byName.get("show_progress")._meta?.["ui/resourceUri"] === "ui://staple/progress",
    "show_progress declares the progress view (both _meta spellings)",
  );
  const ticketHtml = (await rpc("resources/read", { uri: "ui://staple/ticket" })).contents[0];
  assert(
    ticketHtml.mimeType === "text/html;profile=mcp-app" &&
      /^<!doctype html>/i.test(ticketHtml.text) &&
      !/<script\b[^>]*\bsrc=|<link\b[^>]*\bhref=/i.test(ticketHtml.text),
    `resources/read returns the ticket view as one self-contained HTML file (${ticketHtml.text.length} chars)`,
  );
  assert(
    ["show_ticket", "checkout_task"].every(
      (name) =>
        byName.get(name)._meta?.ui?.resourceUri === "ui://staple/ticket" &&
        byName.get(name)._meta?.["ui/resourceUri"] === "ui://staple/ticket",
    ) && byName.get("get_task")._meta === undefined,
    "show_ticket and checkout_task declare the ticket view (both _meta spellings); get_task draws none",
  );
  const aboutHtml = (await rpc("resources/read", { uri: "ui://staple/about" })).contents[0];
  assert(
    aboutHtml.mimeType === "text/html;profile=mcp-app" &&
      /^<!doctype html>/i.test(aboutHtml.text) &&
      !/<script\b[^>]*\bsrc=|<link\b[^>]*\bhref=/i.test(aboutHtml.text),
    `resources/read returns the about view as one self-contained HTML file (${aboutHtml.text.length} chars)`,
  );
  assert(
    byName.get("show_about")._meta?.ui?.resourceUri === "ui://staple/about" &&
      byName.get("show_about")._meta?.["ui/resourceUri"] === "ui://staple/about",
    "show_about declares its view (both _meta spellings)",
  );
  const about = await rpc("tools/call", { name: "show_about", arguments: {} });
  assert(
    about._meta?.ui?.resourceUri === "ui://staple/about" &&
      about.structuredContent?.workspace?.slug === "smoke" &&
      toolText(about).startsWith("staple ") &&
      toolText(about).includes("Workspace smoke"),
    "show_about's result carries its view and answers in text for hosts without views",
  );
  assert(byName.get("checkout_task").annotations.idempotentHint === true, "checkout_task flagged idempotent");
  // Removing budget readings takes rows out of hub.db: destructive, and not idempotent
  // (a second call finds nothing and is refused with not_found).
  assert(
    byName.get("forget_budget_samples").annotations.destructiveHint === true &&
      byName.get("forget_budget_samples").annotations.idempotentHint === false &&
      byName.get("forget_budget_samples").annotations.readOnlyHint === false,
    "forget_budget_samples is flagged destructive and not idempotent",
  );
  assert(
    byName.get("update_task").annotations.destructiveHint === false,
    "update_task is not flagged destructive",
  );
  /**
   * C1: the claim tools CAN revoke another agent's claim (steal_if_idle_seconds /
   * if_idle_seconds), which is not an additive update, so both must own the
   * destructive flag. checkout_task stays idempotent alongside it — repeating the
   * same steal is absorbed by the crash-recovery re-claim branch.
   */
  assert(
    byName.get("checkout_task").annotations.destructiveHint === true &&
      byName.get("release_task").annotations.destructiveHint === true,
    "claim tools are flagged destructive (they can revoke another agent's claim)",
  );
  assert(
    byName.get("checkout_task").inputSchema.properties.steal_if_idle_seconds !== undefined &&
      byName.get("release_task").inputSchema.properties.if_idle_seconds !== undefined,
    "claim tools expose the explicit stale-takeover parameters",
  );

  const created = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "create_task",
      arguments: { title: "Smoke: implement feature", assignee: "smoke-agent", priority: "high" },
    })),
  );
  assert(created.identifier === "SMO-3", `create_task minted ${created.identifier}`);
  assert(
    created.replayed === false && created.createdBy === "smoke-agent",
    "fresh create is replayed:false and attributed to STAPLE_AGENT",
  );

  const keyed = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "create_task",
      arguments: { title: "Smoke: idempotent create", idempotency_key: "smoke-key", actor: "actor-x" },
    })),
  );
  assert(
    keyed.createdBy === "actor-x" && keyed.replayed === false,
    "per-call actor overrides STAPLE_AGENT on create_task",
  );
  const keyedReplay = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "create_task",
      arguments: { title: "Smoke: idempotent create (retried)", idempotency_key: "smoke-key" },
    })),
  );
  assert(
    keyedReplay.replayed === true && keyedReplay.identifier === keyed.identifier,
    "idempotent create replay is visible as replayed:true",
  );

  const claimedResult = await rpc("tools/call", { name: "checkout_task", arguments: { ref: "SMO-3" } });
  const claimed = JSON.parse(toolText(claimedResult));
  assert(claimed.status === "in_progress" && claimed.checkoutAgent === "smoke-agent", "checkout claims atomically");

  assert(
    claimedResult.structuredContent?.identifier === "SMO-3" &&
      claimedResult.structuredContent.status === "in_progress",
    "checkout_task emits structuredContent (validated against its outputSchema)",
  );
  assert(
    JSON.stringify(claimedResult.structuredContent) === JSON.stringify(claimed),
    "structuredContent matches the text block payload",
  );
  assert(!toolText(claimedResult).includes("\n  "), "text block is compact, not pretty-printed");
  assert(
    claimedResult._meta?.ui?.resourceUri === "ui://staple/ticket" && claimedResult.structuredContent?.ticket?.identifier === "SMO-3",
    "checkout_task's result carries the ticket view and the card it draws",
  );

  const shownTicket = await rpc("tools/call", { name: "show_ticket", arguments: { ref: "SMO-3" } });
  assert(
    shownTicket._meta?.ui?.resourceUri === "ui://staple/ticket" &&
      shownTicket.structuredContent?.ticket?.identifier === "SMO-3" &&
      shownTicket.structuredContent.ticket.attempt?.agent === "smoke-agent" &&
      toolText(shownTicket).startsWith("SMO-3 Smoke: implement feature\n"),
    "show_ticket answers with the card and in text for hosts without views",
  );
  await rpc("tools/call", { name: "record_attempt_event", arguments: { ref: "SMO-3", event: "milestone", label: "Smoke milestone" } });
  const shownProgress = await rpc("tools/call", { name: "show_progress", arguments: { ref: "SMO-3" } });
  assert(
    shownProgress._meta?.ui?.resourceUri === "ui://staple/progress" &&
      shownProgress.structuredContent?.progress?.live === true &&
      shownProgress.structuredContent.progress.timeline.some((entry: any) => entry.kind === "milestone" && entry.text === "Smoke milestone") &&
      toolText(shownProgress).includes("Smoke milestone"),
    "show_progress answers with the live timeline, and lists the milestone in text for hosts without views",
  );
  const shownQueue = await rpc("tools/call", { name: "show_queue", arguments: {} });
  const nextForQueue = await rpc("tools/call", { name: "next_task", arguments: {} });
  assert(
    shownQueue._meta?.ui?.resourceUri === "ui://staple/queue" &&
      shownQueue.structuredContent?.queue?.inProgress?.some((row: any) => row.identifier === "SMO-3" && row.milestoneCount === 1) &&
      shownQueue.structuredContent.queue.next === (nextForQueue.structuredContent?.next?.identifier ?? null) &&
      toolText(shownQueue).startsWith("Queue (advisory)") &&
      toolText(shownQueue).includes("In progress:"),
    "show_queue answers with the lanes (its head is next_task's next), and lists them in text for hosts without views",
  );

  const conflict = await rpc("tools/call", {
    name: "checkout_task",
    arguments: { ref: "SMO-3", agent: "other-agent" },
  });
  assert(conflict.isError && toolText(conflict).includes("Pick a different task"), "second claim conflicts with guidance");

  const conflictError = toolError(conflict);
  assert(conflictError.code === "conflict", "checkout conflict carries code conflict");
  assert(conflictError.retryable === false, "checkout conflict is not retryable");
  assert(
    conflictError.detail.currentStatus === "in_progress" &&
      conflictError.detail.heldBy === "smoke-agent" &&
      Array.isArray(conflictError.detail.blockers),
    "checkout conflict detail exposes currentStatus/heldBy/blockers",
  );

  await rpc("tools/call", {
    name: "put_document",
    arguments: { ref: "SMO-3", key: "plan", body: "# plan\n- step 1" },
  });
  const staleDoc = await rpc("tools/call", {
    name: "put_document",
    arguments: { ref: "SMO-3", key: "plan", body: "# stale", base_revision: 0 },
  });
  assert(staleDoc.isError && toolText(staleDoc).includes("revision_conflict"), "stale document write rejected");

  const staleError = toolError(staleDoc);
  assert(
    staleError.code === "revision_conflict" && staleError.detail.currentRevision === 1,
    "stale write detail exposes currentRevision",
  );
  assert(staleError.retryable === true, "revision_conflict is retryable (re-read and merge)");

  const dup = await rpc("tools/call", {
    name: "create_task",
    arguments: { title: "Smoke: implement feature" },
  });
  const dupError = toolError(dup);
  assert(
    dupError.code === "duplicate" && dupError.detail.identifier === "SMO-3" && dupError.retryable === false,
    "duplicate detail exposes the colliding identifier",
  );

  const missing = await rpc("tools/call", { name: "get_task", arguments: { ref: "SMO-999" } });
  const missingError = toolError(missing);
  assert(
    missingError.code === "not_found" && missingError.retryable === false && !("detail" in missingError),
    "not_found envelope omits detail and is not retryable",
  );

  const commentResult = await rpc("tools/call", {
    name: "add_comment",
    arguments: { ref: "SMO-3", body: "done with step 1", idempotency_key: "c-1", actor: "commenter" },
  });
  const comment = JSON.parse(toolText(commentResult));
  assert(
    comment.author === "commenter" && comment.replayed === false && comment.idempotencyKey === "c-1",
    "add_comment honours actor and reports a fresh write",
  );
  assert(
    commentResult.structuredContent?.id === comment.id,
    "add_comment emits structuredContent (validated against its new outputSchema)",
  );
  const commentRetry = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "add_comment",
      arguments: { ref: "SMO-3", body: "a retry with a different body", idempotency_key: "c-1" },
    })),
  );
  assert(
    commentRetry.replayed === true &&
      commentRetry.id === comment.id &&
      commentRetry.body === comment.body,
    "same idempotency_key replays the original comment instead of double-posting",
  );
  // The holder hands its ticket on only with a current worklog.
  const unlogged = await rpc("tools/call", { name: "update_task", arguments: { ref: "SMO-3", status: "done" } });
  assert(
    unlogged.isError && toolError(unlogged).code === "validation" && toolText(unlogged).includes("staple checkpoint SMO-3"),
    "the holder's handoff without a worklog is refused, naming the checkpoint",
  );
  await rpc("tools/call", { name: "checkpoint", arguments: { ref: "SMO-3", done: "Smoke-tested the tools.", next: "none", filesTouched: "none" } });
  const updated = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "update_task",
      arguments: { ref: "SMO-3", status: "done", comment: "shipping" },
    })),
  );
  assert(updated.status === "done" && updated.completedAt, "update_task done stamps completedAt");

  // The explicit estimate write: no status restated, and a repeat is a stated no-op.
  assert(
    byName.get("set_estimate").annotations.idempotentHint === true &&
      byName.get("set_estimate").annotations.destructiveHint === false,
    "set_estimate is flagged idempotent and not destructive",
  );
  const estimated = JSON.parse(
    toolText(await rpc("tools/call", { name: "set_estimate", arguments: { ref: "SMO-3", estimate_seconds: 5400 } })),
  );
  assert(
    estimated.status === "done" &&
      estimated.estimatedSeconds === 5400 &&
      estimated.estimateChange?.changed === true &&
      estimated.estimateChange.from === null,
    "set_estimate sets the estimate without touching the status",
  );
  const estimatedAgain = JSON.parse(
    toolText(await rpc("tools/call", { name: "set_estimate", arguments: { ref: "SMO-3", estimate_seconds: 5400 } })),
  );
  assert(
    estimatedAgain.estimateChange?.changed === false && estimatedAgain.updatedAt === estimated.updatedAt,
    "the identical set_estimate is a no-op that says changed: false",
  );

  const eventsResult = await rpc("tools/call", { name: "events_since", arguments: { since: 0 } });
  const events = JSON.parse(toolText(eventsResult));
  const kinds = events.map((e: any) => e.kind);
  assert(kinds.includes("checkout") && kinds.includes("status_changed"), `event log carries ${kinds.length} events`);

  assert(
    Array.isArray(eventsResult.structuredContent?.items) &&
      eventsResult.structuredContent.items.length === events.length,
    "array payloads wrap as structuredContent.items (text block stays a bare array)",
  );

  const inboxResult = await rpc("tools/call", { name: "inbox", arguments: { assignee: "smoke-agent" } });
  const inbox = JSON.parse(toolText(inboxResult));
  assert(inbox.ready.length === 0, "inbox empty for this agent after completion");
  assert(
    Array.isArray(inboxResult.structuredContent?.ready) &&
      Array.isArray(inboxResult.structuredContent.blocked),
    "inbox structuredContent satisfies its outputSchema",
  );

  assert(
    inbox.hasMore === false && inbox.nextCursor === null,
    "inbox reports the end of the list (hasMore false, nextCursor null)",
  );

  // ── pagination + get_task parity (STA-10) ─────────────────────────────────
  for (const n of [1, 2, 3]) {
    await rpc("tools/call", {
      name: "create_task",
      arguments: { title: `Smoke: page filler ${n}` },
    });
  }

  const unpaged = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "list_tasks",
      arguments: { include_resolved: true, limit: 200 },
    })),
  );
  assert(
    Array.isArray(unpaged.items) && unpaged.hasMore === false && unpaged.nextCursor === null,
    `list_tasks returns {items, nextCursor, hasMore} (${unpaged.items.length} items)`,
  );

  const walked: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  for (;;) {
    const args: Record<string, unknown> = { include_resolved: true, limit: 2 };
    if (cursor) args.cursor = cursor;
    const result = await rpc("tools/call", { name: "list_tasks", arguments: args });
    const page = JSON.parse(toolText(result));
    assert(
      JSON.stringify(result.structuredContent) === JSON.stringify(page),
      `page ${pages + 1}: structuredContent matches the text block (validated against outputSchema)`,
    );
    walked.push(...page.items.map((i: any) => i.identifier));
    pages += 1;
    if (!page.hasMore) {
      assert(page.nextCursor === null, "the last page has hasMore false and nextCursor null");
      break;
    }
    assert(typeof page.nextCursor === "string" && page.items.length === 2, "a full page carries a cursor");
    cursor = page.nextCursor;
    if (pages > 20) throw new Error("SMOKE FAIL: pagination did not terminate");
  }
  assert(
    walked.length === unpaged.items.length &&
      new Set(walked).size === walked.length &&
      JSON.stringify(walked) === JSON.stringify(unpaged.items.map((i: any) => i.identifier)),
    `paging ${pages} pages of 2 reproduces the unpaged list exactly, no dupes or gaps`,
  );

  const firstCursor = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "list_tasks",
      arguments: { include_resolved: true, limit: 2 },
    })),
  ).nextCursor;
  const wrongScope = await rpc("tools/call", {
    name: "list_tasks",
    arguments: { include_resolved: true, limit: 2, cursor: firstCursor, assignee: "somebody-else" },
  });
  assert(
    wrongScope.isError && toolError(wrongScope).code === "validation",
    "a cursor replayed against different filters is refused, not silently mis-paged",
  );
  const garbage = await rpc("tools/call", {
    name: "list_tasks",
    arguments: { cursor: "definitely-not-a-cursor" },
  });
  assert(
    garbage.isError && toolError(garbage).code === "validation",
    "a forged cursor is refused with a validation envelope",
  );

  const firstComments = JSON.parse(
    toolText(await rpc("tools/call", { name: "list_comments", arguments: { ref: "SMO-3", limit: 1 } })),
  );
  assert(
    firstComments.items.length === 1 && firstComments.hasMore === true,
    "list_comments paginates with the same {items, nextCursor, hasMore} shape",
  );
  const restComments = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "list_comments",
      arguments: { ref: "SMO-3", limit: 1, cursor: firstComments.nextCursor },
    })),
  );
  assert(
    restComments.items.length === 1 &&
      restComments.hasMore === false &&
      restComments.items[0].id !== firstComments.items[0].id,
    "the second comment page continues where the first stopped",
  );

  const contextResult = await rpc("tools/call", { name: "get_task", arguments: { ref: "SMO-3" } });
  const context = JSON.parse(toolText(contextResult));
  assert(
    Array.isArray(context.crossBlockers),
    "get_task carries crossBlockers (the field the web UI has always had)",
  );
  assert(
    // The plan and the worklog checkpointed before the handoff.
    context.documents.length === 2 && context.documents.every((doc: { body?: string }) => doc.body === undefined),
    "get_task returns document metadata only by default",
  );
  const withDocs = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "get_task",
      arguments: { ref: "SMO-3", include_documents: true },
    })),
  );
  assert(
    withDocs.documents.find((doc: { key: string }) => doc.key === "plan")?.body.startsWith("# plan"),
    "include_documents inlines the current document body",
  );

  const hubPaged = JSON.parse(
    toolText(await rpc("tools/call", { name: "hub_overview", arguments: { events_limit: 5 } })),
  );
  assert(
    Array.isArray(hubPaged.hubEvents.items) &&
      hubPaged.hubEvents.hasMore === false &&
      hubPaged.hubEvents.nextCursor === null,
    "hub_overview nests its event log as a page",
  );

  // ── the workspace vocabulary (STA-140) ────────────────────────────────────
  const seededStatuses = JSON.parse(
    toolText(await rpc("tools/call", { name: "list_statuses", arguments: {} })),
  ).statuses;
  assert(
    seededStatuses.map((s: any) => s.id).join(",") ===
      "backlog,todo,in_progress,in_review,awaiting_approval,done,blocked,cancelled",
    "list_statuses returns the seeded eight in seed order",
  );
  assert(
    seededStatuses.find((s: any) => s.id === "awaiting_approval")?.category === "gated",
    "the seeded approval-gate status is in the gated category, which is where its behaviour lives",
  );
  assert(
    seededStatuses.every((s: any) => typeof s.category === "string" && s.isBuiltin === true),
    "every seeded status carries a category and is flagged built-in",
  );
  const seededKinds = JSON.parse(
    toolText(await rpc("tools/call", { name: "list_kinds", arguments: {} })),
  ).kinds;
  assert(
    seededKinds.map((k: any) => k.id).join(",") === "epic,task,bug,chore,spike,idea,milestone",
    "list_kinds returns the seeded kind vocabulary",
  );

  // Planning is part of every workspace: no switch to read or set, and its tools answer at once.
  const planningFlag = await rpc("tools/call", { name: "get_setting", arguments: { key: "features.planning" } });
  assert(planningFlag.isError === true, "features.planning is no setting");
  for (const name of ["list_ideas", "list_horizons"]) {
    assert(!byName.get(name).description.includes("features.planning"), `${name} names no feature gate`);
    const answered = await rpc("tools/call", { name, arguments: {} });
    assert(answered.isError !== true, `${name} answers in a new workspace`);
  }

  // ── registered workspace settings (R6d, STA-179) ──────────────────────────
  const policyBefore = JSON.parse(
    toolText(await rpc("tools/call", { name: "get_setting", arguments: { key: "queue.policy" } })),
  );
  assert(
    policyBefore.value === "advisory" && policyBefore.source === "default" && policyBefore.scope === "workspace",
    "get_setting answers queue.policy = advisory from the default until something is stored",
  );
  const policyAfter = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "set_setting",
      arguments: { key: "queue.policy", value: "strict", actor: "smoke-agent" },
    })),
  );
  assert(
    policyAfter.value === "strict" && policyAfter.source === "workspace",
    "set_setting answers the new value with source workspace",
  );
  const policyRefused = await rpc("tools/call", {
    name: "set_setting",
    arguments: { key: "queue.policy", value: "lenient", actor: "smoke-agent" },
  });
  assert(
    policyRefused.isError === true && toolText(policyRefused).includes("must be one of advisory, strict"),
    "set_setting refuses a value outside the queue contract, naming the two it takes",
  );
  await rpc("tools/call", { name: "set_setting", arguments: { key: "queue.policy", value: "advisory", actor: "smoke-agent" } });

  // ── the pickup queue (R2c, STA-168) ───────────────────────────────────────
  const emptyQueue = JSON.parse(toolText(await rpc("tools/call", { name: "list_queue", arguments: {} })));
  assert(
    emptyQueue.revision === 0 && emptyQueue.entries.length === 0 && Array.isArray(emptyQueue.effective),
    "list_queue answers an empty plan at revision 0 with the unqueued band already resolved",
  );
  const enqueued = JSON.parse(
    toolText(await rpc("tools/call", { name: "enqueue_task", arguments: { ref: "SMO-3", all: true, actor: "smoke-agent" } })),
  );
  assert(
    enqueued.revision === 1 && enqueued.entries[0].identifier === "SMO-3" && enqueued.replayed === false,
    "enqueue_task puts SMO-3 in the plan and bumps the revision once",
  );
  const replayed = JSON.parse(
    toolText(await rpc("tools/call", { name: "enqueue_task", arguments: { ref: "SMO-3", all: true, actor: "smoke-agent" } })),
  );
  assert(
    replayed.replayed === true && replayed.revision === 1,
    "enqueueing a present issue with no position is an idempotent replay, not a second entry",
  );
  const nextRow = JSON.parse(
    toolText(await rpc("tools/call", { name: "next_task", arguments: { actor: "smoke-agent" } })),
  );
  assert(
    nextRow.revision === 1 && (nextRow.next === null || typeof nextRow.next.position === "number"),
    "next_task answers the plan revision and a positioned row (or nothing eligible)",
  );
  const staleQueue = await rpc("tools/call", {
    name: "dequeue_task",
    arguments: { ref: "SMO-3", base_revision: 0, actor: "smoke-agent" },
  });
  assert(
    staleQueue.isError === true && toolError(staleQueue).code === "revision_conflict" && toolError(staleQueue).retryable === true,
    "a stale base_revision is the one retryable refusal, and the order stands",
  );
  const dequeued = JSON.parse(
    toolText(await rpc("tools/call", { name: "dequeue_task", arguments: { ref: "SMO-3", all: true, actor: "smoke-agent" } })),
  );
  assert(
    dequeued.entries.length === 0 && dequeued.revision === 2,
    "dequeue_task empties the plan and bumps the revision",
  );

  // ── issue kinds on the wire (STA-124) ─────────────────────────────────────
  const aBug = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "create_task",
      arguments: { title: "Smoke defect", kind: "bug", actor: "smoke-agent" },
    })),
  );
  assert(aBug.kind === "bug", "create_task accepts a kind and returns it");
  const plain = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "create_task",
      arguments: { title: "Smoke plain work", actor: "smoke-agent" },
    })),
  );
  assert(plain.kind === "task", "create_task defaults the kind to task");

  const promoted = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "update_task",
      arguments: { ref: plain.identifier, kind: "epic", actor: "smoke-agent" },
    })),
  );
  assert(promoted.kind === "epic", "update_task re-declares the kind");

  const bugs = JSON.parse(
    toolText(await rpc("tools/call", { name: "list_tasks", arguments: { kind: ["bug"] } })),
  ).items;
  assert(
    bugs.length === 1 && bugs[0].identifier === aBug.identifier && bugs[0].kind === "bug",
    "list_tasks filters by kind and returns it on the summary row",
  );

  const fetchedKind = JSON.parse(
    toolText(await rpc("tools/call", { name: "get_task", arguments: { ref: aBug.identifier } })),
  ).issue.kind;
  assert(fetchedKind === "bug", "get_task returns the kind");

  // ── a parent closes itself when its last child lands (STA-153) ────────────
  const epic = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "create_task",
      arguments: { title: "Smoke epic", kind: "epic", actor: "smoke-agent" },
    })),
  );
  const onlyChild = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "create_task",
      arguments: { title: "Smoke epic child", parent: epic.identifier, actor: "smoke-agent" },
    })),
  );
  await rpc("tools/call", {
    name: "update_task",
    arguments: { ref: onlyChild.identifier, status: "done", actor: "smoke-agent" },
  });
  const closedEpic = JSON.parse(
    toolText(await rpc("tools/call", { name: "get_task", arguments: { ref: epic.identifier } })),
  ).issue;
  assert(
    closedEpic.status === "done" && closedEpic.completedAt,
    "the last child landing closes the epic on the wire, with completedAt",
  );
  // The certified plan of that epic: one unit, unplanned, so no labor and no path, never 0.
  const compared = JSON.parse(
    toolText(await rpc("tools/call", { name: "compare_plans", arguments: { refs: [epic.identifier] } })),
  );
  assert(
    compared.plans.length === 1 &&
      compared.plans[0].ref === epic.identifier &&
      compared.plans[0].labor.seconds === null &&
      compared.plans[0].coverage.unplanned === 1 &&
      compared.plans[0].criticalPath.missing.includes("no_plan") &&
      Array.isArray(compared.overlaps),
    "compare_plans reports labor, coverage and the path of a named epic, null rather than 0 when unplanned",
  );
  // The epic's one leaf went to done without ever starting: one eligible record, missing.
  const quality = JSON.parse(
    toolText(await rpc("tools/call", { name: "timing_quality", arguments: { parent: epic.identifier } })),
  );
  const qualityExcluded = JSON.parse(
    toolText(await rpc("tools/call", { name: "timing_quality", arguments: { parent: epic.identifier, exclude: ["missing"] } })),
  );
  assert(
    quality.population.eligible === 1 &&
      quality.work.counts.missing === 1 &&
      quality.work.coverage.missing === 1 &&
      quality.items.length === 1 &&
      quality.items[0].identifier === onlyChild.identifier &&
      quality.items[0].work.state === "missing" &&
      quality.items[0].work.reasons[0] === "never_started" &&
      qualityExcluded.items.length === 0 &&
      qualityExcluded.excluded.count === 1 &&
      qualityExcluded.work.counts.missing === 1,
    "timing_quality gives each record one state, coverage over the eligible leaves, and excludes explicitly without moving the counts",
  );
  // Nothing beneath the epic was worked, so nothing is a calibration sample: the read says
  // so, still names its snapshot, and refuses an approximate set.
  const calibration = JSON.parse(toolText(await rpc("tools/call", { name: "calibration_cohorts", arguments: { parent: epic.identifier, for: [epic.identifier] } })));
  const approximateSet = await rpc("tools/call", { name: "calibration_cohorts", arguments: { include: ["approximate"] } });
  assert(
    calibration.sets.length === 1 &&
      calibration.sets[0].set === "exact" &&
      calibration.sets[0].samples === 0 &&
      calibration.items.length === 0 &&
      typeof calibration.missing.items === "string" &&
      /^calibration2:[0-9a-f]{32}$/.test(calibration.snapshot.id) &&
      calibration.method.minSamples === 5 &&
      calibration.method.confidence === 0.9 &&
      calibration.forecasts.length === 1 &&
      calibration.forecasts[0].seconds === null &&
      calibration.forecasts[0].warnings.includes("no_samples") &&
      approximateSet.isError === true &&
      toolError(approximateSet).code === "validation",
    "calibration_cohorts reads trusted samples only, names its snapshot, forecasts with the reason it has no seconds, and refuses an approximate set",
  );
  // The epic's only unit is done: nothing is left, which reads 0 and certain, not unknown. The
  // budget half, apart, reads this scratch home's missing budget with the contract's reason.
  const forecast = JSON.parse(toolText(await rpc("tools/call", { name: "forecast", arguments: { ref: epic.identifier } })));
  const badReserve = await rpc("tools/call", { name: "forecast", arguments: { ref: epic.identifier, reserve: "120%" } });
  assert(
    /^forecast2:[0-9a-f]{32}$/.test(forecast.snapshot.id) &&
      /^calibration2:[0-9a-f]{32}$/.test(forecast.snapshot.calibration.id) &&
      forecast.completion.units.done === forecast.completion.units.total &&
      forecast.completion.labor.expectedSeconds === 0 &&
      forecast.completion.labor.partial === false &&
      forecast.completion.path.expectedSeconds === 0 &&
      forecast.completion.confidence.label === "high" &&
      forecast.budget.missing.accounts === "source_unavailable" &&
      forecast.budget.machineLocal === true &&
      forecast.budget.reserve.source === "provisional_default" &&
      Array.isArray(forecast.budget.accounts) &&
      badReserve.isError === true &&
      toolError(badReserve).code === "validation",
    "forecast keeps completion and budget apart, reads nothing left as 0, names its snapshots, reads a missing budget with its reason, and refuses a reserve over 100%",
  );
  const epicEvents = JSON.parse(
    toolText(await rpc("tools/call", { name: "events_since", arguments: { since: 0 } })),
  ).filter((e: any) => e.payload?.identifier === epic.identifier);
  assert(
    epicEvents.some((e: any) => e.kind === "children_complete"),
    "children_complete still wakes the epic's owner for the summary",
  );
  assert(
    epicEvents.some((e: any) => e.kind === "status_changed" && e.payload.derived === "children_resolved"),
    "the automatic close is marked derived on the event log",
  );

  // A kind the code has never heard of, added at runtime — the whole point of
  // the schema being z.string() rather than z.enum.
  await rpc("tools/call", {
    name: "update_kinds",
    arguments: { ops: [{ op: "add", id: "milestone", label: "Milestone" }] },
  });
  const ga = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "create_task",
      arguments: { title: "Smoke GA", kind: "milestone", actor: "smoke-agent" },
    })),
  );
  assert(ga.kind === "milestone", "a configured custom kind survives create_task's output schema");

  const added = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "update_statuses",
      arguments: {
        ops: [{ op: "add", id: "needs_qa", category: "review", after: "in_review" }],
      },
    })),
  ).statuses;
  assert(
    added.map((s: any) => s.id).indexOf("needs_qa") === 4,
    "update_statuses places an added status exactly after the one named by `after`",
  );

  // The added status is a first-class one immediately: update_task takes it.
  const parked = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "update_task",
      arguments: { ref: "SMO-4", status: "needs_qa" },
    })),
  );
  assert(
    parked.status === "needs_qa",
    "a status added at runtime is accepted by update_task like any other",
  );

  // Guard 1: a status rows still carry cannot vanish out from under them.
  const refusedRemove = await rpc("tools/call", {
    name: "update_statuses",
    arguments: { ops: [{ op: "remove", id: "needs_qa" }] },
  });
  assert(
    refusedRemove.isError && toolError(refusedRemove).code === "conflict",
    "removing a status issues still carry is refused without migrateTo",
  );

  // Guard 2: the LAST status of a category staple writes into is never removable,
  // whether or not anything currently carries it.
  const refusedLast = await rpc("tools/call", {
    name: "update_statuses",
    arguments: { ops: [{ op: "remove", id: "backlog", migrateTo: "todo" }] },
  });
  assert(
    refusedLast.isError && toolError(refusedLast).code === "validation",
    "removing the only status of a required category is refused outright",
  );

  const migratedRemove = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "update_statuses",
      arguments: { ops: [{ op: "remove", id: "needs_qa", migrateTo: "todo" }] },
    })),
  ).statuses;
  assert(
    !migratedRemove.some((s: any) => s.id === "needs_qa"),
    "remove --migrate-to drops the status and the list comes back without it",
  );
  assert(
    JSON.parse(toolText(await rpc("tools/call", { name: "get_task", arguments: { ref: "SMO-4" } })))
      .issue.status === "todo",
    "every issue that carried the removed status was migrated onto the target",
  );

  const renamedKinds = JSON.parse(
    toolText(await rpc("tools/call", {
      name: "update_kinds",
      arguments: { ops: [{ op: "rename", id: "spike", label: "Spike / Research" }] },
    })),
  ).kinds;
  assert(
    renamedKinds.find((k: any) => k.id === "spike").label === "Spike / Research",
    "update_kinds renames in place, keeping the id",
  );

  // STAPLE_DB pins this server, so ws targeting must not escape it (existing
  // resolveWorkspace precedence) — and must not open a second handle either.
  const pinnedWs = await rpc("tools/call", { name: "inbox", arguments: { ws: "smoke" } });
  assert(!pinnedWs.isError, "ws-targeted call on a STAPLE_DB-pinned server still resolves");

  // ── Phase 2: cold start where no workspace exists (STA-7) ──────────────────
  console.log("  -- phase 2: cold start in a workspace-less directory --");
  cold = startServer({
    env: { ...cleanEnv, STAPLE_AGENT: "cold-agent", STAPLE_HOME: home },
    cwd: emptyDir,
  });
  await cold.handshake();

  const coldTools = await cold.rpc("tools/list", {});
  assert(
    coldTools.tools.length === tools.tools.length && coldTools.tools.length === 147,
    `server connects and lists ${coldTools.tools.length} tools with no workspace anywhere above cwd`,
  );

  const coldByName = new Map<string, any>(coldTools.tools.map((t: any) => [t.name, t]));
  const initTool = coldByName.get("init");
  assert(initTool !== undefined, "init tool is exposed");
  assert(
    initTool.annotations.readOnlyHint === false && initTool.annotations.idempotentHint === true,
    "init is annotated not-read-only and idempotent",
  );

  const wsTargetable = coldTools.tools
    .filter((t: any) => t.inputSchema?.properties?.ws)
    .map((t: any) => t.name);
  // STA-140 added list_statuses / list_kinds / update_statuses / update_kinds,
  // STA-143 added gate_task / approve_task / request_changes, STA-172 the eight
  // milestone tools, STA-179 get_setting / set_setting and STA-168 the seven
  // queue tools. All of them act on ONE workspace — a queue belongs to one
  // workspace file and references only its own issues — so all of them take `ws`
  // like every other workspace tool. Execution attempts added record_attempt_event: 41,
  // and it routes by ws exactly as they do (the cold phase below proves it). The
  // attempt reads list_attempts and get_attempt make 43; the budget reads, like
  // record_budget_sample, read this machine's hub and take no ws. set_estimate, the
  // explicit estimate write, makes 44, compare_plans, the certified plan read, 45, and
  // timing_quality, the cohort quality read, 46, calibration_cohorts, 47, and forecast, 48.
  // The autopilot runs live in the workspace file too: start_run, run_status and stop_run, 51,
  // and pause_run, resume_run and continue_run, 54, and goal mode's mark_milestone_criterion, 55.
  // Typed files added list_files, attach_file, export_file and remove_file, 59, and the MCP
  // Apps about view's show_about, which reports on one workspace, 60, and the ticket card's
  // show_ticket, 61, and the progress view's show_progress, 62, and the queue view's show_queue, 63.
  // The app-only approve_gate_from_view and request_changes_from_view the views' buttons call
  // decide a gate in the view's workspace, 65. The plan tools list_ideas, get_idea,
  // list_horizons, capture_idea, update_idea, start_idea, unlink_idea and the app-only
  // reset_idea_baseline read and write one workspace's ideas, 73, and scaffold_idea, 74.
  // Integration read/write/configure add three workspace-targetable tools, 77, and attention, 78.
  // set_branch records a ticket's branch in one workspace, 79, and checkpoint writes one
  // ticket's worklog and branch, 80, and convert_to_idea turns one workspace's ticket into an idea, 81, and import_idea creates one in a workspace from a file, 82.
  // follow_items, unfollow_items and list_thread follow work in one workspace's conversation, 85,
  // and thread_snapshot and mark_thread_read read and acknowledge its followed items, 87.
  // show_thread draws one workspace's conversation as the In this thread card, 88. The card's
  // capture_idea_from_view, ask_question_from_view and answer_question_from_view plan in one, 91,
  // and its app-only comment_from_view and edit_from_view write one workspace's ticket, 93.
  // CLI/MCP parity added list_document_revisions, check_guide, list_settings and dismiss_attention, 97
  // (list_acp_usage reads this machine's hub.db and takes no ws). STA-780 added catch_up, 98.
  // Typed relations and source verification add link_tasks and verify_source, 100.
  // File overlaps adds overlaps and overlap_decide, 102.
  // Source reviews, answers, flow gates, reconciliation and relate add 5 workspace-targetable tools, 107.
  // mark_criterion writes one workspace's ticket, 108.
  // retract_comment and restore_comment take back one workspace's comment, 110.
  // void_issue, void_from_view and restore_from_view void and restore one workspace's records, 113.
  // Taking a document back adds revert_document, retract_document and restore_document, 116.
  // The two flow tools read and write one workspace's flows, 118.
  // Reviews, checks and findings add record_flow_evidence, 119.
  // Recording what came of a stage adds record_flow_outcome, 120.
  // Undoing a scaffold adds unscaffold_idea and unscaffold_from_view, 122.
  // Taking an actor's work back adds retract_actor and retract_actor_from_view, 124.
  assert(wsTargetable.length === 135, `135 workspace tools accept ws targeting (${wsTargetable.length} found)`);
  // A person's click in a view is recorded under the person only while hosts keep these
  // away from the model: each declares MCP Apps visibility ["app"] and takes no actor.
  for (const name of [
    "approve_gate_from_view",
    "request_changes_from_view",
    "comment_from_view",
    "edit_from_view",
    "void_from_view",
    "restore_from_view",
    "unscaffold_from_view",
    "retract_actor_from_view",
    "restore_comment",
    "capture_idea_from_view",
    "ask_question_from_view",
    "answer_question_from_view",
    "set_open_destination_from_view",
    "restore_document",
  ]) {
    const tool = coldTools.tools.find((t: any) => t.name === name);
    assert(
      JSON.stringify(tool?._meta?.ui?.visibility) === JSON.stringify(["app"]) && tool?.inputSchema?.properties?.actor === undefined,
      `${name} is app-only (visibility ["app"]) and takes no actor`,
    );
  }
  assert(
    !coldByName.get("get_budget").inputSchema.properties?.ws &&
      !coldByName.get("list_budget_samples").inputSchema.properties?.ws &&
      !coldByName.get("list_acp_usage").inputSchema.properties?.ws &&
      !coldByName.get("record_budget_sample").inputSchema.properties?.ws &&
      !coldByName.get("forget_budget_samples").inputSchema.properties?.ws,
    "machine-level telemetry tools (get_budget, list_budget_samples, list_acp_usage, record_budget_sample, forget_budget_samples) take no ws",
  );
  assert(
    !coldByName.get("cross_link").inputSchema.properties?.ws &&
      !coldByName.get("hub_overview").inputSchema.properties?.ws,
    "hub-wide tools (cross_link, hub_overview) deliberately take no ws",
  );
  assert(
    /defaults to the workspace discovered/i.test(coldByName.get("inbox").inputSchema.properties.ws.description),
    "ws documents its cwd-discovered default",
  );

  const coldInbox = await cold.rpc("tools/call", { name: "inbox", arguments: {} });
  assert(coldInbox.isError, "workspace tool fails in-protocol instead of killing the server");
  const coldError = toolError(coldInbox);
  assert(
    coldError.code === "not_found" && coldError.retryable === false,
    "missing workspace returns the standard not_found envelope, not retryable",
  );
  assert(
    coldError.message.includes('"init"') && coldError.message.includes('"ws"'),
    "not_found message names the init tool and the ws input",
  );

  const overview = await cold.rpc("tools/call", { name: "hub_overview", arguments: {} });
  assert(!overview.isError, "hub_overview still works with no workspace resolved");

  const initResult = await cold.rpc("tools/call", {
    name: "init",
    arguments: { global: true, slug: "cold" },
  });
  assert(!initResult.isError, "init succeeds from a workspace-less cwd");
  const initPayload = JSON.parse(toolText(initResult));
  assert(
    initPayload.slug === "cold" && initPayload.created === true && initPayload.dbPath.startsWith(home),
    `init created a global workspace under STAPLE_HOME (${initPayload.slug}/${initPayload.prefix})`,
  );
  assert(
    initResult.structuredContent?.prefix === initPayload.prefix,
    "init emits structuredContent (validated against its outputSchema)",
  );

  const targeted = await cold.rpc("tools/call", {
    name: "create_task",
    arguments: { title: "Cold start task", ws: "cold" },
  });
  assert(!targeted.isError, "ws-targeted create_task works right after init");
  const targetedIssue = JSON.parse(toolText(targeted));
  assert(
    targetedIssue.identifier.startsWith(`${initPayload.prefix}-`),
    `ws routed the write into the new workspace (${targetedIssue.identifier})`,
  );

  const stillCold = await cold.rpc("tools/call", { name: "inbox", arguments: {} });
  assert(
    stillCold.isError && toolError(stillCold).code === "not_found",
    "the ws-targeted store does not leak into cwd-default calls",
  );

  const coldInboxTargeted = await cold.rpc("tools/call", { name: "inbox", arguments: { ws: "cold" } });
  assert(
    JSON.parse(toolText(coldInboxTargeted)).ready.length === 1,
    "ws-targeted inbox sees the task written through the cached store",
  );

  // An attempt event routes by ws like every other workspace tool: into the named
  // workspace, and never into a cwd default (which has no workspace at all here).
  const coldClaim = await cold.rpc("tools/call", {
    name: "checkout_task",
    arguments: { ref: targetedIssue.identifier, ws: "cold" },
  });
  assert(!coldClaim.isError, "ws-targeted checkout_task opens an attempt in the named workspace");
  const coldPause = await cold.rpc("tools/call", {
    name: "record_attempt_event",
    arguments: { ref: targetedIssue.identifier, event: "pause", reason: "awaiting_reset", ws: "cold" },
  });
  assert(!coldPause.isError, "ws-targeted record_attempt_event reaches the attempt in the named workspace");
  assert(
    JSON.parse(toolText(coldPause)).state === "paused" && JSON.parse(toolText(coldPause)).identifier === targetedIssue.identifier,
    "the attempt event paused that workspace's attempt",
  );
  const coldPauseUntargeted = await cold.rpc("tools/call", {
    name: "record_attempt_event",
    arguments: { ref: targetedIssue.identifier, event: "resume" },
  });
  assert(
    coldPauseUntargeted.isError && toolError(coldPauseUntargeted).code === "not_found",
    "without ws, record_attempt_event resolves the cwd default, not the last workspace named",
  );

  // The attempt reads route the same way, and read the attempt the pause just wrote.
  const coldList = await cold.rpc("tools/call", {
    name: "list_attempts",
    arguments: { ref: targetedIssue.identifier, ws: "cold" },
  });
  const coldListed = coldList.isError ? null : JSON.parse(toolText(coldList));
  assert(
    coldListed !== null &&
      coldListed.items.length === 1 &&
      coldListed.items[0].state === "paused" &&
      coldListed.truncated === false &&
      coldListed.nextCursor === null &&
      coldListed.coverage.itemCount === 1,
    "ws-targeted list_attempts reads that workspace's attempts, bounded, with coverage",
  );
  const coldGet = await cold.rpc("tools/call", {
    name: "get_attempt",
    arguments: { attempt_id: coldListed?.items[0]?.id ?? "none", ws: "cold" },
  });
  assert(
    !coldGet.isError && JSON.parse(toolText(coldGet)).burn.missing.limits === "no_provider_binding",
    "get_attempt returns the attempt with its burn unknown for a named reason, never 0",
  );
  const coldListUntargeted = await cold.rpc("tools/call", {
    name: "list_attempts",
    arguments: { ref: targetedIssue.identifier },
  });
  assert(
    coldListUntargeted.isError && toolError(coldListUntargeted).code === "not_found",
    "without ws, list_attempts resolves the cwd default, not the last workspace named",
  );
  const coldBudget = await cold.rpc("tools/call", { name: "get_budget", arguments: {} });
  assert(
    !coldBudget.isError && Array.isArray(JSON.parse(toolText(coldBudget)).accounts),
    "get_budget answers with no workspace resolved: budget is machine state",
  );
  // An id this home does not hold is refused whole, with no workspace resolved either.
  const coldForget = await cold.rpc("tools/call", { name: "forget_budget_samples", arguments: { ids: ["0000dead"], confirm: true } });
  assert(
    coldForget.isError && toolError(coldForget).code === "not_found",
    "forget_budget_samples refuses an unknown reading id with not_found and no workspace resolved",
  );

  const reInit = await cold.rpc("tools/call", {
    name: "init",
    arguments: { global: true, slug: "cold" },
  });
  const reInitPayload = JSON.parse(toolText(reInit));
  assert(
    reInitPayload.created === false && reInitPayload.prefix === initPayload.prefix,
    "init is idempotent: re-running keeps the prefix and reports created:false",
  );

  const afterReInit = await cold.rpc("tools/call", { name: "inbox", arguments: { ws: "cold" } });
  assert(
    JSON.parse(toolText(afterReInit)).ready.length === 1,
    "workspace data survives the cache reset init performs",
  );

  // ── Phase 3: a server with NO identity configured (STA-8) ─────────────────
  console.log("  -- phase 3: no STAPLE_AGENT, identity must come per call --");
  anon = startServer({
    env: { ...cleanEnv, STAPLE_DB: dbPath, STAPLE_HOME: home, STAPLE_AGENT: "" },
    cwd: repoRoot,
  });
  await anon.handshake();

  const anonTools = await anon.rpc("tools/list", {});
  assert(
    anonTools.tools.length === tools.tools.length,
    `server starts and lists ${anonTools.tools.length} tools with no STAPLE_AGENT`,
  );
  const anonByName = new Map<string, any>(anonTools.tools.map((t: any) => [t.name, t]));
  /**
   * R2c (STA-168): `list_queue` and `next_task` also take an `actor`, and they
   * are READS. It is not an attribution there but a POINT OF VIEW — whose claims
   * count as somebody else's — so they are excluded here rather than added to
   * the write list, and the assertion below keeps saying what it always said.
   * `run_status` is the same: its actor is whose live runs to list.
   */
  const QUEUE_POINT_OF_VIEW_READS = ["list_queue", "next_task", "run_status"];
  const actorTools = anonTools.tools
    .filter((t: any) => t.inputSchema?.properties?.actor && !QUEUE_POINT_OF_VIEW_READS.includes(t.name))
    .map((t: any) => t.name)
    .sort();
  assert(
    actorTools.join(",") ===
      [
        // Sorted, so the three gate verbs (STA-143) land where the alphabet puts
        // them rather than where they were registered. All three are writes and
        // all three are attributable — a gate with no requester is exactly the
        // kind of unattributable decision this assertion exists to prevent.
        "add_comment",
        // STA-172: every milestone write is attributed — membership events carry
        // the actor, and a plan nobody signed is not a plan.
        "add_milestone_member",
        "answer_source",
        "approve_task",
        // Attaching a file records who attached it.
        "attach_file",
        // Plan writes: capturing, editing, starting and unlinking an idea are attributed.
        "capture_idea",
        "checkout_task",
        // One checkpoint writes a ticket's worklog and branch and names who wrote them.
        "checkpoint",
        // S7 (STA-73): settling a conflict emits a NEW operation carrying the
        // choice, so it is a write and is attributed like one.
        "configure_integration",
        "conflict_resolve",
        // Autopilot runs: continue records an outcome and claims as the run's actor.
        "continue_run",
        // Converting a ticket into an idea names who converted it.
        "convert_to_idea",
        "create_milestone",
        "create_task",
        // STA-168: a queue mutation is an actor-attributed event, which is what
        // makes an agent that reorders VISIBLE rather than forbidden.
        "dequeue_task",
        "disable_plugin",
        // Dismissing a row on the attention list records an attention_dismissed event with actor.
        "dismiss_attention",
        "enqueue_task",
        "flow_write",
        "gate_task",
        // Importing an idea from a file names who imported it, on the idea and its attached file.
        "import_idea",
        // Shared operations expose the optional actor on their common command schema.
        "integration_read",
        "integration_write",
        "link_page",
        "link_tasks",
        // A criterion's verdict names who judged it, on a milestone and on any other issue.
        "mark_criterion",
        "mark_milestone_criterion",
        "move_milestone_member",
        "move_queue_entry",
        "overlap_decide",
        // Pausing a run records who paused it, as resuming does.
        "pause_run",
        "prune_queue",
        "put_document",
        "put_page",
        "reconcile_reviews",
        // Execution attempts: a report on an attempt is a write and is attributed like one.
        "record_attempt_event",
        // A review, a check or an answer to a finding names who recorded it.
        "record_flow_evidence",
        "record_flow_outcome",
        "relate",
        "release_task",
        // Removing a file records who removed it. Export writes a path and takes no actor.
        "remove_file",
        "remove_milestone_member",
        "reorder_milestone_members",
        "reorder_queue",
        "request_changes",
        "resume_run",
        // Taking back a comment names who did, and whose it was decides whether it may.
        "retract_comment",
        "retract_document",
        "revert_document",
        "run_plugin_write_command",
        // Scaffolding creates an epic's tasks: attributed like any write.
        "scaffold_idea",
        "set_blocked_by",
        // Recording a ticket's branch names who set it.
        "set_branch",
        // The explicit estimate write names who changed the plan.
        "set_estimate",
        // STA-179: a setting write is attributed like one too.
        "set_setting",
        // Autopilot runs: starting and stopping one is attributed; stop records who.
        "start_idea",
        "start_run",
        "stop_run",
        "unlink_idea",
        // STA-140: a vocabulary edit is a write and is attributed like one.
        "update_idea",
        "update_kinds",
        "update_milestone",
        "update_statuses",
        "update_task",
        "verify_source",
      ].join(","),
    `every write tool accepts actor (${actorTools.join(", ")})`,
  );
  assert(
    !anonByName.get("inbox").inputSchema.properties?.actor &&
      !anonByName.get("get_task").inputSchema.properties?.actor,
    "read tools take no actor",
  );

  const anonRead = await anon.rpc("tools/call", { name: "inbox", arguments: {} });
  assert(!anonRead.isError, "read tools work with no identity configured");

  const anonWrite = await anon.rpc("tools/call", {
    name: "update_task",
    arguments: { ref: "SMO-3", priority: "low" },
  });
  assert(anonWrite.isError, "a write with no actor and no STAPLE_AGENT is refused");
  const anonError = toolError(anonWrite);
  assert(
    anonError.code === "validation" && anonError.retryable === false,
    "missing identity is a validation envelope, not retryable",
  );
  assert(
    anonError.message.includes("actor") && anonError.message.includes("STAPLE_AGENT"),
    "the refusal names both remedies (actor input, STAPLE_AGENT env)",
  );

  const anonAttributed = JSON.parse(
    toolText(await anon.rpc("tools/call", {
      name: "create_task",
      arguments: { title: "Smoke: identity supplied per call", actor: "per-call-agent" },
    })),
  );
  assert(
    anonAttributed.createdBy === "per-call-agent",
    "the same write succeeds and is attributed once actor is supplied",
  );

  const aliasClaim = JSON.parse(
    toolText(await anon.rpc("tools/call", {
      name: "checkout_task",
      arguments: { ref: anonAttributed.identifier, agent: "legacy-alias-agent" },
    })),
  );
  assert(
    aliasClaim.checkoutAgent === "legacy-alias-agent",
    "the legacy agent alias still satisfies identity on checkout_task",
  );
  const precedence = JSON.parse(
    toolText(await anon.rpc("tools/call", {
      name: "add_comment",
      arguments: { ref: anonAttributed.identifier, body: "who wrote this?", actor: "wins", author: "loses" },
    })),
  );
  assert(precedence.author === "wins", "actor wins over the legacy alias when both are sent");

  console.log("MCP SMOKE: PASS");
} finally {
  pinned.kill();
  cold?.kill();
  anon?.kill();
  rmSync(home, { recursive: true, force: true });
  rmSync(emptyDir, { recursive: true, force: true });
}
