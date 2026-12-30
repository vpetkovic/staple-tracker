/// <reference lib="dom" />
/**
 * Open in Staple on every card (queue, ticket, progress, In this thread), served by the
 * packaged `staple mcp` and rendered in the minimal MCP Apps host.
 *
 * One destination is a plain "Open ↗". Local and tailnet with one preferred is a split button,
 * "Open ↗" plus a caret, the destination written beside the caret only on a wide card. Local and
 * tailnet with nobody chosen asks, in the card; the pick opens that destination and, with
 * "Remember on this machine" ticked, is saved as this machine's openDestination through the
 * app-only set_open_destination_from_view (checked in config.json, not only on screen). A pick
 * holds for the card, so an item opened inside the In this thread card later opens on the same
 * destination: a ticket its detail, an idea its Plan panel, a linked pull request its owning
 * ticket, each the same link the standalone card carries. A declined open, or a host that opens
 * no links, leaves the token-free link as text to copy and never claims the page loaded. A
 * preferred tailnet with no address never sends the reader to loopback on its own.
 *
 * The browser half is skipped, saying why, when this machine has no Chromium for
 * playwright-core (and fails in CI instead). The protocol half always runs.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { configPath, readConfig, updateConfig } from "../src/config/file.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { MCP_APPS_EXTENSION, expectPainted, keyboardSweep, loadView, measurePaint, renderView, type RenderedView } from "./fixtures/mcp-apps-harness.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("mcp-views-open-in-staple", { requireUiBundle: false });

const AGENT = "open-test";
const SLUG = "relay";
const TAILNET = "https://studio.example.ts.net/";
const PORT = 4998;
const LOCAL = `http://127.0.0.1:${PORT}/`;

let home: string;
let dbPath: string;
let browser: Browser | undefined;
const clientPool = new Map<string, Promise<Client>>();
const clients: Client[] = [];

const refs = { ticket: "", idea: "", reviewed: "", pr: "https://github.com/team/relay/pull/84" };

function pr(id: number): ExternalItem {
  return {
    ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: String(id), kind: "pull_request" },
    key: `team/relay#${id}`,
    url: `https://github.com/team/relay/pull/${id}`,
    title: "Retry uploads with backoff",
    body: null,
    status: { id: "open", name: "open" },
    fetchedAt: new Date(Date.now() - 600_000).toISOString(),
    pullRequest: { headBranch: `feature/${id}`, headSha: "abc1234", checks: { state: "passing", failing: [], completedAt: null } },
  };
}

/** A server whose STAPLE_UI_URL is `uiUrl`; empty leaves it unset, so config.json decides. */
function connect(options: { apps: boolean; uiUrl?: string }): Promise<Client> {
  const uiUrl = options.uiUrl ?? "";
  const key = `${options.apps}:${uiUrl}`;
  const existing = clientPool.get(key);
  if (existing) return existing;
  const created = (async () => {
    const { STAPLE_DB: _db, STAPLE_WS: _ws, STAPLE_UI_URL: _ui, ...inherited } = process.env as Record<string, string>;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(testPackageDir(), "staple.mjs"), "mcp"],
      cwd: home,
      env: { ...inherited, STAPLE_DB: dbPath, STAPLE_AGENT: AGENT, STAPLE_UI_URL: uiUrl, NODE_NO_WARNINGS: "1" },
      stderr: "pipe",
    });
    const client = new Client({ name: "open-test-host", version: "0.0.0" }, { capabilities: options.apps ? { extensions: MCP_APPS_EXTENSION } : {} });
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

function destination(): string {
  return readConfig(process.env.STAPLE_HOME!).config.openDestination;
}

/** Both destinations configured, with `openDestination` as given. */
function configure(openDestination: "ask" | "local" | "tailnet", tailnetUrl = TAILNET): void {
  updateConfig(process.env.STAPLE_HOME!, { port: PORT, tailnetUrl, openDestination });
}

function workspaceFacts(): unknown {
  const { store } = resolveWorkspace({ db: dbPath });
  try {
    return {
      issues: store.db.prepare("SELECT id, updated_at FROM issues ORDER BY id").all(),
      events: store.db.prepare("SELECT COUNT(*) AS n FROM events").get(),
      meta: store.db.prepare("SELECT * FROM meta ORDER BY 1").all(),
      // The synced log: a machine preference never rides it to another device.
      outbox: store.db.prepare("SELECT COUNT(*) AS n FROM sync_outbox").get(),
    };
  } finally {
    store.db.close();
  }
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-open-"));
  process.env.STAPLE_HOME = join(home, ".staple");
  const ws = initWorkspace({ global: true, slug: SLUG });
  dbPath = ws.dbPath;
  const s = ws.store;
  const ticket = s.createIssue({ title: "Debounce the file watcher", estimatedSeconds: 3600 });
  s.checkoutIssue(ticket.identifier, "rio");
  refs.ticket = ticket.identifier;
  const idea = s.plan().capture({ title: "Selective sync per folder" }, "codex");
  s.plan().addQuestion(idea.id, "Keep excluded folders visible?", "codex");
  refs.idea = s.getIssue(idea.id).identifier;
  const reviewed = s.createIssue({ title: "Retry uploads with backoff", status: "in_review" });
  s.externalLinks().link(reviewed.id, pr(84), "codex");
  refs.reviewed = reviewed.identifier;
  s.db.close();
  configure("ask");
  if (!reason) browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all(clients.map((client) => client.close().catch(() => {})));
  if (home) rmSync(home, { recursive: true, force: true });
});

afterEach(() => configure("ask"));

describe("Open in Staple over MCP", () => {
  it("set_open_destination_from_view is app-only, takes no actor, and saves this machine's openDestination once", async () => {
    const client = await connect({ apps: true });
    const { tools } = await client.listTools();
    const tool = tools.find((candidate) => candidate.name === "set_open_destination_from_view")!;
    expect(tool._meta?.ui).toEqual({ visibility: ["app"] });
    // The destination, and the acknowledgement every tool takes; no actor: it is a machine setting.
    expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual(["destination", "acknowledgeRenumber"]);
    const before = workspaceFacts();
    const first = (await client.callTool({ name: "set_open_destination_from_view", arguments: { destination: "tailnet" } })) as CallToolResult;
    expect(first.isError, text(first)).toBeFalsy();
    expect(first.structuredContent).toEqual({ openDestination: "tailnet", previous: "ask", changed: true });
    expect(destination()).toBe("tailnet");
    const written = readFileSync(configPath(process.env.STAPLE_HOME!), "utf8");
    // The same pick again writes nothing and says so.
    const again = (await client.callTool({ name: "set_open_destination_from_view", arguments: { destination: "tailnet" } })) as CallToolResult;
    expect(again.structuredContent).toEqual({ openDestination: "tailnet", previous: "tailnet", changed: false });
    expect(readFileSync(configPath(process.env.STAPLE_HOME!), "utf8")).toBe(written);
    // Machine-local: nothing in the workspace moved.
    expect(workspaceFacts()).toEqual(before);
    // Every card now opens the tailnet without asking, and the text says the same.
    const ticket = (await client.callTool({ name: "show_ticket", arguments: { ref: refs.ticket } })) as CallToolResult;
    expect((ticket.structuredContent as { ticket: { url: string } }).ticket.url).toBe(`${TAILNET}?ws=${SLUG}&issue=${refs.ticket}`);
  });

  it("refuses a tailnet with no address, and any pick while STAPLE_UI_URL decides, changing nothing", async () => {
    configure("ask", "");
    const client = await connect({ apps: true });
    const refused = (await client.callTool({ name: "set_open_destination_from_view", arguments: { destination: "tailnet" } })) as CallToolResult;
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("No tailnet address is set on this machine");
    expect(destination()).toBe("ask");
    const overridden = await connect({ apps: true, uiUrl: "https://staple.example.com/" });
    configure("ask");
    const locked = (await overridden.callTool({ name: "set_open_destination_from_view", arguments: { destination: "local" } })) as CallToolResult;
    expect(locked.isError).toBe(true);
    expect(text(locked)).toContain("STAPLE_UI_URL decides where Open in Staple goes");
    expect(destination()).toBe("ask");
  });

  it("show_queue carries the queue page on every destination, and its text lists each", async () => {
    const client = await connect({ apps: false });
    const result = (await client.callTool({ name: "show_queue", arguments: {} })) as CallToolResult;
    const queue = (result.structuredContent as { queue: { url: string | null; destinations: unknown } }).queue;
    expect(queue.url).toBeNull();
    expect(queue.destinations).toEqual({
      preferred: null,
      reason: "choose",
      options: [
        { id: "tailnet", url: `${TAILNET}?ws=${SLUG}&view=queue`, loopback: false },
        { id: "local", url: `${LOCAL}?ws=${SLUG}&view=queue`, loopback: true },
      ],
    });
    expect(text(result)).toContain(`Open in Staple, tailnet: ${TAILNET}?ws=${SLUG}&view=queue`);
    expect(text(result)).toContain(`Open in Staple, local (only on the computer running Staple): ${LOCAL}?ws=${SLUG}&view=queue`);
  });
});

describe.skipIf(Boolean(reason))("Open in Staple in an MCP Apps host", () => {
  const rendered: RenderedView[] = [];
  afterEach(async () => {
    await Promise.all(rendered.splice(0).map((view) => view.context.close()));
  });

  async function show(
    tool: string,
    input: Record<string, unknown>,
    options: { theme?: "light" | "dark"; width?: number; uiUrl?: string; serverTools?: boolean; openLinks?: boolean } = {},
  ): Promise<RenderedView> {
    const client = await connect({ apps: true, uiUrl: options.uiUrl });
    const view = await renderView(browser!, client, await loadView(client, tool, input), {
      theme: options.theme ?? "light",
      width: options.width ?? 360,
      serverTools: options.serverTools,
      openLinks: options.openLinks,
    });
    rendered.push(view);
    expectPainted(await measurePaint(view), options.theme ?? "light", options.width ?? 360);
    return view;
  }

  const ticketLink = (base: string, ref = refs.ticket) => `${base}?ws=${SLUG}&issue=${ref}`;

  it("asks where when both are configured and nobody chose, opens the pick and remembers it on this machine", async () => {
    const view = await show("show_ticket", { ref: refs.ticket });
    const f = view.frame;
    expect(await f.locator('[data-action="open"]').count()).toBe(0);
    const choose = f.locator('[data-action="open-choose"]');
    expect((await choose.innerText()).trim()).toBe("Open");
    expect(await choose.getAttribute("aria-expanded")).toBe("false");
    await choose.click();
    const chooser = f.locator("[data-open-chooser]");
    await chooser.waitFor();
    expect(await choose.getAttribute("aria-expanded")).toBe("true");
    expect(await f.locator('[data-action="open-choice"]').evaluateAll((els) => els.map((el) => el.getAttribute("data-destination")))).toEqual(["tailnet", "local"]);
    expect(await chooser.innerText()).toContain("Tailnet works from any device on your tailnet. Local works only on the computer running Staple.");
    expect(await f.locator('[data-action="open-remember"]').isChecked()).toBe(true);
    expectPainted(await measurePaint(view), "light", 360);
    // Nothing was asked of the host yet.
    expect((await view.record()).toolCalls).toEqual([]);

    await f.locator('[data-action="open-choice"][data-destination="tailnet"]').click();
    await expect.poll(async () => (await view.record()).links).toEqual([ticketLink(TAILNET)]);
    await expect.poll(() => destination()).toBe("tailnet");
    expect((await view.record()).toolCalls).toEqual(["set_open_destination_from_view"]);
    const note = f.locator("[data-open-note]");
    await expect.poll(() => f.locator("[data-remember-note]").count()).toBe(1);
    expect(await f.locator("[data-remember-note]").innerText()).toContain("Remembered on this machine: Open in Staple goes on the tailnet without asking.");
    expect(await f.locator("[data-remember-note]").getAttribute("data-tone")).toBe("ok");
    expect(await note.innerText()).toContain(`Asked the host to open ${refs.ticket} on the tailnet, studio.example.ts.net.`);
    expect(await note.innerText()).not.toMatch(/\bloaded\b|\bopened in\b/i);

    // Now a split button: Open uses the tailnet; at 360 the destination is not written on it.
    expect(await f.locator("[data-open-chooser]").count()).toBe(0);
    const main = f.locator('[data-action="open"]');
    expect(await main.getAttribute("data-destination")).toBe("tailnet");
    expect((await main.innerText()).trim()).toBe("Open");
    expect((await f.locator('[data-action="open-choose"]').innerText()).trim()).toBe("");
    expect(await main.getAttribute("title")).toBe(`Opens ${refs.ticket} at studio.example.ts.net`);
    await main.click();
    await expect.poll(async () => (await view.record()).links).toEqual([ticketLink(TAILNET), ticketLink(TAILNET)]);
    // The same destination is not saved twice.
    expect((await view.record()).toolCalls).toEqual(["set_open_destination_from_view"]);
  });

  for (const theme of ["light", "dark"] as const) {
    it(`keeps a saved destination behind the caret, switches without saving when unticked, and Escape closes the chooser (720, ${theme})`, async () => {
      configure("tailnet");
      const view = await show("show_ticket", { ref: refs.ticket }, { theme, width: 720 });
      const f = view.frame;
      const main = f.locator('[data-action="open"]');
      const caret = f.locator('[data-action="open-choose"]');
      expect((await main.innerText()).replace(/\s+/g, " ").trim()).toBe("Open in Staple");
      expect((await caret.innerText()).trim()).toBe("tailnet");
      expect(await caret.getAttribute("aria-label")).toBe("Destination: tailnet. Change");
      await caret.click();
      await f.locator("[data-open-chooser]").waitFor();
      expect(await f.locator('[data-destination="tailnet"][data-action="open-choice"]').getAttribute("aria-current")).toBe("true");
      await view.page.keyboard.press("Escape");
      await expect.poll(() => f.locator("[data-open-chooser]").count()).toBe(0);
      expect(await f.evaluate(() => document.activeElement?.getAttribute("data-action"))).toBe("open-choose");
      // Escape on the caret itself closes it too.
      await view.page.keyboard.press("Enter");
      await f.locator("[data-open-chooser]").waitFor();
      await f.locator('[data-action="open-choose"]').focus();
      await view.page.keyboard.press("Escape");
      await expect.poll(() => f.locator("[data-open-chooser]").count()).toBe(0);

      await caret.click();
      await f.locator('[data-action="open-remember"]').uncheck();
      await f.locator('[data-action="open-choice"][data-destination="local"]').click();
      await expect.poll(async () => (await view.record()).links).toEqual([ticketLink(LOCAL)]);
      expect(await f.locator("[data-open-note]").innerText()).toContain(`Asked the host to open ${refs.ticket} locally, 127.0.0.1:${PORT}, which works only on the computer running Staple.`);
      expect((await view.record()).toolCalls).toEqual([]);
      expect(destination()).toBe("tailnet");
      expect(await f.locator('[data-action="open"]').getAttribute("data-destination")).toBe("local");
      expect((await f.locator('[data-action="open-choose"]').innerText()).trim()).toBe("local");
    });
  }

  it("never claims a declined open loaded, and a host without links gets the link as text to copy", async () => {
    configure("tailnet");
    const declined = await show("show_ticket", { ref: refs.ticket });
    await declined.page.evaluate(() => {
      (window as unknown as { hostOpenLinkRefused: boolean }).hostOpenLinkRefused = true;
    });
    await declined.frame.locator('[data-action="open"]').click();
    const note = declined.frame.locator("[data-open-note]");
    await note.waitFor();
    expect(await note.getAttribute("data-tone")).toBe("error");
    expect(await note.innerText()).toContain("The host did not open the link. Nothing loaded. Copy it instead:");
    expect(await declined.frame.locator("[data-copy-link]").innerText()).toBe(ticketLink(TAILNET));
    expectPainted(await measurePaint(declined), "light", 360);

    const linkless = await show("show_progress", { ref: refs.ticket }, { openLinks: false, theme: "dark" });
    await linkless.frame.locator('[data-action="open"]').click();
    await linkless.frame.locator("[data-open-note]").waitFor();
    expect(await linkless.frame.locator("[data-open-note]").innerText()).toContain("This host does not open links. Nothing was opened. Copy it instead:");
    expect(await linkless.frame.locator("[data-copy-link]").innerText()).toBe(ticketLink(TAILNET));
    expect((await linkless.record()).links).toEqual([]);
  });

  it("a preferred tailnet with no address never opens loopback on its own; an off link draws nothing", async () => {
    configure("tailnet", "");
    const view = await show("show_ticket", { ref: refs.ticket });
    const f = view.frame;
    expect(await f.locator('[data-action="open"]').count()).toBe(0);
    await f.locator('[data-action="open-choose"]').click();
    const chooser = f.locator("[data-open-chooser]");
    await chooser.waitFor();
    expect(await f.locator('[data-action="open-choice"]').evaluateAll((els) => els.map((el) => el.getAttribute("data-destination")))).toEqual(["local"]);
    expect(await f.locator("[data-unconfigured]").innerText()).toContain("no tailnet address is set");
    expect(await f.locator('[data-action="open-remember"]').count()).toBe(0);
    expect((await view.record()).links).toEqual([]);

    for (const tool of ["show_ticket", "show_queue", "show_progress"]) {
      const off = await show(tool, tool === "show_queue" ? {} : { ref: refs.ticket }, { uiUrl: "off" });
      expect(await off.frame.locator('[data-action^="open"]').count(), tool).toBe(0);
    }
  });

  it("the queue and progress cards draw the same control, and their picks open their own pages", async () => {
    const queue = await show("show_queue", {}, { width: 720 });
    await queue.frame.locator('[data-action="open-choose"]').click();
    await queue.frame.locator('[data-action="open-remember"]').uncheck();
    await queue.frame.locator('[data-action="open-choice"][data-destination="local"]').click();
    await expect.poll(async () => (await queue.record()).links).toEqual([`${LOCAL}?ws=${SLUG}&view=queue`]);
    expect(await queue.frame.locator("[data-open-note]").innerText()).toContain("Asked the host to open the queue locally");

    const progress = await show("show_progress", { ref: refs.ticket }, { theme: "dark" });
    await progress.frame.locator('[data-action="open-choose"]').click();
    await progress.frame.locator('[data-action="open-remember"]').uncheck();
    await progress.frame.locator('[data-action="open-choice"][data-destination="tailnet"]').click();
    await expect.poll(async () => (await progress.record()).links).toEqual([ticketLink(TAILNET)]);
    expect((await queue.record()).toolCalls.concat((await progress.record()).toolCalls)).toEqual([]);
  });

  it("saves nothing when the host declines the open, and a refused save says so in plain words", async () => {
    const declined = await show("show_ticket", { ref: refs.ticket });
    await declined.page.evaluate(() => {
      (window as unknown as { hostOpenLinkRefused: boolean }).hostOpenLinkRefused = true;
    });
    await declined.frame.locator('[data-action="open-choose"]').click();
    await declined.frame.locator('[data-action="open-choice"][data-destination="tailnet"]').click();
    await declined.frame.locator("[data-copy-link]").waitFor();
    expect((await declined.record()).toolCalls).toEqual([]);
    expect(destination()).toBe("ask");
    expect(await declined.frame.locator("[data-remember-note]").count()).toBe(0);

    // The tailnet address goes away after the card was drawn: the save is refused, and the card says why.
    const view = await show("show_ticket", { ref: refs.ticket }, { theme: "dark" });
    configure("ask", "");
    await view.frame.locator('[data-action="open-choose"]').click();
    await view.frame.locator('[data-action="open-choice"][data-destination="tailnet"]').click();
    const remembered = view.frame.locator("[data-remember-note]");
    await remembered.waitFor();
    expect(await remembered.getAttribute("data-tone")).toBe("error");
    expect(await remembered.innerText()).toBe("Not remembered: No tailnet address is set on this machine (staple config set tailnetUrl <url>), so Open in Staple cannot go there.");
    expect(destination()).toBe("ask");
  });

  for (const theme of ["light", "dark"] as const) {
    it(`keeps every card's header on one row at 360px with the split button (${theme})`, async () => {
      configure("tailnet");
      const setup = await connect({ apps: false });
      await setup.callTool({ name: "follow_items", arguments: { thread: { binding: `conv-row-${theme}` }, refs: [refs.ticket] } });
      for (const [tool, input] of [
        ["show_thread", { thread: { binding: `conv-row-${theme}` } }],
        ["show_queue", {}],
        ["show_ticket", { ref: refs.ticket }],
        ["show_progress", { ref: refs.ticket }],
      ] as const) {
        const view = await show(tool, input, { theme });
        // As drawn, and in the wider DejaVu Sans a Linux host without other fonts falls back to.
        for (const font of ["", "DejaVu Sans"]) {
          const rows = await view.frame.evaluate((family) => {
            if (family) document.head.append(Object.assign(document.createElement("style"), { textContent: `* { font-family: "${family}" !important; }` }));
            const bar = document.querySelector(".card-bar")!;
            const tops = [...bar.querySelectorAll(".card-name, .view-ref, [data-action]")].map((element) => Math.round(element.getBoundingClientRect().top));
            return { spread: Math.max(...tops) - Math.min(...tops), height: Math.round(bar.getBoundingClientRect().height) };
          }, font);
          expect(rows.spread, `${tool} ${font}`).toBeLessThanOrEqual(6);
          expect(rows.height, `${tool} ${font}`).toBeLessThan(40);
        }
        expect(await view.frame.locator("[data-open-split]").count(), tool).toBe(1);
      }
    });
  }

  it("an idea opens its Plan panel from the standalone card and the thread card alike", async () => {
    const client = await connect({ apps: false });
    const answer = (await client.callTool({ name: "show_ticket", arguments: { ref: refs.idea } })) as CallToolResult;
    const ticket = (answer.structuredContent as { ticket: { destinations: { options: Array<{ id: string; url: string }> } } }).ticket;
    const plan = (base: string) => `${base}?ws=${SLUG}&issue=${refs.idea}&view=plan`;
    expect(ticket.destinations.options.map((option) => option.url)).toEqual([plan(TAILNET), plan(LOCAL)]);
    expect(text(answer)).toContain(`Open in Staple, tailnet: ${plan(TAILNET)}`);
    // A ticket still opens its detail.
    const work = (await client.callTool({ name: "show_progress", arguments: { ref: refs.ticket } })) as CallToolResult;
    expect((work.structuredContent as { progress: { destinations: { options: Array<{ url: string }> } } }).progress.destinations.options[0]!.url).toBe(ticketLink(TAILNET));
    await client.callTool({ name: "follow_items", arguments: { thread: { binding: "conv-idea" }, refs: [refs.idea] } });
    const thread = (await client.callTool({ name: "show_thread", arguments: { thread: { binding: "conv-idea" } } })) as CallToolResult;
    expect(text(thread)).toContain("An item opens at the same address with &issue=<REF> (an idea's Plan panel adds &view=plan; a pull request opens the ticket it is linked on).");

    const view = await show("show_thread", { thread: { binding: "conv-idea" } });
    await view.frame.locator('[data-action="inspect"]', { hasText: refs.idea }).click();
    await view.frame.locator('[data-action="open-choose"]').click();
    await view.frame.locator('[data-action="open-remember"]').uncheck();
    await view.frame.locator('[data-action="open-choice"][data-destination="tailnet"]').click();
    await expect.poll(async () => (await view.record()).links).toEqual([plan(TAILNET)]);
    // Back and in again: the note about the last open does not come back.
    await view.frame.locator('[data-action="back"]').click();
    await view.frame.locator('[data-action="inspect"]', { hasText: refs.idea }).click();
    await view.frame.locator('[data-action="back"]').waitFor();
    expect(await view.frame.locator("[data-open-note]").count()).toBe(0);
  });

  it("the thread card opens each item's exact target on the picked destination, and a switch inside a detail holds on Back", async () => {
    const setup = await connect({ apps: false });
    const followed = (await setup.callTool({ name: "follow_items", arguments: { thread: { binding: "conv-open" }, refs: [refs.ticket, refs.idea, refs.pr] } })) as CallToolResult;
    expect(followed.isError, text(followed)).toBeFalsy();
    const standalone = (await setup.callTool({ name: "show_ticket", arguments: { ref: refs.ticket } })) as CallToolResult;
    const options = (standalone.structuredContent as { ticket: { destinations: { options: Array<{ id: string; url: string }> } } }).ticket.destinations.options;
    const cardLink = (id: string) => options.find((option) => option.id === id)!.url;

    const view = await show("show_thread", { thread: { binding: "conv-open" } });
    const f = view.frame;
    // At 360 the header holds the title, the snapshot time and Open with its caret on one row.
    const tops = await f.evaluate(() =>
      [".card-name", '[data-action="refresh"]', '[data-action="open-choose"]'].map((selector) => Math.round(document.querySelector(selector)!.getBoundingClientRect().top)),
    );
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(6);

    await f.locator('[data-action="open-choose"]').click();
    await f.locator('[data-action="open-remember"]').uncheck();
    await f.locator('[data-action="open-choice"][data-destination="tailnet"]').click();
    await expect.poll(async () => (await view.record()).links).toEqual([`${TAILNET}?ws=${SLUG}`]);

    const inspect = (name: string) => f.locator('[data-action="inspect"]', { hasText: name }).first();
    const opened = async (): Promise<string> => {
      const before = (await view.record()).links.length;
      await f.locator('[data-action="open"]').click();
      await expect.poll(async () => (await view.record()).links.length).toBe(before + 1);
      return (await view.record()).links.at(-1)!;
    };

    // The ticket: its detail, on the tailnet picked on the list, the standalone card's link.
    await inspect(refs.ticket).click();
    await f.locator('[data-action="back"]').waitFor();
    expect(await f.locator('[data-action="open"]').getAttribute("data-destination")).toBe("tailnet");
    expect(await opened()).toBe(cardLink("tailnet"));
    // Switched inside the detail: the same ticket, locally.
    await f.locator('[data-action="open-choose"]').click();
    await f.locator('[data-action="open-choice"][data-destination="local"]').click();
    await expect.poll(async () => (await view.record()).links.at(-1)).toBe(cardLink("local"));
    await f.locator('[data-action="back"]').click();
    expect(await f.locator('[data-action="open"]').getAttribute("data-destination")).toBe("local");

    // The idea: its Plan panel.
    await inspect(refs.idea).click();
    await f.locator('[data-action="back"]').waitFor();
    const idea = new URL(await opened());
    expect([idea.origin + idea.pathname, idea.searchParams.get("ws"), idea.searchParams.get("view"), idea.searchParams.get("issue")]).toEqual([LOCAL, SLUG, "plan", refs.idea]);
    await f.locator('[data-action="back"]').click();

    // The pull request: Open in Staple opens the ticket it is linked on; the review itself opens apart.
    await inspect("PR #84").click();
    await f.locator('[data-action="back"]').waitFor();
    expect(await opened()).toBe(ticketLink(LOCAL, refs.reviewed));
    await f.locator('[data-action="open-pr"]').click();
    await expect.poll(async () => (await view.record()).links.at(-1)).toBe(refs.pr);
    // No pick was saved: Remember was unticked.
    expect((await view.record()).toolCalls.filter((name) => name === "set_open_destination_from_view")).toEqual([]);
    expect(destination()).toBe("ask");
  });

  for (const width of [360, 720]) {
    for (const theme of ["light", "dark"] as const) {
      it(`Tab reaches the split button, the caret and every choice at ${width}px in ${theme}`, async () => {
        configure("tailnet");
        const view = await show("show_ticket", { ref: refs.ticket }, { theme, width });
        await view.frame.locator('[data-action="open-choose"]').click();
        await view.frame.locator("[data-open-chooser]").waitFor();
        const sweep = await keyboardSweep(view);
        const reached = sweep.reached.map((id) => id.replace(/^\d+:/, ""));
        for (const action of ["open", "open-choose", "open-choice", "open-remember"]) expect(reached, action).toContain(action);
        expect(sweep.missed).toEqual([]);
        expect(sweep.unringed).toEqual([]);
        expect((await view.record()).toolCalls).toEqual([]);
      });
    }
  }
});
