/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE FLOWS PAGE in a real browser against the real server and the built app: whose flows it shows on All
 * workspaces and what that leaves in the address, a workspace nobody made a flow in, opening a stage and a
 * ticket, the way a ticket took, where the focus goes, a person's decision and the mark it takes off the
 * rail, the round cap, a ticket on an older version, the size the diagram is drawn at, and the page on a
 * phone.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same rule
 * as ui-unified-nav.test.ts; in CI it must run). The server is in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { updateConfig } from "../src/config/file.js";
import { readFlows, writeFlows } from "../src/core/flow-actions.js";
import { recordReview } from "../src/core/flow-evidence-store.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { Flow } from "../src/core/flows/model.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { label, oneLine, path, withStage } from "./flow-fixtures.js";

const reason = browserSkipReason("ui-flows-page");
const SAM = { actor: "sam", person: { via: "cli" } };
let home: string;
let ui: UiHandle;
let browser: Browser;
const refs: Record<string, string> = {};

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-flows-page-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  updateConfig(home, { humanName: "Sam" });
  // Listed first, with nothing in it: the page must not open here while a ticket waits elsewhere.
  initWorkspace({ global: true, slug: "harbor" }).store.db.close();
  const { store } = initWorkspace({ global: true, slug: "orchard" });
  for (const [name, scope] of [["Bug fix", "kind:bug"], ["Build and review", "workspace"]]) publish(store, { ...oneLine, name: name! }, { scope });
  claim(store, "Being built");
  claim(store, "A bug", "bug");
  for (const title of ["Approve me", "Send me back"]) await toApproval(store, claim(store, title));
  store.db.close();
  await seedWillow();
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

function publish(store: WorkspaceStore, flow: Flow, { id, scope }: { id?: string; scope?: string }): string {
  const at = id ?? (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } }).flow.id;
  const revision = () => (readFlows(store, { action: "show", flow: at }) as { revision: string }).revision;
  writeFlows(store, { action: "draft", flow: at, stored: serializeFlow(flow), baseRevision: revision() }, SAM);
  writeFlows(store, { action: "publish", flow: at, note: "First", baseRevision: revision(), ...(scope ? { scope } : {}) }, SAM);
  return at;
}
function claim(store: WorkspaceStore, title: string, kind = "task"): string {
  const { id, identifier } = store.createIssue({ title, kind });
  refs[title] = identifier;
  store.checkoutIssue(id, "claude");
  writeCheckpoint(store, id, { done: "d", next: "n", filesTouched: "f" }, "claude");
  return id;
}
async function toReview(store: WorkspaceStore, id: string): Promise<void> {
  for (const outcome of ["done", "pass"]) await recordOutcome(store, id, { outcome }, { actor: "claude" });
}
async function toApproval(store: WorkspaceStore, id: string): Promise<void> {
  await toReview(store, id);
  recordReview(store, id, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "codex");
  await recordOutcome(store, id, { outcome: "pass" }, { actor: "claude" });
}

/** One round only, tickets that ran out of it, a version since without the checks, and a flow another device has not sent the text of. */
async function seedWillow(): Promise<void> {
  const { store } = initWorkspace({ global: true, slug: "willow" });
  const once = withStage("review", { outcomes: [path("pass", "approval"), path("changes", "build")] }, { ...oneLine, name: "One round", fields: { ...oneLine.fields, roundCap: 1 } });
  const flow = publish(store, once, { scope: "workspace" });
  claim(store, "On the first");
  await toApproval(store, claim(store, "Last round"));
  const stopped = claim(store, "Out of rounds");
  await toReview(store, stopped);
  recordReview(store, stopped, { verdict: "changes", reviewer: "Reviewer", findings: 0 }, "codex");
  await recordOutcome(store, stopped, { outcome: "changes" }, { actor: "claude" });
  store.updateIssue(claim(store, "No key"), { status: "blocked", unblockOwner: "vendor", unblockAction: "Send the key" }, "claude");
  const shipped = claim(store, "Shipped");
  await toApproval(store, shipped);
  await recordOutcome(store, shipped, { outcome: "pass" }, SAM);
  publish(store, { ...withStage("build", { outcomes: [path("pass", "review", { name: "done" })] }, once), stages: withStage("build", { outcomes: [path("pass", "review", { name: "done" })] }, once).stages.filter(({ id }) => id !== "checks") }, { id: flow });
  refs.far = publish(store, { ...oneLine, name: "Far away" }, { scope: "kind:chore" });
  claim(store, "Sent ahead", "chore");
  store.db.prepare("DELETE FROM flow_versions WHERE flow_id = ?").run(refs.far);
  store.db.close();
}

const DESK: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

async function open(query: string, options: BrowserContextOptions = DESK) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?${query}&token=${ui.token}`);
  await page.locator("[data-flows-page]").waitFor({ timeout: 10_000 });
  return { page, errors, close: () => context.close() };
}
/** `expect.poll`, with the time a loaded machine takes. */
const soon = <T>(read: () => T | Promise<T>) => expect.poll(read, { timeout: 10_000 });
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
/** How large the diagram is drawn. */
const zoom = (page: Page) => page.locator(".react-flow__viewport").evaluate((view) => new DOMMatrix(getComputedStyle(view).transform).a);
const panel = (page: Page) => page.locator("[data-flow-panel]");
/** What has the focus: a panel's title, a ticket's token or its row, by the name it carries. */
const focused = (page: Page) => page.evaluate(() => {
  const { panelTitle, flowToken, flowRow } = (document.activeElement as HTMLElement).dataset;
  return panelTitle !== undefined ? `title ${panelTitle}` : flowToken !== undefined ? `token ${flowToken}` : flowRow !== undefined ? `row ${flowRow}` : document.activeElement!.tagName;
});
const lit = (page: Page) => page.locator('[data-flow-way][data-strength="lit"]').evaluateAll((ways) => ways.map((each) => each.getAttribute("data-flow-way")).sort());

describe.skipIf(Boolean(reason))("the Flows page", () => {
  it("shows one workspace on All workspaces, chosen for the page alone", async () => {
    const { page, errors, close } = await open("view=flows");
    // The one with tickets that wait on a person, not the first on the list.
    await page.locator('[data-flows-workspace="orchard"]').waitFor();
    await soon(() => param(page, "workspace")).toBe("orchard");
    expect(param(page, "ws")).toBeNull();
    expect(await page.locator('[data-nav-item="view:flows"] [data-flows-waiting]').getAttribute("data-flows-waiting")).toBe("4");

    await page.locator("[data-flows-workspace]").click();
    await page.locator('[data-flows-workspace-option="harbor"]').click();
    await soon(() => param(page, "workspace")).toBe("harbor");
    expect(param(page, "ws")).toBeNull();
    expect(await page.locator('[data-workspace-switcher="head"]').innerText()).toContain("All workspaces");
    // Nobody has made a flow there: Staple's own, drawn and protected, with nothing on it.
    await page.locator('[data-flow-picker="staple-default"]').waitFor();
    expect(await page.locator('[data-empty-state="empty"]').innerText()).toContain("No tickets on Staple default");
    expect(await page.locator("[data-flow-stage]").count()).toBe(2);
    expect(await page.locator("[data-flow-chip]").count()).toBe(0);
    await page.locator('[data-flow-stage="work"]').click();
    expect(await panel(page).innerText()).toContain("Duplicate to edit");

    await page.locator('[data-nav-item="view:analytics"]').click();
    await soon(() => param(page, "view")).toBe("analytics");
    for (const name of ["workspace", "flow", "stage"]) expect(param(page, name), name).toBeNull();
    // It comes back to the workspace it was on, with nothing open.
    await page.locator('[data-nav-item="view:flows"]').click();
    await page.locator('[data-flows-workspace="harbor"]').waitFor();
    expect(await panel(page).count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("draws the flow at its own size, opens what is pressed beside it, and lights the way a ticket took", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows");
    await page.locator("[data-flow-token]").first().waitFor();
    await soon(() => zoom(page)).toBe(1);
    expect(await page.locator("[data-flow-chip]").allInnerTexts()).toEqual(["Needs you\n2", "Working\n1"]);
    expect(await page.locator("tbody[data-flow-group]").evaluateAll((groups) => groups.map((group) => group.getAttribute("data-flow-group")))).toEqual(["needs_you", "working"]);

    await page.locator(`[data-flow-token="${refs["Approve me"]}"]`).click();
    await panel(page).getByText("Approve me").waitFor();
    await soon(() => param(page, "ticket")).toBe(refs["Approve me"]);
    await soon(() => page.locator('[data-flow-way][data-strength="lit"]').evaluateAll((ways) => ways.map((each) => each.getAttribute("data-flow-way")).sort()))
      .toEqual(["build>checks:forward", "checks>review:forward", "review>approval:forward", "start>build:forward"]);
    // Every arrow that is drawn has its own head in the page.
    expect(await page.evaluate(() => [...document.querySelectorAll("[data-flow-way] path[marker-end]")].every((path) => document.querySelectorAll(path.getAttribute("marker-end")!.slice(4, -1)).length === 1))).toBe(true);
    // The address names the flow with the ticket, so the link opens the same page tomorrow.
    expect(await page.locator("[data-flows-page]").getAttribute("data-flows-page")).toBe(param(page, "flow"));
    // Beside the panel it still fits, smaller.
    await soon(() => zoom(page)).toBeLessThan(1);
    expect(await panel(page).evaluate((each) => each.getBoundingClientRect().width)).toBe(384);

    await page.keyboard.press("Escape");
    await soon(() => panel(page).count()).toBe(0);
    await soon(() => zoom(page)).toBe(1);
    // The arrows walk the stages, and Enter opens the one they are on.
    await page.locator('[data-flow-stage="build"]').focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await soon(() => param(page, "stage")).toBe("checks");
    expect(await panel(page).innerText()).toContain("Check · stage 2 of 4 · 0 tickets here");
    // The panel's title has the focus, and what opened it takes it back.
    expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-panel-title"))).toBe(true);
    await page.keyboard.press("Escape");
    await soon(() => panel(page).count()).toBe(0);
    await soon(() => page.evaluate(() => (document.activeElement as HTMLElement).dataset.flowStage)).toBe("checks");

    await page.locator('[data-flow-chip="working"]').click();
    expect(await page.locator("[data-flow-row]").count()).toBe(1);
    expect(await page.locator("[data-flow-token][data-dim]").count()).toBe(2);
    expect(errors).toEqual([]);
    await close();
  });

  it("gives the focus to the title of a ticket once it is read, and back to what opened it", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows");
    const ref = refs["Being built"]!;
    for (const [name, where] of [["token", `[data-flow-token="${ref}"]`], ["row", `[data-flow-row="${ref}"]`]]) {
      // The trail takes its time: the panel is open before there is a title to go to.
      await page.route("**/api/flow/trail?**", async (route) => {
        await new Promise((done) => setTimeout(done, 250));
        await route.continue();
      });
      await page.locator(where!).click();
      await panel(page).waitFor();
      await soon(() => focused(page)).toBe(`title ${ref}`);
      await page.unroute("**/api/flow/trail?**");
      await page.keyboard.press("Escape");
      await soon(() => panel(page).count()).toBe(0);
      await soon(() => focused(page)).toBe(`${name} ${ref}`);
    }
    expect(errors).toEqual([]);
    await close();
  });

  it("lights the way of a ticket under the pointer, or with the focus, and puts it out again", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows");
    const token = page.locator(`[data-flow-token="${refs["Approve me"]}"]`);
    await token.waitFor();
    expect(await lit(page)).toEqual([]);
    await token.hover();
    const way = ["build>checks:forward", "checks>review:forward", "review>approval:forward", "start>build:forward"];
    await soon(() => lit(page)).toEqual(way);
    expect(param(page, "ticket")).toBeNull();
    await page.mouse.move(2, 2);
    await soon(() => lit(page)).toEqual([]);
    // The stage before it in the tab order, and on to its tickets.
    await page.locator('[data-flow-stage="approval"]').focus();
    await page.keyboard.press("Tab");
    await soon(() => lit(page)).toEqual(way);
    await page.locator('[data-flow-stage="build"]').focus();
    await soon(() => lit(page)).toEqual([]);
    expect(errors).toEqual([]);
    await close();
  });

  it("expands the flow to the bottom of the page and restores the ticket list in place", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows");
    const diagram = page.locator("[data-flow-diagram]");
    const list = page.locator("[data-flow-list]");
    const height = () => diagram.evaluate((element) => element.clientHeight);
    await page.locator('[data-flow-chip="working"]').click();
    await page.locator('tbody[data-flow-group="working"] button').click();
    const initial = await height();
    const expand = page.getByRole("button", { name: "Expand flow graph" });
    expect(await expand.isVisible()).toBe(true);
    await expand.click();
    await soon(height).toBeGreaterThan(initial);
    expect(await list.isVisible()).toBe(false);
    expect(await diagram.evaluate((element) => element.getBoundingClientRect().bottom))
      .toBe(await page.locator("[data-flows-page]").evaluate((element) => element.getBoundingClientRect().bottom));

    await page.locator('[data-flow-stage="build"]').click();
    await panel(page).waitFor();
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "hidden" });
    expect(await list.isVisible()).toBe(false);
    await page.keyboard.press("Escape");
    await list.waitFor();
    expect(await height()).toBe(initial);
    expect(await page.locator('[data-flow-chip="working"]').getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator('tbody[data-flow-group="working"] button').getAttribute("aria-expanded")).toBe("false");

    await page.keyboard.press("f");
    await diagram.locator(".react-flow__pane").hover({ position: { x: 50, y: 50 } });
    await page.mouse.wheel(0, -180);
    await soon(() => zoom(page)).toBeGreaterThan(1);
    const center = () => diagram.locator(".react-flow__viewport").evaluate((view) => {
      const { a, f } = new DOMMatrix(getComputedStyle(view).transform);
      return (view.closest(".react-flow")!.clientHeight / 2 - f) / a;
    });
    const before = await center();
    await page.getByRole("button", { name: "Restore flow graph" }).click();
    await list.waitFor();
    await soon(center).toBeCloseTo(before, 0);
    expect(errors).toEqual([]);
    await close();
  });

  it("keeps graph controls and the inspector in full screen, then returns to the expanded body", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows");
    await page.locator("[data-flow-stage]").first().waitFor();
    const bar = page.getByRole("toolbar", { name: "Graph controls" });
    expect(await bar.isVisible()).toBe(true);
    expect(await bar.locator("[data-graph-counts]").innerText()).toMatch(/^4 stages · \d+ links$/);
    await page.getByRole("button", { name: "Expand flow graph" }).click();
    await bar.getByRole("button", { name: "Full screen" }).click();
    const full = page.locator('[data-graph-fullscreen="on"]');
    await full.waitFor();
    expect(await full.boundingBox()).toMatchObject({ x: 0, y: 0, ...DESK.viewport });
    await full.locator(".staple-flow-label").first().waitFor();
    await full.locator("[data-graph-view]").click();
    await page.getByRole("button", { name: "Outcome labels" }).click();
    expect(await full.locator(".staple-flow-label:visible").count()).toBe(0);
    await page.getByRole("button", { name: "Tickets", exact: true }).click();
    await page.keyboard.press("Escape");
    await soon(() => full.locator("[data-flow-token]").count()).toBe(0);
    await full.locator("[data-graph-more]").click();
    await page.getByRole("button", { name: "Minimap" }).click();
    await full.locator(".react-flow__minimap").waitFor();
    const canvas = full.getByTestId("graph-canvas");
    await canvas.press("m");
    await full.locator(".react-flow__minimap").waitFor({ state: "hidden" });
    await canvas.press("?");
    await full.locator("[data-graph-key]").waitFor();
    await canvas.press("?");
    await full.locator("[data-graph-key]").waitFor({ state: "hidden" });
    await full.locator('[data-flow-stage="build"]').click();
    await full.locator("[data-flow-panel]").waitFor();
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "hidden" });
    await full.getByRole("button", { name: "Exit full screen" }).click();
    await full.waitFor({ state: "hidden" });
    expect(await page.locator("[data-flow-list]").isVisible()).toBe(false);
    await page.keyboard.press("Escape");
    await page.locator("[data-flow-list]").waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it("keeps full-screen shortcuts after clicking plain text in the inspector and toolbar", async () => {
    const { page, close } = await open("ws=orchard&view=flows");
    const full = page.locator('[data-graph-fullscreen="on"]');
    await page.locator("[data-graph-fullscreen-toggle]").click();
    await full.locator('[data-flow-stage="build"]').click();
    await panel(page).getByText(/stage 1 of 4/).click();
    await page.keyboard.press("Escape");
    await soon(() => panel(page).count()).toBe(0);
    await full.locator("[data-graph-counts]").click();
    await page.keyboard.press("f");
    await soon(() => full.count()).toBe(0);
    await close();
  });

  it("keeps the address in sync with stages opened and closed in full screen", async () => {
    const { page, close } = await open("ws=orchard&view=flows");
    const toggle = page.locator("[data-graph-fullscreen-toggle]");
    const noOverlay = () => soon(() => page.evaluate(() => history.state?.stapleOverlay?.length ?? 0)).toBe(0);
    await toggle.click();
    await page.locator('[data-flow-stage="build"]').click();
    await soon(() => param(page, "stage")).toBe("build");
    await toggle.click();
    await noOverlay();
    await soon(() => param(page, "stage")).toBe("build");
    await page.reload();
    await panel(page).locator('[data-stage-view="build"]').waitFor();
    await toggle.click();
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await noOverlay();
    await soon(() => param(page, "stage")).toBeNull();
    await close();
  });

  it("keeps Exit and zoom clear of the inspector on a tablet in full screen", async () => {
    const { page, close } = await open("ws=orchard&view=flows", { viewport: { width: 768, height: 880 } });
    await page.locator("[data-graph-fullscreen-toggle]").waitFor();
    await page.keyboard.press("Shift+f");
    const full = page.locator('[data-graph-fullscreen="on"]');
    await full.locator('[data-flow-stage="approval"]').click();
    await panel(page).waitFor();
    const left = (await panel(page).boundingBox())!.x;
    for (const selector of ["[data-graph-fullscreen-toggle]", "[data-graph-zoom]"]) {
      const box = (await full.locator(selector).boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(left);
    }
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await full.waitFor({ state: "hidden" });
    await page.locator("[data-flow-list]").waitFor();
    await close();
  });

  it("puts phone lenses beside the flow picker and keeps the key and zoom in opposite corners in full screen", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows", PHONE);
    const header = page.locator("[data-phone-header-slot]");
    await page.locator("[data-strip-stage]").first().waitFor();
    const graph = header.getByRole("tab", { name: "Graph" });
    expect(await graph.isVisible()).toBe(true);
    const picker = await header.locator("[data-flow-picker]").boundingBox();
    expect(Math.abs((await graph.boundingBox())!.y - picker!.y)).toBeLessThan(5);
    await graph.tap();
    await page.getByRole("button", { name: "Full screen" }).tap();
    const full = page.locator('[data-graph-fullscreen="on"]');
    await full.waitFor();
    expect(await full.boundingBox()).toMatchObject({ x: 0, y: 0, ...PHONE.viewport });
    const key = full.locator("[data-graph-key-toggle]");
    const bar = full.locator("[data-graph-zoom]");
    expect((await key.boundingBox())!.x).toBeLessThan(20);
    expect((await bar.boundingBox())!.x).toBeGreaterThan(190);
    expect(Math.abs((await key.boundingBox())!.y - (await bar.boundingBox())!.y)).toBeLessThan(2);
    await full.locator("[data-graph-more]").tap();
    const menu = page.locator('[data-graph-menu="more"]');
    await menu.waitFor();
    expect(await menu.innerText()).not.toContain("Minimap");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await key.tap();
    expect(await full.locator("[data-graph-key]").innerText()).toContain("forward");
    await full.getByRole("button", { name: "Hide key" }).tap();
    await full.locator('[data-flow-stage="approval"]').tap();
    const sheet = page.locator('[data-sheet="flow-details"]');
    await sheet.locator('[data-stage-view="approval"]').waitFor();
    await page.goBack();
    await sheet.waitFor({ state: "hidden" });
    expect(await full.isVisible()).toBe(true);
    await page.goBack();
    await full.waitFor({ state: "hidden" });
    expect(await graph.getAttribute("aria-selected")).toBe("true");
    expect(errors).toEqual([]);
    await close();
  });

  it("fits another flow anew, however the last one was moved", async () => {
    const { page, close } = await open("ws=orchard&view=flows");
    await soon(() => zoom(page)).toBe(1);
    // Each press eases the drawing from where it is, so one is let finish before the next.
    for (const below of [0.9, 0.75]) {
      await page.getByRole("button", { name: "Zoom out" }).click();
      await soon(() => zoom(page)).toBeLessThan(below);
    }
    await page.locator("[data-flow-picker]").click();
    await page.getByRole("menuitem", { name: /Bug fix/ }).click();
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("Bug fix");
    await soon(() => zoom(page)).toBe(1);
    await close();
  });

  it("shows the current zoom and fits the flow from the keyboard and the zoom bar", async () => {
    const { page, close } = await open("ws=orchard&view=flows");
    const bar = page.getByRole("group", { name: "Zoom" });
    await soon(() => zoom(page)).toBe(1);
    expect(await bar.innerText()).toContain("100%");
    await bar.getByRole("button", { name: "Zoom in" }).click();
    await soon(() => bar.innerText()).toContain("120%");
    await page.keyboard.press("1");
    await soon(() => zoom(page)).toBe(1);
    await page.keyboard.press("-");
    await soon(() => bar.innerText()).toContain("83%");
    await bar.getByRole("button", { name: "Fit" }).click();
    await soon(() => zoom(page)).toBe(1);
    await close();
  });

  it("leaves what was open with the workspace it is in", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows");
    await page.locator(`[data-flow-row="${refs["Being built"]}"]`).click();
    await panel(page).waitFor();
    await soon(() => param(page, "ticket")).not.toBeNull();
    const left = param(page, "flow");
    await page.locator('[data-workspace-switcher="head"]').click();
    await page.locator('[data-workspace-option="willow"]').click();
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("One round");
    await soon(() => param(page, "ws")).toBe("willow");
    expect(await panel(page).count()).toBe(0);
    for (const name of ["ticket", "stage"]) expect(param(page, name), name).toBeNull();
    expect(param(page, "flow")).not.toBe(left);
    expect(errors).toEqual([]);
    await close();
  });

  it("lists the tickets of a flow whose text has not come from the other device, and opens one", async () => {
    const { page, errors, close } = await open(`ws=willow&view=flows&ticket=${refs["Sent ahead"]}`);
    await soon(() => page.locator("[data-flow-undrawn]").innerText()).toContain("has not synced to this computer yet");
    expect(await page.locator("body").innerText()).not.toContain("A newer Staple");
    await soon(() => page.locator(`[data-flow-row="${refs["Sent ahead"]}"]`).count()).toBe(1);
    await soon(() => panel(page).innerText()).toContain("Sent ahead");
    expect(param(page, "flow") ?? refs.far).toBe(refs.far);
    expect(errors).toEqual([]);
    await close();
  });

  it("lists a blocked ticket apart from those anyone can take, and opens no stage where a ticket ended", async () => {
    const { page, errors, close } = await open("ws=willow&view=flows");
    const blocked = page.locator('tbody[data-flow-group="blocked"]');
    await soon(() => blocked.innerText()).toContain("Blocked on vendor");
    await page.locator(`[data-flow-row="${refs["No key"]}"]`).click();
    await soon(() => panel(page).innerText()).toContain("Send the key");
    // Its own stage is a way up, and the end a finished one is at is only named.
    const crumb = (name: string) => panel(page).getByRole("navigation").getByRole("button", { name });
    expect(await crumb("Build").count()).toBe(1);
    await page.locator('tbody[data-flow-group="finished"] button').click();
    await page.locator(`[data-flow-row="${refs.Shipped}"]`).click();
    await soon(() => panel(page).getByRole("navigation").innerText()).toContain("Finished");
    expect(await crumb("Finished").count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("allows a ticket the round cap blocked one more, and keeps the focus in the panel", async () => {
    const { page, errors, close } = await open("ws=willow&view=flows");
    const ref = refs["Out of rounds"]!;
    await page.locator(`[data-flow-row="${ref}"]`).click();
    await page.getByRole("button", { name: "Allow one more round" }).click();
    await page.locator('tbody[data-flow-group="waiting"]').waitFor();
    await soon(() => panel(page).innerText()).toContain("allowed one more round");
    await soon(() => focused(page)).toBe(`title ${ref}`);
    expect(errors).toEqual([]);
    await close();
  });

  it("opens a link to a ticket on the flow the ticket is on", async () => {
    const { page, close } = await open(`ws=orchard&view=flows&ticket=${refs["A bug"]}`);
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("Bug fix");
    expect(await panel(page).innerText()).toContain("A bug");
    // Leaving by the menu forgets what was open; Back returns to it.
    await page.locator('[data-nav-item="view:queue"]').click();
    await soon(() => param(page, "view")).toBe("queue");
    await page.goBack();
    await soon(() => panel(page).innerText()).toContain("A bug");
    expect(param(page, "ticket")).toBe(refs["A bug"]);
    await close();
  });

  it("records what a person decides, and takes it off the rail's mark", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows");
    const mark = page.locator('[data-nav-item="view:flows"] [data-flows-waiting]');
    const row = (title: string) => page.locator(`[data-flow-row="${refs[title]}"]`);
    await row("Send me back").click();
    const send = page.getByRole("button", { name: "Send back to Build…" });
    await send.click();
    // Nothing goes back without a word of why.
    expect(await page.getByRole("button", { name: "Send back", exact: true }).isDisabled()).toBe(true);
    await page.getByLabel("What needs to change").fill("Round the totals");
    await page.getByRole("button", { name: "Send back", exact: true }).click();
    await page.locator('tbody[data-flow-group="waiting"]').waitFor();
    await soon(() => panel(page).innerText()).toContain("Round the totals");
    // What was pressed is gone with the decision.
    await soon(() => focused(page)).toBe(`title ${refs["Send me back"]}`);
    await soon(() => mark.getAttribute("data-flows-waiting")).toBe("1");

    await row("Approve me").click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.locator('tbody[data-flow-group="finished"]').waitFor();
    await soon(() => mark.count()).toBe(0);
    await soon(() => page.locator("[data-flow-decision]").count()).toBe(0);
    await soon(() => focused(page)).toBe(`title ${refs["Approve me"]}`);
    // Finished work is folded, and off the diagram.
    expect(await row("Approve me").count()).toBe(0);
    expect(await page.locator(`[data-flow-token="${refs["Approve me"]}"]`).count()).toBe(0);
    // The row that opened it is folded away with it, so the focus goes to one that is there.
    await page.keyboard.press("Escape");
    await soon(() => panel(page).count()).toBe(0);
    await soon(() => focused(page)).toMatch(/^row /);
    expect(errors).toEqual([]);
    await close();
  });

  it("sends a ticket back past the round cap on a phone, with a field that does not zoom", async () => {
    const { page, errors, close } = await open("ws=willow&view=flows", PHONE);
    await page.locator(`[data-flow-row="${refs["Last round"]}"]`).tap();
    const sheet = page.locator('[data-sheet="flow-details"]');
    await sheet.getByText("Sending it back allows one more.").waitFor();
    await sheet.getByRole("button", { name: "Send back to Build…" }).tap();
    const note = sheet.getByLabel("What needs to change");
    expect(await note.evaluate((field) => getComputedStyle(field).fontSize)).toBe("16px");
    await note.fill("Name the columns");
    await sheet.getByRole("button", { name: "Send back", exact: true }).tap();
    await soon(() => sheet.innerText()).toMatch(/Round 2\s*of 2/i);
    expect(await sheet.innerText()).toContain("Name the columns");
    expect(await sheet.getByRole("alert").count()).toBe(0);
    await soon(() => focused(page)).toBe(`title ${refs["Last round"]}`);
    expect(errors).toEqual([]);
    await close();
  });

  it("draws a ticket on a phone along the version it is on, until a person moves it to the published one", async () => {
    const { page, errors, close } = await open("ws=willow&view=flows", PHONE);
    await soon(() => page.locator("[data-strip-stage]").evaluateAll((stages) => stages.map((each) => each.getAttribute("data-strip-stage")))).toEqual(["build", "review", "approval"]);
    await page.locator(`[data-flow-row="${refs["On the first"]}"]`).tap();
    const sheet = page.locator('[data-sheet="flow-details"]');
    const stages = () => sheet.locator(".staple-stepper-kind").count();
    await soon(stages).toBe(4);
    expect(await sheet.locator(".staple-stepper").innerText()).toContain("Checks");
    await sheet.getByRole("button", { name: "Move to v2" }).tap();
    await sheet.getByRole("button", { name: "Move", exact: true }).tap();
    await soon(stages).toBe(3);
    await soon(() => sheet.innerText()).toMatch(/moved it to v2/);
    await soon(() => focused(page)).toBe(`title ${refs["On the first"]}`);
    expect(errors).toEqual([]);
    await close();
  });

  it("is a strip of stages over the list on a phone, with the ticket in a sheet that Back closes", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows", PHONE);
    await page.locator("[data-strip-stage]").first().waitFor();
    expect(await page.locator("[data-flow-diagram]").count()).toBe(0);
    expect(await page.locator("[data-strip-stage]").allInnerTexts()).toEqual(["Build\n2", "Checks", "Review", "Approval"].map((words) => expect.stringContaining(words.split("\n")[0]!)));
    await page.locator(`[data-flow-row="${refs["Being built"]}"]`).tap();
    const sheet = page.locator('[data-sheet="flow-details"]');
    await sheet.getByText("What claude is told now").waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.goBack();
    await soon(() => sheet.count()).toBe(0);
    expect(param(page, "view")).toBe("flows");

    // A field a finger lands on does not zoom the page.
    await page.locator("[data-flow-menu]").tap();
    await page.getByRole("menuitem", { name: "Duplicate" }).tap();
    const name = page.locator("[data-new-flow-dialog] input");
    expect(await name.evaluate((input) => getComputedStyle(input).fontSize)).toBe("16px");
    await name.fill("Docs and chores");
    await page.getByRole("button", { name: "Create draft" }).tap();
    // The copy opens to be edited, and is a flow like the others once that is left.
    await page.locator("[data-flow-outline]").waitFor();
    await page.getByRole("button", { name: "Stop editing" }).tap();
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("Docs and chores");
    expect(await page.locator("[data-empty-state]").innerText()).toContain("This flow is a draft");
    expect(errors).toEqual([]);
    await close();
  });

  it("switches between list and graph on a phone, opening stages and their tickets in the same sheet", async () => {
    const { page, errors, close } = await open("ws=orchard&view=flows", PHONE);
    const views = page.getByRole("tablist", { name: "Flows views" });
    const sheet = page.locator('[data-sheet="flow-details"]');
    const working = page.locator('[data-flow-list] button[data-state="working"]');
    await working.tap();
    await page.locator('[data-strip-stage="build"]').tap();
    expect(await views.getByRole("tab", { name: "List", selected: true }).count()).toBe(1);
    await views.getByRole("tab", { name: "Graph" }).tap();
    expect(await page.locator("[data-flow-list]").isVisible()).toBe(false);
    await page.locator('[data-flow-stage="build"]').tap();
    await sheet.locator('[data-stage-view="build"]').waitFor();
    await soon(() => param(page, "stage")).toBe("build");
    await sheet.getByText("Being built").tap();
    await sheet.getByText("What claude is told now").waitFor();
    await soon(() => param(page, "ticket")).toBe(refs["Being built"]);
    await page.goBack();
    await soon(() => sheet.count()).toBe(0);
    expect(await views.getByRole("tab", { name: "Graph", selected: true }).count()).toBe(1);
    await page.locator(`[data-flow-token="${refs["Being built"]}"]`).tap();
    await sheet.getByText("What claude is told now").waitFor();
    await soon(() => param(page, "ticket")).toBe(refs["Being built"]);
    await page.goBack();
    await soon(() => sheet.count()).toBe(0);
    const initial = await zoom(page);
    await page.getByRole("button", { name: "Fit", exact: true }).tap();
    await soon(() => zoom(page)).toBeLessThan(initial);
    const fitted = await zoom(page);
    expect(await page.locator("[data-flow-diagram]").evaluate((graph) => {
      const box = graph.getBoundingClientRect();
      return [...graph.querySelectorAll(".react-flow__node")].every((node) => {
        const { top, left, right, bottom } = node.getBoundingClientRect();
        return top >= box.top && left >= box.left && right <= box.right && bottom <= box.bottom;
      });
    })).toBe(true);
    await page.getByRole("button", { name: "Zoom in" }).tap();
    await soon(() => zoom(page)).toBeGreaterThan(fitted);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await views.getByRole("tab", { name: "List" }).tap();
    await working.waitFor();
    expect(await working.getAttribute("aria-expanded")).toBe("false");
    expect(await page.locator('[data-strip-stage="build"]').getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator("[data-flow-diagram]").count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("sets a condition that wraps under its own first words, on a phone", async () => {
    const { store } = initWorkspace({ global: true, slug: "quarry" });
    publish(store, withStage("build", { outcomes: [path("pass", "review", { name: "done", when: [label("needs-a-second-security-review")] }), path("pass", "checks", { name: "done" })] }, oneLine), { scope: "workspace" });
    claim(store, "Told in full");
    store.db.close();
    const { page, errors, close } = await open("ws=quarry&view=flows", PHONE);
    await page.locator(`[data-flow-row="${refs["Told in full"]}"]`).tap();
    const sheet = page.locator('[data-sheet="flow-details"]');
    await sheet.getByRole("button", { name: "What claude is told now" }).tap();
    /** Where each line it is drawn on starts, from its first word on. */
    const starts = (words: string) => sheet.locator("pre span", { hasText: words }).evaluate((line) => {
      const range = document.createRange();
      range.setStart(line.firstChild!, line.textContent!.search(/\S/));
      range.setEnd(line.firstChild!, line.textContent!.length);
      return [...new Map([...range.getClientRects()].map(({ top, left }) => [Math.round(top), left])).values()];
    });
    await sheet.locator("pre").waitFor();
    const [first, ...rest] = await starts("when label is needs-a-second-security-review");
    expect(rest.length).toBeGreaterThan(0);
    for (const left of rest) expect(Math.abs(left - first!)).toBeLessThan(0.5);
    expect((await starts("Checks otherwise"))[0]).toBeCloseTo(first!, 0);
    expect(errors).toEqual([]);
    await close();
  });
});
