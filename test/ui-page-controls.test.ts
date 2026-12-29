/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * ONE CONTROLS LINE PER PAGE, in a real browser against the real server and the built app. With
 * the unified workflow on, a phone (390px, touch) draws each page's controls on at most one line
 * under its name, no line holds a single control beside empty space, and the name's own row is
 * never the name alone: Tasks' List | Graph and Mine | All lead the quick-filter line, Features'
 * icon controls (Collapse all, filter, + Idea, More) sit beside its name with the lens and the
 * "Show only" pills on the line under it, Milestones' Open | Shipped sits with its fold and Done
 * beside the name.
 * Every control keeps its desk size and reaches 44px, a field is 16px, and nothing scrolls the page
 * sideways. On a desk Features' and Milestones' lenses share the toolbar line with the page's
 * actions. With the experiment off each control is where it always was (the byte-for-byte pin is
 * `src/ui/app/src/components/page-controls-flag-off.test.tsx`), except Mine | All: under either
 * flag state it leads the filter line (first in the desk's toolbar, first in the phone's strip),
 * and only where Mine would hide something.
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
  // Mine | All with no reason: a one-member workspace, and a shared one where the teammate's only task is done.
  const sharedWith = (slug: string, members: Array<{ memberId: string; name: string }>, seed: (store: typeof ws.store) => void) => {
    const other = initWorkspace({ global: true, slug }).store;
    seed(other);
    writeMembersCache(home, {
      version: MEMBERS_CACHE_VERSION,
      repositoryId: (other.db.prepare("SELECT repository_id FROM sync_state WHERE id = 1").get() as { repository_id: string }).repository_id,
      fetchedAt: "2026-12-01T12:00:00.000Z",
      self: { memberId: "m-maya", deviceId: "d-maya" },
      members: members.map((member) => ({ ...member, isOwner: member.memberId === "m-maya", removed: false, devices: [] })),
    });
    other.db.close();
  };
  sharedWith("solo", [{ memberId: "m-maya", name: "maya" }], (other) => {
    other.updateIssue(other.createIssue({ title: "Card form" }).id, { assignee: "maya" });
    // An agent's handle is nobody's member name: Mine keeps it.
    other.updateIssue(other.createIssue({ title: "Receipt email" }).id, { assignee: "claude-ab12" });
  });
  sharedWith("quiet", [{ memberId: "m-maya", name: "maya" }, { memberId: "m-jon", name: "jon" }], (other) => {
    other.updateIssue(other.createIssue({ title: "Card form" }).id, { assignee: "maya" });
    other.updateIssue(other.createIssue({ title: "Receipt email" }).id, { assignee: "jon", status: "done" });
  });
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

/** The controls in the page name's own row: never the name alone beside empty space. */
function besideName(m: Measure, page: string): Line {
  const row = m.lines.filter((line) => line.top < m.titleBottom - 4);
  expect(row, `${page}: the name's row holds only the name: ${JSON.stringify(m.lines)}`).toHaveLength(1);
  return row[0]!;
}

/** VP's phone rule: at most one controls line under the name, none with one control beside empty space, and the name never alone in its row. */
function oneLine(m: Measure, page: string): Line {
  besideName(m, page);
  const under = m.lines.filter((line) => line.top >= m.titleBottom - 4);
  expect(under, `${page}: the lines under the name: ${JSON.stringify(m.lines)}`).toHaveLength(1);
  // The name's own row holds the name too, so only the line under it can be one control beside empty space.
  for (const line of under) {
    if (line.controls.length === 1) expect(line.covered, `${page}: "${line.controls[0]}" alone on a line`).toBeGreaterThanOrEqual(0.5);
  }
  expect(m.sideways, `${page}: the page scrolls sideways`).toBe(false);
  for (const size of m.sizes) {
    expect(size.drawn, `${page}: ${size.name} drawn at desk size`).toBeLessThanOrEqual(44);
    expect(size.reach, `${page}: ${size.name} reaches 44px`).toBeGreaterThanOrEqual(43.5);
  }
  return under[0]!;
}

/** The list's last line under Mine: what it hid, in words, and a Show all that a finger reaches. */
async function expectHiddenLine(page: Page, words: string): Promise<void> {
  const line = page.locator("[data-mine-hidden-line]");
  await line.waitFor();
  expect(await line.textContent()).toContain(words);
  const reach = await page.locator("[data-mine-show-all]").evaluate((el) => {
    const before = getComputedStyle(el, "::before");
    return Math.max(el.getBoundingClientRect().height, parseFloat(before.height) || 0);
  });
  expect(reach, "Show all reaches 44px").toBeGreaterThanOrEqual(43.5);
}

/** Where Mine | All sits on a desk: first in the toolbar, its divider, then Filter. */
async function deskLead(page: Page): Promise<{ switchRight: number; dividerLeft: number; dividerRight: number; filterLeft: number; reach: number }> {
  return page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const option = document.querySelector('[data-toolbar] [data-mine-option="mine"]')!;
    return {
      switchRight: box("[data-toolbar] [data-filter-lead-slot] [data-mine-switch]").right,
      dividerLeft: box("[data-toolbar] [data-filter-lead-divider]").left,
      dividerRight: box("[data-toolbar] [data-filter-lead-divider]").right,
      filterLeft: box("[data-toolbar] [data-filter-add]").left,
      reach: parseFloat(getComputedStyle(option, "::before").height) || 0,
    };
  });
}

describe.skipIf(reason)("with the unified workflow on, on a phone", () => {
  it("puts Tasks' List | Graph and Mine | All on the quick-filter line, and says what Mine hides in the list", async () => {
    setUnified(true);
    const { page, close } = await open("?ws=acme&view=tree", PHONE);
    try {
      await page.locator("[data-filter-chips] [data-mine-switch]").waitFor();
      const line = oneLine(await measure(page), "Tasks");
      expect(line.controls.slice(0, 2)).toEqual(["Tasks views", "Whose work"]);
      // Beside Mine, "My tasks" says what it filters, and "me" is this computer's member.
      expect(line.controls).toContain("Assigned to me");
      expect(line.controls).not.toContain("My tasks");
      // Nothing is left in the header's second row: All says what Mine hides, and the list's last line says it in words.
      expect(await page.locator("[data-phone-header-slot] [data-lens-control]").count()).toBe(0);
      expect(await page.locator("[data-mine-toggle]").count()).toBe(1);
      const all = page.locator('[data-mine-switch] [data-mine-option="all"]');
      await expect.poll(() => all.getAttribute("data-mine-hidden")).toBe("1");
      expect(await all.getAttribute("aria-label")).toBe("All, 1 assigned to jon hidden");
      expect((await all.textContent())?.trim()).toBe("All+1");
      await expectHiddenLine(page, "1 task assigned to jon is hidden");
      // Show all switches the list, and the line goes with what it said.
      await page.locator("[data-mine-show-all]").tap();
      await expect.poll(() => page.locator("[data-mine-toggle]").getAttribute("data-mine-toggle")).toBe("all");
      expect(await all.getAttribute("data-mine-hidden")).toBeNull();
      expect(await page.locator("[data-mine-hidden-line]").count()).toBe(0);
      // And Mine brings both back.
      await page.locator('[data-mine-switch] [data-mine-option="mine"]').tap();
      await expect.poll(() => all.getAttribute("data-mine-hidden")).toBe("1");
      await page.locator("[data-mine-hidden-line]").waitFor();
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
      expect(sizes.length).toBeGreaterThanOrEqual(3);
      for (const size of sizes) {
        expect(size.drawn).toBeLessThanOrEqual(40);
        expect(size.reach).toBeGreaterThanOrEqual(43.5);
      }
    } finally {
      await close();
    }
  }, 30_000);

  for (const lens of ["ideas", "horizons", "timeline"] as const) {
    it(`puts Features' icon controls beside its name and the lens with the Show only pills under it (${lens})`, async () => {
      setUnified(true);
      const { page, close } = await open(`?ws=acme&view=plan&plan-lens=${lens}`, PHONE);
      try {
        // The page is drawn once its lens is; what sits beside the name is measured, not waited for.
        await page.locator("[data-plan-bar] [data-lens-control]").waitFor();
        await page.waitForTimeout(150);
        const m = await measure(page);
        const line = oneLine(m, `Features › ${lens}`);
        // Beside the name: the filter, + New and More, on every lens.
        expect(besideName(m, `Features › ${lens}`).controls).toEqual(["Filter features", "New", "More"]);
        // Under it: the lens first, then the "Show only" pills, one line.
        expect(line.controls[0]).toBe("Features views");
        expect(line.controls.slice(1).map((name) => name.replace(/\d+$/, ""))).toEqual(["Needs you", "Overdue", "Start overdue"]);
        expect(await page.locator("[data-plan-bar] [data-plan-search-toggle], [data-plan-bar] [data-plan-more], [data-plan-bar] [data-plan-new]").count()).toBe(0);
        // More holds the rare actions: Collapse all on the Roadmap, History, All not scheduled, Import; Show only is not in it.
        await page.locator("[data-plan-more]").tap();
        const menu = page.locator("[data-plan-more-menu]");
        await menu.waitFor();
        expect(await menu.locator("[data-plan-focus]").count()).toBe(0);
        expect(await menu.locator("[data-plan-more-import]").count()).toBe(1);
        expect(await menu.locator("[data-plan-more-history]").count()).toBe(1);
        expect(await menu.locator("[data-plan-more-fold]").count()).toBe(lens === "horizons" ? 1 : 0);
        for (const height of await menu.locator("button").evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))) expect(height).toBeGreaterThanOrEqual(44);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        // A pill narrows the page from the line.
        await page.locator('[data-plan-bar] [data-plan-focus="late"]').tap();
        await expect.poll(() => page.locator('[data-plan-bar] [data-plan-focus="late"]').getAttribute("aria-pressed")).toBe("true");
        // The open filter takes the name's row over, as Tasks' search does: no new line, its field 16px so focus never zooms.
        await page.locator("[data-plan-search-toggle]").tap();
        const field = page.getByRole("textbox", { name: "Filter features" });
        await field.waitFor();
        expect(await field.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
        const row = await page.locator("[data-content-frame] > header > div").first().boundingBox();
        const box = await field.boundingBox();
        expect(box!.y).toBeGreaterThanOrEqual(row!.y);
        expect(box!.y + box!.height).toBeLessThanOrEqual(row!.y + row!.height);
        expect(box!.width).toBeGreaterThan(250);
        const shut = await page.locator("[data-plan-search-close]").boundingBox();
        expect(shut!.x).toBeGreaterThanOrEqual(box!.x + box!.width);
        expect(shut!.x + shut!.width).toBeLessThanOrEqual(390);
        // What the field covers is hidden, so Tab and a screen reader skip it; the line under it stays.
        expect(await page.locator("[data-plan-more]").evaluate((el) => getComputedStyle(el).visibility)).toBe("hidden");
        expect(await page.locator("[data-plan-bar] [data-lens-control]").evaluate((el) => getComputedStyle(el).visibility)).toBe("visible");
        // Its close button puts the row back and gives focus to the filter button.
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

  it("fits Features' Roadmap on a 360px phone, and leads with a pill that is turned on, in view", async () => {
    setUnified(true);
    const { page, close } = await open("?ws=acme&view=plan&plan-lens=horizons", { ...PHONE, viewport: { width: 360, height: 780 } });
    try {
      await page.locator("[data-plan-bar] [data-lens-control]").waitFor();
      await page.waitForTimeout(150);
      oneLine(await measure(page), "Features › Roadmap at 360px");
      const more = await page.locator("[data-plan-more]").boundingBox();
      expect(more!.x + more!.width).toBeLessThanOrEqual(360);
      const lens = await page.locator("[data-plan-bar] [data-lens-control]").boundingBox();
      expect(lens!.x).toBeGreaterThanOrEqual(0);
      // The last pill starts past the screen's edge; turned on, the line scrolls it into view.
      const last = page.locator('[data-plan-bar] [data-plan-focus="notStarted"]');
      const before = await last.boundingBox();
      expect(before!.x + before!.width).toBeGreaterThan(360);
      // A tap scrolls the line to reach it; turned on it leads the pills, and the line goes back to its start.
      await last.tap();
      await expect.poll(() => last.getAttribute("aria-pressed")).toBe("true");
      await expect.poll(async () => { const box = await last.boundingBox(); return box!.x + box!.width <= 360; }).toBe(true);
      await expect.poll(() => page.locator("[data-plan-bar]").evaluate((el) => el.scrollLeft)).toBe(0);
      // It leads the pills, right after the lens, and stays in view when the lens changes.
      await page.locator("[data-plan-bar]").evaluate((el) => (el.scrollLeft = 0));
      await page.locator('[data-plan-bar] [data-lens="ideas"]').tap();
      await page.locator('[data-plan-bar] [data-lens="ideas"][data-state="active"]').waitFor();
      const order = await page.locator("[data-plan-bar] [data-plan-focus]").evaluateAll((all) => all.map((el) => el.getAttribute("data-plan-focus")));
      expect(order[0]).toBe("notStarted");
      const after = await last.boundingBox();
      expect(after!.x).toBeGreaterThanOrEqual(0);
      expect(after!.x + after!.width).toBeLessThanOrEqual(360);
    } finally {
      await close();
    }
  }, 30_000);

  it("keeps Features' and Milestones' controls beside the name after a record page closes over the page", async () => {
    setUnified(true);
    const { page, close } = await open("?ws=acme&view=milestones", PHONE);
    try {
      const port = (ui.server.address() as AddressInfo).port;
      const ref = await page.locator("[data-milestone-open]").first().getAttribute("data-milestone-open");
      for (const [path, controls] of [
        [`?ws=acme&view=plan&plan-lens=horizons&issue=ACME-1`, "[data-phone-header-slot] [data-plan-header-controls]"],
        [`?ws=acme&view=milestones&issue=${ref}`, "[data-phone-header-slot] [data-lens-control]"],
      ] as const) {
        await page.goto(`http://127.0.0.1:${port}/${path}&page=full&tab=overview&token=${ui.token}`);
        // The record page is up (its back control drawn) before it is closed: a tap
        // during its own load could land before the page behind it is restored.
        await page.locator("[data-record-phone-header] [data-record-back]").waitFor({ timeout: 10_000 });
        await page.locator("[data-record-back]").first().tap();
        // The shell draws its header again as the page closes; the page's controls find it.
        await page.locator(controls).waitFor({ timeout: 10_000 });
      }
    } finally {
      await close();
    }
  }, 30_000);

  it("keeps the name's row filled while Features loads on a phone", async () => {
    setUnified(true);
    const context = await browser.newContext({ ...PHONE, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      await page.route("**/api/plan**", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.continue();
      });
      const port = (ui.server.address() as AddressInfo).port;
      await page.goto(`http://127.0.0.1:${port}/?ws=acme&view=plan&plan-lens=horizons&token=${ui.token}`);
      await page.locator("[data-plan-loading]").waitFor();
      // The filter, + New and More: the controls that follow, in their places.
      expect(await page.locator("[data-phone-header-slot] [data-plan-header-controls-loading] > *").count()).toBe(3);
      await page.locator("[data-phone-header-slot] [data-plan-header-controls]").waitFor({ timeout: 10_000 });
      expect(await page.locator("[data-plan-header-controls-loading]").count()).toBe(0);
    } finally {
      await context.close();
    }
  }, 30_000);

  it("draws the lens filling a line under the name on All workspaces' Features at 320px, where both do not fit beside it", async () => {
    setUnified(true);
    const { page, close } = await open("?view=plan&plan-lens=horizons", { ...PHONE, viewport: { width: 320, height: 700 } });
    try {
      await page.locator("[data-plan-header-controls] [data-plan-search-toggle]").waitFor();
      const m = await measure(page);
      const line = oneLine(m, "All workspaces › Features at 320px");
      expect(besideName(m, "All workspaces › Features at 320px").controls).toEqual(["Filter features"]);
      expect(line.controls).toEqual(["Features views"]);
      expect(line.covered).toBeGreaterThan(0.85);
      const search = await page.locator("[data-plan-search-toggle]").boundingBox();
      expect(search!.x + search!.width).toBeLessThanOrEqual(320);
    } finally {
      await close();
    }
  }, 30_000);

  for (const width of [390, 360]) {
    it(`fits All workspaces' Features lens and filter beside the name, no line under it, ${width}px`, async () => {
      setUnified(true);
      const { page, close } = await open("?view=plan&plan-lens=horizons", { ...PHONE, viewport: { width, height: 844 } });
      try {
        await page.locator("[data-plan-header-controls] [data-plan-search-toggle]").waitFor();
        const m = await measure(page);
        expect(m.lines.filter((line) => line.top >= m.titleBottom - 4)).toHaveLength(0);
        expect(besideName(m, "All workspaces › Features").controls).toEqual(["Features views", "Filter features"]);
        expect(m.sideways).toBe(false);
        const search = await page.locator("[data-plan-search-toggle]").boundingBox();
        expect(search!.x + search!.width).toBeLessThanOrEqual(width);
        expect(await page.locator("[data-content-frame] > header h1").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      } finally {
        await close();
      }
    }, 30_000);
  }

  it("keeps Milestones' Open | Shipped, its fold and Done beside the page name", async () => {
    setUnified(true);
    const { page, close } = await open("?ws=acme&view=milestones", PHONE);
    try {
      await page.locator("[data-phone-header-slot] [data-lens-control]").waitFor();
      const m = await measure(page);
      expect(m.lines.filter((line) => line.top >= m.titleBottom - 4)).toHaveLength(0);
      besideName(m, "Milestones");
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
        // The filter, ⋯ and + New on the right; Collapse all, Import and + Horizon live in ⋯ and + New.
        await bar.locator("[data-plan-more]").waitFor();
        await bar.locator("[data-plan-new]").waitFor();
        expect(await bar.locator("[data-plan-fold-all], [data-plan-import-open], [data-plan-add-horizon]").count()).toBe(0);
        await bar.locator("[data-plan-new]").click();
        await page.locator("[data-plan-new-menu] [data-plan-new-horizon-open]").waitFor();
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
  it("leaves every control where it was on a phone, with Mine | All leading the quick filters", async () => {
    setUnified(false);
    const tasks = await open("?ws=acme&view=tree", PHONE);
    try {
      await tasks.page.locator("[data-filter-chips] [data-mine-switch]").waitFor();
      expect(await tasks.page.locator("[data-mine-toggle]").count()).toBe(1);
      expect(await tasks.page.locator("[data-lens-control]").count()).toBe(0);
      const m = await measure(tasks.page);
      const strip = m.lines.find((line) => line.controls.includes("Whose work"))!;
      expect(strip.controls[0]).toBe("Whose work");
      expect(strip.controls).toContain("Assigned to me");
      for (const size of m.sizes.filter((entry) => entry.name === "Mine" || entry.name.startsWith("All"))) {
        expect(size.drawn, `${size.name} drawn at desk size`).toBeLessThanOrEqual(28);
        expect(size.reach, `${size.name} reaches 44px`).toBeGreaterThanOrEqual(43.5);
      }
      await expectHiddenLine(tasks.page, "1 task assigned to jon is hidden");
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

describe.skipIf(reason)("Mine | All, under either flag state", () => {
  for (const unified of [true, false]) {
    it(`leads the desk's toolbar before Filter, says what Mine hides, and clears on Show all (unified ${unified ? "on" : "off"})`, async () => {
      setUnified(unified);
      const { page, close } = await open("?ws=acme&view=tree", { viewport: { width: 1440, height: 900 } });
      try {
        await page.locator("[data-toolbar] [data-filter-lead-slot] [data-mine-switch]").waitFor();
        expect(await page.locator("[data-mine-switch]").count()).toBe(1);
        const lead = await deskLead(page);
        expect(lead.dividerLeft).toBeGreaterThanOrEqual(lead.switchRight);
        expect(lead.filterLeft).toBeGreaterThanOrEqual(lead.dividerRight - 1);
        expect(lead.reach).toBeGreaterThanOrEqual(43.5);
        expect(await page.locator('[data-filter-preset="mine"]').textContent()).toBe("Assigned to me");
        await expectHiddenLine(page, "1 task assigned to jon is hidden");
        await page.locator("[data-mine-show-all]").click();
        await expect.poll(() => page.locator("[data-mine-toggle]").getAttribute("data-mine-toggle")).toBe("all");
        expect(await page.locator("[data-mine-hidden-line]").count()).toBe(0);
        await page.locator('[data-mine-option="mine"]').click();
        await page.locator("[data-mine-hidden-line]").waitFor();
      } finally {
        await close();
      }
    }, 30_000);

    for (const [ws, why] of [["solo", "a one-member workspace"], ["quiet", "a shared workspace where no teammate holds an open task"]] as const) {
      it(`is not drawn in ${why}, on a desk and a phone (unified ${unified ? "on" : "off"})`, async () => {
        setUnified(unified);
        for (const options of [{ viewport: { width: 1440, height: 900 } }, PHONE]) {
          const { page, close } = await open(`?ws=${ws}&view=tree`, options);
          try {
            await page.locator('[data-filter-preset="mine"]').waitFor();
            await page.getByText("Card form").first().waitFor();
            // The members list arrives with the page's first poll: give it time to have said something.
            await page.waitForTimeout(1600);
            expect(await page.locator("[data-mine-switch], [data-mine-hidden-line]").count()).toBe(0);
            // The list is whole: the agent's task in solo; in quiet, jon's done task waits behind Done, not behind Mine.
            expect(await page.getByText("Receipt email").count()).toBe(ws === "solo" ? 1 : 0);
            expect(await page.locator('[data-filter-preset="mine"]').textContent()).toBe("My tasks");
            if (options === PHONE) continue;
            expect(await page.locator("[data-toolbar] [data-filter-lead-divider]").isVisible()).toBe(false);
            if (ws === "quiet") {
              // Showing Done brings jon's finished task back into view: now Mine would hide it, so the switch is drawn.
              await page.locator("[data-filter-done]").click();
              await page.locator("[data-toolbar] [data-mine-switch]").waitFor();
              expect(await page.locator('[data-filter-preset="mine"]').textContent()).toBe("Assigned to me");
              await page.locator("[data-filter-done]").click();
              await expect.poll(() => page.locator("[data-mine-switch]").count()).toBe(0);
            }
          } finally {
            await close();
          }
        }
      }, 45_000);
    }
  }
});
