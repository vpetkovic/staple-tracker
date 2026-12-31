/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE RECORD PAGE (unified workflow), in a real browser against the real server and the built
 * app: `?issue=<ref>&page=full&tab=<id>` draws a feature's or a milestone's page inside the
 * content card with the rail still there: the crumb, the identifiers and chips, the five-rung
 * State track (a dashed "No plan" span on a plain epic) or the Checkpoint track, the labelled
 * band, sticky tabs that follow `tab=`, and the 296px Details panel behind D. The drawer's Open full
 * view (and Cmd/Ctrl+Enter) opens the full view on Overview; Back, Escape and Back to
 * drawer return to it. An idea number opens the epic it became. With the experiment off, the
 * address's `page` is ignored and the drawer and its expanded mode are what they always were.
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
import { READY_PLAN } from "./fixtures/plan-ready.js";

const reason = browserSkipReason("ui-record-page");

let home: string;
let hub: UiHandle;
let browser: Browser;
const refs: Record<string, string> = {};
const at = (ui: UiHandle) => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;

function setUnified(on: boolean): void {
  updateConfig(home, { labs: { unifiedWorkflow: on } });
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-record-page-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "acme" });
  const store = ws.store;
  // A plain epic, started: two tasks, one done.
  const checkout = store.createIssue({ title: "Checkout: one page", kind: "epic" });
  const form = store.createIssue({ title: "Card form", parent: checkout.identifier });
  refs.openTask = store.createIssue({ title: "Receipt email", parent: checkout.identifier }).identifier;
  store.updateIssue(form.id, { status: "done" }, "agent");
  refs.plain = checkout.identifier;
  refs.task = form.identifier;
  store.addComment(checkout.id, "Check the receipt before releasing.");
  store.putDocument(checkout.id, "notes", "## Receipts");
  store.addComment(form.id, "Review form fields.");
  refs.loose = store.createIssue({ title: "Refund flow" }).identifier;
  // A shaped idea promoted to an epic: it keeps its idea number.
  const plan = store.plan();
  const idea = plan.capture({ title: "Audit log", maturity: "shaped", brief: "Who changed what", plan: READY_PLAN }, "vp", { person: { via: "plan_view" } }).id;
  const promoted = plan.promote(idea, "vp", { person: { via: "plan_view" } });
  refs.audit = promoted.identifier!;
  refs.auditIdea = store.getIssue(promoted.identifier!).ideaNumber ?? "";
  // A raw idea, never promoted.
  refs.raw = plan.capture({ title: "Dark mode" }, "vp", { person: { via: "plan_view" } }).id;
  // A milestone with three checkpoints, one met.
  const milestone = store.milestones().create({ title: "Beta launch", acceptanceCriteria: ["Docs written", "Billing live", "Support trained"], targetDate: "2030-01-09" }, "vp");
  const milestoneId = (milestone as { milestone: { id: string } }).milestone.id;
  const member = store.createIssue({ title: "Write the docs" });
  store.milestones().addMember(milestoneId, member.identifier, {}, "vp");
  store.updateIssue(member.id, { status: "done" }, "agent");
  store.milestones().markCriterion(milestoneId, 1, { verdict: "met", evidence: [member.identifier] }, "vp");
  refs.milestone = store.getIssue(milestoneId).identifier;
  // The plain epic is in the milestone too: its page has the milestone chip.
  store.milestones().addMember(milestoneId, checkout.identifier, {}, "vp");
  const tall = store.createIssue({ title: "Large feature", kind: "epic" });
  refs.tall = tall.identifier;
  for (let i = 0; i < 30; i++) store.createIssue({ title: "Step " + i, parent: tall.identifier });
  refs.review = store.createIssue({ title: "Approve receipts", status: "in_review" }).identifier;
  store.setBlockedBy(refs.loose!, [refs.openTask!], "agent");
  store.queue().enqueue(refs.openTask!, {}, "agent");
  store.milestones().addMember(milestoneId, refs.loose!, {}, "vp");
  ws.store.db.close();
  hub = startUiServer({ port: 0, hub: true });
  await once(hub.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  hub?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const DESK: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const WIDE: BrowserContextOptions = { viewport: { width: 1720, height: 1000 } };
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

async function open(path: string, options: BrowserContextOptions = DESK): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${at(hub)}${path}${path.includes("?") ? "&" : "?"}token=${hub.token}`);
  await page.locator("[data-shell]").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(300);
  return { page, errors, close: () => context.close() };
}
const param = (p: Page, name: string) => new URL(p.url()).searchParams.get(name);
const PAGE = "[data-record-page]";
const activeTab = (p: Page) => p.locator(`${PAGE} [data-record-tabs] [role="tab"][aria-selected="true"]`).textContent();

// A drawer and the page it becomes can name the same issue. Wait for the entire
// address before another traversal, including the absence of page and tab on a drawer.
function waitForRecordUrl(page: Page, issue: string, tab: string | null) {
  return page.waitForURL(
    ({ searchParams }) =>
      searchParams.get("issue") === issue &&
      searchParams.get("page") === (tab === null ? null : "full") &&
      searchParams.get("tab") === tab,
    { timeout: 5_000 },
  );
}

describe.skipIf(Boolean(reason))("the record page", () => {
  it("does not expand the Flows graph behind a record page", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=flows&issue=${refs.plain}&page=full`);
    await page.locator(PAGE).waitFor();
    const toggle = page.locator('[aria-label="Expand flow graph"]');
    await toggle.waitFor({ state: "attached" });
    await page.keyboard.press("f");
    await page.keyboard.press("Shift+f");
    expect(await page.locator('[data-graph-fullscreen="on"]').count()).toBe(0);
    expect(await toggle.getAttribute("aria-pressed", { timeout: 1000 })).toBe("false");
    await close();
  });

  it("fills the active panel with Activity and Documents and limits only Activity prose", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&issue=${refs.plain}&page=full&tab=activity`);
    try {
      const panel = page.locator("[data-record-tabpanels] [role=tabpanel]:visible");
      for (const width of [1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        for (const details of [false, true]) {
          if (await page.locator("[data-record-details]").isVisible() !== details) await page.locator("[data-record-details-toggle]").click();
          for (const [name, prose, wide] of [
            ["Activity", ".activity-comment-body", ".activity-tab h3, [data-activity-composer], article"],
            ["Documents", ".staple-document-prose", "[data-document-body]"],
          ] as const) {
            await page.locator("[data-record-tabs]").getByRole("tab", { name: new RegExp(name) }).click();
            await panel.locator(prose).waitFor();
            const right = await panel.evaluate(el => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight));
            const edges = await panel.locator(wide).evaluateAll(els => els.map(el => el.getBoundingClientRect().right));
            expect(edges.length).toBeGreaterThanOrEqual(name === "Activity" ? 3 : 1);
            for (const edge of edges) expect(edge).toBeCloseTo(right, 0);
            const measured = (await panel.locator(prose).boundingBox())!.width;
            if (name === "Activity") expect(measured).toBeLessThanOrEqual(720);
            else expect(measured).toBeCloseTo((await panel.locator(wide).boundingBox())!.width, 0);
          }
        }
      }
    } finally { await close(); }
  });

  it("keeps Activity within the drawer and expanded reading column", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&issue=${refs.task}`);
    try {
      const drawer = page.locator("[data-detail-overlay]");
      page.setDefaultTimeout(4000);
      await drawer.getByRole("tab", { name: /Activity/ }).click();
      for (const mode of ["drawer", "full"]) {
        if (mode === "full") await drawer.getByLabel("Expand to full screen").click();
        await expect.poll(() => drawer.getAttribute("data-mode")).toBe(mode);
        await drawer.locator(".activity-comment-body").waitFor();
        const width = (await drawer.locator(".activity-tab").boundingBox())!.width;
        expect(width).toBeLessThanOrEqual(720);
        expect((await drawer.locator("[data-activity-composer]").boundingBox())!.width).toBe(width);
      }
    } finally { await close(); }
  });

  it("renders a plain epic inside the content card with the rail, crumb, track, band, tabs and Details", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=plan&issue=${refs.plain}&page=full&tab=overview`);
    const record = page.locator(`${PAGE}[data-record-page="feature"]`);
    await record.waitFor();
    // Inside the content card, with the rail beside it; no dialog.
    expect(await page.locator("[data-content-frame] main [data-record-page]").count()).toBe(1);
    expect(await page.locator("nav[aria-label], [data-nav-item]").first().isVisible()).toBe(true);
    expect(await page.locator("[data-detail-overlay]").count()).toBe(0);
    const frame = await page.locator("[data-content-frame]").boundingBox();
    const box = await record.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(frame!.x);
    expect(box!.x).toBeGreaterThan(200);
    // The crumb is the page it belongs to, then the record's title.
    expect(await page.locator("[data-record-crumb]").textContent()).toBe("Features");
    expect(await page.locator("[data-top-bar] [data-record-title]").textContent()).toBe("Checkout: one page");
    // The toolbar waits under the page.
    expect(await page.locator("[data-content-frame] [data-toolbar]").count()).toBe(0);
    // Identifiers, the track: a dashed No plan span, Started current, Shipped ahead.
    expect(await page.locator(`${PAGE} [data-record-identifier]`).allTextContents()).toEqual([refs.plain]);
    expect(await page.locator(`${PAGE} [data-state-track][data-no-plan]`).count()).toBe(1);
    expect(await page.locator(`${PAGE} [data-rung="no-plan"]`).textContent()).toContain("No plan");
    expect(await page.locator(`${PAGE} [data-rung="started"]`).getAttribute("aria-current")).toBe("step");
    expect(await page.locator(`${PAGE} [data-rung="started"]`).textContent()).toContain("1 of 2 tasks");
    expect(await page.locator(`${PAGE} [data-rung="shipped"]`).getAttribute("data-rung-status")).toBe("ahead");
    expect(await page.locator(`${PAGE} [data-rung="raw"]`).count()).toBe(0);
    // The rungs spread across the track, and the current one's name and caption are drawn, not squeezed out.
    const started = await page.locator(`${PAGE} [data-rung="started"] [data-track-step]`).boundingBox();
    expect(started!.width).toBeGreaterThan(60);
    const track = await page.locator(`${PAGE} [data-state-track] ol`).boundingBox();
    expect(track!.width).toBeGreaterThan(600);
    // The band: every figure has its label.
    const progress = page.locator(`${PAGE} [data-band-cell="progress"]`);
    expect(await progress.locator("dd").textContent()).toBe("50%");
    expect(await progress.locator("dt").textContent()).toBe("Progress");
    expect(await progress.textContent()).toContain("1 of 2 tasks done");
    for (const cell of await page.locator(`${PAGE} [data-band-cell]`).all()) expect((await cell.locator("dt").textContent())!.length).toBeGreaterThan(0);
    // Tabs: Overview first and chosen.
    expect(await activeTab(page)).toBe("Overview");
    // Details is closed at 1440px; D opens it at 296px and the choice is remembered.
    expect(await page.locator(`${PAGE} [data-record-details]`).count()).toBe(0);
    await page.keyboard.press("d");
    const details = page.locator(`${PAGE} [data-record-details]`);
    await details.waitFor();
    expect(Math.round((await details.boundingBox())!.width)).toBe(296);
    expect(await details.textContent()).toContain("State");
    expect(await details.textContent()).toContain("Started");
    await page.reload();
    await page.locator(`${PAGE} [data-record-details]`).waitFor();
    // D still answers while a tooltip is open (the toggle's own, on focus).
    await page.locator(`${PAGE} [data-record-details-toggle]`).focus();
    await page.keyboard.press("d");
    await expect.poll(() => page.locator(`${PAGE} [data-record-details]`).count()).toBe(0);
    await page.keyboard.press("d");
    await page.locator(`${PAGE} [data-record-details]`).waitFor();
    await page.locator(`${PAGE} [data-record-details-toggle]`).click();
    await expect.poll(() => page.locator(`${PAGE} [data-record-details]`).count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("keeps the tabs in the address and sticky under the top bar", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=plan&issue=${refs.plain}&page=full&tab=activity`);
    await page.locator(PAGE).waitFor();
    await expect.poll(() => activeTab(page)).toBe("Activity");
    await page.locator(`${PAGE} [data-record-tabs] [role="tab"]`, { hasText: "Documents" }).click();
    await expect.poll(() => param(page, "tab")).toBe("documents");
    expect(param(page, "page")).toBe("full");
    // 1 to 9 choose a tab.
    await page.keyboard.press("1");
    await expect.poll(() => param(page, "tab")).toBe("overview");
    // An unknown tab lands on Overview, and the address says so.
    await page.goto(`${at(hub)}/?ws=acme&view=plan&issue=${refs.plain}&page=full&tab=nope&token=${hub.token}`);
    await page.locator(PAGE).waitFor();
    await expect.poll(() => param(page, "tab")).toBe("overview");
    // Scroll real work past the header, then switch to a short tab.
    await page.goto(`${at(hub)}/?ws=acme&issue=${refs.tall}&page=full&tab=work&token=${hub.token}`);
    await page.locator(`${PAGE} [data-feature-work]`).waitFor();
    const scroller = page.locator(`${PAGE} [data-record-scroll]`);
    await scroller.evaluate((element) => element.scrollTo({ top: 10_000 }));
    await page.waitForTimeout(100);
    const strip = await page.locator(`${PAGE} [data-record-tabs]`).boundingBox();
    const top = await scroller.boundingBox();
    expect(Math.abs(strip!.y - top!.y)).toBeLessThanOrEqual(1);
    await page.locator(`${PAGE} [role="tab"]`, { hasText: "Files" }).click();
    await expect.poll(() => activeTab(page)).toBe("Files");
    const panels = page.locator("[data-record-tabpanels]");
    await expect.poll(() => panels.evaluate(el => el.style.minHeight)).not.toBe("");
    expect(Math.abs((await page.locator("[data-record-tabs]").boundingBox())!.y - top!.y)).toBeLessThanOrEqual(1);
    await scroller.evaluate(el => el.scrollTo(0, 0));
    await expect.poll(() => scroller.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
    expect(await panels.evaluate(el => el.style.minHeight)).toBe("");
    expect(errors).toEqual([]);
    await close();
  });

  it.each(["plain", "milestone"])("fits a short %s record without blank scroll space", async kind => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&issue=${refs[kind]}&page=full&tab=files`);
    await expect.poll(() => activeTab(page)).toBe("Files");
    expect(await page.locator("[data-record-scroll]").evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
    expect(await page.locator("[data-record-tabpanels]").evaluate(el => el.style.minHeight)).toBe("");
    await close();
  });

  it.each(["index", "page"])("marks the rail feature and breadcrumb from the first frame out of the Milestones %s", async source => {
    setUnified(true);
    const suffix = source === "page" ? `&issue=${refs.milestone}&page=full` : "";
    const { page, errors, close } = await open(`/?ws=acme&view=milestones${suffix}`, WIDE);
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    try {
      const feature = page.locator(`[data-nav-feature="${refs.plain}"]`);
      await feature.waitFor({ timeout: 5000 });
      if (source === "page") await page.locator('[data-record-page="milestone"]').waitFor();
      await page.locator('[data-nav-item="view:milestones"][aria-current="page"]').waitFor();
      // Hold the detail response so even a fast test machine paints the loading state.
      await page.route(url => url.pathname === "/api/issue" && url.searchParams.get("ref") === refs.plain, async route => {
        await waiting;
        await route.continue();
      });
      const samples = await feature.evaluateHandle((button: HTMLElement) => {
        const frames: boolean[] = [];
        const sample = () => {
          frames.push(
            !!document.querySelector('[data-nav-item="view:plan"][aria-current="page"]') &&
            !document.querySelector('[data-nav-item="view:milestones"][aria-current]') &&
            button.getAttribute("aria-current") === "true" &&
            document.querySelector("[data-record-crumb]")?.textContent === "Features" &&
            document.querySelector("[data-record-title]")?.textContent === button.title &&
            !document.querySelector('[data-record-page="milestone"], [data-detail-overlay]'),
          );
          if (!document.querySelector('[data-record-page="feature"]')) requestAnimationFrame(sample);
        };
        button.addEventListener("click", () => requestAnimationFrame(sample), { once: true });
        return frames;
      });
      await feature.click();
      await page.waitForFunction(frames => frames.length >= 3, samples, { timeout: 5000 });
      expect(await page.locator('[data-record-page="feature"]').count()).toBe(0);
      release();
      await page.locator('[data-record-page="feature"]').waitFor();
      expect(await samples.evaluate(frames => frames.indexOf(false))).toBe(-1);
      expect(errors).toEqual([]);
    } finally { release(); await close(); }
  });

  it("shows plain and unscheduled placement on a feature's Work tab", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&issue=${refs.plain}&page=full&tab=work`);
    try {
      const bar = page.locator("[data-feature-work-summary]");
      await bar.getByRole("button", { name: "Open milestone Beta launch" }).click();
      await waitForRecordUrl(page, refs.milestone!, "overview");
      await page.goto(`${at(hub)}/?ws=acme&issue=${refs.tall}&page=full&tab=work&token=${hub.token}`);
      await bar.getByText("Not on a milestone").waitFor();
    } finally { await close(); }
  });

  it("opens milestone titles directly and switches between page and drawer", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=milestones");
    await page.locator(`[data-milestone-open="${refs.milestone}"]`).click();
    await expect.poll(() => param(page, "page")).toBe("full");
    const toggle = page.locator("[data-record-back-to-drawer]");
    expect(await toggle.innerText()).toBe("Open in drawer");
    await toggle.click();
    await page.locator("[data-detail-open-page]").waitFor();
    expect(param(page, "page")).toBeNull();
    expect(param(page, "tab")).toBeNull();
    expect(param(page, "issue")).toBe(refs.milestone);
    await page.locator("[data-detail-open-page]").click();
    expect(await toggle.innerText()).toBe("Back to drawer");
    await close();
  });

  it("keeps a scrolled feature mounted behind its task through drawer dismissals", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=plan&issue=${refs.tall}&page=full&tab=work`);
    page.setDefaultTimeout(5_000);
    await page.evaluate(() => localStorage.setItem("staple:detail-mode", "full"));
    await page.reload();
    const scroller = page.locator("[data-record-scroll]");
    const task = page.locator("[data-feature-work] [data-identifier]").last();
    await task.waitFor();
    const taskRef = (await task.getAttribute("data-identifier"))!;
    await task.scrollIntoViewIfNeeded();
    const original = await scroller.elementHandle();
    const top = await scroller.evaluate(el => el.scrollTop);
    expect(top).toBeGreaterThan(0);
    const drawer = page.locator("[data-detail-overlay]");
    for (const dismiss of [
      () => page.keyboard.press("Escape"),
      () => drawer.getByLabel("Close detail").click(),
      () => page.mouse.click(20, 300),
    ]) {
      await task.click();
      await drawer.locator("[data-detail-identifier]").waitFor();
      expect(await drawer.getAttribute("data-mode")).toBe("drawer");
      expect(await original.evaluate(el => el.isConnected)).toBe(true);
      await waitForRecordUrl(page, taskRef, null);
      await dismiss();
      await drawer.waitFor({ state: "detached" });
      await waitForRecordUrl(page, refs.tall!, "work");
      expect(param(page, "view")).toBe("plan");
      expect(await scroller.evaluate(el => el.scrollTop)).toBe(top);
    }
    // Browser Back → Forward → Escape keeps the underlying record page mounted and side-drawer sized.
    await task.click();
    await drawer.locator("[data-detail-identifier]").waitFor();
    await waitForRecordUrl(page, taskRef, null);
    await page.goBack();
    await drawer.waitFor({ state: "detached" });
    await waitForRecordUrl(page, refs.tall!, "work");
    await page.goForward();
    await drawer.locator("[data-detail-identifier]").waitFor();
    expect(await drawer.getAttribute("data-mode")).toBe("drawer");
    expect(await page.locator(`${PAGE}[data-record-page="feature"]`).count()).toBe(1);
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await waitForRecordUrl(page, refs.tall!, "work");
    expect(await page.locator(`${PAGE}[data-record-page="feature"]`).count()).toBe(1);
    expect(await page.locator("[data-record-crumb]").textContent()).toBe("Features");
    expect((await page.locator("[data-top-bar] [data-record-title]").textContent())?.length).toBeGreaterThan(0);
    // Changing tab before Forward must not resurrect the stale tab on Escape.
    await page.locator(`${PAGE} [data-record-tabs] [role="tab"]`, { hasText: "Files" }).click();
    await waitForRecordUrl(page, refs.tall!, "files");
    await page.goForward();
    await drawer.locator("[data-detail-identifier]").waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await waitForRecordUrl(page, refs.tall!, "files");
    expect(await activeTab(page)).toBe("Files");
    expect(await page.locator("[data-record-crumb]").textContent()).toBe("Features");
    // Navigating the host record via a chip before Forward + reload + Escape keeps the new host record rendered.
    await page.locator(`${PAGE} [data-record-tabs] [role="tab"]`, { hasText: "Overview" }).click();
    await page.goto(`${at(hub)}/?ws=acme&view=plan&issue=${refs.plain}&page=full&tab=work&token=${hub.token}`);
    await page.locator(`${PAGE}[data-record-page="feature"]`).waitFor();
    await page.locator(`[data-feature-work] [data-identifier="${refs.openTask}"]`).click();
    await drawer.locator("[data-detail-identifier]").waitFor();
    await waitForRecordUrl(page, refs.openTask!, null);
    await page.goBack();
    await drawer.waitFor({ state: "detached" });
    await page.locator(`${PAGE} [data-record-chip="milestone"]`).click();
    await page.locator(`${PAGE}[data-record-page="milestone"]`).waitFor();
    await waitForRecordUrl(page, refs.milestone!, "overview");
    await page.goForward();
    await drawer.locator("[data-detail-identifier]").waitFor();
    await waitForRecordUrl(page, refs.openTask!, null);
    await page.reload();
    await drawer.locator("[data-detail-identifier]").waitFor();
    await page.locator(`${PAGE}[data-record-page="milestone"]`).waitFor();
    await waitForRecordUrl(page, refs.openTask!, null);
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await waitForRecordUrl(page, refs.milestone!, "overview");
    await page.locator(`${PAGE}[data-record-page="milestone"]`).waitFor();
    expect(await page.locator(`${PAGE} [data-record-identifier]`).allTextContents()).toEqual([refs.milestone]);
    expect(await page.locator("[data-record-crumb]").textContent()).toBe("Milestones");
    await close();
  });

  it("preserves a milestone page behind its task across Back, Forward, reload and Escape", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=milestones&issue=${refs.milestone}&page=full&tab=overview`);
    page.setDefaultTimeout(5_000);
    await page.evaluate(() => localStorage.setItem("staple:detail-mode", "full"));
    await page.reload();
    await page.locator(`${PAGE}[data-record-page="milestone"]`).waitFor();
    const member = page.locator(`${PAGE} [data-milestone-overview-member] button`).first();
    await member.waitFor();
    await member.click();
    const drawer = page.locator("[data-detail-overlay]");
    await drawer.locator("[data-detail-identifier]").waitFor();
    const nestedRef = (await drawer.locator("[data-detail-identifier]").textContent())!.trim();
    expect(await drawer.getAttribute("data-mode")).toBe("drawer");
    await waitForRecordUrl(page, nestedRef, null);
    // Reloading on the nested drawer keeps both the nested ticket URL and the milestone page behind it.
    await page.reload();
    await drawer.locator("[data-detail-identifier]").waitFor();
    await page.locator(`${PAGE}[data-record-page="milestone"]`).waitFor();
    await waitForRecordUrl(page, nestedRef, null);
    await page.goBack();
    await drawer.waitFor({ state: "detached" });
    await waitForRecordUrl(page, refs.milestone!, "overview");
    await page.goForward();
    await drawer.locator("[data-detail-identifier]").waitFor();
    expect(await drawer.getAttribute("data-mode")).toBe("drawer");
    expect(await page.locator(`${PAGE}[data-record-page="milestone"]`).count()).toBe(1);
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await waitForRecordUrl(page, refs.milestone!, "overview");
    expect(await page.locator(`${PAGE}[data-record-page="milestone"]`).count()).toBe(1);
    expect(await page.locator("[data-record-crumb]").textContent()).toBe("Milestones");
    expect((await page.locator("[data-top-bar] [data-record-title]").textContent())?.length).toBeGreaterThan(0);
    // Promoting an epic from the milestone's nested drawer via Open full view, then Forward → Back, keeps the epic page.
    await page.locator(`${PAGE} [data-milestone-overview-member="${refs.plain}"] button`).click();
    await waitForRecordUrl(page, refs.plain!, null);
    await drawer.locator("[data-detail-open-page]").click();
    await page.locator(`${PAGE}[data-record-page="feature"]`).waitFor();
    await waitForRecordUrl(page, refs.plain!, "overview");
    await drawer.waitFor({ state: "detached" });
    await page.goForward();
    await waitForRecordUrl(page, refs.plain!, null);
    await drawer.locator("[data-detail-identifier]").waitFor();
    await page.goBack();
    await drawer.waitFor({ state: "detached" });
    await waitForRecordUrl(page, refs.plain!, "overview");
    await page.locator(`${PAGE}[data-record-page="feature"]`).waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it.each(["missing entry", "refused traversal"])("restores the host URL when a nested drawer cannot step back (%s)", async (failure) => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=plan&issue=${refs.plain}&page=full&tab=work`);
    try {
      await page.locator(`[data-feature-work] [data-identifier="${refs.openTask}"]`).click();
      await waitForRecordUrl(page, refs.openTask!, null);
      await page.locator("[data-detail-identifier]").waitFor();
      await page.evaluate((failure) => {
        if (failure === "missing entry") window.addEventListener("keydown", () => history.replaceState(null, ""), { capture: true, once: true });
        else history.go = () => {};
      }, failure);
      await page.keyboard.press("Escape");
      await page.locator("[data-detail-overlay]").waitFor({ state: "detached" });
      await waitForRecordUrl(page, refs.plain!, "work");
      await page.reload();
      await page.locator("[data-feature-work]").waitFor();
      expect(await page.locator("[data-detail-overlay]").count()).toBe(0);
    } finally { await close(); }
  });

  it.each([
    ["milestones", "loose", "data-member-row"],
    ["queue", "openTask", "data-queue-entry"],
    ["inbox", "review", "data-identifier"],
    ["tasks&lens=graph", "loose", "data-issue"],
    ["plan&plan-lens=horizons&plan-sub=not-scheduled", "plain", "data-plan-feature"],
  ])("inspects a row in place from %s", async (view, key, attribute) => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=${view}`);
    try {
      // Features › all of Not scheduled: the plain epic is in a plain milestone, a bucket that starts folded.
      if (key === "plain") await page.locator('[data-plan-section-fold="ns:inMilestone"]').click();
      const row = page.locator(`[${attribute}="${refs[key]}"]`);
      await row.click({ timeout: 5000 });
      if (view.includes("graph")) {
        await page.locator("[data-graph-peek]").getByRole("button", { name: /Open/ }).click({ timeout: 5000 });
      }
      const drawer = page.locator("[data-detail-overlay]");
      await drawer.waitFor({ timeout: 5000 });
      expect(await drawer.getAttribute("data-mode")).toBe("drawer");
      await expect.poll(() => param(page, "issue")).toBe(refs[key]);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached" });
      await expect.poll(() => param(page, "issue")).toBeNull();
      expect(param(page, "view")).toBe(view.split("&")[0]);
      if (view.includes("graph")) expect(param(page, "lens")).toBe("graph");
      expect(await row.isVisible()).toBe(true);
    } finally { await close(); }
  });

  it("widens from the drawer onto Overview, and Back, Escape and Back to drawer return to the drawer", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=tasks`);
    await page.locator(`[data-identifier="${refs.plain}"]`).first().click();
    const drawer = page.locator("[data-detail-overlay]");
    await drawer.waitFor();
    expect(await drawer.getAttribute("data-mode")).toBe("drawer");
    // The expand toggle is Open full view for a feature.
    const openPage = drawer.locator("[data-detail-open-page]");
    await openPage.waitFor();
    expect(await openPage.innerText()).toBe("Open full view");
    expect(await drawer.getByRole("button", { name: "Open page", exact: true }).count()).toBe(0);
    expect(await drawer.locator('[aria-label="Expand to full screen"]').count()).toBe(0);
    // Whatever tab the drawer is on, the page opens on Overview (every page does).
    await drawer.getByRole("tab", { name: /Activity/ }).click();
    await openPage.click();
    await page.locator(PAGE).waitFor();
    expect(await page.locator(PAGE).getAttribute("data-enter")).toBe("drawer");
    await expect.poll(() => param(page, "page")).toBe("full");
    expect(param(page, "tab")).toBe("overview");
    expect(await activeTab(page)).toBe("Overview");
    expect(param(page, "issue")).toBe(refs.plain);
    await expect.poll(() => page.locator("[data-detail-overlay]").count()).toBe(0);
    // Browser Back: the drawer again, the list beneath.
    await page.goBack();
    await page.locator("[data-detail-overlay]").waitFor();
    await expect.poll(() => page.locator(PAGE).count()).toBe(0);
    expect(param(page, "page")).toBeNull();
    expect(param(page, "issue")).toBe(refs.plain);
    // Forward brings the page back.
    await page.goForward();
    await page.locator(PAGE).waitFor();
    // Escape returns to the drawer (the pointer off any tooltip, which would take the first Escape).
    await page.mouse.move(700, 880);
    await page.locator(PAGE).focus();
    await page.keyboard.press("Escape");
    await page.locator("[data-detail-overlay]").waitFor();
    await expect.poll(() => param(page, "page")).toBeNull();
    // The focus is in the drawer again, not lost with the page.
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-detail-overlay]") !== null)).toBe(true);
    // Cmd/Ctrl+Enter opens the page; Back to drawer returns, on the page's tab.
    await page.keyboard.press("Control+Enter");
    await page.locator(PAGE).waitFor();
    await page.locator(`${PAGE} [data-record-tabs] [role="tab"]`, { hasText: "Files" }).click();
    await page.locator("[data-record-back-to-drawer]").click();
    await page.locator("[data-detail-overlay]").waitFor();
    await expect.poll(() => page.locator('[data-detail-overlay] [role="tab"][aria-selected="true"]').textContent()).toContain("Files");
    expect(param(page, "page")).toBeNull();
    // From the page, another record (its milestone); Back to drawer shows that record and the address says so.
    await page.keyboard.press("Control+Enter");
    await page.locator(PAGE).waitFor();
    await page.locator(`${PAGE} [data-record-chip="milestone"]`).click();
    await expect.poll(() => param(page, "issue")).toBe(refs.milestone);
    await page.locator(`${PAGE}[data-record-page="milestone"]`).waitFor();
    await page.locator("[data-record-back-to-drawer]").click();
    await page.locator("[data-detail-overlay][data-state='open']").waitFor();
    await expect.poll(() => param(page, "issue")).toBe(refs.milestone);
    expect(param(page, "page")).toBeNull();
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator("[data-detail-overlay]").count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("opens a promoted feature by the idea number it kept, and a raw idea with its track", async () => {
    setUnified(true);
    expect(refs.auditIdea).toMatch(/^I-ACM-\d+$/);
    const { page, errors, close } = await open(`/?view=plan&issue=${refs.auditIdea}&page=full`);
    await page.locator(`${PAGE}[data-record-page="feature"]`).waitFor();
    expect(await page.locator(`${PAGE} [data-record-identifier]`).allTextContents()).toEqual([refs.auditIdea, refs.audit]);
    expect(await page.locator("[data-top-bar] [data-record-title]").textContent()).toBe("Audit log");
    expect(await page.locator(`${PAGE} [data-state-track][data-no-plan]`).count()).toBe(0);
    expect(await page.locator(`${PAGE} [data-rung]`).count()).toBe(5);
    expect(await page.locator(`${PAGE} [data-record-tabs] [role="tab"]`).allTextContents()).toContain("Plan");
    await page.goto(`${at(hub)}/?ws=acme&view=plan&issue=${refs.raw}&page=full&token=${hub.token}`);
    await page.locator(`${PAGE}[data-record-page="feature"]`).waitFor();
    expect(await page.locator(`${PAGE} [data-rung="raw"]`).getAttribute("aria-current")).toBe("step");
    expect(await page.locator(`${PAGE} [data-band-cell="captured"] dt`).textContent()).toBe("Captured");
    expect(errors).toEqual([]);
    await close();
  });

  it("draws a milestone's checkpoint track and its band", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=milestones&issue=${refs.milestone}&page=full`, WIDE);
    await page.locator(`${PAGE}[data-record-page="milestone"]`).waitFor();
    expect(await page.locator("[data-record-crumb]").textContent()).toBe("Milestones");
    expect(await page.locator(`${PAGE} [data-checkpoint]`).count()).toBe(3);
    expect(await page.locator(`${PAGE} [data-checkpoint="1"]`).getAttribute("data-checkpoint-status")).toBe("met");
    expect(await page.locator(`${PAGE} [data-checkpoint="2"]`).getAttribute("data-checkpoint-status")).toBe("unmet");
    expect(await page.locator(`${PAGE} [data-track-target]`).textContent()).toContain("Jan 9");
    expect(await page.locator(`${PAGE} [data-band-cell="checkpoints"] dd`).textContent()).toBe("1 of 3");
    expect(await page.locator(`${PAGE} [data-band-cell="target"] dt`).textContent()).toBe("Target");
    // Open by default from 1680px (a fresh browser).
    await page.locator(`${PAGE} [data-record-details]`).waitFor();
    // The crumb leaves for Milestones and closes the page.
    await page.locator("[data-record-crumb]").click();
    await expect.poll(() => page.locator(PAGE).count()).toBe(0);
    await expect.poll(() => param(page, "issue")).toBeNull();
    expect(param(page, "page")).toBeNull();
    expect(errors).toEqual([]);
    await close();
  });

  it("says when there is no record at the address, and the crumb still returns", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=tasks&issue=ACM-999&page=full`);
    await page.locator(`${PAGE} [data-record-not-found]`).waitFor();
    expect(await page.locator(`${PAGE} [data-record-not-found]`).textContent()).toContain("No feature at this address");
    await page.locator("[data-record-crumb]").click();
    await expect.poll(() => page.locator(PAGE).count()).toBe(0);
    await expect.poll(() => param(page, "view")).toBe("plan");
    expect(param(page, "issue")).toBeNull();
    expect(errors).toEqual([]);
    await close();
  });

  it("opens a feature row as the drawer with no flash of the stored full mode", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=tasks`);
    await page.evaluate(() => localStorage.setItem("staple:detail-mode", "full"));
    await page.reload();
    await page.locator("[data-shell]").waitFor();
    await page.evaluate(() => {
      (window as unknown as { __modes: string[] }).__modes = [];
      new MutationObserver(() => {
        const mode = document.querySelector("[data-detail-overlay]")?.getAttribute("data-mode");
        if (mode) (window as unknown as { __modes: string[] }).__modes.push(mode);
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-mode"] });
    });
    await page.locator(`[data-identifier="${refs.plain}"]`).first().click();
    await page.locator("[data-detail-open-page]").waitFor();
    const modes = await page.evaluate(() => (window as unknown as { __modes: string[] }).__modes);
    expect(modes.length).toBeGreaterThan(0);
    expect(modes.every((mode) => mode === "drawer")).toBe(true);
    // A task keeps the stored full mode.
    await page.keyboard.press("Escape");
    await page.locator(`[data-identifier="${refs.loose}"]`).first().click();
    await expect.poll(() => page.locator("[data-detail-overlay]").getAttribute("data-mode")).toBe("full");
    expect(errors).toEqual([]);
    await close();
  });

  it("shows a task asked as a page in the drawer", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=tasks&issue=${refs.task}&page=full&tab=overview`);
    await page.locator("[data-detail-overlay]").waitFor();
    await expect.poll(() => page.locator(PAGE).count()).toBe(0);
    await expect.poll(() => param(page, "page")).toBeNull();
    expect(param(page, "issue")).toBe(refs.task);
    expect(errors).toEqual([]);
    await close();
  });

  it("on a phone, is the page under the phone's own header", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=plan&issue=${refs.plain}&page=full`, PHONE);
    await page.locator(PAGE).waitFor();
    expect(await page.locator("[data-record-phone-header] [data-record-back]").textContent()).toContain("Features");
    const band = page.locator(`${PAGE} [data-record-band]`);
    const box = await band.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(390);
    const toggle = await page.locator(`${PAGE} [data-record-details-toggle]`).boundingBox();
    expect(toggle!.height).toBeLessThanOrEqual(40);
    await page.locator("[data-record-back]").click();
    await expect.poll(() => page.locator(PAGE).count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });
});

describe.skipIf(Boolean(reason))("the record page with the experiment off", () => {
  it("ignores page=full: the drawer opens, with its expand toggle and no Open full view, exactly as before", async () => {
    setUnified(false);
    const { page, errors, close } = await open(`/?ws=acme&view=tasks&issue=${refs.plain}&page=full&tab=activity`);
    const drawer = page.locator("[data-detail-overlay]");
    await drawer.waitFor();
    expect(await page.locator(PAGE).count()).toBe(0);
    expect(await drawer.locator("[data-detail-open-page]").count()).toBe(0);
    await drawer.locator('[aria-label="Expand to full screen"]').waitFor();
    // The address is left as it came; the detail reads only `issue`.
    expect(param(page, "page")).toBe("full");
    // The expanded mode is still the full-viewport page it was.
    await drawer.locator('[aria-label="Expand to full screen"]').click();
    await expect.poll(() => drawer.getAttribute("data-mode")).toBe("full");
    await drawer.locator('[aria-label="Collapse to drawer"]').click();
    expect(errors).toEqual([]);
    await close();
  });
});
