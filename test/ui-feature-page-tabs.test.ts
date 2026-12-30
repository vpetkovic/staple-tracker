/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * A FEATURE PAGE'S TABS (unified workflow), in a real browser against the real server and the
 * built app: Overview follows the feature's state (Needs you, In flight, Next up, Waiting on and
 * Sub-features once started; To shape with the proposal, or Ready to scaffold, before), Work lists
 * live tickets and the planned rows of an unscaffolded sub-feature in order with its Scaffold, Map
 * draws live, planned and outside nodes, and Timeline draws planned, actual and forecast over the
 * estimate against actual. The page says Mark shaped and Restore where the drawer says Accept
 * shaped and Reopen. Off, the drawer's strip is what it always was.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium (ui-record-page.test.ts's rule).
 */
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-feature-page-tabs");

let home: string;
let hub: UiHandle;
let browser: Browser;
const refs: Record<string, string> = {};
const at = (ui: UiHandle) => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
const PERSON = { person: { via: "plan_view" as const } };

function setUnified(on: boolean): void {
  updateConfig(home, { labs: { unifiedWorkflow: on } });
}

const row = (key: string, title: string, estimate: string, dependsOn: string[] = []) => ({ key, title, estimate, dependsOn, acceptance: `${title} works`, owner: null, notes: null });

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-feature-tabs-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const dir = join(home, "..", `${home.split("/").pop()}-acme`);
  mkdirSync(dir, { recursive: true });
  const ws = initWorkspace({ global: true, slug: "acme" });
  const store = ws.store;
  const plan = store.plan();
  const outside = store.createIssue({ title: "Payments API" });
  store.updateIssue(outside.id, { status: "in_progress", assignee: "codex" }, "codex");
  refs.outside = outside.identifier;

  // A started feature: its own planned rows, a scaffolded sub-feature with work moving, an
  // unscaffolded shaped sub-idea with planned rows, and a plain sub-epic waiting on outside work.
  const parent = plan.capture(
    { title: "Checkout", maturity: "shaped", plannedStart: "2026-12-01", plannedTarget: "2027-01-20", plan: { goal: "Pay in one page.", breakdown: [row("C1", "Page shell", "1d")], acceptance: ["A guest can pay"] } },
    "vp",
    PERSON,
  ).id;
  const card = plan.capture({ title: "Card form", parent, maturity: "shaped", plan: { goal: "Enter a card.", breakdown: [row("F1", "Card element", "1d"), row("F2", "Inline errors", "1d", ["F1"]), row("F3", "Save the card", "1d", ["F1"])], acceptance: ["A card is saved"] } }, "vp", PERSON).id;
  const receipts = plan.capture({ title: "Receipts", parent, maturity: "shaped", plan: { goal: "Send a receipt.", breakdown: [row("R1", "Receipt template", "1d"), row("R2", "Send on payment", "4h", ["R1"])], acceptance: ["A receipt arrives"] } }, "vp", PERSON).id;
  refs.receiptsId = receipts;
  plan.promote(parent, "vp", PERSON);
  plan.addQuestion(parent, "Keep the old checkout for a week?", "vp");
  plan.scaffold(card, plan.scaffoldPreview(card).fingerprint, "vp", PERSON);
  refs.parent = store.getIssue(parent).identifier;
  // An unscaffolded idea is addressed by its idea number.
  refs.receipts = store.getIssue(receipts).identifier;
  refs.card = store.getIssue(card).identifier;
  const tasks = store.listIssues({ parent: refs.card }) as Array<{ id: string; identifier: string; title: string }>;
  const task = (title: string) => tasks.find((candidate) => candidate.title === title)!;
  store.updateIssue(task("Card element").id, { status: "done" }, "claude");
  store.updateIssue(task("Inline errors").id, { status: "in_progress", assignee: "claude" }, "claude");
  store.updateIssue(task("Save the card").id, { status: "in_review" }, "codex");
  refs.inFlight = task("Inline errors").identifier;
  refs.review = task("Save the card").identifier;
  const fraud = store.createIssue({ title: "Fraud checks", kind: "epic", parent: refs.parent });
  refs.fraud = fraud.identifier;
  refs.waiting = store.createIssue({ title: "Block flagged charges", parent: fraud.identifier, blockedBy: [outside.identifier] }).identifier;

  // Before work: an idea an agent proposed shaped.
  const order = plan.capture({ title: "Order history", maturity: "exploring", plan: { goal: "Find an order.", breakdown: [row("H1", "Orders list", "1d")], acceptance: ["Search finds an order"] } }, "vp", PERSON).id;
  plan.update(order, { proposeShaped: { note: "Settled." } }, "claude");
  refs.order = order;
  // Dropped: a plain epic, cancelled.
  const legacy = store.createIssue({ title: "Legacy importer", kind: "epic" });
  store.updateIssue(legacy.id, { status: "cancelled" }, "vp");
  refs.legacy = legacy.identifier;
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

async function open(path: string): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${at(hub)}${path}${path.includes("?") ? "&" : "?"}token=${hub.token}`);
  await page.locator("[data-shell]").waitFor({ timeout: 10_000 });
  return { page, errors, close: () => context.close() };
}
const PAGE = "[data-record-page]";
const param = (p: Page, name: string) => new URL(p.url()).searchParams.get(name);
const tabLabels = (p: Page) => p.locator(`${PAGE} [data-record-tabs] [role="tab"]`).allTextContents();

describe.skipIf(Boolean(reason))("a feature page's tabs", () => {
  it("opens a started feature on an Overview of what needs the person, what moves, what waits and its sub-features", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=plan&issue=${refs.parent}&page=full`);
    const overview = page.locator(`${PAGE} [data-feature-overview="started"]`);
    await overview.waitFor();
    expect((await tabLabels(page)).map((label) => label.replace(/\d+$/, ""))).toEqual(["Overview", "Plan", "Work", "Map", "Timeline", "Activity", "Documents", "Files", "For agents"]);
    const needs = page.locator(`${PAGE} [data-overview-block="needs-you"]`);
    await expect.poll(() => needs.textContent()).toContain(refs.review);
    expect(await needs.textContent()).toContain("Keep the old checkout for a week?");
    expect(await page.locator(`${PAGE} [data-overview-block="in-flight"]`).textContent()).toContain(refs.inFlight);
    const waiting = page.locator(`${PAGE} [data-overview-waiting-on="${refs.outside}"]`);
    expect(await waiting.textContent()).toContain("Payments API");
    expect(await waiting.locator("[data-outside-feature]").count()).toBe(1);
    expect(await waiting.textContent()).toContain(`holds ${refs.waiting}`);
    const subs = page.locator(`${PAGE} [data-overview-sub-feature]`);
    expect(await subs.allTextContents()).toEqual([expect.stringContaining("Card form"), expect.stringContaining("Receipts"), expect.stringContaining("Fraud checks")]);
    // Planned-task counts come from the async scoped graph (`/api/graph?root=`) started when Overview mounts.
    await expect.poll(() => subs.nth(1).textContent()).toContain("Shaped · 2 planned tasks · 1.5d");
    // The band agrees with it: one review and one question.
    expect(await page.locator(`${PAGE} [data-band-cell="needs-you"] dd`).textContent()).toBe("2");
    expect(await page.locator(`${PAGE} [data-band-cell="waiting"] dd`).textContent()).toBe("1");
    expect(errors).toEqual([]);
    await close();
  });

  it("lists live work and the planned rows of an unscaffolded sub-feature in order, and its Scaffold opens that plan's preview", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=plan&issue=${refs.parent}&page=full&tab=work`);
    await page.locator(`${PAGE} [data-feature-work]`).waitFor();
    const sections = page.locator(`${PAGE} [data-work-section]`);
    await expect.poll(() => sections.count()).toBe(4);
    expect(await sections.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-work-section")))).toEqual(["own", refs.card, refs.receipts, refs.fraud]);
    // The feature's own planned row, and the sub-idea's two in order with what each comes after.
    await page.locator(`${PAGE} [data-work-section="own"] [data-planned-row]`).first().waitFor();
    const planned = page.locator(`${PAGE} [data-work-section="${refs.receipts}"] [data-planned-row]`);
    expect(await planned.allTextContents()).toEqual([expect.stringMatching(/R1.*Receipt template.*1d/), expect.stringMatching(/R2.*Send on payment.*after R1.*4h/)]);
    // Live tickets are the task row; finished ones fold under "1 done".
    const cardSection = page.locator(`${PAGE} [data-work-section="${refs.card}"]`);
    expect(await cardSection.locator(`[data-identifier="${refs.review}"]`).count()).toBeGreaterThan(0);
    expect(await cardSection.locator("[data-work-done-fold]").textContent()).toContain("1 done");
    // A scaffolded sub-feature with nothing planned has no Scaffold; the unscaffolded one does.
    expect(await cardSection.locator("[data-work-scaffold]").count()).toBe(0);
    await page.locator(`${PAGE} [data-work-section="${refs.receipts}"] [data-work-scaffold]`).click();
    await expect.poll(() => param(page, "issue")).toBe(refs.receipts);
    await expect.poll(() => param(page, "tab")).toBe("plan");
    await page.locator(`${PAGE} [data-plan-scaffold-confirm]`).waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it("maps live, planned and outside work, and draws the timeline over the estimate against actual", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=plan&issue=${refs.parent}&page=full&tab=map`);
    await page.locator(`${PAGE} [data-graph-scope="feature"]`).waitFor();
    await expect.poll(() => page.locator(`${PAGE} [data-planned]`).count()).toBeGreaterThanOrEqual(3);
    expect(await page.locator(`${PAGE} [data-outside]`).count()).toBe(1);
    await page.locator(`${PAGE} [data-record-tabs] [role="tab"]`, { hasText: "Timeline" }).click();
    const timeline = page.locator(`${PAGE} [data-feature-timeline]`);
    await timeline.waitFor();
    const feature = page.locator(`${PAGE} [data-timeline-level="feature"]`);
    expect(await feature.locator("[data-timeline-planned]").count()).toBe(1);
    expect(await feature.locator("[data-timeline-actual]").count()).toBe(1);
    expect(await feature.getAttribute("aria-label")).toContain("planned Dec 1 to Jan 20");
    expect(await page.locator(`${PAGE} [data-timeline-row]`).count()).toBeGreaterThan(5);
    // The estimate against actual the drawer's Time tab holds is under it.
    expect(await timeline.textContent()).toContain("Estimate and actual");
    expect(errors).toEqual([]);
    await close();
  });

  it("says Mark shaped for an agent's proposal and Restore for a dropped feature, on the page only", async () => {
    setUnified(true);
    const { page, errors, close } = await open(`/?ws=acme&view=plan&issue=${refs.order}&page=full`);
    await page.locator(`${PAGE} [data-feature-overview="before-work"]`).waitFor();
    expect(await page.locator(`${PAGE} [data-plan-primary]`).textContent()).toBe("Mark shaped");
    const proposal = page.locator(`${PAGE} [data-overview-proposal]`);
    expect(await proposal.textContent()).toContain("claude proposed marking this shaped");
    expect(await proposal.locator("button").allTextContents()).toEqual(["Mark shaped", "Dismiss"]);
    await page.goto(`${at(hub)}/?ws=acme&view=plan&issue=${refs.legacy}&page=full&token=${hub.token}`);
    await page.locator(`${PAGE} [data-feature-overview="dropped"]`).waitFor();
    expect(await page.locator(`${PAGE} [data-primary="reopen"]`).textContent()).toBe("Restore");
    // The drawer keeps its words.
    await page.goto(`${at(hub)}/?ws=acme&view=plan&issue=${refs.order}&token=${hub.token}`);
    const drawer = page.locator("[data-detail-overlay]");
    await drawer.waitFor();
    await expect.poll(() => drawer.locator("[data-plan-primary]").first().textContent()).toBe("Accept shaped");
    expect(errors).toEqual([]);
    await close();
  });

  it("with the experiment off, an idea's Scaffold in the drawer opens the preview on Plan, as it always did", async () => {
    setUnified(false);
    const { page, errors, close } = await open(`/?ws=acme&view=plan&issue=${refs.receipts}`);
    const drawer = page.locator("[data-detail-overlay]");
    await drawer.waitFor();
    expect(await page.locator(PAGE).count()).toBe(0);
    await drawer.locator('[role="tab"]', { hasText: "Documents" }).click();
    await expect.poll(() => drawer.locator('[role="tab"][aria-selected="true"]').textContent()).toContain("Documents");
    const primary = drawer.locator("[data-plan-primary]").first();
    expect(await primary.textContent()).toBe("Scaffold epic and tasks…");
    await primary.click();
    await expect.poll(() => drawer.locator('[role="tab"][aria-selected="true"]').textContent()).toBe("Plan");
    await expect.poll(() => drawer.locator("[data-plan-scaffold-confirm]").count()).toBe(1);
    // Asked once: leaving Plan and coming back does not open it again.
    await drawer.locator("[data-plan-scaffold-preview]").click();
    await drawer.locator('[role="tab"]', { hasText: "Documents" }).click();
    await drawer.locator('[role="tab"]', { hasText: "Plan" }).click();
    await drawer.locator("[data-plan-scaffold-preview]").waitFor();
    expect(await drawer.locator("[data-plan-scaffold-confirm]").count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("with the experiment off, the feature's drawer groups links under Connections", async () => {
    setUnified(false);
    const { page, errors, close } = await open(`/?ws=acme&view=tasks&issue=${refs.parent}&page=full&tab=work`);
    const drawer = page.locator("[data-detail-overlay]");
    await drawer.waitFor();
    expect(await page.locator(PAGE).count()).toBe(0);
    const labels = await drawer.locator('[role="tab"]').allTextContents();
    expect(labels.map((label) => label.replace(/\d+$/, ""))).toEqual(["Overview", "Plan", "Activity", "Documents", "Files", "Connections", "Time", "For agents"]);
    expect(errors).toEqual([]);
    await close();
  });
});
