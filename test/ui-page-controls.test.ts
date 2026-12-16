/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * ONE CONTROLS LINE PER PAGE, in a real browser against the real server and the built app. With
 * the unified workflow on, a phone (390px, touch) draws each page's controls on at most one line
 * under its name, and no line holds a single control beside empty space: Tasks' List | Graph and
 * Mine | All lead the quick-filter line, Features' lens shares one line with its filter, + Idea,
 * Collapse all and More, Milestones' Open | Shipped sits with its fold and Done beside the name.
 * Every control keeps its desk size and reaches 44px, a field is 16px, and nothing scrolls the page
 * sideways. On a desk Features' and Milestones' lenses share the toolbar line with the page's
 * actions. With the experiment off each control is where it always was (the byte-for-byte pin is
 * `src/ui/app/src/components/page-controls-flag-off.test.tsx`).
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium (browser-support.ts; in CI it
 * must run). The server is in-process on port 0; invented workspaces only.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { MEMBERS_CACHE_VERSION, writeMembersCache } from "../src/core/cloud/members-cache.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const reason = browserSkipReason("ui-page-controls");

let home: string;
let ui: UiHandle;
let browser: Browser;

function setUnified(on: boolean): void {
  updateConfig(home, { labs: { unifiedWorkflow: on } });
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-page-controls-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "acme" });
  const store = ws.store;
  // Tasks: an epic with a chain, so the graph has edges, and work assigned to another member.
  const epic = store.createIssue({ title: "Checkout: one page", kind: "epic" });
  const card = store.createIssue({ title: "Card form", parent: epic.identifier });
  const receipt = store.createIssue({ title: "Receipt email", parent: epic.identifier, blockedBy: [card.identifier] });
  store.updateIssue(card.id, { status: "in_progress", assignee: "maya" });
  store.updateIssue(receipt.id, { assignee: "jon" });
  // Features: a horizon in the past with late, not-started and asking ideas, so all three "Show only" pills are drawn.
  const plan = store.plan();
  const person = { person: { via: "plan_view" } } as const;
  plan.upgradeRecords();
  const past = plan.createHorizon({ name: "Spring", date: "2026-01-01" }, "Maya", person);
  const late = plan.capture({ title: "Gift cards", maturity: "shaped", plan: READY_PLAN, horizon: past.id }, "Maya", person).id;
  plan.adopt(late, store.createIssue({ title: "Gift card balance" }).identifier, "agent");
  plan.capture({ title: "Reports", maturity: "shaped", plan: READY_PLAN, horizon: past.id, plannedStart: "2026-01-05", plannedTarget: "2099-02-01" }, "Maya", person);
  plan.addQuestion(plan.capture({ title: "Refunds", maturity: "exploring", horizon: past.id }, "Maya", person).id, "Who approves a refund?", "agent");
  plan.capture({ title: "Dark charts" }, "Maya", person);
  // Milestones: one open, one shipped.
  store.milestones().create({ title: "Public beta", targetDate: "2099-01-20" }, "Maya");
  // Mine | All: this computer's copy of the member list.
  const repositoryId = (store.db.prepare("SELECT repository_id FROM sync_state WHERE id = 1").get() as { repository_id: string }).repository_id;
  writeMembersCache(home, {
    version: MEMBERS_CACHE_VERSION,
    repositoryId,
    fetchedAt: "2026-12-01T12:00:00.000Z",
    self: { memberId: "m-maya", deviceId: "d-maya" },
    members: [
      { memberId: "m-maya", name: "maya", isOwner: true, removed: false, devices: [] },
      { memberId: "m-jon", name: "jon", isOwner: false, removed: false, devices: [] },
    ],
  });
  store.db.close();
  // A workspace with no milestones: its Milestones page has no toolbar line.
  initWorkspace({ global: true, slug: "globex" }).store.db.close();
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

async function open(path: string, options: Parameters<Browser["newContext"]>[0]): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const port = (ui.server.address() as AddressInfo).port;
  await page.goto(`http://127.0.0.1:${port}/${path}&token=${ui.token}`);
  await page.locator("[data-content-frame]").waitFor();
  return { page, close: () => context.close() };
}

interface Line {
  top: number;
  controls: string[];
  /** The share of the line's width its controls cover. */
  covered: number;
}

interface Measure {
  titleBottom: number;
  lines: Line[];
  sideways: boolean;
  /** Each control on a line: drawn height and the height a finger reaches. */
  sizes: Array<{ name: string; drawn: number; reach: number }>;
}

/**
 * The page's controls above its content — the phone header (the name's row), the quick-filter
 * strip, Features' bar and Milestones' toolbar — grouped into lines by where they sit. A segmented
 * control (a tablist, Mine | All) is one control.
 */
async function measure(page: Page): Promise<Measure> {
  return page.evaluate(() => {
    const frame = document.querySelector("[data-content-frame]")!;
    const header = frame.querySelector(":scope > header")!;
    const title = header.querySelector("h1")!.getBoundingClientRect();
    const roots = [header, ...frame.querySelectorAll("[data-filter-chips], [data-plan-bar], [data-milestones-toolbar]")];
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== "hidden";
    };
    const found: Element[] = [];
    for (const root of roots) {
      for (const el of root.querySelectorAll('[role="tablist"], [data-mine-switch], button, input')) {
        if (el.closest('[role="tablist"], [data-mine-switch]') !== el && el.closest('[role="tablist"], [data-mine-switch]')) continue;
        if (visible(el) && !found.includes(el)) found.push(el);
      }
    }
    const width = window.innerWidth;
    const lines: Array<{ top: number; centre: number; els: Element[] }> = [];
    for (const el of found) {
      const r = el.getBoundingClientRect();
      const centre = r.top + r.height / 2;
      const line = lines.find((candidate) => Math.abs(candidate.centre - centre) < 12);
      if (line) line.els.push(el);
      else lines.push({ top: r.top, centre, els: [el] });
    }
    const name = (el: Element) => el.getAttribute("aria-label") ?? (el.textContent ?? "").trim().slice(0, 24);
    const reachOf = (el: Element) => {
      const own = el.getBoundingClientRect().height;
      const before = getComputedStyle(el, "::before");
      const area = before.content !== "none" && before.position === "absolute" ? parseFloat(before.height) || 0 : 0;
      return Math.max(own, area);
    };
    const sizes = found.flatMap((el) => {
      const parts = el.matches('[role="tablist"], [data-mine-switch]') ? [...el.querySelectorAll("button")] : [el];
      return parts.map((part) => ({ name: name(part), drawn: part.getBoundingClientRect().height, reach: reachOf(part) }));
    });
    return {
      titleBottom: title.bottom,
      lines: lines
        .sort((a, b) => a.top - b.top)
        .map((line) => ({
          top: line.top,
          controls: line.els.map(name),
          covered: line.els.reduce((sum, el) => {
            const r = el.getBoundingClientRect();
            return sum + Math.max(0, Math.min(r.right, width) - Math.max(r.left, 0));
          }, 0) / width,
        })),
      sideways: document.scrollingElement!.scrollWidth > window.innerWidth,
      sizes,
    };
  });
}

/** VP's phone rule: at most one controls line under the name, and none with one control beside empty space. */
function oneLine(m: Measure, page: string): Line {
  const under = m.lines.filter((line) => line.top >= m.titleBottom - 4);
  expect(under, `${page}: the lines under the name: ${JSON.stringify(m.lines)}`).toHaveLength(1);
  for (const line of m.lines) {
    if (line.controls.length === 1) expect(line.covered, `${page}: "${line.controls[0]}" alone on a line`).toBeGreaterThanOrEqual(0.5);
  }
  expect(m.sideways, `${page}: the page scrolls sideways`).toBe(false);
  for (const size of m.sizes) {
    expect(size.drawn, `${page}: ${size.name} drawn at desk size`).toBeLessThanOrEqual(44);
    expect(size.reach, `${page}: ${size.name} reaches 44px`).toBeGreaterThanOrEqual(43.5);
  }
  return under[0]!;
}

describe.skipIf(reason)("with the unified workflow on, on a phone", () => {
  it("puts Tasks' List | Graph and Mine | All on the quick-filter line, and says what Mine hides in the list", async () => {
    setUnified(true);
    const { page, close } = await open("?ws=acme&view=tree", PHONE);
    try {
      await page.locator("[data-filter-chips] [data-mine-switch]").waitFor();
      const line = oneLine(await measure(page), "Tasks");
      expect(line.controls.slice(0, 2)).toEqual(["Tasks views", "Whose work"]);
      expect(line.controls).toContain("My tasks");
      // Nothing is left in the header's second row or in the list: All says what Mine hides.
      expect(await page.locator("[data-phone-header-slot] [data-lens-control]").count()).toBe(0);
      expect(await page.locator("[data-mine-toggle]").count()).toBe(1);
      const all = page.locator('[data-mine-switch] [data-mine-option="all"]');
      await expect.poll(() => all.getAttribute("data-mine-hidden")).toBe("1");
      expect(await all.getAttribute("aria-label")).toBe("All, 1 assigned to jon hidden");
      // Mine | All still switches the list.
      await all.tap();
      await expect.poll(() => page.locator("[data-mine-toggle]").getAttribute("data-mine-toggle")).toBe("all");
      expect(await all.getAttribute("data-mine-hidden")).toBeNull();
    } finally {
      await close();
    }
  }, 30_000);

  for (const width of [390, 360]) {
    it(`keeps a lit quick filter and Clear all in view after the lead, ${width}px`, async () => {
      setUnified(true);
      const { page, close } = await open("?ws=acme&view=tree", { ...PHONE, viewport: { width, height: 844 } });
      try {
        await page.locator("[data-filter-chips] [data-mine-switch]").waitFor();
        for (const preset of ["blocked", "bugs"]) {
          await page.locator(`[data-filter-preset="${preset}"]`).tap();
          await expect.poll(() => page.locator(`[data-filter-preset="${preset}"]`).getAttribute("aria-pressed")).toBe("true");
        }
        await page.waitForTimeout(100);
        const seen = await page.evaluate(() => {
          const strip = document.querySelector("[data-filter-chips]")!.getBoundingClientRect();
          return [...document.querySelectorAll<HTMLElement>('[data-filter-preset][aria-pressed="true"], [data-filter-clear]')].map((el) => {
            const box = el.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return { id: el.dataset.filterPreset ?? "clear", inside: box.left >= strip.left - 0.5 && box.right <= strip.right + 0.5, top: el.contains(hit) };
          });
        });
        expect(seen).toEqual([
          { id: "blocked", inside: true, top: true },
          { id: "bugs", inside: true, top: true },
          { id: "clear", inside: true, top: true },
        ]);
        // With nothing on, the strip goes back to its start: the lens leads it again.
        await page.locator("[data-filter-clear]").tap();
        await expect.poll(() => page.locator("[data-filter-chips]").evaluate((el) => el.scrollLeft)).toBe(0);
      } finally {
        await close();
      }
    }, 30_000);
  }

  it("keeps the lens on the quick-filter line on Tasks › Graph, and the canvas's own controls on one line", async () => {
    setUnified(true);
    const { page, close } = await open("?ws=acme&view=tasks&lens=graph", PHONE);
    try {
      await page.locator("[data-graph-controls-line]").waitFor();
      const line = oneLine(await measure(page), "Tasks › Graph");
      expect(line.controls[0]).toBe("Tasks views");
      const tops = await page.locator("[data-graph-controls-line] button").evaluateAll((all) => [...new Set(all.filter((el) => el.getBoundingClientRect().width > 0).map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)))]);
      expect(tops.length, `the canvas's controls on ${tops.length} lines`).toBe(1);
      // Drawn at desk size, reaching 44px.
      const sizes = await page.locator("[data-graph-controls-line] button").evaluateAll((all) =>
        all.filter((el) => el.getBoundingClientRect().width > 0).map((el) => ({ drawn: el.getBoundingClientRect().height, reach: parseFloat(getComputedStyle(el, "::before").height) || 0 })),
      );
      expect(sizes.length).toBeGreaterThan(3);
      for (const size of sizes) {
        expect(size.drawn).toBeLessThanOrEqual(40);
        expect(size.reach).toBeGreaterThanOrEqual(43.5);
      }
    } finally {
      await close();
    }
  }, 30_000);

  for (const lens of ["ideas", "horizons", "timeline"] as const) {
    it(`draws Features' lens, filter, + Idea, Collapse all and More on one line (${lens})`, async () => {
      setUnified(true);
      const { page, close } = await open(`?ws=acme&view=plan&plan-lens=${lens}`, PHONE);
      try {
        await page.locator("[data-plan-bar] [data-lens-control]").waitFor();
        const line = oneLine(await measure(page), `Features › ${lens}`);
        expect(line.controls[0]).toBe("Features views");
        expect(line.controls).toContain("Filter features");
        expect(line.controls.at(-1)).toBe("More");
        if (lens !== "ideas") expect(line.controls).toContain("Capture an idea");
        if (lens === "horizons") expect(line.controls.some((name) => /^(Collapse|Expand) all$/.test(name))).toBe(true);
        // The rare actions are in More: the "Show only" focus, Import and, on the Roadmap, + Horizon.
        await page.locator("[data-plan-more]").tap();
        const menu = page.locator("[data-plan-more-menu]");
        await menu.waitFor();
        expect(await menu.locator("[data-plan-focus]").count()).toBe(3);
        expect(await menu.locator("[data-plan-more-import]").count()).toBe(1);
        expect(await menu.locator("[data-plan-add-horizon-row]").count()).toBe(lens === "horizons" ? 1 : 0);
        for (const height of await menu.locator("button").evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))) expect(height).toBeGreaterThanOrEqual(44);
        // A focus chosen there marks More, so a narrowed page never looks like the whole plan.
        await menu.locator('[data-plan-focus="late"]').tap();
        await expect.poll(() => page.locator("[data-plan-more]").getAttribute("data-plan-more")).toBe("late");
        // The open filter takes the line over: still one line, its field 16px so focus never zooms.
        await page.locator("[data-plan-search-toggle]").tap();
        const field = page.getByRole("textbox", { name: "Filter features" });
        await field.waitFor();
        expect(await field.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
        const bar = await page.locator("[data-plan-bar]").boundingBox();
        const box = await field.boundingBox();
        // The field is 44px under a finger (the touch floor), in the line's 44px: it does not add a line.
        expect(box!.y).toBeGreaterThanOrEqual(bar!.y - 1);
        expect(box!.y + box!.height).toBeLessThanOrEqual(bar!.y + bar!.height + 1);
        expect(box!.width).toBeGreaterThan(250);
        const close = await page.locator("[data-plan-search-close]").boundingBox();
        expect(close!.x).toBeGreaterThanOrEqual(box!.x + box!.width);
        expect(close!.x + close!.width).toBeLessThanOrEqual(390);
        // What the field covers is hidden, so Tab and a screen reader skip it.
        expect(await page.locator("[data-plan-bar] [data-lens-control]").evaluate((el) => getComputedStyle(el).visibility)).toBe("hidden");
        expect(await page.locator("[data-plan-more]").evaluate((el) => getComputedStyle(el).visibility)).toBe("hidden");
        // Its close button is inside the field, puts the line back and gives focus to the line's button.
        await page.locator("[data-plan-search-close]").tap();
        await field.waitFor({ state: "hidden" });
        await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("data-plan-search-toggle"))).toBe(true);
        expect(await page.locator("[data-plan-more]").evaluate((el) => getComputedStyle(el).visibility)).toBe("visible");
        // Escape clears the text, and with none left closes the field.
        await page.locator("[data-plan-search-toggle]").tap();
        await field.fill("gift");
        await field.press("Escape");
        expect(await field.inputValue()).toBe("");
        await field.press("Escape");
        await field.waitFor({ state: "hidden" });
      } finally {
        await close();
      }
    }, 30_000);
  }

  it("fits Features' Roadmap line on a 360px phone, More inside the screen", async () => {
    setUnified(true);
    const { page, close } = await open("?ws=acme&view=plan&plan-lens=horizons", { ...PHONE, viewport: { width: 360, height: 780 } });
    try {
      await page.locator("[data-plan-more]").waitFor();
      oneLine(await measure(page), "Features › Roadmap at 360px");
      const more = await page.locator("[data-plan-more]").boundingBox();
      expect(more!.x + more!.width).toBeLessThanOrEqual(360);
      const lens = await page.locator("[data-plan-bar] [data-lens-control]").boundingBox();
      expect(lens!.x).toBeGreaterThanOrEqual(0);
    } finally {
      await close();
    }
  }, 30_000);

  it("keeps Milestones' Open | Shipped, its fold and Done beside the page name", async () => {
    setUnified(true);
    const { page, close } = await open("?ws=acme&view=milestones", PHONE);
    try {
      await page.locator("[data-phone-header-slot] [data-lens-control]").waitFor();
      const m = await measure(page);
      expect(m.lines.filter((line) => line.top >= m.titleBottom - 4)).toHaveLength(0);
      expect(m.lines[0]!.controls[0]).toBe("Milestones views");
      expect(m.lines[0]!.controls[1]).toMatch(/^(Collapse|Expand) all$/);
      expect(m.sideways).toBe(false);
    } finally {
      await close();
    }
  }, 30_000);
});

/** The visible controls of one bar, by the line they sit on. */
async function barLines(page: Page, bar: string): Promise<number> {
  return page.locator(`${bar} button, ${bar} input, ${bar} [role="tablist"]`).evaluateAll((all) =>
    new Set(all.filter((el) => el.getBoundingClientRect().width > 2).map((el) => Math.round((el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2) / 8))).size,
  );
}

describe.skipIf(reason)("with the unified workflow on, on a desk", () => {
  for (const width of [1440, 1024]) {
    it(`shares Features' toolbar line between the lens and the page's actions, ${width}px`, async () => {
      setUnified(true);
      const { page, close } = await open("?ws=acme&view=plan&plan-lens=horizons", { viewport: { width, height: 900 } });
      try {
        await page.locator("[data-plan-bar] [data-lens-control]").waitFor();
        expect(await page.locator("[data-top-bar-lens-slot] [data-lens-control]").count()).toBe(0);
        expect(await barLines(page, "[data-plan-bar]")).toBe(1);
        const bar = page.locator("[data-plan-bar]");
        await bar.locator("[data-plan-fold-all]").waitFor();
        await bar.locator("[data-plan-capture-open]").waitFor();
        await bar.locator("[data-plan-import-open]").waitFor();
        // + Horizon is on the line from 900px of the page; under it, the row at the end of the outline.
        expect(await bar.locator("[data-plan-add-horizon]").isVisible()).toBe(width === 1440);
        expect(await page.locator("[data-plan-more]").isVisible()).toBe(false);
      } finally {
        await close();
      }
    }, 30_000);

    it(`shares Milestones' toolbar line between Open | Shipped and the page's actions, ${width}px`, async () => {
      setUnified(true);
      const { page, close } = await open("?ws=acme&view=milestones", { viewport: { width, height: 900 } });
      try {
        await page.locator("[data-milestones-toolbar] [data-lens-control]").waitFor();
        expect(await page.locator("[data-top-bar-lens-slot] [data-lens-control]").count()).toBe(0);
        expect(await barLines(page, "[data-milestones-toolbar]")).toBe(1);
        expect(await page.locator("[data-milestones-counts]").count()).toBe(0);
      } finally {
        await close();
      }
    }, 30_000);
  }

  it("keeps Open | Shipped in the top bar on a Milestones page with no toolbar line", async () => {
    setUnified(true);
    const { page, close } = await open("?ws=globex&view=milestones", { viewport: { width: 1440, height: 900 } });
    try {
      await page.locator("[data-create-milestone]").waitFor();
      await page.locator('[data-top-bar-lens-slot] [aria-label="Milestones views"]').waitFor();
      expect(await page.locator("[data-milestones-toolbar]").count()).toBe(0);
    } finally {
      await close();
    }
  }, 30_000);
});

describe.skipIf(reason)("with the unified workflow off", () => {
  it("leaves every control where it was on a phone", async () => {
    setUnified(false);
    const tasks = await open("?ws=acme&view=tree", PHONE);
    try {
      await tasks.page.locator("[data-mine-toggle]").waitFor();
      expect(await tasks.page.locator("[data-filter-chips] [data-mine-toggle], [data-filter-chips] [data-lens-control], [data-phone-chips-slot], [data-mine-switch]").count()).toBe(0);
      expect(await tasks.page.locator("[data-mine-toggle] [data-mine-hidden]").count()).toBe(1);
    } finally {
      await tasks.close();
    }
    const plan = await open("?ws=acme&view=plan&plan-lens=horizons", PHONE);
    try {
      await plan.page.locator("[data-phone-header-slot] [data-plan-lens]").first().waitFor();
      expect(await plan.page.locator("[data-plan-more], [data-plan-bar] [data-lens-control]").count()).toBe(0);
    } finally {
      await plan.close();
    }
  }, 30_000);

  it("leaves Plan's and Milestones' toolbars as they were on a desk", async () => {
    setUnified(false);
    const plan = await open("?ws=acme&view=plan&plan-lens=horizons", { viewport: { width: 1440, height: 900 } });
    try {
      await plan.page.locator("[data-plan-bar] [data-plan-lens]").first().waitFor();
      expect(await plan.page.locator("[data-lens-control], [data-plan-more]").count()).toBe(0);
    } finally {
      await plan.close();
    }
    const milestones = await open("?ws=acme&view=milestones", { viewport: { width: 1440, height: 900 } });
    try {
      await milestones.page.locator("[data-milestones-counts]").waitFor();
      expect(await milestones.page.locator("[data-lens-control]").count()).toBe(0);
    } finally {
      await milestones.close();
    }
  }, 30_000);
});
