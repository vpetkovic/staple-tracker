/// <reference lib="dom" />
/**
 * The progress view (`ui://staple/progress`), served by the packaged `staple mcp` and rendered
 * in the minimal, host-agnostic MCP Apps host (`npm run test:views`; also part of `npm test`).
 *
 * `show_progress` answers with the ticket's current attempt: its timeline of milestones and
 * comments, estimate against elapsed and last activity; a host without MCP Apps gets the
 * milestones as prose. In the host the view paints at 360px in both themes and reads nothing
 * on its own: hosts such as T3 Code ask the person before every call a view makes, so a view
 * that polled would ask on every tick. Refresh reads `show_progress` once on a click; a
 * refused read says why, and a torn-down view or a host that lets views call no tools has
 * no Refresh. The card leads with the newest milestone and how long before the snapshot it
 * was recorded; time spent and the estimate are figures (an overrun in red, never a bar); the
 * activity reads newest first, older entries the result holds fold away and open without a
 * call; the snapshot time is Refresh; Tab reaches every control at 360px and 720px in both
 * themes.
 *
 * The browser half is skipped, saying why, when this machine has no Chromium for
 * playwright-core (and fails in CI instead). The protocol half always runs.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { updateConfig } from "../src/config/file.js";
import { setClock } from "../src/core/types.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { MCP_APPS_EXTENSION, expectPainted, keyboardSweep, loadView, measurePaint, renderView, type RenderedView, type ViewSource } from "./fixtures/mcp-apps-harness.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("mcp-views-progress", { requireUiBundle: false });

const WIDTH = 360;
const UI_BASE = "http://127.0.0.1:4999/";
const HOST_REFUSAL = "The app's thread is not running. Send a message in the thread that created it to use the app again.";

let home: string;
let dbPath: string;
let slug: string;
let browser: Browser | undefined;
const clients: Client[] = [];

/** The seeded tickets, by role. */
const refs = {
  /** In progress: claimed by pat, two milestones (one pointing at a comment), one comment. */
  worked: "",
  /** In progress, for the Refresh test: one milestone so far. */
  live: "",
  /** In progress, for the refused Refresh test. */
  refused: "",
  /** In progress, for the teardown test. */
  torn: "",
  /** Claimed and done: the attempt ended. */
  finished: "",
  /** Never started. */
  idle: "",
  /** Forty milestones: the payload keeps the newest twenty. */
  long: "",
  /** Its claim cleared where nothing swept it (as a synced clear arrives): an end the read derives. */
  orphaned: "",
  /** Another in-progress ticket, for a view handed a new ticket mid-read. */
  next: "",
  /** Claimed two hours ago against a one-hour estimate: an overrun. */
  over: "",
  /** One milestone, then more comments than the timeline carries: the milestone falls out of it. */
  buried: "",
};

async function connect(options: { apps: boolean; uiUrl?: string }): Promise<Client> {
  // Built from scratch: a STAPLE_DB or STAPLE_WS from the shell must never reach this server.
  const { STAPLE_DB: _db, STAPLE_WS: _ws, STAPLE_UI_URL: _ui, ...inherited } = process.env as Record<string, string>;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(testPackageDir(), "staple.mjs"), "mcp"],
    cwd: home,
    env: { ...inherited, STAPLE_DB: dbPath, STAPLE_AGENT: "progress-test", STAPLE_UI_URL: options.uiUrl ?? UI_BASE, NODE_NO_WARNINGS: "1" },
    stderr: "pipe",
  });
  const client = new Client(
    { name: "progress-test-host", version: "0.0.0" },
    { capabilities: options.apps ? { extensions: MCP_APPS_EXTENSION } : {} },
  );
  await client.connect(transport);
  clients.push(client);
  return client;
}

function text(result: CallToolResult): string {
  return result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

/** Run `fn` against the workspace as it stands now, beside the server, then close it. */
function withStore<T>(fn: (store: ReturnType<typeof resolveWorkspace>["store"]) => T): T {
  const { store } = resolveWorkspace({ db: dbPath });
  try {
    return fn(store);
  } finally {
    store.db.close();
  }
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-progress-"));
  process.env.STAPLE_HOME = join(home, ".staple");
  const ws = initWorkspace({ global: true, slug: "watch" });
  dbPath = ws.dbPath;
  slug = ws.store.slug;
  const s = ws.store;

  const worked = s.createIssue({ title: "Retry failed card payments", priority: "high", estimatedSeconds: 3 * 3600 });
  s.checkoutIssue(worked.identifier, "pat");
  s.recordAttemptEvent(worked.identifier, "milestone", "pat", { label: "Retry scheduler wired" });
  s.addComment(worked.identifier, "Declines now wait 30 seconds before one retry.\nDetails in the worklog.", "pat", "agent");
  const pointer = s.addComment(worked.identifier, "Order log shows each retry with its outcome.", "pat", "agent");
  s.recordAttemptEvent(worked.identifier, "milestone", "pat", { label: "Retries visible in the order log", commentId: pointer.id });
  refs.worked = worked.identifier;

  for (const role of ["live", "refused", "torn", "next"] as const) {
    const issue = s.createIssue({ title: `Gift card balance: ${role}`, estimatedSeconds: 2 * 3600 });
    s.checkoutIssue(issue.identifier, "pat");
    s.recordAttemptEvent(issue.identifier, "milestone", "pat", { label: "Balance endpoint drafted" });
    refs[role] = issue.identifier;
  }

  const finished = s.createIssue({ title: "Add saved cards" });
  s.checkoutIssue(finished.identifier, "pat");
  s.recordAttemptEvent(finished.identifier, "milestone", "pat", { label: "Cards tokenised" });
  s.updateIssue(finished.identifier, { status: "done" }, "pat");
  refs.finished = finished.identifier;

  refs.idle = s.createIssue({ title: "Show the order summary on phones", status: "todo" }).identifier;

  const long = s.createIssue({ title: "Loyalty points" });
  s.checkoutIssue(long.identifier, "pat");
  for (let i = 1; i <= 40; i++) s.recordAttemptEvent(long.identifier, "milestone", "pat", { label: `Step ${i}` });
  refs.long = long.identifier;

  const buried = s.createIssue({ title: "Gift card refunds" });
  s.checkoutIssue(buried.identifier, "pat");
  s.recordAttemptEvent(buried.identifier, "milestone", "pat", { label: "Refund rules agreed" });
  for (let i = 1; i <= 23; i++) s.addComment(buried.identifier, `Refund note ${i}.`, "pat", "agent");
  refs.buried = buried.identifier;

  // Claimed two hours back on the write clock, against a one-hour estimate.
  const over = s.createIssue({ title: "Store credit refunds", estimatedSeconds: 3600 });
  const twoHoursAgo = Date.now() - 2 * 3_600_000;
  setClock(() => twoHoursAgo);
  try {
    s.checkoutIssue(over.identifier, "pat");
    // Active time runs to the attempt's last activity: a milestone a minute ago.
    const aMinuteAgo = Date.now() - 60_000;
    setClock(() => aMinuteAgo);
    s.recordAttemptEvent(over.identifier, "milestone", "pat", { label: "Refund path drafted" });
  } finally {
    setClock(null);
  }
  refs.over = over.identifier;

  const orphaned = s.createIssue({ title: "Partial refunds" });
  s.checkoutIssue(orphaned.identifier, "pat");
  s.recordAttemptEvent(orphaned.identifier, "milestone", "pat", { label: "Refund ledger drafted" });
  s.addComment(orphaned.identifier, "Ledger rows carry the original order.", "pat", "agent");
  const after = s.addComment(orphaned.identifier, "Picked up again later by someone else.", "sam", "agent");
  // The claim is gone with no mutation here to end the attempt, and the second comment was
  // posted an hour after: it is not part of the attempt the view shows.
  s.db.prepare("UPDATE issues SET checkout_agent = NULL WHERE id = ?").run(orphaned.id);
  s.db.prepare("UPDATE comments SET created_at = ? WHERE id = ?").run(new Date(Date.now() + 3_600_000).toISOString(), after.id);
  refs.orphaned = orphaned.identifier;
  ws.store.db.close();
  if (!reason) browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all(clients.map((client) => client.close().catch(() => {})));
  if (home) rmSync(home, { recursive: true, force: true });
});

type Progress = {
  identifier: string;
  attempt: { ordinal: number; agent: string; state: string; current: boolean } | null;
  timeline: Array<{ kind: string; text: string; detail: string | null; actor: string | null }>;
  earlier: number;
  milestoneCount: number;
  live: boolean;
  url: string | null;
};

const progressOf = (result: CallToolResult): Progress => (result.structuredContent as { progress: Progress }).progress;

describe("show_progress over MCP", () => {
  it("serves ui://staple/progress, and show_progress declares it and is read-only", async () => {
    const client = await connect({ apps: true });
    const { resources } = await client.listResources();
    expect(resources.find((resource) => resource.uri === "ui://staple/progress")).toMatchObject({
      name: "progress",
      mimeType: "text/html;profile=mcp-app",
    });
    const tool = (await client.listTools()).tools.find((candidate) => candidate.name === "show_progress")!;
    expect(tool._meta).toEqual({ ui: { resourceUri: "ui://staple/progress" }, "ui/resourceUri": "ui://staple/progress" });
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
  });

  it("answers with the attempt's timeline: milestones, the comment one points at, comments, time and the link", async () => {
    const client = await connect({ apps: true });
    const result = (await client.callTool({ name: "show_progress", arguments: { ref: refs.worked } })) as CallToolResult;
    expect(result._meta).toEqual({ ui: { resourceUri: "ui://staple/progress" } });
    const progress = progressOf(result);
    expect(progress).toMatchObject({
      identifier: refs.worked,
      attempt: { ordinal: 1, agent: "pat", state: "running", current: true },
      earlier: 0,
      milestoneCount: 2,
      live: true,
      url: `${UI_BASE}?ws=${slug}&issue=${refs.worked}`,
    });
    expect(progress.timeline.map(({ kind, text: line, detail }) => ({ kind, text: line, detail }))).toEqual([
      { kind: "started", text: "Started by pat", detail: null },
      { kind: "milestone", text: "Retry scheduler wired", detail: null },
      // The comment's first line only; the pointed-at comment shows under its milestone, not twice.
      { kind: "comment", text: "Declines now wait 30 seconds before one retry.", detail: null },
      { kind: "milestone", text: "Retries visible in the order log", detail: "Order log shows each retry with its outcome." },
    ]);
    expect((result.structuredContent as { progress: { timing: unknown } }).progress.timing).toMatchObject({ estimatedSeconds: 3 * 3600 });
  });

  it("keeps the newest twenty entries and counts the rest", async () => {
    const client = await connect({ apps: true });
    const progress = progressOf((await client.callTool({ name: "show_progress", arguments: { ref: refs.long } })) as CallToolResult);
    expect(progress.milestoneCount).toBe(40);
    expect(progress.timeline).toHaveLength(20);
    // 41 entries (started + 40 milestones): the oldest 21 are left out.
    expect(progress.earlier).toBe(21);
    expect(progress.timeline.at(-1)!.text).toBe("Step 40");
    expect(progress.timeline[0]!.text).toBe("Step 21");
  });

  it("reads an ended attempt as not live, and a ticket never started as no attempt", async () => {
    const client = await connect({ apps: true });
    const finished = progressOf((await client.callTool({ name: "show_progress", arguments: { ref: refs.finished } })) as CallToolResult);
    expect(finished).toMatchObject({ live: false, attempt: { current: false, state: "ended" } });
    expect(finished.timeline.at(-1)).toMatchObject({ kind: "ended" });
    const idle = progressOf((await client.callTool({ name: "show_progress", arguments: { ref: refs.idle } })) as CallToolResult);
    expect(idle).toMatchObject({ live: false, attempt: null, timeline: [], milestoneCount: 0 });
  });

  it("ends an attempt the read derives as ended, and leaves out comments posted after it", async () => {
    const client = await connect({ apps: true });
    const progress = progressOf((await client.callTool({ name: "show_progress", arguments: { ref: refs.orphaned } })) as CallToolResult);
    expect(progress).toMatchObject({ live: false, attempt: { state: "ended", current: false } });
    expect(progress.timeline.map(({ kind, text: line }) => [kind, line])).toEqual([
      ["started", "Started by pat"],
      ["milestone", "Refund ledger drafted"],
      ["comment", "Ledger rows carry the original order."],
      ["ended", expect.stringMatching(/^Ended/)],
    ]);
  });

  it("answers a host without MCP Apps with the milestones in readable text", async () => {
    const client = await connect({ apps: false });
    const lines = text((await client.callTool({ name: "show_progress", arguments: { ref: refs.worked } })) as CallToolResult).split("\n");
    expect(lines[0]).toBe(`${refs.worked} Retry failed card payments`);
    expect(lines[1]).toMatch(/^In Progress · attempt #1 by pat: running, since \d{4}-\d\d-\d\d \d\d:\d\d UTC$/);
    expect(lines).toContain("Milestones (2):");
    expect(lines.filter((line) => line.startsWith("  - "))).toEqual([
      expect.stringMatching(/^ {2}- \d{4}-\d\d-\d\d \d\d:\d\d UTC Retry scheduler wired$/),
      expect.stringMatching(/^ {2}- .* UTC Retries visible in the order log \(Order log shows each retry with its outcome\.\)$/),
    ]);
    expect(lines.at(-1)).toBe(`Open in Staple: ${UI_BASE}?ws=${slug}&issue=${refs.worked}`);
    const idle = text((await client.callTool({ name: "show_progress", arguments: { ref: refs.idle } })) as CallToolResult);
    expect(idle).toContain("no attempt yet");
    const missing = (await client.callTool({ name: "show_progress", arguments: { ref: "NOPE-999" } })) as CallToolResult;
    expect(missing.isError).toBe(true);
    expect(text(missing)).toMatch(/^ERROR\(not_found\)/);
  });
});

describe.skipIf(Boolean(reason))("the progress view in a host", () => {
  /** How long a test watches for a call the view must not make on its own. */
  const QUIET_MS = 2_500;

  async function show(ref: string, options: { theme?: "light" | "dark"; serverTools?: boolean } = {}): Promise<RenderedView> {
    const client = await connect({ apps: true });
    return renderView(browser!, client, await loadView(client, "show_progress", { ref }), {
      theme: options.theme ?? "light",
      width: WIDTH,
      serverTools: options.serverTools,
    });
  }

  for (const theme of ["light", "dark"] as const) {
    it(`paints the timeline at ${WIDTH}px in the host's ${theme} theme`, async () => {
      const view = await show(refs.worked, { theme });
      try {
        expectPainted(await measurePaint(view), theme, WIDTH);
        const article = view.frame.locator('[data-view="progress"]');
        expect(await article.getAttribute("data-ticket")).toBe(refs.worked);
        const shown = await article.innerText();
        expect(shown).toContain("Retry failed card payments");
        expect(shown).toContain("Attempt #1 · pat · running");
        // The newest milestone leads, with how long before this snapshot it was recorded.
        const lead = view.frame.locator('[data-lead="milestone"]');
        expect(await lead.innerText()).toContain("Retries visible in the order log");
        expect(await lead.innerText()).toContain("Order log shows each retry with its outcome.");
        expect(await lead.innerText()).toMatch(/before this snapshot/);
        expect(await view.frame.evaluate(() => document.querySelector("[data-lead]")!.compareDocumentPosition(document.querySelector(".view-stats")!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
        // Figures, never a bar: time spent beside the estimate.
        const stats = await view.frame.locator(".view-stats").innerText();
        expect(stats).toMatch(/Time spent\s+\d+s/);
        expect(stats).toMatch(/Estimate\s+3h/);
        expect(await view.frame.locator('[role="meter"], .progress-bar').count()).toBe(0);
        expect(await view.frame.locator('[data-time="within"]').count()).toBe(1);
        // Newest first: the lead, then the older milestone below the comment that came after it.
        expect(await view.frame.locator('[data-entry="milestone"]').allInnerTexts()).toEqual([
          expect.stringContaining("Retries visible in the order log"),
          expect.stringContaining("Retry scheduler wired"),
        ]);
        expect(await view.frame.locator("[data-timeline] [data-entry]").evaluateAll((entries) => entries.map((entry) => entry.getAttribute("data-entry")))).toEqual([
          "comment",
          "milestone",
          "started",
        ]);
        expect(await view.frame.locator('[data-entry="comment"]').innerText()).toContain("comment by pat");
        expect(await view.frame.locator('[data-live="open"]').innerText()).toMatch(/^Attempt open · read /);
        expect(await view.frame.locator('[data-action="refresh"]').count()).toBe(1);
      } finally {
        await view.context.close();
      }
    });
  }

  it("asks where when both destinations are configured and nobody chose, and opens the one picked", async () => {
    const tailnet = "https://studio.example.ts.net/";
    updateConfig(process.env.STAPLE_HOME!, { port: 4998, tailnetUrl: tailnet });
    try {
      const client = await connect({ apps: true, uiUrl: "" });
      const view = await renderView(browser!, client, await loadView(client, "show_progress", { ref: refs.worked }), { theme: "light", width: WIDTH });
      try {
        expectPainted(await measurePaint(view), "light", WIDTH);
        expect(await view.frame.locator('[data-action="open"]').count()).toBe(0);
        await view.frame.locator('[data-action="open-choose"]').click();
        await view.frame.locator('[data-action="open-remember"]').uncheck();
        await view.frame.locator('[data-action="open-choice"][data-destination="local"]').click();
        await expect.poll(async () => (await view.record()).links).toEqual([`http://127.0.0.1:4998/?ws=${slug}&issue=${refs.worked}`]);
      } finally {
        await view.context.close();
      }
    } finally {
      updateConfig(process.env.STAPLE_HOME!, { port: 4400, tailnetUrl: "", openDestination: "ask" });
    }
  });

  it("reads nothing on its own, and Refresh shows a milestone recorded outside the thread through show_progress alone", async () => {
    const view = await show(refs.live);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      expect(await view.frame.locator('[data-entry="milestone"]').count()).toBe(1);
      const before = await view.frame.locator('[data-view="progress"]').getAttribute("data-as-of");
      // Recorded by the agent's own surface, from outside the view.
      withStore((store) => store.recordAttemptEvent(refs.live, "milestone", "pat", { label: "Balances shown on the account page" }));
      // A host that confirms every call would ask the person here if the view polled.
      await view.page.waitForTimeout(QUIET_MS);
      expect((await view.record()).toolCalls).toEqual([]);
      expect(await view.frame.getByText("Balances shown on the account page").count()).toBe(0);
      await view.frame.locator('[data-action="refresh"]').click();
      await view.frame.getByText("Balances shown on the account page").waitFor({ timeout: 10_000 });
      expect(await view.frame.locator('[data-entry="milestone"]').count()).toBe(2);
      expect(await view.frame.locator("[data-milestones]").innerText()).toBe("2");
      expect(await view.frame.locator('[data-view="progress"]').getAttribute("data-as-of")).not.toBe(before);
      const { toolCalls, messages } = await view.record();
      expect(toolCalls).toEqual(["show_progress"]);
      expect(messages).toEqual([]);
    } finally {
      await view.context.close();
    }
  });

  it("says why a Refresh failed, keeps the timeline, and the next Refresh works", async () => {
    const view = await show(refs.refused);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      // The host refuses the call, as a host whose agent session ended does.
      await view.page.evaluate((refusal) => {
        const forward = window.hostCallTool;
        (window as unknown as { hostForward: typeof forward }).hostForward = forward;
        window.hostCallTool = async () => {
          throw new Error(refusal);
        };
      }, HOST_REFUSAL);
      await view.frame.locator('[data-action="refresh"]').click();
      const stopped = view.frame.locator('[data-live="stopped"]');
      await stopped.waitFor({ timeout: 10_000 });
      expect(await stopped.innerText()).toContain(`Refresh failed. ${HOST_REFUSAL}`);
      // The timeline that was on screen stays, and nothing reads again by itself.
      expect(await view.frame.getByText("Balance endpoint drafted").count()).toBe(1);
      await view.page.waitForTimeout(QUIET_MS);
      expect((await view.record()).toolCalls).toEqual(["show_progress"]);
      expectPainted(await measurePaint(view), "light", WIDTH);

      // The session is back; the person refreshes again.
      await view.page.evaluate(() => {
        window.hostCallTool = (window as unknown as { hostForward: typeof window.hostCallTool }).hostForward;
      });
      withStore((store) => store.recordAttemptEvent(refs.refused, "milestone", "pat", { label: "Partial payments accepted" }));
      await view.frame.locator('[data-action="refresh"]').click();
      await view.frame.getByText("Partial payments accepted").waitFor({ timeout: 10_000 });
      await view.frame.locator('[data-live="open"]').waitFor();
    } finally {
      await view.context.close();
    }
  });

  it("drops a Refresh that comes back after the host handed the view another ticket", async () => {
    const client = await connect({ apps: true });
    const view = await renderView(browser!, client, await loadView(client, "show_progress", { ref: refs.live }), {
      theme: "light",
      width: WIDTH,
    });
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      // The read is slow to come back; the host hands over another ticket meanwhile.
      await view.page.evaluate(() => {
        const forward = window.hostCallTool;
        window.hostCallTool = async (params) => {
          await new Promise((resolve) => setTimeout(resolve, 1_500));
          return forward(params);
        };
      });
      await view.frame.locator('[data-action="refresh"]').click();
      await expect.poll(async () => (await view.record()).toolCalls.length, { timeout: 5_000 }).toBeGreaterThan(0);
      await view.sendResult((await loadView(client, "show_progress", { ref: refs.next })).toolResult);
      await view.frame.locator(`[data-ticket="${refs.next}"]`).waitFor();
      await view.page.waitForTimeout(QUIET_MS);
      expect(await view.frame.locator(`[data-ticket="${refs.next}"]`).count()).toBe(1);
      expect(await view.frame.locator('[data-live="open"]').count()).toBe(1);
    } finally {
      await view.context.close();
    }
  });

  it("drops Refresh when the host tears the view down", async () => {
    const view = await show(refs.torn);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      await view.teardown();
      await view.frame.locator('[data-live="stopped"]').waitFor();
      expect(await view.frame.locator('[data-live="stopped"]').innerText()).toContain("The host closed this view");
      expect(await view.frame.locator('[data-action="refresh"]').count()).toBe(0);
      expect((await view.record()).toolCalls).toEqual([]);
    } finally {
      await view.context.close();
    }
  });

  it("shows an ended attempt, and Refresh reads it once", async () => {
    const view = await show(refs.finished, { theme: "dark" });
    try {
      expectPainted(await measurePaint(view), "dark", WIDTH);
      expect(await view.frame.locator('[data-live="idle"]').innerText()).toContain("Attempt ended");
      expect(await view.frame.locator('[data-entry="ended"]').count()).toBe(1);
      await view.page.waitForTimeout(QUIET_MS);
      expect((await view.record()).toolCalls).toEqual([]);
      await view.frame.locator('[data-action="refresh"]').click();
      await expect.poll(async () => (await view.record()).toolCalls).toEqual(["show_progress"]);
    } finally {
      await view.context.close();
    }
  });

  it("offers no Refresh in a host that lets views call no tools", async () => {
    const view = await show(refs.worked, { serverTools: false });
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      expect(await view.frame.locator('[data-live="open"]').count()).toBe(1);
      expect(await view.frame.locator('[data-action="refresh"]').count()).toBe(0);
      await view.page.waitForTimeout(QUIET_MS);
      expect((await view.record()).toolCalls).toEqual([]);
    } finally {
      await view.context.close();
    }
  });

  it("paints a ticket that was never started", async () => {
    const view = await show(refs.idle);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      expect(await view.frame.locator('[data-live="idle"]').innerText()).toContain("No attempt yet");
      expect(await view.frame.locator("[data-timeline]").count()).toBe(0);
    } finally {
      await view.context.close();
    }
  });
  it("draws time past the estimate in red, as figures", async () => {
    const view = await show(refs.over, { theme: "dark" });
    try {
      expectPainted(await measurePaint(view), "dark", WIDTH);
      const spent = view.frame.locator('[data-time="over"]');
      expect(await spent.innerText()).toMatch(/^1h 5\dm 5\dm over$|^2h( \d\dm)? \d+[hm]( \d\dm)? over$/);
      const [over, plain] = await view.frame.evaluate(() => [
        getComputedStyle(document.querySelector('[data-time="over"]')!).color,
        getComputedStyle(document.querySelector('[data-estimate]')!).color,
      ]);
      expect(over).not.toBe(plain);
    } finally {
      await view.context.close();
    }
  });

  it("folds older entries it holds and opens them without a call, and says how many it left out", async () => {
    const view = await show(refs.long);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      expect(await view.frame.locator('[data-lead="milestone"]').innerText()).toContain("Step 40");
      expect(await view.frame.locator("[data-timeline] > [data-entry]").count()).toBe(3);
      const earlier = view.frame.locator('details[data-key="earlier"]');
      expect(await earlier.locator("summary").innerText()).toBe("16 earlier entries");
      await earlier.locator("summary").focus();
      await view.page.keyboard.press("Enter");
      await expect.poll(() => earlier.evaluate((details) => (details as HTMLDetailsElement).open)).toBe(true);
      expect(await earlier.locator("[data-entry]").count()).toBe(16);
      expect(await earlier.locator("[data-entry]").last().innerText()).toContain("Step 21");
      expect(await view.frame.locator(".progress-earlier").innerText()).toContain("21 older entries are not in this card");
      await view.page.waitForTimeout(QUIET_MS);
      expect((await view.record()).toolCalls).toEqual([]);
    } finally {
      await view.context.close();
    }
  });

  for (const width of [360, 720]) {
    for (const theme of ["light", "dark"] as const) {
      it(`reaches every control by keyboard at ${width}px in the ${theme} theme, with a visible focus ring, and reads nothing`, async () => {
        const client = await connect({ apps: true });
        const view = await renderView(browser!, client, await loadView(client, "show_progress", { ref: refs.long }), { theme, width });
        try {
          expectPainted(await measurePaint(view), theme, width);
          const sweep = await keyboardSweep(view);
          expect(sweep.missed).toEqual([]);
          expect(sweep.unringed).toEqual([]);
          for (const action of ["refresh", "open"]) expect(sweep.reached.some((id) => id.endsWith(`:${action}`)), action).toBe(true);
          expect(sweep.reached.some((id) => id.includes("earlier entries"))).toBe(true);
          expect((await view.record()).toolCalls).toEqual([]);
        } finally {
          await view.context.close();
        }
      });
    }
  }
  it("still leads with the newest milestone when later comments pushed it out of the timeline", async () => {
    const client = await connect({ apps: false });
    const answer = (await client.callTool({ name: "show_progress", arguments: { ref: refs.buried } })) as CallToolResult;
    const progress = (answer.structuredContent as { progress: { timeline: Array<{ kind: string }>; latestMilestone: { text: string } | null; milestoneCount: number } }).progress;
    expect(progress.timeline.some((entry) => entry.kind === "milestone")).toBe(false);
    expect(progress.latestMilestone).toMatchObject({ kind: "milestone", text: "Refund rules agreed" });
    expect(progress.milestoneCount).toBe(1);
    // The text answer names it too.
    expect(text(answer)).toMatch(/Milestones \(1\):\n {2}- .* UTC Refund rules agreed/);
    const view = await show(refs.buried);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      expect(await view.frame.locator('[data-lead="milestone"]').innerText()).toContain("Refund rules agreed");
      expect(await view.frame.locator('[data-lead="none"]').count()).toBe(0);
    } finally {
      await view.context.close();
    }
  });

  it("says so when the host does not open Open in Staple's link", async () => {
    const view = await show(refs.worked);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      await view.page.evaluate(() => {
        (window as unknown as { hostOpenLinkRefused: boolean }).hostOpenLinkRefused = true;
      });
      await view.frame.locator('[data-action="open"]').click();
      await view.frame.getByText("The host did not open the link", { exact: false }).waitFor();
    } finally {
      await view.context.close();
    }
  });
});
