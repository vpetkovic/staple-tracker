/**
 * What a voided record leaves on the surfaces agents and people read: the CLI, MCP and the web
 * server, each asked everything that lists, counts or rolls up tickets, with the `retraction`
 * experiment on and off, and each asked for the voided ones by name.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { CONTRACT_AGENT, runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";

const WS = "hidews";
const VP = "Ada Person";
const PERSON = { person: { via: "cli" } } as const;
/** In every voided record's title and nowhere else, so one leaked by any field of any answer is found. */
const MARK = "zzmistake";

let home: string;
let emptyDir: string;
let mcp: McpHarness;
let ui: UiHandle;
let origin: string;
let store: WorkspaceStore;
let made: { epic: string; child: string; idea: string; kept: string; parent: string };

const cli = async (...args: string[]): Promise<string> => {
  const result = await runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
  expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
  return result.stdout;
};
const tool = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
  const result = await mcp.call(name, { ws: WS, ...args });
  expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).toBeFalsy();
  return JSON.stringify([result.structuredContent, result.content]);
};
const http = async (path: string): Promise<string> => {
  const response = await fetch(`${origin}${path}${path.includes("?") ? "&" : "?"}ws=${WS}`, { headers: { "x-staple-token": ui.token } });
  expect(response.status, path).toBe(200);
  return await response.text();
};

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-hide-surfaces-home-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-hide-surfaces-cwd-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  expect((await runCliAsync(["init", "--global", WS], { STAPLE_HOME: home })).status).toBe(0);
  updateConfig(home, { humanName: VP });
  // The graph of one record is this view's read.
  expect((await runCliAsync(["labs", "on", "unifiedWorkflow", "--person"], { STAPLE_HOME: home })).status).toBe(0);
  store = resolveWorkspace({ ws: WS }).store;
  store.setSetting("labs.retraction", true, VP, PERSON.person);

  const parent = store.createIssue({ title: "Parent", kind: "epic" });
  const kept = store.createIssue({ title: "Kept", parent: parent.id, status: "todo" });
  const epic = store.createIssue({ title: `${MARK} epic`, kind: "epic", parent: parent.id, assignee: CONTRACT_AGENT });
  const child = store.createIssue({ title: `${MARK} task`, parent: epic.id, status: "todo", description: "misleading" });
  store.setBlockedBy(kept.id, [child.id], "agent");
  store.createIssue({ title: `${MARK} finding`, foundIn: kept.id });
  const idea = store.plan().capture({ title: `${MARK} idea`, sparkedBy: kept.identifier }, "agent");
  store.queue().enqueue(child.id, {}, "agent");
  made = { epic: epic.identifier, child: child.identifier, idea: idea.id, kept: kept.identifier, parent: parent.identifier };

  mcp = await startMcpClient({ home, cwd: emptyDir, agent: CONTRACT_AGENT });
  ui = startUiServer({ port: 0, hub: false, ws: WS, discoverPullRequests: false });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(emptyDir, { recursive: true, force: true });
});

/** Every read of this ticket's surfaces, as [name, answer]. Each names a mistake before the void. */
async function readAll(): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [];
  for (const args of [["ls", "--all"], ["ls", "--all", "--json"], ["ls", "-q", MARK], ["tree"], ["tree", made.parent, "--json"], ["board"], ["board", "--json"], ["inbox"], ["show", made.kept], ["show", made.parent, "--json"], ["queue", "--all"], ["next"]]) {
    out.push([args.join(" "), await cli(...args)]);
  }
  for (const [name, args] of [
    ["list_tasks", { include_resolved: true }],
    ["list_tasks", { q: MARK, include_resolved: true }],
    ["inbox", {}],
    ["get_task", { ref: made.kept }],
    ["get_task", { ref: made.parent }],
    ["show_ticket", { ref: made.kept }],
    ["show_progress", { ref: made.parent }],
    ["list_queue", { all: true }],
    ["next_task", {}],
    ["show_queue", {}],
  ] as const) {
    out.push([`${name} ${JSON.stringify(args)}`, await tool(name, args)]);
  }
  for (const path of ["/api/issues", "/api/inbox", "/api/graph", `/api/graph?root=${made.parent}`, `/api/issue?ref=${made.kept}`, `/api/agent-context?ref=${made.parent}`, "/api/queue?all=1", `/api/connections?ref=${made.kept}`]) {
    out.push([path, await http(path)]);
  }
  return out;
}

/** Void whichever of the mistakes stands: the epic with its ticket, the idea and the finding. */
function voidMistakes(): void {
  store.setSetting("labs.retraction", true, VP, PERSON.person);
  const finding = store.listIssues({ q: `${MARK} finding` }).map((issue) => issue.id);
  for (const ref of [made.epic, made.idea, ...finding]) {
    if (!store.getIssue(ref).voided) store.voids().void(ref, { reason: "scaffolded twice" }, VP, PERSON);
  }
}

describe("a mistake on every surface", () => {
  it("is read everywhere before the void, nowhere after it whatever the experiment says, and again once restored", async () => {
    const before = await readAll();
    // The two cards name no other ticket. Every other read proves it would have shown one.
    const silent = before.filter(([, answer]) => !answer.includes(MARK) && !answer.includes(made.child)).map(([name]) => name);
    expect(silent).toEqual([`show_ticket ${JSON.stringify({ ref: made.kept })}`, `show_progress ${JSON.stringify({ ref: made.parent })}`]);
    const poll = async () => (JSON.parse(await http("/api/poll")) as { fingerprint: string }).fingerprint;
    const about = async () => ((await mcp.call("show_about", { ws: WS })).structuredContent as { workspace: { total: number } }).workspace.total;
    const ids = async () => (JSON.parse(await http(`/api/search?q=${MARK}`)) as { ids: string[] }).ids.length;
    // Past the connection's own counters and the newest event: how many records a page shows.
    const shown = async () => Number(/db\d+:\d+:\d+:(\d+):/.exec(await poll())![1]);
    const was = { shown: await shown(), poll: await poll(), about: await about(), ids: await ids() };
    expect(was.ids).toBeGreaterThan(0);

    voidMistakes();
    for (const on of [true, false]) {
      store.setSetting("labs.retraction", on, VP, PERSON.person);
      for (const [name, answer] of await readAll()) {
        expect(answer.includes(MARK) || answer.includes(made.child) || answer.includes("misleading"), `${name}, experiment ${on ? "on" : "off"}: ${answer.slice(0, 2000)}`).toBe(false);
      }
      expect(await ids()).toBe(0);
      expect(await about()).toBe(was.about - 3);
    }
    expect(await poll()).not.toBe(was.poll);
    expect(await shown()).toBe(was.shown - 4);

    // The feeds keep the void, which says to drop it, and nothing else of it.
    const kinds = (events: Array<{ kind: string; issueId: string | null }>) => [...new Set(events.filter((event) => event.issueId === store.getIssue(made.child).id).map((event) => event.kind))];
    expect(kinds(JSON.parse(`[${(await cli("events", "--json")).trim().split("\n").join(",")}]`).flat())).toEqual(["issue_voided"]);
    expect(kinds(toolPayload(await mcp.call("events_since", { ws: WS, since: 0, limit: 500 })) as never[])).toEqual(["issue_voided"]);

    store.setSetting("labs.retraction", true, VP, PERSON.person);
    store.voids().restore(made.epic, VP, PERSON);
    expect(await cli("ls", "--all")).toContain(`${MARK} task`);
  }, 120_000);

  it("can be inspected by name on each list, with who, when and why, while the experiment is off", async () => {
    voidMistakes();
    store.setSetting("labs.retraction", false, VP, PERSON.person);
    const said = new RegExp(`${made.child} .*${MARK} task.* · voided \\d{4}-\\d\\d-\\d\\d by ${VP} with ${made.epic}: scaffolded twice`);
    for (const args of [["ls", "--voided"], ["ls", "--voided", "--kind", "task"], ["tree", "--voided"], ["tree", made.parent, "--voided"], ["board", "--voided"]]) {
      expect(await cli(...args), args.join(" ")).toMatch(said);
    }
    // Asked of one record, it answers for that record.
    expect(await cli("tree", made.kept, "--voided")).toMatch(new RegExp(`Kept\\n\\(nothing is voided\\)\\n$`));
    expect(await cli("tree", made.parent, "--voided")).not.toContain("nothing is voided");
    const listed = JSON.parse(await cli("ls", "--voided", "--json")) as Array<{ title: string; voided: unknown }>;
    expect(listed.map((issue) => issue.title).sort()).toEqual([`${MARK} epic`, `${MARK} finding`, `${MARK} idea`, `${MARK} task`]);
    for (const issue of listed) expect(issue.voided).toMatchObject({ by: VP, reason: "scaffolded twice" });
    expect(await cli("ls", "--voided")).not.toContain("Kept");
    expect(await cli("inbox", "--voided", "--assignee", CONTRACT_AGENT)).toMatch(new RegExp(`${made.epic} .* · voided .* by ${VP}: scaffolded twice`));
    expect(await cli("inbox", "--voided", "--assignee", "nobody")).toContain("(nothing is voided)");
    expect((await runCliAsync(["inbox", "--voided", "--hub"], { STAPLE_HOME: home })).status).toBe(2);

    const page = toolPayload(await mcp.call("list_tasks", { ws: WS, voided: true, limit: 3 })) as { items: Array<{ voided?: unknown }>; nextCursor: string };
    expect(page.items).toHaveLength(3);
    for (const item of page.items) expect(item.voided).toMatchObject({ by: VP, reason: "scaffolded twice" });
    const next = toolPayload(await mcp.call("list_tasks", { ws: WS, voided: true, limit: 3, cursor: page.nextCursor })) as { items: unknown[]; hasMore: boolean };
    expect(next).toMatchObject({ items: [{ voided: { by: VP } }], hasMore: false });
    const plain = toolPayload(await mcp.call("list_tasks", { ws: WS })) as { items: Array<Record<string, unknown>> };
    expect(plain.items.every((item) => !("voided" in item))).toBe(true);

    // By its own ref it still answers, and says so first.
    expect(await cli("show", made.child)).toContain("VOIDED by");
  }, 60_000);

  it("is named by no autopilot run it stopped, on any surface that shows one", async () => {
    store.setSetting("labs.retraction", true, VP, PERSON.person);
    const run = "zzautopilot";
    const epic = store.createIssue({ title: `${run} epic`, kind: "epic" });
    const child = store.createIssue({ title: `${run} task`, parent: epic.id });
    store.updateIssue(child.id, { status: "blocked", unblockOwner: VP, unblockAction: "decide" }, "agent");
    const { id } = store.runs().start({ actor: "bot", scope: epic.identifier });
    expect(store.runs().continue({ actor: "bot" })).toMatchObject({ action: "stop", reason: "vp_blocked" });
    const hub = async (): Promise<string> => {
      const result = await runCliAsync(["attention", "--hub", "--json"], { STAPLE_HOME: home });
      expect(result.status, result.stderr).toBe(0);
      const listed = await mcp.call("attention", { hub: true });
      return result.stdout + JSON.stringify([listed.structuredContent, listed.content]);
    };
    const read = async (): Promise<Array<[string, string]>> => [
      ["attention", (await cli("attention")) + (await cli("attention", "--json"))],
      ["attention over the hub", await hub()],
      ["mcp attention", await tool("attention")],
      ["/api/attention", await http("/api/attention")],
      ["/api/runs", await http("/api/runs?all=1")],
      ["/api/run", await http(`/api/run?id=${id}`)],
      ["mcp run_status", await tool("run_status", { run_id: id })],
      ["mcp run_status, all", await tool("run_status", { all: true })],
      ["run status", (await cli("run", "status", id)) + (await cli("run", "status", "--all", "--json"))],
    ];
    const names = (answer: string) => [epic.identifier, child.identifier, run].filter((word) => new RegExp(`${word}(?!\\d)`).test(answer));
    for (const [name, answer] of await read()) expect(names(answer), name).toContain(epic.identifier);
    store.voids().void(epic.id, { reason: "scaffolded twice" }, VP, PERSON);
    for (const on of [true, false]) {
      store.setSetting("labs.retraction", on, VP, PERSON.person);
      for (const [name, answer] of await read()) expect(names(answer), `${name}: ${answer.slice(0, 1500)}`).toEqual([]);
    }
    const rows = JSON.parse(await http("/api/attention")) as { rows: Array<{ runId?: string }> };
    expect(rows.rows.filter((row) => row.runId === id)).toEqual([]);
    // The verbs that change a run answer it the same way.
    const verbs = store.runs().start({ actor: "bot", scope: "queue" });
    const taken = store.runs().continue({ actor: "bot" }) as { ref: string };
    const holds = (answer: string) => new RegExp(`${taken.ref}(?!\\d)`).test(answer);
    expect(holds(await cli("run", "pause", verbs.id, "--json"))).toBe(true);
    store.db.prepare("UPDATE issues SET status = 'cancelled', checkout_agent = NULL, voided_at = '2026-12-01T00:00:00.000Z', void_root = id WHERE identifier = ?").run(taken.ref);
    for (const [name, answer] of [
      ["resume", await cli("run", "resume", verbs.id, "--json")],
      ["pause", await cli("run", "pause", verbs.id)],
      ["mcp resume", await tool("resume_run", { run_id: verbs.id, actor: "bot" })],
      ["mcp pause", await tool("pause_run", { run_id: verbs.id, actor: "bot" })],
      ["mcp stop", await tool("stop_run", { run_id: verbs.id, actor: "bot" })],
    ] as const) expect(holds(answer), `${name}: ${answer}`).toBe(false);
    const again = store.runs().start({ actor: "bot", scope: "queue" });
    store.db.prepare("INSERT INTO run_tickets SELECT ?, seq, issue_id, identifier, taken_at, outcome, reason, attempt_id, recorded_at, workspace, speculative FROM run_tickets WHERE run_id = ?").run(again.id, verbs.id);
    expect(holds(await cli("run", "stop", again.id, "--json"))).toBe(false);
    // The run is still there to look at, over a record it does not name.
    expect(JSON.parse(await http(`/api/run?id=${id}`))).toMatchObject({ title: "A voided record", issues: [], run: { id, scope: { identifier: null }, stop: { reason: "vp_blocked" } } });
  }, 120_000);
});
