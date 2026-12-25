/**
 * EVERY READ CHANNEL AT ONCE. One workspace holds one mistake of each sort (a ticket, an epic with a
 * child, an idea with a sub-idea, a finding and a sparked idea) beside work that is right, and every
 * command, MCP tool and web route that reads is asked about the right work before the mistakes are
 * voided and after.
 *
 * The channels are not listed here from memory: the commands are read from `src/cli.ts`, the tools
 * from the MCP server's own list and the routes from the server's source and its answer to which
 * methods each takes. One that is not classified below fails the first test, so a reader added
 * later is held to this too:
 *
 *   reads    asked before and after: it names no mistake after. `voided` is how the same channel is
 *            asked for them, and then each mistake it lists says who, when and why.
 *   silent   as `reads`, but it names no other record, before the void either: its answer is about
 *            the record asked for, or a count.
 *   feed     drops everything of a mistake but the void itself, which tells a reader to drop it.
 *   ELSEWHERE  names no ticket or idea of the workspace at all, or writes: with why.
 */
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { CONTRACT_AGENT, REPO_ROOT, runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const WS = "channels";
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
/** The work that is right, by ref, and the mistakes. */
let right: Record<"parent" | "ticket" | "idea" | "milestone" | "horizon" | "attempt", string>;
let mistakes: Record<"ticket" | "epic" | "child" | "idea" | "subIdea" | "finding" | "sparked", { id: string; ref: string; title: string }>;

type Kind = "reads" | "silent" | "feed";
interface Channel<Ask> {
  kind: Kind;
  ask: () => Ask;
  /** The same channel asked for the voided records, and which of them it lists. */
  voided?: { ask: () => Ask; lists: ReadonlyArray<keyof typeof mistakes>; /** The horizons come along as they are, with the steps of the ideas on them. */ horizons?: true };
}
const TICKETS = ["ticket", "epic", "child", "finding"] as const;
const IDEAS = ["idea", "subIdea", "sparked"] as const;
const ALL = [...TICKETS, ...IDEAS] as const;

// ---------------------------------------------------------------- the CLI, by command

const COMMANDS: Record<string, Channel<string[]> | Array<Channel<string[]>>> = {
  ls: [
    { kind: "reads", ask: () => ["ls", "--all"], voided: { ask: () => ["ls", "--voided"], lists: ALL } },
    { kind: "reads", ask: () => ["ls", "--all", "-q", MARK, "--json"], voided: { ask: () => ["ls", "--voided", "-q", MARK], lists: ALL } },
  ],
  tree: { kind: "reads", ask: () => ["tree"], voided: { ask: () => ["tree", "--voided"], lists: ALL } },
  board: { kind: "reads", ask: () => ["board"], voided: { ask: () => ["board", "--voided"], lists: ALL } },
  inbox: { kind: "reads", ask: () => ["inbox"], voided: { ask: () => ["inbox", "--voided"], lists: ALL } },
  idea: [
    { kind: "reads", ask: () => ["idea", "ls"], voided: { ask: () => ["idea", "ls", "--voided"], lists: IDEAS } },
    { kind: "reads", ask: () => ["idea", "ls", "--json"], voided: { ask: () => ["idea", "ls", "--voided", "--json"], lists: IDEAS } },
    { kind: "reads", ask: () => ["idea", "show", right.idea, "--json"] },
  ],
  plan: { kind: "reads", ask: () => ["plan", "show", "--json"] },
  horizon: { kind: "reads", ask: () => ["horizon", "ls", "--json"] },
  show: [
    { kind: "reads", ask: () => ["show", right.ticket] },
    { kind: "reads", ask: () => ["show", right.parent, "--json"] },
  ],
  next: { kind: "reads", ask: () => ["next"] },
  queue: { kind: "reads", ask: () => ["queue", "--all"] },
  milestone: { kind: "reads", ask: () => ["milestone", "show", right.milestone, "--json"] },
  catchup: { kind: "reads", ask: () => ["catchup", right.parent, "--json"] },
  attention: { kind: "silent", ask: () => ["attention", "--json"] },
  events: { kind: "feed", ask: () => ["events", "--json"] },
  compare: { kind: "reads", ask: () => ["compare", right.parent, right.ticket, "--json"] },
  forecast: { kind: "reads", ask: () => ["forecast", right.parent, "--json"] },
  calibrate: { kind: "silent", ask: () => ["calibrate", "--json"] },
  timing: { kind: "silent", ask: () => ["timing", "quality", "--json"] },
  attempts: { kind: "silent", ask: () => ["attempts", right.ticket, "--json"] },
  overlaps: { kind: "silent", ask: () => ["overlaps", "--json"] },
  instructions: { kind: "silent", ask: () => ["instructions", right.ticket, "--json"] },
  run: { kind: "silent", ask: () => ["run", "status", "--json"] },
  doc: { kind: "silent", ask: () => ["doc", right.ticket, "notes"] },
  file: { kind: "silent", ask: () => ["file", "ls", right.ticket, "--json"] },
  hub: { kind: "silent", ask: () => ["hub", "ls", "--json"] },
  doctor: { kind: "silent", ask: () => ["doctor", "--json"] },
};
/** Aliases, writes and what is about this machine or the vocabulary. A write's answer is about the record it wrote. */
const COMMANDS_ELSEWHERE: Record<string, readonly string[]> = {
  writes: ["create", "new", "attempt", "checkout", "start", "done", "cancel", "update", "status", "estimate", "release", "gate", "approve", "request-changes", "block", "blocked-by", "criteria", "move", "wait", "verdict", "verify", "source", "contract", "relate", "link", "comment", "branch", "checkpoint", "overlap", "migrate"],
  "the void itself, which names what it takes": ["void"],
  "the vocabulary": ["statuses", "kinds"],
  "this machine, its settings and services": ["acp", "guide", "init", "integrations", "open", "ui", "config", "install", "skill", "add", "discover", "cloud", "budget", "labs", "settings"],
};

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
    { kind: "reads", ask: () => ({ ref: right.parent }) },
  ],
  get_idea: { kind: "reads", ask: () => ({ ref: right.idea }) },
  list_horizons: { kind: "reads", ask: () => ({}) },
  list_queue: { kind: "reads", ask: () => ({ all: true }) },
  show_queue: { kind: "reads", ask: () => ({}) },
  next_task: { kind: "reads", ask: () => ({}) },
  get_milestone: { kind: "reads", ask: () => ({ ref: right.milestone }) },
  list_milestones: { kind: "reads", ask: () => ({}) },
  catch_up: { kind: "reads", ask: () => ({ since: "1d" }) },
  events_since: { kind: "feed", ask: () => ({ since: 0, limit: 500 }) },
  show_ticket: { kind: "silent", ask: () => ({ ref: right.ticket }) },
  show_progress: { kind: "silent", ask: () => ({ ref: right.parent }) },
  show_thread: { kind: "reads", ask: () => ({ thread: THREAD }) },
  list_thread: { kind: "silent", ask: () => ({ thread: THREAD }) },
  thread_snapshot: { kind: "reads", ask: () => ({ thread: THREAD }) },
  show_about: { kind: "silent", ask: () => ({}) },
  hub_overview: { kind: "silent", ask: () => ({}) },
  attention: { kind: "silent", ask: () => ({}) },
  compare_plans: { kind: "reads", ask: () => ({ refs: [right.parent, right.ticket] }) },
  forecast: { kind: "reads", ask: () => ({ ref: right.parent }) },
  timing_quality: { kind: "silent", ask: () => ({}) },
  calibration_cohorts: { kind: "silent", ask: () => ({}) },
  overlaps: { kind: "silent", ask: () => ({}) },
  check_flow_gate: { kind: "silent", ask: () => ({ ref: right.ticket }) },
  list_comments: { kind: "silent", ask: () => ({ ref: right.ticket }) },
  get_document: { kind: "silent", ask: () => ({ ref: right.ticket, key: "notes" }) },
  list_document_revisions: { kind: "silent", ask: () => ({ ref: right.ticket, key: "notes" }) },
  list_files: { kind: "silent", ask: () => ({ ref: right.ticket }) },
  list_attempts: { kind: "silent", ask: () => ({ ref: right.ticket }) },
  get_attempt: { kind: "silent", ask: () => ({ attempt_id: right.attempt }) },
  run_status: { kind: "silent", ask: () => ({}) },
};
const TOOLS_ELSEWHERE: Record<string, readonly string[]> = {
  "the void itself, which names what it would take": ["void_issue"],
  "the vocabulary and the settings": ["list_statuses", "list_kinds", "list_settings", "get_setting"],
  "this machine, its accounts and services": ["integration_read", "check_guide", "cloud_status", "conflict_list", "get_budget", "list_budget_samples", "list_acp_usage"],
  "another repository's source": ["source_change"],
};

// ---------------------------------------------------------------- the web server, by route

const ROUTES: Record<string, Channel<string> | Array<Channel<string>>> = {
  "/api/issues": { kind: "reads", ask: () => "", voided: { ask: () => "voided=1", lists: TICKETS } },
  "/api/plan": { kind: "reads", ask: () => "", voided: { ask: () => "voided=1", lists: IDEAS, horizons: true } },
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
  "/api/connections": { kind: "reads", ask: () => `ref=${right.ticket}` },
  "/api/queue": { kind: "reads", ask: () => "all=1" },
  "/api/queues": { kind: "reads", ask: () => "all=1" },
  "/api/queue/next": { kind: "reads", ask: () => "" },
  "/api/milestone": { kind: "reads", ask: () => `ref=${right.milestone}` },
  "/api/events": { kind: "feed", ask: () => "since=0&limit=500" },
  "/api/search": { kind: "reads", ask: () => `q=${MARK.slice(0, -1)}` },
  "/api/milestones": { kind: "reads", ask: () => "all=1" },
  "/api/milestone-candidate": { kind: "silent", ask: () => `ref=${right.ticket}` },
  "/api/bootstrap": { kind: "silent", ask: () => "" },
  "/api/poll": { kind: "silent", ask: () => "" },
  "/api/plan-files": { kind: "silent", ask: () => "" },
  "/api/projects": { kind: "silent", ask: () => "" },
  "/api/runs": { kind: "silent", ask: () => "" },
  "/api/attention": { kind: "silent", ask: () => "" },
  "/api/overlaps": { kind: "silent", ask: () => "" },
  "/api/revisions": { kind: "silent", ask: () => `ref=${right.ticket}&key=notes` },
  "/api/document": { kind: "silent", ask: () => `ref=${right.ticket}&key=notes` },
  "/api/compare": { kind: "reads", ask: () => `ref=${right.parent}&ref=${right.ticket}` },
  "/api/forecast": { kind: "reads", ask: () => `ref=${right.parent}` },
  "/api/timing/quality": { kind: "silent", ask: () => "" },
  "/api/calibration": { kind: "silent", ask: () => "" },
  "/api/analytics": { kind: "silent", ask: () => "" },
  "/api/analytics/roi": { kind: "silent", ask: () => "" },
  "/api/analytics/roi/tickets": { kind: "silent", ask: () => "roleId=engineer&lens=measured" },
  "/api/flow-gates/check": { kind: "silent", ask: () => `ref=${right.ticket}` },
  "/api/usage": { kind: "silent", ask: () => "" },
};
const ROUTES_ELSEWHERE: Record<string, readonly string[]> = {
  "a file's bytes, by its id": ["/api/file", "/api/document-file"],
  "one run or source, by its id": ["/api/run", "/api/sources/change", "/api/sources/detect", "/api/source-repositories"],
  "the vocabulary, the settings and the experiments": ["/api/settings", "/api/labs", "/api/analytics/cost-model", "/api/members-cache", "/api/retractable"],
};

// ---------------------------------------------------------------- asking

const cli = async (args: string[]): Promise<string> => {
  const result = await runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
  // Doctor exits by what it finds; what it says is what is read here.
  if (args[0] !== "doctor") expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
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
  ask: () => Promise<string>;
  voided?: { ask: () => Promise<string>; lists: ReadonlyArray<keyof typeof mistakes>; horizons?: true };
}
function asked<Ask>(surface: string, table: Record<string, Channel<Ask> | Array<Channel<Ask>>>, run: (name: string, ask: Ask) => Promise<string>): Asked[] {
  return Object.entries(table).flatMap(([name, channels]) =>
    [channels].flat().map((channel, at) => ({
      name: `${surface} ${name}${at === 0 ? "" : ` (${at + 1})`}`,
      kind: channel.kind,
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

/** Every mistake an answer names, by any of its text, number or id. */
const named = (answer: string): string[] => [
  ...(answer.includes(MARK) ? [MARK] : []),
  ...Object.values(mistakes).flatMap(({ id, ref }) => (answer.includes(id) || new RegExp(`(?<![\\w-])${ref}(?!\\d)`).test(answer) ? [ref] : [])),
];

function eventsOf(answer: string): Array<{ kind: string; issueId: string | null }> {
  const found: Array<{ kind: string; issueId: string | null }> = [];
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    const row = value as { kind?: unknown; issueId?: unknown };
    if (typeof row.kind === "string" && "issueId" in row) found.push(row as { kind: string; issueId: string | null });
    for (const inner of Object.values(value)) {
      if (typeof inner === "string" && inner.startsWith("{")) {
        try {
          walk(JSON.parse(inner));
        } catch {
          // Text that is no JSON names no event.
        }
      } else walk(inner);
    }
  };
  for (const line of answer.trim().split("\n")) walk(JSON.parse(line));
  return found;
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-channels-home-"));
  cwd = mkdtempSync(join(tmpdir(), "staple-channels-cwd-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  expect((await runCliAsync(["init", "--global", WS], { STAPLE_HOME: home })).status).toBe(0);
  updateConfig(home, { humanName: VP });
  // Routes of the graph and the milestone picker answer only while these are on.
  expect((await runCliAsync(["labs", "on", "unifiedWorkflow", "--person"], { STAPLE_HOME: home })).status).toBe(0);
  store = resolveWorkspace({ ws: WS }).store;
  store.setSetting("labs.retraction", true, VP, PERSON.person);
  store.setSetting("labs.coordination", true, VP, PERSON.person);

  const plan = store.plan();
  const horizon = plan.view().horizons[0]!;
  const parent = store.createIssue({ title: "Parent", kind: "epic", estimatedSeconds: 7200 });
  const ticket = store.createIssue({ title: "Right", parent: parent.id, status: "todo", estimatedSeconds: 3600 });
  store.checkoutIssue(ticket.id, CONTRACT_AGENT);
  store.putDocument(ticket.id, "notes", "Notes.", { author: CONTRACT_AGENT });
  store.addComment(ticket.id, "A comment.", CONTRACT_AGENT);
  const idea = plan.capture({ title: "Right idea", maturity: "shaped", plan: READY_PLAN, horizon: horizon.id }, VP, PERSON);
  const milestone = (store.milestones().create({ title: "October" }, "agent") as { milestone: { id: string; identifier: string } }).milestone;

  const wrong = (title: string, extra: Record<string, unknown> = {}) => {
    const issue = store.createIssue({ title: `${MARK} ${title}`, description: `${MARK} text`, assignee: CONTRACT_AGENT, estimatedSeconds: 600, ...extra });
    return { id: issue.id, ref: issue.identifier, title: issue.title };
  };
  const wrongIdea = (title: string, extra: Record<string, unknown> = {}) => {
    const made = plan.capture({ title: `${MARK} ${title}`, maturity: "exploring", brief: `${MARK} brief`, ...extra }, VP, PERSON);
    return { id: made.id, ref: made.number!, title: made.title };
  };
  const wrongTicket = wrong("ticket", { parent: parent.id, status: "todo" });
  const wrongEpic = wrong("epic", { kind: "epic", parent: parent.id });
  const wrongChild = wrong("child", { parent: wrongEpic.id, status: "todo" });
  const finding = wrong("finding", { foundIn: ticket.id });
  const wrongTop = wrongIdea("idea", { horizon: horizon.id });
  const subIdea = wrongIdea("sub-idea", { parent: wrongTop.id });
  const sparked = wrongIdea("sparked idea", { sparkedBy: ticket.identifier, parent: idea.id });
  mistakes = { ticket: wrongTicket, epic: wrongEpic, child: wrongChild, idea: wrongTop, subIdea, finding, sparked };

  // Everything that names another record names a mistake: what it waits on, where it waits, who holds it.
  store.addComment(wrongTicket.id, `${MARK} comment`, CONTRACT_AGENT);
  store.putDocument(wrongTicket.id, "notes", `${MARK} notes`, { author: CONTRACT_AGENT });
  store.setBlockedBy(ticket.id, [wrongTicket.id, wrongChild.id], CONTRACT_AGENT);
  plan.block(idea.id, wrongTop.id, CONTRACT_AGENT);
  plan.adopt(idea.id, wrongTicket.id, CONTRACT_AGENT);
  for (const id of [wrongTicket.id, wrongChild.id]) {
    store.queue().enqueue(id, {}, CONTRACT_AGENT);
    store.milestones().addMember(milestone.id, id, {}, CONTRACT_AGENT);
  }
  right = {
    parent: parent.identifier,
    ticket: ticket.identifier,
    idea: idea.number!,
    milestone: milestone.identifier,
    horizon: horizon.identifier,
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

/** What is here and unclassified, or classified and gone. Both are empty. */
function unclassified(found: Iterable<string>, table: object, elsewhere: Record<string, readonly string[]>): { missing: string[]; gone: string[] } {
  const known = new Set([...Object.keys(table), ...Object.values(elsewhere).flat()]);
  const real = new Set(found);
  return { missing: [...real].filter((name) => !known.has(name)).sort(), gone: [...known].filter((name) => !real.has(name)).sort() };
}

describe("every read channel", () => {
  it("is classified: a command, tool or route added later is held to this", async () => {
    // The dispatcher's own cases, at its indentation: a subcommand's sit deeper.
    const commands = [...readFileSync(join(REPO_ROOT, "src/cli.ts"), "utf8").matchAll(/^ {4}case "([a-z-]+)":/gm)].map((match) => match[1]!);
    expect(commands.length).toBeGreaterThan(50);
    expect(unclassified(commands, COMMANDS, COMMANDS_ELSEWHERE)).toEqual({ missing: [], gone: [] });

    const tools = (await mcp.listTools()).filter((entry) => entry.annotations?.readOnlyHint === true).map((entry) => entry.name);
    expect(tools.length).toBeGreaterThan(30);
    expect(unclassified(tools, TOOLS, TOOLS_ELSEWHERE)).toEqual({ missing: [], gone: [] });

    const source = readdirSync(join(REPO_ROOT, "src/ui")).filter((file) => file.endsWith(".ts")).map((file) => readFileSync(join(REPO_ROOT, "src/ui", file), "utf8")).join("\n");
    const paths = [...new Set([...source.matchAll(/"(\/api\/[a-zA-Z0-9/_-]*[a-zA-Z0-9])"/g)].map((match) => match[1]!))];
    // What the hub's list, sync, budget capture, hooks and updates answer is about this machine.
    const machine = /^\/api\/(hub|cloud|budget|hooks|update|fs|integrations|health)(\/|$)/;
    const routes: string[] = [];
    for (const path of paths.filter((entry) => !machine.test(entry))) {
      // The server says which methods a route takes, and runs nothing to say it.
      const response = await fetch(`${origin}${path}`, { method: "OPTIONS", headers: { "x-staple-token": ui.token } });
      expect(response.status, path).toBe(405);
      if (response.headers.get("allow")!.includes("GET")) routes.push(path);
    }
    expect(routes.length).toBeGreaterThan(30);
    expect(unclassified(routes, ROUTES, ROUTES_ELSEWHERE)).toEqual({ missing: [], gone: [] });
  });

  it("names a mistake before it is voided and none after, whatever the experiment says", async () => {
    const before = new Map<string, string[]>();
    const broken: string[] = [];
    for (const channel of channels()) {
      try {
        before.set(channel.name, named(await channel.ask()));
      } catch (error) {
        broken.push(`${channel.name}: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    expect(broken).toEqual([]);
    // `reads` really would have shown one, and `silent` is not a reader that was mistaken for one.
    const wrongly = channels().filter((channel) => (channel.kind === "silent") !== (before.get(channel.name)!.length === 0));
    expect(wrongly.map((channel) => `${channel.name} is ${channel.kind} and named ${before.get(channel.name)!.join(", ") || "nothing"}`)).toEqual([]);

    for (const { id } of [mistakes.ticket, mistakes.epic, mistakes.idea, mistakes.finding, mistakes.sparked]) store.voids().void(id, { reason: WHY }, VP, PERSON);
    store.setSetting("labs.retraction", false, VP, PERSON.person);

    const leaks: string[] = [];
    const ids = new Set(Object.values(mistakes).map(({ id }) => id));
    for (const channel of channels()) {
      const answer = await channel.ask();
      if (channel.kind === "feed") {
        const kept = eventsOf(answer).filter((event) => event.issueId !== null && ids.has(event.issueId));
        expect(kept.length, channel.name).toBe(ids.size);
        if (kept.some((event) => event.kind !== "issue_voided")) leaks.push(`${channel.name}: ${JSON.stringify(kept)}`);
      } else if (named(answer).length > 0) leaks.push(`${channel.name}: ${named(answer).join(", ")}`);
    }
    expect(leaks).toEqual([]);
  }, 180_000);

  it("lists each mistake where it is asked for the voided ones, with who, when and why, and nothing else", async () => {
    const titles = Object.fromEntries(Object.entries(mistakes).map(([key, { title }]) => [key, title]));
    const listing = channels().filter((channel) => channel.voided);
    expect(listing.length).toBeGreaterThan(8);
    for (const { name, voided } of listing) {
      const answer = await voided!.ask();
      for (const [key, title] of Object.entries(titles)) expect(answer.includes(title), `${name}: ${title}`).toBe((voided!.lists as readonly string[]).includes(key));
      for (const said of [VP, WHY]) expect(answer, name).toContain(said);
      expect(answer, name).toMatch(/voided \d{4}-\d\d-\d\d by|\\?"voided\\?":\s*\{\\?"at\\?":\s*\\?"\d{4}/);
      for (const kept of [...(voided!.horizons ? [] : ["Right idea"]), '"Right"', "October"]) expect(answer, `${name}: ${kept}`).not.toContain(kept);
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
