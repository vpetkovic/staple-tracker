/// <reference lib="dom" />
/**
 * WHEN A PAGE SAYS IT IS EMPTY, in a real browser against the real server and the built app.
 * Behavior only: which state a page decides on and how many actions it draws, not what the
 * empty state looks like (that is components/plain/States.tsx and the pages' own markup).
 *
 *   - The Queue draws one action for its plan at every width, in the empty plan's block, and
 *     none in the page strip or the phone's title line: "Add to queue" with open work to add,
 *     another action (New task) with none. No keyboard hint under a page with no rows.
 *   - Switching workspace never shows the previous workspace's answer while the next one loads:
 *     not its empty state, not its rows; nor when the next one's read fails.
 *   - A list that loaded stays on screen when a later re-read fails, under the stale line; so
 *     does a ticket open in the drawer.
 *   - A workspace whose tasks are all done is not "filtered to nothing" when no filter is on.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core`
 * (the rule ui-queue-reliability.test.ts follows; in CI it must run). Everything is scratch.
 */
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { startUiServer, uiBundleExists, type UiHandle } from "../src/ui/server.js";
import { CONTRACT_AGENT, runCliAsync } from "./fixtures/contract-support.js";

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const cache =
    process.platform === "darwin"
      ? join(userInfo().homedir, "Library", "Caches", "ms-playwright")
      : join(userInfo().homedir, ".cache", "ms-playwright");
  if (existsSync(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
}

const { chromium } = await import("playwright-core");

async function chromiumAvailable(): Promise<boolean> {
  try {
    const probe = await chromium.launch();
    await probe.close();
    return true;
  } catch {
    return false;
  }
}

const bundle = uiBundleExists();
const browserReady = bundle && (await chromiumAvailable());
const reason = !bundle ? "no UI bundle (run npm run build:ui)" : !browserReady ? "no Chromium for playwright-core" : "";
if (reason) console.warn(`ui-empty-state-behavior: skipped — ${reason}`);
if (reason && process.env.CI) {
  describe("ui-empty-state-behavior: a browser to run in", () => {
    it("has the UI bundle and Chromium", () => {
      throw new Error(`ui-empty-state-behavior cannot run in CI: ${reason}.`);
    });
  });
}

const SIZES = {
  phone: { width: 390, height: 844, touch: true },
  tablet: { width: 768, height: 1024, touch: false },
  desktop: { width: 1440, height: 900, touch: false },
} as const;
type Size = (typeof SIZES)[keyof typeof SIZES];

/** Nothing in it at all. */
const EMPTY = "emp";
/** One open task, no plan. */
const OPEN = "opn";
/** One task, done. */
const DONE = "fin";
/** What the server answers when its store is busy: the envelope `ApiError` reads (src/ui/server.ts). */
const LOCKED = { error: "database is locked", message: "database is locked", code: "unknown", retryable: false };

let home: string;
let ui: UiHandle;
let browser: Browser;
let origin: string;
/** The open task in OPEN. */
let openTask: string;

async function cli(...args: string[]): Promise<string> {
  const result = await runCliAsync([...args, "--json"], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

async function newTask(ws: string, title: string): Promise<string> {
  return (JSON.parse(await cli("new", title, "--ws", ws)) as { identifier: string }).identifier;
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-empty-behavior-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  for (const ws of [EMPTY, OPEN, DONE]) await cli("init", "--global", ws);
  openTask = await newTask(OPEN, "Write the release notes");
  const done = await newTask(DONE, "Ship the release");
  await cli("done", done, "-m", "shipped", "--ws", DONE);
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as { port: number }).port}`;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

async function withPage(size: Size, run: (page: Page, context: BrowserContext) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });
  try {
    await run(await context.newPage(), context);
  } finally {
    await context.close();
  }
}

const url = (search: string) => `${origin}/?token=${ui.token}&${search}`;

/** Visible elements matching a selector. */
const visible = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((elements) => elements.filter((element) => element.getClientRects().length > 0).length);

const taskRows = (page: Page) => page.locator('[data-testid="task-row"]:not([data-ghost])');

describe.skipIf(Boolean(reason))("the queue draws one action for its plan", () => {
  for (const [name, size] of Object.entries(SIZES)) {
    for (const ws of [EMPTY, OPEN]) {
      it(`on a ${name}, in a workspace with ${ws === EMPTY ? "nothing in it" : "open work and no plan"}`, async () => {
        await withPage(size, async (page) => {
          await page.goto(url(`view=queue&ws=${ws}`));
          await page.locator("[data-queue-empty]").waitFor();
          // The empty plan's block holds the one action; the strip and the title line draw none.
          expect(await visible(page, "[data-queue-empty] button")).toBe(1);
          expect(await visible(page, "[data-queue-add]")).toBe(ws === OPEN ? 1 : 0);
          expect(await visible(page, "[data-queue-empty] [data-queue-add]")).toBe(ws === OPEN ? 1 : 0);
          // A keyboard hint for rows the page does not have.
          if (ws === EMPTY) expect(await visible(page, "[data-queue-keys]")).toBe(0);
        });
      });
    }
  }
});

describe.skipIf(Boolean(reason))("switching workspace", () => {
  it("shows the next workspace loading, never the previous one's empty state or rows", async () => {
    await withPage(SIZES.desktop, async (page) => {
      await page.goto(url(`view=tasks&ws=${EMPTY}`));
      // Settled on the empty workspace: no rows, nothing loading.
      await page.waitForResponse((response) => response.url().includes("/api/issues") && response.url().includes(`ws=${EMPTY}`));
      await expect.poll(() => visible(page, '[data-slot="skeleton"]')).toBe(0);

      // The next workspace's list takes a while to answer.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(`**/api/issues?*ws=${OPEN}*`, async (route) => {
        await held;
        await route.continue();
      });
      await page.locator('[data-workspace-switcher="head"]').click();
      await page.locator(`[data-workspace-option="${OPEN}"]`).click();
      await expect.poll(() => new URL(page.url()).searchParams.get("ws")).toBe(OPEN);

      // While it answers: loading, not the empty workspace's answer.
      await expect.poll(() => visible(page, '[data-slot="skeleton"]')).toBeGreaterThan(0);
      expect(await taskRows(page).count()).toBe(0);

      release();
      await taskRows(page).first().waitFor();
      expect(await visible(page, '[data-slot="skeleton"]')).toBe(0);
    });
  });

  it("shows the next workspace's failure, never the previous one's rows, when its read fails", async () => {
    await withPage(SIZES.desktop, async (page) => {
      await page.goto(url(`view=tasks&ws=${OPEN}`));
      await taskRows(page).first().waitFor();

      let failed = 0;
      await page.route(`**/api/issues?*ws=${EMPTY}*`, async (route) => {
        failed += 1;
        await route.fulfill({ status: 409, json: LOCKED });
      });
      await page.locator('[data-workspace-switcher="head"]').click();
      await page.locator(`[data-workspace-option="${EMPTY}"]`).click();
      await expect.poll(() => failed).toBeGreaterThan(0);

      await page.locator('[data-slot="problem-state"]').waitFor();
      expect(await page.locator('[data-slot="problem-state"]').innerText()).toContain("database is locked");
      expect(await taskRows(page).count()).toBe(0);
      expect(await page.locator("main").innerText()).not.toContain("Write the release notes");
      expect(await page.locator('[data-slot="stale-line"]').count()).toBe(0);
    });
  });
});

describe.skipIf(Boolean(reason))("a re-read that fails", () => {
  it("keeps the list that loaded on screen, under the stale line", async () => {
    await withPage(SIZES.desktop, async (page) => {
      await page.goto(url(`view=tasks&ws=${OPEN}`));
      await taskRows(page).first().waitFor();
      // Past the poll's baseline, so the next change is a change.
      await page.waitForResponse((response) => response.url().includes("/api/poll"));
      await page.waitForResponse((response) => response.url().includes("/api/poll"));

      let failed = 0;
      await page.route(`**/api/issues?*ws=${OPEN}*`, async (route) => {
        failed += 1;
        await route.fulfill({ status: 409, json: LOCKED });
      });
      await newTask(OPEN, "Tag the release");
      await expect.poll(() => failed, { timeout: 10_000 }).toBeGreaterThan(0);

      const stale = page.locator('[data-slot="stale-line"]');
      await stale.waitFor();
      expect(await stale.innerText()).toBe("The last refresh failed. This page may be out of date.");
      // The raw message is there for whoever wants it, never as the page's words.
      expect(await stale.getAttribute("title")).toBe("database is locked");
      expect(await page.locator("body").innerText()).not.toContain("database is locked");
      expect(await taskRows(page).count()).toBeGreaterThan(0);
      expect(await page.locator('[data-slot="problem-state"]').count()).toBe(0);
    });
  });

  it("keeps the ticket open in the drawer, under the stale line, with no problem card", async () => {
    await withPage(SIZES.desktop, async (page) => {
      await page.goto(url(`view=tasks&ws=${OPEN}&issue=${openTask}`));
      const drawer = page.locator('aside[aria-label="Issue detail"]');
      await drawer.getByText("Write the release notes").first().waitFor();
      // Past the poll's baseline, so the next change is a change.
      await page.waitForResponse((response) => response.url().includes("/api/poll"));
      await page.waitForResponse((response) => response.url().includes("/api/poll"));

      let failed = 0;
      await page.route((address) => address.pathname === "/api/issue", async (route) => {
        failed += 1;
        await route.fulfill({ status: 409, json: LOCKED });
      });
      await newTask(OPEN, "Announce the release");
      await expect.poll(() => failed, { timeout: 10_000 }).toBeGreaterThan(0);

      await drawer.locator('[data-slot="stale-line"]').waitFor();
      expect(await drawer.locator('[data-slot="stale-line"]').getAttribute("title")).toBe("database is locked");
      expect(await drawer.innerText()).toContain("Write the release notes");
      expect(await drawer.locator('[data-slot="problem-state"]').count()).toBe(0);
      expect(await drawer.locator('[data-slot="empty-state"]').count()).toBe(0);
    });
  });
});

describe.skipIf(Boolean(reason))("a workspace whose work is all done", () => {
  it("is not called filtered to nothing when no filter is on", async () => {
    await withPage(SIZES.desktop, async (page) => {
      await page.goto(url(`view=tasks&ws=${DONE}`));
      await page.waitForResponse((response) => response.url().includes("/api/issues") && response.url().includes(`ws=${DONE}`));
      await expect.poll(() => visible(page, '[data-slot="skeleton"]')).toBe(0);
      expect(await taskRows(page).count()).toBe(0);
      expect(await visible(page, "[data-filter-empty-explained]")).toBe(0);
      expect(await page.locator("body").innerText()).not.toMatch(/match these filters/i);
    });
  });
});
