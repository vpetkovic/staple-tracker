/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE UNIFIED WORKFLOW'S NAVIGATION, in a real browser against the real server and the built app:
 * `?view=graph` becomes Tasks › Graph (`?view=tasks&lens=graph`), that address survives a reload
 * and Back, Features is offered on All workspaces, and the palette finds the old names. With the
 * experiment off the same addresses do exactly what they did before.
 *
 * The experiment is this computer's (`config.json` in the scratch STAPLE_HOME), read again on every
 * bootstrap, so each test sets it before it loads the page.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same
 * rule as ui-issue-link.test.ts; in CI it must run). Servers are in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-unified-nav");

let home: string;
let hub: UiHandle;
let single: UiHandle;
let browser: Browser;
/** Each workspace's database, by slug. */
const dbs: Record<string, string> = {};
const at = (ui: UiHandle) => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;

/** This computer's choice for the experiment, in the scratch config.json, written the way `staple labs` writes it. */
function setUnified(on: boolean): void {
  updateConfig(home, { labs: { unifiedWorkflow: on } });
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-unified-nav-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  let singleDb = "";
  for (const slug of ["acme", "globex"]) {
    const ws = initWorkspace({ global: true, slug });
    const epic = ws.store.createIssue({ title: `Checkout: one page (${slug})`, kind: "epic" });
    const task = ws.store.createIssue({ title: `Card form (${slug})`, parent: epic.identifier });
    ws.store.createIssue({ title: `Receipt email (${slug})`, parent: epic.identifier, blockedBy: [task.identifier] });
    ws.store.updateIssue(task.id, { status: "in_progress", assignee: "dev" });
    dbs[slug] = ws.dbPath;
    if (slug === "acme") singleDb = ws.dbPath;
    ws.store.db.close();
  }
  hub = startUiServer({ port: 0, hub: true });
  single = startUiServer({ port: 0, hub: false, db: singleDb });
  await Promise.all([once(hub.server, "listening"), once(single.server, "listening")]);
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  hub?.close();
  single?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

async function open(ui: UiHandle, path: string): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${at(ui)}${path}${path.includes("?") ? "&" : "?"}token=${ui.token}`);
  await page.locator("[data-nav-item]").first().waitFor({ timeout: 10_000 });
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  return { page, errors, close: () => context.close() };
}
const param = (p: Page, name: string) => new URL(p.url()).searchParams.get(name);
const current = (p: Page) => p.locator('[data-nav-rail] [aria-current="page"]').getAttribute("data-nav-item");


/**
 * Open the command palette and wait until its input has focus. The palette loads on demand, so
 * keys typed before its input mounts are lost, and an empty query lists the provider row first.
 */
async function openPalette(page: Page): Promise<void> {
  await page.locator("[data-top-search]").click();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.hasAttribute("cmdk-input") ?? false), { timeout: 10_000 })
    .toBe(true);
}

/** The rail's head, then a workspace ("" is All workspaces). */
async function chooseWorkspace(page: Page, slug: string): Promise<void> {
  await page.locator('[data-workspace-switcher="head"]').click();
  await page.locator(`[data-workspace-option="${slug}"]`).click();
  await expect.poll(() => param(page, "ws") ?? "").toBe(slug);
}

describe.skipIf(Boolean(reason))("the unified workflow's navigation", () => {
  it("rewrites ?view=graph to Tasks › Graph, keeps it on reload, and Back returns to it", async () => {
    setUnified(true);
    const { page, errors, close } = await open(single, "/?view=graph");
    await expect.poll(() => param(page, "view"), { timeout: 10_000 }).toBe("tasks");
    expect(param(page, "lens")).toBe("graph");
    expect(await current(page)).toBe("view:tree");
    expect(await page.locator('[data-top-bar-lens-slot] [data-lens="graph"][data-state="active"]').innerText()).toContain("Graph");
    await page.locator("[data-graph-mode]").first().waitFor();
    // Inbox and the three kinds of work, in order.
    const work = await page.locator('[data-nav-group="work"] [data-nav-item]').evaluateAll((rows) => rows.map((row) => row.getAttribute("data-nav-item")));
    expect(work).toEqual(["view:attention", "view:tree", "view:plan", "view:milestones"]);
    await page.reload();
    await page.locator('[data-top-bar-lens-slot] [data-lens="graph"][data-state="active"]').waitFor();
    expect(param(page, "lens")).toBe("graph");
    // Tasks from the rail is the list; Back is the graph again.
    await page.locator('[data-nav-item="view:tree"]').click();
    await expect.poll(() => param(page, "lens")).toBeNull();
    expect(await page.locator('[data-top-bar-lens-slot] [data-lens="graph"][data-state="active"]').count()).toBe(0);
    await page.goBack();
    await expect.poll(() => param(page, "lens")).toBe("graph");
    await page.locator('[data-top-bar-lens-slot] [data-lens="graph"][data-state="active"]').waitFor();
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("opens a Tasks › Graph link as one page: its layout, its open ticket and Back are kept", async () => {
    setUnified(true);
    const { page, errors, close } = await open(single, "/?ws=acme&view=inbox");
    const before = await page.evaluate(() => history.length);
    await page.goto(`${at(single)}/?ws=acme&view=tasks&lens=graph&graph=fh___&issue=ACM-2&token=${single.token}`);
    await page.locator('[data-top-bar-lens-slot] [data-lens="graph"][data-state="active"]').waitFor();
    await page.locator("[data-detail-overlay]").waitFor();
    await page.waitForTimeout(600);
    // The layout as given (the graph adds the open ticket to it, as it does on its own address).
    expect(param(page, "graph")).toMatch(/^fh___/);
    expect(param(page, "issue")).toBe("ACM-2");
    // One entry for the link, none for the correction to the graph.
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
    // Off, the same link is Tasks with the ticket open, as before.
    setUnified(false);
    await page.goto(`${at(single)}/?ws=acme&view=tasks&lens=graph&issue=ACM-2&token=${single.token}`);
    await page.locator("[data-detail-overlay]").waitFor();
    expect(await page.locator("[data-top-bar-lens]").count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("leaves every address as it was with the experiment off", async () => {
    setUnified(false);
    const graph = await open(single, "/?view=graph");
    await graph.page.locator("[data-graph-mode]").first().waitFor();
    expect(param(graph.page, "view")).toBe("graph");
    expect(param(graph.page, "lens")).toBeNull();
    expect(await current(graph.page)).toBe("view:graph");
    expect(await graph.page.locator("h1").innerText()).toBe("Graph");
    await graph.close();
    // An address the experiment wrote, opened with it off: Tasks, as before, and the parameter kept as any other is.
    const lens = await open(single, "/?view=tasks&lens=graph");
    await lens.page.waitForTimeout(400);
    expect(await lens.page.locator("h1").innerText()).toBe("Tasks");
    expect(await lens.page.locator("[data-top-bar-lens]").count()).toBe(0);
    expect(param(lens.page, "view")).toBe("tasks");
    expect(param(lens.page, "lens")).toBe("graph");
    expect(await lens.page.locator('[data-nav-item="view:plan"]').innerText()).toBe("Plan");
    await lens.close();
    // Off, the page never asks for the features in progress.
    const asked: string[] = [];
    const quiet = await open(single, "/?view=tasks");
    quiet.page.on("request", (request) => asked.push(request.url()));
    await quiet.page.reload();
    await quiet.page.locator("[data-nav-item]").first().waitFor();
    await quiet.page.waitForTimeout(800);
    expect(asked.some((url) => url.includes("/api/plan"))).toBe(false);
    expect(await quiet.page.locator('[data-nav-list="view:plan"]').count()).toBe(0);
    await quiet.close();
  }, 60_000);

  it("offers Features on All workspaces, lists the feature in progress, and finds old names in the palette", async () => {
    setUnified(true);
    const { page, errors, close } = await open(hub, "/?view=tasks");
    const features = page.locator('[data-nav-item="view:plan"]');
    expect(await features.innerText()).toBe("Features");
    await expect.poll(() => page.locator("[data-nav-feature]").count(), { timeout: 10_000 }).toBe(2);
    expect(await page.locator('[data-nav-list="view:plan"]').innerText()).toContain("Checkout");
    expect(await page.locator('[data-nav-list="view:tree"], [data-nav-action]').count()).toBe(0);
    await features.click();
    // Not a dead end: every workspace's features on one page, a section each, and no card asking to pick one.
    await page.locator("[data-plan-all]").waitFor();
    expect(param(page, "view")).toBe("plan");
    expect(await page.locator("h1").innerText()).toBe("Features");
    expect(await page.locator("[data-plan-choose]").count()).toBe(0);
    await expect.poll(() => page.locator("[data-plan-workspace-header]").count(), { timeout: 10_000 }).toBe(2);
    // "Features › Roadmap" asked here switches this page to it, still on All workspaces.
    await openPalette(page);
    await page.keyboard.type("features roadmap");
    await page.keyboard.press("Enter");
    await expect.poll(() => param(page, "plan-lens"), { timeout: 10_000 }).toBe("horizons");
    expect(param(page, "ws")).toBeNull();
    expect(param(page, "view")).toBe("plan");
    await page.locator('[data-plan-lens-on="horizons"]').waitFor();
    // Each workspace's plain epic is a feature on its Roadmap, under Not scheduled, which starts folded.
    expect(await page.locator("[data-plan-feature]").count()).toBe(0);
    await page.locator('[data-plan-workspace="globex"] [data-plan-sub-horizon="none"] [data-plan-sub-fold]').click();
    await expect.poll(() => page.locator('[data-plan-workspace="globex"] [data-plan-feature]').innerText(), { timeout: 10_000 }).toContain("Checkout: one page (globex)");
    expect(await page.locator('[data-plan-workspace="globex"] [data-plan-no-plan]').count()).toBe(1);
    await page.goto(`${at(hub)}/?view=tasks&token=${hub.token}`);
    await page.locator("[data-nav-item]").first().waitFor();
    // ⌘K: "horizons" finds Features › Roadmap and says what it was called.
    await openPalette(page);
    await page.keyboard.type("horizons");
    const first = page.locator("[data-palette-list] [cmdk-item]").first();
    await expect.poll(() => first.innerText(), { timeout: 10_000 }).toContain("Features › Roadmap");
    expect(await first.innerText()).toContain("was Horizons");
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  describe("Features opens uncovered", () => {
    const FEATURE = "Checkout: one page (acme)";
    const drawer = (page: Page) => page.locator("[data-detail-overlay]");
    const row = (page: Page, view: string) => page.locator(`[data-nav-item="view:${view}"]`).click();
    const feature = async (page: Page) => {
      await page.locator("[data-nav-feature]").first().click();
      await page.locator("[data-record-top-bar]").waitFor();
    };
    const uncovered = async (page: Page) => {
      await page.locator('[data-plan-view] >> visible=true').waitFor();
      // Past the frame the plan restores its own drawer in.
      await page.waitForTimeout(500);
      expect(await drawer(page).count()).toBe(0);
      expect(param(page, "issue")).toBeNull();
    };
    const from = async (path: string, steps: (page: Page) => Promise<void>) => {
      setUnified(true);
      const { page, errors, close } = await open(hub, path);
      await steps(page);
      await uncovered(page);
      expect(errors).toEqual([]);
      await close();
    };

    it("straight from a feature's page, by the rail", () => from("/?ws=acme&view=tasks", async (page) => { await feature(page); await row(page, "plan"); }), 30_000);

    it("straight from a feature's page, by its keys", () => from("/?ws=acme&view=tasks", async (page) => { await feature(page); await page.keyboard.press("g"); await page.keyboard.press("f"); }), 30_000);

    it("from a ticket's drawer on another page", () =>
      from("/?ws=acme&view=tasks", async (page) => {
        await page.locator('[data-testid="task-row"]').first().click();
        await drawer(page).waitFor();
        await page.keyboard.press("Control+k");
        await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("cmdk-input") ?? false), { timeout: 10_000 }).toBe(true);
        await page.keyboard.type("Go to Features");
        await page.keyboard.press("Enter");
        await expect.poll(() => param(page, "view")).toBe("plan");
      }), 30_000);

    it("after a feature's page was open over it, with another page between", () =>
      from("/?ws=acme&view=plan", async (page) => { await feature(page); await row(page, "tree"); await expect.poll(() => param(page, "view")).toBe("tasks"); await row(page, "plan"); }), 30_000);

    it("after a drawer on it was turned into a page, with another page between", () =>
      from("/?ws=acme&view=plan&plan-lens=horizons", async (page) => {
        await page.locator("[data-plan-view]").getByRole("button", { name: /Not scheduled/, expanded: false }).click();
        await page.locator("[data-plan-view]").getByText(FEATURE).first().click();
        await drawer(page).waitFor();
        await page.locator("[data-detail-open-page]").click();
        await page.locator("[data-record-top-bar]").waitFor();
        await row(page, "queue");
        await expect.poll(() => param(page, "view")).toBe("queue");
        await row(page, "plan");
      }), 30_000);
  });

  it("stays on Plan through a workspace switch and the experiment turned on and off", async () => {
    setUnified(false);
    const { page, errors, close } = await open(hub, "/?ws=acme&view=plan");
    const title = () => page.locator("[data-top-bar] h1").innerText();
    await page.locator('[data-plan-view="acme"]').waitFor();
    await chooseWorkspace(page, "");
    await page.locator("[data-plan-choose]").waitFor();
    expect(await title()).toBe("Plan");
    setUnified(true);
    await page.locator("[data-plan-all]").waitFor();
    expect(await title()).toBe("Features");
    setUnified(false);
    await page.locator("[data-plan-choose]").waitFor();
    await chooseWorkspace(page, "globex");
    await page.locator('[data-plan-view="globex"]').waitFor();
    expect(await title()).toBe("Plan");
    expect(param(page, "view")).toBe("plan");
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("stays in the workspace chosen first on a page opened with no address: the list closing is not Back", async () => {
    setUnified(true);
    const { page, close } = await open(hub, "/");
    await chooseWorkspace(page, "acme");
    await expect.poll(() => param(page, "ws")).toBe("acme");
    await page.waitForTimeout(300);
    expect(param(page, "ws")).toBe("acme");
    expect(await page.locator('[data-workspace-switcher="head"]').innerText()).toContain("acme");
    await close();
  }, 30_000);

  it("never shows one workspace's queue as the total of all of them while that is still being read", async () => {
    setUnified(false);
    const { store } = openWorkspace(dbs.acme!);
    const ref = store.createIssue({ title: "Queued in acme" }).identifier;
    store.queue().enqueue(ref, {}, "setup");
    try {
      const { page, close } = await open(hub, "/?ws=acme&view=tasks");
      const mark = page.locator("[data-nav-queue-ready]");
      await expect.poll(() => mark.textContent(), { timeout: 10_000 }).toBe("1 ready");
      let answer = () => {};
      const held = new Promise<void>((resolve) => { answer = resolve; });
      const asked = page.waitForRequest((request) => request.url().includes("/api/queues?summary=1"));
      await page.route("**/api/queues?summary=1*", async (route) => { await held; await route.continue(); });
      await chooseWorkspace(page, "");
      await asked;
      expect(await mark.count()).toBe(0);
      answer();
      await expect.poll(() => mark.textContent(), { timeout: 10_000 }).toBe("1 ready");
      await close();
    } finally {
      store.queue().dequeue(ref, {}, "setup");
      store.updateIssue(ref, { status: "cancelled" });
      store.db.close();
    }
  }, 30_000);

  it("keeps the focus in the rail when [ is pressed on a feature or its chevron: Features takes it", async () => {
    setUnified(true);
    const { page, close } = await open(hub, "/?ws=acme&view=tasks");
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-nav-item"));
    for (const hook of ["[data-nav-feature]", '[data-nav-list-toggle="view:plan"]']) {
      await page.locator(hook).first().focus();
      await page.keyboard.press("[");
      await page.locator('[data-nav-rail][data-rail-mode="narrow"]').waitFor();
      expect(await focused(), hook).toBe("view:plan");
      await page.keyboard.press("[");
      await page.locator('[data-nav-rail][data-rail-mode="full"]').waitFor();
    }
    await close();
  }, 30_000);

  it("takes a page's own address words off on the way to another page, and Analytics opens again where it was", async () => {
    setUnified(false);
    const { page, close } = await open(hub, "/?ws=acme&view=analytics&lens=return&workspace=globex");
    await expect.poll(() => param(page, "period")).not.toBeNull();
    await page.locator('[data-nav-item="view:queue"]').click();
    await expect.poll(() => new URL(page.url()).search).toBe("?ws=acme&view=queue");
    await page.locator('[data-nav-item="view:analytics"]').click();
    await expect.poll(() => param(page, "lens")).toBe("return");
    expect(param(page, "workspace")).toBe("globex");
    // The Graph lens the experiment wrote, once it is off: the Tasks row is the list, and says so.
    setUnified(true);
    await page.goto(`${at(hub)}/?ws=acme&view=tasks&lens=graph&token=${hub.token}`);
    await page.locator('[data-top-bar-lens-slot] [data-lens="graph"][data-state="active"]').waitFor();
    setUnified(false);
    await page.locator('[data-nav-item="view:graph"][aria-current="page"]').waitFor();
    await page.locator('[data-nav-item="view:tree"]').click();
    await expect.poll(() => param(page, "view")).toBe("tasks");
    expect(param(page, "lens")).toBeNull();
    await close();
  }, 60_000);

  it("chooses a run again when the workspace changes on Autopilot", async () => {
    setUnified(false);
    const start = (slug: string, title: string, actor: string) => {
      const { store } = openWorkspace(dbs[slug]!);
      const scope = store.createIssue({ title, kind: "epic" }).identifier;
      store.createIssue({ title: `${title}: a ticket`, parent: scope, status: "todo" });
      const { id } = store.runs().start({ actor, scope });
      const end = () => { store.runs().stop(id, "tester"); store.db.close(); };
      return { end };
    };
    start("acme", "An ended run", "early").end();
    const live = start("globex", "A live run", "late");
    try {
      const { page, close } = await open(hub, "/?ws=acme&view=autopilot");
      const title = page.locator("[data-run-title]");
      await expect.poll(() => title.innerText(), { timeout: 10_000 }).toContain("An ended run");
      await chooseWorkspace(page, "");
      await expect.poll(() => title.innerText(), { timeout: 5_000 }).toContain("A live run");
      await close();
    } finally {
      live.end();
    }
  }, 30_000);

  it("makes Features the phone's tab while a feature's page is open over another page", async () => {
    setUnified(true);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.goto(`${at(hub)}/?ws=acme&view=tasks&token=${hub.token}`);
    await page.locator('[data-view-tab="more"]').tap();
    await page.locator("[data-more-feature]").first().tap();
    await page.locator("[data-record-phone-header]").waitFor();
    await expect.poll(() => page.locator('[data-view-tab][aria-current="page"]').evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("data-view-tab")))).toEqual(["plan"]);
    await page.locator('[data-view-tab="more"]').tap();
    await page.locator("[data-more-view]").first().waitFor();
    expect(await page.locator('[data-more-view][aria-current="page"]').count()).toBe(0);
    await context.close();
  }, 30_000);

  it.each([
    ["a desk", { viewport: { width: 1280, height: 800 } }, '[data-nav-item="view:plan"]'],
    ["a phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, '[data-view-tab="plan"]'],
  ])("with it off, Plan on All workspaces lists them and asks for no plan; a choice opens that workspace's: %s", async (_name, options, plan) => {
    setUnified(false);
    const context = await browser.newContext(options);
    const page = await context.newPage();
    const asked: string[] = [];
    page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/plan") asked.push(request.url()); });
    await page.goto(`${at(hub)}/?view=tasks&token=${hub.token}`);
    await page.locator(plan).click();
    await page.locator("[data-plan-choose]").waitFor();
    expect(await page.locator("[data-plan-workspace]").evaluateAll((rows) => rows.map((row) => row.textContent))).toEqual(["Aacme", "Gglobex"]);
    // A poll later the page still stands there, and still asked for nothing.
    await page.waitForResponse((response) => response.url().includes("/api/poll"));
    expect(param(page, "view")).toBe("plan");
    expect(asked).toEqual([]);
    await page.locator('[data-plan-workspace="globex"]').click();
    await page.locator('[data-plan-view="globex"]').waitFor();
    expect(param(page, "ws")).toBe("globex");
    expect(param(page, "view")).toBe("plan");
    expect(asked.every((url) => new URL(url).searchParams.get("ws") === "globex")).toBe(true);
    await context.close();
  }, 30_000);
});
