/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE FLOWS PAGE in a real browser against the real server and the built app: whose flows it shows on All
 * workspaces and what that leaves in the address, a workspace nobody made a flow in, opening a stage and a
 * ticket, the way a ticket took, a person's decision and the mark it takes off the rail, the size the
 * diagram is drawn at, and the page on a phone.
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
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { oneLine } from "./flow-fixtures.js";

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
  for (const [name, scope] of [["Bug fix", "kind:bug"], ["Build and review", "workspace"]]) {
    const { flow } = writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM);
    const revision = () => (readFlows(store, { action: "show", flow: flow.id }) as { revision: string }).revision;
    writeFlows(store, { action: "draft", flow: flow.id, stored: serializeFlow({ ...oneLine, name: name! }), baseRevision: revision() }, SAM);
    writeFlows(store, { action: "publish", flow: flow.id, note: "First", baseRevision: revision(), scope }, SAM);
  }
  const claim = (title: string, kind = "task") => {
    const { id, identifier } = store.createIssue({ title, kind });
    refs[title] = identifier;
    store.checkoutIssue(id, "claude");
    writeCheckpoint(store, id, { done: "d", next: "n", filesTouched: "f" }, "claude");
    return id;
  };
  claim("Being built");
  claim("A bug", "bug");
  for (const title of ["Approve me", "Send me back"]) {
    const id = claim(title);
    for (const outcome of ["done", "pass"]) await recordOutcome(store, id, { outcome }, { actor: "claude" });
    recordReview(store, id, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "codex");
    await recordOutcome(store, id, { outcome: "pass" }, { actor: "claude" });
  }
  store.db.close();
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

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

describe.skipIf(Boolean(reason))("the Flows page", () => {
  it("shows one workspace on All workspaces, chosen for the page alone", async () => {
    const { page, errors, close } = await open("view=flows");
    // The one with tickets that wait on a person, not the first on the list.
    await page.locator('[data-flows-workspace="orchard"]').waitFor();
    await soon(() => param(page, "workspace")).toBe("orchard");
    expect(param(page, "ws")).toBeNull();
    expect(await page.locator('[data-nav-item="view:flows"] [data-flows-waiting]').getAttribute("data-flows-waiting")).toBe("2");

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
    await soon(() => mark.getAttribute("data-flows-waiting")).toBe("1");

    await row("Approve me").click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.locator('tbody[data-flow-group="finished"]').waitFor();
    await soon(() => mark.count()).toBe(0);
    // Finished work is folded, and off the diagram.
    expect(await row("Approve me").count()).toBe(0);
    expect(await page.locator(`[data-flow-token="${refs["Approve me"]}"]`).count()).toBe(0);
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
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("Docs and chores");
    expect(await page.locator("[data-empty-state]").innerText()).toContain("This flow is a draft");
    expect(errors).toEqual([]);
    await close();
  });
});
