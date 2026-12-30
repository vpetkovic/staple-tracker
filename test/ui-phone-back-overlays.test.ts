/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * PHONE BACK CLOSES WHAT IS OPEN — in a real browser, against the real server and the
 * built app. Overlay/sheet/Back-history suite (split from `test/ui-phone-back.test.ts` so
 * browser shards balance cleanly).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import { browserSkipReason } from "./fixtures/browser-support.js";
import {
  DESK,
  back,
  count,
  createPhoneBackHarness,
  drag,
  overlayIds,
  settle,
  tap,
  tapView,
  viewOf,
} from "./fixtures/phone-back-support.js";

const APP = join(import.meta.dirname, "..", "src", "ui", "app", "src");

const reason = browserSkipReason("ui-phone-back-overlays");

/** Does a task-list-lane overlay use the shared hook yet? Its case runs once it does. */
const usesHook = (file: string) => {
  const path = join(APP, file);
  return existsSync(path) && readFileSync(path, "utf8").includes("useBackToClose");
};
/** Wired: the detail holds its Back step through the `?issue=` entry it pushes (lib/issue-url.ts). */
const detailSheetWired = true;
const milestoneMenuWired = usesHook("views/milestones/WorkTree.tsx");
const rowMenuWired = usesHook("components/QueueRowMenu.tsx") || usesHook("views/TreeView.tsx") || usesHook("components/task-list/TaskRowLine.tsx");

const harness = createPhoneBackHarness("staple-phone-back-overlays-");
const page = harness.page.bind(harness);
const startAgents = harness.startAgents.bind(harness);

beforeAll(async () => {
  if (reason) return;
  await harness.start();
}, 60_000);

afterAll(async () => {
  await harness.stop();
});

describe.skipIf(Boolean(reason))("phone Back closes the overlay on top, and the page stays", () => {
  it("the More sheet", async () => {
    const { page: p, context } = await page("/?view=tasks");
    // A phone has no menu drawer: More is its one menu.
    expect(await count(p, 'button[aria-label="Menu"]')).toBe(0);
    await tap(p, '[data-view-tab="more"]');
    await p.locator('[data-sheet="more-views"]').waitFor();
    await settle(p);
    expect(await count(p, '[data-sheet="more-views"]')).toBe(1);
    await back(p);
    expect(await count(p, '[data-sheet="more-views"]')).toBe(0);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it("a sheet follows the finger that pulls its handle or its title down: let go early it settles back, past 80px it closes", async () => {
    const { page: p, context } = await page("/?view=tasks");
    const sheet = '[data-sheet="more-views"]';
    const top = async () => (await p.locator(sheet).boundingBox())!.y;
    for (const grip of ["[data-sheet-handle]", `${sheet} h2`]) {
      await tap(p, '[data-view-tab="more"]');
      await p.locator(sheet).waitFor();
      await settle(p);
      const at = await top();
      const short = await drag(p, grip, 70);
      expect(await top() - at, grip).toBeCloseTo(70, 0);
      await short();
      expect(await count(p, sheet), `${grip} settles`).toBe(1);
      expect(await top()).toBeCloseTo(at, 0);
      const long = await drag(p, grip, 100);
      await long();
      expect(await count(p, sheet), `${grip} closes`).toBe(0);
      // As every other way of closing it: the focus is back on what opened it, and no Back step is left.
      await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute("data-view-tab"))).toBe("more");
      await expect.poll(() => overlayIds(p)).toBe(0);
    }
    // Opened from the keyboard, the focus is on Close, not on the dark-mode switch before it.
    await p.locator('[data-view-tab="more"]').press("Enter");
    await p.locator(sheet).waitFor();
    await settle(p);
    expect(await p.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Close");
    // The pull is taken away with the finger still down: the sheet settles, and is not left where it was.
    const at = await top();
    await p.evaluate(() => addEventListener("pointermove", ({ pointerId }) => document.querySelector("[data-sheet-handle]")!.releasePointerCapture(pointerId), { once: true }));
    const taken = await drag(p, "[data-sheet-handle]", 120);
    await settle(p, 80);
    expect(await top()).toBeCloseTo(at, 0);
    await taken();
    // A pull inside the rows is not one on the sheet.
    await (await drag(p, '[data-more-view="graph"]', 120))();
    expect(await count(p, sheet)).toBe(1);
    expect(viewOf(p)).toBe("tasks");
    expect((p as Page & { errors: string[] }).errors).toEqual([]);
    await context.close();
  }, 30_000);

  it("Autopilot in the More sheet opens the one live run, and the page once a second agent joins", async () => {
    const runOf = (p: Page) => new URL(p.url()).searchParams.get("run");
    for (const actors of [["one"], ["one", "two"]]) {
      const agents = startAgents(...actors);
      try {
        const { page: p, context } = await page("/?ws=alpha&view=tasks");
        await tap(p, '[data-view-tab="more"]');
        await p.locator('[data-more-view="autopilot"] [data-run-dot]').waitFor();
        await tap(p, '[data-more-view="autopilot"]');
        await expect.poll(() => viewOf(p)).toBe("autopilot");
        expect(runOf(p)).toBe(actors.length === 1 ? agents.runs[0] : null);
        await p.locator('[data-sheet="more-views"]').waitFor({ state: "detached" });
        await settle(p);
        expect(await count(p, '[data-sheet="more-views"]')).toBe(0);
        await back(p);
        expect(viewOf(p)).toBe("tasks");
        await context.close();
      } finally {
        agents.end();
      }
    }
  }, 60_000);

  it("the run chip's sheet: Back closes it, a run opens in one step, and it outlives the last run", async () => {
    const agents = startAgents("one");
    try {
      const { page: p, context } = await page("/?ws=alpha&view=tasks");
      const sheet = '[data-sheet="runs"]';
      const focused = () => p.evaluate(() => [...(document.activeElement?.attributes ?? [])].map((attribute) => attribute.name).find((name) => /^data-(run-chip|bar-search)$/.test(name)));
      const steps = await p.evaluate(() => history.length);
      await p.locator("[data-run-chip]").tap();
      await p.locator(`${sheet} [data-runs-scope]`).waitFor();
      await settle(p);
      expect(await count(p, `${sheet} [data-runs-scope]`)).toBe(1);
      await back(p);
      expect(await count(p, sheet)).toBe(0);
      expect(viewOf(p)).toBe("tasks");
      await expect.poll(focused).toBe("data-run-chip");
      // Its row is that run; one Back is the page it was opened from.
      await tap(p, "[data-run-chip]");
      await tap(p, `${sheet} [data-runs-scope]`);
      await expect.poll(() => new URL(p.url()).searchParams.get("run")).toBe(agents.runs[0]);
      await p.locator(sheet).waitFor({ state: "detached" });
      await settle(p);
      expect(await count(p, sheet)).toBe(0);
      expect(await p.evaluate(() => history.length)).toBe(steps + 1);
      await back(p);
      expect(viewOf(p)).toBe("tasks");
      // The last run ends with the sheet open: it stays and says so, and hands the focus to search.
      await tap(p, "[data-run-chip]");
      await p.locator(`${sheet} [data-runs-scope]`).waitFor();
      agents.stop();
      await p.locator("[data-runs-none]").waitFor();
      expect(await p.locator("[data-runs-none]").textContent()).toBe("Nothing is running in alpha.");
      expect(await count(p, "[data-run-chip]")).toBe(0);
      await tap(p, `${sheet} button[aria-label="Close"]`);
      await expect.poll(focused).toBe("data-bar-search");
      expect((p as Page & { errors: string[] }).errors).toEqual([]);
      await context.close();
    } finally {
      agents.end();
    }
  }, 30_000);

  it("a sheet open at a reload is gone, and so is its Back step", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, '[data-view-tab="milestones"]');
    await expect.poll(() => viewOf(p)).toBe("milestones");
    await settle(p);
    await tap(p, '[data-view-tab="more"]');
    await p.locator('[data-sheet="more-views"]').waitFor();
    await settle(p);
    expect(await overlayIds(p)).toBe(1);
    await p.reload();
    await p.locator("[data-view-tab]").first().waitFor();
    await expect.poll(() => overlayIds(p)).toBe(0);
    expect(viewOf(p)).toBe("milestones");
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it("what was chosen in an open menu, or on a section of Settings, is still chosen after a reload", async () => {
    const { page: p, context } = await page("/?ws=beta&view=graph");
    await expect.poll(() => new URL(p.url()).searchParams.get("graph")).not.toBeNull();
    const before = new URL(p.url()).searchParams.get("graph");
    await tap(p, "[data-graph-view]");
    await p.locator('[data-graph-view-options] [aria-checked="false"]').last().tap();
    await expect.poll(() => new URL(p.url()).searchParams.get("graph")).not.toBe(before);
    const chosen = new URL(p.url()).searchParams.get("graph");
    await p.reload();
    await p.locator("[data-graph-view]").waitFor();
    await settle(p, 80);
    expect(new URL(p.url()).searchParams.get("graph")).toBe(chosen);
    await context.close();

    const { page: s, context: other } = await page("/?ws=alpha&view=tasks&settings=statuses");
    await s.locator("[data-settings-content] [data-settings-workspace-picker] button").tap();
    await s.getByRole("option", { name: /beta/ }).tap();
    await expect.poll(() => new URL(s.url()).searchParams.get("settings-ws")).toBe("beta");
    await s.reload();
    await s.locator("[data-settings-content]").waitFor();
    await settle(s, 80);
    expect(new URL(s.url()).searchParams.get("settings-ws")).toBe("beta");
    expect(await s.locator("[data-settings-content] [data-settings-workspace-picker]").innerText()).toContain("beta");
    await other.close();
  }, 60_000);

  it("the workspace sheet", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, '[data-workspace-switcher="bar"]');
    await p.locator('[data-sheet="workspaces"]').waitFor();
    await settle(p);
    expect(await count(p, '[data-sheet="workspaces"]')).toBe(1);
    await back(p);
    expect(await count(p, '[data-sheet="workspaces"]')).toBe(0);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it("Settings opened from the More sheet: Back from a section returns to the list, Back again closes it", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, '[data-view-tab="more"]');
    await p.locator("[data-more-settings]").waitFor();
    await settle(p);
    // One tap closes the sheet AND opens Settings: Settings' entry must land after the
    // sheet's has gone, or the sheet's pop would take Settings with it.
    await tap(p, "[data-more-settings]");
    await p.locator("[data-settings-dialog]").waitFor();
    await settle(p, 80);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    expect(await count(p, '[data-sheet="more-views"]')).toBe(0);
    await tap(p, '[data-settings-category="statuses"]');
    await p.locator('[data-settings-shell][data-pane="content"]').waitFor();
    await settle(p);
    expect(await p.locator("[data-settings-shell]").getAttribute("data-pane")).toBe("content");
    await back(p);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    expect(await p.locator("[data-settings-shell]").getAttribute("data-pane")).toBe("nav");
    await back(p);
    expect(await count(p, "[data-settings-dialog]")).toBe(0);
    expect(new URL(p.url()).searchParams.has("settings")).toBe(false);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it("the command palette, New task, and the filter, group and sort menus", async () => {
    const { page: p, context } = await page("/?view=tasks");
    const cases: [string, string][] = [
      ['button[aria-label="Search and commands"]', "[role=dialog] [cmdk-root]"],
      ['[data-bar-new-task]', "[role=dialog]"],
      ['button[aria-label="Add a filter"]', "[data-radix-popper-content-wrapper] [role=dialog]"],
      ['button[aria-label="Group tasks"]', "[data-radix-popper-content-wrapper] [role=dialog]"],
      ['button[aria-label^="Sort:"]', "[data-radix-popper-content-wrapper] [role=dialog]"],
    ];
    for (const [trigger, surface] of cases) {
      await tap(p, trigger);
      // The palette is a chunk of its own, loaded on its first opening.
      await p.locator(surface).first().waitFor();
      await settle(p);
      await back(p);
      expect(await count(p, surface), `${trigger} closes on Back`).toBe(0);
      expect(viewOf(p)).toBe("tasks");
      // Focus returns to the trigger; on a touch screen that must not raise a tooltip that
      // nothing can dismiss.
      expect(await count(p, "[role=tooltip]"), `${trigger} leaves no tooltip behind`).toBe(0);
    }
    expect((p as Page & { errors: string[] }).errors).toEqual([]);
    await context.close();
  }, 60_000);

  it("closing from the UI takes the entry back out: no dead Back step is left", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tapView(p, "graph");
    await expect.poll(() => viewOf(p)).toBe("graph");
    await settle(p);
    await tap(p, '[data-view-tab="more"]');
    await p.locator('[data-sheet="more-views"]').waitFor();
    await settle(p);
    expect(await overlayIds(p)).toBe(1);
    await tap(p, '[data-sheet="more-views"] button[aria-label="Close"]');
    await expect.poll(() => overlayIds(p)).toBe(0);
    // One Back is one page: Graph → Tasks, not Graph → Graph.
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it("a view chosen in the More sheet: the sheet closes first, and Back returns to the page before", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, '[data-view-tab="more"]');
    await p.locator('[data-more-view="graph"]').waitFor();
    await settle(p);
    await tap(p, '[data-more-view="graph"]');
    await expect.poll(() => viewOf(p)).toBe("graph");
    await expect.poll(() => overlayIds(p)).toBe(0);
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    expect(await count(p, '[data-sheet="more-views"]')).toBe(0);
    await context.close();
  }, 30_000);

  it("a filter chosen inside an open menu survives the menu closing, by Back or from the UI", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, 'button[aria-label="Add a filter"]');
    await p.getByRole("option", { name: /Priority/ }).first().waitFor();
    await settle(p);
    await p.getByRole("option", { name: /Priority/ }).first().tap();
    await p.getByRole("option", { name: /Medium/ }).first().waitFor();
    await settle(p);
    await p.getByRole("option", { name: /Medium/ }).first().tap();
    await expect.poll(() => new URL(p.url()).searchParams.getAll("priority")).toEqual(["medium"]);
    expect(await overlayIds(p)).toBe(1);
    await back(p);
    expect(await count(p, "[data-radix-popper-content-wrapper] [role=dialog]")).toBe(0);
    expect(new URL(p.url()).searchParams.getAll("priority")).toEqual(["medium"]);
    // …and closed from the UI (Escape): the entry it steps back to is rewritten too.
    await tap(p, 'button[aria-label="Edit Priority filter"]');
    await p.getByRole("option", { name: /Medium/ }).first().waitFor();
    await settle(p);
    await p.getByRole("option", { name: /Medium/ }).first().tap();
    await expect.poll(() => new URL(p.url()).searchParams.getAll("priority")).toEqual([]);
    await p.keyboard.press("Escape");
    await p.locator("[data-radix-popper-content-wrapper] [role=dialog]").waitFor({ state: "detached" });
    await settle(p, 80);
    expect(await count(p, "[data-radix-popper-content-wrapper] [role=dialog]")).toBe(0);
    expect(new URL(p.url()).searchParams.getAll("priority")).toEqual([]);
    await p.reload({ waitUntil: "networkidle" });
    expect(new URL(p.url()).searchParams.getAll("priority")).toEqual([]);
    await context.close();
  }, 30_000);

  it.skipIf(!detailSheetWired)("[task-list overlay] a fresh tab: open a task, Back closes the sheet and stays in the app", async () => {
    const { page: p, context } = await page("/");
    await tap(p, '[data-testid="task-row"]');
    await p.locator("[data-detail-overlay]").waitFor();
    await settle(p);
    expect(await count(p, "[data-detail-overlay]")).toBe(1);
    await back(p);
    expect(p.url().startsWith(harness.origin())).toBe(true);
    expect(await count(p, "[data-detail-overlay]")).toBe(0);
    await context.close();
  }, 30_000);

  it.skipIf(!detailSheetWired)("[task-list overlay] Tasks → Graph → Tasks → open a task: Back closes the sheet and the page stays Tasks", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tapView(p, "graph");
    await expect.poll(() => viewOf(p)).toBe("graph");
    await settle(p);
    await tap(p, '[data-view-tab="tree"]');
    await expect.poll(() => viewOf(p)).toBe("tasks");
    await p.locator('[data-testid="task-row"]').first().waitFor();
    await tap(p, '[data-testid="task-row"]');
    await p.locator("[data-detail-overlay]").waitFor();
    await settle(p);
    expect(await count(p, "[data-detail-overlay]")).toBe(1);
    await back(p);
    expect(await count(p, "[data-detail-overlay]")).toBe(0);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it.skipIf(!detailSheetWired)("[task-list overlay] a desk: going to another view from the palette with the task drawer open closes the drawer first; Back returns to Tasks", async () => {
    const { page: p, context } = await page("/?view=tasks", DESK);
    await p.locator('[data-testid="task-row"]').first().click();
    await p.locator("[data-detail-overlay]").waitFor();
    await settle(p);
    expect(await count(p, "[data-detail-overlay]")).toBe(1);
    // The palette opens over the drawer; its command closes the palette and navigates while
    // the drawer is still open underneath — the drawer's entry must be stepped past first.
    await p.keyboard.press("ControlOrMeta+k");
    await p.locator("[role=dialog] [cmdk-root]").waitFor();
    await settle(p);
    await p.keyboard.type("Go to Graph");
    await settle(p);
    await p.keyboard.press("Enter");
    await expect.poll(() => viewOf(p)).toBe("graph");
    await p.locator("[data-detail-overlay]").waitFor({ state: "detached" });
    await expect.poll(() => overlayIds(p)).toBe(0);
    expect(viewOf(p)).toBe("graph");
    expect(await count(p, "[data-detail-overlay]")).toBe(0);
    expect(await overlayIds(p)).toBe(0);
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    expect(await count(p, "[data-detail-overlay]")).toBe(0);
    await context.close();
  }, 30_000);

  it.skipIf(!rowMenuWired)("[task-list overlay] a row's menu opened by a long press", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks");
    const cdp = await context.newCDPSession(p);
    const box = (await p.locator('[data-testid="task-row"]').first().boundingBox())!;
    const point = { x: box.x + box.width * 0.55, y: box.y + box.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await p.waitForTimeout(600);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await p.locator("[data-queue-row-menu]").waitFor();
    await settle(p);
    expect(await count(p, "[data-queue-row-menu]")).toBe(1);
    await back(p);
    expect(await count(p, "[data-queue-row-menu]")).toBe(0);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it.skipIf(!rowMenuWired || !detailSheetWired)("[task-list overlay] the row menu's Open hands over to the sheet: one Back closes the sheet, the next leaves the page", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks");
    await tapView(p, "graph");
    await expect.poll(() => viewOf(p)).toBe("graph");
    await settle(p);
    await tap(p, '[data-view-tab="tree"]');
    await expect.poll(() => viewOf(p)).toBe("tasks");
    await p.locator('button[aria-label^="Actions for"]').first().waitFor();
    await tap(p, 'button[aria-label^="Actions for"]');
    await p.locator('[data-queue-row-menu] [data-menu-item="open"]').waitFor();
    await settle(p);
    // One tap closes the menu and opens the sheet: the sheet's entry must land after the
    // menu's is gone (lib/back-to-close.ts, `whenHistoryIsFree`).
    await tap(p, '[data-queue-row-menu] [data-menu-item="open"]');
    await p.locator("[data-detail-overlay]").waitFor();
    await p.locator("[data-queue-row-menu]").waitFor({ state: "detached" });
    await expect.poll(() => overlayIds(p)).toBe(1);
    expect(await count(p, "[data-queue-row-menu]")).toBe(0);
    expect(await count(p, "[data-detail-overlay]")).toBe(1);
    expect(await overlayIds(p)).toBe(1);
    await back(p);
    expect(await count(p, "[data-detail-overlay]")).toBe(0);
    expect(viewOf(p)).toBe("tasks");
    // No dead entry left by the menu: the next Back is the page before.
    await back(p);
    expect(viewOf(p)).toBe("graph");
    await context.close();
  }, 30_000);

  it.skipIf(!milestoneMenuWired || !detailSheetWired)("[task-list overlay] a milestone member's menu hands over to the sheet: one Back closes the sheet, the next leaves the page", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks");
    await tapView(p, "milestones");
    await expect.poll(() => viewOf(p)).toBe("milestones");
    await p.locator('[data-member-actions="ALP-6"], button:has-text("October cut")').first().waitFor();
    if ((await count(p, '[data-member-actions="ALP-6"]')) === 0) {
      await p.getByRole("button", { name: /October cut/ }).first().tap();
      await p.locator('[data-member-actions="ALP-6"]').waitFor();
    }
    const before = p.url();
    await tap(p, '[data-member-actions="ALP-6"]');
    await p.locator('[role=menu] [data-menu-item="open"]').waitFor();
    await settle(p);
    await tap(p, '[role=menu] [data-menu-item="open"]');
    await p.locator("[data-detail-overlay]").waitFor();
    await p.locator("[role=menu]").waitFor({ state: "detached" });
    await expect.poll(() => overlayIds(p)).toBe(1);
    expect(await count(p, "[role=menu]")).toBe(0);
    expect(await count(p, "[data-detail-overlay]")).toBe(1);
    expect(await overlayIds(p)).toBe(1);
    await back(p);
    expect(await count(p, "[data-detail-overlay]")).toBe(0);
    expect(p.url()).toBe(before);
    expect(await overlayIds(p)).toBe(0);
    // No dead entry left by the menu: the next Back leaves this page.
    await back(p);
    expect(p.url()).not.toBe(before);
    await context.close();
  }, 30_000);

  it("Graph's View menu: a choice made in it rewrites the address without orphaning the menu's entry", async () => {
    const { page: p, context } = await page("/?ws=beta&view=tasks");
    await tapView(p, "graph");
    await p.locator("[data-graph-view]").waitFor();
    await settle(p);
    await tap(p, "[data-graph-view]");
    await p.locator("[data-graph-view-options]").waitFor();
    await settle(p);
    expect(await count(p, "[data-graph-view-options]")).toBe(1);
    expect(await overlayIds(p)).toBe(1);
    await tap(p, '[data-view-option="frontier"]');
    await expect.poll(() => new URL(p.url()).searchParams.get("graph")).toBeTruthy();
    // The graph wrote its state onto the address, and the menu's entry is still the entry.
    expect(new URL(p.url()).searchParams.get("graph")).toBeTruthy();
    expect(await overlayIds(p)).toBe(1);
    // Closed from the UI: its entry comes out, so one Back is one page.
    await p.keyboard.press("Escape");
    await p.locator("[data-graph-view-options]").waitFor({ state: "detached" });
    await expect.poll(() => overlayIds(p)).toBe(0);
    expect(await count(p, "[data-graph-view-options]")).toBe(0);
    expect(await overlayIds(p)).toBe(0);
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    // …and phone Back closes the menu itself.
    await tapView(p, "graph");
    await p.locator("[data-graph-view]").waitFor();
    await settle(p);
    await tap(p, "[data-graph-view]");
    await p.locator("[data-graph-view-options]").waitFor();
    await settle(p);
    await back(p);
    expect(await count(p, "[data-graph-view-options]")).toBe(0);
    expect(viewOf(p)).toBe("graph");
    await context.close();
  }, 30_000);

  it("Settings on a desk: Back while a label is still being typed commits it and asks, rather than dropping it", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks", DESK);
    await p.locator('[data-nav-item="view:graph"]').click();
    await expect.poll(() => viewOf(p)).toBe("graph");
    await settle(p);
    await p.keyboard.press("ControlOrMeta+k");
    await p.locator("[role=dialog] [cmdk-root]").waitFor();
    await settle(p);
    await p.keyboard.type("Settings: Statuses");
    await p.keyboard.press("Enter");
    await p.getByRole("textbox", { name: "Label for todo" }).waitFor();
    await settle(p);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    // Typed, never committed: focus is still in the field when Back is pressed.
    await p.getByRole("textbox", { name: "Label for todo" }).fill("Ready to start");
    await back(p);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    expect(await count(p, "[data-confirm-dialog]")).toBe(1);
    await p.getByRole("button", { name: "Keep editing" }).click();
    await p.locator("[data-confirm-dialog]").waitFor({ state: "detached" });
    await settle(p);
    expect(await p.getByRole("textbox", { name: "Label for todo" }).inputValue()).toBe("Ready to start");
    // Back again asks again; Discard closes Settings and leaves no dead Back step.
    await back(p);
    expect(await count(p, "[data-confirm-dialog]")).toBe(1);
    await p.getByRole("button", { name: "Discard changes" }).click();
    await p.locator("[data-settings-dialog]").waitFor({ state: "detached" });
    await settle(p, 80);
    expect(await count(p, "[data-settings-dialog]")).toBe(0);
    expect(viewOf(p)).toBe("graph");
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 45_000);

  it("a task's dependencies dialog, Graph's Epics picker, and a status card's ⋯ menu in Settings", async () => {
    const tasks = await page("/?ws=beta&view=tasks");
    await tap(tasks.page, ".staple-dep-badge");
    await tasks.page.locator('[data-testid="dependencies-dialog"]').waitFor();
    await settle(tasks.page);
    expect(await count(tasks.page, '[data-testid="dependencies-dialog"]')).toBe(1);
    await back(tasks.page);
    expect(await count(tasks.page, '[data-testid="dependencies-dialog"]')).toBe(0);
    expect(viewOf(tasks.page)).toBe("tasks");
    await tasks.context.close();

    const graph = await page("/?ws=beta&view=graph");
    await graph.page.locator("[data-graph-more]").waitFor();
    await settle(graph.page);
    await tap(graph.page, "[data-graph-more]");
    await graph.page.locator("[data-epic-picker]").waitFor();
    await settle(graph.page);
    await tap(graph.page, "[data-epic-picker]");
    await graph.page.locator('input[aria-label="Search epics"]').waitFor();
    await settle(graph.page);
    expect(await count(graph.page, 'input[aria-label="Search epics"]')).toBe(1);
    await back(graph.page);
    expect(await count(graph.page, 'input[aria-label="Search epics"]')).toBe(0);
    expect(viewOf(graph.page)).toBe("graph");
    await graph.context.close();

    const settings = await page("/?ws=alpha&view=tasks&settings=statuses&settings-ws=alpha");
    await settings.page.locator('[data-vocabulary-more="todo"]').waitFor();
    await settle(settings.page);
    await tap(settings.page, '[data-vocabulary-more="todo"]');
    await settings.page.locator("[role=menu]").waitFor();
    await settle(settings.page);
    expect(await count(settings.page, "[role=menu]")).toBe(1);
    await back(settings.page);
    expect(await count(settings.page, "[role=menu]")).toBe(0);
    expect(await count(settings.page, "[data-settings-dialog]")).toBe(1);
    expect(await settings.page.locator("[data-settings-shell]").getAttribute("data-pane")).toBe("content");
    await settings.context.close();
  }, 45_000);

  it("Settings in a short window: a deep link to a section low in the list brings its row into view", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks&settings=labs", { viewport: { width: 1024, height: 480 } });
    await p.locator('nav[aria-label="Settings categories"] [data-settings-category="labs"]').waitFor();
    await expect.poll(() => p.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Settings categories"]')!;
      const labs = nav.querySelector('[data-settings-category="labs"]')!;
      const list = nav.getBoundingClientRect();
      const box = labs.getBoundingClientRect();
      return { focused: document.activeElement === labs, inView: box.top >= list.top && box.bottom <= list.bottom };
    })).toEqual({ focused: true, inView: true });
    await context.close();
  });

  it("Settings on a phone with no workspace chosen: the page's picker shows its whole prompt", async () => {
    const { page: p, context } = await page("/?view=tasks&settings=statuses");
    await p.locator("[data-settings-content] [data-settings-target] [data-slot=select-value]").waitFor();
    await settle(p);
    const prompt = await p.evaluate(() => {
      const value = document.querySelector("[data-settings-content] [data-settings-target] [data-slot=select-value]")?.parentElement;
      return value ? { text: value.textContent, clipped: value.scrollWidth > value.clientWidth } : null;
    });
    expect(prompt).toEqual({ text: "Choose workspace…", clipped: false });
    await context.close();
  });

  it("Settings: Back over unsaved edits asks, as the X does; Keep stays, Discard closes and leaves no dead step", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks");
    await tapView(p, "graph");
    await expect.poll(() => viewOf(p)).toBe("graph");
    await settle(p);
    await tap(p, '[data-view-tab="more"]');
    await p.locator("[data-more-settings]").waitFor();
    await settle(p);
    await tap(p, "[data-more-settings]");
    await p.locator('[data-settings-category="statuses"]').waitFor();
    await settle(p);
    await tap(p, '[data-settings-category="statuses"]');
    await p.getByRole("textbox", { name: "Label for todo" }).waitFor();
    await settle(p);
    await p.getByRole("textbox", { name: "Label for todo" }).fill("Ready to start");
    await settle(p);
    // Back from the section keeps the draft (the section only hides) and shows the list.
    await back(p);
    expect(await p.locator("[data-settings-shell]").getAttribute("data-pane")).toBe("nav");
    expect(await count(p, "[data-confirm-dialog]")).toBe(0);
    // Back from the list would close Settings and throw the edit away: it asks instead.
    await back(p);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    expect(await p.locator("[data-confirm-dialog]").textContent()).toContain("Discard unsaved changes?");
    expect(new URL(p.url()).searchParams.has("settings")).toBe(true);
    // Keep editing: Settings stays, holding its entry.
    await p.getByRole("button", { name: "Keep editing" }).tap();
    await p.locator("[data-confirm-dialog]").waitFor({ state: "detached" });
    await expect.poll(() => overlayIds(p)).toBe(1);
    expect(await count(p, "[data-confirm-dialog]")).toBe(0);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    expect(await overlayIds(p)).toBe(1);
    // Back while the question is up is the safe answer, too.
    await back(p);
    expect(await count(p, "[data-confirm-dialog]")).toBe(1);
    await back(p);
    expect(await count(p, "[data-confirm-dialog]")).toBe(0);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    // Discard: Settings closes, the address drops it, and no dead Back step is left.
    await back(p);
    await p.getByRole("button", { name: "Discard changes" }).tap();
    await p.locator("[data-settings-dialog]").waitFor({ state: "detached" });
    await expect.poll(() => overlayIds(p)).toBe(0);
    expect(await count(p, "[data-settings-dialog]")).toBe(0);
    expect(new URL(p.url()).searchParams.has("settings")).toBe(false);
    expect(viewOf(p)).toBe("graph");
    expect(await overlayIds(p)).toBe(0);
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    // Clean, Back closes Settings at once, as before.
    await tap(p, '[data-view-tab="more"]');
    await p.locator("[data-more-settings]").waitFor();
    await settle(p);
    await tap(p, "[data-more-settings]");
    await p.locator("[data-settings-dialog]").waitFor();
    await settle(p, 80);
    await back(p);
    expect(await count(p, "[data-settings-dialog]")).toBe(0);
    expect(await count(p, "[data-confirm-dialog]")).toBe(0);
    expect((p as Page & { errors: string[] }).errors).toEqual([]);
    await context.close();
  }, 45_000);

  it.skipIf(!milestoneMenuWired)("[task-list overlay] a milestone member's menu", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=milestones");
    await p.locator('[data-member-actions="ALP-6"], button:has-text("October cut")').first().waitFor();
    // A phone lists the milestones first; the plan (and its members) is one tap in.
    if ((await count(p, '[data-member-actions="ALP-6"]')) === 0) {
      await p.getByRole("button", { name: /October cut/ }).first().tap();
      await p.locator('[data-member-actions="ALP-6"]').waitFor();
    }
    await tap(p, '[data-member-actions="ALP-6"]');
    await p.locator("[role=menu]").waitFor();
    await settle(p);
    expect(await count(p, "[role=menu]")).toBe(1);
    await back(p);
    expect(await count(p, "[role=menu]")).toBe(0);
    expect(viewOf(p)).toBe("milestones");
    await context.close();
  }, 30_000);

  it.skipIf(!rowMenuWired)("[task-list overlay] a row's menu", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks");
    await tap(p, 'button[aria-label^="Actions for"]');
    await p.locator("[data-queue-row-menu]").waitFor();
    await settle(p);
    expect(await count(p, "[data-queue-row-menu]")).toBe(1);
    await back(p);
    expect(await count(p, "[data-queue-row-menu]")).toBe(0);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);
});
