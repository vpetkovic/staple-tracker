/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE LENS CONTROL AND THE CREATE MENU (unified workflow), in a real browser against the real
 * server and the built app: Tasks' List | Graph sits in the top bar's lens slot on a desk and leads
 * the quick-filter line on a phone, follows `lens=` in the address through a pick, Back, Forward and
 * a reload; New task still creates in one click and C, and its caret's menu (and Alt+Down, E and I)
 * opens New epic, New idea and New milestone. With the experiment off none of it is drawn and E and
 * I do nothing.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same
 * rule as ui-unified-nav.test.ts; in CI it must run). Servers are in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-lens-and-create");

let home: string;
let single: UiHandle;
let browser: Browser;
let dbPath = "";
const at = (ui: UiHandle) => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;

function setUnified(on: boolean): void {
  updateConfig(home, { labs: { unifiedWorkflow: on } });
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-lens-create-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "acme" });
  const epic = ws.store.createIssue({ title: "Checkout: one page", kind: "epic" });
  const task = ws.store.createIssue({ title: "Card form", parent: epic.identifier });
  ws.store.createIssue({ title: "Receipt email", parent: epic.identifier, blockedBy: [task.identifier] });
  // A review waiting on a person: an Inbox row that cannot be dismissed.
  const review = ws.store.createIssue({ title: "Refund flow" });
  ws.store.updateIssue(review.id, { status: "in_progress", assignee: "dev" });
  ws.store.updateIssue(review.id, { status: "in_review" });
  dbPath = ws.dbPath;
  ws.store.db.close();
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
const chosen = (p: Page, scope: string) => p.locator(`${scope} [data-lens-control] [role="tab"][aria-selected="true"]`).getAttribute("data-lens");
const DESK_SLOT = "[data-top-bar-lens-slot]";
const PHONE_SLOT = "[data-phone-header-slot]";
/** The phone's one controls line under the name: the quick-filter strip, which the lens leads. */
const PHONE_LINE = "[data-filter-chips]";

describe.skipIf(Boolean(reason))("the lens control", () => {
  it("sits after the page name on a desk and follows lens= through a pick, Back, Forward and a reload", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?view=tasks");
    const tablist = page.locator(`${DESK_SLOT} [role="tablist"]`);
    expect(await tablist.getAttribute("aria-label")).toBe("Tasks views");
    expect(await chosen(page, DESK_SLOT)).toBe("list");
    // Beside the heading, 28px high, its segments 24px.
    const heading = await page.locator("[data-top-bar-title] h1").boundingBox();
    const box = await tablist.boundingBox();
    expect(box!.x).toBeGreaterThan(heading!.x + heading!.width);
    expect(box!.x - (heading!.x + heading!.width)).toBeLessThanOrEqual(14);
    expect(Math.round(box!.height)).toBe(28);
    expect(Math.round((await page.locator(`${DESK_SLOT} [data-lens="list"]`).boundingBox())!.height)).toBe(24);

    await page.locator(`${DESK_SLOT} [data-lens="graph"]`).click();
    await expect.poll(() => param(page, "lens")).toBe("graph");
    expect(param(page, "view")).toBe("tasks");
    await page.locator("[data-graph-mode]").first().waitFor();
    expect(await chosen(page, DESK_SLOT)).toBe("graph");

    await page.goBack();
    await expect.poll(() => param(page, "lens")).toBeNull();
    await expect.poll(() => chosen(page, DESK_SLOT)).toBe("list");
    await page.goForward();
    await expect.poll(() => param(page, "lens")).toBe("graph");
    await expect.poll(() => chosen(page, DESK_SLOT)).toBe("graph");
    await page.reload();
    await page.locator(`${DESK_SLOT} [data-lens-control]`).waitFor();
    expect(await chosen(page, DESK_SLOT)).toBe("graph");

    // The keyboard: the chosen segment is the tab stop, and an arrow chooses the next lens.
    await page.locator(`${DESK_SLOT} [data-lens="graph"]`).focus();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => param(page, "lens")).toBeNull();
    await expect.poll(() => chosen(page, DESK_SLOT)).toBe("list");

    // A page with no lenses of the shell's leaves the slot empty.
    await page.locator('[data-nav-item="view:attention"]').click();
    await expect.poll(() => param(page, "view")).toBe("inbox");
    expect(await page.locator(`${DESK_SLOT} [data-lens-control]`).count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("leads the phone's quick-filter line at desk size with a 44px tap area, and a tap goes to the lens", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?view=tasks", PHONE);
    await page.locator(`${PHONE_LINE} [data-lens-control]`).waitFor();
    expect(await page.locator(DESK_SLOT).count()).toBe(0);
    // One controls line under the name: the header's slot keeps no row of its own for the lens.
    expect(await page.locator(`${PHONE_SLOT} [data-lens-control]`).count()).toBe(0);
    expect(await page.locator("header h1").first().innerText()).toBe("Tasks");
    const sizes = await page.locator(`${PHONE_LINE} [data-lens="graph"]`).evaluate((segment) => {
      const box = segment.getBoundingClientRect();
      const tap = getComputedStyle(segment, "::before");
      return { height: box.height, tap: parseFloat(tap.top), list: segment.parentElement!.getBoundingClientRect().height };
    });
    expect(Math.round(sizes.height)).toBe(24);
    expect(Math.round(sizes.list)).toBe(28);
    // 11px above and below the 22px inside a 24px segment's border: 44px to hit.
    expect(sizes.tap).toBe(-11);
    const hits = await page.locator(`${PHONE_LINE} [data-lens="graph"]`).evaluate((segment) => {
      const box = segment.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const at = (y: number) => segment.contains(document.elementFromPoint(x, y));
      return { above: at(box.top - 9.5), below: at(box.bottom + 9.5), outside: at(box.top - 12) };
    });
    expect(hits).toEqual({ above: true, below: true, outside: false });
    // Nothing in the header spills past the screen, and the control never covers the page name.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const lens of ["list", "graph"]) {
      if (lens === "graph") {
        await page.locator(`${PHONE_LINE} [data-lens="graph"]`).tap();
        await expect.poll(() => chosen(page, PHONE_LINE)).toBe("graph");
      }
      const clash = await page.evaluate(() => {
        const name = document.querySelector("header h1")!.getBoundingClientRect();
        const control = document.querySelector("[data-filter-chips] [role=tablist]")!.getBoundingClientRect();
        const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        // The header's other controls (the FilterBar's), each where it was.
        const others = [...document.querySelectorAll("header button")].filter((button) => !button.closest("[data-filter-chips]"));
        return { name: overlap(name, control), bar: others.some((button) => overlap(button.getBoundingClientRect(), control)), others: others.length, left: control.left };
      });
      expect(clash.others, lens).toBeGreaterThan(0);
      expect(clash, lens).toEqual({ name: false, bar: false, others: clash.others, left: clash.left });
      expect(clash.left, lens).toBeGreaterThanOrEqual(0);
    }
    await page.goBack();
    await expect.poll(() => chosen(page, PHONE_LINE)).toBe("list");
    await page.locator(`${PHONE_LINE} [data-lens="graph"]`).tap();
    await expect.poll(() => param(page, "lens")).toBe("graph");
    await expect.poll(() => chosen(page, PHONE_LINE)).toBe("graph");
    // The heading names the page; the lens is the control's (and the heading's, for a screen reader only).
    expect(await page.locator("header h1").first().evaluate((h1) => h1.firstChild?.textContent)).toBe("Tasks");
    expect(await page.locator("header h1 .sr-only").first().textContent()).toBe(" › Graph");
    await page.goBack();
    await expect.poll(() => chosen(page, PHONE_LINE)).toBe("list");
    expect(errors).toEqual([]);
    await close();
  }, 60_000);
});

describe.skipIf(Boolean(reason))("New task and the create menu", () => {
  it("creates a task in one click and with C, and the caret's menu teaches the rest", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?view=tasks");
    await page.locator("[data-top-new-task]").click();
    await page.locator("[data-create-dialog]").waitFor();
    expect(await page.locator("[data-create-kind]").innerText()).toContain("Task");
    await page.keyboard.press("Escape");
    await page.locator("[data-create-dialog]").waitFor({ state: "detached" });
    await page.keyboard.press("c");
    await page.locator("[data-create-dialog]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("[data-create-dialog]").waitFor({ state: "detached" });

    await page.locator("[data-create-menu-trigger]").click();
    const menu = page.locator("[data-create-menu]");
    await menu.waitFor();
    const items = await menu.locator("[data-create-item]").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
    expect(items).toEqual([
      "New task One piece of work C",
      "New epic A feature you start now. No plan needed E",
      "New idea A feature to think through first I",
      "New milestone A date, work from anywhere, and what must be true",
    ]);
    // 336px, aligned to the button's right edge.
    const menuBox = (await menu.boundingBox())!;
    const split = (await page.locator("[data-create-split]").boundingBox())!;
    expect(Math.round(menuBox.width)).toBe(336);
    expect(Math.abs(menuBox.x + menuBox.width - (split.x + split.width))).toBeLessThanOrEqual(1);
    await menu.locator('[data-create-item="epic"]').click();
    await page.locator("[data-create-dialog]").waitFor();
    expect(await page.locator("[data-create-kind]").innerText()).toContain("Epic");
    await page.keyboard.press("Escape");
    await page.locator("[data-create-dialog]").waitFor({ state: "detached" });

    // The milestone item opens the same dialog on Milestone.
    await page.locator("[data-create-menu-trigger]").click();
    await menu.locator('[data-create-item="milestone"]').click();
    await page.locator("[data-create-dialog]").waitFor();
    expect(await page.locator("[data-create-kind]").innerText()).toContain("Milestone");
    await page.keyboard.press("Escape");
    await page.locator("[data-create-dialog]").waitFor({ state: "detached" });

    // Alt+Down on New task opens the menu; its items take their first letter.
    await page.locator("[data-top-new-task]").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await menu.waitFor();
    expect(await page.locator("[data-create-menu-trigger]").getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });

    // E is New epic, and the form names what it makes.
    await page.locator("body").click({ position: { x: 700, y: 600 } });
    await page.keyboard.press("e");
    await page.locator("[data-create-dialog]").waitFor();
    expect(await page.locator("[data-create-kind]").innerText()).toContain("Epic");
    expect(await page.locator("[data-create-dialog] [data-slot=dialog-title]").innerText()).toBe("New epic");
    expect(await page.locator("[data-create-submit]").innerText()).toBe("Create epic");
    await page.keyboard.press("Escape");
    await page.locator("[data-create-dialog]").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("leaves an Inbox row's letters to the Inbox: e on a row that cannot be dismissed opens nothing", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?view=inbox");
    const row = page.locator("[data-attention-row]").first();
    await row.waitFor({ timeout: 10_000 });
    await row.focus();
    await page.keyboard.press("e");
    await page.keyboard.press("i");
    await page.waitForTimeout(400);
    expect(await page.locator('[role="dialog"]').count()).toBe(0);
    // Off the row, E is New epic again.
    await page.locator("[data-top-bar-title] h1").click();
    await page.keyboard.press("e");
    await page.locator("[data-create-dialog]").waitFor();
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("captures an idea from I, and it opens in the drawer and is listed in the plan", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?view=tasks");
    await page.keyboard.press("i");
    await page.locator("[data-capture-idea-dialog]").waitFor();
    expect(await page.locator("[data-capture-idea-submit]").isDisabled()).toBe(true);
    await page.locator("[data-capture-idea-title]").fill("Offline receipts");
    await page.keyboard.press("Enter");
    await page.locator("[data-capture-idea-dialog]").waitFor({ state: "detached" });
    await expect.poll(() => param(page, "issue"), { timeout: 10_000 }).toMatch(/^I-/);
    const plan = await page.evaluate(async (token) => {
      const response = await fetch(`/api/plan?ws=acme`, { headers: { "x-staple-token": token } });
      return (await response.json()) as { ideas: Array<{ title: string; maturity?: string }> };
    }, single.token);
    expect(plan.ideas.map((idea) => idea.title)).toContain("Offline receipts");
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("draws none of it with the experiment off: one New task button, no lens control, and E and I do nothing", async () => {
    setUnified(false);
    const { page, errors, close } = await open("/?view=tasks");
    expect(await page.locator("[data-top-new-task]").count()).toBe(1);
    expect(await page.locator("[data-create-menu-trigger], [data-create-split]").count()).toBe(0);
    expect(await page.locator("[data-lens-control], [data-top-bar-lens-slot]").count()).toBe(0);
    expect(await page.locator("[data-top-bar-title] h1").innerText()).toBe("Tasks");
    for (const key of ["e", "i"]) {
      await page.keyboard.press(key);
      await page.waitForTimeout(300);
      expect(await page.locator('[role="dialog"]').count(), key).toBe(0);
    }
    // C is New task, as always, and the form says so whatever its kind.
    await page.keyboard.press("c");
    await page.locator("[data-create-dialog]").waitFor();
    expect(await page.locator("[data-create-dialog] [data-slot=dialog-title]").innerText()).toBe("New task");
    await page.keyboard.press("Escape");
    const graph = await open("/?view=graph");
    await graph.page.locator("[data-graph-mode]").first().waitFor();
    expect(await graph.page.locator("[data-lens-control]").count()).toBe(0);
    expect(await graph.page.locator("[data-top-bar-title] h1").innerText()).toBe("Graph");
    await graph.close();
    const phone = await open("/?view=tasks", PHONE);
    expect(await phone.page.locator(`${PHONE_SLOT} [data-lens-control]`).count()).toBe(0);
    await phone.close();
    expect(errors).toEqual([]);
    await close();
  }, 60_000);
});
