/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE MILESTONES INDEX AND A MILESTONE'S PAGE (unified workflow), in a real browser against the
 * real server and the built app.
 *
 *   The index has "Open | Shipped" beside the page name (the top bar on a desk, the header on a
 *   phone), lists no horizon, and works on one workspace and on All workspaces, sectioned by
 *   workspace. The lens is remembered.
 *   A simple milestone's page has Overview, Work and Map (then Activity, Documents, Files), its
 *   Overview is its work in order and its checkpoints, and nothing on it says stream, source,
 *   contract or readiness.
 *   With the experiment off the index is the outline with its Finished shelf and no lens.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same
 * rule as ui-record-page.test.ts; in CI it must run). Servers are in-process on port 0.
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

const reason = browserSkipReason("ui-milestone-page");
const person = { person: { via: "plan_view" } } as const;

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
  home = mkdtempSync(join(tmpdir(), "staple-milestone-page-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "acme" });
  const store = ws.store;
  // A dated horizon: listed among milestones with the experiment off, never with it on.
  const plan = store.plan();
  plan.upgradeRecords();
  const [now] = plan.view().horizons;
  plan.updateHorizon(now!.id, { name: "Spring", date: "2030-03-01" }, "Mira", person);
  refs.horizon = now!.identifier;
  // An open milestone with three members (one done) and two checkpoints (one met).
  const open = store.milestones().create({ title: "Account recovery beta", acceptanceCriteria: ["Locked-out users get back in", "Attempts are rate limited"], targetDate: "2030-01-16" }, "vp") as { milestone: { id: string } };
  const a = store.createIssue({ title: "Recovery codes", estimatedSeconds: 3600 });
  const b = store.createIssue({ title: "Email recovery link", estimatedSeconds: 7200 });
  const c = store.createIssue({ title: "Rate-limit attempts" });
  for (const member of [a, b, c]) store.milestones().addMember(open.milestone.id, member.identifier, {}, "vp");
  store.updateIssue(a.id, { status: "done" }, "agent");
  store.milestones().markCriterion(open.milestone.id, 1, { verdict: "met", evidence: [a.identifier] }, "vp");
  refs.open = store.getIssue(open.milestone.id).identifier;
  refs.member = b.identifier;
  // A shipped milestone.
  const shipped = store.milestones().create({ title: "Sign-in polish" }, "vp") as { milestone: { id: string } };
  const d = store.createIssue({ title: "Remember me" });
  store.milestones().addMember(shipped.milestone.id, d.identifier, {}, "vp");
  store.updateIssue(d.id, { status: "done" }, "agent");
  store.updateIssue(shipped.milestone.id, { status: "done" }, "agent");
  refs.shipped = store.getIssue(shipped.milestone.id).identifier;
  ws.store.db.close();
  // A second workspace with one open milestone.
  const web = initWorkspace({ global: true, slug: "acme-web" });
  const webMilestone = web.store.milestones().create({ title: "Web beta" }, "vp") as { milestone: { id: string } };
  refs.web = web.store.getIssue(webMilestone.milestone.id).identifier;
  web.store.db.close();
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
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

async function open(path: string, options: BrowserContextOptions = DESK, context = browser.newContext(options)): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const ctx = await context;
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${at(hub)}${path}${path.includes("?") ? "&" : "?"}token=${hub.token}`);
  await page.locator("[data-shell]").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(300);
  return { page, errors, close: () => ctx.close() };
}
const PAGE = "[data-record-page]";
const tabLabels = (p: Page) => p.locator(`${PAGE} [data-record-tabs] [role="tab"]`).evaluateAll((tabs) => tabs.map((tab) => (tab.textContent ?? "").replace(/\d+$/, "").trim()));

describe.skipIf(Boolean(reason))("the Milestones index", () => {
  it("has Open | Shipped beside the page name on one workspace, without horizons, and remembers the lens", async () => {
    setUnified(true);
    const context = browser.newContext(DESK);
    const { page, errors, close } = await open("/?ws=acme&view=milestones", DESK, context);
    const lens = page.locator('[data-top-bar-lens-slot] [aria-label="Milestones views"]');
    await lens.waitFor();
    expect(await lens.locator('[role="tab"]').allTextContents()).toEqual(["Open1", "Shipped1"]);
    await page.locator(`[data-milestone-section="${refs.open}"]`).waitFor();
    expect(await page.locator(`[data-milestone-section="${refs.horizon}"]`).count()).toBe(0);
    expect(await page.locator("[data-milestones-finished]").count()).toBe(0);
    expect(await page.locator(`[data-milestone-finished-line="${refs.shipped}"]`).count()).toBe(0);

    await lens.locator('[data-lens="shipped"]').click();
    await page.locator(`[data-milestones-shipped] [data-milestone-finished-line="${refs.shipped}"]`).waitFor();
    expect(await page.locator(`[data-milestone-section="${refs.open}"]`).count()).toBe(0);
    expect(await page.locator("[data-milestones-shelf]").count()).toBe(0);
    // Remembered: the next visit opens on Shipped.
    await page.reload();
    await page.locator(`[data-milestones-shipped] [data-milestone-finished-line="${refs.shipped}"]`).waitFor();
    expect(await page.locator('[data-top-bar-lens-slot] [data-lens="shipped"]').getAttribute("aria-selected")).toBe("true");
    await page.locator('[data-top-bar-lens-slot] [data-lens="open"]').click();
    await page.locator(`[data-milestone-section="${refs.open}"]`).waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it("works on All workspaces, sectioned by workspace, on both lenses", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?view=milestones");
    await page.locator('[data-milestone-group="acme"]').waitFor();
    expect(await page.locator('[data-milestone-group="acme-web"]').count()).toBe(1);
    expect(await page.locator(`[data-milestone-header-link="${refs.open}"]`).count()).toBe(1);
    expect(await page.locator(`[data-milestone-header-link="${refs.web}"]`).count()).toBe(1);
    expect(await page.locator(`[data-milestone-header-link="${refs.horizon}"]`).count()).toBe(0);
    expect(await page.locator("[data-milestone-group-shelf]").count()).toBe(0);
    await page.locator('[data-top-bar-lens-slot] [data-lens="shipped"]').click();
    await page.locator(`[data-milestone-finished-link="${refs.shipped}"]`).waitFor();
    expect(await page.locator(`[data-milestone-header-link="${refs.open}"]`).count()).toBe(0);
    expect(await page.locator('[data-milestone-group="acme-web"] [data-milestones-none-shipped]').count()).toBe(1);
    expect(errors).toEqual([]);
    await close();
  });

  it("puts the lens in the phone header, drawn small with a 44px reach", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=milestones", PHONE);
    const lens = page.locator('[data-phone-header-slot] [aria-label="Milestones views"]');
    await lens.waitFor();
    const segment = await lens.locator('[data-lens="open"]').evaluate((element) => {
      const box = element.getBoundingClientRect();
      const before = getComputedStyle(element, "::before");
      return { height: box.height, reach: box.height + parseFloat(before.top) * -1 + parseFloat(before.bottom) * -1 };
    });
    expect(segment.height).toBeLessThan(40);
    expect(segment.reach).toBeGreaterThanOrEqual(44);
    await close();
  });

  it("is the outline with its Finished shelf and no lens while the experiment is off", async () => {
    setUnified(false);
    const { page, errors, close } = await open("/?ws=acme&view=milestones");
    await page.locator(`[data-milestone-section="${refs.open}"]`).waitFor();
    expect(await page.locator("[data-top-bar-lens-slot]").count()).toBe(0);
    expect(await page.locator('[aria-label="Milestones views"]').count()).toBe(0);
    expect(await page.locator("[data-milestones-finished] [data-milestones-shelf]").count()).toBe(1);
    // Off, a dated horizon is listed as it always was.
    expect(await page.locator(`[data-milestone-section="${refs.horizon}"]`).count()).toBe(1);
    expect(errors).toEqual([]);
    await close();
  });
});

describe.skipIf(Boolean(reason))("a simple milestone's page", () => {
  it("has Overview, Work and Map, its work in order and its checkpoints, and nothing about streams or readiness", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=milestones&issue=${refs.open}&page=full&tab=overview`);
    await page.locator(`${PAGE}[data-record-page="milestone"]`).waitFor();
    expect(await tabLabels(page)).toEqual(["Overview", "Work", "Map", "Activity", "Documents", "Files"]);
    const overview = page.locator('[data-milestone-overview="simple"]');
    await overview.waitFor();
    expect(await overview.locator("[data-milestone-overview-member]").count()).toBe(3);
    expect(await overview.locator('[data-milestone-checkpoint="1"]').getAttribute("data-checkpoint-status")).toBe("met");
    const text = (await page.locator(PAGE).innerText()).toLowerCase();
    for (const word of ["stream", "source", "contract", "readiness"]) expect(text).not.toContain(word);
    expect(await page.locator("[data-band-cell]").evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-band-cell")))).toEqual(["progress", "pace", "target", "checkpoints"]);
    expect(await page.locator("[data-record-workspaces], [data-record-notice]").count()).toBe(0);

    // Work: the milestone's work list, as on Milestones.
    await page.locator(`${PAGE} [data-record-tabs] [role="tab"]`, { hasText: "Work" }).click();
    await page.locator('[data-milestone-work-tab="order"] [data-milestone-members]').waitFor();
    expect(await page.locator(`[data-milestone-work-tab] [data-milestone-member="${refs.member}"]`).count()).toBe(1);
    expect(new URL(page.url()).searchParams.get("tab")).toBe("work");
    expect(errors).toEqual([]);
    await close();
  });

  it("corrects an address asking for Readiness on a simple milestone to Overview", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=milestones&issue=${refs.open}&page=full&tab=readiness`);
    await page.locator('[data-milestone-overview="simple"]').waitFor();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("tab") === "overview");
    await close();
  });
});
