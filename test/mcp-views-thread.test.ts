/// <reference lib="dom" />
/**
 * The In this thread view (`ui://staple/thread`), served by the packaged `staple mcp` and
 * rendered in the minimal, host-agnostic MCP Apps host.
 *
 * `show_thread` answers with one page of what a conversation follows and declares the view;
 * `thread_snapshot` and `list_thread` stay the agent's reads. A host without MCP Apps gets the
 * same facts as text. In the host the card is a list of its own, distinct from the queue:
 * decisions and blockers first, then what changed since the last read, then the rest. A person
 * tracks and stops tracking items, refreshes, marks changes read, and opens a row inside the
 * card, then Back lands on the same row with keyboard focus and the sections they opened. An
 * empty list, a long list, a denied read and a closed host each say what to do. Every write is
 * checked in this machine's hub (and the workspace checked untouched), not only on screen.
 *
 * The browser half is skipped, saying why, when this machine has no Chromium for
 * playwright-core (and fails in CI instead). The protocol half always runs.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { ThreadSelections, threadScope } from "../src/core/thread-selections.js";
import type { ThreadCard } from "../src/mcp-thread-snapshot.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { MCP_APPS_EXTENSION, expectPainted, keyboardSweep, loadView, measurePaint, renderView, type RenderedView } from "./fixtures/mcp-apps-harness.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("mcp-views-thread", { requireUiBundle: false });

const AGENT = "thread-test";
const SLUG = "relay";

let home: string;
let dbPath: string;
let browser: Browser | undefined;
const clientPool = new Map<string, Promise<Client>>();
const clients: Client[] = [];

/** The seeded records, by role. */
const refs = {
  /** An epic gated on a person: needs you. */
  gate: "",
  /** An idea with two open questions: needs you. */
  idea: "",
  /** A ticket blocked by `blocker`. */
  blocked: "",
  blocker: "",
  /** In progress, commented on after the first read: changed. */
  active: "",
  /** Linked to a pull request whose checks fail after the first read: changed. */
  reviewed: "",
  /** Todo and done, untouched: unchanged. */
  todo: "",
  done: "",
  /** Not followed at first; a test tracks it. */
  spare: "",
  /** Followed, then deleted before the card opens it: a denied read. */
  doomed: "",
};

function pr(id: number, checks: { state: "passing" | "failing" | "pending"; failing?: string[] }, fetchedAt: string): ExternalItem {
  return {
    ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: String(id), kind: "pull_request" },
    key: `team/relay#${id}`,
    url: `https://github.com/team/relay/pull/${id}`,
    title: "Retry uploads with backoff",
    body: null,
    status: { id: "open", name: "open" },
    fetchedAt,
    pullRequest: { headBranch: `feature/${id}`, headSha: checks.state === "passing" ? "abc1234" : "def5678", checks: { state: checks.state, failing: checks.failing ?? [], completedAt: null } },
  };
}

function connect(options: { apps: boolean }): Promise<Client> {
  const key = String(options.apps);
  const existing = clientPool.get(key);
  if (existing) return existing;
  const created = (async () => {
    // Built from scratch: a STAPLE_DB or STAPLE_WS from the shell must never reach this server.
    const { STAPLE_DB: _db, STAPLE_WS: _ws, STAPLE_UI_URL: _ui, ...inherited } = process.env as Record<string, string>;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(testPackageDir(), "staple.mjs"), "mcp"],
      cwd: home,
      env: { ...inherited, STAPLE_DB: dbPath, STAPLE_AGENT: AGENT, STAPLE_UI_URL: "http://127.0.0.1:4999/", NODE_NO_WARNINGS: "1" },
      stderr: "pipe",
    });
    const client = new Client({ name: "thread-test-host", version: "0.0.0" }, { capabilities: options.apps ? { extensions: MCP_APPS_EXTENSION } : {} });
    await client.connect(transport);
    clients.push(client);
    return client;
  })();
  clientPool.set(key, created);
  return created;
}

function text(result: CallToolResult): string {
  return result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

function withStore<T>(fn: (store: ReturnType<typeof resolveWorkspace>["store"]) => T): T {
  const { store } = resolveWorkspace({ db: dbPath });
  try {
    return fn(store);
  } finally {
    store.db.close();
  }
}

function withSelections<T>(fn: (selections: ThreadSelections) => T): T {
  const selections = ThreadSelections.openAt(process.env.STAPLE_HOME!, threadScope(SLUG));
  try {
    return fn(selections);
  } finally {
    selections.close();
  }
}

/** A conversation binding with its own selection of `items`, read once so its baseline is set. */
async function conversation(binding: string, items: string[]): Promise<string> {
  const client = await connect({ apps: false });
  const followed = (await client.callTool({ name: "follow_items", arguments: { thread: { binding }, refs: items } })) as CallToolResult;
  expect(followed.isError, text(followed)).toBeFalsy();
  const baseline = (await client.callTool({ name: "show_thread", arguments: { thread: { binding } } })) as CallToolResult;
  expect(baseline.isError, text(baseline)).toBeFalsy();
  return (followed.structuredContent as { collection: string }).collection;
}

/** What the workspace holds that no thread action may touch. */
function workspaceFacts(): unknown {
  return withStore((store) => ({
    issues: store.db.prepare("SELECT id, status, gate_state, updated_at FROM issues ORDER BY id").all(),
    events: store.db.prepare("SELECT COUNT(*) AS n FROM events").get(),
    comments: store.db.prepare("SELECT COUNT(*) AS n FROM comments").get(),
  }));
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-thread-view-"));
  process.env.STAPLE_HOME = join(home, ".staple");
  const ws = initWorkspace({ global: true, slug: SLUG });
  dbPath = ws.dbPath;
  const s = ws.store;

  const gate = s.createIssue({ title: "Resolve edit conflicts on reconnect", kind: "epic" });
  s.createIssue({ title: "Merge field edits", parent: gate.identifier });
  s.gateIssue(gate.identifier, { owner: "mira", comment: "Ready for a look." }, "claude");
  refs.gate = gate.identifier;

  const idea = s.plan().capture({ title: "Selective sync per folder" }, "codex");
  s.plan().addQuestion(idea.id, "Keep excluded folders visible in the tree?", "codex");
  s.plan().addQuestion(idea.id, "Sync hidden files?", "codex");
  refs.idea = s.getIssue(idea.id).identifier;

  refs.blocker = s.createIssue({ title: "Storage quota API", status: "todo" }).identifier;
  refs.blocked = s.createIssue({ title: "Queue uploads while offline", status: "todo", blockedBy: [refs.blocker] }).identifier;

  const active = s.createIssue({ title: "Debounce the file watcher", estimatedSeconds: 2 * 3600 });
  s.checkoutIssue(active.identifier, "rio");
  refs.active = active.identifier;

  const reviewed = s.createIssue({ title: "Retry uploads with backoff", status: "in_review" });
  s.externalLinks().link(reviewed.id, pr(84, { state: "passing" }, new Date(Date.now() - 600_000).toISOString()), "codex");
  refs.reviewed = reviewed.identifier;

  refs.todo = s.createIssue({ title: "Show sync status in the tray icon", status: "todo" }).identifier;
  const done = s.createIssue({ title: "Hash large files in chunks", status: "todo" });
  s.updateIssue(done.identifier, { status: "done" }, "codex");
  refs.done = done.identifier;
  refs.spare = s.createIssue({ title: "Pause sync on metered networks", status: "todo" }).identifier;
  refs.doomed = s.createIssue({ title: "Old tray menu", status: "todo" }).identifier;
  ws.store.db.close();
  if (!reason) browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all(clients.map((client) => client.close().catch(() => {})));
  if (home) rmSync(home, { recursive: true, force: true });
});

/** The main conversation: every seeded role, with changes made after its first read. */
let mainKey = "";
async function mainConversation(): Promise<string> {
  if (mainKey) return mainKey;
  mainKey = await conversation("conv-main", [refs.gate, refs.idea, refs.blocked, refs.active, refs.reviewed, refs.todo, refs.done]);
  withStore((store) => {
    store.addComment(refs.active, "Burst test passes at 500 files.", "rio");
    store.externalLinks().remember(pr(84, { state: "failing", failing: ["unit", "lint"] }, new Date(Date.now() - 300_000).toISOString()));
  });
  return mainKey;
}

describe("show_thread over MCP", () => {
  it("serves ui://staple/thread, show_thread declares it, and the agent's thread reads do not", async () => {
    const client = await connect({ apps: true });
    const { resources } = await client.listResources();
    expect(resources.find((resource) => resource.uri === "ui://staple/thread")).toMatchObject({ name: "thread", mimeType: "text/html;profile=mcp-app" });
    const { tools } = await client.listTools();
    const show = tools.find((tool) => tool.name === "show_thread")!;
    expect(show._meta).toEqual({ ui: { resourceUri: "ui://staple/thread" }, "ui/resourceUri": "ui://staple/thread" });
    expect(show.annotations).toMatchObject({ readOnlyHint: true });
    for (const name of ["thread_snapshot", "list_thread", "show_queue"]) {
      const tool = tools.find((candidate) => candidate.name === name)!;
      expect((tool._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri, name).not.toBe("ui://staple/thread");
    }
  });

  it("answers the snapshot with the workspace link, and the text carries the same facts", async () => {
    await mainConversation();
    const client = await connect({ apps: false });
    const before = workspaceFacts();
    const result = (await client.callTool({ name: "show_thread", arguments: { thread: { binding: "conv-main" } } })) as CallToolResult;
    expect(result.isError, text(result)).toBeFalsy();
    const card = (result.structuredContent as { thread: ThreadCard }).thread;
    expect(card.kind).toBe("selection");
    expect(card.url).toBe(`http://127.0.0.1:4999/?ws=${SLUG}`);
    expect(card.destinations).toMatchObject({ preferred: "configured", options: [{ id: "configured", url: card.url }] });
    const group = (ref: string) => card.items.find((item) => item.issue?.identifier === ref)?.group;
    // In review is a review waiting on the person; its failing checks still count as a change.
    expect([group(refs.gate), group(refs.idea), group(refs.reviewed), group(refs.blocked)]).toEqual(["needs_you", "needs_you", "needs_you", "blocked"]);
    expect(group(refs.active)).toBe("changed");
    expect([group(refs.todo), group(refs.done)]).toEqual(["unchanged", "unchanged"]);
    const body = text(result);
    for (const ref of Object.values(refs).filter((ref) => ![refs.spare, refs.doomed, refs.blocker].includes(ref))) expect(body).toContain(ref);
    expect(body).toMatch(/Needs you:[\s\S]*Blocked:[\s\S]*Changed since the last read:[\s\S]*No change since the last read:/);
    expect(body).toContain("Keep excluded folders visible in the tree?");
    // The text names who asked for the gate, as the card does.
    expect(body).toMatch(new RegExp(`${refs.gate} \\[epic\\] .*gate pending, owner mira, asked by claude`));
    expect(body).toContain("checks failing (unit, lint)");
    expect(body).toContain(`Open in Staple: http://127.0.0.1:4999/?ws=${SLUG}`);
    expect(body).toContain(`To inspect an item, ask for it ("show ${refs.gate}")`);
    // Reading it again changes nothing in the workspace, and a refresh never clears a change.
    const again = (await client.callTool({ name: "show_thread", arguments: { thread: { binding: "conv-main" } } })) as CallToolResult;
    expect((again.structuredContent as { thread: ThreadCard }).thread.counts.changed).toBe(2);
    expect(workspaceFacts()).toEqual(before);
  });

  it("opens a one-off list and an unbound conversation, and never shows another conversation's items", async () => {
    await mainConversation();
    const client = await connect({ apps: false });
    const list = (await client.callTool({ name: "show_thread", arguments: { refs: [refs.todo, "RELAY-404"] } })) as CallToolResult;
    expect((list.structuredContent as { thread: ThreadCard }).thread).toMatchObject({ kind: "list", collection: null, unresolved: ["RELAY-404"] });
    expect(text(list)).toContain("A one-off list: nothing is saved, so it has no read history.");
    const unbound = (await client.callTool({ name: "show_thread", arguments: { thread: { binding: "conv-nobody" } } })) as CallToolResult;
    const card = (unbound.structuredContent as { thread: ThreadCard }).thread;
    expect(card).toMatchObject({ kind: "unbound", items: [], page: { total: 0 } });
    expect(text(unbound)).toContain("Nothing is followed in this conversation yet.");
    const guessed = (await client.callTool({ name: "show_thread", arguments: { thread: { collection: `thr_${"A".repeat(32)}` } } })) as CallToolResult;
    expect(guessed.isError).toBe(true);
    const both = (await client.callTool({ name: "show_thread", arguments: { thread: { binding: "x" }, refs: [refs.todo] } })) as CallToolResult;
    expect(both.isError).toBe(true);
  });
});

describe.skipIf(Boolean(reason))("the In this thread view in an MCP Apps host", () => {
  const rendered: RenderedView[] = [];
  afterEach(async () => {
    await Promise.all(rendered.splice(0).map((view) => view.context.close()));
  });

  async function open(input: Record<string, unknown>, options: { theme?: "light" | "dark"; width?: number; serverTools?: boolean } = {}): Promise<RenderedView> {
    const client = await connect({ apps: true });
    const source = await loadView(client, "show_thread", input);
    const view = await renderView(browser!, client, source, { theme: options.theme ?? "light", width: options.width ?? 360, serverTools: options.serverTools });
    rendered.push(view);
    await view.frame.waitForSelector('[data-view="thread"]');
    return view;
  }

  const row = (view: RenderedView, ref: string) => view.frame.locator(".thread-row", { has: view.frame.locator(".view-ref", { hasText: new RegExp(`^${ref}$`) }) });
  const groupOf = (view: RenderedView, ref: string) => row(view, ref).getAttribute("data-group");
  const waitCalls = async (view: RenderedView, name: string, count: number) => {
    await expect.poll(async () => (await view.record()).toolCalls.filter((call) => call === name).length, { timeout: 10_000 }).toBe(count);
  };

  for (const theme of ["light", "dark"] as const) {
    for (const width of [360, 720]) {
      it(`paints at ${width}px in ${theme}, decisions first, and Tab reaches every action`, async () => {
        await mainConversation();
        const view = await open({ thread: { binding: "conv-main" } }, { theme, width });
        expectPainted(await measurePaint(view), theme, width);
        const groups = await view.frame.locator("section.view-group").evaluateAll((sections) => sections.map((section) => section.getAttribute("aria-label")));
        expect(groups.slice(0, 3)).toEqual(["Decisions and blockers", "Changed", "Unchanged"]);
        expect(await groupOf(view, refs.gate)).toBe("needs_you");
        expect(await row(view, refs.active).locator("[data-new]").textContent()).toBe("1 new");
        const sweep = await keyboardSweep(view);
        expect(sweep.missed, "every control is reachable by Tab").toEqual([]);
        expect(sweep.unringed, "every focused control shows a focus ring").toEqual([]);
        for (const action of ["refresh", "track-toggle", "mark-read", "open"]) expect(sweep.reached.some((id) => id.includes(action)), action).toBe(true);
      });
    }
  }

  it("opens a row in the card and Back lands on the same row, focused, with its section still open", async () => {
    await mainConversation();
    const view = await open({ thread: { binding: "conv-main" } }, { width: 720 });
    // The unchanged group stays open; the person opens the gated epic from the keyboard.
    await row(view, refs.gate).locator('[data-action="inspect"]').focus();
    await view.page.keyboard.press("Enter");
    await view.frame.waitForSelector(`[data-item]`);
    expect(await view.frame.evaluate(() => document.activeElement?.getAttribute("data-action"))).toBe("back");
    expect(await view.frame.locator("[data-item-title]").textContent()).toBe("Resolve edit conflicts on reconnect");
    // Drawn at once from the list, then read once through the host for its criteria and figures.
    await expect.poll(() => view.frame.locator("[data-needs]").count()).toBe(1);
    await waitCalls(view, "show_ticket", 1);
    await view.frame.waitForSelector("summary:has-text('Details')");
    await view.frame.locator("summary:has-text('Details')").click();
    await view.frame.locator('[data-action="back"]').click();
    await view.frame.waitForSelector('[data-view="thread"]:not([data-item])');
    const focused = await view.frame.evaluate(() => {
      const active = document.activeElement;
      return { action: active?.getAttribute("data-action"), row: active?.closest("[data-row]")?.getAttribute("data-row") ?? null };
    });
    expect(focused.action).toBe("inspect");
    expect(await row(view, refs.gate).getAttribute("data-selected")).toBe("");
    expect(focused.row).toBe(await row(view, refs.gate).getAttribute("data-row"));
    // Reopening reuses the read: no second call; its Details stays open as the person left it.
    await row(view, refs.gate).locator('[data-action="inspect"]').click();
    await view.frame.waitForSelector("details[open] > summary:has-text('Details')");
    expect((await view.record()).toolCalls.filter((call) => call === "show_ticket")).toHaveLength(1);
    // Opening a ticket wrote nothing: an unchanged gated item needs no acknowledgement.
    expect((await view.record()).toolCalls).not.toContain("mark_thread_read");
  });

  const setPerson = (name: string) => updateConfig(process.env.STAPLE_HOME!, { humanName: name });
  const focused = (view: RenderedView) =>
    view.frame.evaluate(() => {
      const active = document.activeElement;
      return {
        tag: active?.tagName ?? null,
        action: active?.getAttribute("data-action") ?? null,
        row: active?.closest("[data-row]")?.getAttribute("data-row") ?? null,
        related: active?.closest("[data-related-row]")?.getAttribute("data-related-row") ?? null,
      };
    });

  it("opens an epic's child and a ticket's blocker inside the card; Back returns through each page to the same row", async () => {
    await mainConversation();
    const view = await open({ thread: { binding: "conv-main" } }, { width: 720 });
    await row(view, refs.gate).locator('[data-action="inspect"]').click();
    await view.frame.waitForSelector('[data-children="1"]');
    const child = view.frame.locator('[data-children] [data-action="open-related"]');
    expect(await child.textContent()).toContain("Merge field edits");
    await child.focus();
    await view.page.keyboard.press("Enter");
    await expect.poll(() => view.frame.locator("[data-item-title]").textContent()).toBe("Merge field edits");
    await waitCalls(view, "show_ticket", 2);
    // Not tracked here: nothing to stop tracking, nothing marked read.
    expect(await view.frame.locator('[data-action="stop"]').count()).toBe(0);
    await view.frame.locator('[data-action="back"]').click();
    await view.frame.waitForSelector('[data-children="1"]');
    expect(await view.frame.locator("[data-item-title]").textContent()).toBe("Resolve edit conflicts on reconnect");
    const onEpic = await focused(view);
    expect(onEpic.action).toBe("open-related");
    expect(onEpic.related).toMatch(/^issue:/);
    await view.frame.locator('[data-action="back"]').click();
    await view.frame.waitForSelector('[data-view="thread"]:not([data-item])');
    expect((await focused(view)).row).toBe(await row(view, refs.gate).getAttribute("data-row"));

    await row(view, refs.blocked).locator('[data-action="inspect"]').click();
    const blocker = view.frame.locator('[data-blockers] [data-action="open-related"]');
    await expect.poll(() => blocker.textContent()).toContain(refs.blocker);
    await blocker.click();
    await expect.poll(() => view.frame.locator("[data-item-title]").textContent()).toBe("Storage quota API");
    await view.frame.locator('[data-action="back"]').click();
    await view.frame.waitForSelector('[data-blockers="1"]');
    expect((await view.record()).toolCalls).not.toContain("mark_thread_read");
  });

  it("answers an idea's open question from its row under the person, asks another, and says how to name the person when none is set", async () => {
    const idea = withStore((store) => {
      const captured = store.plan().capture({ title: "Folder colours" }, "codex");
      store.plan().addQuestion(captured.id, "Use the system accent?", "codex");
      store.plan().update(captured.id, { plan: { goal: "Folders read at a glance." } }, "codex");
      return captured.number!;
    });
    await conversation("conv-answer", [idea]);
    setPerson("");
    const view = await open({ thread: { binding: "conv-answer" } });
    await row(view, idea).locator('[data-action="answer-row"]').click();
    await waitCalls(view, "get_idea", 1);
    await view.frame.waitForSelector("[data-person-missing]");
    expect(await view.frame.locator("[data-answer-form]").count()).toBe(0);
    expect(await view.frame.locator("[data-person-missing]").textContent()).toContain('staple config set humanName "Your Name"');
    expect(await view.frame.locator("[data-goal]").textContent()).toContain("Folders read at a glance.");

    // Named, and the list read again, the same Answer opens the field ready to type.
    setPerson("Mira Lane");
    await view.frame.locator('[data-action="back"]').click();
    await view.frame.locator('[data-action="refresh"]').click();
    await waitCalls(view, "show_thread", 1);
    await expect.poll(() => view.frame.locator('[data-action="answer-row"]').count()).toBe(1);
    await row(view, idea).locator('[data-action="answer-row"]').click();
    await view.frame.waitForSelector("[data-answer-form] textarea");
    expect((await focused(view)).tag).toBe("TEXTAREA");
    await view.page.keyboard.type("Yes, follow the system.");
    await view.frame.locator('[data-focus-key="answer-record:1"]').click();
    await waitCalls(view, "answer_question_from_view", 1);
    await view.frame.waitForSelector('[data-questions="0"]');
    expect(await view.frame.locator("[data-action-note]").textContent()).toContain("Answer recorded");
    const docs = () => withStore((store) => store.plan().detail(idea));
    expect(docs().questions).toEqual([{ text: "Use the system accent?", resolved: true }]);
    expect(docs().decisions.at(-1)).toContain("Answered by Mira Lane from the thread card: “Use the system accent?” Yes, follow the system.");

    await view.frame.locator('[data-focus-key="ask-field"]').fill("Dark mode too?");
    await view.frame.locator('[data-action="ask"]').click();
    await waitCalls(view, "ask_question_from_view", 1);
    await view.frame.waitForSelector('[data-questions="1"]');
    expect(docs().questions.at(-1)).toEqual({ text: "Dark mode too?", resolved: false });
    expect((await view.record()).toolCalls.filter((call) => call === "answer_question_from_view")).toHaveLength(1);
  });

  it("offers Answer only where a question can be answered: not on a dropped idea or a plain task, and on a promoted epic it opens the plan", async () => {
    setPerson("Mira Lane");
    const made = withStore((store) => {
      const dropped = store.plan().capture({ title: "Print the tree" }, "codex");
      store.plan().addQuestion(dropped.id, "Which paper size?", "codex");
      store.plan().update(dropped.id, { maturity: "dropped" }, "vp", { person: { via: "plan_view" } });
      const task = store.createIssue({ title: "Tidy the tray menu", status: "todo" });
      store.putDocument(task.id, "questions", "- [ ] Keep the old order?\n", { author: "codex" });
      const shaped = store.plan().capture({ title: "Conflict history", maturity: "shaped", plan: READY_PLAN }, "vp", { person: { via: "plan_view" } });
      const epic = store.plan().promote(shaped.id, "vp", { person: { via: "plan_view" } });
      store.plan().addQuestion(shaped.id, "Keep a week of history?", "codex");
      return { dropped: dropped.number!, task: task.identifier, epic: epic.identifier!, number: shaped.number! };
    });
    await conversation("conv-offers", [made.dropped, made.task, made.epic]);
    const view = await open({ thread: { binding: "conv-offers" } }, { width: 720 });
    expect(await row(view, made.dropped).locator('[data-action="answer-row"]').count()).toBe(0);
    expect(await groupOf(view, made.dropped)).not.toBe("needs_you");
    expect(await row(view, made.task).locator('[data-action="answer-row"]').count()).toBe(0);
    // The promoted epic: Answer reads its ticket and its plan, and the field is ready.
    await row(view, made.epic).locator('[data-action="answer-row"]').click();
    await view.frame.waitForSelector("[data-answer-form] textarea");
    expect((await focused(view)).tag).toBe("TEXTAREA");
    expect(await view.frame.locator(`[data-from-idea="${made.number}"]`).count()).toBe(1);
    await waitCalls(view, "get_idea", 1);
    // The dropped idea's page offers no Ask and no Answer, and says why.
    await view.frame.locator('[data-action="back"]').click();
    await row(view, made.dropped).locator('[data-action="inspect"]').click();
    await view.frame.waitForSelector("[data-no-questions]");
    expect(await view.frame.locator('[data-ask], [data-focus-key^="answer-toggle"]').count()).toBe(0);
  });

  it("captures a new idea from the + field under the person and tracks it here", async () => {
    setPerson("Mira Lane");
    const key = await conversation("conv-capture", [refs.todo]);
    const count = () => withStore((store) => (store.db.prepare("SELECT COUNT(*) AS n FROM issues WHERE kind = 'idea'").get() as { n: number }).n);
    const before = count();
    const view = await open({ thread: { binding: "conv-capture" } });
    await view.frame.locator('[data-action="track-toggle"]').click();
    await view.frame.locator('[data-action="capture-mode"]').click();
    await view.frame.locator('[data-focus-key="capture-field"]').fill("Sync over cellular");
    await view.page.keyboard.press("Enter");
    await waitCalls(view, "capture_idea_from_view", 1);
    await expect.poll(() => view.frame.locator(".view-row-title", { hasText: "Sync over cellular" }).count(), { timeout: 10_000 }).toBe(1);
    expect(await view.frame.locator("[data-action-note]").textContent()).toMatch(/Captured I-\S+ and tracking it here/);
    expect(count()).toBe(before + 1);
    const created = withStore((store) => store.db.prepare("SELECT id, created_by FROM issues WHERE title = 'Sync over cellular'").get() as { id: string; created_by: string });
    expect(created.created_by).toBe("Mira Lane");
    expect(withSelections((selections) => selections.holds(key, { kind: "issue", id: created.id }))).toBe(true);
  });

  it("a milestone's page lists its criteria with their verdicts, from the list it already holds", async () => {
    const milestone = withStore((store) => {
      const created = store.milestones().create({ title: "Burst release", acceptanceCriteria: ["Burst test passes at 500 files", "Docs written"] }, "vp");
      if (created.preview) throw new Error("unreachable");
      store.milestones().addMember(created.milestone.identifier, refs.done, {}, "vp");
      store.milestones().markCriterion(created.milestone.identifier, 1, { verdict: "met", evidence: [refs.done] }, "vp");
      return created.milestone.identifier;
    });
    await conversation("conv-milestone", [milestone]);
    const view = await open({ thread: { binding: "conv-milestone" } });
    await row(view, milestone).locator('[data-action="inspect"]').click();
    const criteria = view.frame.locator('[data-milestone-criteria="2"] li');
    await expect.poll(() => criteria.count()).toBe(2);
    expect(await criteria.evaluateAll((items) => items.map((item) => item.getAttribute("data-verdict")))).toEqual(["met", "unknown"]);
    expect(await criteria.nth(1).textContent()).toContain("not marked yet");
    expect(await view.frame.locator('[data-milestone-criteria] .view-count').textContent()).toBe("1 of 2 met");
    // Its ticket read adds the details, not the same criteria a second time.
    await waitCalls(view, "show_ticket", 1);
    await view.frame.waitForSelector("summary:has-text('Details')");
    expect(await view.frame.locator('section[aria-label="Done when"]').count()).toBe(0);
  });

  it("the footer names the workspace queue's ready count and asks the agent to show it", async () => {
    await mainConversation();
    const view = await open({ thread: { binding: "conv-main" } });
    const link = view.frame.locator('[data-action="queue"]');
    expect(await link.textContent()).toMatch(/^Workspace queue · \d+ ready$/);
    await link.click();
    await expect.poll(async () => (await view.record()).messages.length).toBe(1);
    expect(JSON.stringify((await view.record()).messages[0])).toContain(`Show the workspace queue for ${SLUG}.`);
    expect((await view.record()).toolCalls).toEqual([]);
  });

  it("a followed pull request's page names each fact, unknown where the saved copy has none, and opens its record", async () => {
    await mainConversation();
    const resourceId = withStore((store) => (store.db.prepare("SELECT id FROM external_resources").get() as { id: string }).id);
    await conversation("conv-pr", [`https://github.com/team/relay/pull/84`]);
    const view = await open({ thread: { binding: "conv-pr" } });
    await view.frame.locator(`[data-row="pull_request:${resourceId}"] [data-action="inspect"]`).click();
    const facts = view.frame.locator("[data-pr-facts]");
    await expect.poll(() => facts.textContent()).toContain("Provider review");
    expect(await facts.locator("dd[data-unknown]").allTextContents()).toEqual(["unknown: not in the copy saved here"]);
    const linked = view.frame.locator('[data-linked] [data-related-row]');
    expect(await linked.textContent()).toContain(refs.reviewed);
    expect(await linked.textContent()).toContain("in review");
    await linked.locator('[data-action="open-related"]').click();
    await expect.poll(() => view.frame.locator("[data-item-title]").textContent()).toBe("Retry uploads with backoff");
    await view.frame.locator('[data-action="back"]').click();
    await view.frame.waitForSelector("[data-pr-facts]");
  });

  it("opening a changed item marks it read; a refresh alone never does", async () => {
    const key = await conversation("conv-open", [refs.active, refs.todo]);
    withStore((store) => store.addComment(refs.active, "Another burst run.", "rio"));
    const view = await open({ thread: { binding: "conv-open" } });
    expect(await groupOf(view, refs.active)).toBe("changed");
    await view.frame.locator('[data-action="refresh"]').click();
    await waitCalls(view, "show_thread", 1);
    await view.frame.waitForSelector('[data-action="refresh"]:not([disabled])');
    expect(await groupOf(view, refs.active)).toBe("changed");
    await row(view, refs.active).locator('[data-action="inspect"]').click();
    await waitCalls(view, "mark_thread_read", 1);
    await view.frame.locator('[data-action="back"]').click();
    await expect.poll(() => row(view, refs.active).getAttribute("data-acked")).toBe("");
    // The row keeps its place until a refresh, which then reads it unchanged.
    expect(await groupOf(view, refs.active)).toBe("changed");
    const stored = withSelections((selections) => selections.items(key, { limit: 10 }).items.find((item) => item.readAt !== null));
    expect(stored).toBeTruthy();
    await view.frame.locator('[data-action="refresh"]').click();
    await expect.poll(() => groupOf(view, refs.active)).toBe("unchanged");
  });

  it("Mark read acknowledges what the card shows, and leaves the workspace untouched", async () => {
    await conversation("conv-mark", [refs.active, refs.reviewed, refs.todo]);
    withStore((store) => {
      store.addComment(refs.active, "Mark-read comment.", "rio");
      store.addComment(refs.reviewed, "Review note.", "codex");
    });
    const before = workspaceFacts();
    const view = await open({ thread: { binding: "conv-mark" } });
    await view.frame.locator('[data-action="mark-read"]').click();
    await waitCalls(view, "mark_thread_read", 1);
    await expect.poll(() => view.frame.locator("[data-acked]").count()).toBe(2);
    expect(await view.frame.locator("[data-action-note]").textContent()).toContain("2 marked read");
    await view.frame.locator('[data-action="refresh"]').click();
    await expect.poll(() => view.frame.locator('section[aria-label="Changed"]').count()).toBe(0);
    expect(workspaceFacts()).toEqual(before);
  });

  it("tracks an item from the card once, however often it is clicked, and stops tracking it without touching it", async () => {
    const key = await conversation("conv-track", [refs.todo]);
    const before = workspaceFacts();
    const view = await open({ thread: { binding: "conv-track" } }, { width: 720 });
    await view.frame.locator('[data-action="track-toggle"]').click();
    const field = view.frame.locator('[data-track] input');
    await expect.poll(() => view.frame.evaluate(() => document.activeElement?.getAttribute("data-focus-key"))).toBe("track-field");
    await field.fill(refs.spare);
    await view.page.keyboard.press("Enter");
    await view.page.keyboard.press("Enter");
    await expect.poll(() => row(view, refs.spare).count()).toBe(1);
    expect((await view.record()).toolCalls.filter((call) => call === "follow_items")).toHaveLength(1);
    expect(withSelections((selections) => selections.items(key, { limit: 10 }).total)).toBe(2);
    expect(await view.frame.locator("[data-action-note]").textContent()).toContain(`Now tracking ${refs.spare}`);
    // Tracking it again says so and adds nothing.
    await view.frame.locator('[data-action="track-toggle"]').click();
    await view.frame.locator('[data-track] input').fill(refs.spare);
    await view.frame.locator('[data-action="track"]').click();
    await expect.poll(() => view.frame.locator("[data-action-note]").textContent()).toContain("already tracked");
    // A reference that names nothing is refused and adds nothing.
    await view.frame.locator('[data-track] input').fill("RELAY-404");
    await view.frame.locator('[data-action="track"]').click();
    await expect.poll(() => view.frame.locator('[data-action-note][data-tone="error"]').count()).toBe(1);
    expect(withSelections((selections) => selections.items(key, { limit: 10 }).total)).toBe(2);
    // Stop tracking from the item's page: the list loses the row, the ticket is untouched.
    await row(view, refs.spare).locator('[data-action="inspect"]').click();
    await view.frame.locator('[data-action="stop"]').click();
    await view.frame.waitForSelector('[data-view="thread"]:not([data-item])');
    await expect.poll(() => row(view, refs.spare).count()).toBe(0);
    expect(withSelections((selections) => selections.items(key, { limit: 10 }).total)).toBe(1);
    expect(workspaceFacts()).toEqual(before);
  });

  it("an empty conversation says what to do, and tracking from it starts its selection", async () => {
    const view = await open({ thread: { binding: "conv-empty" } });
    expect(await view.frame.locator('[data-empty="unbound"]').textContent()).toContain("Nothing is tracked here yet");
    expectPainted(await measurePaint(view), "light", 360);
    await view.frame.locator('[data-track] input').fill(refs.todo);
    await view.frame.locator('[data-action="track"]').click();
    await expect.poll(() => row(view, refs.todo).count()).toBe(1);
    const held = withSelections((selections) => {
      const collection = selections.findByBinding("conv-empty");
      return collection ? selections.items(collection.key, { limit: 10 }).total : 0;
    });
    expect(held).toBe(1);
  });

  it("a long list folds past six rows and loads the next page on one deliberate read", async () => {
    const many = withStore((store) => Array.from({ length: 9 }, (_, index) => store.createIssue({ title: `Long list row ${index + 1}`, status: "todo" }).identifier));
    await conversation("conv-long", many);
    const view = await open({ thread: { binding: "conv-long" }, limit: 8 });
    expect(await view.frame.locator(".thread-row").count()).toBe(6);
    expect(await view.frame.locator(".thread-summary").textContent()).toContain("8 of 9 tracked are loaded");
    await view.frame.locator('[data-action="show-all"]').click();
    expect(await view.frame.locator(".thread-row").count()).toBe(8);
    expect((await view.record()).toolCalls).toEqual([]);
    await view.frame.locator('[data-action="load-more"]').click();
    await expect.poll(() => view.frame.locator(".thread-row").count()).toBe(9);
    expect((await view.record()).toolCalls).toEqual(["show_thread"]);
    expect(await view.frame.locator('[data-action="load-more"]').count()).toBe(0);
  });

  it("a denied read and an unreadable item offer Try again, Stop tracking and Back; the rest of the list stands", async () => {
    const key = await conversation("conv-denied", [refs.doomed, refs.todo]);
    withSelections((selections) => selections.add(key, { kind: "issue", id: "no-such-record" }, "followed"));
    const view = await open({ thread: { binding: "conv-denied" } });
    expect(await view.frame.locator('section[aria-label="Not readable"] .thread-row').count()).toBe(1);
    withStore((store) => store.db.exec(`PRAGMA foreign_keys = OFF; DELETE FROM issues WHERE identifier = '${refs.doomed}'; PRAGMA foreign_keys = ON;`));
    await row(view, refs.doomed).locator('[data-action="inspect"]').click();
    await view.frame.waitForSelector("[data-denied]");
    const band = view.frame.locator("[data-denied]");
    expect(await band.textContent()).toContain(`${refs.doomed} can’t be read`);
    expect(await band.locator("button").allTextContents()).toEqual(["Try again", "Stop tracking", "Back to the list"]);
    await band.locator('[data-action="retry-read"]').click();
    await waitCalls(view, "show_ticket", 2);
    await view.frame.locator('[data-denied] [data-action="stop"]').click();
    await view.frame.waitForSelector('[data-view="thread"]:not([data-item])');
    await expect.poll(() => row(view, refs.doomed).count()).toBe(0);
    expect(await row(view, refs.todo).count()).toBe(1);
    // The unreadable row stops tracking from the list itself.
    await view.frame.locator('section[aria-label="Not readable"] [data-action="stop"]').click();
    await expect.poll(() => view.frame.locator('section[aria-label="Not readable"]').count()).toBe(0);
    expect(withSelections((selections) => selections.items(key, { limit: 10 }).total)).toBe(1);
  });

  it("a closed host turns the buttons off and says how to get a fresh card", async () => {
    await mainConversation();
    const view = await open({ thread: { binding: "conv-main" } });
    expect(await view.frame.locator('[data-action="open"]').count()).toBe(1);
    await view.teardown();
    await view.frame.waitForSelector("[data-closed]");
    expect(await view.frame.locator("[data-closed]").textContent()).toContain("show this thread");
    for (const action of ["refresh", "track-toggle", "mark-read", "load-more", "open"]) expect(await view.frame.locator(`[data-action="${action}"]`).count(), action).toBe(0);
    // An item page of the closed card offers no links either.
    await row(view, refs.reviewed).locator('[data-action="inspect"]').click();
    await view.frame.waitForSelector("[data-item]");
    for (const action of ["open", "open-pr", "stop", "refresh"]) expect(await view.frame.locator(`[data-action="${action}"]`).count(), action).toBe(0);
  });

  /** Make the host answer `name` with `answer` (a decline, a delay) instead of the server. */
  async function hostAnswers(view: RenderedView, name: string, mode: "decline" | "delay"): Promise<void> {
    await view.page.evaluate(
      ({ name, mode }) => {
        const real = window.hostCallTool;
        window.hostCallTool = async (params) => {
          if (params.name !== name) return real(params);
          if (mode === "decline") throw new Error("The person declined the call.");
          await new Promise((resolve) => setTimeout(resolve, 1500));
          return real(params);
        };
      },
      { name, mode },
    );
  }

  it("a declined read marks nothing read and asks the host nothing more", async () => {
    const key = await conversation("conv-decline", [refs.active]);
    withStore((store) => store.addComment(refs.active, "A change the person has not seen.", "rio"));
    const view = await open({ thread: { binding: "conv-decline" } });
    const stored = () => withSelections((selections) => selections.items(key, { limit: 10 }).items[0]!.readPosition);
    const before = stored();
    await hostAnswers(view, "show_ticket", "decline");
    await row(view, refs.active).locator('[data-action="inspect"]').click();
    await view.frame.waitForSelector("[data-denied]");
    expect(await view.frame.locator("[data-denied]").textContent()).toContain("The person declined the call. Nothing was changed.");
    await view.page.waitForTimeout(300);
    expect((await view.record()).toolCalls).toEqual(["show_ticket"]);
    expect(await view.frame.locator('section[aria-label="Changed since your last read"]').count()).toBe(1);
    expect(stored()).toBe(before);
    await view.frame.locator('[data-denied] [data-action="back-list"]').click();
    expect(await row(view, refs.active).getAttribute("data-acked")).toBeNull();
  });

  it("a Track while a refresh is out reads the list again after it, and says what it did", async () => {
    await conversation("conv-race", [refs.todo]);
    const view = await open({ thread: { binding: "conv-race" } }, { width: 720 });
    await hostAnswers(view, "show_thread", "delay");
    await view.frame.locator('[data-action="refresh"]').click();
    await view.frame.locator('[data-action="track-toggle"]').click();
    await view.frame.locator("[data-track] input").fill(refs.done);
    await view.frame.locator('[data-action="track"]').click();
    await expect.poll(() => row(view, refs.done).count(), { timeout: 10_000 }).toBe(1);
    expect(await view.frame.locator("[data-action-note]").textContent()).toContain(`Now tracking ${refs.done}`);
    expect((await view.record()).toolCalls).toEqual(["show_thread", "follow_items", "show_thread"]);
  });

  it("a refused first read says why and offers Try again", async () => {
    const view = await open({ thread: { collection: `thr_${"B".repeat(32)}` } });
    await view.frame.waitForSelector("[data-refused]");
    const band = view.frame.locator("[data-refused] .view-band");
    expect(await band.textContent()).toContain("No conversation selection matches that key");
    expect(await band.textContent()).not.toContain('{"error"');
    await band.locator('[data-action="retry-first"]').click();
    await waitCalls(view, "show_thread", 1);
    await view.frame.waitForSelector("[data-refused]");
  });

  it("a host that lets views call no tools gets the list read-only, rows still open from what was loaded", async () => {
    await mainConversation();
    const view = await open({ thread: { binding: "conv-main" } }, { serverTools: false });
    await view.frame.waitForSelector("[data-toolless]");
    for (const action of ["refresh", "track-toggle", "mark-read"]) expect(await view.frame.locator(`[data-action="${action}"]`).count(), action).toBe(0);
    await row(view, refs.idea).locator('[data-action="inspect"]').click();
    await view.frame.waitForSelector("[data-needs]");
    expect(await view.frame.locator(".thread-questions li").allTextContents()).toEqual(["Keep excluded folders visible in the tree?", "Sync hidden files?"]);
    expect((await view.record()).toolCalls).toEqual([]);
  });

  it("a failed refresh keeps the snapshot and its unread changes, and offers Try again", async () => {
    await mainConversation();
    const view = await open({ thread: { binding: "conv-main" } });
    // The selection's binding is gone from the hub: the next read is refused.
    withSelections((selections) => {
      selections.drop(selections.findByBinding("conv-main")!.key);
    });
    mainKey = "";
    await view.frame.locator('[data-action="refresh"]').click();
    await view.frame.waitForSelector("[data-refresh-failed]");
    expect(await view.frame.locator("[data-refresh-failed]").textContent()).toContain("unread changes are kept");
    expect(await groupOf(view, refs.active)).toBe("changed");
    expect(await view.frame.locator('[data-action="retry-refresh"]').count()).toBe(1);
  });
});
