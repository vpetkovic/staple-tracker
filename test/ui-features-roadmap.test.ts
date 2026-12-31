/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * FEATURES › ROADMAP IN A REAL BROWSER (unified workflow), against the real server and the built
 * app: Features opens on the Roadmap; History and all of Not scheduled are addresses of their own
 * that Back leaves for the Roadmap where it was; a section's shipped line never moves and opens
 * its rows below it; the arrows cross phase headings, `m` opens a row's menu but never after `g`;
 * a move says so with Undo and Undo puts it back; Archive all sends the finished horizons; `x`
 * picks rows for the bulk move. With the experiment off, Plan keeps an archived horizon out and
 * reaches it from one History line.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same
 * rule as ui-unified-nav.test.ts; in CI it must run). The server is in-process on port 0, over a
 * scratch STAPLE_HOME with invented records.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const reason = browserSkipReason("ui-features-roadmap");
const PERSON = { person: { via: "plan_view" } } as const;

let home: string;
let ui: UiHandle;
let browser: Browser;
let autumn = "";

function setUnified(on: boolean): void {
  updateConfig(home, { labs: { unifiedWorkflow: on } });
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-features-roadmap-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "acme" });
  const store = ws.store;
  const plan = store.plan();
  plan.upgradeRecords();
  const [now, next] = plan.view().horizons;
  plan.updateHorizon(now!.id, { name: "Spring" }, "vp", PERSON);
  plan.updateHorizon(next!.id, { name: "Summer" }, "vp", PERSON);
  const shaped = (title: string, horizon: string | null) => plan.capture({ title, maturity: "shaped", plan: READY_PLAN, horizon }, "vp", PERSON).id;
  const work = (title: string, statuses: Array<"done" | "in_progress" | "todo">) => {
    const epic = store.createIssue({ title, kind: "epic" });
    for (const [index, status] of statuses.entries()) {
      const child = store.createChild(epic.id, { title: `${title} ${index + 1}`, assignee: status === "todo" ? undefined : "dev" });
      if (status !== "todo") store.updateIssue(child.id, { status: "in_progress" }, "dev");
      if (status === "done") store.updateIssue(child.id, { status: "done" }, "dev");
    }
    return epic;
  };
  const started = shaped("Card payments", now!.id);
  plan.adopt(started, work("Card payments work", ["done", "in_progress", "todo"]).identifier, "agent");
  shaped("Receipts", now!.id);
  for (const title of ["Gift cards", "Store credit"]) {
    const id = shaped(title, now!.id);
    plan.adopt(id, work(`${title} work`, ["done", "done"]).identifier, "agent");
  }
  // Enough on Summer for the page to scroll.
  for (let n = 1; n <= 14; n++) shaped(`Summer idea ${n}`, next!.id);
  // A finished horizon: its one idea shipped.
  const q3 = plan.createHorizon({ name: "Autumn" }, "vp", PERSON).id;
  autumn = plan.view().horizons.find((horizon) => horizon.id === q3)!.identifier;
  const shippedIdea = shaped("Wallets", q3);
  plan.adopt(shippedIdea, work("Wallets work", ["done"]).identifier, "agent");
  // An archived one, for Plan with the flag off.
  const old = plan.createHorizon({ name: "Winter" }, "vp", PERSON).id;
  plan.archiveHorizon(old, "vp", PERSON);
  // Not scheduled: shaped ideas and started plain epics.
  for (const title of ["Loyalty points", "Price alerts"]) shaped(title, null);
  for (const title of ["Search speed", "Print a ticket"]) work(title, ["done", "in_progress"]);
  // A plain epic with a part of its own, for picking a part in Not scheduled.
  const imports = store.createIssue({ title: "Imports", kind: "epic" });
  const csv = store.createIssue({ title: "CSV import", kind: "epic", parent: imports.identifier });
  const parse = store.createIssue({ title: "Parse rows", parent: csv.identifier, assignee: "dev" });
  store.updateIssue(parse.id, { status: "in_progress" }, "dev");
  store.db.close();
  // A second workspace, for All workspaces: its writes and its moves are its own.
  const beta = initWorkspace({ global: true, slug: "beta" });
  const betaPlan = beta.store.plan();
  betaPlan.upgradeRecords();
  const betaLaunch = betaPlan.view().horizons[0]!.id;
  betaPlan.updateHorizon(betaLaunch, { name: "Beta launch" }, "vp", PERSON);
  // All workspaces hides a horizon holding nothing: this one holds a feature, so it is drawn and a target.
  betaPlan.capture({ title: "Beta pricing", maturity: "shaped", plan: READY_PLAN, horizon: betaLaunch }, "vp", PERSON);
  betaPlan.capture({ title: "Beta idea", maturity: "shaped", plan: READY_PLAN, horizon: null }, "vp", PERSON);
  beta.store.db.close();
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 90_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const at = () => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
async function open(path: string, height = 900): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1440, height } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${at()}${path}&token=${ui.token}`);
  await page.locator("[data-nav-item]").first().waitFor({ timeout: 10_000 });
  return { page, errors, close: () => context.close() };
}
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const section = (page: Page, name: string) => page.locator(`section[aria-label="${name}"]`).first();

describe.skipIf(Boolean(reason))("Features › Roadmap in a browser", () => {
  it("opens on the Roadmap; History pushes an entry, and Back returns to the Roadmap where it was", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?ws=acme&view=plan", 600);
    try {
      const board = page.locator("[data-plan-roadmap]");
      await board.waitFor({ timeout: 10_000 });
      await expect.poll(() => param(page, "plan-lens")).toBe("horizons");
      await board.evaluate((element) => (element.scrollTop = 300));
      await page.waitForTimeout(400);
      await page.locator("[data-plan-history-link]").first().click({ force: true });
      await page.locator("[data-plan-history]").waitFor();
      expect(param(page, "plan-sub")).toBe("history");
      await page.goBack();
      await board.waitFor();
      expect(param(page, "plan-sub")).toBeNull();
      await expect.poll(() => board.evaluate((element) => element.scrollTop), { timeout: 5000 }).toBeGreaterThan(250);
      await page.goForward();
      await page.locator("[data-plan-history]").waitFor();
      // The sub-view's own Back is the Roadmap again.
      await page.locator("[data-plan-sub-back]").click();
      await board.waitFor();
      expect(param(page, "plan-sub")).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("offers Open milestone without counting feature work again when finishing", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons");
    try {
      const spring = section(page, "Spring");
      await spring.locator("[data-plan-horizon-menu]").click();
      expect(await page.locator("[data-plan-horizon-open]").innerText()).toBe("Open milestone");
      await page.locator('[data-plan-horizon-action="finish"]').click();
      const strip = spring.locator("[data-plan-finish-strip]");
      await strip.waitFor();
      expect(await spring.locator("[data-plan-milestone-work]").count()).toBe(0);
      expect(await strip.innerText()).not.toContain("Other open work");
      await strip.locator("[data-plan-finish-cancel]").click();
      await spring.locator("[data-plan-horizon-menu]").click();
      await page.locator("[data-plan-horizon-open]").click();
      await page.locator('[data-record-page="milestone"]').waitFor();
      expect(param(page, "tab")).toBe("overview");
    } finally { await close(); }
  });

  it("keeps a section's shipped line where it is and opens its rows below it", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons");
    try {
      const line = section(page, "Spring").locator('[data-plan-shipped-line="section"]');
      await line.waitFor();
      expect(await line.innerText()).toContain("2 shipped features");
      const before = await line.boundingBox();
      await line.click();
      const shipped = section(page, "Spring").locator("[data-plan-feature-shipped]");
      await expect.poll(() => shipped.count()).toBe(2);
      expect((await line.boundingBox())!.y).toBe(before!.y);
      expect((await shipped.first().boundingBox())!.y).toBeGreaterThan(before!.y);
    } finally {
      await close();
    }
  });

  it("lines every top-level title up on one edge, live and shipped alike", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons");
    try {
      const spring = section(page, "Spring");
      await spring.locator('[data-plan-shipped-line="section"]').click();
      await expect.poll(() => spring.locator("[data-plan-feature-shipped]").count()).toBe(2);
      const lefts = await spring.locator('[role="row"][aria-level="1"] [data-plan-row-title]').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().left)));
      // Card payments, Receipts, then the two shipped ones.
      expect(lefts).toHaveLength(4);
      expect(new Set(lefts).size).toBe(1);
    } finally {
      await close();
    }
  });

  it("draws a History horizon on the rows' grid: its features one level in, its date on their right edge", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons&plan-sub=history");
    try {
      const autumn = page.locator('[data-plan-history-horizon]', { hasText: "Autumn" });
      await autumn.locator("[data-plan-section-fold]").click();
      const row = autumn.locator("[data-plan-feature-row]", { hasText: "Wallets" });
      await row.waitFor();
      const box = async (selector: string, within = autumn) => (await within.locator(selector).first().boundingBox())!;
      const horizonTitle = await box("[data-plan-section-title]");
      const featureTitle = await box("[data-plan-row-title]", row);
      expect(featureTitle.x).toBeGreaterThan(horizonTitle.x + 16);
      expect(await row.getAttribute("aria-level")).toBe("2");
      const horizonDate = await box("[data-plan-section-dates]");
      const featureDate = await box("[data-plan-row-dates]", row);
      expect(Math.round(horizonDate.x + horizonDate.width)).toBe(Math.round(featureDate.x + featureDate.width));
      const horizonStage = await box("[data-plan-section-stage]");
      const featureStage = await box("[data-plan-row-stage]", row);
      expect(Math.round(horizonStage.x)).toBe(Math.round(featureStage.x));
    } finally {
      await close();
    }
  });

  it("walks rows with the arrows across phase headings, opens the menu on m, and leaves m after g to the go-to chord", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons");
    try {
      const tree = section(page, "Spring").locator("[data-plan-features-tree]");
      await tree.waitFor();
      const first = tree.locator('[role="row"][tabindex="0"]');
      await first.focus();
      expect(await first.innerText()).toContain("Card payments");
      await page.keyboard.press("ArrowDown");
      // Over the Up next heading, onto Receipts.
      expect(await page.evaluate(() => (document.activeElement as HTMLElement).innerText)).toContain("Receipts");
      await page.keyboard.press("m");
      await page.locator("[data-plan-row-menu-content]").waitFor();
      await page.keyboard.press("Escape");
      await expect.poll(() => page.locator("[data-plan-row-menu-content]").count()).toBe(0);
      await tree.locator('[role="row"][tabindex="0"]').focus();
      await page.keyboard.press("g");
      await page.keyboard.press("m");
      await expect.poll(() => param(page, "view"), { timeout: 5000 }).toBe("milestones");
      expect(await page.locator("[data-plan-row-menu-content]").count()).toBe(0);
    } finally {
      await close();
    }
  });

  it("moves a feature from its menu with Undo, and Undo puts it back", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons");
    try {
      const ready = section(page, "Not scheduled");
      const row = ready.locator('[data-plan-feature-row]', { hasText: "Loyalty points" });
      await row.hover();
      await row.locator("[data-plan-row-menu]").click();
      await page.locator('[data-plan-row-menu-content] [role="menuitem"]', { hasText: "Summer" }).click();
      const notice = page.locator("[data-plan-notice]");
      await expect.poll(() => notice.innerText(), { timeout: 10_000 }).toContain("Moved Loyalty points to Summer.");
      await expect.poll(() => section(page, "Summer").locator('[data-plan-feature-row]', { hasText: "Loyalty points" }).count(), { timeout: 10_000 }).toBe(1);
      await notice.locator('[data-plan-notice-action="undo"]').click();
      await expect.poll(() => ready.locator('[data-plan-feature-row]', { hasText: "Loyalty points" }).count(), { timeout: 10_000 }).toBe(1);
      expect(await section(page, "Summer").locator('[data-plan-feature-row]', { hasText: "Loyalty points" }).count()).toBe(0);
    } finally {
      await close();
    }
  });

  it("picks rows in Not scheduled with x and moves them in one write", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons&plan-sub=not-scheduled");
    try {
      const view = page.locator("[data-plan-not-scheduled]");
      await view.waitFor();
      const rows = view.locator('section[data-plan-section="ns:shaped"] [data-plan-feature-row]');
      await rows.first().waitFor();
      await rows.first().focus();
      await page.keyboard.press("x");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("x");
      await page.locator("[data-plan-bulk-bar]").waitFor();
      expect(await page.locator("[data-plan-bulk-bar]").innerText()).toContain("2 picked");
      await page.locator("[data-plan-bulk-move]").click();
      await page.locator("[data-plan-bulk-target]", { hasText: "Summer" }).click();
      await expect.poll(() => page.locator("[data-plan-notice-text]").innerText(), { timeout: 10_000 }).toBe("Moved 2 features to Summer.");
      await expect.poll(() => page.locator("[data-plan-bulk-bar]").count()).toBe(0);
      await page.locator('[data-plan-notice-action="undo"]').click();
      await expect.poll(() => rows.count(), { timeout: 10_000 }).toBe(2);
    } finally {
      await close();
    }
  });

  it("leaves History opened from a link for the Roadmap, never for the page before Staple", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons&plan-sub=history");
    try {
      await page.locator("[data-plan-history]").waitFor();
      await page.locator("[data-plan-sub-back]").click();
      await page.locator("[data-plan-roadmap]").waitFor();
      expect(page.url().startsWith(at())).toBe(true);
      expect(param(page, "plan-sub")).toBeNull();
      expect(param(page, "view")).toBe("plan");
    } finally {
      await close();
    }
  });

  it("lands a link to a finished horizon in History, its section and the horizon open", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=plan&plan-lens=horizons&focus=${autumn}`);
    try {
      await page.locator("[data-plan-history]").waitFor({ timeout: 10_000 });
      expect(param(page, "plan-sub")).toBe("history");
      await page.locator(`[data-plan-history-horizon="${autumn}"] [data-plan-feature-row]`, { hasText: "Wallets" }).waitFor({ timeout: 10_000 });
    } finally {
      await close();
    }
  });

  it("picks a part as well as its parent in Not scheduled", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons&plan-sub=not-scheduled");
    try {
      const parent = page.locator("[data-plan-feature-row]", { hasText: "Imports" }).first();
      await parent.locator("[data-plan-tree-disclosure]").click();
      const part = page.locator("[data-plan-feature-row]", { hasText: "CSV import" });
      await part.locator("[data-plan-pick]").click();
      await page.locator("[data-plan-bulk-bar]").waitFor();
      expect(await page.locator("[data-plan-bulk-bar]").innerText()).toContain("1 picked");
    } finally {
      await close();
    }
  });

  it("keeps each workspace's moves and drops its own on All workspaces", async () => {
    setUnified(true);
    const { page, close } = await open("/?view=plan&plan-lens=horizons");
    try {
      const beta = page.locator('[data-plan-workspace="beta"]');
      const acme = page.locator('[data-plan-workspace="acme"]');
      const row = beta.locator("[data-plan-feature-row]", { hasText: "Beta idea" });
      await row.waitFor({ timeout: 10_000 });
      // A drag in one workspace marks only that workspace's sections.
      const transfer = await page.evaluateHandle(() => new DataTransfer());
      await row.dispatchEvent("dragstart", { dataTransfer: transfer });
      await expect.poll(() => beta.locator('[data-plan-drop="allowed"]').count()).toBeGreaterThan(0);
      expect(await acme.locator('[data-plan-drop="allowed"]').count()).toBe(0);
      await row.dispatchEvent("dragend", { dataTransfer: transfer });
      // Its menu moves it onto its own workspace's horizons only, and the write lands there.
      await row.hover();
      await row.locator("[data-plan-row-menu]").click();
      const menu = page.locator("[data-plan-row-menu-content]");
      await menu.waitFor();
      expect(await menu.locator('[role="menuitem"]', { hasText: "Spring" }).count()).toBe(0);
      await menu.locator('[role="menuitem"]', { hasText: "Beta launch" }).click();
      await expect.poll(() => beta.locator('section[aria-label="Beta launch"] [data-plan-feature-row]', { hasText: "Beta idea" }).count(), { timeout: 10_000 }).toBe(1);
      expect(await acme.locator("[data-plan-feature-row]", { hasText: "Beta idea" }).count()).toBe(0);
      await page.locator('[data-plan-notice-action="undo"]').click();
      await expect.poll(() => beta.locator('section[aria-label="Not scheduled"] [data-plan-feature-row]', { hasText: "Beta idea" }).count(), { timeout: 10_000 }).toBe(1);
    } finally {
      await close();
    }
  });

  it("draws plain epics and no finished horizon on All workspaces' Timeline", async () => {
    setUnified(true);
    const { page, close } = await open("/?view=plan&plan-lens=timeline");
    try {
      const acme = page.locator('[data-plan-workspace="acme"]');
      await acme.locator("[data-plan-timeline-epic]").first().waitFor({ timeout: 10_000 });
      expect(await acme.locator("[data-plan-timeline-epic-name]").allInnerTexts()).toEqual(expect.arrayContaining([expect.stringContaining("Search speed")]));
      expect(await acme.locator("[data-plan-timeline-group]").allInnerTexts()).not.toEqual(expect.arrayContaining([expect.stringContaining("Autumn")]));
    } finally {
      await close();
    }
  });

  it("archives the finished milestones Archive all counts, and History lists them", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=plan&plan-lens=horizons");
    try {
      const line = page.locator("[data-plan-finished-line]");
      await line.waitFor();
      expect(await line.innerText()).toContain("1 finished milestone");
      await page.locator("[data-plan-roadmap]").locator('section[aria-label="Autumn"]').count().then((count) => expect(count).toBe(0));
      await line.locator("[data-plan-archive-all]").click();
      await expect.poll(() => page.locator("[data-plan-notice-text]").innerText(), { timeout: 10_000 }).toBe("Archived Autumn.");
      await page.locator('[data-plan-notice-action="history"]').click();
      await page.locator("[data-plan-history]").waitFor();
      // Autumn delivered something: Archived. Winter held nothing: Unused.
      await expect.poll(() => page.locator('section[data-plan-section="history:archived"] [data-plan-history-horizon]').allInnerTexts()).toEqual([expect.stringContaining("Autumn")]);
      expect(await page.locator('section[data-plan-section="history:unused"] [data-plan-history-horizon]').allInnerTexts()).toEqual([expect.stringContaining("Winter")]);
    } finally {
      await close();
    }
  });

  it("with the experiment off keeps an archived horizon out of Plan and reaches it from one History line", async () => {
    setUnified(false);
    const { page, errors, close } = await open("/?ws=acme&view=plan&plan-lens=horizons");
    try {
      await page.locator("[data-plan-board]").waitFor();
      expect(await section(page, "Winter").count()).toBe(0);
      expect(await page.locator("[data-plan-roadmap], [data-plan-features-tree]").count()).toBe(0);
      const link = page.locator("[data-plan-history-link]");
      expect(await link.innerText()).toContain("archived");
      await link.click();
      await page.locator("[data-plan-history-legacy]").waitFor();
      expect(await page.locator("[data-plan-history-horizon]").allInnerTexts()).toEqual(expect.arrayContaining([expect.stringContaining("Winter")]));
      await page.goBack();
      await page.locator("[data-plan-board]").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
      setUnified(true);
    }
  });
});
