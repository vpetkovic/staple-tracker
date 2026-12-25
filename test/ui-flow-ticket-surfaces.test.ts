/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * A TICKET'S STAGE ON ITS ROW AND IN ITS DETAILS, in a real browser against the real server and the built
 * app: rows that hold still while a ticket moves through its flow, the card on hover, the ticket in its flow
 * on a click that never reaches the row and where the focus goes after it, a move to the published version,
 * and the sheet and the diagram a phone has instead.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same rule
 * as ui-flows-page.test.ts; in CI it must run). The server is in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { readFlows, writeFlows } from "../src/core/flow-actions.js";
import { recordReview } from "../src/core/flow-evidence-store.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { oneLine } from "./flow-fixtures.js";

const reason = browserSkipReason("ui-flow-ticket-surfaces");
const SAM = { actor: "sam", person: { via: "cli" } };
let home: string;
let ui: UiHandle;
let browser: Browser;
let store: WorkspaceStore;
const tickets: Record<string, { id: string; ref: string }> = {};

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-flow-surfaces-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  updateConfig(home, { humanName: "Sam" });
  store = initWorkspace({ global: true, slug: "orchard" }).store;
  claim("Before any flow");
  const flow = publish(oneLine);
  claim("On the first version");
  publish({ ...oneLine, fields: { ...oneLine.fields, roundCap: 4 } }, flow);
  for (const title of ["Export the report", "Import the report"]) claim(title);
  claim("Approve me");
  for (const outcome of ["done", "pass"]) await record("Approve me", outcome);
  recordReview(store, tickets["Approve me"]!.id, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "codex");
  await record("Approve me", "pass");
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  store?.db.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

function publish(flow: Flow, id?: string): string {
  const at = id ?? (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } }).flow.id;
  const revision = () => (readFlows(store, { action: "show", flow: at }) as { revision: string }).revision;
  writeFlows(store, { action: "draft", flow: at, stored: serializeFlow(flow), baseRevision: revision() }, SAM);
  writeFlows(store, { action: "publish", flow: at, note: "Next", baseRevision: revision(), ...(id ? {} : { scope: "workspace" }) }, SAM);
  return at;
}
function claim(title: string): void {
  const { id, identifier } = store.createIssue({ title });
  tickets[title] = { id, ref: identifier };
  store.checkoutIssue(id, "claude");
  writeCheckpoint(store, id, { done: "d", next: "n", filesTouched: `${identifier}.ts` }, "claude");
}
const record = (title: string, outcome: string) => recordOutcome(store, tickets[title]!.id, { outcome }, { actor: "claude" });

const DESK: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

async function open(options: BrowserContextOptions = DESK) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?ws=orchard&view=tasks&token=${ui.token}`);
  await cue(page, "Export the report").waitFor({ timeout: 10_000 });
  return { page, errors, close: () => context.close() };
}
/** `expect.poll`, with the time a loaded machine takes. */
const soon = <T>(read: () => T | Promise<T>) => expect.poll(read, { timeout: 10_000 });
const cue = (page: Page, title: string) => page.locator(`[data-testid="task-row"] [data-flow-cue-of="${tickets[title]!.ref}"]`);
const stage = (page: Page, title: string) => cue(page, title).locator('[data-pip]').evaluateAll((pips) => pips.findIndex((pip) => pip.getAttribute("data-pip") === "at") + 1);
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-flow-cue-of") ?? document.activeElement?.tagName);
/** Where everything beside a row's cue is, whatever order the rows are in. */
const geometry = (page: Page) => page.locator('[data-testid="task-row"]').evaluateAll((rows) => Object.fromEntries(rows.map((row) => {
  const { height, top } = row.getBoundingClientRect();
  const parts = [".staple-row-title-cell", '[data-testid="flow-cue"]', ".staple-row-who", ".staple-avatar", ".staple-row-trail", ".staple-row-actions"].map((part) => {
    const box = row.querySelector(part)?.getBoundingClientRect();
    return box ? [box.left, box.width, box.top - top] : null;
  });
  return [row.getAttribute("data-identifier"), { height, parts }];
})));

describe.skipIf(Boolean(reason))("a ticket's stage on its row", () => {
  it("moves nothing on any row as a ticket goes from stage to stage and round to round, on a desk and on a phone", async () => {
    const desk = await open();
    const phone = await open(PHONE);
    const before = [await geometry(desk.page), await geometry(phone.page)];
    const at = async (place: number) => {
      for (const { page } of [desk, phone]) await soon(() => stage(page, "Export the report")).toBe(place);
      return [await geometry(desk.page), await geometry(phone.page)];
    };
    await record("Export the report", "done");
    expect(await at(2)).toEqual(before);
    await record("Export the report", "pass");
    expect(await at(3)).toEqual(before);
    recordReview(store, tickets["Export the report"]!.id, { verdict: "changes", reviewer: "Reviewer", findings: 0 }, "codex");
    await record("Export the report", "changes");
    expect(await at(1)).toEqual(before);
    expect(await cue(phone.page, "Export the report").innerText()).toBe("r2");
    // One on no flow has no cue, and no room for one.
    expect(await cue(desk.page, "Before any flow").count()).toBe(0);
    expect([...desk.errors, ...phone.errors]).toEqual([]);
    await desk.close();
    await phone.close();
  });

  it("looks closer on hover, and opens the ticket in its flow, never the ticket, on a click or Enter", async () => {
    const { page, errors, close } = await open();
    const card = page.locator("[data-flow-card]");
    const { ref } = tickets["On the first version"]!;
    await cue(page, "On the first version").hover();
    await soon(() => card.innerText()).toMatch(/Build and review · v1\s+Stage 1 of 4\s+v2 is published\. This ticket is on v1\.[^]*To leave Build\s+Worklog current[^]*claude · .* in this stage · round 1 of 3\s+Open in Flows/);
    expect(await card.evaluate((element) => element.parentElement!.getBoundingClientRect().width)).toBe(320);

    const modal = page.locator("[data-flow-modal]");
    await cue(page, "On the first version").click();
    await modal.locator("[data-flow-diagram] [data-flow-token]").first().waitFor();
    await soon(() => card.count()).toBe(0);
    expect(await page.evaluate(() => new URL(location.href).searchParams.get("issue"))).toBeNull();
    expect(await modal.evaluate((element) => [element.getBoundingClientRect().width, element.getBoundingClientRect().height])).toEqual([1280, 600]);
    expect(await modal.locator("[data-chosen]").innerText()).toContain(ref);
    // It is read, not worked: nothing on the diagram is pressed.
    expect(await modal.locator("[data-flow-diagram] .react-flow button").count()).toBe(0);
    await page.keyboard.press("Escape");
    await soon(() => modal.count()).toBe(0);
    await soon(() => focused(page)).toBe(ref);

    await page.keyboard.press("Enter");
    await modal.waitFor();
    await page.getByRole("button", { name: "Move to v2" }).click();
    expect(await page.locator("[data-flow-move]").innerText()).toContain(`Move ${ref} to v2? It stays at Build. Round and history are kept.`);
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await soon(() => page.locator("[data-flow-move]").count()).toBe(0);
    await soon(() => modal.innerText()).toContain("moved it to v2");
    await page.keyboard.press("Escape");
    await soon(() => modal.count()).toBe(0);
    await soon(() => cue(page, "On the first version").innerText()).toBe("Build");
    await soon(() => focused(page)).toBe(ref);
    // The focus coming back is not somebody asking for the card.
    await page.waitForTimeout(500);
    expect(await card.count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("goes on to the Flows page or to the ticket, and leaves nothing open over it", async () => {
    const { page, errors, close } = await open();
    const { ref } = tickets["Import the report"]!;
    await cue(page, "Import the report").click();
    await page.getByRole("button", { name: "Open ticket" }).click();
    await page.locator("[data-overview-flow]").getByText("What claude is told now").waitFor();
    expect(await page.locator("[data-flow-modal]").count()).toBe(0);
    await page.getByRole("button", { name: "Properties" }).click();
    await page.locator('[data-property="flow"]').getByTestId("flow-cue").click();
    await page.locator("[data-flow-modal]").getByRole("button", { name: "Open in Flows" }).click();
    await page.locator("[data-flow-panel]").getByRole("heading", { name: "Import the report" }).waitFor();
    expect(await page.evaluate(() => new URL(location.href).searchParams.get("view"))).toBe("flows");
    expect(await page.locator("[data-flow-modal]").count()).toBe(0);
    expect(await page.locator(`[data-flow-token="${ref}"][aria-pressed="true"]`).count()).toBe(1);
    expect(errors).toEqual([]);
    await close();
  });

  it("says nothing of a flow in the details of a ticket on none", async () => {
    const { page, close } = await open();
    await page.locator(`[data-identifier="${tickets["Before any flow"]!.ref}"] .staple-row-title`).click();
    await page.getByRole("button", { name: "Properties" }).click();
    await page.locator('[data-property="project"]').waitFor();
    expect(await page.locator('[data-property="flow"], [data-overview-flow]').count()).toBe(0);
    await close();
  });

  it("is a sheet of the stages on a phone, with the diagram a screen of its own and the decision in the foot", async () => {
    const { page, errors, close } = await open(PHONE);
    await cue(page, "Approve me").tap();
    const sheet = page.locator('[data-sheet="flow-stage"]');
    await sheet.locator('[data-pip="at"]').getByText("A person approved").waitFor();
    expect(await sheet.locator(".staple-stepper-name").allInnerTexts()).toEqual([expect.stringMatching(/^Build\s*Passed/), expect.stringMatching(/^Checks\s*Passed/), expect.stringMatching(/^Review\s*Passed/), expect.stringMatching(/^Approval\s*Waiting on sam/)]);
    await sheet.getByRole("button", { name: "Open the diagram" }).tap();
    const screen = page.locator("[data-flow-diagram-screen]");
    await screen.locator('[data-flow-stage="approval"]').waitFor();
    // At its own size, with the ticket's stage on the screen; another is read where it is tapped.
    await soon(() => screen.locator(".react-flow__viewport").evaluate((view) => new DOMMatrix(getComputedStyle(view).transform).a)).toBe(1);
    expect(await screen.locator('[data-flow-stage="approval"]').evaluate((button) => { const { left, right } = button.getBoundingClientRect(); return left >= 0 && right <= innerWidth; })).toBe(true);
    expect(await screen.locator("[data-stage-view]").getAttribute("data-stage-view")).toBe("approval");
    await page.goBack();
    await soon(() => screen.count()).toBe(0);
    await sheet.getByRole("button", { name: "Approve", exact: true }).tap();
    await soon(() => sheet.locator("[data-flow-decision]").count()).toBe(0);
    await soon(() => sheet.innerText()).toContain("Done · 1 round");
    await sheet.getByRole("button", { name: "Close" }).tap();
    await soon(() => sheet.count()).toBe(0);
    await soon(() => cue(page, "Approve me").count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });
});
