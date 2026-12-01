/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * ONE EMPTY STATE, ONE LAYOUT, ON EVERY OTHER PAGE: in a real browser, against the real server
 * and the built app.
 *
 * Analytics and its Estimates lens with nothing measured, Usage with nothing collected, the Plan
 * timeline with nothing to draw, the Plan filtered to nothing (on a lens, and on Ideas under its
 * capture field), and the detail drawer for a ticket that is not there. Each is the shared
 * `EmptyState` (components/plain/States.tsx) at page size, and what only a browser can measure
 * is pinned here, at a phone (390, touch), a tablet (768, touch) and a desk (1440):
 *
 *   - exactly one `[data-slot="empty-state"]`, with the kind that says why it is empty;
 *   - centred within 2px, both ways, in the region that holds it (its `empty-host`), a region
 *     that reaches down to the foot of the page area under the toolbar;
 *   - nothing widens the page: `scrollWidth <= innerWidth`;
 *   - no control inside it drawn 40px or taller, and on touch every button's tap reaches 44px
 *     through its invisible area.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle (`npm run build:ui`) or no Chromium for
 * `playwright-core` here; in CI it must run. Everything is scratch: STAPLE_HOME is a temp dir,
 * the server is in-process on port 0.
 */
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, uiBundleExists, type UiHandle } from "../src/ui/server.js";

// Playwright looks for its browsers under HOME, which the suite points at a scratch dir.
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
if (reason) console.warn(`ui-empty-states-more: skipped — ${reason}`);
if (reason && process.env.CI) {
  describe("ui-empty-states-more: a browser to run in", () => {
    it("has the UI bundle and Chromium", () => {
      throw new Error(`ui-empty-states-more cannot run in CI: ${reason}.`);
    });
  });
}

let home: string;
let ui: UiHandle;
let origin: string;
let token: string;
let browser: Browser;

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-empty-states-more-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  // One workspace with nothing in it, and no usage readings on this (scratch) computer.
  initWorkspace({ global: true, slug: "alpha" }).store.db.close();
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

const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  tablet: { viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  desk: { viewport: { width: 1440, height: 900 } },
} as const;
type Size = keyof typeof SIZES;

interface Measured {
  count: number;
  kind: string | null;
  size: string | null;
  /** How far the empty state's centre is from its region's, in px. */
  off: { x: number; y: number };
  /**
   * How far the region's foot is from the foot of the page area it sits in (its scroller, or the
   * window), in px: a region that only wraps the empty state would centre it trivially.
   */
  short: number;
  coarse: boolean;
  scrollWidth: number;
  innerWidth: number;
  /** Controls inside it drawn 40px or taller. */
  tall: string[];
  /** Buttons whose tap (the box and its invisible area) is under 44px either way. */
  smallTaps: string[];
  /** Elements inside it that scroll sideways. */
  sideways: string[];
}

/** Everything the rules ask of the one empty state on the page, measured where it is drawn. */
function measure(p: Page, selector: string): Promise<Measured> {
  return p.evaluate((selector) => {
    const all = [...document.querySelectorAll<HTMLElement>(selector)];
    const empty = all[0];
    const base = {
      count: all.length,
      coarse: matchMedia("(pointer: coarse)").matches,
      scrollWidth: document.scrollingElement!.scrollWidth,
      innerWidth,
    };
    if (!empty) return { ...base, kind: null, size: null, off: { x: Infinity, y: Infinity }, short: Infinity, tall: [], smallTaps: [], sideways: [] };
    const box = empty.getBoundingClientRect();
    const host = empty.parentElement!;
    const region = host.getBoundingClientRect();
    let scroller: HTMLElement | null = host;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const foot = Math.min(scroller ? scroller.getBoundingClientRect().top + scroller.clientHeight : innerHeight, innerHeight);
    const label = (el: Element) => (el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 30);
    const controls = [...empty.querySelectorAll("button, a, input, select, summary, [role=button]")];
    const tall = controls.filter((el) => el.getBoundingClientRect().height >= 40).map((el) => `${label(el)}:${Math.round(el.getBoundingClientRect().height)}`);
    const px = (value: string) => (value.endsWith("px") ? Number.parseFloat(value) : 0);
    const smallTaps = [...empty.querySelectorAll("button")]
      .map((el) => {
        const r = el.getBoundingClientRect();
        const before = getComputedStyle(el, "::before");
        const area = before.content !== "none" && before.position === "absolute";
        const height = area ? Math.max(r.height, r.height - px(before.top) - px(before.bottom)) : r.height;
        const width = area ? Math.max(r.width, r.width - px(before.left) - px(before.right)) : r.width;
        return { el, height, width };
      })
      .filter(({ height, width }) => height < 44 || width < 44)
      .map(({ el, height, width }) => `${label(el)}:${Math.round(width)}x${Math.round(height)}`);
    const sideways = [empty, ...empty.querySelectorAll<HTMLElement>("*")].filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0).map(label);
    return {
      ...base,
      kind: empty.dataset.emptyState ?? null,
      size: empty.dataset.emptySize ?? null,
      off: { x: Math.abs(box.left + box.width / 2 - (region.left + region.width / 2)), y: Math.abs(box.top + box.height / 2 - (region.top + region.height / 2)) },
      short: Math.abs(foot - region.bottom),
      tall,
      smallTaps,
      sideways,
    };
  }, selector);
}

const EMPTY_STATE = '[data-slot="empty-state"]';

/** Open `path` at `size`, run `before` (a filter typed, say), wait for the empty state, and measure it. */
async function emptyAt(path: string, size: Size, before?: (p: Page) => Promise<void>, selector = EMPTY_STATE): Promise<{ facts: Measured; page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext(SIZES[size]);
  const p = await context.newPage();
  await p.goto(`${origin}/${path}&token=${token}`, { waitUntil: "networkidle" });
  if (before) await before(p);
  await p.locator(selector).first().waitFor({ timeout: 10_000 }).catch(() => {});
  await p.waitForTimeout(400);
  return { facts: await measure(p, selector), page: p, close: () => context.close() };
}

/** Type into the plan's filter: the field, or behind its toggle where the bar has no room. */
async function filterPlan(p: Page): Promise<void> {
  await p.locator("[data-plan-view]").waitFor();
  const field = p.getByRole("textbox", { name: "Filter the plan" });
  if (!(await field.isVisible())) await p.locator("[data-plan-search-toggle]").click();
  await field.fill("nothing is called this");
}

function expectOneLayout(facts: Measured, kind: string, size: Size): void {
  expect(facts.count, "one empty state").toBe(1);
  expect(facts.kind).toBe(kind);
  expect(facts.size).toBe("page");
  expect(facts.off.x, "centred across its region").toBeLessThanOrEqual(2);
  expect(facts.off.y, "centred down its region").toBeLessThanOrEqual(2);
  expect(facts.short, "its region reaches the foot of the page area").toBeLessThanOrEqual(2);
  expect(facts.scrollWidth, "nothing widens the page").toBeLessThanOrEqual(facts.innerWidth);
  expect(facts.sideways, "nothing inside scrolls sideways").toEqual([]);
  expect(facts.tall, "controls are drawn at desk size").toEqual([]);
  if (size !== "desk") {
    expect(facts.coarse).toBe(true);
    expect(facts.smallTaps, "every button has a 44px tap on touch").toEqual([]);
  }
}

const CASES: Array<{ name: string; path: string; kind: string; before?: (p: Page) => Promise<void>; selector?: string }> = [
  { name: "Analytics with nothing measured", path: "?ws=alpha&view=analytics", kind: "empty" },
  { name: "Estimates with nothing to compare", path: "?ws=alpha&view=estimate-accuracy", kind: "empty" },
  { name: "Usage with nothing collected", path: "?ws=alpha&view=budget", kind: "empty" },
  { name: "the Plan timeline with nothing to draw", path: "?ws=alpha&view=plan&plan-lens=timeline", kind: "empty" },
  { name: "the Plan filtered to nothing", path: "?ws=alpha&view=plan&plan-lens=horizons", kind: "filtered", before: filterPlan },
  { name: "Ideas filtered to nothing, under the capture field", path: "?ws=alpha&view=plan&plan-lens=ideas", kind: "filtered", before: filterPlan },
  // The page behind the drawer has an empty state of its own: the drawer's is the one measured.
  { name: "the drawer for a ticket that is not there", path: "?ws=alpha&view=tasks&issue=ALP-404", kind: "missing", selector: `${EMPTY_STATE}[data-issue-not-found]` },
];

describe.skipIf(Boolean(reason))("every other page's empty state has one layout at every width", () => {
  for (const { name, path, kind, before, selector } of CASES) {
    for (const size of Object.keys(SIZES) as Size[]) {
      it(`${name}, ${size}`, async () => {
        const { facts, close } = await emptyAt(path, size, before, selector);
        try {
          expectOneLayout(facts, kind, size);
        } finally {
          await close();
        }
      }, 30_000);
    }
  }

  it("Usage's one action opens Settings on its Usage section", async () => {
    const { page: p, close } = await emptyAt("?ws=alpha&view=budget", "desk");
    try {
      expect(await p.locator('[data-slot="empty-state"]').innerText()).toContain("No usage readings yet");
      await p.locator('[data-slot="empty-state"]').getByRole("button", { name: "Open usage settings" }).click();
      await p.locator("[data-settings-dialog]").waitFor();
      expect(new URL(p.url()).searchParams.get("settings")).toBe("telemetry");
    } finally {
      await close();
    }
  }, 30_000);

  it("the filtered Plan's Clear filter brings the lens back", async () => {
    const { page: p, close } = await emptyAt("?ws=alpha&view=plan&plan-lens=horizons", "phone", filterPlan);
    try {
      await p.locator("[data-plan-clear-filter]").tap();
      await p.waitForTimeout(300);
      expect(await p.locator("[data-plan-nothing]").count()).toBe(0);
      expect(await p.getByRole("textbox", { name: "Filter the plan" }).inputValue()).toBe("");
    } finally {
      await close();
    }
  }, 30_000);
});
