/// <reference lib="dom" />
/**
 * EVERY PAGE'S EMPTY STATE IS THE SAME ONE, AT EVERY WIDTH, in a real browser against the real
 * server and the built app. What it looks like, where it sits and what it offers; which state a
 * page decides on is ui-empty-state-behavior.test.ts.
 *
 *   - Each page draws the shared empty state (components/plain/States.tsx) exactly once, with
 *     the reason it is empty (`data-empty-state`): Tasks and Graph drew a bare line of text, the
 *     Queue its own block, Milestones a small one at the top.
 *   - A page-size one is centred in the region under the page's toolbar, both ways, as the
 *     Inbox's is: equal room above and below, and on the same axis as the page.
 *   - Nothing in it makes the page, or anything in it, scroll sideways: Autopilot's command
 *     line made a 390px phone scroll.
 *   - Its controls are drawn under 40px at every width, and a touch screen still gets a 44px
 *     tap (an invisible area round each).
 *   - It carries at most one action (several only when filters emptied the page), and while it
 *     carries an action nothing else on screen draws it: not the page's header, and not the
 *     shell's own New task in the top bar, which steps aside while an empty state offers it.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core`
 * (the rule ui-queue-reliability.test.ts follows; in CI it must run). Everything is scratch.
 */
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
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
if (reason) console.warn(`ui-empty-states: skipped — ${reason}`);
if (reason && process.env.CI) {
  describe("ui-empty-states: a browser to run in", () => {
    it("has the UI bundle and Chromium", () => {
      throw new Error(`ui-empty-states cannot run in CI: ${reason}.`);
    });
  });
}

const SIZES = {
  phone: { width: 390, height: 844, touch: true },
  tablet: { width: 768, height: 1024, touch: false },
  desktop: { width: 1440, height: 900, touch: false },
} as const;

/** Nothing in it at all. */
const EMPTY = "emp";
/** One open task, no plan. */
const OPEN = "opn";
/** One task, done. */
const DONE = "fin";

interface Case {
  name: string;
  search: string;
  kind: "empty" | "done" | "filtered" | "missing";
  size?: "page" | "pane";
  /** The page's action, as its button reads, when the empty state carries one. */
  action?: string;
}

const CASES: Case[] = [
  { name: "inbox", search: `ws=${EMPTY}&view=inbox`, kind: "empty" },
  { name: "autopilot", search: `ws=${EMPTY}&view=autopilot`, kind: "empty" },
  { name: "tasks", search: `ws=${EMPTY}&view=tasks`, kind: "empty", action: "New task" },
  { name: "graph", search: `ws=${EMPTY}&view=graph`, kind: "empty" },
  { name: "queue", search: `ws=${EMPTY}&view=queue`, kind: "empty", action: "New task" },
  { name: "milestones", search: `ws=${EMPTY}&view=milestones`, kind: "empty", action: "Milestone" },
  { name: "tasks, all done", search: `ws=${DONE}&view=tasks`, kind: "done", action: "Show done tasks" },
  { name: "tasks, filtered to nothing", search: `ws=${OPEN}&view=tasks&q=zzzqqq`, kind: "filtered" },
  { name: "queue, open work and no plan", search: `ws=${OPEN}&view=queue`, kind: "empty", size: "pane", action: "Add to queue" },
  { name: "autopilot, a run that is not there", search: `ws=${EMPTY}&view=autopilot&run=0000000000-gone`, kind: "missing", action: "Show all runs" },
];

let home: string;
let ui: UiHandle;
let browser: Browser;
let origin: string;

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
  home = mkdtempSync(join(tmpdir(), "staple-empty-states-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  for (const ws of [EMPTY, OPEN, DONE]) await cli("init", "--global", ws);
  await newTask(OPEN, "Write the release notes");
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

interface Reading {
  count: number;
  kind: string | null;
  size: string | null;
  /** Box centre minus the region's centre, in px. */
  offsetX: number;
  offsetY: number;
  /** Box centre minus the page's (`main`) centre: the axis every page shares with the Inbox. */
  offsetMainX: number;
  scrollWidth: number;
  innerWidth: number;
  /** Elements inside it that scroll sideways. */
  sideways: string[];
  /** Controls inside it drawn 40px or taller. */
  tall: string[];
  /** Buttons inside it whose tap area (the button and its invisible area) is under 44px either way. */
  smallTaps: string[];
  buttons: number;
  /** Where the page's action is drawn: true inside the empty state. */
  actionAt: boolean[];
}

async function read(page: Page, action: string | undefined): Promise<Reading> {
  await page.locator('[data-slot="empty-state"]').first().waitFor({ state: "visible", timeout: 15_000 });
  await page.waitForTimeout(300);
  return page.evaluate((label) => {
    const shown = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
    const all = [...document.querySelectorAll<HTMLElement>('[data-slot="empty-state"]')].filter(shown);
    const empty = all[0]!;
    const box = empty.getBoundingClientRect();
    const host = empty.parentElement!;
    const hostBox = host.getBoundingClientRect();
    const hostStyle = getComputedStyle(host);
    // The region under whatever sits above it in its host (a toolbar strip, a back link).
    let top = hostBox.top + parseFloat(hostStyle.borderTopWidth) + parseFloat(hostStyle.paddingTop);
    for (let sibling = empty.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (shown(sibling) && getComputedStyle(sibling).position !== "absolute") top = Math.max(top, sibling.getBoundingClientRect().bottom);
    }
    const bottom = hostBox.bottom - parseFloat(hostStyle.borderBottomWidth) - parseFloat(hostStyle.paddingBottom);
    const main = (empty.closest("main") ?? document.body).getBoundingClientRect();
    const name = (element: Element) => (element.textContent || element.getAttribute("aria-label") || element.tagName).trim().slice(0, 40);
    const controls = [...empty.querySelectorAll<HTMLElement>("button, a, input, summary, [role=button]")].filter(shown);
    const buttons = [...empty.querySelectorAll<HTMLElement>("button")].filter(shown);
    const tap = (button: HTMLElement) => {
      const rect = button.getBoundingClientRect();
      const before = getComputedStyle(button, "::before");
      if (before.position !== "absolute" || before.content === "none") return { width: rect.width, height: rect.height };
      return {
        width: Math.max(rect.width, rect.width - parseFloat(before.left) - parseFloat(before.right)),
        height: Math.max(rect.height, rect.height - parseFloat(before.top) - parseFloat(before.bottom)),
      };
    };
    return {
      count: all.length,
      kind: empty.getAttribute("data-empty-state"),
      size: empty.getAttribute("data-empty-size"),
      offsetX: (box.left + box.right) / 2 - (hostBox.left + hostBox.right) / 2,
      offsetY: (box.top + box.bottom) / 2 - (top + bottom) / 2,
      offsetMainX: (box.left + box.right) / 2 - (main.left + main.right) / 2,
      scrollWidth: document.scrollingElement!.scrollWidth,
      innerWidth: window.innerWidth,
      sideways: [empty, ...empty.querySelectorAll<HTMLElement>("*")].filter((element) => element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).overflowX !== "visible").map(name),
      tall: controls.filter((control) => control.getBoundingClientRect().height >= 40).map(name),
      smallTaps: buttons.filter((button) => tap(button).width < 44 || tap(button).height < 44).map(name),
      buttons: buttons.length,
      actionAt: label
        ? [...document.querySelectorAll<HTMLElement>("button, a, [role=button]")]
            .filter((element) => shown(element) && ((element.textContent ?? "").trim() || element.getAttribute("aria-label")) === label)
            .map((element) => empty.contains(element))
        : [],
    };
  }, action);
}

describe.skipIf(Boolean(reason))("every page's empty state is the shared one", () => {
  for (const [sizeName, viewport] of Object.entries(SIZES)) {
    describe(`on a ${sizeName} (${viewport.width}px${viewport.touch ? ", touch" : ""})`, () => {
      for (const c of CASES) {
        it(`${c.name}: one ${c.kind} empty state, placed, inside the width, desk-size controls, one action`, async () => {
          const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.touch, isMobile: viewport.touch });
          try {
            const page = await context.newPage();
            await page.goto(`${origin}/?token=${ui.token}&${c.search}`);
            const reading = await read(page, c.action);
            expect(reading.count).toBe(1);
            expect(reading.kind).toBe(c.kind);
            expect(reading.size).toBe(c.size ?? "page");
            if ((c.size ?? "page") === "page") {
              expect(Math.abs(reading.offsetX), "centred across its region").toBeLessThanOrEqual(2);
              expect(Math.abs(reading.offsetY), "centred down its region").toBeLessThanOrEqual(2);
              expect(Math.abs(reading.offsetMainX), "on the page's axis").toBeLessThanOrEqual(2);
            }
            expect(reading.scrollWidth).toBeLessThanOrEqual(reading.innerWidth);
            expect(reading.sideways).toEqual([]);
            expect(reading.tall).toEqual([]);
            if (viewport.touch) expect(reading.smallTaps).toEqual([]);
            if (c.kind !== "filtered") expect(reading.buttons).toBeLessThanOrEqual(1);
            if (c.action) expect(reading.actionAt, `"${c.action}" once, in the empty state`).toEqual([true]);
          } finally {
            await context.close();
          }
        });
      }
    });
  }
});

describe.skipIf(Boolean(reason))("an Inbox whose later refresh fails", () => {
  it("keeps the page it had, under one slim line, and never the could-not-be-loaded card", async () => {
    const context = await browser.newContext({ viewport: { width: SIZES.desktop.width, height: SIZES.desktop.height } });
    try {
      const page = await context.newPage();
      await page.goto(`${origin}/?token=${ui.token}&ws=${OPEN}&view=inbox`);
      await page.locator("[data-attention-empty]").waitFor();
      // Past the poll's baseline, so the next change is a change.
      await page.waitForResponse((response) => response.url().includes("/api/poll"));
      await page.waitForResponse((response) => response.url().includes("/api/poll"));

      let failed = 0;
      await page.route((address) => address.pathname === "/api/attention", async (route) => {
        failed += 1;
        // The envelope the server sends (src/ui/server.ts), so the client reads its message.
        await route.fulfill({ status: 409, json: { error: "database is locked", message: "database is locked", code: "unknown", retryable: false } });
      });
      await newTask(OPEN, "Tag the release");
      await expect.poll(() => failed, { timeout: 10_000 }).toBeGreaterThan(0);

      const stale = page.locator("[data-attention-stale]");
      await stale.waitFor();
      expect(await stale.innerText()).toBe("The last refresh failed. This page may be out of date.");
      // The raw message is the line's tooltip, never the page's words.
      expect(await stale.getAttribute("title")).toBe("database is locked");
      expect(await page.locator("body").innerText()).not.toContain("database is locked");
      expect(await page.locator("[data-attention-empty]").count()).toBe(1);
      expect(await page.locator('[data-slot="problem-state"]').count()).toBe(0);
    } finally {
      await context.close();
    }
  });
});
