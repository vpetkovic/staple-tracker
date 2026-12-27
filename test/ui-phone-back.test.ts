/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * PHONE BACK CLOSES WHAT IS OPEN — in a real browser, against the real server and the
 * built app.
 */
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const APP = join(import.meta.dirname, "..", "src", "ui", "app", "src");

const reason = browserSkipReason("ui-phone-back");

/** Does a task-list-lane overlay use the shared hook yet? Its case runs once it does. */
const usesHook = (file: string) => {
  const path = join(APP, file);
  return existsSync(path) && readFileSync(path, "utf8").includes("useBackToClose");
};
/** Wired: the detail holds its Back step through the `?issue=` entry it pushes (lib/issue-url.ts). */
const detailSheetWired = true;
const milestoneMenuWired = usesHook("views/milestones/WorkTree.tsx");
const rowMenuWired = usesHook("components/QueueRowMenu.tsx") || usesHook("views/TreeView.tsx") || usesHook("components/task-list/TaskRowLine.tsx");

let home: string;
/** Each workspace's database, by slug. */
const dbs: Record<string, string> = {};
let ui: UiHandle;
let origin: string;
let token: string;
let browser: Browser;

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-phone-back-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  for (const slug of ["alpha", "beta"]) {
    const ws = initWorkspace({ global: true, slug });
    for (const title of ["Set up the repository", "Write the README", "Fix the login", "Plan the release"]) {
      ws.store.createIssue({ title: `${title} (${slug})` });
    }
    if (slug === "alpha") {
      // A milestone with one member, for the Milestones view's member menu (ALP-7 holds ALP-6).
      ws.store.milestones().create({ title: "October cut" }, null);
      ws.store.milestones().addMember("ALP-7", "ALP-6", {}, null);
    }
    if (slug === "beta") {
      // One task waiting on another (the Tasks rows carry dependency badges), and an epic
      // holding two more, one waiting on the other: the Graph has a canvas, a toolbar and
      // an epic box to test on.
      ws.store.setBlockedBy("BET-4", ["BET-3"], null);
      ws.store.createIssue({ title: "Release plan (beta)", kind: "epic" });
      ws.store.createChild("BET-7", { title: "Cut the release branch (beta)" });
      ws.store.createChild("BET-7", { title: "Publish the release notes (beta)" });
      ws.store.setBlockedBy("BET-9", ["BET-8"], null);
      // BET-8 both waits and blocks: two badges side by side on a wide row.
      ws.store.setBlockedBy("BET-8", ["BET-4"], null);
    }
    dbs[slug] = ws.dbPath;
    ws.store.db.close();
  }
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  token = ui.token;
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESK = { viewport: { width: 1440, height: 900 } };
/** A tablet held upright: the desk layout, under a finger. */
const TABLET = { viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

async function page(path: string, device: typeof PHONE | typeof DESK | typeof TABLET = PHONE): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext(device);
  const p = await context.newPage();
  const errors: string[] = [];
  p.on("pageerror", (error) => errors.push(String(error)));
  (p as Page & { errors: string[] }).errors = errors;
  await p.goto(`${origin}${path}${path.includes("?") ? "&" : "?"}token=${token}`);
  await p.locator("[data-view-tab], [data-nav-item], [data-workspace-switcher], [data-settings-dialog]").first().waitFor({ timeout: 10_000 });
  await p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  return { page: p, context };
}

const settle = async (p: Page, ms = 120) => {
  await p.waitForTimeout(Math.min(ms, 220));
  await p.evaluate(async () => {
    // A live run's dot breathes for as long as it is on screen.
    const ending = document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity);
    await Promise.all(ending.map((a) => a.finished.catch(() => {})));
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  });
};
const back = async (p: Page) => {
  await p.goBack();
  await settle(p, 160);
};
const viewOf = (p: Page) => new URL(p.url()).searchParams.get("view");
const overlayIds = (p: Page) =>
  p.evaluate(() => ((history.state as Record<string, unknown> | null)?.stapleOverlay as unknown[] | undefined)?.length ?? 0);
const count = (p: Page, selector: string) => p.locator(selector).count();
const tap = (p: Page, selector: string) => p.locator(selector).first().tap();
/** One finger down at the middle of `selector`, moved by `by` in steps; it stays down until the answer is called. */
async function drag(p: Page, selector: string, by: number): Promise<() => Promise<void>> {
  const box = (await p.locator(selector).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let step = 1; step <= 6; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (by * step) / 6 }] });
  return async () => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle(p, 220);
  };
}
/** Agents working in alpha: one run per actor, all on one epic. `stop` ends the runs, `end` closes what they worked on too. */
function startAgents(...actors: string[]): { runs: string[]; stop: () => void; end: () => void } {
  const { store } = openWorkspace(dbs.alpha!);
  const scope = store.createIssue({ title: `Work for ${actors.join(" and ")}`, kind: "epic", allowDuplicate: true }).identifier;
  const tickets = actors.map((actor) => store.createIssue({ title: `A ticket for ${actor}`, parent: scope, status: "todo" }).identifier);
  const runs = actors.map((actor) => store.runs().start({ actor, scope }).id);
  let live = true;
  const stop = () => {
    if (live) for (const id of runs) store.runs().stop(id, "tester");
    live = false;
  };
  return {
    runs,
    stop,
    end: () => {
      stop();
      for (const ref of [...tickets, scope]) store.updateIssue(ref, { status: "cancelled" });
      store.db.close();
    },
  };
}
/** A view through the tab bar: its own tab, or for a view outside the bar, More and then its row in the sheet. */
async function tapView(p: Page, view: string): Promise<void> {
  if (["attention", "tree", "plan", "milestones"].includes(view)) return tap(p, `[data-view-tab="${view}"]`);
  await tap(p, '[data-view-tab="more"]');
  await p.locator(`[data-more-view="${view}"]`).waitFor();
  await tap(p, `[data-more-view="${view}"]`);
}

describe.skipIf(Boolean(reason))("phone Back closes the overlay on top, and the page stays", () => {
  it("the More sheet", async () => {
    const { page: p, context } = await page("/?view=tasks");
    // A phone has no menu drawer: More is its one menu.
    expect(await count(p, 'button[aria-label="Menu"]')).toBe(0);
    await tap(p, '[data-view-tab="more"]');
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
    await settle(p);
    expect(await p.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Close");
    // The pull is taken away with the finger still down: the sheet settles, and is not left where it was.
    const at = await top();
    await p.evaluate(() => addEventListener("pointermove", ({ pointerId }) => document.querySelector("[data-sheet-handle]")!.releasePointerCapture(pointerId), { once: true }));
    const taken = await drag(p, "[data-sheet-handle]", 120);
    await settle(p, 220);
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
        await settle(p, 200);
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
      await settle(p, 200);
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
    await settle(p);
    await tap(p, '[data-view-tab="more"]');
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
    await settle(p, 400);
    expect(new URL(p.url()).searchParams.get("graph")).toBe(chosen);
    await context.close();

    const { page: s, context: other } = await page("/?ws=alpha&view=tasks&settings=statuses");
    await s.locator("[data-settings-content] [data-settings-workspace-picker] button").tap();
    await s.getByRole("option", { name: /beta/ }).tap();
    await expect.poll(() => new URL(s.url()).searchParams.get("settings-ws")).toBe("beta");
    await s.reload();
    await s.locator("[data-settings-content]").waitFor();
    await settle(s, 400);
    expect(new URL(s.url()).searchParams.get("settings-ws")).toBe("beta");
    expect(await s.locator("[data-settings-content] [data-settings-workspace-picker]").innerText()).toContain("beta");
    await other.close();
  }, 60_000);

  it("the workspace sheet", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, '[data-workspace-switcher="bar"]');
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
    await settle(p);
    // One tap closes the sheet AND opens Settings: Settings' entry must land after the
    // sheet's has gone, or the sheet's pop would take Settings with it.
    await tap(p, "[data-more-settings]");
    await settle(p, 700);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    expect(await count(p, '[data-sheet="more-views"]')).toBe(0);
    await tap(p, '[data-settings-category="statuses"]');
    await settle(p, 600);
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
    await settle(p, 600);
    await tap(p, '[data-view-tab="more"]');
    await settle(p);
    expect(await overlayIds(p)).toBe(1);
    await tap(p, '[data-sheet="more-views"] button[aria-label="Close"]');
    await settle(p, 600);
    expect(await overlayIds(p)).toBe(0);
    // One Back is one page: Graph → Tasks, not Graph → Graph.
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it("a view chosen in the More sheet: the sheet closes first, and Back returns to the page before", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, '[data-view-tab="more"]');
    await settle(p);
    await tap(p, '[data-more-view="graph"]');
    await settle(p, 700);
    expect(viewOf(p)).toBe("graph");
    expect(await overlayIds(p)).toBe(0);
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    expect(await count(p, '[data-sheet="more-views"]')).toBe(0);
    await context.close();
  }, 30_000);

  it("a filter chosen inside an open menu survives the menu closing, by Back or from the UI", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, 'button[aria-label="Add a filter"]');
    await settle(p);
    await p.getByRole("option", { name: /Priority/ }).first().tap();
    await settle(p);
    await p.getByRole("option", { name: /Medium/ }).first().tap();
    await settle(p, 500);
    expect(new URL(p.url()).searchParams.getAll("priority")).toEqual(["medium"]);
    expect(await overlayIds(p)).toBe(1);
    await back(p);
    expect(await count(p, "[data-radix-popper-content-wrapper] [role=dialog]")).toBe(0);
    expect(new URL(p.url()).searchParams.getAll("priority")).toEqual(["medium"]);
    // …and closed from the UI (Escape): the entry it steps back to is rewritten too.
    await tap(p, 'button[aria-label="Edit Priority filter"]');
    await settle(p);
    await p.getByRole("option", { name: /Medium/ }).first().tap();
    await settle(p, 300);
    await p.keyboard.press("Escape");
    await settle(p, 600);
    expect(await count(p, "[data-radix-popper-content-wrapper] [role=dialog]")).toBe(0);
    expect(new URL(p.url()).searchParams.getAll("priority")).toEqual([]);
    await p.reload({ waitUntil: "networkidle" });
    expect(new URL(p.url()).searchParams.getAll("priority")).toEqual([]);
    await context.close();
  }, 30_000);

  it.skipIf(!detailSheetWired)("[task-list overlay] a fresh tab: open a task, Back closes the sheet and stays in the app", async () => {
    const { page: p, context } = await page("/");
    await tap(p, '[data-testid="task-row"]');
    await settle(p, 800);
    expect(await count(p, "[data-detail-overlay]")).toBe(1);
    await back(p);
    expect(p.url().startsWith(origin)).toBe(true);
    expect(await count(p, "[data-detail-overlay]")).toBe(0);
    await context.close();
  }, 30_000);

  it.skipIf(!detailSheetWired)("[task-list overlay] Tasks → Graph → Tasks → open a task: Back closes the sheet and the page stays Tasks", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tapView(p, "graph");
    await settle(p, 600);
    await tap(p, '[data-view-tab="tree"]');
    await settle(p, 600);
    await tap(p, '[data-testid="task-row"]');
    await settle(p, 800);
    expect(await count(p, "[data-detail-overlay]")).toBe(1);
    await back(p);
    expect(await count(p, "[data-detail-overlay]")).toBe(0);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it.skipIf(!detailSheetWired)("[task-list overlay] a desk: going to another view from the palette with the task drawer open closes the drawer first; Back returns to Tasks", async () => {
    const { page: p, context } = await page("/?view=tasks", DESK);
    await p.locator('[data-testid="task-row"]').first().click();
    await settle(p, 800);
    expect(await count(p, "[data-detail-overlay]")).toBe(1);
    // The palette opens over the drawer; its command closes the palette and navigates while
    // the drawer is still open underneath — the drawer's entry must be stepped past first.
    await p.keyboard.press("ControlOrMeta+k");
    await settle(p, 400);
    await p.keyboard.type("Go to Graph");
    await settle(p, 300);
    await p.keyboard.press("Enter");
    await settle(p, 900);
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
    await settle(p, 500);
    expect(await count(p, "[data-queue-row-menu]")).toBe(1);
    await back(p);
    expect(await count(p, "[data-queue-row-menu]")).toBe(0);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);

  it.skipIf(!rowMenuWired || !detailSheetWired)("[task-list overlay] the row menu's Open hands over to the sheet: one Back closes the sheet, the next leaves the page", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks");
    await tapView(p, "graph");
    await settle(p, 600);
    await tap(p, '[data-view-tab="tree"]');
    await settle(p, 600);
    await tap(p, 'button[aria-label^="Actions for"]');
    await settle(p);
    // One tap closes the menu and opens the sheet: the sheet's entry must land after the
    // menu's is gone (lib/back-to-close.ts, `whenHistoryIsFree`).
    await tap(p, '[data-queue-row-menu] [data-menu-item="open"]');
    await settle(p, 800);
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
    await settle(p, 600);
    if ((await count(p, '[data-member-actions="ALP-6"]')) === 0) {
      await p.getByRole("button", { name: /October cut/ }).first().tap();
      await settle(p, 600);
    }
    const before = p.url();
    await tap(p, '[data-member-actions="ALP-6"]');
    await settle(p);
    await tap(p, '[role=menu] [data-menu-item="open"]');
    await settle(p, 800);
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
    await settle(p, 800);
    await tap(p, "[data-graph-view]");
    await settle(p);
    expect(await count(p, "[data-graph-view-options]")).toBe(1);
    expect(await overlayIds(p)).toBe(1);
    await tap(p, '[data-view-option="frontier"]');
    await settle(p, 500);
    // The graph wrote its state onto the address, and the menu's entry is still the entry.
    expect(new URL(p.url()).searchParams.get("graph")).toBeTruthy();
    expect(await overlayIds(p)).toBe(1);
    // Closed from the UI: its entry comes out, so one Back is one page.
    await p.keyboard.press("Escape");
    await settle(p, 600);
    expect(await count(p, "[data-graph-view-options]")).toBe(0);
    expect(await overlayIds(p)).toBe(0);
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    // …and phone Back closes the menu itself.
    await tapView(p, "graph");
    await settle(p, 800);
    await tap(p, "[data-graph-view]");
    await settle(p);
    await back(p);
    expect(await count(p, "[data-graph-view-options]")).toBe(0);
    expect(viewOf(p)).toBe("graph");
    await context.close();
  }, 30_000);

  it("Settings on a desk: Back while a label is still being typed commits it and asks, rather than dropping it", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks", DESK);
    await p.locator('[data-nav-item="view:graph"]').click();
    await settle(p, 600);
    await p.keyboard.press("ControlOrMeta+k");
    await settle(p, 300);
    await p.keyboard.type("Settings: Statuses");
    await p.keyboard.press("Enter");
    await settle(p, 900);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    // Typed, never committed: focus is still in the field when Back is pressed.
    await p.getByRole("textbox", { name: "Label for todo" }).fill("Ready to start");
    await back(p);
    expect(await count(p, "[data-settings-dialog]")).toBe(1);
    expect(await count(p, "[data-confirm-dialog]")).toBe(1);
    await p.getByRole("button", { name: "Keep editing" }).click();
    await settle(p, 400);
    expect(await p.getByRole("textbox", { name: "Label for todo" }).inputValue()).toBe("Ready to start");
    // Back again asks again; Discard closes Settings and leaves no dead Back step.
    await back(p);
    expect(await count(p, "[data-confirm-dialog]")).toBe(1);
    await p.getByRole("button", { name: "Discard changes" }).click();
    await settle(p, 700);
    expect(await count(p, "[data-settings-dialog]")).toBe(0);
    expect(viewOf(p)).toBe("graph");
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 45_000);

  it("a task's dependencies dialog, Graph's Epics picker, and a status card's ⋯ menu in Settings", async () => {
    const tasks = await page("/?ws=beta&view=tasks");
    await tap(tasks.page, ".staple-dep-badge");
    await settle(tasks.page, 600);
    expect(await count(tasks.page, '[data-testid="dependencies-dialog"]')).toBe(1);
    await back(tasks.page);
    expect(await count(tasks.page, '[data-testid="dependencies-dialog"]')).toBe(0);
    expect(viewOf(tasks.page)).toBe("tasks");
    await tasks.context.close();

    const graph = await page("/?ws=beta&view=graph");
    await settle(graph.page, 500);
    await tap(graph.page, "[data-graph-more]");
    await settle(graph.page);
    await tap(graph.page, "[data-epic-picker]");
    await settle(graph.page);
    expect(await count(graph.page, 'input[aria-label="Search epics"]')).toBe(1);
    await back(graph.page);
    expect(await count(graph.page, 'input[aria-label="Search epics"]')).toBe(0);
    expect(viewOf(graph.page)).toBe("graph");
    await graph.context.close();

    const settings = await page("/?ws=alpha&view=tasks&settings=statuses&settings-ws=alpha");
    await settle(settings.page, 800);
    await tap(settings.page, '[data-vocabulary-more="todo"]');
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
    await settle(p, 800);
    const row = await p.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Settings categories"]')!;
      const labs = nav.querySelector('[data-settings-category="labs"]')!;
      const list = nav.getBoundingClientRect();
      const box = labs.getBoundingClientRect();
      return { focused: document.activeElement === labs, inView: box.top >= list.top && box.bottom <= list.bottom };
    });
    expect(row).toEqual({ focused: true, inView: true });
    await context.close();
  });

  it("Settings on a phone with no workspace chosen: the page's picker shows its whole prompt", async () => {
    const { page: p, context } = await page("/?view=tasks&settings=statuses");
    await settle(p, 800);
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
    await settle(p, 600);
    await tap(p, '[data-view-tab="more"]');
    await settle(p);
    await tap(p, "[data-more-settings]");
    await settle(p, 700);
    await tap(p, '[data-settings-category="statuses"]');
    await settle(p, 800);
    await p.getByRole("textbox", { name: "Label for todo" }).fill("Ready to start");
    await settle(p, 300);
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
    await settle(p, 500);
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
    await settle(p, 700);
    expect(await count(p, "[data-settings-dialog]")).toBe(0);
    expect(new URL(p.url()).searchParams.has("settings")).toBe(false);
    expect(viewOf(p)).toBe("graph");
    expect(await overlayIds(p)).toBe(0);
    await back(p);
    expect(viewOf(p)).toBe("tasks");
    // Clean, Back closes Settings at once, as before.
    await tap(p, '[data-view-tab="more"]');
    await settle(p);
    await tap(p, "[data-more-settings]");
    await settle(p, 700);
    await back(p);
    expect(await count(p, "[data-settings-dialog]")).toBe(0);
    expect(await count(p, "[data-confirm-dialog]")).toBe(0);
    expect((p as Page & { errors: string[] }).errors).toEqual([]);
    await context.close();
  }, 45_000);

  it.skipIf(!milestoneMenuWired)("[task-list overlay] a milestone member's menu", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=milestones");
    await settle(p, 500);
    // A phone lists the milestones first; the plan (and its members) is one tap in.
    if ((await count(p, '[data-member-actions="ALP-6"]')) === 0) {
      await p.getByRole("button", { name: /October cut/ }).first().tap();
      await settle(p, 600);
    }
    await tap(p, '[data-member-actions="ALP-6"]');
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
    await settle(p);
    expect(await count(p, "[data-queue-row-menu]")).toBe(1);
    await back(p);
    expect(await count(p, "[data-queue-row-menu]")).toBe(0);
    expect(viewOf(p)).toBe("tasks");
    await context.close();
  }, 30_000);
});

describe.skipIf(Boolean(reason))("the shell, measured", () => {
  /**
   * A control's TOUCH target as a finger meets it: the span around its centre where the
   * browser's hit test lands on it, a pseudo-element's area included and whatever covers or
   * clips it excluded. Quarter-pixel steps, so the span is within 0.25px of each true edge.
   */
  const target = (p: Page, selector: string, index = 0) =>
    p.evaluate(([selector, index]) => {
      const el = document.querySelectorAll(selector)[index];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const on = (x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        return !!hit && (el === hit || el.contains(hit) || (el instanceof HTMLInputElement && [...(el.labels ?? [])].some((label) => label.contains(hit))));
      };
      const reach = (dx: number, dy: number) => {
        let d = 0;
        while (d < 60 && on(cx + dx * (d + 0.25), cy + dy * (d + 0.25))) d += 0.25;
        return d;
      };
      return { w: reach(-1, 0) + reach(1, 0) + 0.25, h: reach(0, -1) + reach(0, 1) + 0.25, drawnH: r.height };
    }, [selector, index] as const);
  /** Drag the Graph's canvas with a finger until `selector`'s right edge is 90px inside the pane. */
  const dragIntoView = async ({ page: p, context }: { page: Page; context: BrowserContext }, selector: string) => {
    const at = (await p.locator(selector).boundingBox())!;
    const pane = (await p.locator(".react-flow__pane").boundingBox())!;
    const y = pane.y + 50;
    const from = pane.x + pane.width - 20;
    const shift = at.x + at.width - (pane.x + pane.width - 90);
    if (shift <= 0) return;
    const cdp = await context.newCDPSession(p);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from, y }] });
    for (let step = 1; step <= 10; step++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from - (shift * step) / 10, y }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle(p, 300);
  };
  const atLeast44 = async (p: Page, selector: string, index = 0) => {
    const t = await target(p, selector, index);
    expect(t, selector).not.toBeNull();
    expect(Math.min(t!.w, t!.h), `${selector} ${JSON.stringify(t)}`).toBeGreaterThanOrEqual(43.75);
    return t!;
  };

  it("the views' small controls are 44px targets on a phone, and keep their drawn size", async () => {
    const queue = await page("/?ws=alpha&view=queue");
    expect((await atLeast44(queue.page, "[data-queue-next-open]")).drawnH).toBeLessThan(30);
    await queue.context.close();

    const tasks = await page("/?ws=beta&view=tasks");
    await settle(tasks.page, 400);
    const phoneBadges = await count(tasks.page, ".staple-dep-badge");
    expect(phoneBadges).toBeGreaterThanOrEqual(2);
    for (let index = 0; index < phoneBadges; index++) expect((await atLeast44(tasks.page, ".staple-dep-badge", index)).drawnH).toBe(20);
    await tasks.context.close();

    const graph = await page("/?ws=beta&view=graph");
    await settle(graph.page, 600);
    for (const selector of ['[data-graph-zoom] button[aria-label="Zoom in"]', '[data-graph-zoom] button[aria-label="Zoom out"]', '[data-graph-fit]']) await atLeast44(graph.page, selector);
    // The epic's box is wider than a phone and its chevron sits at the right end.
    await dragIntoView(graph, '[aria-label="collapse BET-7"]');
    expect((await atLeast44(graph.page, '[aria-label="collapse BET-7"]')).drawnH).toBeLessThan(20);
    await graph.page.locator('[aria-label="collapse BET-7"]').tap();
    await settle(graph.page, 600);
    expect((await atLeast44(graph.page, '[aria-label="expand BET-7"]')).drawnH).toBeLessThan(20);
    await graph.context.close();

    // The old Estimates address opens Analytics on its Estimates lens, for the same workspace.
    const estimates = await page("/?ws=alpha&view=estimate-accuracy");
    await settle(estimates.page, 600);
    expect(await estimates.page.locator("[data-analytics]").getAttribute("data-lens")).toBe("estimates");
    expect(await estimates.page.locator("[data-workspace-filter]").getAttribute("aria-label")).toBe("Workspace: alpha");
    expect(new URL(estimates.page.url()).searchParams.get("view")).toBe("analytics");
    await estimates.context.close();

    // Nothing is collected on this machine: the Usage dashboard shows the compact plan-limits setup action.
    const usage = await page("/?view=budget");
    await usage.page.locator("[data-budget-settings]").scrollIntoViewIfNeeded();
    expect((await atLeast44(usage.page, "[data-budget-settings]")).drawnH).toBeLessThan(40);
    await usage.context.close();

    // A switch in Settings (This machine): the line it sits on is the target.
    const machine = await page("/?view=tasks&settings=machine");
    await settle(machine.page, 600);
    // DELIBERATELY CHANGED: the switch is the page blocks' button (it was a checkbox); still a 44px target.
    await atLeast44(machine.page, '[data-settings-content] button[role="switch"]');
    await machine.context.close();

    // A desk with a mouse keeps every one of them at its drawn size.
    const heights = async (path: string, selectors: string[]) => {
      const { page: d, context } = await page(path, DESK);
      await settle(d, 400);
      const out = await d.evaluate((list) => list.map((sel) => Math.round(document.querySelector(sel)!.getBoundingClientRect().height)), selectors);
      await context.close();
      return out;
    };
    // The rail's toggle is 32px, the switcher on a desk is the rail's head (36px), and a rail
    // row is 28px.
    expect(
      await heights("/?ws=alpha&view=queue", [
        "[data-queue-next-open]",
        "[data-nav-toggle]",
        '[data-workspace-switcher="head"]',
        '[data-nav-item="view:tree"]',
      ]),
    ).toEqual([24, 32, 36, 28]);
    expect((await heights("/?view=budget", ["[data-budget-settings]"]))[0]).toBeLessThanOrEqual(32);
    expect((await heights("/?ws=alpha&view=estimate-accuracy", ["[data-workspace-filter]"]))[0]).toBeLessThanOrEqual(32);
  }, 60_000);

  /** The sheet as a finger meets it: every control a 44px target, nothing behind a scroll. Answers its height. */
  const measureSheet = async (p: Page, name: string) => {
    const sheet = `[data-sheet="${name}"]`;
    const controls = `${sheet} :is(button, a, [role=option])`;
    for (let index = 0; index < (await count(p, controls)); index++) await atLeast44(p, controls, index);
    expect(await p.locator(`${sheet} .staple-momentum`).evaluate((body) => body.scrollHeight - body.clientHeight), "hidden").toBe(0);
    return p.locator(sheet).evaluate((el) => Math.round(el.getBoundingClientRect().height));
  };
  const drawn = (p: Page, selector: string) => p.locator(selector).evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height));
  const PHONES = [{ width: 390, height: 844 }, { width: 390, height: 664 }, { width: 320, height: 568 }];

  it("More fits every phone without scrolling, as tall with two live runs as with one", async () => {
    for (const live of [0, 1, 2]) {
      const agents = Array.from({ length: live }, (_, n) => startAgents(`agent-${n}`));
      try {
        for (const viewport of PHONES) {
          const { page: p, context } = await page("/?ws=alpha&view=tasks", { ...PHONE, viewport });
          await tap(p, '[data-view-tab="more"]');
          await p.locator('[data-more-view="queue"] .font-mono').waitFor();
          if (live > 0) await p.locator('[data-more-view="autopilot"] [data-run-dot]').waitFor();
          await settle(p);
          // The year's Wrapped has a row of its own in the second half of December.
          const wrapped = 44 * (await count(p, "[data-more-wrapped]"));
          expect((await measureSheet(p, "more-views")) - wrapped, JSON.stringify({ live, ...viewport })).toBe(live > 0 ? 385 : 377);
          expect(await drawn(p, "[data-more-views] button")).toEqual([44, live > 0 ? 52 : 44, 52, 44]);
          expect(await drawn(p, "[data-more-tiles] button")).toEqual([56, 56, 56, 56, 56]);
          expect(await drawn(p, "[data-more-theme]")).toEqual([32]);
          const cut = await p.locator("[data-more-tiles] button > span:last-child").evaluateAll((names) => names.filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent));
          expect(cut).toEqual([]);
          await context.close();
        }
      } finally {
        for (const { end } of agents) end();
      }
    }
  }, 60_000);

  it("the top bar holds the run chip, search and New task at 320px on All workspaces, and the word when the server is gone", async () => {
    const agents = [startAgents("one"), startAgents("two")];
    try {
      const { page: p, context } = await page("/?view=tasks", { ...PHONE, viewport: PHONES[2]! });
      await p.locator("[data-run-chip]").waitFor();
      const edges = () => p.locator("[data-app-bar] :is([data-workspace-switcher], [data-run-chip], [data-phone-connection] > span, [data-bar-search], [data-bar-new-task])").evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map(({ left, right }) => [left, right]));
      const apart = async (controls: number) => {
        const all = await edges();
        expect(all).toHaveLength(controls);
        for (const [index, [left, right]] of all.entries()) {
          expect(left).toBeGreaterThanOrEqual(index === 0 ? 0 : all[index - 1]![1]!);
          expect(right).toBeLessThanOrEqual(320);
        }
      };
      await apart(4);
      for (const control of ["[data-run-chip]", "[data-bar-search]", "[data-bar-new-task]"]) await atLeast44(p, control);
      expect(await drawn(p, "[data-run-chip]")).toEqual([32]);
      expect(await p.locator("[data-run-chip]").innerText()).toBe("2");
      expect(await p.locator("[data-run-chip]").getAttribute("aria-label")).toBe("Autopilot, 2 live");
      await tap(p, "[data-run-chip]");
      await settle(p);
      await measureSheet(p, "runs");
      expect(await drawn(p, "[data-runs-scope]")).toEqual([52, 52]);
      await tap(p, '[data-sheet="runs"] button[aria-label="Close"]');
      await settle(p);
      // The server stops answering: the word takes the chip's place, and goes at the first answer.
      const kept = await p.locator("[data-bar-search]").boundingBox();
      await context.route("**/api/poll**", (route) => route.abort());
      await p.locator("[data-phone-connection]", { hasText: "Reconnecting" }).waitFor({ timeout: 15_000 });
      expect(await count(p, "[data-run-chip]")).toBe(0);
      await apart(4);
      expect(await p.locator("[data-bar-search]").boundingBox()).toEqual(kept);
      await context.unroute("**/api/poll**");
      await p.locator("[data-run-chip]").waitFor({ timeout: 15_000 });
      expect(await p.locator("[data-phone-connection]").textContent()).toBe("");
      await context.close();
    } finally {
      for (const { end } of agents) end();
    }
  }, 60_000);

  it("the run chip's sheet is 278px with one scope and 434px with four", async () => {
    for (const [scopes, height] of [[1, 278], [4, 434]] as const) {
      const agents = Array.from({ length: scopes }, (_, n) => startAgents(`agent-${n}`));
      try {
        const { page: p, context } = await page("/?ws=alpha&view=tasks", { ...PHONE, viewport: PHONES[2]! });
        await p.locator("[data-run-chip]").tap();
        await p.locator("[data-runs-next]").waitFor();
        await settle(p);
        expect(await measureSheet(p, "runs")).toBe(height);
        await context.close();
      } finally {
        for (const { end } of agents) end();
      }
    }
  }, 30_000);

  it("the workspace sheet is 44px rows, its explanation read out and not drawn", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks", { ...PHONE, viewport: PHONES[2]! });
    await tap(p, '[data-workspace-switcher="bar"]');
    await settle(p);
    await measureSheet(p, "workspaces");
    // All workspaces, the two workspaces, Add workspace and Manage workspaces.
    expect(await drawn(p, '[data-sheet="workspaces"] [role=option]')).toEqual([44, 44, 44, 44, 44]);
    const description = p.locator(`[id="${await p.locator('[data-sheet="workspaces"]').getAttribute("aria-describedby")}"]`);
    expect(await description.textContent()).toContain("Pick what the lists and pages show.");
    expect((await description.boundingBox())!.height).toBeLessThanOrEqual(1);
    await context.close();
  }, 30_000);

  it("a tablet's desk layout under a finger: the rail's controls and the rows' small controls are 44px targets", async () => {
    const { page: p, context } = await page("/?ws=beta&view=tasks", TABLET);
    await settle(p, 400);
    // A tablet starts with the narrow rail: its icons, its head and the top bar's scope crumb
    // keep their drawn size and are 44px targets through an invisible hit area.
    for (const control of [
      "[data-nav-toggle]",
      "[data-top-search]",
      "[data-top-new-task]",
      '[data-workspace-switcher="crumb"]',
      '[data-workspace-switcher="head"]',
      '[data-nav-item="view:tree"]',
      '[data-filter-add]',
      '[data-filter-preset="mine"]',
      'button[aria-label="Group tasks"]',
    ]) {
      await atLeast44(p, control);
    }
    await atLeast44(p, 'button[aria-label="Actions for BET-4"]');
    // The disclosure keeps its drawn 16px and a 44px target — expanded as well as collapsed
    // (the button used to rotate, turning a 16×44 box into a 44×16 one).
    const chevron = '.staple-row-chevron[aria-label$="BET-7"]';
    expect((await atLeast44(p, chevron)).drawnH).toBe(16);
    await p.locator(chevron).tap();
    await settle(p, 400);
    expect((await atLeast44(p, chevron)).drawnH).toBe(16);
    if ((await p.locator(chevron).getAttribute("data-expanded")) !== "true") {
      await p.locator(chevron).tap();
      await settle(p, 400);
    }
    // Every badge, the two side by side on BET-8's row included.
    expect(await count(p, '.staple-row:has([aria-label="Actions for BET-8"]) .staple-dep-badge')).toBe(2);
    const badges = await count(p, ".staple-dep-badge");
    for (let index = 0; index < badges; index++) expect((await atLeast44(p, ".staple-dep-badge", index)).drawnH).toBe(20);
    await context.close();

    // The Graph frames a tablet at zoom 1, where its handles are drawn smallest.
    const graph = await page("/?ws=beta&view=graph", TABLET);
    await settle(graph.page, 800);
    await dragIntoView(graph, '[aria-label="collapse BET-7"]');
    expect((await atLeast44(graph.page, '[aria-label="collapse BET-7"]')).drawnH).toBeLessThan(20);
    await graph.page.locator('[aria-label="collapse BET-7"]').tap();
    await settle(graph.page, 600);
    expect((await atLeast44(graph.page, '[aria-label="expand BET-7"]')).drawnH).toBeLessThan(20);
    await graph.context.close();
  }, 30_000);

  it("phone search takes the header row: nothing wider than the screen, nothing scrolled sideways", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, 'button[aria-label="Search tasks"]');
    await settle(p);
    await p.keyboard.type("login");
    await settle(p);
    const m = await p.evaluate(() => {
      const field = document.querySelector("[data-filter-search]")!.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth,
        sideways: Array.from(document.querySelectorAll("body *")).filter((e) => e.scrollLeft !== 0).length,
        field: [Math.round(field.left), Math.round(field.right), Math.round(field.height)],
      };
    });
    expect(m.scrollWidth).toBeLessThanOrEqual(m.innerWidth);
    expect(m.sideways).toBe(0);
    expect(m.field[0]).toBeGreaterThanOrEqual(0);
    expect(m.field[1]).toBeLessThanOrEqual(390);
    expect(m.field[2]).toBeGreaterThanOrEqual(44);
    await context.close();
  }, 30_000);

  it("after a quick filter is tapped at the end of the strip, the strip is back at its start with the lit chip and Clear all on screen", async () => {
    const { page: p, context } = await page("/?view=tasks");
    const strip = p.locator("[data-filter-chips]");
    await strip.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    expect(await strip.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    await tap(p, '[data-filter-preset="unassigned"]');
    await settle(p, 500);
    const m = await p.evaluate(() => {
      const t = document.querySelector("[data-filter-chips]")!;
      const box = (s: string) => {
        const r = t.querySelector(s)!.getBoundingClientRect();
        return [Math.round(r.left), Math.round(r.right)];
      };
      return { scrollLeft: t.scrollLeft, lit: box('[data-filter-preset="unassigned"]'), clear: box("[data-filter-clear]") };
    });
    expect(m.scrollLeft).toBe(0);
    expect(m.lit[0]).toBeGreaterThanOrEqual(0);
    expect(m.clear[1]).toBeLessThanOrEqual(390);
    await context.close();
  }, 30_000);

  it("the desktop switcher answers the keyboard without a search box: current first, Up wraps through the footer, Home/End, Enter switches, Escape closes", async () => {
    const { page: p, context } = await page("/?view=tasks", DESK);
    // A workspace row answers with its slug, a footer row with its verb ("footer:add", "footer:manage").
    const selected = () =>
      p.evaluate(() => {
        const item = document.querySelector("[data-workspace-list] [cmdk-item][data-selected=true]");
        const footer = item?.getAttribute("data-switcher-footer");
        return footer ? `footer:${footer}` : item?.getAttribute("data-workspace-option");
      });
    // The desk's switcher is the rail's head.
    await p.locator('[data-workspace-switcher="head"]').focus();
    await p.keyboard.press("Enter");
    await settle(p, 300);
    expect(await selected()).toBe("");
    // Up wraps to the list's last option: the footer's Manage workspaces, under Add workspace….
    await p.keyboard.press("ArrowUp");
    expect(await selected()).toBe("footer:manage");
    await p.keyboard.press("ArrowUp");
    expect(await selected()).toBe("footer:add");
    await p.keyboard.press("ArrowUp");
    expect(await selected()).toBe("beta");
    await p.keyboard.press("Home");
    expect(await selected()).toBe("");
    await p.keyboard.press("End");
    expect(await selected()).toBe("footer:manage");
    await p.keyboard.press("ArrowDown");
    await p.keyboard.press("ArrowDown");
    expect(await selected()).toBe("alpha");
    await p.keyboard.press("Enter");
    await settle(p, 500);
    expect(new URL(p.url()).searchParams.get("ws")).toBe("alpha");
    // Reopened on a workspace, the list starts on that workspace.
    await p.locator('[data-workspace-switcher="head"]').focus();
    await p.keyboard.press("Enter");
    await settle(p, 300);
    expect(await selected()).toBe("alpha");
    await p.keyboard.press("Escape");
    await settle(p, 300);
    expect(await count(p, "[data-workspace-popover]")).toBe(0);
    await context.close();
  }, 30_000);

  it("the Graph shows the chosen workspace, not the whole hub", async () => {
    // alpha has no dependencies of its own; beta does.
    const alpha = await page("/?ws=alpha&view=graph");
    await settle(alpha.page, 500);
    expect(await count(alpha.page, ".react-flow__node")).toBe(0);
    expect(await alpha.page.locator("main").innerText()).toContain("No dependencies yet");
    await alpha.context.close();
    const all = await page("/?view=graph");
    await settle(all.page, 500);
    expect(await count(all.page, ".react-flow__node")).toBeGreaterThan(0);
    await all.context.close();
  }, 30_000);

  it("a Graph the filters emptied says so in the words the task list uses, with the fixes beside it", async () => {
    const { page: p, context } = await page("/?ws=beta&view=graph");
    await settle(p, 500);
    await tap(p, '[data-filter-preset="high-priority"]');
    await settle(p, 600);
    expect(await count(p, "[data-filter-empty-explained]")).toBe(1);
    expect(await p.locator("[data-filter-empty]").innerText()).toContain("No dependencies match these filters");
    // One fix per filter worth removing; the filter bar's own Clear all is not repeated beside them.
    expect(await count(p, "[data-filter-explanation-action]")).toBeGreaterThan(0);
    expect(await count(p, "[data-filter-explanation-clear]")).toBe(0);
    await context.close();
  }, 30_000);

  it("the quick filters and the Filter button appear only where they narrow something", async () => {
    for (const [view, expected] of [
      ["tasks", true],
      ["graph", true],
      ["queue", false],
      ["milestones", false],
      ["estimate-accuracy", false],
      ["budget", false],
    ] as const) {
      const { page: p, context } = await page(`/?ws=alpha&view=${view}`);
      expect(await count(p, "[data-filter-chips]"), view).toBe(expected ? 1 : 0);
      expect(await count(p, "[data-filter-add]"), view).toBe(expected ? 1 : 0);
      await context.close();
    }
  }, 60_000);

  // DELIBERATELY CHANGED: a phone edits statuses in the desk's rows (no card per entry), with
  // controls at the desk's drawn size and 44px touch targets through their invisible area.
  it("a phone edits statuses in the same rows: desk-size controls, 44px targets, nothing off the side", async () => {
    const { page: p, context } = await page("/?view=tasks&settings=statuses&settings-ws=alpha");
    await settle(p, 600);
    const m = await p.evaluate(() => {
      const pane = document.querySelector("[data-settings-content]")!;
      const box = (s: string) => {
        const r = document.querySelector(s)!.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) };
      };
      return {
        cards: document.querySelectorAll("[data-vocabulary-card]").length,
        label: box('input[aria-label="Label for todo"]'),
        more: box('[data-vocabulary-more="todo"]'),
        overflow: pane.scrollWidth - pane.clientWidth,
      };
    });
    expect(m.cards).toBe(0);
    expect(m.label.h).toBeLessThan(40);
    expect(m.more.h).toBeLessThan(40);
    expect(m.more.right).toBeLessThanOrEqual(390);
    expect(m.overflow).toBeLessThanOrEqual(1);
    // 44px wide; as tall as its 36px row, which is the touch target in a list of rows.
    const more = await target(p, '[data-vocabulary-more="todo"]');
    expect(more!.w).toBeGreaterThanOrEqual(43.75);
    expect(more!.h).toBeGreaterThanOrEqual(35.75);
    await context.close();
  }, 30_000);

  it("All workspaces never asks for one workspace's settings without naming it", async () => {
    const context = await browser.newContext(DESK);
    const p = await context.newPage();
    const reads: string[] = [];
    p.on("request", (request) => {
      if (request.url().includes("/api/settings")) reads.push(request.url());
    });
    await p.goto(`${origin}/?view=tasks&token=${token}`, { waitUntil: "networkidle" });
    await settle(p, 500);
    expect(reads.length).toBeGreaterThan(0);
    // Each read names its workspace, or asks for every workspace's at once (`all=1`).
    for (const url of reads) {
      const params = new URL(url).searchParams;
      expect(params.get("ws") || params.get("all") === "1", url).toBeTruthy();
    }
    await context.close();
  }, 30_000);

  it("saving a setting reloads the page's data once, not once for the write and again for the poll", async () => {
    const { page: p, context } = await page("/?ws=alpha&view=tasks&settings=statuses", DESK);
    await p.waitForTimeout(1800);
    const reads: string[] = [];
    p.on("request", (request) => {
      if (request.url().includes("/api/issues")) reads.push(request.url());
    });
    const label = p.getByRole("textbox", { name: "Label for todo" });
    await label.fill("Ready to start");
    await label.press("Enter");
    // DELIBERATELY CHANGED: the Statuses footer names its button "Save".
    await p.getByRole("button", { name: "Save", exact: true }).click();
    // Past two poll intervals: a second reload would have happened by now.
    await p.waitForTimeout(4000);
    expect(reads).toHaveLength(1);
    await context.close();
  }, 30_000);
});
