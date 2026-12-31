/**
 * EVERY READ CHANNEL AT ONCE. One workspace holds work that is right. Then one mistake of each sort is
 * made beside it (a ticket, an epic with a child, an idea with a sub-idea, a planned sub-idea, a finding and a sparked idea) and tied to it every way there is, and then voided. Every
 * command, MCP tool and web route that reads is asked about the right work at each step.
 *
 * WHAT IS A CHANNEL is read from the code, never from memory: the commands and their verbs from
 * `staple help` and from the dispatchers themselves, the tools from the MCP server's own list, hinted
 * read-only or not, and the routes from the server's source and its answer to which methods each
 * takes, this machine's own routes included. Every one is classified below, so one added later fails
 * the first test until it is. A command that writes, asked with nothing to write, may turn out to
 * be a read: the second test runs each one bare and fails for a read nobody classified.
 *
 *   reads    names a mistake before the void and none after it. `voided` is how the same channel is
 *            asked for them, and then each mistake it lists says who, when and why.
 *   silent   names none before the void either, for the reason it gives.
 *   feed     the event log. A mistake's own events are dropped but for the void itself, which tells
 *            a reader to drop it. An event of a record that stands is kept whole and MAY NAME a
 *            mistake (what blocked it, what was linked to it, what joined it): it is the audit trail
 *            of the record it is about, and rewriting it would say something that did not happen.
 *   ELSEWHERE  not a read of the workspace's records, with why.
 *
 * A name is not the only leak. `counts` says a channel's figures: they move while the mistakes stand,
 * and after the void they are what they were before the mistakes were made.
 */
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { markCriterion } from "../src/core/criterion-marks.js";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowDetail } from "../src/core/flow-actions.js";
import { recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { Hub } from "../src/core/hub.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { CONTRACT_AGENT, REPO_ROOT, runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const WS = "channels";
const OTHER = "elsewhere";
const VP = "Ada Person";
const PERSON = { person: { via: "cli" } } as const;
const WHY = "made by mistake";
/** In everything the mistakes say and nowhere else, so one leaked by any field of any answer is found. */
const MARK = "zzmistake";
/** The conversation that follows the work that is right. */
const THREAD = { binding: "a conversation" };

let home: string;
let cwd: string;
let mcp: McpHarness;
let ui: UiHandle;
let origin: string;
let store: WorkspaceStore;
let other: WorkspaceStore;
/** The work that is right, by ref, and the mistakes. */
let right: Record<"parent" | "ticket" | "idea" | "plan" | "milestone" | "horizon" | "attempt" | "flow" | "waitsElsewhere" | "doneElsewhere", string>;
let mistakes: Record<"ticket" | "epic" | "child" | "idea" | "subIdea" | "planned" | "finding" | "sparked", { id: string; ref: string; title: string }>;

type Kind = "reads" | "silent" | "feed";
interface Channel<Ask> {
  kind: Kind;
  ask: () => Ask;
  /** Why a silent one names no other record. */
  why?: string;
  /** Why its figures are not what they were before the mistakes, though it names none. */
  counts?: string;
  /** The same channel asked for the voided records, and which of them it lists. */
  voided?: { ask: () => Ask; lists: ReadonlyArray<keyof typeof mistakes>; /** The horizons come along as they are, with the steps of the ideas on them. */ horizons?: true };
}
const TICKETS = ["ticket", "epic", "child", "finding"] as const;
const IDEAS = ["idea", "subIdea", "planned", "sparked"] as const;
const ALL = [...TICKETS, ...IDEAS] as const;

const OWN = "about the record asked for alone";
const FIGURES = "figures, naming none of what they count";
const PROCESS = "a flow's own stages and versions";
const PLUGIN_READS = "plugin commands can return ticket content through task.list and task.read, which hide voided tickets as proved in plugin-host-methods.test.ts";
const STARTED = "tickets somebody started: one that was is not voided";
/** A flow set on a ticket is no flow once the ticket is voided, and is listed among the removed ones: tickets may be pinned to it. */
const REMOVED = "the flow set on a mistake is one more removed flow";

/** `cloud connect|sync` as its commands: `cloud connect`, `cloud sync`. */
const verbs = (...groups: string[]): string[] =>
  groups.flatMap((group) => {
    const words = group.split(" ");
    return words.at(-1)!.split("|").map((verb) => [...words.slice(0, -1), verb].join(" "));
  });

// ---------------------------------------------------------------- the CLI, by command and verb

const COMMANDS: Record<string, Channel<string[]> | Array<Channel<string[]>>> = {
  ls: [
    { kind: "reads", ask: () => ["ls", "--all", "--json"], voided: { ask: () => ["ls", "--voided", "--json"], lists: ALL } },
    { kind: "reads", ask: () => ["ls", "--all", "-q", MARK], voided: { ask: () => ["ls", "--voided", "-q", MARK], lists: ALL } },
  ],
  tree: [
    { kind: "reads", ask: () => ["tree"], voided: { ask: () => ["tree", "--voided"], lists: ALL } },
    { kind: "reads", ask: () => ["tree", right.parent, "--json"] },
  ],
  board: { kind: "reads", ask: () => ["board"], voided: { ask: () => ["board", "--voided"], lists: ALL } },
  inbox: [
    { kind: "reads", ask: () => ["inbox"], voided: { ask: () => ["inbox", "--voided"], lists: ALL } },
    { kind: "reads", ask: () => ["inbox", "--hub", "--json"] },
  ],
  "idea ls": [
    { kind: "reads", ask: () => ["idea", "ls"], voided: { ask: () => ["idea", "ls", "--voided"], lists: IDEAS } },
    { kind: "reads", ask: () => ["idea", "ls", "--json"], voided: { ask: () => ["idea", "ls", "--voided", "--json"], lists: IDEAS } },
  ],
  "idea show": { kind: "reads", ask: () => ["idea", "show", right.idea, "--json"] },
  // With nothing to write, each of these two answers with the idea.
  "idea plan": { kind: "reads", ask: () => ["idea", "plan", right.idea, "--json"] },
  "idea set": { kind: "reads", ask: () => ["idea", "set", right.idea, "--json"] },
  "idea scaffold": { kind: "reads", ask: () => ["idea", "scaffold", right.plan, "--json"] },
  "idea files": { kind: "silent", why: "files in the repository, and the idea each became", ask: () => ["idea", "files", "--json"] },
  "plan show": { kind: "reads", ask: () => ["plan", "show", "--json"] },
  "horizon ls": { kind: "reads", ask: () => ["horizon", "ls", "--json"] },
  explain: { kind: "reads", ask: () => ["explain", right.ticket, "--json"] },
  show: [
    { kind: "reads", ask: () => ["show", right.ticket] },
    { kind: "reads", ask: () => ["show", right.ticket, "--retracted", "--json"] },
    { kind: "reads", ask: () => ["show", right.parent, "--json"] },
  ],
  next: { kind: "reads", ask: () => ["next", "--json"] },
  queue: { kind: "reads", ask: () => ["queue", "--all", "--json"] },
  "queue ls": { kind: "reads", ask: () => ["queue", "ls", "--all", "--effective"] },
  "queue next": { kind: "reads", ask: () => ["queue", "next"] },
  "milestone ls": { kind: "reads", ask: () => ["milestone", "ls", "--all", "--json"] },
  "milestone show": { kind: "reads", ask: () => ["milestone", "show", right.milestone, "--json"] },
  "milestone stream ls": { kind: "reads", ask: () => ["milestone", "stream", "ls", right.milestone, "--json"] },
  catchup: { kind: "reads", ask: () => ["catchup", right.parent, "--json"] },
  events: { kind: "feed", ask: () => ["events", "--json"] },
  "hub links": { kind: "reads", ask: () => ["hub", "links", "--json"] },
  "hub events": { kind: "reads", ask: () => ["hub", "events", "--json"] },
  "hub ls": { kind: "silent", why: "the workspaces", ask: () => ["hub", "ls", "--json"] },
  compare: { kind: "reads", ask: () => ["compare", right.parent, right.ticket, "--json"] },
  forecast: { kind: "reads", ask: () => ["forecast", right.parent, "--json"] },
  attention: [
    { kind: "reads", ask: () => ["attention", "--json"] },
    { kind: "reads", ask: () => ["attention", "--hub", "--json"] },
  ],
  calibrate: { kind: "silent", why: FIGURES, ask: () => ["calibrate", "--json"] },
  "timing quality": { kind: "silent", why: FIGURES, ask: () => ["timing", "quality", "--json"] },
  attempts: { kind: "silent", why: OWN, ask: () => ["attempts", right.ticket, "--json"] },
  attempt: { kind: "silent", why: OWN, ask: () => ["attempt", right.attempt, "--json"] },
  criteria: { kind: "reads", ask: () => ["criteria", right.ticket, "--json"] },
  branch: { kind: "silent", why: OWN, ask: () => ["branch", right.ticket, "--json"] },
  "source show": { kind: "silent", why: "a ticket's source and who uses it: a mistake cannot use one and be voided", ask: () => ["source", "show", right.ticket, "--json"] },
  "gate check": { kind: "silent", why: "the coordination checks of one ticket", ask: () => ["gate", "check", right.ticket, "--json"] },
  wait: { kind: "silent", why: OWN, ask: () => ["wait", right.ticket, "--timeout", "0.1", "--json"] },
  overlaps: { kind: "silent", why: "live shared files: nothing here shares one", ask: () => ["overlaps", "--json"] },
  instructions: { kind: "silent", why: "the instructions that reach a ticket: a mistake is above none here", ask: () => ["instructions", right.ticket, "--json"] },
  "run status": { kind: "silent", why: "no run is live", ask: () => ["run", "status", "--json"] },
  page: [
    { kind: "silent", why: "only the page text and details", ask: () => ["page", "guide", "--json"] },
    { kind: "reads", ask: () => ["page", "guide", "--revisions"] },
    { kind: "reads", ask: () => ["page", "guide", "--revisions", "--json"] },
  ],
  "page ls": { kind: "silent", why: "workspace pages alone", ask: () => ["page", "ls", "--json"] },
  "page search": { kind: "reads", ask: () => ["page", "search", MARK, "--include-ticket-docs", "--json"] },
  doc: [
    { kind: "silent", why: OWN, ask: () => ["doc", right.ticket, "notes"] },
    { kind: "silent", why: OWN, ask: () => ["doc", right.ticket, "wrong", "--revisions", "--json"] },
  ],
  "flow list": [
    { kind: "reads", ask: () => ["flow", "list", "--json"] },
    { kind: "reads", ask: () => ["flow", "list", "--all", "--json"], counts: REMOVED },
  ],
  "flow show": [
    { kind: "silent", why: PROCESS, ask: () => ["flow", "show", right.flow, "--json"] },
    { kind: "silent", why: "the flow one ticket follows: a mistake is above none here", ask: () => ["flow", "show", right.ticket, "--json"] },
  ],
  "flow gates": { kind: "silent", why: "what one ticket still needs to leave its stage, read from its own records", ask: () => ["flow", "gates", right.ticket, "--json"] },
  "flow versions": { kind: "silent", why: PROCESS, ask: () => ["flow", "versions", right.flow, "--json"] },
  "flow moves": { kind: "silent", why: STARTED, ask: () => ["flow", "moves", right.flow, "--json"] },
  "flow test": { kind: "silent", why: STARTED, ask: () => ["flow", "test", right.flow, "--json"] },
  "flow diff": { kind: "silent", why: PROCESS, ask: () => ["flow", "diff", right.flow, "1", "current", "--json"] },
  "file ls": { kind: "silent", why: OWN, ask: () => ["file", "ls", right.ticket, "--json"] },
  doctor: { kind: "silent", why: "the health of this machine and the workspace's disagreements", ask: () => ["doctor", "--json"] },
};
const COMMANDS_ELSEWHERE: Record<string, readonly string[]> = {
  // Asked with nothing to write, each of these refuses or writes: the second test runs them so.
  writes: [
    ...verbs("page link|unlink|promote"),
    ...["create", "new", "checkout", "start", "done", "cancel", "update", "status", "estimate", "release", "checkpoint", "gate", "approve", "request-changes", "block", "blocked-by", "move", "verify", "link", "comment", "void restore", "migrate"],
    ...verbs("attempt pause|resume|milestone|heartbeat|interrupt|open|end|reconstruct", "verdict withdraw", "source set|bump|reconcile", "contract agree|revoke", "relate set|scope", "overlap defer|proceed", "attention dismiss", "comment retract|restore"),
    ...verbs("milestone new|set|criterion|add|rm|mv|reorder", "milestone checkpoint add|rm|relink", "milestone stream add|mv|rm", "queue add|rm|mv|reorder|prune", "horizon new|set|mv|archive|unarchive|rm"),
    ...verbs("idea new|task|import|propose|promote|convert|adopt|unlink|block|unblock|ask|resolve|defer|decide|reset-baseline", "idea files import|ignore|unignore", "idea task add|set|rm"),
    ...verbs("run start|stop|pause|resume|continue|drive", "file attach|rm|adopt", "flow duplicate|draft|discard|propose|publish|restore|adopt|dismiss|scope|remove|move|review|evidence|finding|record|allow-round"),
  ],
  "a void's preview, an undone scaffold's or a taken back actor's, which names what it would take": ["void", "idea unscaffold", "retract"],
  "a person's whole workspace copy, including voided records": verbs("backup export|restore"),
  "a file's bytes, by its id": ["file get"],
  "a comparison with another revision of a source": ["source change"],
  "the vocabulary and who holds it: a status a voided ticket is in is still held": verbs("statuses ls|add|rename|recategorize|reorder|rm", "kinds ls|add|rename|reorder|rm"),
  "this machine, its settings, its list of workspaces and its services": [
    ...["acp", "acp usage", "guide", "init", "integrations", "integrations mapping", "open", "ui", "add", "discover", "budget"],
    ...verbs("config show|get|set|home", "settings ls|get|set", "labs ls|on|off|reset", "skill status|install|update", "install status"),
    ...verbs("update status|check|history|rollback|prune|skip|snooze|cancel", "update fleet status", "update fleet policy set"),
    ...verbs("hub unregister|prune|unlink", "hub registry status|id|identity|connect|publish|adopt|backup|restore|ignore|unignore|locate|disconnect"),
    ...verbs("budget ingest|history|forget|setup|unsetup|bind|unbind|bindings|capture|collect|live|status"),
    ...verbs("run hook status|clear|install|remove|pair|unpair|bind|unbind"),
  ],
  // Event projection uses visibleSql to omit voided tickets, exercised by plugin-origin.test.ts.
  [`the programs a person installed and what each may ask for. ${PLUGIN_READS}`]: verbs("plugins add|list|info|enable|disable|configure|grants|remove|run|update|rollback|doctor|watch|subscriptions", "plugins subscriptions retry|skip|reset"),
  "sharing: who and what is connected, by device and member": verbs(
    "cloud status|connect|move|sync|disconnect|join|requests|approve|deny|share|share-endpoint|restore|purge|fork-id",
    "cloud auto on|off", "cloud devices ls|revoke", "cloud members ls|rename|remove", "cloud backup enable|disable|create|ls|rm", "cloud lease status|acquire|renew|release",
  ),
  "what two devices disagree on, a void among it, which a person must see to settle": verbs("cloud conflicts|resolve"),
};
/** Where each dispatcher's verbs belong, so one it learns without saying so in the help is found too. */
const DISPATCHERS: Record<string, { commands: readonly string[]; /** Compared like a verb, and none. */ not?: readonly string[] }> = {
  "cli.ts": { commands: ["config", "settings", "hub", "source", "contract", "relate", "statuses", "kinds"], not: ["blocked", "resume"] },
  "acp.ts": { commands: ["acp"] },
  "attempt.ts": { commands: ["attempt"] },
  "attention.ts": { commands: ["attention"] },
  "backup.ts": { commands: ["backup"] },
  "budget.ts": { commands: ["budget"] },
  "cloud.ts": { commands: ["cloud"] },
  "comment-retraction.ts": { commands: ["comment"] },
  "file.ts": { commands: ["file"] },
  "flow.ts": { commands: ["flow"] },
  "flow-outcome.ts": { commands: ["flow"] },
  "hub-registry.ts": { commands: ["hub registry"], not: ["create", "disable", "enable", "ls"] },
  "integrations.ts": { commands: ["integrations"] },
  "labs.ts": { commands: ["labs"] },
  "milestone.ts": { commands: ["milestone"] },
  "page.ts": { commands: ["page"] },
  "plan.ts": { commands: ["plan", "idea", "horizon"] },
  "plugins-update.ts": { commands: ["plugins"], not: ["unchanged", "restored", "updated", "node", "github"] },
  "plugins-watch.ts": { commands: ["plugins"], not: ["held", "unapproved", "started", "stopped", "active", "inactive", "replay", "delivered", "failed", "paused"] },
  "plugins.ts": { commands: ["plugins"], not: ["declined", "unchanged", "installed", "removed"] },
  "queue.ts": { commands: ["queue"] },
  "run.ts": { commands: ["run"], not: ["take", "wait"] },
  "run-hook.ts": { commands: ["run hook"] },
  "skill.ts": { commands: ["skill"] },
  "update.ts": { commands: ["update"] },
  "void.ts": { commands: ["void"] },
};
/** Command modules with no verb of their own, and what they compare that looks like one. */
const VERBLESS: Record<string, readonly string[]> = Object.fromEntries(
  ["acp-format", "attempts", "branch", "calibrate", "catchup", "checkpoint", "compare", "doctor", "exit-codes", "flow-records", "forecast", "guide", "open", "plugins-run", "retract-actor", "timing", "discover"].map((name) => [`${name}.ts`, []]),
);
Object.assign(VERBLESS, { "add.ts": ["adopt", "blocked", "create", "migrate", "open", "resume"], "bare.ts": ["blocked", "create"], "init.ts": ["blocked"], "run-drive.ts": ["attached", "stop", "take", "wait"] });

// ---------------------------------------------------------------- MCP, by tool

type Args = Record<string, unknown>;
const TOOLS: Record<string, Channel<Args> | Array<Channel<Args>>> = {
  list_tasks: [
    { kind: "reads", ask: () => ({ include_resolved: true, limit: 100 }), voided: { ask: () => ({ voided: true, limit: 100 }), lists: ALL } },
    { kind: "reads", ask: () => ({ q: MARK, include_resolved: true }), voided: { ask: () => ({ q: MARK, voided: true }), lists: ALL } },
  ],
  list_ideas: { kind: "reads", ask: () => ({}), voided: { ask: () => ({ voided: true }), lists: IDEAS, horizons: true } },
  inbox: { kind: "reads", ask: () => ({}) },
  get_task: [
    { kind: "reads", ask: () => ({ ref: right.ticket }) },
    { kind: "reads", ask: () => ({ ref: right.ticket, retracted: true }) },
    { kind: "reads", ask: () => ({ ref: right.parent }) },
  ],
  get_idea: { kind: "reads", ask: () => ({ ref: right.idea }) },
  // A preview while nothing is confirmed.
  scaffold_idea: { kind: "reads", ask: () => ({ ref: right.plan, actor: CONTRACT_AGENT }) },
  list_horizons: { kind: "reads", ask: () => ({}) },
  list_queue: { kind: "reads", ask: () => ({ all: true }) },
  show_queue: { kind: "reads", ask: () => ({}) },
  next_task: { kind: "reads", ask: () => ({}) },
  get_milestone: { kind: "reads", ask: () => ({ ref: right.milestone }) },
  list_milestones: { kind: "reads", ask: () => ({}) },
  catch_up: { kind: "reads", ask: () => ({ ref: right.parent }) },
  events_since: { kind: "feed", ask: () => ({ since: 0, limit: 500 }) },
  show_thread: { kind: "reads", ask: () => ({ thread: THREAD }) },
  thread_snapshot: { kind: "reads", ask: () => ({ thread: THREAD }) },
  explain_blockers: { kind: "reads", ask: () => ({ ref: right.ticket }) },
  compare_plans: { kind: "reads", ask: () => ({ refs: [right.parent, right.ticket] }) },
  forecast: { kind: "reads", ask: () => ({ ref: right.parent }) },
  hub_overview: { kind: "reads", ask: () => ({}) },
  list_thread: { kind: "silent", why: "the items followed, which are right", ask: () => ({ thread: THREAD }) },
  show_ticket: { kind: "silent", why: OWN, ask: () => ({ ref: right.ticket }) },
  show_progress: { kind: "silent", why: OWN, ask: () => ({ ref: right.ticket }) },
  show_about: { kind: "silent", why: FIGURES, ask: () => ({}) },
  attention: { kind: "reads", ask: () => ({}) },
  timing_quality: { kind: "silent", why: FIGURES, ask: () => ({}) },
  calibration_cohorts: { kind: "silent", why: FIGURES, ask: () => ({}) },
  overlaps: { kind: "silent", why: "live shared files: nothing here shares one", ask: () => ({}) },
  check_flow_gate: { kind: "silent", why: "the coordination checks of one ticket", ask: () => ({ ref: right.ticket }) },
  list_comments: { kind: "silent", why: OWN, ask: () => ({ ref: right.ticket }) },
  get_page: { kind: "reads", ask: () => ({ name: "guide", include_links: true, include_revisions: true }) },
  search_pages: { kind: "reads", ask: () => ({ query: MARK, include_ticket_docs: true }) },
  get_document: { kind: "silent", why: OWN, ask: () => ({ ref: right.ticket, key: "notes" }) },
  list_document_revisions: { kind: "silent", why: OWN, ask: () => ({ ref: right.ticket, key: "notes" }) },
  list_files: { kind: "silent", why: OWN, ask: () => ({ ref: right.ticket }) },
  list_attempts: { kind: "silent", why: OWN, ask: () => ({ ref: right.ticket }) },
  get_attempt: { kind: "silent", why: OWN, ask: () => ({ attempt_id: right.attempt }) },
  flow_read: [
    { kind: "reads", ask: () => ({ action: "list" }) },
    { kind: "reads", ask: () => ({ action: "list", all: true }), counts: REMOVED },
    { kind: "silent", why: PROCESS, ask: () => ({ action: "show", flow: right.flow }) },
    { kind: "silent", why: "the flow one ticket follows: a mistake is above none here", ask: () => ({ action: "resolve", ref: right.ticket }) },
    { kind: "silent", why: PROCESS, ask: () => ({ action: "versions", flow: right.flow }) },
    { kind: "silent", why: STARTED, ask: () => ({ action: "moves", flow: right.flow }) },
    { kind: "silent", why: STARTED, ask: () => ({ action: "test", flow: right.flow }) },
    { kind: "silent", why: PROCESS, ask: () => ({ action: "version", flow: right.flow, version: "1" }) },
    { kind: "silent", why: PROCESS, ask: () => ({ action: "compare", flow: right.flow, from: "1", to: "current" }) },
  ],
  run_status: { kind: "silent", why: "no run is live", ask: () => ({}) },
};
const TOOLS_ELSEWHERE: Record<string, readonly string[]> = {
  "writes, each answering about the record it wrote": [
    "put_page", "link_page",
    ...["create_task", "update_task", "set_estimate", "set_branch", "checkpoint", "checkout_task", "release_task", "record_attempt_event", "gate_task", "approve_task", "request_changes", "add_comment", "retract_comment", "mark_criterion", "put_document", "revert_document", "retract_document", "attach_file", "export_file", "remove_file", "set_blocked_by"],
    ...["link_tasks", "relate", "cross_link", "cross_unlink", "verify_source", "answer_source", "reconcile_reviews", "overlap_decide", "dismiss_attention", "conflict_resolve"],
    ...["create_milestone", "update_milestone", "mark_milestone_criterion", "add_milestone_member", "remove_milestone_member", "move_milestone_member", "reorder_milestone_members", "enqueue_task", "dequeue_task", "move_queue_entry", "reorder_queue", "prune_queue"],
    ...["capture_idea", "import_idea", "update_idea", "start_idea", "unlink_idea", "convert_to_idea", "reset_idea_baseline", "flow_write", "record_flow_evidence", "record_flow_outcome", "start_run", "stop_run", "pause_run", "resume_run", "continue_run", "follow_items", "unfollow_items", "mark_thread_read"],
    ...["update_statuses", "update_kinds", "set_setting", "init", "hub_unregister", "hub_prune", "configure_integration", "integration_write", "record_budget_sample", "forget_budget_samples"],
  ],
  "a card's button, for the person alone": [
    "approve_gate_from_view", "request_changes_from_view", "void_from_view", "restore_from_view", "unscaffold_from_view", "retract_actor_from_view", "restore_comment", "restore_document", "comment_from_view", "edit_from_view", "set_open_destination_from_view", "capture_idea_from_view", "ask_question_from_view", "answer_question_from_view",
  ],
  "a void's preview, an undone scaffold's or a taken back actor's, which names what it would take": ["void_issue", "unscaffold_idea", "retract_actor"],
  "the vocabulary and the settings": ["list_statuses", "list_kinds", "list_settings", "get_setting"],
  "installed plugin metadata and local consent": ["list_plugins", "get_plugin", "plugin_doctor", "disable_plugin"],
  [PLUGIN_READS]: ["run_plugin_read_command", "run_plugin_write_command"],
  "this machine, its accounts and services": ["integration_read", "check_guide", "cloud_status", "get_budget", "list_budget_samples", "list_acp_usage"],
  "what two devices disagree on, a void among it, which a person must see to settle": ["conflict_list"],
  "a comparison with another revision of a source": ["source_change"],
};

// ---------------------------------------------------------------- the web server, by route

const ROUTES: Record<string, Channel<string> | Array<Channel<string>>> = {
  "/api/pages": { kind: "silent", why: "only page summaries and filters", ask: () => "" },
  "/api/pages/diff": { kind: "silent", why: "only the two page bodies", ask: () => "name=guide&from=1&to=2" },
  "/api/pages/get": { kind: "reads", ask: () => "name=guide" },
  "/api/pages/search": { kind: "reads", ask: () => `q=${MARK}&includeTicketDocs=1` },
  "/api/issues": { kind: "reads", ask: () => "", voided: { ask: () => "voided=1", lists: TICKETS } },
  // With the unified workflow on, the epics no idea is behind are features too.
  "/api/plan": { kind: "reads", ask: () => "", voided: { ask: () => "voided=1", lists: [...IDEAS, "epic"], horizons: true } },
  "/api/inbox": { kind: "reads", ask: () => "" },
  "/api/graph": [
    { kind: "reads", ask: () => "" },
    { kind: "reads", ask: () => `root=${right.parent}` },
  ],
  "/api/issue": [
    { kind: "reads", ask: () => `ref=${right.ticket}` },
    { kind: "reads", ask: () => `ref=${right.parent}` },
    { kind: "reads", ask: () => `ref=${right.idea}` },
    { kind: "reads", ask: () => `ref=${right.horizon}` },
  ],
  "/api/plan-idea": { kind: "reads", ask: () => `ref=${right.idea}` },
  "/api/agent-context": { kind: "reads", ask: () => `ref=${right.parent}` },
  "/api/explain": { kind: "reads", ask: () => `ref=${right.ticket}` },
  "/api/connections": { kind: "reads", ask: () => `ref=${right.ticket}` },
  "/api/queue": { kind: "reads", ask: () => "all=1" },
  "/api/queues": { kind: "reads", ask: () => "all=1" },
  "/api/queue/next": { kind: "reads", ask: () => "" },
  "/api/milestone": { kind: "reads", ask: () => `ref=${right.milestone}` },
  "/api/milestones": { kind: "reads", ask: () => "all=1" },
  "/api/events": { kind: "feed", ask: () => "since=0&limit=500" },
  "/api/search": { kind: "reads", ask: () => `q=${MARK.slice(0, -1)}` },
  "/api/compare": { kind: "reads", ask: () => `ref=${right.parent}&ref=${right.ticket}` },
  "/api/forecast": { kind: "reads", ask: () => `ref=${right.parent}` },
  "/api/hub/workspaces": { kind: "silent", why: "the workspaces, with how much is in each", ask: () => "" },
  "/api/milestone-candidate": { kind: "silent", why: OWN, ask: () => `ref=${right.ticket}` },
  "/api/bootstrap": { kind: "silent", why: "the page's frame", ask: () => "" },
  "/api/poll": { kind: "silent", why: "a digest", ask: () => "" },
  "/api/plan-files": { kind: "silent", why: "files in the repository, and the idea each became", ask: () => "" },
  "/api/projects": { kind: "silent", why: "the projects, with how many tickets each has", ask: () => "" },
  "/api/runs": { kind: "silent", why: "no run is live", ask: () => "" },
  "/api/attention": { kind: "reads", ask: () => "" },
  "/api/overlaps": { kind: "silent", why: "live shared files: nothing here shares one", ask: () => "" },
  "/api/revisions": { kind: "silent", why: OWN, ask: () => `ref=${right.ticket}&key=notes` },
  "/api/document": { kind: "silent", why: OWN, ask: () => `ref=${right.ticket}&key=notes` },
  "/api/flow-gates/check": { kind: "silent", why: "the coordination checks of one ticket", ask: () => `ref=${right.ticket}` },
  "/api/flows": [
    { kind: "reads", ask: () => "" },
    { kind: "reads", ask: () => "all=1", counts: REMOVED },
  ],
  "/api/flow-settings": { kind: "silent", why: "the flows a setting can name, and not what each is set on", ask: () => "" },
  "/api/flow": { kind: "silent", why: PROCESS, ask: () => `flow=${right.flow}` },
  "/api/flow/resolve": { kind: "silent", why: "the flow one ticket follows: a mistake is above none here", ask: () => `ref=${right.ticket}` },
  "/api/flow/editor": { kind: "reads", ask: () => `flow=${right.flow}` },
  "/api/flow/versions": { kind: "silent", why: PROCESS, ask: () => `flow=${right.flow}` },
  "/api/flow/moves": { kind: "silent", why: STARTED, ask: () => `flow=${right.flow}` },
  "/api/flow/version": { kind: "silent", why: PROCESS, ask: () => `flow=${right.flow}&version=1` },
  "/api/flow/compare": { kind: "silent", why: PROCESS, ask: () => `flow=${right.flow}&from=1&to=current` },
  "/api/flow/test": { kind: "silent", why: STARTED, ask: () => `flow=${right.flow}` },
  "/api/flow/tests": { kind: "silent", why: STARTED, ask: () => `flow=${right.flow}` },
  "/api/flow/tickets": { kind: "silent", why: STARTED, ask: () => `flow=${right.flow}` },
  "/api/flow/trail": { kind: "silent", why: "what happened to one ticket at its stages", ask: () => `ref=${right.ticket}` },
  "/api/flows/waiting": { kind: "silent", why: FIGURES, ask: () => "" },
  "/api/timing/quality": { kind: "silent", why: FIGURES, ask: () => "" },
  "/api/calibration": { kind: "silent", why: FIGURES, ask: () => "" },
  "/api/analytics": { kind: "silent", why: FIGURES, ask: () => "" },
  "/api/analytics/flows": { kind: "silent", why: STARTED, ask: () => "" },
  "/api/analytics/flows/tickets": { kind: "silent", why: STARTED, ask: () => "figure=waiting" },
  "/api/analytics/wrapped": { kind: "silent", why: FIGURES, ask: () => `year=${new Date().getUTCFullYear()}` },
  "/api/analytics/wrapped/years": { kind: "silent", why: FIGURES, ask: () => "" },
  "/api/analytics/roi": { kind: "silent", why: FIGURES, ask: () => "" },
  "/api/analytics/roi/tickets": { kind: "silent", why: "the finished tickets behind a figure: no mistake is finished", ask: () => "roleId=engineer&lens=measured" },
  "/api/usage": { kind: "silent", why: "the tickets agents ran on: a mistake nobody started has none", ask: () => "" },
};
const ROUTES_ELSEWHERE: Record<string, readonly string[]> = {
  "a file's bytes, by its id": ["/api/file", "/api/document-file"],
  "one run or source, by its id": ["/api/run", "/api/sources/change", "/api/sources/detect", "/api/source-repositories"],
  "the vocabulary, the settings and the experiments": ["/api/settings", "/api/labs", "/api/analytics/cost-model", "/api/members-cache", "/api/retractable"],
  "this machine: its accounts, hooks, connections and versions": [
    "/api/analytics/account-mappings",
    ...["/api/health", "/api/hooks", "/api/integrations", "/api/plugins", "/api/budget", "/api/budget/bindings", "/api/budget/collection", "/api/budget/polling", "/api/budget/proxies"],
    ...["/api/update", "/api/update/progress", "/api/update/skills", "/api/update/skills/diff", "/api/update/fleet"],
  ],
  "sharing: who and what is connected": ["/api/cloud/status", "/api/cloud/workspaces", "/api/cloud/shared-workspaces", "/api/cloud/workspace/join/offer"],
  "what two devices disagree on, a void among it, which a person must see to settle": ["/api/cloud/conflicts"],
};

// ---------------------------------------------------------------- asking

/** Exits by what it finds, or by when it gives up; what it says is what is read here. */
const TELLS_BY_EXIT = ["doctor", "wait"];
const cli = async (args: string[]): Promise<string> => {
  const result = await runCliAsync(args.includes("--hub") ? args : [...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
  if (!TELLS_BY_EXIT.includes(args[0]!)) expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
  return result.stdout;
};
const tool = async (name: string, args: Args): Promise<string> => {
  const result = await mcp.call(name, { ws: WS, ...args });
  expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).toBeFalsy();
  return JSON.stringify([result.structuredContent, result.content]);
};
const http = async (path: string, query: string): Promise<string> => {
  const response = await fetch(`${origin}${path}?${query}${query === "" ? "" : "&"}ws=${WS}`, { headers: { "x-staple-token": ui.token } });
  const answer = await response.text();
  expect(response.status, `${path}?${query}: ${answer}`).toBe(200);
  return answer;
};

interface Asked {
  name: string;
  kind: Kind;
  why?: string;
  counts?: string;
  ask: () => Promise<string>;
  voided?: { ask: () => Promise<string>; lists: ReadonlyArray<keyof typeof mistakes>; horizons?: true };
}
function asked<Ask>(surface: string, table: Record<string, Channel<Ask> | Array<Channel<Ask>>>, run: (name: string, ask: Ask) => Promise<string>): Asked[] {
  return Object.entries(table).flatMap(([name, channels]) =>
    [channels].flat().map((channel, at) => ({
      name: `${surface} ${name}${at === 0 ? "" : ` (${at + 1})`}`,
      kind: channel.kind,
      ...(channel.why ? { why: channel.why } : {}),
      ...(channel.counts ? { counts: channel.counts } : {}),
      ask: () => run(name, channel.ask()),
      ...(channel.voided ? { voided: { ...channel.voided, ask: () => run(name, channel.voided!.ask()) } } : {}),
    })),
  );
}
const channels = (): Asked[] => [
  ...asked("cli", COMMANDS, (_name, args) => cli(args)),
  ...asked("mcp", TOOLS, tool),
  ...asked("http", ROUTES, http),
];
/** Bounded async concurrency pool matching `test/command-help.test.ts` (width = 4). */
const CLI_IN_FLIGHT = 4;
async function runLimited<T, R>(items: readonly T[], width: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  return results;
}

/** Every channel's answer, by its name; one that fails to answer is named with what it said. */
async function askAll(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const broken: string[] = [];
  const all = channels();
  const cliChannels = all.filter((c) => c.name.startsWith("cli "));
  const mcpChannels = all.filter((c) => c.name.startsWith("mcp "));
  const httpChannels = all.filter((c) => c.name.startsWith("http "));
  const probe = async (channel: Asked): Promise<void> => {
    try {
      out.set(channel.name, await channel.ask());
    } catch (error) {
      broken.push(`${channel.name}: ${(error as Error).message.split("\n")[0]}`);
    }
  };
  await Promise.all(
    [
      () => runLimited(cliChannels, CLI_IN_FLIGHT, probe),
      () => runLimited(mcpChannels, 1, probe),
      () => runLimited(httpChannels, 8, probe),
    ].map((run) => run()),
  );
  expect(broken).toEqual([]);
  return out;
}

/** Every mistake an answer names, by any of its text, number or id. */
const named = (answer: string): string[] => [
  ...(answer.includes(MARK) ? [MARK] : []),
  ...Object.values(mistakes).flatMap(({ id, ref }) => (answer.includes(id) || new RegExp(`(?<![\\w-])${ref}(?!\\d)`).test(answer) ? [ref] : [])),
];

/** An answer as the values it holds: a page's JSON, a command's, one object a line, or a tool's structured answer. */
function valuesOf(answer: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(answer);
    // A tool's `[structuredContent, content]`: the content's text repeats the first.
    return Array.isArray(parsed) && parsed.length === 2 && parsed[0] !== null && Array.isArray(parsed[1]) && parsed[1][0]?.type === "text" ? [parsed[0]] : [parsed];
  } catch {
    const lines = answer.trim().split("\n");
    return lines.every((line) => line.startsWith("{")) ? lines.map((line) => JSON.parse(line) as unknown) : [];
  }
}
/**
 * What moves on its own: clocks, versions, places in the log, this process and this disk, and what
 * changed since a conversation last looked, which is the log again; and what a review of the work
 * that is right recorded, which stays its history when the ticket a finding was filed as is voided.
 * Everything else an answer counts, how many it lists included, is one of its figures.
 */
const NO_FIGURE = /^(seq|.*Seq|cursor|rank|pid|port|size|bytes|.*Version|version|revision|.*Revision|.*Seconds|.*Ms|waitedHours|wall|available.*|changes|changed|unchanged|flowRecords|reviewIds|.*At|asOf|now|events|latest.*|fingerprint|snapshot|.*Id|id)$/;
function figures(answer: string): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "number") out[path] = value;
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) out[`${path}.length`] = value.length;
    for (const [key, inner] of Object.entries(value)) if (!NO_FIGURE.test(key)) walk(inner, `${path}.${key}`);
  };
  valuesOf(answer).forEach((value, at) => walk(value, at === 0 ? "" : String(at)));
  return out;
}
/** What `after` says otherwise than `before`, as `path: was -> is`. */
function moved(before: Record<string, number>, after: Record<string, number>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]).map((path) => `${path}: ${before[path] ?? "none"} -> ${after[path] ?? "none"}`);
}

function eventsOf(answer: string): Array<{ kind: string; issueId: string | null }> {
  const found: Array<{ kind: string; issueId: string | null }> = [];
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    const row = value as { kind?: unknown; issueId?: unknown };
    if (typeof row.kind === "string" && "issueId" in row) found.push(row as { kind: string; issueId: string | null });
    else for (const inner of Object.values(value)) walk(inner);
  };
  for (const value of valuesOf(answer)) walk(value);
  return found;
}

// ---------------------------------------------------------------- the workspace

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-channels-home-"));
  cwd = mkdtempSync(join(tmpdir(), "staple-channels-cwd-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  for (const slug of [WS, OTHER]) expect((await runCliAsync(["init", "--global", slug], { STAPLE_HOME: home })).status).toBe(0);
  updateConfig(home, { humanName: VP, labs: { pages: true } });
  // Routes of the graph and the milestone picker answer only while these are on.
  expect((await runCliAsync(["labs", "on", "unifiedWorkflow", "--person"], { STAPLE_HOME: home })).status).toBe(0);
  store = resolveWorkspace({ ws: WS }).store;
  other = resolveWorkspace({ ws: OTHER }).store;
  store.setSetting("labs.retraction", true, VP, PERSON.person);
  store.setSetting("labs.coordination", true, VP, PERSON.person);

  store.pages().putPage("guide", "A guide");
  store.pages().putPage("guide", "Updated guide", { baseRevision: 1 });
  const plan = store.plan();
  const horizon = plan.view().horizons[0]!;
  const parent = store.createIssue({ title: "Parent", kind: "epic", estimatedSeconds: 7200 });
  const ticket = store.createIssue({ title: "Right", parent: parent.id, status: "todo", estimatedSeconds: 3600, acceptanceCriteria: ["Works", "Documented"] });
  // In effect before the claim, so the ticket is on it.
  const flow = publishedFlow("Right flow", "workspace");
  const { stored, revision } = readFlows(store, { action: "show", flow }) as FlowDetail;
  writeFlows(store, { action: "draft", flow, stored: stored!, baseRevision: revision }, { actor: VP, ...PERSON });
  store.checkoutIssue(ticket.id, CONTRACT_AGENT);
  store.putDocument(ticket.id, "notes", "Notes.", { author: CONTRACT_AGENT });
  store.addComment(ticket.id, "A comment.", CONTRACT_AGENT);
  store.retractComment(store.addComment(ticket.id, "A wrong comment.", CONTRACT_AGENT).id, { reason: "wrong" }, CONTRACT_AGENT);
  store.putDocument(ticket.id, "wrong", "Wrong.", { author: CONTRACT_AGENT });
  store.retractDocument(ticket.id, "wrong", { reason: "wrong" }, CONTRACT_AGENT);
  const idea = plan.capture({ title: "Right idea", maturity: "shaped", plan: READY_PLAN, horizon: horizon.id }, VP, PERSON);
  plan.adopt(idea.id, ticket.id, CONTRACT_AGENT);
  const toBuild = plan.capture({ title: "Right plan", maturity: "shaped", plan: READY_PLAN }, VP, PERSON);
  const milestone = (store.milestones().create({ title: "October" }, "agent") as { milestone: { id: string; identifier: string } }).milestone;
  store.milestones().addMember(milestone.id, parent.id, {}, CONTRACT_AGENT);
  right = {
    flow,
    parent: parent.identifier,
    ticket: ticket.identifier,
    idea: idea.number!,
    plan: toBuild.number!,
    milestone: milestone.identifier,
    horizon: horizon.identifier,
    waitsElsewhere: other.createIssue({ title: "Waits elsewhere" }).identifier,
    doneElsewhere: other.createIssue({ title: "Done elsewhere", status: "done" }).identifier,
    attempt: (store.db.prepare("SELECT id FROM attempts WHERE issue_id = ?").get(ticket.id) as { id: string }).id,
  };

  mcp = await startMcpClient({ home, cwd, agent: CONTRACT_AGENT });
  expect((await mcp.call("follow_items", { ws: WS, thread: THREAD, refs: [right.ticket, right.idea] })).isError).toBeFalsy();
  ui = startUiServer({ port: 0, hub: false, ws: WS, discoverPullRequests: false });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
});

/** A copy of Staple's own flow, published by the person and set somewhere. */
function publishedFlow(name: string, scope: string): string {
  const person = { actor: VP, ...PERSON };
  const { flow } = writeFlows(store, { action: "duplicate", flow: "staple-default", name }, person) as { flow: { id: string; revision: string } };
  writeFlows(store, { action: "publish", flow: flow.id, baseRevision: flow.revision, note: "First", scope }, person);
  return flow.id;
}

/** The mistakes, and everything that names another record naming one: what waits on it, where it waits, who holds it. */
function makeMistakes(): void {
  const plan = store.plan();
  const id = (ref: string) => store.getIssue(ref).id;
  const wrong = (title: string, extra: Record<string, unknown> = {}) => {
    const issue = store.createIssue({ title: `${MARK} ${title}`, description: `${MARK} text`, assignee: CONTRACT_AGENT, estimatedSeconds: 600, ...extra });
    return { id: issue.id, ref: issue.identifier, title: issue.title };
  };
  const wrongIdea = (title: string, extra: Record<string, unknown> = {}) => {
    const made = plan.capture({ title: `${MARK} ${title}`, maturity: "exploring", brief: `${MARK} brief`, ...extra }, VP, PERSON);
    return { id: made.id, ref: made.number!, title: made.title };
  };
  const ticket = wrong("ticket", { parent: id(right.parent), status: "todo" });
  const epic = wrong("epic", { kind: "epic", parent: id(right.parent) });
  const child = wrong("child", { parent: epic.id, status: "todo" });
  const finding = wrong("finding", { foundIn: id(right.ticket), labels: [MARK] });
  const idea = wrongIdea("idea", { horizon: right.horizon });
  const subIdea = wrongIdea("sub-idea", { parent: idea.id });
  const planned = wrongIdea("planned sub-idea", { parent: right.plan, maturity: "shaped", plan: READY_PLAN });
  const sparked = wrongIdea("sparked idea", { sparkedBy: right.ticket, parent: right.idea });
  mistakes = { ticket, epic, child, idea, subIdea, planned, finding, sparked };

  store.pages().linkPage("guide", ticket.id, { mode: "pinned", author: CONTRACT_AGENT });
  store.addComment(ticket.id, `${MARK} comment`, CONTRACT_AGENT);
  store.putDocument(ticket.id, "notes", `${MARK} notes`, { author: CONTRACT_AGENT });
  store.attachFile(ticket.id, { filename: "wrong.txt", bytes: Buffer.from(MARK), author: CONTRACT_AGENT });
  store.setBlockedBy(id(right.ticket), [ticket.id, child.id], CONTRACT_AGENT);
  const review = recordReview(store, id(right.ticket), { reviewer: "a reviewer", verdict: "changes", findings: 1 }, CONTRACT_AGENT);
  recordFinding(store, id(right.ticket), { review: review.id, number: 1, disposition: "independent", ticket: finding.ref }, CONTRACT_AGENT);
  markCriterion(store, id(right.ticket), 1, { verdict: "met", evidence: [`${ticket.ref}:notes`] }, CONTRACT_AGENT);
  publishedFlow("A flow for one ticket", ticket.ref);
  plan.block(id(right.idea), idea.id, CONTRACT_AGENT);
  plan.adopt(id(right.idea), ticket.id, CONTRACT_AGENT);
  for (const mistake of [ticket.id, child.id]) {
    store.queue().enqueue(mistake, {}, CONTRACT_AGENT);
    store.milestones().addMember(id(right.milestone), mistake, {}, CONTRACT_AGENT);
  }
  const hub = Hub.open();
  try {
    hub.addCrossLink(ticket.ref, right.waitsElsewhere);
    // What the hub's feed says of a mistake: that what it waited on in the other workspace is done.
    hub.addCrossLink(right.doneElsewhere, child.ref);
    hub.notifyResolved(OTHER, right.doneElsewhere);
  } finally {
    hub.close();
  }
}

function voidMistakes(): void {
  const hub = openDb(join(home, "hub.db"));
  try {
    const links = hub.prepare("SELECT * FROM cross_links").all() as Array<Record<string, never>>;
    for (const { id } of [mistakes.ticket, mistakes.epic, mistakes.idea, mistakes.planned, mistakes.finding, mistakes.sparked]) store.voids().void(id, { reason: WHY }, VP, PERSON);
    // The hub of another machine keeps the links: what hides them is the read.
    expect(hub.prepare("SELECT COUNT(*) AS n FROM cross_links").get()).toEqual({ n: 0 });
    for (const link of links) {
      const columns = Object.keys(link);
      hub.prepare(`INSERT INTO cross_links (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((column) => link[column]!));
    }
  } finally {
    hub.close();
  }
}

// ---------------------------------------------------------------- what there is to ask

/** The commands `staple help` names, each with its verbs, and what it takes first: `milestone stream ls` takes `<milestone>`. */
function commandsOf(help: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of help.matchAll(/^ {2}([a-z].*)$/gm)) {
    let usage = match[1]!.split(/ {2,}/)[0]!;
    let names = [""];
    for (;;) {
      const word = /^([a-z][a-z-]*(?:\|[a-z][a-z-]*)*)(?=\s|$)\s*/.exec(usage);
      // `[ls|links|events]` names verbs; `[ref]` is an argument.
      const optional = /^\[([a-z][^\]]*)\]/.exec(usage);
      const words = word ? word[1]!.split("|") : optional && optional[1] !== "ref" ? optional[1]!.split("|").map((entry) => entry.trim().split(" ")[0]!).filter((entry) => /^[a-z][a-z-]*$/.test(entry)) : [];
      if (words.length === 0) break;
      names = names.flatMap((name) => words.map((entry) => `${name} ${entry}`.trim()));
      usage = word ? usage.slice(word[0].length) : "";
    }
    for (const name of names) if (name !== "" && !out.get(name)) out.set(name, usage.split(" ")[0]!);
  }
  return out;
}
const helpText = async (): Promise<string> => (await runCliAsync(["help"], { STAPLE_HOME: home })).stdout;

/** What is here and unclassified, or classified and gone. Both are empty. */
function unclassified(found: Iterable<string>, table: object, elsewhere: Record<string, readonly string[]>, known?: ReadonlySet<string>): { missing: string[]; gone: string[]; twice: string[] } {
  const listed = [...Object.keys(table), ...Object.values(elsewhere).flat()];
  const real = new Set(found);
  return {
    missing: [...real].filter((name) => !listed.includes(name)).sort(),
    gone: listed.filter((name) => !real.has(name) && !known?.has(name)).sort(),
    twice: listed.filter((name, at) => listed.indexOf(name) !== at).sort(),
  };
}
const NOTHING = { missing: [], gone: [], twice: [] };

describe("every read channel", () => {
  it("is classified: a command, verb, tool or route added later is held to this", async () => {
    // The dispatcher's own cases, at its indentation: a subcommand's sit deeper.
    const source = readFileSync(join(REPO_ROOT, "src/cli.ts"), "utf8");
    const words = [...source.matchAll(/^ {4}case "([a-z-]+)":/gm)].map((match) => match[1]!);
    const helped = [...commandsOf(await helpText()).keys()];
    expect(words.length).toBeGreaterThan(50);
    expect(helped.length).toBeGreaterThan(150);
    const commands = [...Object.keys(COMMANDS), ...Object.values(COMMANDS_ELSEWHERE).flat()];
    // Every command of the dispatcher is classified, by itself or by each of its verbs.
    expect(words.filter((word) => !commands.some((name) => name.split(" ")[0] === word))).toEqual([]);
    // Every verb a dispatcher compares belongs to one of its commands, whether or not the help says so.
    const compared = (text: string) => new Set([...text.matchAll(/(?:case |\b(?:sub|verb|action|first|second|positionals\[0\]) ?=== ?)"([a-z][a-z-]*)"/g)].map((match) => match[1]!).filter((word) => word !== "help"));
    // Named in a list there, and compared nowhere.
    const said = new Set<string>(["run hook bind"]);
    const strays: string[] = [];
    for (const file of ["cli.ts", ...readdirSync(join(REPO_ROOT, "src/commands"))]) {
      const text = file === "cli.ts" ? source.replace(/^ {4}case ".*$/gm, "") : readFileSync(join(REPO_ROOT, "src/commands", file), "utf8");
      const dispatcher = DISPATCHERS[file];
      expect(dispatcher !== undefined || file in VERBLESS, `${file} is a command module nobody classified`).toBe(true);
      for (const verb of compared(text)) {
        if ((dispatcher?.not ?? VERBLESS[file] ?? []).includes(verb)) continue;
        const holders = commands.filter((name) => (dispatcher?.commands ?? []).some((command) => name.startsWith(`${command} `)) && name.split(" ").includes(verb));
        if (holders.length === 0) strays.push(`${file}: ${verb}`);
        for (const name of holders) said.add(name);
      }
    }
    expect(strays).toEqual([]);
    expect(unclassified(helped, COMMANDS, COMMANDS_ELSEWHERE, new Set([...said, ...words]))).toEqual(NOTHING);

    const tools = (await mcp.listTools()).map((entry) => entry.name);
    expect(tools.length).toBeGreaterThan(90);
    expect(unclassified(tools, TOOLS, TOOLS_ELSEWHERE)).toEqual(NOTHING);

    const server = readdirSync(join(REPO_ROOT, "src/ui")).filter((file) => file.endsWith(".ts")).map((file) => readFileSync(join(REPO_ROOT, "src/ui", file), "utf8")).join("\n");
    const routes: string[] = [];
    for (const path of new Set([...server.matchAll(/"(\/api\/[a-zA-Z0-9/_-]*[a-zA-Z0-9])"/g)].map((match) => match[1]!))) {
      // The server says which methods a route takes, and runs nothing to say it.
      const response = await fetch(`${origin}${path}`, { method: "OPTIONS", headers: { "x-staple-token": ui.token } });
      expect(response.status, path).toBe(405);
      if (response.headers.get("allow")!.includes("GET")) routes.push(path);
    }
    expect(routes.length).toBeGreaterThan(50);
    expect(unclassified(routes, ROUTES, ROUTES_ELSEWHERE)).toEqual(NOTHING);

    for (const channel of channels()) expect(channel.kind !== "silent" || channel.why, `${channel.name} is silent, for a reason`).toBeTruthy();
  });

  it("is no command that writes: one that answers with nothing to write is a read somebody has to classify", async () => {
    const args = commandsOf(await helpText());
    const probes = COMMANDS_ELSEWHERE.writes!.filter((command) =>
      // What takes text, a name or a file makes something of it: only what names a record is asked about one.
      /^<(ref|blocker|milestone|ticket|consumer|producer|idea)/.test(args.get(command) ?? ""),
    );
    // Give each concurrent lane its own isolated workspace so each lane's `MAX(seq)` check is
    // exact and race-free with zero cross-command interference or write-lock contention.
    const extraSlugs = Array.from({ length: CLI_IN_FLIGHT - 1 }, (_, i) => `${OTHER}-lane-${i + 1}`);
    const extraStores = extraSlugs.map((slug) => initWorkspace({ global: true, slug }).store);
    const lanes: Array<{ slug: string; store: WorkspaceStore }> = [
      { slug: OTHER, store: other },
      ...extraSlugs.map((slug, i) => ({ slug, store: extraStores[i]! })),
    ];
    const reads: string[] = [];
    let next = 0;
    try {
      await Promise.all(
        lanes.map(async ({ slug, store: laneStore }) => {
          const plan = laneStore.plan();
          /** A record of its own for each, so what one command does is no other's. */
          const about = (command: string): string => {
            if (/^(idea)\b/.test(command)) return plan.capture({ title: `For ${command}` }, VP, PERSON).number!;
            if (/^milestone (?!mv)/.test(command)) return (laneStore.milestones().create({ title: `For ${command}` }, "agent") as { milestone: { identifier: string } }).milestone.identifier;
            if (/^horizon/.test(command)) return plan.createHorizon({ name: `For ${command}` }, VP, PERSON).identifier;
            return laneStore.createIssue({ title: `For ${command}`, status: "todo" }).identifier;
          };
          // Every write leaves an event; opening the workspace, which may tidy it, leaves none.
          const log = () => (laneStore.db.prepare("SELECT MAX(seq) AS seq FROM events").get() as { seq: number }).seq;
          while (next < probes.length) {
            const command = probes[next++]!;
            const ref = about(command);
            const was = log();
            const { status } = await runCliAsync([...command.split(" "), ref, "--ws", slug], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
            if (status === 0 && log() === was) reads.push(command);
          }
        }),
      );
    } finally {
      for (const s of extraStores) s.db.close();
      const hub = Hub.open();
      try {
        for (const slug of extraSlugs) hub.unregister(slug, { withLinks: true });
      } finally {
        hub.close();
      }
    }
    expect(probes.length).toBeGreaterThan(40);
    expect(reads).toEqual([]);
  }, 120_000);

  it("names a mistake before it is voided and none after, and counts none, whatever the experiment says", async () => {
    const clean = await askAll();
    makeMistakes();
    const before = await askAll();
    const pinned = { identifier: mistakes.ticket.ref };
    expect(JSON.parse(before.get("http /api/pages/get")!)).toMatchObject({
      links: [pinned], revisions: [{ pinnedBy: [pinned] }, { pinnedBy: [] }],
    });
    // `reads` and `feed` really would have shown one, and `silent` is not a reader that was mistaken for one.
    const wrongly = channels().filter((channel) => (channel.kind === "silent") !== (named(before.get(channel.name)!).length === 0));
    expect(wrongly.map((channel) => `${channel.name} is ${channel.kind} and named ${named(before.get(channel.name)!).join(", ") || "nothing"}`)).toEqual([]);

    voidMistakes();
    store.setSetting("labs.retraction", false, VP, PERSON.person);
    const after = await askAll();

    const ids = new Set(Object.values(mistakes).map(({ id }) => id));
    const leaks: string[] = [];
    const counted: string[] = [];
    for (const channel of channels()) {
      const answer = after.get(channel.name)!;
      if (channel.kind === "feed") {
        const events = eventsOf(answer);
        const own = events.filter((event) => event.issueId !== null && ids.has(event.issueId));
        expect(own.map((event) => event.kind), channel.name).toEqual(own.map(() => "issue_voided"));
        expect(new Set(own.map((event) => event.issueId)), channel.name).toEqual(ids);
        // What stands keeps its history whole, the mistakes it names included.
        const naming = events.filter((event) => !ids.has(event.issueId!) && named(JSON.stringify(event)).length > 0).map((event) => event.kind);
        expect(naming, channel.name).toEqual(expect.arrayContaining(["blockers_changed", "idea_blocked", "idea_linked", "milestone_member_added"]));
        continue;
      }
      if (named(answer).length > 0) leaks.push(`${channel.name}: ${named(answer).join(", ")}`);
      const [was, during, is] = [clean, before, after].map((answers) => figures(answers.get(channel.name)!)) as [Record<string, number>, Record<string, number>, Record<string, number>];
      if (moved(was, during).length > 0) counted.push(channel.name);
      const left = moved(was, is);
      if (left.length > 0 && !channel.counts) leaks.push(`${channel.name} counts otherwise: ${left.slice(0, 6).join("; ")}`);
    }
    expect(leaks).toEqual([]);
    // The figures compared are really there, and really moved while the mistakes stood.
    for (const name of COUNTED) expect(counted, `${name} counted the mistakes`).toContain(name);
  }, 240_000);

  it("lists each mistake where it is asked for the voided ones, with who, when and why, and nothing else", async () => {
    const listing = channels().filter((channel) => channel.voided);
    expect(listing.length).toBeGreaterThan(8);
    const answers = await runLimited(listing, CLI_IN_FLIGHT, async ({ name, voided }) => ({ name, voided: voided!, answer: await voided!.ask() }));
    for (const { name, voided, answer } of answers) {
      for (const [key, { title }] of Object.entries(mistakes)) expect(answer.includes(title), `${name}: ${title}`).toBe((voided.lists as readonly string[]).includes(key));
      for (const said of [VP, WHY]) expect(answer, name).toContain(said);
      expect(answer, name).toMatch(/voided \d{4}-\d\d-\d\d by|\\?"voided\\?":\s*\{\\?"at\\?":\s*\\?"\d{4}/);
      for (const kept of [...(voided.horizons ? [] : ["Right idea"]), "Right plan", '"Right"']) expect(answer, `${name}: ${kept}`).not.toContain(kept);
    }
  }, 60_000);

  it("answers for a mistake named by its own number, saying first that it is voided", async () => {
    expect(await cli(["show", mistakes.ticket.ref])).toMatch(new RegExp(`VOIDED by ${VP} on .*: ${WHY}`));
    expect(await cli(["idea", "show", mistakes.idea.ref])).toMatch(new RegExp(`^VOIDED by ${VP} on .*: ${WHY}`));
    const mark = { by: VP, reason: WHY };
    expect(toolPayload(await mcp.call("get_task", { ws: WS, ref: mistakes.child.ref }))).toMatchObject({ issue: { voided: { ...mark, root: mistakes.epic.id } } });
    expect(toolPayload(await mcp.call("get_idea", { ws: WS, ref: mistakes.subIdea.ref }))).toMatchObject({ idea: { voided: { ...mark, root: mistakes.idea.id } } });
    expect(JSON.parse(await http("/api/plan-idea", `ref=${mistakes.sparked.ref}`))).toMatchObject({ idea: { voided: mark } });
    expect(JSON.parse(await http("/api/issue", `ref=${mistakes.idea.ref}`))).toMatchObject({ issue: { voided: mark }, planRecord: { idea: { voided: mark } } });
  }, 60_000);
});

/** Channels whose figures the mistakes move, by name: were one compared by nothing, it would pass for nothing. */
const COUNTED = [
  "cli timing quality", "cli milestone ls", "mcp show_about", "mcp show_queue", "mcp attention", "mcp timing_quality", "mcp hub_overview", "mcp list_milestones", "mcp compare_plans", "mcp list_horizons",
  "http /api/pages/get", "http /api/pages/search",
  "http /api/hub/workspaces", "http /api/timing/quality", "http /api/analytics", "http /api/analytics/flows", "http /api/calibration", "http /api/milestones", "http /api/plan",
];
