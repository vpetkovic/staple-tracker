/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE SHELL, MEASURED — touch targets, sheets, tablet/desktop layout and poll reloads in a real
 * browser, against the real server and the built app. Overlay Back-history cases live in
 * `test/ui-phone-back-overlays.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BrowserContext, Page } from "playwright-core";
import { browserSkipReason } from "./fixtures/browser-support.js";
import {
  DESK,
  PHONE,
  TABLET,
  count,
  createPhoneBackHarness,
  settle,
  tap,
} from "./fixtures/phone-back-support.js";

const reason = browserSkipReason("ui-phone-back");

const harness = createPhoneBackHarness("staple-phone-back-");
const page = harness.page.bind(harness);
const startAgents = harness.startAgents.bind(harness);

beforeAll(async () => {
  if (reason) return;
  await harness.start();
}, 60_000);

afterAll(async () => {
  await harness.stop();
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
    await settle(p, 80);
  };
  const atLeast44 = async (p: Page, selector: string, index = 0) => {
    const t = await target(p, selector, index);
    expect(t, selector).not.toBeNull();
    expect(Math.min(t!.w, t!.h), `${selector} ${JSON.stringify(t)}`).toBeGreaterThanOrEqual(43.75);
    return t!;
  };

  it("the views' small controls are 44px targets on a phone, and keep their drawn size", async () => {
    const queue = await page("/?ws=alpha&view=queue");
    await queue.page.locator("[data-queue-next-open]").waitFor();
    expect((await atLeast44(queue.page, "[data-queue-next-open]")).drawnH).toBeLessThan(30);
    await queue.context.close();

    const tasks = await page("/?ws=beta&view=tasks");
    await tasks.page.locator(".staple-dep-badge").first().waitFor();
    await settle(tasks.page);
    const phoneBadges = await count(tasks.page, ".staple-dep-badge");
    expect(phoneBadges).toBeGreaterThanOrEqual(2);
    for (let index = 0; index < phoneBadges; index++) expect((await atLeast44(tasks.page, ".staple-dep-badge", index)).drawnH).toBe(20);
    await tasks.context.close();

    const graph = await page("/?ws=beta&view=graph");
    await graph.page.locator('[aria-label="collapse BET-7"]').waitFor();
    await settle(graph.page);
    for (const selector of ['[data-graph-zoom] button[aria-label="Zoom in"]', '[data-graph-zoom] button[aria-label="Zoom out"]', '[data-graph-fit]']) await atLeast44(graph.page, selector);
    // The epic's box is wider than a phone and its chevron sits at the right end.
    await dragIntoView(graph, '[aria-label="collapse BET-7"]');
    expect((await atLeast44(graph.page, '[aria-label="collapse BET-7"]')).drawnH).toBeLessThan(20);
    await graph.page.locator('[aria-label="collapse BET-7"]').tap();
    await graph.page.locator('[aria-label="expand BET-7"]').waitFor();
    await expect.poll(async () => {
      const t = await target(graph.page, '[aria-label="expand BET-7"]');
      return t ? Math.min(t.w, t.h) : 0;
    }, { timeout: 5_000 }).toBeGreaterThanOrEqual(43.75);
    expect((await atLeast44(graph.page, '[aria-label="expand BET-7"]')).drawnH).toBeLessThan(20);
    await graph.context.close();

    // The old Estimates address opens Analytics on its Estimates lens, for the same workspace.
    const estimates = await page("/?ws=alpha&view=estimate-accuracy");
    await estimates.page.locator("[data-analytics]").waitFor();
    await settle(estimates.page);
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
    await machine.page.locator('[data-settings-content] button[role="switch"]').first().waitFor();
    await settle(machine.page);
    // DELIBERATELY CHANGED: the switch is the page blocks' button (it was a checkbox); still a 44px target.
    await atLeast44(machine.page, '[data-settings-content] button[role="switch"]');
    await machine.context.close();

    // A desk with a mouse keeps every one of them at its drawn size.
    const heights = async (path: string, selectors: string[]) => {
      const { page: d, context } = await page(path, DESK);
      await d.locator(selectors[0]!).waitFor();
      await settle(d);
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
      await p.locator('[data-sheet="runs"] [data-runs-scope]').first().waitFor();
      await settle(p);
      await measureSheet(p, "runs");
      expect(await drawn(p, "[data-runs-scope]")).toEqual([52, 52]);
      await tap(p, '[data-sheet="runs"] button[aria-label="Close"]');
      await p.locator('[data-sheet="runs"]').waitFor({ state: "detached" });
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
    await p.locator('[data-sheet="workspaces"]').waitFor();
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
    await p.locator('button[aria-label="Actions for BET-4"]').waitFor();
    await settle(p);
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
    await settle(p);
    expect((await atLeast44(p, chevron)).drawnH).toBe(16);
    if ((await p.locator(chevron).getAttribute("data-expanded")) !== "true") {
      await p.locator(chevron).tap();
      await settle(p);
    }
    // Every badge, the two side by side on BET-8's row included.
    expect(await count(p, '.staple-row:has([aria-label="Actions for BET-8"]) .staple-dep-badge')).toBe(2);
    const badges = await count(p, ".staple-dep-badge");
    for (let index = 0; index < badges; index++) expect((await atLeast44(p, ".staple-dep-badge", index)).drawnH).toBe(20);
    await context.close();

    // The Graph frames a tablet at zoom 1, where its handles are drawn smallest.
    const graph = await page("/?ws=beta&view=graph", TABLET);
    await graph.page.locator('[aria-label="collapse BET-7"]').waitFor();
    await settle(graph.page);
    await dragIntoView(graph, '[aria-label="collapse BET-7"]');
    expect((await atLeast44(graph.page, '[aria-label="collapse BET-7"]')).drawnH).toBeLessThan(20);
    await graph.page.locator('[aria-label="collapse BET-7"]').tap();
    await graph.page.locator('[aria-label="expand BET-7"]').waitFor();
    await expect.poll(async () => {
      const t = await target(graph.page, '[aria-label="expand BET-7"]');
      return t ? Math.min(t.w, t.h) : 0;
    }, { timeout: 5_000 }).toBeGreaterThanOrEqual(43.75);
    expect((await atLeast44(graph.page, '[aria-label="expand BET-7"]')).drawnH).toBeLessThan(20);
    await graph.context.close();
  }, 30_000);

  it("phone search takes the header row: nothing wider than the screen, nothing scrolled sideways", async () => {
    const { page: p, context } = await page("/?view=tasks");
    await tap(p, 'button[aria-label="Search tasks"]');
    await p.locator("[data-filter-search]").waitFor();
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
    await p.locator("[data-filter-clear]").waitFor();
    await expect.poll(() => strip.evaluate((element) => element.scrollLeft)).toBe(0);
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
    await p.locator("[data-workspace-list]").waitFor();
    await settle(p);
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
    await expect.poll(() => new URL(p.url()).searchParams.get("ws")).toBe("alpha");
    // Reopened on a workspace, the list starts on that workspace.
    await p.locator('[data-workspace-switcher="head"]').focus();
    await p.keyboard.press("Enter");
    await p.locator("[data-workspace-list]").waitFor();
    await settle(p);
    expect(await selected()).toBe("alpha");
    await p.keyboard.press("Escape");
    await p.locator("[data-workspace-popover]").waitFor({ state: "detached" });
    expect(await count(p, "[data-workspace-popover]")).toBe(0);
    await context.close();
  }, 30_000);

  it("the Graph shows the chosen workspace, not the whole hub", async () => {
    // alpha has no dependencies of its own; beta does.
    const alpha = await page("/?ws=alpha&view=graph");
    await alpha.page.locator("main", { hasText: "No dependencies yet" }).waitFor();
    expect(await count(alpha.page, ".react-flow__node")).toBe(0);
    expect(await alpha.page.locator("main").innerText()).toContain("No dependencies yet");
    await alpha.context.close();
    const all = await page("/?view=graph");
    await all.page.locator(".react-flow__node").first().waitFor();
    expect(await count(all.page, ".react-flow__node")).toBeGreaterThan(0);
    await all.context.close();
  }, 30_000);

  it("a Graph the filters emptied says so in the words the task list uses, with the fixes beside it", async () => {
    const { page: p, context } = await page("/?ws=beta&view=graph");
    await p.locator('[data-filter-preset="high-priority"]').waitFor();
    await settle(p);
    await tap(p, '[data-filter-preset="high-priority"]');
    await p.locator("[data-filter-empty-explained]").waitFor();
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
    await p.locator('[data-vocabulary-more="todo"]').waitFor();
    await settle(p);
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
    const context = await harness.browser().newContext(DESK);
    const p = await context.newPage();
    const reads: string[] = [];
    p.on("request", (request) => {
      if (request.url().includes("/api/settings")) reads.push(request.url());
    });
    await p.goto(`${harness.origin()}/?view=tasks&token=${harness.token()}`, { waitUntil: "networkidle" });
    await settle(p);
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
    await p.getByRole("textbox", { name: "Label for todo" }).waitFor();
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
