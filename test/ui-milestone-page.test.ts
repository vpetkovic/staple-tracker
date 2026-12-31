/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE MILESTONES INDEX AND A MILESTONE'S PAGE (unified workflow), in a real browser against the
 * real server and the built app.
 *
 *   The index has "Open | Shipped" beside the page name (the top bar on a desk, the header on a
 *   phone), includes roadmap milestones, and works on one workspace and on All workspaces, sectioned by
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
import { Hub } from "../src/core/hub.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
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
  // A dated roadmap milestone, an undated one with mixed work, and two kinds of archive.
  const plan = store.plan();
  plan.upgradeRecords();
  const [now] = plan.view().horizons;
  plan.updateHorizon(now!.id, { name: "Spring", date: "2030-03-01" }, "Mira", person);
  refs.horizon = now!.identifier;
  const active = plan.createHorizon({ name: "MVP" }, "Mira", person);
  const idea = plan.capture({ title: "Search", maturity: "shaped", plan: READY_PLAN, horizon: active.id }, "Mira", person);
  const delivered = plan.capture({ title: "Pilot survey", maturity: "shaped", plan: READY_PLAN, horizon: active.id }, "Mira", person);
  plan.update(delivered.id, { delivered: { on: "2026-01-15" } }, "Mira", person);
  const linked = store.createIssue({ title: "Index records", kind: "epic" });
  plan.adopt(idea.id, linked.id, "Mira");
  const first = store.createIssue({ title: "Release notes" });
  const second = store.createIssue({ title: "Publish guide" });
  for (const member of [first, second]) store.milestones().addMember(active.id, member.id, {}, "Mira");
  const empty = plan.createHorizon({ name: "Someday" }, "Mira", person);
  const unused = plan.createHorizon({ name: "Unused", date: "2029-10-01" }, "Mira", person);
  plan.archiveHorizon(unused.id, "Mira", person);
  const released = plan.createHorizon({ name: "Pilot" }, "Mira", person);
  const pilot = store.createIssue({ title: "Invite testers" });
  store.milestones().addMember(released.id, pilot.id, {}, "Mira");
  store.updateIssue(pilot.id, { status: "done" }, "Mira");
  plan.archiveHorizon(released.id, "Mira", person);
  Object.assign(refs, {
    active: active.identifier, activeId: active.id, empty: empty.identifier, unused: unused.identifier, released: released.identifier,
    linked: linked.identifier, first: first.identifier, second: second.identifier, firstId: first.id, secondId: second.id,
  });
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
  web.store.setSetting("labs.coordination", true, "vp", { via: "settings" });
  web.store.milestones().update(refs.web, { acceptanceCriteria: ["Test recovery", "Original"] }, "vp");
  web.store.milestones().editCheckpoint(refs.web, { action: "add", checkpoint: 2, ticket: a.identifier }, "vp");
  web.store.milestones().editCheckpoint(refs.web, { action: "add", checkpoint: 2, ticket: c.identifier }, "vp");
  refs.codes = a.identifier;
  refs.limit = c.identifier;
  web.store.milestones().editCheckpoint(refs.web, { action: "add", checkpoint: 1, ticket: b.identifier }, "vp");
  const offline = initWorkspace({ global: true, slug: "offline" }).store;
  const external = offline.createIssue({ title: "Verify delivery" });
  offline.updateIssue(external.id, { status: "done" }, "vp");
  offline.db.close();
  web.store.milestones().update(refs.web, { acceptanceCriteria: ["Test recovery", "Test recovery codes", "Check delivery"] }, "vp");
  web.store.milestones().markCriterion(refs.web, 3, { verdict: "met", evidence: [external.identifier] }, "vp");
  refs.offline = external.identifier;
  const registry = Hub.open();
  try { registry.unregister("offline"); } finally { registry.close(); }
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
  it("groups active roadmap milestones by date, lists delivered archives on Shipped and remembers the lens", async () => {
    setUnified(true);
    const context = browser.newContext(DESK);
    const { page, errors, close } = await open("/?ws=acme&view=milestones", DESK, context);
    // On one workspace the lens leads the toolbar line, beside the page's actions, not the top bar.
    const lens = page.locator('[data-milestones-toolbar] [aria-label="Milestones views"]');
    await lens.waitFor();
    expect(await page.locator('[data-top-bar-lens-slot] [aria-label="Milestones views"]').count()).toBe(0);
    expect(await lens.locator('[role="tab"]').allTextContents()).toEqual(["Open3", "Shipped2"]);
    await page.locator(`[data-milestone-section="${refs.open}"]`).waitFor();
    expect(await page.locator("[data-milestone-section], h3:text-is('No date')").evaluateAll(nodes =>
      nodes.map(node => node.getAttribute("data-milestone-section") ?? node.textContent))).toEqual([refs.open, refs.horizon, "No date", refs.active]);
    for (const ref of [refs.empty, refs.unused]) expect(await page.locator(`[data-milestone-section="${ref}"]`).count()).toBe(0);
    expect(await page.locator("[data-milestones-finished]").count()).toBe(0);
    expect(await page.locator(`[data-milestone-finished-line="${refs.shipped}"]`).count()).toBe(0);

    await lens.locator('[data-lens="shipped"]').click();
    await page.locator(`[data-milestones-shipped] [data-milestone-finished-line="${refs.shipped}"]`).waitFor();
    expect(await page.locator(`[data-milestone-section="${refs.open}"]`).count()).toBe(0);
    expect(await page.locator(`[data-milestone-finished-line="${refs.released}"]`).count()).toBe(1);
    expect(await page.locator(`[data-milestone-section="${refs.unused}"]`).count()).toBe(0);
    expect(await page.locator("[data-milestones-shelf]").count()).toBe(0);
    // Remembered: the next visit opens on Shipped.
    await page.reload();
    await page.locator(`[data-milestones-shipped] [data-milestone-finished-line="${refs.shipped}"]`).waitFor();
    expect(await page.locator('[data-milestones-toolbar] [data-lens="shipped"]').getAttribute("aria-selected")).toBe("true");
    await page.locator('[data-milestones-toolbar] [data-lens="open"]').click();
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
    expect(await page.locator(`[data-milestone-header-link="${refs.horizon}"]`).count()).toBe(1);
    expect(await page.locator(`[data-milestone-header-link="${refs.active}"]`).count()).toBe(1);
    expect(await page.locator("[data-milestone-group-shelf]").count()).toBe(0);
    await page.locator('[data-top-bar-lens-slot] [data-lens="shipped"]').click();
    await page.locator(`[data-milestone-finished-link="${refs.shipped}"]`).waitFor();
    expect(await page.locator(`[data-milestone-header-link="${refs.open}"]`).count()).toBe(0);
    expect(await page.locator('[data-milestone-group="acme-web"] [data-milestones-none-shipped]').count()).toBe(1);
    expect(errors).toEqual([]);
    await close();
  });

  it("sets and clears a folded roadmap milestone's date through the plan", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?ws=acme&view=milestones");
    try {
      const section = page.locator(`[data-milestone-section="${refs.active}"]`);
      await section.locator("[data-milestone-fold]").click();
      await page.reload();
      await section.locator("[data-milestone-due-button]").waitFor();
      expect(await section.getAttribute("data-milestone-folded")).toBe("");
      for (const date of ["2030-04-01", null]) {
        await section.locator("[data-milestone-due-button]").click();
        if (date) await page.locator('[data-milestone-due-picker] input[type="date"]').fill(date);
        const response = page.waitForResponse(r => /\/api\/(plan\/horizon-update|milestone\/update)$/.test(r.url()));
        await page.locator(date ? "[data-milestone-due-save]" : "[data-milestone-due-clear]").click();
        const saved = await response;
        expect(new URL(saved.url()).pathname).toBe("/api/plan/horizon-update");
        expect(saved.request().postDataJSON()).toMatchObject({ ws: "acme", ref: refs.activeId, date });
        expect(saved.ok()).toBe(true);
        await section.locator(`[data-due-source="${date ? "target" : "none"}"]`).waitFor();
      }
      expect(errors).toEqual([]);
    } finally { await close(); }
  });

  it("opens the roadmap record and reorders just the manual members beside read-only plan work", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?ws=acme&view=milestones");
    try {
      await page.locator(`[data-milestone-open="${refs.active}"]`).click();
      const record = page.locator('[data-record-page="milestone"]');
      await record.waitFor();
      expect(await tabLabels(page)).toEqual(expect.arrayContaining(["Overview", "Features", "Work", "Map"]));
      await record.getByRole("tab", { name: /^Features/ }).click();
      await record.getByText("Search", { exact: true }).first().waitFor();
      await record.getByRole("tab", { name: /^Work/ }).click();
      const linked = record.locator(`[data-member-row="${refs.linked}"]`);
      await linked.getByText("From plan").filter({ visible: true }).waitFor();
      await linked.locator("[data-member-actions]").click();
      await page.locator('[role=menu] [data-menu-item="open"]').waitFor();
      expect(await page.locator('[role=menu] [data-menu-item]').allTextContents()).toEqual(["Open details"]);
      await page.keyboard.press("Escape");
      const reordered = page.waitForResponse(r => r.url().endsWith("/api/milestone/reorder"));
      await record.locator(`[data-member-row="${refs.first}"]`).press("Alt+ArrowDown");
      const saved = await reordered;
      expect(saved.request().postDataJSON().order).toEqual([refs.secondId, refs.firstId]);
      expect(saved.ok()).toBe(true);
      await page.reload();
      await linked.getByText("From plan").filter({ visible: true }).waitFor();
      expect(await record.locator("[data-member-row]").evaluateAll(rows => rows.map(r => r.getAttribute("data-member-row")))).toEqual([refs.second, refs.first, refs.linked]);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });

  it("opens a roadmap milestone's drawer with both destinations and returns to it from the page", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?ws=acme&view=milestones");
    try {
      await page.locator(`[data-milestone-menu="${refs.active}"]`).click();
      await page.locator('[role=menu] [data-menu-item="open"]').click();
      const drawer = page.locator("[data-detail-overlay]");
      await drawer.getByRole("link", { name: "Show on Roadmap" }).waitFor();
      await drawer.getByRole("button", { name: "Open full view", exact: true }).click();
      await page.locator('[data-record-page="milestone"]').waitFor();
      await page.goBack();
      await page.locator(PAGE).waitFor({ state: "detached" });
      await drawer.getByRole("link", { name: "Show on Roadmap" }).click();
      await page.locator("[data-plan-landed]").waitFor();
      expect(new URL(page.url()).searchParams.get("focus")).toBe(refs.active);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });

  it("navigates both ways from folded and expanded headers and the milestone page", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?ws=acme&view=milestones");
    try {
      const section = page.locator(`[data-milestone-section="${refs.active}"]`);
      await section.locator("[data-milestone-fold]").click();
      await section.locator("header").getByRole("button", { name: "Roadmap", exact: true }).waitFor();
      await section.getByTitle("Show on Roadmap").click();
      const header = page.locator(`[data-plan-section-header="${refs.active}"]`);
      await header.getByTitle("Open milestone").waitFor();
      expect(new URL(page.url()).searchParams.get("focus")).toBe(refs.active);
      await header.locator("[data-plan-horizon-menu]").click();
      await page.getByRole("menuitem", { name: "Show in Milestones" }).click();
      await section.locator("header").waitFor();
      expect(new URL(page.url()).searchParams.get("focus")).toBe(refs.active);
      await section.locator("[data-milestone-menu]").click();
      await page.getByRole("menuitem", { name: "Show on Roadmap" }).click();
      await header.getByRole("button", { name: "Open milestone" }).click();
      const record = page.locator('[data-record-page="milestone"]');
      await record.getByTitle("Show on Roadmap").waitFor();
      await record.getByRole("tab", { name: /^Map/ }).click();
      await record.locator("[data-horizon-section]").getByRole("link", { name: "Show on Roadmap" }).click();
      await record.waitFor({ state: "detached" });
      await header.waitFor();
      expect(new URL(page.url()).searchParams.get("focus")).toBe(refs.active);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });

  it("opens a finished milestone in its own workspace's Roadmap History from All workspaces", async () => {
    setUnified(true);
    const { page, close } = await open("/?view=milestones");
    try {
      await page.locator('[data-top-bar-lens-slot] [data-lens="shipped"]').click();
      await page.locator(`[data-milestone-finished-link="${refs.released}"]`).getByTitle("Show on Roadmap").click();
      await page.locator(`[data-plan-history-horizon="${refs.released}"]`).waitFor({ timeout: 5000 });
      expect(new URL(page.url()).searchParams.get("ws")).toBe("acme");
      expect(new URL(page.url()).searchParams.get("focus")).toBe(refs.released);
    } finally { await close(); }
  });

  it("links the scheduled feature's Work tab back to its milestone and Roadmap", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=milestones&issue=${refs.active}&page=full&tab=features`);
    try {
      const feature = page.locator(`${PAGE} [data-plan-feature-row]`, { hasText: "Search" }).first();
      await feature.click({ modifiers: ["Control"], timeout: 5000 });
      await page.locator('[data-record-page="feature"]').getByRole("tab", { name: /^Work/ }).click();
      const summary = page.locator("[data-feature-work-summary]");
      await summary.getByText("Show on Roadmap").waitFor();
      await summary.getByRole("button", { name: "Open milestone MVP" }).click();
      await page.locator('[data-record-page="milestone"]').waitFor();
      expect(await page.locator("[data-record-title]").textContent()).toBe("MVP");
    } finally { await close(); }
  });

  it("offers both destinations in the phone menus", async () => {
    setUnified(true);
    const { page, close } = await open("/?ws=acme&view=milestones", PHONE);
    try {
      await page.locator(`[data-milestone-menu="${refs.active}"]`).tap();
      await page.getByRole("menuitem", { name: "Show on Roadmap" }).tap({ timeout: 5000 });
      await page.locator(`[data-plan-horizon-menu="${refs.active}"]`).tap({ timeout: 5000 });
      await page.getByRole("menuitem", { name: "Show in Milestones" }).waitFor();
      await page.getByRole("menuitem", { name: "Open milestone" }).tap();
      await page.locator('[data-record-page="milestone"]').waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await close(); }
  });

  it("opens a Work feature by keyboard and reveals its Roadmap over another Features lens", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=plan&plan-lens=ideas&issue=${refs.active}&page=full&tab=work`);
    try {
      await page.locator(`${PAGE} [data-member-row="${refs.linked}"]`).press("Control+Enter");
      await page.locator('[data-record-page="feature"]').getByRole("tab", { name: /^Work/ }).click({ timeout: 3000 });
      await page.locator("[data-feature-work-summary]").getByText("Show on Roadmap").click();
      await page.locator(`[data-plan-section-header="${refs.active}"]`).waitFor({ timeout: 3000 });
      expect(new URL(page.url()).searchParams.get("focus")).toBe(refs.active);
    } finally { await close(); }
  });

  it("links Other work directly to the milestone's Work tab", async () => {
    setUnified(true);
    const { page, errors, close } = await open("/?ws=acme&view=plan&plan-lens=horizons");
    try {
      const link = page.locator(`[data-plan-milestone-work="${refs.active}"]`);
      expect(await link.innerText()).toBe("Other work · 2 items");
      await page.locator(`[data-plan-horizon-menu="${refs.active}"]`).click();
      await page.locator('[data-plan-horizon-action="finish"]').click();
      const strip = page.locator(`[data-plan-finish-strip="${refs.active}"]`);
      expect(await strip.innerText()).toContain("Other open work stays on this milestone.");
      await link.click();
      await page.locator(`[data-record-page="milestone"] [data-member-row="${refs.linked}"]`).waitFor();
      expect(new URL(page.url()).searchParams.get("tab")).toBe("work");
      expect(await page.locator("[data-work-provenance]").innerText()).toContain("2 added directly · 1 from features");
      await page.locator(`${PAGE} [data-member-row="${refs.first}"]`).getByText("Direct", { exact: true }).filter({ visible: true }).waitFor();
      await page.getByRole("button", { name: "View features" }).click();
      await page.locator(`${PAGE} [data-plan-feature-row]`).first().waitFor();
      expect(errors).toEqual([]);
    } finally { await close(); }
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

/**
 * The coordinated parts have no producer yet: the coordination layer sends them. The page is shown
 * them here the way that layer will, by the milestone read carrying `coordination` (and a member in
 * another workspace), so what each part draws is checked in the real app.
 */
async function withCoordination(page: Page): Promise<void> {
  await page.route("**/api/issue?**", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { issue?: { identifier?: string }; milestonePlan?: { members: Array<{ identifier: string; workspace?: string }>; coordination?: unknown } };
    if (body.issue?.identifier === refs.open && body.milestonePlan) {
      const [a, b, c] = body.milestonePlan.members;
      c!.workspace = "acme-web";
      body.milestonePlan.coordination = {
        streams: [
          { id: "s-producer", name: "Producer", workspace: "acme", from: "workspace acme", members: [a!.identifier] },
          { id: "s-consumers", name: "Consumers", workspace: "acme", from: "workspace acme", members: [b!.identifier] },
        ],
        sources: [
          {
            id: "codes",
            name: "Recovery code format",
            producer: { ref: a!.identifier, workspace: "acme", title: "Recovery codes" },
            revision: "r2",
            revisedAt: "2030-01-02T00:00:00Z",
            consumers: [{ ref: b!.identifier, workspace: "acme", title: "Email recovery link", status: "todo", verifiedAt: "r1" }],
          },
        ],
        checkpointEdges: [{ from: b!.identifier, checkpoint: 2 }],
      };
    }
    await route.fulfill({ response, json: body });
  });
}

describe.skipIf(Boolean(reason))("a coordinated milestone's page", () => {
  it("grows Readiness, the workspaces line, the band's Behind source, the notice strip, streams and sources", async () => {
    setUnified(true);
    const context = await browser.newContext(DESK);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await withCoordination(page);
    await page.goto(`${at(hub)}/?ws=acme&view=milestones&issue=${refs.open}&page=full&tab=overview&token=${hub.token}`);
    await page.locator('[data-milestone-overview="coordinated"]').waitFor();
    expect(await tabLabels(page)).toEqual(["Overview", "Work", "Map", "Readiness", "Activity", "Documents", "Files"]);
    expect(await page.locator("[data-record-workspaces]").innerText()).toMatch(/acme\s*and\s*A?\s*acme-web/);
    expect(await page.locator('[data-band-cell="behind-source"]').count()).toBe(1);
    expect(await page.locator('[data-record-notice="behind-source"]').innerText()).toContain("Recovery code format moved to r2. 1 ticket is behind it.");
    // Three lanes: the two named, and the member no stream lists.
    expect(await page.locator("[data-milestone-stream]").count()).toBe(3);
    expect(await page.locator('[data-milestone-source="codes"]').count()).toBe(1);
    expect(await page.locator('[data-milestone-checkpoint="2"]').getAttribute("data-checkpoint-status")).toBe("reverify");

    // Review opens Readiness: the card with its three answers, the matrix and the contracts; no strip there.
    await page.locator("[data-record-notice-review]").click();
    await page.locator("[data-behind-source-card]").waitFor();
    expect(await page.locator("[data-pin-action]").allTextContents()).toEqual(["Verify at r2", "File follow-up", "Not affected"]);
    expect(await page.locator("[data-readiness-matrix] [data-readiness-row]").count()).toBe(4);
    expect(await page.locator('[data-contract="codes"]').count()).toBe(1);
    expect(await page.locator("[data-record-notice]").count()).toBe(0);

    // Map: lanes by stream inside the canvas, the Checkpoints column, and Verified with in the legend.
    await page.locator(`${PAGE} [data-record-tabs] [role="tab"]`, { hasText: "Map" }).click();
    await page.locator('[data-graph-lane="Producer"]').waitFor();
    await page.locator('[data-graph-checkpoint="2"]').waitFor();
    await page.waitForTimeout(400);
    const pane = await page.locator('[data-testid="graph-canvas"]').boundingBox();
    const label = await page.locator('[data-graph-lane="Producer"]').boundingBox();
    expect(label!.x).toBeGreaterThanOrEqual(pane!.x - 1);
    expect(await page.locator("[data-graph-column]").innerText()).toMatch(/checkpoints/i);
    expect(await page.locator(`${PAGE}`).innerText()).toContain("Verified with");
    expect(errors).toEqual([]);
    await page.unrouteAll({ behavior: "wait" });
    await context.close();
  });

  it("files a follow-up found in the ticket that is behind", async () => {
    setUnified(true);
    const context = await browser.newContext(DESK);
    const page = await context.newPage();
    await withCoordination(page);
    await page.goto(`${at(hub)}/?ws=acme&view=milestones&issue=${refs.open}&page=full&tab=readiness&token=${hub.token}`);
    await page.locator('[data-pin-action="follow-up"]').click();
    expect(await page.locator('[data-pin-form="follow-up"] input').getAttribute("data-slot")).toBe("input");
    await page.locator('[data-pin-form="follow-up"] button[type="submit"]').click();
    await page.getByText(`Follow-up filed, found in ${refs.member}`).waitFor();
    const issues = (await (await page.request.get(`${at(hub)}/api/issues?ws=acme&token=${hub.token}`)).json()) as Array<{ issue: { title: string; identifier: string } }>;
    const filed = issues.find((row) => row.issue.title.startsWith("Follow up Recovery code format r2"));
    expect(filed).toBeDefined();
    const detail = (await (await page.request.get(`${at(hub)}/api/issue?ws=acme&ref=${filed!.issue.identifier}&token=${hub.token}`)).json()) as { foundIn?: { identifier?: string } | null };
    expect(detail.foundIn?.identifier).toBe(refs.member);
    await page.unrouteAll({ behavior: "wait" });
    await context.close();
  });
});

describe.skipIf(Boolean(reason))("a coordinated milestone's page on a phone", () => {
  it("keeps its controls at desk size with a 44px reach", async () => {
    setUnified(true);
    const context = await browser.newContext(PHONE);
    const page = await context.newPage();
    await withCoordination(page);
    await page.goto(`${at(hub)}/?ws=acme&view=milestones&issue=${refs.open}&page=full&tab=overview&token=${hub.token}`);
    await page.locator("[data-record-notice-review]").waitFor();
    const reach = (selector: string) =>
      page.locator(selector).first().evaluate((element) => {
        const box = element.getBoundingClientRect();
        const before = getComputedStyle(element, "::before");
        const extra = before.content === "none" || before.position !== "absolute" ? 0 : -parseFloat(before.top) - parseFloat(before.bottom);
        return { height: box.height, reach: box.height + extra };
      });
    for (const selector of ["[data-record-notice-review]"]) {
      const measured = await reach(selector);
      expect(measured.height).toBeLessThan(40);
      expect(measured.reach).toBeGreaterThanOrEqual(44);
    }
    await page.locator("[data-record-notice-review]").click();
    await page.locator("[data-pin-action]").first().waitFor();
    const pin = await reach("[data-pin-action]");
    expect(pin.height).toBeLessThan(40);
    expect(pin.reach).toBeGreaterThanOrEqual(44);
    const expand = await reach("[data-readiness-row] button[aria-expanded]");
    expect(expand.height).toBeLessThan(40);
    expect(expand.reach).toBeGreaterThanOrEqual(44);
    await page.unrouteAll({ behavior: "wait" });
    await context.close();
  });
});

describe.skipIf(Boolean(reason))("the index's lens across a visit", () => {
  it("lands a link to a shipped milestone on Shipped without remembering it", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=milestones&focus=${refs.shipped}`);
    await page.locator(`[data-milestones-shipped] [data-milestone-finished-line="${refs.shipped}"]`).waitFor();
    expect(await page.evaluate(() => localStorage.getItem("staple.milestones.lens"))).not.toBe("shipped");
    await close();
  });

  it("keeps the lens on the toolbar line after a page goes back to its drawer", async () => {
    setUnified(true);
    const { page, close } = await open(`/?ws=acme&view=milestones&issue=${refs.open}`);
    await page.locator("[data-detail-open-page]").click();
    await page.locator(`${PAGE}[data-record-page="milestone"]`).waitFor();
    await page.goBack();
    await page.locator(`${PAGE}`).waitFor({ state: "detached" });
    await page.locator('[data-milestones-toolbar] [aria-label="Milestones views"]').waitFor();
    await close();
  });
});

describe.skipIf(Boolean(reason))("real cross-workspace checkpoints", () => {
  it("shows the same wait on Overview, in the popover and after citing an open ticket", async () => {
    setUnified(true);
    const { page, close, errors } = await open(`/?ws=acme-web&view=milestones&issue=${refs.web}&page=full&tab=overview`);
    try {
      const row = page.locator('[data-milestone-checkpoint="1"]');
      const waiting = `Waits on ${refs.member}`;
      expect(await row.innerText()).toContain(waiting);
      await row.getByRole("button").click();
      const popup = page.locator("[data-checkpoint-popover]");
      expect(await popup.innerText()).toContain(waiting);
      expect(await popup.innerText()).toContain("Email recovery link");
      await popup.getByRole("button", { name: "Ticket", exact: true }).click();
      await popup.getByLabel("Ticket number").fill(refs.member!);
      await popup.getByRole("button", { name: "Mark met", exact: true }).click();
      await popup.waitFor({ state: "hidden", timeout: 4000 });
      await page.reload();
      expect(await row.innerText()).toContain(waiting);
      expect(await row.getAttribute("data-checkpoint-status")).toBe("unmet");
      await page.locator('[data-checkpoint="1"] button').click();
      expect(await popup.innerText()).toContain(waiting);
      expect(await popup.innerText()).toContain("Evidence");
      await page.setViewportSize({ width: 390, height: 844 });
      await popup.getByRole("button", { name: "Note", exact: true }).click();
      await popup.getByLabel("Note", { exact: true }).fill(refs.member!);
      await popup.getByRole("button", { name: "Mark met", exact: true }).click();
      await popup.waitFor({ state: "hidden" });
      await page.reload();
      await page.locator('[data-milestone-checkpoint="1"][data-checkpoint-status="met"]').waitFor();
      await row.getByRole("button").click();
      expect(await popup.locator('[aria-label="Met"]').textContent()).toBe("✓");
      const reopen = popup.getByRole("button", { name: "Reopen checkpoint" });
      await reopen.click();
      expect(await reopen.isDisabled()).toBe(true);
      await popup.getByLabel("Reason").fill("Verify on a phone");
      await reopen.click();
      await popup.waitFor({ state: "hidden" });
      await page.reload();
      expect(await row.innerText()).toContain(waiting);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });

  it("identifies an offline citation even when there is no Verified with link", async () => {
    setUnified(true);
    const { page, close, errors } = await open(`/?ws=acme-web&issue=${refs.web}&page=full&tab=overview`);
    try {
      const row = page.locator('[data-milestone-checkpoint="3"]');
      const problem = `${refs.offline} · Not on this computer`;
      expect(await row.innerText()).toContain(problem);
      expect(await row.innerText()).not.toContain("Waits on");
      await row.getByRole("button").click();
      expect(await page.locator("[data-checkpoint-popover]").innerText()).toContain(`Evidence · ${problem}`);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });

  it("relinks or removes a changed checkpoint in Overview and persists both choices", async () => {
    setUnified(true);
    const { page, close, errors } = await open(`/?ws=acme-web&issue=${refs.web}&page=full&tab=overview`);
    try {
      const checkpoints = page.locator("[data-milestone-checkpoints]");
      await checkpoints.waitFor();
      const banners = checkpoints.getByText("Checkpoint changed, relink", { exact: true });
      expect(await banners.count()).toBe(2);
      const select = (ticket: string) => page.getByLabel(`New checkpoint for ${ticket}`, { exact: true });
      expect(await checkpoints.locator("select").count()).toBe(0);
      expect(await select(refs.codes!).getAttribute("data-size")).toBe("sm");
      expect(await select(refs.codes!).evaluate(el => getComputedStyle(el).height)).toBe("32px");
      await select(refs.codes!).click();
      await page.getByRole("option", { name: "2. Test recovery codes" }).click();
      await page.getByRole("button", { name: "Relink", exact: true }).and(page.locator(":enabled")).click();
      await select(refs.codes!).waitFor({ state: "hidden" });
      await select(refs.limit!).click();
      await page.getByRole("option", { name: "Remove link" }).click();
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      await banners.waitFor({ state: "hidden" });
      await page.reload();
      await page.locator('[data-milestone-checkpoint="2"] button').click();
      expect(await banners.count()).toBe(0);
      const popup = page.locator("[data-checkpoint-popover]");
      expect(await popup.innerText()).toContain(refs.codes);
      expect(await popup.innerText()).not.toContain(refs.limit);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
});
