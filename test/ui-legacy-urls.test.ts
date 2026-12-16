/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * OLD ADDRESSES, in a real browser against the real server and the built app. A bookmark, a link
 * pasted into a chat or a saved tab from before the unified workflow keeps landing where it meant
 * to: `?view=graph` (with its layout, its open ticket and its filters) is Tasks › Graph, the
 * internal and older view words still land, Plan's address is Features, the Horizons lens is
 * Features › Roadmap, a project's address still narrows Tasks although Projects left the rail,
 * and a milestone's focus still lands. With the experiment off, every one of them does what it
 * did before.
 *
 * The experiment is this computer's (`config.json` in the scratch STAPLE_HOME), read again on
 * every bootstrap, so each test sets it before it loads the page.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the
 * same rule as ui-unified-nav.test.ts; in CI it must run). Servers are in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-legacy-urls");

let home: string;
let hub: UiHandle;
let single: UiHandle;
let browser: Browser;
const refs: Record<string, string> = {};
const at = (ui: UiHandle) => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;

function setUnified(on: boolean): void {
  updateConfig(home, { labs: { unifiedWorkflow: on } });
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-legacy-urls-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  let singleDb = "";
  for (const slug of ["acme", "globex"]) {
    const ws = initWorkspace({ global: true, slug });
    const store = ws.store;
    const epic = store.createIssue({ title: `Checkout: one page (${slug})`, kind: "epic" });
    const task = store.createIssue({ title: `Card form (${slug})`, parent: epic.identifier });
    store.createIssue({ title: `Receipt email (${slug})`, parent: epic.identifier, blockedBy: [task.identifier] });
    store.updateIssue(task.id, { status: "in_progress", assignee: "dev" });
    if (slug === "acme") {
      refs.task = task.identifier;
      const project = store.projects().create({ name: "Docs site" }, "setup");
      refs.project = project.id;
      refs.projectTask = store.createIssue({ title: "Write the install page", project: project.id }).identifier;
      const milestone = store.milestones().create({ title: "Beta launch", targetDate: "2030-01-09" }, "vp");
      const milestoneId = (milestone as { milestone: { id: string } }).milestone.id;
      store.milestones().addMember(milestoneId, epic.identifier, {}, "vp");
      refs.milestone = store.getIssue(milestoneId).identifier;
      const horizon = store.plan().view().horizons[0];
      if (!horizon) throw new Error("the plan has no default horizon");
      refs.horizon = horizon.identifier;
      // A dated horizon: the Milestones page listed those as sections before the unified workflow.
      store.plan().updateHorizon(horizon.id, { date: "2030-02-01" }, "vp", { person: { via: "plan_view" } });
      store.plan().capture({ title: "Gift cards", maturity: "exploring", horizon: horizon.id }, "vp", { person: { via: "plan_view" } });
      // ...with work on it.
      store.milestones().addMember(horizon.id, store.createIssue({ title: "Gift card balance" }).identifier, {}, "vp");
      singleDb = ws.dbPath;
    }
    store.db.close();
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
const params = (p: Page, name: string) => new URL(p.url()).searchParams.getAll(name);
const current = (p: Page) => p.locator('[data-nav-rail] [aria-current="page"]').getAttribute("data-nav-item");
const graphLens = '[data-top-bar-lens-slot] [data-lens="graph"][data-state="active"]';

describe.skipIf(Boolean(reason))("old addresses with the unified workflow on", () => {
  it("opens an old Graph link with its layout, its open ticket and its filters as Tasks › Graph", async () => {
    setUnified(true);
    const { page, errors, close } = await open(single, `/?ws=acme&view=graph&graph=fh___&status=in_progress&issue=${refs.task}`);
    await expect.poll(() => param(page, "view"), { timeout: 10_000 }).toBe("tasks");
    expect(param(page, "lens")).toBe("graph");
    await page.locator(graphLens).waitFor();
    await page.locator("[data-detail-overlay]").waitFor();
    expect(param(page, "issue")).toBe(refs.task);
    expect(param(page, "graph")).toMatch(/^fh___/);
    expect(params(page, "status")).toEqual(["in_progress"]);
    expect(await current(page)).toBe("view:tree");
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("opens an old Graph link on All workspaces as Tasks › Graph on All workspaces", async () => {
    setUnified(true);
    const { page, errors, close } = await open(hub, "/?view=graph");
    await expect.poll(() => param(page, "view"), { timeout: 10_000 }).toBe("tasks");
    expect(param(page, "lens")).toBe("graph");
    expect(param(page, "ws")).toBeNull();
    await page.locator(graphLens).waitFor();
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("lands the internal and older view words on their pages: tree is Tasks, attention is the Inbox", async () => {
    setUnified(true);
    const tree = await open(single, "/?view=tree");
    await expect.poll(() => param(tree.page, "view"), { timeout: 10_000 }).toBe("tasks");
    expect(await current(tree.page)).toBe("view:tree");
    expect(await tree.page.locator("h1").innerText()).toBe("Tasks");
    expect(tree.errors).toEqual([]);
    await tree.close();
    const inbox = await open(single, "/?view=attention");
    await expect.poll(() => param(inbox.page, "view"), { timeout: 10_000 }).toBe("inbox");
    expect(await current(inbox.page)).toBe("view:attention");
    expect(inbox.errors).toEqual([]);
    await inbox.close();
  }, 60_000);

  it("opens Plan's address as Features, and the Horizons lens as Features › Roadmap", async () => {
    setUnified(true);
    const plan = await open(single, "/?ws=acme&view=plan");
    expect(param(plan.page, "view")).toBe("plan");
    expect(await plan.page.locator("h1").innerText()).toBe("Features");
    expect(await current(plan.page)).toBe("view:plan");
    expect(plan.errors).toEqual([]);
    await plan.close();
    const roadmap = await open(single, "/?ws=acme&view=plan&plan-lens=horizons");
    await roadmap.page.locator('[data-top-bar-lens-slot] [data-lens="horizons"][data-state="active"]').waitFor({ timeout: 10_000 });
    expect(param(roadmap.page, "plan-lens")).toBe("horizons");
    expect(await roadmap.page.locator('[data-top-bar-lens-slot] [data-lens="horizons"]').innerText()).toBe("Roadmap");
    expect(roadmap.errors).toEqual([]);
    await roadmap.close();
  }, 60_000);

  it("narrows Tasks to a project from an old project address, although Projects left the rail", async () => {
    setUnified(true);
    const { page, errors, close } = await open(single, `/?ws=acme&view=tasks&project=${refs.project}`);
    await page.getByText("Write the install page").first().waitFor({ timeout: 10_000 });
    expect(params(page, "project")).toEqual([refs.project]);
    expect(await page.getByText("Card form (acme)").count()).toBe(0);
    expect(await page.locator("[data-nav-projects]").count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("lands a milestone's focus on the Milestones page", async () => {
    setUnified(true);
    const { page, errors, close } = await open(single, `/?ws=acme&view=milestones&focus=${refs.milestone}`);
    await page.locator(`[data-milestone-section="${refs.milestone}"][data-milestone-landed]`).waitFor({ timeout: 10_000 });
    expect(param(page, "focus")).toBe(refs.milestone);
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("lands an old Milestones link to a horizon on Features › Roadmap, on that horizon", async () => {
    setUnified(true);
    const { page, errors, close } = await open(single, "/?ws=acme&view=inbox");
    const before = await page.evaluate(() => history.length);
    await page.goto(`${at(single)}/?ws=acme&view=milestones&focus=${refs.horizon}&token=${single.token}`);
    await expect.poll(() => param(page, "view"), { timeout: 10_000 }).toBe("plan");
    expect(param(page, "plan-lens")).toBe("horizons");
    expect(param(page, "focus")).toBe(refs.horizon);
    await page.locator('[data-top-bar-lens-slot] [data-lens="horizons"][data-state="active"]').waitFor({ timeout: 10_000 });
    await page.locator("[data-plan-landed]").waitFor({ timeout: 10_000 });
    expect(await current(page)).toBe("view:plan");
    // A correction, not a step: one entry for the link, and Back leaves it for the page before.
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
    await page.goBack();
    await expect.poll(() => param(page, "view"), { timeout: 10_000 }).toBe("inbox");
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("leaves a person who left the old horizon link before the record was read where they went", async () => {
    setUnified(true);
    const { page, errors, close } = await open(single, "/?ws=acme&view=inbox");
    // The record read answers late, after the person has moved on.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/issue?*", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`${at(single)}/?ws=acme&view=milestones&focus=${refs.horizon}&token=${single.token}`);
    await page.locator('[data-nav-item="view:tree"]').waitFor();
    await page.locator('[data-nav-item="view:tree"]').click();
    await expect.poll(() => param(page, "view"), { timeout: 10_000 }).toBe("tasks");
    release();
    await page.waitForTimeout(800);
    expect(param(page, "view")).toBe("tasks");
    // The next place is still a step of its own: Back from it returns to Tasks.
    const before = await page.evaluate(() => history.length);
    await page.locator('[data-nav-item="view:queue"]').click();
    await expect.poll(() => param(page, "view"), { timeout: 10_000 }).toBe("queue");
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
    await page.goBack();
    await expect.poll(() => param(page, "view"), { timeout: 10_000 }).toBe("tasks");
    expect(errors).toEqual([]);
    await close();
  }, 60_000);
});

describe.skipIf(Boolean(reason))("old addresses with the unified workflow off", () => {
  it("keeps an old Graph link the Graph, with its layout, its open ticket and its filters", async () => {
    setUnified(false);
    const { page, errors, close } = await open(single, `/?ws=acme&view=graph&graph=fh___&status=in_progress&issue=${refs.task}`);
    await page.locator("[data-graph-mode]").first().waitFor({ timeout: 10_000 });
    await page.locator("[data-detail-overlay]").waitFor();
    expect(param(page, "view")).toBe("graph");
    expect(param(page, "lens")).toBeNull();
    expect(param(page, "issue")).toBe(refs.task);
    expect(param(page, "graph")).toMatch(/^fh___/);
    expect(params(page, "status")).toEqual(["in_progress"]);
    expect(await current(page)).toBe("view:graph");
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("keeps Plan Plan and its Horizons lens, and the older view words landing", async () => {
    setUnified(false);
    const plan = await open(single, "/?ws=acme&view=plan&plan-lens=horizons");
    await plan.page.locator('[data-plan-lens="horizons"][data-state="active"]').waitFor({ timeout: 10_000 });
    expect(await plan.page.locator("h1").innerText()).toBe("Plan");
    expect(param(plan.page, "plan-lens")).toBe("horizons");
    await plan.close();
    const inbox = await open(single, "/?view=attention");
    await expect.poll(() => param(inbox.page, "view"), { timeout: 10_000 }).toBe("inbox");
    await inbox.close();
  }, 60_000);

  it("lands a Milestones link to a horizon on the Milestones page, as before", async () => {
    setUnified(false);
    const { page, errors, close } = await open(single, `/?ws=acme&view=milestones&focus=${refs.horizon}`);
    await page.locator(`[data-milestone-section="${refs.horizon}"]`).waitFor({ timeout: 10_000 });
    expect(param(page, "view")).toBe("milestones");
    expect(param(page, "focus")).toBe(refs.horizon);
    expect(param(page, "plan-lens")).toBeNull();
    expect(errors).toEqual([]);
    await close();
  }, 60_000);
});
