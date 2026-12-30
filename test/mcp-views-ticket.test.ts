/// <reference lib="dom" />
/**
 * The ticket card (`ui://staple/ticket`), served by the packaged `staple mcp` and rendered in
 * the minimal, host-agnostic MCP Apps host (`npm run test:views`; also part of `npm test`).
 *
 * `show_ticket` answers with the card, `checkout_task` declares the same view and carries
 * the card, `get_task` (the agent's own read) declares none, and a host without MCP Apps
 * gets the card as prose. In the host the card paints at 360px in both themes, never calls a
 * tool on its own (hosts such as T3 Code ask the person before every call a view makes), and
 * its buttons go through the host: Approve and Request changes call the
 * app-only approve_gate_from_view and request_changes_from_view (the note rides along), which
 * record the person (the machine's humanName, else the gate's owner), never the server's
 * STAPLE_AGENT, and answer with the card the view redraws from; Open in Staple asks the host
 * to open the web UI's deep link. Each write is checked in the workspace afterwards, not only
 * on screen. The decision sits beside the criteria on a wide card and before them on a narrow
 * one; Details (attempt, branch, time spent, estimate) folds away and opens without a call;
 * the snapshot time is Refresh, which reads show_ticket once on a click; Tab reaches every
 * control at 360px and 720px in both themes.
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
import { testPackageDir } from "./fixtures/package-payload.js";
import { MCP_APPS_EXTENSION, expectPainted, keyboardSweep, loadView, measurePaint, renderView, type RenderedView } from "./fixtures/mcp-apps-harness.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("mcp-views-ticket", { requireUiBundle: false });

const WIDTH = 360;
const UI_BASE = "http://127.0.0.1:4999/";
const AGENT = "card-test";

let home: string;
let dbPath: string;
let slug: string;
let browser: Browser | undefined;
const clientPool = new Map<string, Promise<Client>>();
const clients: Client[] = [];

/** The seeded tickets, by role. */
const refs = {
  /** A task in progress: claimed, a branch pointer, an estimate, three open criteria. */
  worked: "",
  /** An epic with a pending gate, for Approve. */
  approveGate: "",
  /** An epic with a pending gate, for Request changes. */
  sendBackGate: "",
  /** An epic with a pending gate, approved through a host that drops the card from the answer. */
  rereadFails: "",
  /** An epic with a pending gate nobody decides: the layout and keyboard checks read it. */
  pending: "",
  /** A task with a comment retracted on it, the experiment on. */
  retracted: "",
  /** A todo task nobody holds, for checkout_task. */
  free: "",
  /** A done task: its criteria read as met. */
  finished: "",
  /** A task whose `notes` were retracted, and a comment. */
  retractedDocument: "",
  /** A voided task whose `notes` had been retracted. */
  voidedDocument: "",
};

function connect(options: { apps: boolean; uiUrl?: string }): Promise<Client> {
  const uiUrl = options.uiUrl ?? UI_BASE;
  const key = `${options.apps}:${uiUrl}`;
  const existing = clientPool.get(key);
  if (existing) return existing;
  const created = (async () => {
    // Built from scratch: a STAPLE_DB or STAPLE_WS from the shell must never reach this server.
    const { STAPLE_DB: _db, STAPLE_WS: _ws, STAPLE_UI_URL: _ui, ...inherited } = process.env as Record<string, string>;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(testPackageDir(), "staple.mjs"), "mcp"],
      cwd: home,
      env: {
        ...inherited,
        STAPLE_DB: dbPath,
        STAPLE_AGENT: AGENT,
        STAPLE_UI_URL: uiUrl,
        NODE_NO_WARNINGS: "1",
      },
      stderr: "pipe",
    });
    const client = new Client(
      { name: "card-test-host", version: "0.0.0" },
      { capabilities: options.apps ? { extensions: MCP_APPS_EXTENSION } : {} },
    );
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

/** The workspace as it stands now, read beside the server. */
function store() {
  return resolveWorkspace({ db: dbPath }).store;
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-card-"));
  process.env.STAPLE_HOME = join(home, ".staple");
  const ws = initWorkspace({ global: true, slug: "cards" });
  dbPath = ws.dbPath;
  slug = ws.store.slug;
  const s = ws.store;
  const worked = s.createIssue({
    title: "Retry failed card payments",
    priority: "high",
    assignee: "pat",
    acceptanceCriteria: ["Retried once after 30 seconds", "One clear message", "Visible in the order log"],
    estimatedSeconds: 3 * 3600,
  });
  s.checkoutIssue(worked.identifier, "pat");
  s.addComment(worked.identifier, "Branch pointer: branch fix/payment-retry, base 9c41d07.", "pat", "agent");
  refs.worked = worked.identifier;

  for (const [role, title] of [
    ["approveGate", "Checkout redesign"],
    ["sendBackGate", "Gift cards"],
    ["rereadFails", "Loyalty points"],
    ["pending", "Store credit"],
  ] as const) {
    const epic = s.createIssue({ title, kind: "epic", acceptanceCriteria: ["Works on a phone"] });
    s.createIssue({ title: `${title}: first step`, parent: epic.identifier });
    s.gateIssue(epic.identifier, { owner: "reviewer", comment: "Ready for review." }, "pat");
    refs[role] = epic.identifier;
  }
  s.setSetting("labs.retraction", true, "reviewer", { via: "settings" });
  refs.retracted = s.createIssue({ title: "Clear the price cache" }).identifier;
  const wrong = s.addComment(refs.retracted, "The cache is safe to delete.", "pat", "agent");
  s.retractComment(wrong.id, { reason: "It holds the live prices", person: { via: "cli" } }, "Mira Lane");
  refs.free = s.createIssue({ title: "Show the order summary on phones", status: "todo" }).identifier;
  const finished = s.createIssue({ title: "Add saved cards", acceptanceCriteria: ["Cards are tokenised"] });
  s.checkoutIssue(finished.identifier, "pat");
  s.updateIssue(finished.identifier, { status: "done" }, "pat");
  refs.finished = finished.identifier;
  refs.retractedDocument = s.createIssue({ title: "Send receipts by email" }).identifier;
  s.putDocument(refs.retractedDocument, "notes", "Use the old template.", { author: "pat" });
  s.retractDocument(refs.retractedDocument, "notes", { reason: "The old template is gone.", person: { via: "test" } }, "Mira Lane");
  const stale = s.addComment(refs.retractedDocument, "Send them at noon.", "pat", "agent");
  s.retractComment(stale.id, { reason: "They go out at once", person: { via: "cli" } }, "Mira Lane");
  refs.voidedDocument = s.createIssue({ title: "Print receipts" }).identifier;
  s.putDocument(refs.voidedDocument, "notes", "On thermal paper.", { author: "pat" });
  s.retractDocument(refs.voidedDocument, "notes", { reason: "Nobody prints them.", person: { via: "test" } }, "Mira Lane");
  s.voids().void(refs.voidedDocument, { reason: "Filed twice" }, "Mira Lane", { person: { via: "test" } });
  ws.store.db.close();
  if (!reason) browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all(clients.map((client) => client.close().catch(() => {})));
  if (home) rmSync(home, { recursive: true, force: true });
});

describe("the ticket card over MCP", () => {
  it("serves ui://staple/ticket, show_ticket and checkout_task declare it, and get_task does not", async () => {
    const client = await connect({ apps: true });
    const { resources } = await client.listResources();
    expect(resources.find((resource) => resource.uri === "ui://staple/ticket")).toMatchObject({
      name: "ticket",
      mimeType: "text/html;profile=mcp-app",
    });
    const { tools } = await client.listTools();
    for (const name of ["show_ticket", "checkout_task"]) {
      const tool = tools.find((candidate) => candidate.name === name)!;
      expect(tool._meta, name).toEqual({ ui: { resourceUri: "ui://staple/ticket" }, "ui/resourceUri": "ui://staple/ticket" });
    }
    // The agent reads tickets with get_task all the time: a card for each would be noise.
    expect(tools.find((tool) => tool.name === "get_task")!._meta).toBeUndefined();
    expect(tools.find((tool) => tool.name === "show_ticket")!.annotations).toMatchObject({ readOnlyHint: true });
  });

  it("answers show_ticket with the card: status, criteria, attempt, branch, time and the deep link", async () => {
    const client = await connect({ apps: true });
    const result = (await client.callTool({ name: "show_ticket", arguments: { ref: refs.worked } })) as CallToolResult;
    expect(result._meta).toEqual({ ui: { resourceUri: "ui://staple/ticket" } });
    expect(result.structuredContent).toMatchObject({
      ticket: {
        workspace: slug,
        identifier: refs.worked,
        title: "Retry failed card payments",
        status: { id: "in_progress", label: "In Progress", category: "active" },
        kind: { id: "task", label: "Task" },
        priority: "high",
        assignee: "pat",
        criteria: [
          { text: "Retried once after 30 seconds", mark: "open" },
          { text: "One clear message", mark: "open" },
          { text: "Visible in the order log", mark: "open" },
        ],
        gate: null,
        queuedBy: null,
        attempt: { ordinal: 1, agent: "pat", state: "running", current: true },
        branch: { name: "fix/payment-retry", base: "9c41d07", author: "pat" },
        timing: { estimatedSeconds: 3 * 3600 },
        url: `${UI_BASE}?ws=${slug}&issue=${refs.worked}`,
        actions: { approve: false, requestChanges: false, restoreComments: false },
      },
    });
    // The card's snapshot time, which its Refresh reads again.
    const asOf = (result.structuredContent as { ticket: { asOf: string } }).ticket.asOf;
    expect(Math.abs(Date.parse(asOf) - Date.now())).toBeLessThan(60_000);
  });

  it("marks a done ticket's criteria met, and offers the gate buttons only while a gate is pending", async () => {
    const client = await connect({ apps: true });
    const done = (await client.callTool({ name: "show_ticket", arguments: { ref: refs.finished } })) as CallToolResult;
    expect((done.structuredContent as { ticket: { criteria: unknown } }).ticket.criteria).toEqual([{ text: "Cards are tokenised", mark: "met" }]);
    const gated = (await client.callTool({ name: "show_ticket", arguments: { ref: refs.approveGate } })) as CallToolResult;
    expect(gated.structuredContent).toMatchObject({
      ticket: {
        status: { id: "awaiting_approval" },
        gate: { state: "pending", owner: "reviewer", requestedBy: "pat", resolvedBy: null },
        actions: { approve: true, requestChanges: true, restoreComments: false },
      },
    });
  });

  it("answers a host without MCP Apps in readable text", async () => {
    const client = await connect({ apps: false });
    const worked = text((await client.callTool({ name: "show_ticket", arguments: { ref: refs.worked } })) as CallToolResult);
    expect(worked.split("\n")).toEqual([
      `${refs.worked} Retry failed card payments`,
      "In Progress · Task · high priority · assigned to pat",
      "Attempt #1 by pat: running.",
      "Branch fix/payment-retry (base 9c41d07).",
      expect.stringMatching(/^Estimate 3h, ran \d+s\.$/),
      // The newest comment, so a reader without the card sees the latest word too.
      "1 comment:",
      expect.stringMatching(/^  pat at \d{4}-\d\d-\d\d \d\d:\d\d: “Branch pointer: branch fix\/payment-retry, base 9c41d07\.”$/),
      "Done when:",
      "  [ ] Retried once after 30 seconds",
      "  [ ] One clear message",
      "  [ ] Visible in the order log",
      `Open in Staple: ${UI_BASE}?ws=${slug}&issue=${refs.worked}`,
    ]);
    const gated = text((await client.callTool({ name: "show_ticket", arguments: { ref: refs.approveGate } })) as CallToolResult);
    expect(gated).toContain("Gate pending: waiting on reviewer (requested by pat). Approve with approve_task, or send it back with request_changes.");
    expect(() => JSON.parse(worked)).toThrow();
  });

  it("leaves the link out with STAPLE_UI_URL=off, and refuses an unknown ticket", async () => {
    const client = await connect({ apps: true, uiUrl: "off" });
    const result = (await client.callTool({ name: "show_ticket", arguments: { ref: refs.worked } })) as CallToolResult;
    expect((result.structuredContent as { ticket: { url: unknown } }).ticket.url).toBeNull();
    expect(text(result)).not.toContain("Open in Staple");
    const missing = (await client.callTool({ name: "show_ticket", arguments: { ref: "NOPE-999" } })) as CallToolResult;
    expect(missing.isError).toBe(true);
    expect(text(missing)).toMatch(/^ERROR\(not_found\)/);
  });

  it("offers this machine's local and tailnet destinations, and carries no secret from any of them", async () => {
    const tailnet = "https://studio.example.ts.net/";
    updateConfig(process.env.STAPLE_HOME!, { port: 4998, tailnetUrl: tailnet });
    try {
      // A blank STAPLE_UI_URL is unset: the destinations come from config.json.
      const client = await connect({ apps: false, uiUrl: "" });
      for (const name of ["show_ticket", "show_progress"]) {
        const result = (await client.callTool({ name, arguments: { ref: refs.worked } })) as CallToolResult;
        const payload = (result.structuredContent as Record<string, { url: unknown; destinations: unknown }>)[name === "show_ticket" ? "ticket" : "progress"]!;
        expect(payload.url, name).toBeNull();
        expect(payload.destinations, name).toEqual({
          preferred: null,
          reason: "choose",
          options: [
            { id: "tailnet", url: `${tailnet}?ws=${slug}&issue=${refs.worked}`, loopback: false },
            { id: "local", url: `http://127.0.0.1:4998/?ws=${slug}&issue=${refs.worked}`, loopback: true },
          ],
        });
        expect(text(result), name).toContain(`Open in Staple, tailnet: ${tailnet}?ws=${slug}&issue=${refs.worked}`);
        expect(text(result), name).toContain(`Open in Staple, local (only on the computer running Staple): http://127.0.0.1:4998/?ws=${slug}&issue=${refs.worked}`);
      }
      updateConfig(process.env.STAPLE_HOME!, { openDestination: "tailnet" });
      const preferred = (await client.callTool({ name: "show_ticket", arguments: { ref: refs.worked } })) as CallToolResult;
      expect((preferred.structuredContent as { ticket: { url: unknown } }).ticket.url).toBe(`${tailnet}?ws=${slug}&issue=${refs.worked}`);

      // The override wins over both, and nothing secret in it reaches any part of the result.
      const override = await connect({ apps: true, uiUrl: "https://admin:hunter2@ui.example.test/s/?token=t0k&X-Amz-Signature=s1g&view=tasks#frag" });
      for (const name of ["show_ticket", "show_progress"]) {
        const result = (await override.callTool({ name, arguments: { ref: refs.worked } })) as CallToolResult;
        const whole = JSON.stringify(result);
        for (const secret of ["admin", "hunter2", "t0k", "Signature", "s1g", "frag", tailnet]) expect(whole, `${name}: ${secret}`).not.toContain(secret);
        expect(whole, name).toContain(`https://ui.example.test/s/?view=tasks&ws=${slug}&issue=${refs.worked}`);
      }
    } finally {
      updateConfig(process.env.STAPLE_HOME!, { port: 4400, tailnetUrl: "", openDestination: "ask" });
    }
  });
});

describe.skipIf(Boolean(reason))("the ticket card in a host", () => {
  async function card(ref: string, theme: "light" | "dark" = "light", width = WIDTH): Promise<RenderedView> {
    const client = await connect({ apps: true });
    return renderView(browser!, client, await loadView(client, "show_ticket", { ref }), { theme, width });
  }

  for (const theme of ["light", "dark"] as const) {
    it(`paints at ${WIDTH}px in the host's ${theme} theme`, async () => {
      const view = await card(refs.worked, theme);
      try {
        expectPainted(await measurePaint(view), theme, WIDTH);
        const article = view.frame.locator('[data-view="ticket"]');
        expect(await article.getAttribute("data-ticket")).toBe(refs.worked);
        // Details is folded; its line says what is in it, and opening it reads nothing.
        const details = view.frame.locator('details[data-key="details"]');
        expect(await details.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(false);
        expect(await details.locator("summary").innerText()).toContain("attempt #1 · fix/payment-retry");
        await details.locator("summary").click();
        const shown = await article.innerText();
        expect(shown).toContain("Retry failed card payments");
        expect(shown).toContain("In Progress");
        expect(shown).toContain("fix/payment-retry");
        expect(shown).toContain("9c41d07");
        expect(shown).toContain("#1 · pat · running");
        // Time spent and the estimate are figures, never a bar.
        expect(shown).toMatch(/Time spent\s+\d+s/);
        expect(shown).toMatch(/Estimate\s+3h/);
        expect(await view.frame.locator(".ticket-bar, [role=meter]").count()).toBe(0);
        expect((await view.record()).toolCalls).toEqual([]);
        expect(await view.frame.locator("[data-criterion]").count()).toBe(3);
        // No gate on this ticket, so no gate buttons.
        expect(await view.frame.locator('[data-action="approve"], [data-action="request-changes"]').count()).toBe(0);
      } finally {
        await view.context.close();
      }
    });
  }

  it("draws what voiding would take, voids for the person with the reason as they left it, and restores", async () => {
    updateConfig(process.env.STAPLE_HOME!, { humanName: "Mira Lane" });
    const s = store();
    s.setSetting("labs.retraction", true, "Mira Lane", { via: "cli" });
    const wrong = s.createIssue({ title: "Scaffolded twice", kind: "epic" });
    const child = s.createIssue({ title: "Same task again", parent: wrong.id });
    const client = await connect({ apps: true });
    const view = await renderView(browser!, client, await loadView(client, "void_issue", { ref: wrong.identifier, reason: "a copy of the checkout epic" }), { theme: "light", width: WIDTH });
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      const proposal = view.frame.locator('[data-void="proposed"]');
      expect(await proposal.innerText()).toContain(`${child.identifier} Same task again`);
      expect(store().getIssue(wrong.id).voided).toBeUndefined();
      const reasonField = view.frame.locator("[data-void-reason]");
      expect(await reasonField.inputValue()).toBe("a copy of the checkout epic");
      await reasonField.fill("");
      expect(await view.frame.locator('[data-action="void"]').isDisabled()).toBe(true);
      await reasonField.fill("scaffolded twice");
      await view.frame.locator('[data-action="void"]').click();
      await view.frame.locator('[data-void="voided"]').waitFor();
      expect(await view.frame.locator('[data-void="voided"]').innerText()).toMatch(/Voided by Mira Lane[\s\S]*scaffolded twice/);
      expect(await view.frame.locator("[data-action-note]").innerText()).toBe("Voided. Recorded as Mira Lane.");
      expect((await view.record()).toolCalls).toEqual(["void_from_view"]);
      expect(store().getIssue(child.id).voided).toMatchObject({ by: "Mira Lane", reason: "scaffolded twice", root: wrong.id });
      await view.frame.locator('[data-action="restore"]').click();
      await view.frame.locator('[data-void="voided"]').waitFor({ state: "detached" });
      expect(await view.frame.locator("[data-action-note]").innerText()).toBe("Restored. Recorded as Mira Lane.");
      expect(store().getIssue(child.id).voided).toBeUndefined();
    } finally {
      await view.context.close();
    }
    // From the card of a ticket voided with another: it names that one, and the answer is that one's
    // card, which keeps who restored it and what did not come back.
    const between = store().createIssue({ title: "Voided apart" });
    store().setBlockedBy(child.id, [between.id], "agent");
    store().voids().void(wrong.id, { reason: "twice" }, "Mira Lane", { person: { via: "cli" } });
    store().voids().void(between.id, { reason: "twice" }, "Mira Lane", { person: { via: "cli" } });
    const under = await renderView(browser!, client, await loadView(client, "show_ticket", { ref: child.identifier }), { theme: "light", width: WIDTH });
    try {
      expect(await under.frame.locator('[data-void="voided"]').innerText()).toMatch(new RegExp(`Voided by Mira Lane .* with ${wrong.identifier}`));
      await under.frame.locator('[data-action="restore"]').click();
      await under.frame.locator('[data-void="voided"]').waitFor({ state: "detached" });
      expect(await under.frame.locator("[data-action-note]").innerText()).toBe(
        `Restored. Recorded as Mira Lane. But ${child.identifier}'s dependency with ${between.identifier} comes back when ${between.identifier} is restored.`,
      );
      expect(store().getIssue(wrong.id).voided).toBeUndefined();
    } finally {
      await under.context.close();
    }
    // One somebody holds says why it cannot be voided, and offers no button.
    store().checkoutIssue(child.id, "pat");
    const held = await renderView(browser!, client, await loadView(client, "void_issue", { ref: wrong.identifier, reason: "a copy" }), { theme: "light", width: WIDTH });
    try {
      expect(await held.frame.locator('[data-void="refused"]').innerText()).toContain("is checked out by pat");
      expect(await held.frame.locator('[data-action="void"]').count()).toBe(0);
    } finally {
      await held.context.close();
      updateConfig(process.env.STAPLE_HOME!, { humanName: "" });
    }
  });

  it("Approve approves the gate under the gate's owner while no humanName is set, never the agent, and says it came from the card", async () => {
    updateConfig(process.env.STAPLE_HOME!, { humanName: "" });
    const view = await card(refs.approveGate);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      expect(await view.frame.locator('[data-gate="pending"]').innerText()).toContain("waiting on reviewer");
      await view.frame.locator('[data-action="approve"]').click();
      await view.frame.locator('[data-gate="approved"]').waitFor();
      expect(await view.frame.locator('[data-gate="approved"] .ticket-gate-line').innerText()).toBe("Gate approved by reviewer · from the card");
      expect(await view.frame.locator('[data-action="approve"]').count()).toBe(0);
      expect(await view.frame.locator("[data-action-note]").innerText()).toBe("Approved. Recorded as reviewer.");
      // The answer carries the card: one call, so one host prompt.
      expect((await view.record()).toolCalls).toEqual(["approve_gate_from_view"]);
      const now = store();
      try {
        expect(now.gate(refs.approveGate)).toMatchObject({ state: "approved", resolvedBy: "reviewer" });
        expect(now.listComments(refs.approveGate).at(-1)).toMatchObject({
          author: "reviewer",
          authorType: "user",
          body: "Approved by reviewer from the ticket card.",
        });
        expect(now.gateDecision(refs.approveGate)).toMatchObject({ state: "approved", by: "reviewer", via: "ticket_card" });
        const issueId = now.getIssue(refs.approveGate).id;
        const written = now.listEvents(0, 500).filter((event) => event.issueId === issueId && event.kind === "gate_approved");
        expect(written.map((event) => event.actor)).toEqual(["reviewer"]);
        expect(now.listEvents(0, 500).some((event) => event.actor === AGENT)).toBe(false);
      } finally {
        now.db.close();
      }
    } finally {
      await view.context.close();
    }
  });

  it("Request changes sends the note under the configured humanName, keeps the draft across a theme change, and shows the gate sent back", async () => {
    updateConfig(process.env.STAPLE_HOME!, { humanName: "Mira Lane" });
    const view = await card(refs.sendBackGate);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      await view.frame.locator('[data-action="request-changes"]').click();
      const field = view.frame.locator("[data-note-field]");
      await field.fill("Split the balance page out first.");
      // A host theme change re-renders the card; the open form and the draft survive it.
      await view.setTheme("dark");
      await expect.poll(() => view.frame.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");
      expect(await field.inputValue()).toBe("Split the balance page out first.");
      await view.frame.locator('[data-action="send-back"]').click();
      await view.frame.locator('[data-gate="changes_requested"]').waitFor();
      expect(await view.frame.locator('[data-gate="changes_requested"] .ticket-gate-line').innerText()).toBe(
        "Changes requested by Mira Lane · from the card",
      );
      expect((await view.record()).toolCalls).toEqual(["request_changes_from_view"]);
      const now = store();
      try {
        expect(now.gate(refs.sendBackGate)).toMatchObject({ state: "changes_requested", resolvedBy: "Mira Lane" });
        expect(now.listComments(refs.sendBackGate).at(-1)).toMatchObject({
          author: "Mira Lane",
          authorType: "user",
          body: "Split the balance page out first.\n\nSent back by Mira Lane from the ticket card.",
        });
        expect(now.gateDecision(refs.sendBackGate)).toMatchObject({ state: "changes_requested", by: "Mira Lane", via: "ticket_card" });
      } finally {
        now.db.close();
      }
    } finally {
      updateConfig(process.env.STAPLE_HOME!, { humanName: "" });
      await view.context.close();
    }
  });

  it("lists what was retracted when asked, and Restore brings a document back under the configured humanName", async () => {
    updateConfig(process.env.STAPLE_HOME!, { humanName: "Mira Lane" });
    const client = await connect({ apps: true });
    const view = await renderView(browser!, client, await loadView(client, "show_ticket", { ref: refs.retractedDocument, retracted: true }), { theme: "light", width: WIDTH });
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      const row = view.frame.locator('[data-retracted-document="notes"]');
      expect(await row.innerText()).toMatch(/^notes · Mira Lane · .*\s+The old template is gone\.\s+Restore$/);
      // Refresh keeps the list: it reads the card as it was asked for.
      await view.frame.locator('[data-action="refresh"]').click();
      await expect.poll(async () => (await view.record()).toolCalls).toEqual(["show_ticket"]);
      // The comment beside it comes back on its own, and the documents stay listed.
      await view.frame.getByText("Retracted comment").click();
      await view.frame.locator('[data-action="restore-comment"]').click();
      await view.frame.getByText("Comment restored. Recorded as Mira Lane.").waitFor();
      expect(await row.count()).toBe(1);
      await row.locator('[data-action="restore-document"]').click();
      await view.frame.getByText("Restored notes. Recorded as Mira Lane.").waitFor();
      expect(await view.frame.locator("[data-retracted-document]").count()).toBe(0);
      expect((await view.record()).toolCalls).toEqual(["show_ticket", "restore_comment", "restore_document"]);
      const now = store();
      try {
        expect(now.getDocument(refs.retractedDocument, "notes")).toMatchObject({ body: "Use the old template.", author: "Mira Lane" });
      } finally {
        now.db.close();
      }
    } finally {
      updateConfig(process.env.STAPLE_HOME!, { humanName: "" });
      await view.context.close();
    }
  });

  it("offers a retracted document's Restore only once its voided ticket is restored", async () => {
    updateConfig(process.env.STAPLE_HOME!, { humanName: "Mira Lane" });
    const client = await connect({ apps: true });
    const view = await renderView(browser!, client, await loadView(client, "show_ticket", { ref: refs.voidedDocument, retracted: true }), { theme: "light", width: WIDTH });
    try {
      const restore = view.frame.locator('[data-retracted-document="notes"] [data-action="restore-document"]');
      await view.frame.locator('[data-retracted-document="notes"]').waitFor();
      expect(await restore.count()).toBe(0);
      await view.frame.locator('[data-action="restore"]').click();
      await restore.click();
      await view.frame.getByText("Restored notes. Recorded as Mira Lane.").waitFor();
      expect((await view.record()).toolCalls).toEqual(["restore_from_view", "restore_document"]);
    } finally {
      updateConfig(process.env.STAPLE_HOME!, { humanName: "" });
      await view.context.close();
    }
  });

  it("hides the gate buttons when a write went through but its answer carried no card", async () => {
    const view = await card(refs.rereadFails);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      // A host that passes the answer on without its structured card.
      await view.page.evaluate(() => {
        const forward = window.hostCallTool;
        window.hostCallTool = async (params) => {
          const result = await forward(params);
          const structured = result.structuredContent as Record<string, unknown> | undefined;
          if (structured) delete structured.ticket;
          return result;
        };
      });
      await view.frame.locator('[data-action="approve"]').click();
      await view.frame.getByText("The card below predates it.", { exact: false }).waitFor();
      expect((await view.record()).toolCalls).toEqual(["approve_gate_from_view"]);
      expect(await view.frame.locator('[data-action="approve"], [data-action="request-changes"]').count()).toBe(0);
      const now = store();
      try {
        expect(now.gate(refs.rereadFails)).toMatchObject({ state: "approved" });
      } finally {
        now.db.close();
      }
    } finally {
      await view.context.close();
    }
  });

  it("Restore gives a retracted comment back as the person, and never shows its words before", async () => {
    updateConfig(process.env.STAPLE_HOME!, { humanName: "Mira Lane" });
    const view = await card(refs.retracted);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      await view.frame.getByText("Retracted comment").click();
      const row = view.frame.locator("[data-retracted] li");
      expect(await row.innerText()).toMatch(/pat's comment · .*Retracted by Mira Lane · .*: It holds the live prices/s);
      expect(await view.frame.locator("body").innerText()).not.toContain("safe to delete");
      expect((await view.record()).toolCalls).toEqual([]);
      await view.frame.locator('[data-action="restore-comment"]').click();
      await view.frame.getByText("Comment restored. Recorded as Mira Lane.").waitFor();
      expect(await view.frame.locator("[data-retracted]").count()).toBe(0);
      expect((await view.record()).toolCalls).toEqual(["restore_comment"]);
      const now = store();
      try {
        expect(now.listComments(refs.retracted).map((comment) => comment.body)).toEqual(["The cache is safe to delete."]);
      } finally {
        now.db.close();
      }
    } finally {
      updateConfig(process.env.STAPLE_HOME!, { humanName: "" });
      await view.context.close();
    }
  });

  it("Open in Staple asks the host to open the ticket's deep link", async () => {
    const view = await card(refs.worked);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      await view.frame.locator('[data-action="open"]').click();
      await expect.poll(async () => (await view.record()).links).toEqual([`${UI_BASE}?ws=${slug}&issue=${refs.worked}`]);
    } finally {
      await view.context.close();
    }
  });

  it("asks where to open when nobody chose, offering the destinations the text answer lists", async () => {
    const tailnet = "https://studio.example.ts.net/";
    updateConfig(process.env.STAPLE_HOME!, { port: 4998, tailnetUrl: tailnet });
    try {
      const client = await connect({ apps: true, uiUrl: "" });
      const view = await renderView(browser!, client, await loadView(client, "show_ticket", { ref: refs.worked }), { theme: "dark", width: WIDTH });
      try {
        expectPainted(await measurePaint(view), "dark", WIDTH);
        expect(await view.frame.locator('[data-action="open"]').count()).toBe(0);
        await view.frame.locator('[data-action="open-choose"]').click();
        const choices = view.frame.locator('[data-action="open-choice"]');
        expect(await choices.evaluateAll((els) => els.map((el) => el.getAttribute("data-destination")))).toEqual(["tailnet", "local"]);
        expect(await choices.nth(1).getAttribute("title")).toBe("Works only on the computer running Staple");
        await view.frame.locator('[data-action="open-remember"]').uncheck();
        await view.frame.locator('[data-action="open-choice"][data-destination="tailnet"]').click();
        await expect.poll(async () => (await view.record()).links).toEqual([`${tailnet}?ws=${slug}&issue=${refs.worked}`]);
      } finally {
        await view.context.close();
      }
    } finally {
      updateConfig(process.env.STAPLE_HOME!, { port: 4400, tailnetUrl: "", openDestination: "ask" });
    }
  });

  it("renders the card from a checkout_task result, calling nothing back", async () => {
    const client = await connect({ apps: true });
    const source = await loadView(client, "checkout_task", { ref: refs.free });
    expect(source.toolResult.isError).toBeFalsy();
    const view = await renderView(browser!, client, source, { theme: "light", width: WIDTH });
    try {
      await view.frame.locator('[data-view="ticket"]').waitFor();
      expectPainted(await measurePaint(view), "light", WIDTH);
      await view.frame.locator('details[data-key="details"] > summary').click();
      expect(await view.frame.locator("[data-attempt]").innerText()).toContain(`#1 · ${AGENT} · running`);
      await view.page.waitForTimeout(1_500);
      expect((await view.record()).toolCalls).toEqual([]);
    } finally {
      await view.context.close();
    }
  });
  it("puts the decision beside the criteria on a wide card and before them on a narrow one", async () => {
    for (const width of [360, 720]) {
      const view = await card(refs.pending, "light", width);
      try {
        expectPainted(await measurePaint(view), "light", width);
        const decide = (await view.frame.locator(".ticket-decide").boundingBox())!;
        const criteria = (await view.frame.locator('[aria-label="Acceptance criteria"]').boundingBox())!;
        expect(await view.frame.locator('.ticket-decide [data-gate="pending"] [data-action="approve"]').count()).toBe(1);
        if (width === 720) {
          // Side by side: the decision to the right, level with the criteria.
          expect(decide.x).toBeGreaterThan(criteria.x + criteria.width - 1);
          expect(Math.abs(decide.y - criteria.y)).toBeLessThan(24);
        } else {
          // Stacked: the decision first.
          expect(decide.y + decide.height).toBeLessThanOrEqual(criteria.y);
        }
      } finally {
        await view.context.close();
      }
    }
  });

  it("the snapshot time is Refresh: one show_ticket read on a click, and the card redraws from it", async () => {
    const view = await card(refs.worked);
    try {
      expectPainted(await measurePaint(view), "light", WIDTH);
      const snapshot = view.frame.locator('[data-action="refresh"]');
      const before = await snapshot.getAttribute("data-snapshot");
      expect(await snapshot.getAttribute("aria-label")).toMatch(/^Refresh\. Snapshot read at /);
      await view.page.waitForTimeout(1_100);
      expect((await view.record()).toolCalls).toEqual([]);
      await snapshot.click();
      await expect.poll(async () => view.frame.locator('[data-action="refresh"]').getAttribute("data-snapshot")).not.toBe(before);
      expect((await view.record()).toolCalls).toEqual(["show_ticket"]);
    } finally {
      await view.context.close();
    }
  });

  for (const width of [360, 720]) {
    for (const theme of ["light", "dark"] as const) {
      it(`reaches every control by keyboard at ${width}px in the ${theme} theme, with a visible focus ring, and reads nothing`, async () => {
        const view = await card(refs.pending, theme, width);
        try {
          expectPainted(await measurePaint(view), theme, width);
          const sweep = await keyboardSweep(view);
          expect(sweep.missed).toEqual([]);
          expect(sweep.unringed).toEqual([]);
          for (const action of ["refresh", "open", "approve", "request-changes"]) expect(sweep.reached.some((id) => id.endsWith(`:${action}`)), action).toBe(true);
          // The send-back form is reachable too, and Escape closes it back onto its button.
          await view.frame.locator('[data-action="request-changes"]').focus();
          await view.page.keyboard.press("Enter");
          await view.frame.locator("[data-note-field]").waitFor();
          expect(await view.frame.evaluate(() => document.activeElement?.hasAttribute("data-note-field"))).toBe(true);
          const field = await view.frame.locator("[data-note-field]").evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
          if (width === 360) expect(field).toBeGreaterThanOrEqual(16);
          await view.page.keyboard.press("Escape");
          await expect.poll(() => view.frame.evaluate(() => document.activeElement?.getAttribute("data-action"))).toBe("request-changes");
          expect((await view.record()).toolCalls).toEqual([]);
        } finally {
          await view.context.close();
        }
      });
    }
  }
});
