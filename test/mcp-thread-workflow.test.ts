/// <reference lib="dom" />
/**
 * The whole conversation workflow, end to end, on the packaged `staple mcp`: two conversations
 * about the same workspace that overlap on one gated epic.
 *
 * Conversation A runs in a host that gives the agent a stable conversation identifier (a
 * binding). Conversation B runs in a host that gives none, so its agent carries the opaque key
 * the first follow returned (the explicit fallback). Each step is checked in this machine's hub
 * and the workspace, not only on screen: create and claim follow their item once and only in
 * their own conversation, a fresh connection reopens each list, another machine reopens from
 * explicit references alone, a change shows in both and Mark read clears it in one, Approve on
 * A's card is recorded as the person and shows in B as a change, a declined action writes
 * nothing, Open in Staple switches between local and tailnet and a remembered pick holds for the
 * other conversation, and removing the shared epic from A leaves B, the ticket, its gate and the
 * queue untouched. A client without MCP Apps reads the same facts as text, and both cards paint
 * and stay keyboard-reachable at 360px and 720px in light and dark.
 *
 * The steps are one flow and run in order: each starts from what the one before left (the
 * records, B's key, read positions, the saved destination), so run the file, not one step.
 *
 * Set STAPLE_TEST_THREAD_SHOTS to a directory to keep a screenshot of each card the flow draws.
 *
 * The browser steps are skipped, saying why, when this machine has no Chromium for
 * playwright-core (and fail in CI instead). The protocol steps always run.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { readConfig, updateConfig } from "../src/config/file.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import type { ThreadCard } from "../src/mcp-thread-snapshot.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { MCP_APPS_EXTENSION, expectPainted, keyboardSweep, loadView, measurePaint, renderView, type RenderedView } from "./fixtures/mcp-apps-harness.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("mcp-thread-workflow", { requireUiBundle: false });

const AGENT = "workflow-agent";
const SLUG = "harbor";
const PERSON = "Mira Lane";
const PORT = 4997;
const LOCAL = `http://127.0.0.1:${PORT}/`;
const TAILNET = "https://studio.example.ts.net/";
const A = { binding: "host-conversation-a-51c2" };
const SHOTS = process.env.STAPLE_TEST_THREAD_SHOTS;

let home: string;
let dbPath: string;
let browser: Browser | undefined;
const clients: Client[] = [];

/** The seeded records. */
const refs = {
  /** The epic both conversations follow, gated on a person. */
  shared: "",
  /** A second gate only B follows, for the declined approval. */
  gift: "",
  /** A ready ticket A claims. */
  claim: "",
  /** Created in A and in B, during the flow. */
  createdA: "",
  ideaB: "",
};
/** Conversation B's selection key, as the first follow returned it. */
let keyB = "";

interface Connect {
  apps?: boolean;
  /** STAPLE_UI_URL for the server; empty (the default) leaves it unset so config.json decides. */
  uiUrl?: string;
  /** Another machine: its own STAPLE_HOME and host id, reading the same (synced) workspace. */
  machine?: { home: string; hostId: string };
}

async function connect(options: Connect = {}): Promise<Client> {
  // Built from scratch: a STAPLE_DB, STAPLE_WS or STAPLE_UI_URL from the shell never reaches it.
  const { STAPLE_DB: _db, STAPLE_WS: _ws, STAPLE_UI_URL: _ui, STAPLE_AGENT: _agent, ...inherited } = process.env as Record<string, string>;
  const env: Record<string, string> = { ...inherited, STAPLE_DB: dbPath, STAPLE_AGENT: AGENT, STAPLE_UI_URL: options.uiUrl ?? "", NODE_NO_WARNINGS: "1" };
  if (options.machine) Object.assign(env, { STAPLE_HOME: options.machine.home, STAPLE_HOST_ID: options.machine.hostId });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(testPackageDir(), "staple.mjs"), "mcp"], cwd: home, env, stderr: "pipe" });
  const client = new Client({ name: "workflow-host", version: "0.0.0" }, { capabilities: options.apps ? { extensions: MCP_APPS_EXTENSION } : {} });
  await client.connect(transport);
  clients.push(client);
  return client;
}

function text(result: CallToolResult): string {
  return result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

type Payload = Record<string, any>;

async function ok(client: Client, name: string, args: Record<string, unknown>): Promise<Payload> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  expect(result.isError, `${name}: ${text(result)}`).toBeFalsy();
  return result.structuredContent as Payload;
}

/** What each conversation lists, by identifier. */
async function listed(client: Client, thread: Record<string, string>): Promise<string[]> {
  const list = await ok(client, "list_thread", { thread, limit: 200 });
  return list.items.map((item: Payload) => item.identifier ?? item.key);
}

async function card(client: Client, thread: Record<string, string>): Promise<ThreadCard> {
  return (await ok(client, "show_thread", { thread })).thread as ThreadCard;
}

const itemOf = (thread: ThreadCard, ref: string) => thread.items.find((item) => item.issue?.identifier === ref);

function withStore<T>(fn: (store: ReturnType<typeof resolveWorkspace>["store"]) => T): T {
  const { store } = resolveWorkspace({ db: dbPath });
  try {
    return fn(store);
  } finally {
    store.db.close();
  }
}

/** What no thread action may change: tickets, gates, queue order and the synced journal. */
function workspaceFacts(): unknown {
  return withStore((store) => ({
    issues: store.db.prepare("SELECT id, status, checkout_agent, gate_state, updated_at FROM issues ORDER BY id").all(),
    queue: store.db.prepare("SELECT * FROM queue_entries ORDER BY rank").all(),
    events: store.db.prepare("SELECT COUNT(*) AS n FROM events").get(),
    outbox: store.db.prepare("SELECT COUNT(*) AS n FROM sync_outbox").get(),
  }));
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-workflow-"));
  process.env.STAPLE_HOME = join(home, ".staple");
  const ws = initWorkspace({ global: true, slug: SLUG });
  dbPath = ws.dbPath;
  const s = ws.store;
  const shared = s.createIssue({ title: "Keep offline edits", kind: "epic", acceptanceCriteria: ["Edits made offline survive a reconnect"] });
  s.createIssue({ title: "Merge field edits", parent: shared.identifier, status: "todo" });
  s.gateIssue(shared.identifier, { owner: "mira", comment: "Ready for a look." }, "claude");
  refs.shared = shared.identifier;
  const gift = s.createIssue({ title: "Gift cards", kind: "epic" });
  s.createIssue({ title: "Balance page", parent: gift.identifier, status: "todo" });
  s.gateIssue(gift.identifier, { owner: "mira" }, "claude");
  refs.gift = gift.identifier;
  refs.claim = s.createIssue({ title: "Debounce the file watcher", status: "todo", estimatedSeconds: 2 * 3600 }).identifier;
  s.queue().enqueue(refs.claim, {}, "workflow-coordinator");
  s.db.close();
  updateConfig(process.env.STAPLE_HOME!, { humanName: PERSON, port: PORT, tailnetUrl: TAILNET, openDestination: "ask" });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  if (!reason) browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all(clients.map((client) => client.close().catch(() => {})));
  if (home) rmSync(home, { recursive: true, force: true });
});

describe("two overlapping conversations, over MCP", () => {
  it("create: A creates and claims with its binding, B creates with its key; each item lands once, in its own list", async () => {
    const agent = await connect();
    const created = await ok(agent, "create_task", { title: "Retry uploads on reconnect", idempotency_key: "wf-create-a", thread: A });
    expect(created.thread).toMatchObject({ bound: true, added: true, tracked: true });
    refs.createdA = created.identifier;
    const replay = await ok(agent, "create_task", { title: "Retry uploads on reconnect", idempotency_key: "wf-create-a", thread: A });
    expect(replay.thread).toMatchObject({ added: false, reason: "replayed" });
    const claimed = await ok(agent, "checkout_task", { ref: refs.claim, thread: A });
    expect(claimed.thread).toMatchObject({ collection: created.thread.collection, added: true });
    expect((await ok(agent, "checkout_task", { ref: refs.claim, thread: A })).thread).toMatchObject({ added: false });

    // B's host names no conversation: its first follow saves a list and returns the key.
    const followed = await ok(agent, "follow_items", { refs: [refs.shared, refs.gift] });
    expect(followed).toMatchObject({ collection: expect.stringMatching(/^thr_[A-Za-z0-9_-]{32}$/), bound: false, created: true });
    keyB = followed.collection;
    const idea = await ok(agent, "capture_idea", { title: "Sync over metered networks", thread: { collection: keyB } });
    expect(idea.thread).toMatchObject({ collection: keyB, bound: false, added: true });
    refs.ideaB = idea.idea.number;

    expect(await listed(agent, A)).toEqual([refs.createdA, refs.claim]);
    expect(await listed(agent, { collection: keyB })).toEqual([refs.shared, refs.gift, refs.ideaB]);
  });

  it("follow: both follow the shared epic, a second follow adds nothing, and neither sees the other's own work", async () => {
    const agent = await connect();
    expect((await ok(agent, "follow_items", { thread: A, refs: [refs.shared] })).added).toEqual([refs.shared]);
    expect((await ok(agent, "follow_items", { thread: A, refs: [refs.shared] })).added).toEqual([]);
    const a = await listed(agent, A);
    const b = await listed(agent, { collection: keyB });
    expect(a).toEqual([refs.createdA, refs.claim, refs.shared]);
    expect(b).toContain(refs.shared);
    expect(b).not.toContain(refs.createdA);
    expect(b).not.toContain(refs.claim);
    expect(a).not.toContain(refs.gift);
    // The binding never comes back in an answer, and A's key is not B's.
    const listA = await ok(agent, "list_thread", { thread: A });
    expect(JSON.stringify(listA)).not.toContain(A.binding);
    expect(listA.collection).not.toBe(keyB);
  });

  it("reopen: a fresh connection resumes A by its binding and B by its key; another machine reopens from references only", async () => {
    const before = { a: await listed(await connect(), A), b: await listed(await connect(), { collection: keyB }) };
    const later = await connect();
    expect(await listed(later, A)).toEqual(before.a);
    expect(await listed(later, { collection: keyB })).toEqual(before.b);
    // Both first reads set their baselines: nothing reads as changed yet.
    expect((await card(later, A)).counts.changed).toBe(0);
    expect((await card(later, { collection: keyB })).counts.changed).toBe(0);

    const elsewhere = await connect({ machine: { home: join(home, "laptop"), hostId: "laptop" } });
    // The selection stays on the machine that made it: the binding names nothing there and the key resolves nothing.
    expect((await card(elsewhere, A)).kind).toBe("unbound");
    const crossed = (await elsewhere.callTool({ name: "show_thread", arguments: { thread: { collection: keyB } } })) as CallToolResult;
    expect(crossed.isError).toBe(true);
    expect(text(crossed)).toContain("No conversation selection matches that key");
    // The explicit references recreate the view, as a one-off list with no read history.
    const oneOff = (await elsewhere.callTool({ name: "show_thread", arguments: { refs: before.a } })) as CallToolResult;
    const thread = (oneOff.structuredContent as { thread: ThreadCard }).thread;
    expect(thread).toMatchObject({ kind: "list", collection: null });
    expect(thread.items.map((item) => item.issue?.identifier)).toEqual(expect.arrayContaining(before.a));
    expect(text(oneOff)).toContain("A one-off list: nothing is saved, so it has no read history.");
  });

  it("change: another agent's comment on the shared epic is new in both conversations", async () => {
    withStore((store) => store.addComment(refs.shared, "Conflict copies keep the device name.", "rio", "agent"));
    const agent = await connect();
    for (const thread of [A, { collection: keyB }]) {
      const item = itemOf(await card(agent, thread), refs.shared)!;
      expect(item.group).toBe("needs_you");
      expect(item.changes.find((change) => change.type === "comments"), JSON.stringify(thread)).toMatchObject({ count: 1 });
    }
  });

  it("text-only client: a host without MCP Apps reads the same facts as text, with each link", async () => {
    const agent = await connect({ apps: false });
    const result = (await agent.callTool({ name: "show_thread", arguments: { thread: A } })) as CallToolResult;
    const body = text(result);
    for (const ref of [refs.createdA, refs.claim, refs.shared]) expect(body).toContain(ref);
    expect(body).toMatch(new RegExp(`${refs.shared} \\[epic\\] Keep offline edits .*gate pending, owner mira`));
    expect(body).toContain('1 new comment (latest from rio: "Conflict copies keep the device name.")');
    // Nobody chose a destination, so the text lists both links and the card's url is null.
    expect(body).toContain(`${TAILNET}?ws=${SLUG}`);
    expect(body).toContain(`${LOCAL}?ws=${SLUG}`);
    expect((result.structuredContent as { thread: ThreadCard }).thread.url).toBeNull();
    expect(body).not.toMatch(/token|ui-token/i);
    expect(body).not.toContain(A.binding);
  });
});

describe.skipIf(Boolean(reason))("the same two conversations in an MCP Apps host", () => {
  const rendered: RenderedView[] = [];
  afterAll(async () => {
    await Promise.all(rendered.map((view) => view.context.close()));
  });

  async function open(thread: Record<string, string>, options: { theme?: "light" | "dark"; width?: number; uiUrl?: string } = {}): Promise<RenderedView> {
    const client = await connect({ apps: true, uiUrl: options.uiUrl });
    const view = await renderView(browser!, client, await loadView(client, "show_thread", { thread }), { theme: options.theme ?? "light", width: options.width ?? 360 });
    rendered.push(view);
    await view.frame.waitForSelector('[data-view="thread"]');
    return view;
  }

  async function shot(view: RenderedView, name: string): Promise<void> {
    if (!SHOTS) return;
    await view.page.waitForTimeout(150);
    await (await view.page.$("#app-frame"))!.screenshot({ path: join(SHOTS, `${name}.png`) });
  }

  const row = (view: RenderedView, ref: string) => view.frame.locator(".thread-row", { has: view.frame.locator(".view-ref", { hasText: new RegExp(`^${ref}$`) }) });
  const calls = async (view: RenderedView, name: string) => (await view.record()).toolCalls.filter((call) => call === name).length;
  const note = (view: RenderedView) => view.frame.locator("[data-action-note]");
  const refresh = async (view: RenderedView) => {
    const before = await calls(view, "show_thread");
    await view.frame.locator('[data-action="refresh"]').click();
    await expect.poll(() => calls(view, "show_thread")).toBe(before + 1);
    await view.frame.waitForSelector('[data-action="refresh"]:not([disabled])');
  };

  /** Make the host decline `name`, as a person who says no to the prompt does. */
  const decline = (view: RenderedView, name: string) =>
    view.page.evaluate((tool) => {
      const w = window as unknown as { hostCallTool: (params: { name: string }) => Promise<unknown> };
      const real = w.hostCallTool;
      w.hostCallTool = async (params) => {
        if (params.name === tool) throw new Error("The person declined the call.");
        return real(params);
      };
    }, name);

  it("Mark read in A clears the change for A only; B still shows it after a refresh", async () => {
    const a = await open(A, { width: 720 });
    expect(await row(a, refs.shared).locator("[data-new]").textContent()).toBe("1 new");
    await shot(a, "a-changed-720-light");
    await a.frame.locator('[data-action="mark-read"]').click();
    await expect.poll(() => calls(a, "mark_thread_read")).toBe(1);
    await refresh(a);
    expect(await row(a, refs.shared).locator("[data-new]").count()).toBe(0);
    const b = await open({ collection: keyB }, { width: 720 });
    expect(await row(b, refs.shared).locator("[data-new]").textContent()).toBe("1 new");
  });

  it("approve: the shared gate approved on A's card is recorded as the person, from the thread, and is new in B", async () => {
    const before = withStore((store) => store.db.prepare("SELECT COUNT(*) AS n FROM queue_entries").get());
    const a = await open(A);
    await row(a, refs.shared).locator('[data-action="approve"]').dblclick();
    await expect.poll(async () => ((await note(a).count()) > 0 ? await note(a).textContent() : "")).toMatch(
      new RegExp(`Approved ${refs.shared}\\. Recorded as ${PERSON}\\.`),
    );
    expect(await calls(a, "approve_gate_from_view")).toBe(1);
    await shot(a, "a-approved-360-light");
    withStore((store) => {
      expect(store.gate(refs.shared)).toMatchObject({ state: "approved", resolvedBy: PERSON });
      expect(store.gateDecision(refs.shared)).toMatchObject({ by: PERSON, via: "thread" });
      expect(store.db.prepare("SELECT COUNT(*) AS n FROM queue_entries").get()).toEqual(before);
    });
    // B never marked read, so the earlier comment is still new there; the approval is a change of its own.
    const shared = itemOf(await card(await connect(), { collection: keyB }), refs.shared)!;
    expect(shared.changes).toEqual(expect.arrayContaining([expect.objectContaining({ type: "gate", from: "pending", to: "approved" })]));
    expect(shared.changes.find((change) => change.type === "comments")).toMatchObject({ count: 2, latest: { author: PERSON } });
    const b = await open({ collection: keyB }, { width: 720, theme: "dark" });
    expect(await row(b, refs.shared).getAttribute("data-group")).toBe("changed");
    expect(await row(b, refs.shared).innerText()).toMatch(/gate approved/);
    await shot(b, "b-gate-changed-720-dark");
  });

  it("denied: a declined approval in B writes nothing, keeps Approve and says so", async () => {
    const before = workspaceFacts();
    const b = await open({ collection: keyB });
    await decline(b, "approve_gate_from_view");
    await row(b, refs.gift).locator('[data-action="approve"]').click();
    await expect.poll(async () => ((await note(b).count()) > 0 ? await note(b).textContent() : "")).toMatch(/Approve was not confirmed: The person declined the call\./);
    expect(await note(b).getAttribute("data-tone")).toBe("error");
    expect(await row(b, refs.gift).locator('[data-action="approve"]').count()).toBe(1);
    await shot(b, "b-declined-360-light");
    expect(withStore((store) => store.gate(refs.gift)?.state)).toBe("pending");
    expect(workspaceFacts()).toEqual(before);
  });

  it("switch destination: A asks where, remembers the tailnet; B then opens there without asking and switches to local for itself", async () => {
    const a = await open(A);
    // Both are configured and nobody chose: no Open goes anywhere yet, the button asks.
    expect(await a.frame.locator('[data-action="open"]').count()).toBe(0);
    expect((await a.frame.locator('[data-action="open-choose"]').innerText()).trim()).toBe("Open");
    await a.frame.locator('[data-action="open-choose"]').click();
    await a.frame.locator("[data-open-chooser]").waitFor();
    expect((await a.record()).links).toEqual([]);
    await shot(a, "a-chooser-360-light");
    expect(await a.frame.locator('[data-action="open-remember"]').isChecked()).toBe(true);
    await a.frame.locator('[data-action="open-choice"][data-destination="tailnet"]').click();
    await expect.poll(async () => (await a.record()).links).toEqual([`${TAILNET}?ws=${SLUG}`]);
    await expect.poll(() => readConfig(process.env.STAPLE_HOME!).config.openDestination).toBe("tailnet");

    const b = await open({ collection: keyB });
    const main = b.frame.locator('[data-action="open"]');
    expect(await main.getAttribute("data-destination")).toBe("tailnet");
    // At 360px the button stays "Open" plus a caret; the destination is in its tooltip, not on it.
    expect((await main.innerText()).trim()).toBe("Open");
    expect((await b.frame.locator('[data-action="open-choose"]').innerText()).trim()).toBe("");
    expect(await main.getAttribute("title")).toContain("studio.example.ts.net");
    await row(b, refs.shared).locator('[data-action="inspect"]').click();
    await b.frame.locator('[data-action="back"]').waitFor();
    await b.frame.locator('[data-action="open"]').click();
    await expect.poll(async () => (await b.record()).links).toEqual([`${TAILNET}?ws=${SLUG}&issue=${refs.shared}`]);
    await b.frame.locator('[data-action="open-choose"]').click();
    await b.frame.locator('[data-action="open-remember"]').uncheck();
    await b.frame.locator('[data-action="open-choice"][data-destination="local"]').click();
    await expect.poll(async () => (await b.record()).links.at(-1)).toBe(`${LOCAL}?ws=${SLUG}&issue=${refs.shared}`);
    expect(await b.frame.locator("[data-open-note]").innerText()).toContain(`Asked the host to open ${refs.shared} locally`);
    await shot(b, "b-opened-local-360-light");
    // Unticked, so this machine still prefers the tailnet; no link carried anything but ws and issue.
    expect(readConfig(process.env.STAPLE_HOME!).config.openDestination).toBe("tailnet");
    for (const link of [...(await a.record()).links, ...(await b.record()).links]) {
      const url = new URL(link);
      expect([...url.searchParams.keys()].sort(), link).toEqual(url.searchParams.has("issue") ? ["issue", "ws"] : ["ws"]);
      expect([url.username, url.password, url.hash], link).toEqual(["", "", ""]);
    }
    // With the web UI off, no card draws the control.
    const off = await open({ collection: keyB }, { uiUrl: "off" });
    expect(await off.frame.locator('[data-action="open"], [data-action="open-choose"]').count()).toBe(0);
  });

  it("remove: A stops tracking the shared epic; B keeps it, and the ticket, its gate and the queue are untouched", async () => {
    const before = workspaceFacts();
    const a = await open(A, { width: 720 });
    await row(a, refs.shared).locator('[data-action="inspect"]').click();
    await a.frame.locator('[data-action="stop"]').click();
    await a.frame.waitForSelector('[data-view="thread"]:not([data-item])');
    await expect.poll(() => row(a, refs.shared).count()).toBe(0);
    await shot(a, "a-removed-720-light");
    const agent = await connect();
    expect(await listed(agent, A)).toEqual([refs.createdA, refs.claim]);
    expect(await listed(agent, { collection: keyB })).toContain(refs.shared);
    expect(workspaceFacts()).toEqual(before);
  });

  for (const theme of ["light", "dark"] as const) {
    for (const width of [360, 720]) {
      it(`both conversations paint at ${width}px in ${theme}, with no sideways scroll, and Tab reaches every action`, async () => {
        for (const [name, thread] of [["a", A], ["b", { collection: keyB }]] as const) {
          const view = await open(thread, { theme, width });
          expectPainted(await measurePaint(view), theme, width);
          await shot(view, `${name}-list-${width}-${theme}`);
          const sweep = await keyboardSweep(view);
          expect(sweep.missed, `${name}: every control is reachable by Tab`).toEqual([]);
          expect(sweep.unringed, `${name}: every focused control shows a focus ring`).toEqual([]);
          for (const action of ["refresh", "open-choose", "track-toggle", "inspect"]) expect(sweep.reached.some((id) => id.includes(action)), `${name}: ${action}`).toBe(true);
        }
      });
    }
  }
});
