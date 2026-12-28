/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE LISTS OF THE RAIL, OPENED ON DEMAND: the live runs under Autopilot, and the projects under Tasks, in a real browser against the real server: what
 * a string render cannot see. How tall the list gets, the menu beside the rail, the keys, and what
 * happens to the order and the focus when runs start, change and end under someone's hands.
 *
 * Every run is on an epic of its own, so each is one line; `runs[0]` is the oldest and the lines
 * read newest first.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-rail-runs");
const OPEN_KEY = "staple:rail:autopilot-open:v1";

let home: string;
let dbPath: string;
let ui: UiHandle;
let browser: Browser;

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-rail-runs-"));
  process.env.STAPLE_HOME = home;
  const ws = initWorkspace({ global: true, slug: "rail" });
  dbPath = ws.dbPath;
  const ready = ws.store.createIssue({ title: "Ready to take", status: "todo" }).identifier;
  ws.store.queue().enqueue(ready, {}, "setup");
  ws.store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: dbPath });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const DESK = { viewport: { width: 1280, height: 800 } } satisfies BrowserContextOptions;
const TABLET = { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true } satisfies BrowserContextOptions;

interface LiveRun {
  id: string;
  /** When it started, at the latest. */
  at: number;
  stop: () => void;
  pause: () => void;
}

let made = 0;
/** `count` live runs, and `start` for one more, all stopped after `work`. */
async function withRuns(count: number, work: (runs: LiveRun[], start: () => LiveRun) => Promise<void>): Promise<void> {
  const { store } = openWorkspace(dbPath);
  const runs: LiveRun[] = [];
  const start = () => {
    const n = (made += 1);
    const scope = store.createIssue({ title: `Epic ${n}`, kind: "epic" }).identifier;
    store.createIssue({ title: `Epic ${n}: a ticket`, parent: scope, status: "todo" });
    // The list is newest first: two runs of one millisecond would stand in the order of their random ids.
    for (const last = runs.at(-1)?.at ?? 0; Date.now() <= last + 1; );
    const { id } = store.runs().start({ actor: `worker-${n}`, scope });
    const run = { id, at: Date.now(), stop: () => void store.runs().stop(id, "tester"), pause: () => void store.runs().setState(id, "paused", "tester") };
    runs.push(run);
    return run;
  };
  try {
    for (let i = 0; i < count; i += 1) start();
    await work([...runs], start);
  } finally {
    for (const run of runs) if (store.runs().get(run.id).endedAt === null) run.stop();
    store.db.close();
  }
}

/** The page on Tasks, the list as this browser left it, once `live` runs are counted and the first poll has given the page its baseline. */
async function withPage(options: BrowserContextOptions, live: number, open: boolean, work: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext(options);
  try {
    if (open) await context.addInitScript((key) => localStorage.setItem(key, "1"), OPEN_KEY);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?token=${ui.token}&view=tasks`);
    await row(page).filter({ hasText: `${live} live` }).waitFor();
    await page.waitForResponse((response) => response.url().includes("/api/poll"));
    await work(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}

const row = (page: Page) => page.locator('[data-nav-item="view:autopilot"]');
const toggle = (page: Page) => page.locator('[data-nav-list-toggle="view:autopilot"]');
const list = (page: Page) => page.locator('[data-nav-list="view:autopilot"]');
const more = (page: Page) => page.locator('[data-nav-list-more="view:autopilot"]');
const menu = (page: Page) => page.locator('[data-nav-list-menu="view:autopilot"]');
const line = (page: Page, run: LiveRun) => list(page).locator(`[data-nav-run="${run.id}"]`);
const item = (page: Page, run: LiveRun) => menu(page).locator(`[data-nav-run="${run.id}"]`);
const idsIn = (box: ReturnType<typeof list>) => box.locator("[data-nav-run]").evaluateAll((links) => links.map((link) => link.getAttribute("data-nav-run")));
const ids = (...runs: LiveRun[]) => runs.map((run) => run.id);
const openRun = (page: Page) => new URL(page.url()).searchParams.get("run");
/** What holds the focus: a run, or the part of the rail. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement;
    for (const hook of ["data-nav-run", "data-nav-list-more", "data-nav-list-toggle", "data-nav-item", "data-nav-all-runs"]) if (at?.hasAttribute(hook)) return hook === "data-nav-run" ? at.getAttribute(hook) : hook;
    return at?.tagName ?? null;
  });
/** Ctrl or Cmd and a click on `link` opens the run in a tab of its own. */
const opensTab = async (page: Page, link: ReturnType<typeof row>, run: LiveRun) => {
  // Headless Chromium now and then opens no tab for a click the page left alone: click again then.
  let opened: Page | null = null;
  for (let tries = 0; opened === null && tries < 5; tries += 1) {
    const tab = page.context().waitForEvent("page", { timeout: 3_000 }).catch(() => null);
    await link.click({ modifiers: ["ControlOrMeta"] });
    opened = await tab;
  }
  if (opened === null) throw new Error("no tab opened");
  const other = opened;
  // Read in the tab: Playwright keeps saying about:blank of one the browser opened itself.
  await expect.poll(() => other.evaluate(() => location.href)).toContain(`run=${run.id}`);
};
const WAIT = { timeout: 10_000 };

describe.skipIf(Boolean(reason))("the live runs under Autopilot", () => {
  it("start closed, open and close from the keyboard, and stay as this browser left them", async () => {
    await withRuns(3, async () => {
      await withPage(DESK, 3, false, async (page) => {
        expect(await list(page).count()).toBe(0);
        await row(page).focus();
        await page.keyboard.press("ArrowLeft");
        expect(await list(page).count()).toBe(0);
        await page.keyboard.press("ArrowRight");
        await expect.poll(() => list(page).locator("[data-nav-run]").count()).toBe(3);
        expect(await toggle(page).getAttribute("aria-expanded")).toBe("true");
        // The row keeps the focus, and the chevron is the next tab stop.
        expect(await focused(page)).toBe("data-nav-item");
        await page.keyboard.press("Tab");
        expect(await focused(page)).toBe("data-nav-list-toggle");
        await page.reload();
        await expect.poll(() => list(page).locator("[data-nav-run]").count()).toBe(3);
        await toggle(page).click();
        expect(await list(page).count()).toBe(0);
        await page.reload();
        await row(page).filter({ hasText: "3 live" }).waitFor();
        expect(await list(page).count()).toBe(0);
        // The row itself still goes to the page.
        await row(page).focus();
        await page.keyboard.press("Enter");
        await page.locator("[data-run-list]").waitFor();
        expect(openRun(page)).toBeNull();
      });
    });
  }, 40_000);

  it("never take more than five lines, and the rest open in a menu beside the rail", async () => {
    await withRuns(12, async (runs) => {
      await withPage(DESK, 12, true, async (page) => {
        expect(await idsIn(list(page))).toEqual(ids(...runs).reverse().slice(0, 4));
        // The row, 1px, five lines of 28px and the 1px between them; then Queue's two lines and Flows.
        const group = (await page.locator('[data-nav-group="agents"]').boundingBox())!;
        expect(group.height).toBeLessThanOrEqual(28 + 1 + 5 * 28 + 4 + 1 + 44 + 1 + 28);
        await more(page).click();
        await menu(page).waitFor();
        const rail = (await page.locator("[data-nav-rail]").boundingBox())!;
        const box = (await menu(page).boundingBox())!;
        expect(Math.round(box.x - rail.x - rail.width)).toBe(4);
        expect(box.width).toBe(320);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(800);
        expect(await menu(page).innerText()).toContain("8 more live runs");
        expect(await idsIn(menu(page))).toEqual(ids(...runs).reverse().slice(4));
        expect((await page.locator('[data-nav-group="agents"]').boundingBox())!.height).toBe(group.height);
      });
    });
  }, 40_000);

  it("walk, close and lead from the menu as links do", async () => {
    await withRuns(7, async (runs) => {
      const [third, second, first] = runs;
      await withPage(DESK, 7, true, async (page) => {
        await more(page).focus();
        await page.keyboard.press("Enter");
        await expect.poll(() => focused(page)).toBe(first!.id);
        for (const next of [second!.id, third!.id, "data-nav-all-runs"]) {
          await page.keyboard.press("ArrowDown");
          await expect.poll(() => focused(page)).toBe(next);
        }
        await page.keyboard.press("Escape");
        await menu(page).waitFor({ state: "detached" });
        await expect.poll(() => focused(page)).toBe("data-nav-list-more");

        // Another tab, the menu closed and this page where it was.
        await more(page).click();
        await opensTab(page, item(page, third!), third!);
        await menu(page).waitFor({ state: "detached" });
        expect(new URL(page.url()).searchParams.get("view")).toBe("tasks");

        // Back closes it and leaves the page.
        await more(page).click();
        await menu(page).waitFor();
        await expect.poll(() => page.evaluate(() => JSON.stringify(history.state) !== "null")).toBe(true);
        await page.goBack();
        await menu(page).waitFor({ state: "detached" });
        expect(new URL(page.url()).searchParams.get("view")).toBe("tasks");

        // A plain click goes there, and the run that is open stays marked though it is behind "more".
        await more(page).click();
        await item(page, third!).click();
        await expect.poll(() => openRun(page)).toBe(third!.id);
        await menu(page).waitFor({ state: "detached" });
        expect(await more(page).getAttribute("aria-label")).toBe("3 more, with the run that is open");
        expect(await row(page).getAttribute("data-child-current")).toBeNull();
        await more(page).click();
        expect(await item(page, third!).getAttribute("aria-current")).toBe("true");
        await menu(page).getByText("All runs").click();
        await expect.poll(() => openRun(page)).toBeNull();
        expect(new URL(page.url()).searchParams.get("view")).toBe("autopilot");
        await page.goBack();
        await expect.poll(() => openRun(page)).toBe(third!.id);
      });
    });
  }, 60_000);

  it("keep their order while the focus or the pointer is among them, and take the new one after", async () => {
    await withRuns(3, async ([oldest, middle, newest], start) => {
      await withPage(DESK, 3, true, async (page) => {
        await line(page, middle!).focus();
        oldest!.pause();
        // The word changes where the line stands: paused goes first only once the list is left.
        await line(page, oldest!).filter({ hasText: "Paused" }).waitFor(WAIT);
        expect(await idsIn(list(page))).toEqual(ids(newest!, middle!, oldest!));
        const added = start();
        await line(page, added).waitFor(WAIT);
        expect(await idsIn(list(page))).toEqual(ids(newest!, middle!, oldest!, added));
        expect(await focused(page)).toBe(middle!.id);
        await line(page, middle!).hover();
        await toggle(page).focus();
        expect(await idsIn(list(page))).toEqual(ids(newest!, middle!, oldest!, added));
        await page.mouse.move(900, 400);
        await expect.poll(() => idsIn(list(page))).toEqual(ids(oldest!, added, newest!, middle!));
        // The line under a still pointer ends: the list is no longer under it, and nothing is held.
        await line(page, middle!).hover();
        middle!.stop();
        await line(page, middle!).waitFor({ state: "detached", ...WAIT });
        newest!.pause();
        await expect.poll(() => idsIn(list(page)), WAIT).toEqual(ids(newest!, oldest!, added));
      });
    });
  }, 60_000);

  it("take the new order once a mouse that clicked has left, a line or \"n more\": only the keyboard's focus holds it", async () => {
    await withRuns(7, async (runs) => {
      const [first, second] = runs;
      await withPage(DESK, 7, true, async (page) => {
        expect(await idsIn(list(page))).toEqual(ids(...runs.slice(3).reverse()));
        await line(page, runs[6]!).click();
        await expect.poll(() => openRun(page)).toBe(runs[6]!.id);
        expect(await focused(page)).toBe(runs[6]!.id);
        await page.mouse.move(900, 400);
        first!.pause();
        await expect.poll(async () => (await idsIn(list(page)))[0], WAIT).toBe(first!.id);
        await more(page).click();
        await menu(page).waitFor();
        await page.mouse.click(900, 400);
        await menu(page).waitFor({ state: "detached" });
        second!.pause();
        await expect.poll(async () => (await idsIn(list(page))).slice(0, 2), WAIT).toEqual(ids(second!, first!));
      });
    });
  }, 60_000);

  it("hand the focus on when its run ends: the next line, the one before, then the row, which is the last run", async () => {
    await withRuns(4, async ([a, b, c, d], start) => {
      await withPage(DESK, 4, true, async (page) => {
        await line(page, c!).focus();
        c!.stop();
        await expect.poll(() => focused(page), WAIT).toBe(b!.id);
        await line(page, a!).focus();
        a!.stop();
        await expect.poll(() => focused(page), WAIT).toBe(b!.id);
        d!.stop();
        await expect.poll(() => list(page).count(), WAIT).toBe(0);
        expect(await toggle(page).count()).toBe(0);
        await expect.poll(() => focused(page)).toBe("data-nav-item");
        expect(new URL((await row(page).getAttribute("href"))!).searchParams.get("run")).toBe(b!.id);
        // Another starts: the row is a row again with the focus still on it, and the list as it was left.
        const next = start();
        await line(page, next).waitFor(WAIT);
        expect(await row(page).getAttribute("href")).toBeNull();
        expect(await focused(page)).toBe("data-nav-item");
      });
    });
  }, 60_000);

  it("keep the focus in the menu when a run ends, and close it for good once nothing is left behind it", async () => {
    await withRuns(7, async ([a, b, c, d], start) => {
      await withPage(DESK, 7, true, async (page) => {
        await more(page).click();
        await item(page, b!).focus();
        b!.stop();
        await expect.poll(() => focused(page), WAIT).toBe(a!.id);
        a!.stop();
        await menu(page).waitFor({ state: "detached", ...WAIT });
        // Five are left: they are all lines, and the focus is where "more" was.
        await expect.poll(() => focused(page)).toBe(c!.id);
        expect(await line(page, d!).count()).toBe(1);
        start();
        await more(page).waitFor(WAIT);
        // c was the fifth line, and is behind "more" again: so is the focus.
        await expect.poll(() => focused(page)).toBe("data-nav-list-more");
        expect(await menu(page).count()).toBe(0);
        // The page is a person's again: the menu took nothing with it.
        await page.locator('[data-nav-item="view:queue"]').click();
        await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("queue");
      });
    });
  }, 60_000);

  it("are the row itself while one is live: one press opens it at every width, or another tab", async () => {
    await withRuns(1, async ([only]) => {
      for (const width of [1280, 1024]) {
        await withPage({ viewport: { width, height: 800 } }, 1, false, async (page) => {
          expect(await toggle(page).count()).toBe(0);
          await opensTab(page, row(page), only!);
          expect(openRun(page)).toBeNull();
          await row(page).click();
          await page.locator(`[data-run-detail="${only!.id}"]`).waitFor();
          expect(openRun(page)).toBe(only!.id);
          // The narrow rail's icon is the same run, and [ keeps the focus on it from one width to the other.
          await page.locator('[data-nav-item="view:tree"]').click();
          await row(page).focus();
          await page.keyboard.press("[");
          await page.locator('[data-rail-mode="narrow"]').waitFor();
          expect(await focused(page)).toBe("data-nav-item");
          await page.keyboard.press("Enter");
          await expect.poll(() => openRun(page)).toBe(only!.id);
          await page.keyboard.press("[");
          await page.locator('[data-rail-mode="full"]').waitFor();
          expect(await focused(page)).toBe("data-nav-item");
        });
      }
    });
  }, 60_000);

  it("are thumb-sized under a finger: 44px lines and chevron, 52px rows with a second line", async () => {
    await withRuns(6, async () => {
      await withPage(TABLET, 6, false, async (page) => {
        const size = async (box: ReturnType<typeof list>) => { const { width, height } = (await box.boundingBox())!; return [width, height]; };
        expect((await size(row(page)))[1]).toBe(52);
        expect(await size(toggle(page))).toEqual([44, 44]);
        await toggle(page).tap();
        expect((await size(row(page)))[1]).toBe(44);
        expect((await size(list(page).locator("[data-nav-run]").first()))[1]).toBe(44);
        await more(page).tap();
        await menu(page).waitFor();
        expect((await size(menu(page).locator("[data-nav-run]").first()))[1]).toBe(44);
      });
    });
  }, 40_000);
});

describe.skipIf(Boolean(reason))("the rail's foot", () => {
  const foot = (page: Page) => page.locator('[data-nav-group="machine"]');
  const at = async (options: BrowserContextOptions, search: string, work: (page: Page) => Promise<void>) => {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?token=${ui.token}&view=tasks${search}`);
      await foot(page).waitFor();
      await work(page);
    } finally {
      await context.close();
    }
  };

  it("is one 49px row of icons with their names above them, and leaves the rail room to spare", async () => {
    await withRuns(1, async () => {
      await at(DESK, "", async (page) => {
        await row(page).filter({ hasText: "1 live" }).waitFor();
        const box = (await foot(page).locator("xpath=..").boundingBox())!;
        expect(box.height).toBe(49);
        // Nothing scrolls, and the last row ends well above the foot.
        const flows = (await page.locator('[data-nav-item="view:flows"]').boundingBox())!;
        expect(box.y - flows.y - flows.height).toBeGreaterThan(300);
        const settings = page.locator("[data-nav-settings]");
        await settings.hover();
        const tip = page.locator('[data-slot="tooltip-content"]').filter({ hasText: "Settings" });
        await tip.waitFor();
        expect((await tip.boundingBox())!.y).toBeLessThan((await settings.boundingBox())!.y);
      });
    });
  }, 40_000);

  it("keeps the year's row whole above the icons, 87px with it", async () => {
    await at(DESK, "&wrappedPromo=2026", async (page) => {
      const raised = page.locator("[data-nav-wrapped]");
      await raised.waitFor();
      expect((await foot(page).locator("xpath=..").boundingBox())!.height).toBe(87);
      const [above, icons] = [(await raised.boundingBox())!, (await foot(page).boundingBox())!];
      expect(above.height).toBe(32);
      expect(icons.y - above.y - above.height).toBe(6);
    });
  }, 40_000);

  it("is named tiles under a finger, three to a line, each a thumb wide and none over another", async () => {
    await at(TABLET, "", async (page) => {
      const boxes = await foot(page).getByRole("button").or(foot(page).getByRole("switch")).evaluateAll((tiles) => tiles.map((tile) => { const { x, y, right, bottom } = tile.getBoundingClientRect(); return { x, y, right, bottom }; }));
      expect(boxes).toHaveLength(5);
      expect(new Set(boxes.map(({ y }) => y)).size).toBe(2);
      for (const { x, y, right, bottom } of boxes) {
        expect(right - x).toBeGreaterThanOrEqual(44);
        expect(bottom - y).toBe(56);
      }
      for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y).toBe(true);
    });
  }, 40_000);
});

describe.skipIf(Boolean(reason))("the projects under Tasks", () => {
  it("open as a list of five lines with the rest in a menu, and stay closed once a person closes them", async () => {
    const { store } = openWorkspace(dbPath);
    const projects = Array.from({ length: 7 }, (_, i) => store.projects().create({ name: `Project ${i + 1}` }, "setup").id);
    const context = await browser.newContext(DESK);
    try {
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?token=${ui.token}&view=queue`);
      const lines = page.locator('[data-nav-list="view:tree"] [data-nav-project]');
      const rest = page.locator('[data-nav-list-more="view:tree"]');
      const tasks = page.locator('[data-nav-item="view:tree"]');
      await rest.waitFor();
      expect(await lines.count()).toBe(4);
      // The row, its New project and its chevron, one tab stop each.
      await tasks.focus();
      for (const hook of ["data-nav-action", "data-nav-list-toggle"]) {
        await page.keyboard.press("Tab");
        expect(await page.evaluate((name) => document.activeElement?.hasAttribute(name), hook), hook).toBe(true);
      }
      const plus = (await page.locator("[data-nav-action]").boundingBox())!;
      const chevron = (await page.locator('[data-nav-list-toggle="view:tree"]').boundingBox())!;
      expect(plus.x + plus.width).toBeLessThanOrEqual(chevron.x);
      // One behind "more" narrows Tasks to it, and the row above keeps the fill.
      await rest.click();
      const box = page.locator('[data-nav-list-menu="view:tree"]');
      await box.getByRole("menuitem").filter({ hasText: "Project 6" }).click();
      await expect.poll(() => new URL(page.url()).searchParams.getAll("project")).toEqual([projects[5]]);
      expect(await rest.getAttribute("aria-label")).toBe("3 more, with the page that is open");
      expect(await tasks.getAttribute("data-child-current")).toBeNull();
      // The settings of every project, at the menu's end; closing them gives the focus back.
      await rest.click();
      await box.getByText("Projects in Settings").click();
      await page.locator("[data-settings-dialog] [data-settings-projects]").getByText("Project 6").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[data-settings-dialog]").waitFor({ state: "detached" });
      await expect.poll(() => rest.evaluate((element) => element === document.activeElement)).toBe(true);
      await page.locator('[data-nav-list-toggle="view:tree"]').click();
      await page.reload();
      await tasks.filter({ hasText: "7 projects" }).waitFor();
      expect(await lines.count()).toBe(0);
    } finally {
      await context.close();
      for (const id of projects) store.projects().remove(id, "setup");
      store.db.close();
    }
  }, 40_000);
});
