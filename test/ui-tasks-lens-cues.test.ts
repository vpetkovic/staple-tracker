/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * TASKS IN THE UNIFIED WORKFLOW, in a real browser against the real server and the built app: a
 * row on a horizon that is also in a plain milestone wears `◇ <horizon>` and the signpost chip
 * side by side (one slot on a phone); a filter set in List is the Graph lens's filter and back, the
 * rows checked in the list are still checked after a trip to Graph, and a ticket open when the
 * lens changes stays open; Group offers Project and Settings lists the workspace's projects. With
 * the experiment off the row wears its one marker, the graph keeps its own filters, Group has no
 * Project and Settings has no Projects.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same
 * rule as ui-lens-and-create.test.ts; in CI it must run). Servers are in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { openWorkspace } from "../src/core/open.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const reason = browserSkipReason("ui-tasks-lens-cues");
const person = { person: { via: "plan_view" } } as const;

let home: string;
let single: UiHandle;
let browser: Browser;
const ref = { task: "", other: "" };
const at = (ui: UiHandle) => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;

function setUnified(on: boolean): void {
  updateConfig(home, { labs: { unifiedWorkflow: on } });
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-tasks-lens-cues-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "acme" });
  const plan = ws.store.plan();
  plan.upgradeRecords();
  const [now] = plan.view().horizons;
  if (!now) throw new Error("an enabled plan has its default horizons");
  plan.updateHorizon(now.id, { name: "Beta", date: "2027-02-26" }, "Mira", person);
  const idea = plan.capture({ title: "Checkout", maturity: "shaped", plan: READY_PLAN, horizon: now.id }, "Mira", person);
  const epic = ws.store.createIssue({ title: "Checkout redesign", kind: "epic" });
  plan.adopt(idea.id, epic.identifier, "agent");
  const dbPath = ws.dbPath;
  ws.store.db.close();
  const { store } = openWorkspace(dbPath);
  const web = store.projects().create({ name: "web-app", kind: "unmanaged" } as never, "Mira");
  const task = store.createIssue({ title: "Card form", parent: epic.identifier, project: web.id, assignee: "Mira" });
  store.updateIssue(task.id, { status: "in_progress" });
  const other = store.createIssue({ title: "Receipt email", parent: epic.identifier, blockedBy: [task.identifier] });
  store.createIssue({ title: "Flaky login test", kind: "bug" });
  const launch = store.milestones().create({ title: "Spring launch", targetDate: "2027-03-01" }, "Mira") as { milestone: { identifier: string } };
  store.milestones().addMember(launch.milestone.identifier, task.identifier, {}, "Mira");
  Object.assign(ref, { task: task.identifier, other: other.identifier });
  store.db.close();
  single = startUiServer({ port: 0, hub: false, db: dbPath });
  await once(single.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  single?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const DESK: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

async function open(path: string, options: BrowserContextOptions = DESK): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${at(single)}${path}${path.includes("?") ? "&" : "?"}token=${single.token}`);
  await page.locator("[data-shell]").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(400);
  return { page, errors, close: () => context.close() };
}
const param = (p: Page, name: string) => new URL(p.url()).searchParams.get(name);
const rowOf = (p: Page, title: string) => p.getByRole("row", { name: new RegExp(title) }).first();
const filterCount = (p: Page) => p.locator("[data-filter-count]").count();
const selectedBar = (p: Page) => p.getByText(/^1 selected$/).count();

describe.skipIf(Boolean(reason))("Tasks with the unified workflow on", () => {
  it("draws the horizon and the milestone as two cues on a desk row, and in one slot on a phone", async () => {
    setUnified(true);
    const desk = await open("/?view=tasks");
    const row = rowOf(desk.page, "Card form");
    await row.locator('[data-testid="row-horizon-cue"]').waitFor();
    // Only the milestone's member wears its chip.
    expect(await desk.page.locator(".staple-row-signpost-chip").count()).toBe(1);
    expect(await row.locator('[data-testid="row-horizon-cue"]').innerText()).toContain("Beta");
    const chip = row.locator(".staple-row-signpost-chip");
    expect(await chip.innerText()).toContain("Spring launch");
    const look = await chip.evaluate((el) => {
      const style = getComputedStyle(el);
      return { height: el.getBoundingClientRect().height, border: style.borderTopWidth, radius: style.borderTopLeftRadius };
    });
    expect(look).toEqual({ height: 20, border: "1px", radius: "6.4px" });
    expect(await rowOf(desk.page, "Receipt email").locator(".staple-row-signpost-chip").count()).toBe(0);
    expect(await rowOf(desk.page, "Receipt email").locator('[data-testid="row-horizon-cue"]').count()).toBe(1);
    expect(desk.errors).toEqual([]);
    await desk.close();

    // Below the roomy desk the horizon keeps its ◇ and gives its name to the title.
    const mid = await open("/?view=tasks", { viewport: { width: 1024, height: 800 } });
    const cue = rowOf(mid.page, "Card form").locator('[data-testid="row-horizon-cue"]');
    await cue.waitFor();
    expect((await cue.innerText()).trim()).toBe("◇");
    expect(await cue.getAttribute("aria-label")).toBe("Horizon Beta");
    await mid.close();

    const phone = await open("/?view=tasks", PHONE);
    const slot = rowOf(phone.page, "Card form").locator(".staple-row-axes-indicator");
    await slot.waitFor();
    expect(await slot.count()).toBe(1);
    expect(await slot.getAttribute("data-milestone-indicator")).toMatch(/^ACM-\d+$/);
    expect(await slot.getAttribute("data-horizon-indicator")).toMatch(/^ACM-\d+$/);
    expect(await slot.getAttribute("aria-label")).toBe("Horizon Beta; Milestone Spring launch — tap for the full name");
    const tap = await slot.evaluate((el) => el.getBoundingClientRect().height);
    expect(tap).toBe(28);
    expect(phone.errors).toEqual([]);
    await phone.close();
  }, 60_000);

  it("keeps the filter, the checked rows and the open ticket across List and Graph", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?view=tasks");
    await page.getByRole("button", { name: "In progress", exact: true }).first().click();
    await expect.poll(() => param(page, "status")).toBe("in_progress");
    await rowOf(page, "Card form").focus();
    await page.keyboard.press(" ");
    await expect.poll(() => selectedBar(page)).toBe(1);

    await page.locator('[data-top-bar-lens-slot] [data-lens="graph"]').click();
    await expect.poll(() => param(page, "lens")).toBe("graph");
    expect(param(page, "status")).toBe("in_progress");
    expect(await filterCount(page)).toBe(1);
    // The row checked in List is the graph's selected node (its address names it).
    await expect.poll(() => param(page, "graph")?.endsWith(ref.task) ?? false).toBe(true);

    await page.locator('[data-top-bar-lens-slot] [data-lens="list"]').click();
    await expect.poll(() => param(page, "lens")).toBeNull();
    expect(param(page, "status")).toBe("in_progress");
    await expect.poll(() => selectedBar(page)).toBe(1);

    // A ticket open while the lens changes (through the palette, over the drawer) stays open.
    await page.getByText("Card form").first().click();
    await expect.poll(() => param(page, "issue")).toBe(ref.task);
    await page.keyboard.press("Control+k");
    await page.keyboard.type("Tasks › Graph");
    await page.waitForTimeout(300);
    await page.keyboard.press("Enter");
    await expect.poll(() => param(page, "lens")).toBe("graph");
    // The address names the ticket again a moment before its drawer is drawn, over a second on a busy
    // machine. Looked for in the drawer: the graph behind it has a heading of the same name.
    await expect.poll(() => param(page, "issue"), { timeout: 10_000 }).toBe(ref.task);
    await expect.poll(() => page.getByRole("dialog").getByRole("heading", { name: "Card form", exact: true }).count(), { timeout: 10_000 }).toBe(1);
    // Back closes it on the graph, then returns to the list.
    await page.goBack();
    await expect.poll(() => param(page, "issue")).toBeNull();
    expect(param(page, "lens")).toBe("graph");
    await page.goBack();
    await expect.poll(() => param(page, "lens")).toBeNull();
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("offers Group: Project and lists the workspace's projects in Settings", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?view=tasks");
    await page.getByRole("button", { name: "Group tasks" }).click();
    await page.locator('[data-group-option="project"]').click();
    await expect.poll(() => page.getByText("web-app", { exact: true }).count()).toBeGreaterThan(0);
    expect(await page.getByText("No project", { exact: true }).count()).toBe(1);
    await page.getByRole("button", { name: "Group tasks" }).click();
    await page.locator('[data-group-option="none"]').click();
    await close();

    const settings = await open("/?view=tasks&settings=projects");
    await settings.page.locator("[data-settings-projects]").waitFor();
    expect(await settings.page.locator("[data-settings-project]").count()).toBe(1);
    expect(await settings.page.locator("[data-settings-new-project]").count()).toBe(1);
    expect([...errors, ...settings.errors]).toEqual([]);
    await settings.close();
  }, 60_000);
});

describe.skipIf(Boolean(reason))("Tasks with the unified workflow off", () => {
  it("draws the one marker, keeps the graph's own filters, and has no Project grouping or Projects section", async () => {
    setUnified(false);
    const { page, errors, close } = await open("/?view=tasks");
    const row = rowOf(page, "Card form");
    await row.locator(".staple-row-milestone-chip").waitFor();
    expect(await page.locator('[data-testid="row-horizon-cue"]').count()).toBe(0);
    expect(await page.locator(".staple-row-signpost-chip").count()).toBe(0);

    await page.getByRole("button", { name: "Group tasks" }).click();
    expect(await page.locator('[data-group-option="project"]').count()).toBe(0);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "In progress", exact: true }).first().click();
    await expect.poll(() => param(page, "status")).toBe("in_progress");
    await page.locator('[data-nav-item="view:graph"]').click();
    await expect.poll(() => param(page, "view")).toBe("graph");
    expect(param(page, "status")).toBeNull();
    expect(await filterCount(page)).toBe(0);
    expect(errors).toEqual([]);
    await close();

    const settings = await open("/?view=tasks&settings=projects");
    await settings.page.getByRole("dialog").waitFor();
    await settings.page.waitForTimeout(500);
    expect(await settings.page.locator("[data-settings-projects]").count()).toBe(0);
    expect(settings.errors).toEqual([]);
    await settings.close();
  }, 60_000);
});
