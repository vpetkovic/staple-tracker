/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * EDITING A FLOW ON THE FLOWS PAGE in a real browser against the real server and the built app: the canvas
 * that draws a flow edits its draft, with the pointer and without one; what is unsaved is asked about before
 * it is lost; a draft another device saved is never written over; publishing moves the tickets it says it
 * does, all of them or none; versions compare and come back; a proposal is published or turned down; and a
 * phone edits a list.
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
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { updateConfig } from "../src/config/file.js";
import { readFlows, writeFlows, type FlowDetail } from "../src/core/flow-actions.js";
import { ticketFlowState } from "../src/core/flow-records.js";
import { recordReview } from "../src/core/flow-evidence-store.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { parseFlow, serializeFlow } from "../src/core/flows/stored-form.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { label, oneLine, path, stage, withStage } from "./flow-fixtures.js";

const reason = browserSkipReason("ui-flow-editor");
const SAM = { actor: "sam", person: { via: "cli" } };
let home: string;
let ui: UiHandle;
let browser: Browser;
const stores = new Map<string, WorkspaceStore>();

/** Each test has a workspace of its own, so what one publishes is not another's. */
const SLUGS = ["mode", "keys", "drag", "wrong", "leave", "conflict", "publish", "race", "versions", "proposal", "stale", "copy", "phone", "newer", "routes", "older", "reuse", "removed", "typing", "names", "shared", "moves", "test"] as const;
type Slug = (typeof SLUGS)[number];

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-flow-editor-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  updateConfig(home, { humanName: "Sam" });
  for (const slug of SLUGS) {
    const { store } = initWorkspace({ global: true, slug });
    stores.set(slug, store);
    if (slug !== "copy" && slug !== "moves") publish(store, { ...oneLine, name: "Build and review" }, { scope: "workspace" });
  }
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  for (const store of stores.values()) store.db.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const detailOf = (store: WorkspaceStore, flow = "Build and review") => readFlows(store, { action: "show", flow }) as FlowDetail;
function publish(store: WorkspaceStore, flow: Flow, { id, scope, note = "First" }: { id?: string; scope?: string; note?: string }): string {
  const at = id ?? (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } }).flow.id;
  writeFlows(store, { action: "draft", flow: at, stored: serializeFlow(flow), baseRevision: detailOf(store, at).revision }, SAM);
  writeFlows(store, { action: "publish", flow: at, note, baseRevision: detailOf(store, at).revision, ...(scope ? { scope } : {}) }, SAM);
  return at;
}
function claim(store: WorkspaceStore, title: string): { id: string; ref: string } {
  const { id, identifier } = store.createIssue({ title });
  store.checkoutIssue(id, "claude");
  writeCheckpoint(store, id, { done: "d", next: "n", filesTouched: "f" }, "claude");
  return { id, ref: identifier };
}
const drafted = (store: WorkspaceStore, flow?: string) => parseFlow(detailOf(store, flow).draft!.stored);
const at = (flow: Flow, id: string) => flow.stages.find((each) => each.id === id) as Stage;

const DESK: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

/** `slug` "" is All workspaces. */
async function open(slug: Slug | "", query = "", options: BrowserContextOptions = DESK) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?${slug ? `ws=${slug}&` : ""}view=flows${query}&token=${ui.token}`);
  await page.locator("[data-flows-page]").waitFor({ timeout: 10_000 });
  return { page, errors, store: stores.get(slug || "routes")!, close: () => context.close() };
}
/** `expect.poll`, with the time a loaded machine takes. */
const soon = <T>(read: () => T | Promise<T>) => expect.poll(read, { timeout: 10_000 });
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const editing = (page: Page) => page.locator('[data-flows-page][data-mode="edit"]');
const startEditing = async (page: Page) => {
  await page.locator("[data-flow-menu]").click();
  await page.getByRole("menuitem", { name: /^Edit/ }).click();
  await editing(page).waitFor();
};
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const question = (page: Page, name: string) => page.locator(`[data-flow-question="${name}"]`);
const problems = (page: Page) => page.locator("[data-problem-count]").first().getAttribute("data-problem-count");
const ways = (page: Page) => page.locator("[data-flow-way]").evaluateAll((all) => all.map((each) => each.getAttribute("data-flow-way")));

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}
const middle = async (page: Page, selector: string) => {
  const { x, y, width, height } = (await page.locator(selector).boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
};

describe.skipIf(Boolean(reason))("editing a flow", { timeout: 60_000 }, () => {
  it("is a mode of the canvas that drew it, and Back leaves it", async () => {
    const { page, errors, store, close } = await open("mode");
    claim(store, "Being built");
    await page.locator("[data-flow-row]").waitFor();
    // The very element: nothing is mounted anew.
    await page.locator(".react-flow").evaluate((canvas) => canvas.setAttribute("data-kept", ""));
    await page.locator('[data-flow-stage="review"]').click();
    await button(page, "Edit").click();
    await editing(page).waitFor();
    await soon(() => param(page, "mode")).toBe("edit");
    expect(await page.locator(".react-flow[data-kept]").count()).toBe(1);
    expect(await page.locator("[data-flow-row], [data-flow-token], [data-top-new-task]").count()).toBe(0);
    expect(await page.locator("[data-edit-verbs]").innerText()).toMatch(/Discard\s*Test draft\s*Save draft\s*Publish…/);
    expect(await page.locator("[data-edit-toolbar]").innerText()).toMatch(/Agent work\s*Check\s*Review\s*Person\s*End[\s\S]*No problems/);
    expect(await page.locator("[data-edit-strip]").innerText()).toContain("Editing a draft of Build and review. Agents follow v1 until you publish.");
    expect(await page.locator('[data-stage-form="review"]').count()).toBe(1);
    // It takes the height the list had.
    expect(await page.locator("[data-flow-diagram]").evaluate((each) => each.getBoundingClientRect().height)).toBeGreaterThan(600);
    // Nothing differs from what is published, so there is nothing to publish.
    expect(await page.locator("[data-publish]").isDisabled()).toBe(true);

    await page.getByRole("tab", { name: "Test" }).click();
    expect(await page.locator("[data-edit-panel]").innerText()).toContain("Nothing to test yet");
    expect(await button(page, "Test draft").count()).toBe(1);
    await page.getByRole("tab", { name: "Definition" }).click();
    expect(await page.locator("[data-stored-form] pre").innerText()).toContain('"name": "Build and review"');
    expect(await page.locator("[data-stored-form] :is(textarea, input)").count()).toBe(0);

    await page.goBack();
    await soon(() => editing(page).count()).toBe(0);
    await soon(() => param(page, "mode")).toBeNull();
    expect(param(page, "view")).toBe("flows");
    expect(await page.locator(".react-flow[data-kept]").count()).toBe(1);
    await page.locator("[data-flow-row]").waitFor();
    // Forward is editing again.
    await page.goForward();
    await editing(page).waitFor();
    // Escape lets go of the stage, and then of the draft.
    await page.keyboard.press("Escape");
    await page.locator("[data-stage-form]").waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    await soon(() => editing(page).count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("tests the draft against finished tickets, lights the way one would take, and publishing says what it found", async () => {
    const store = stores.get("test")!;
    const finish = async (title: string, labels: string[] = [], plan = true) => {
      const { id, identifier } = store.createIssue({ title, labels });
      store.checkoutIssue(id, "claude");
      writeCheckpoint(store, id, { done: "d", next: "n", filesTouched: "f" }, "claude");
      if (plan) store.putDocument(id, "plan", "# Plan", { author: "claude" });
      await recordOutcome(store, id, { outcome: "done" }, { actor: "claude" });
      await recordOutcome(store, id, { outcome: "pass" }, { actor: "claude" });
      recordReview(store, id, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "codex");
      await recordOutcome(store, id, { outcome: "pass" }, { actor: "claude" });
      await recordOutcome(store, id, { outcome: "approve" }, SAM);
      return identifier;
    };
    const plain = await finish("Export the report");
    const labelled = await finish("Rate-limit the links", ["security"]);
    const unplanned = await finish("Retry the push", [], false);
    const past = store.createIssue({ title: "Closed past it" });
    store.checkoutIssue(past.id, "claude");
    store.updateIssue(past.id, { status: "done" }, "sam");
    const { position: _, ...second } = stage("review", "security", {}, [path("pass", "review"), path("changes", "build")]);
    const text: Flow = withStage("checks", { outcomes: [path("pass", "security", { when: [label("security")] }), path("pass", "review"), path("fail", "build")] },
      withStage("build", { gates: ["worklog-current", "plan-present"].map((kind) => ({ kind, fields: {} })) }, { ...oneLine, name: "Build and review", stages: [...oneLine.stages.slice(0, 3), second, ...oneLine.stages.slice(3)] }));
    const { id: flow, revision } = detailOf(store);
    writeFlows(store, { action: "draft", flow, stored: serializeFlow(text), baseRevision: revision }, SAM);
    const events = () => (store.db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n;
    const before = events();

    const { page, errors, close } = await open("test", "&mode=edit");
    await editing(page).waitFor();
    await page.getByRole("tab", { name: "Test" }).click();
    expect(await page.locator("[data-test-tab]").innerText()).toContain("Run the draft against finished tickets to see where it would refuse or route differently. Nothing is written.");
    await page.locator("[data-edit-verbs]").getByRole("button", { name: "Test draft" }).click();
    await page.locator("[data-test-figures]").waitFor();
    expect(await page.locator("[data-test-tab]").innerText()).toMatch(/Tested against 4 finished tickets · today \d\d:\d\d\s*Nothing was written\./);
    expect(await page.locator("[data-figure] dd").allInnerTexts()).toEqual(["1", "1", "1", "1"]);
    expect(await page.locator("[data-test-group]").evaluateAll((all) => all.map((each) => [each.getAttribute("data-test-group"), each.querySelectorAll("[data-test-ticket]").length]))).toEqual([["different", 1], ["refused", 1], ["not_testable", 1], ["same", 0]]);
    expect(await page.locator('[data-test-group="not_testable"]').innerText()).toContain("It was closed past its flow at Build, so no outcome was recorded for it there.");
    expect(events()).toBe(before);

    const lit = () => page.locator("[data-flow-way][data-lit]").evaluateAll((all) => all.map((each) => each.getAttribute("data-flow-way")!.split(":")[0]).sort());
    expect(await lit()).toEqual([]);
    await page.locator(`[data-test-ticket="${labelled}"]`).click();
    await soon(lit).toEqual(["approval>finished", "build>checks", "checks>security", "review>approval", "security>review", "start>build"]);
    // It never came to Security: what leaves it is drawn, and written, as taken for granted.
    expect(await page.locator("[data-flow-way][data-assumed]").evaluateAll((all) => all.map((each) => each.getAttribute("data-flow-way")!.split(":")[0]))).toEqual(["security>review"]);
    expect(await page.locator('.staple-flow-legend [data-line="assumed"]').innerText()).toBe("assumed");
    expect(await page.locator("[data-test-way]").innerText()).toMatch(/Build\s*Checks\s*Security\s*\(assumed\)\s*Review\s*Approval/);
    expect(await page.locator("[data-test-why]").innerText()).toContain("Not testable: It never came to Security on its own way, so whether");
    expect(await page.locator("[data-test-why]").innerText()).toContain("It carried the label security, so pass from Checks goes to Security.");
    expect(await page.locator(".staple-flow-hint").innerText()).toBe(`Showing the path ${labelled} would take`);
    // Down walks on to the one that would have been refused.
    await page.keyboard.press("ArrowDown");
    await soon(lit).toEqual(["start>build"]);
    expect(await page.locator("[data-test-why]").innerText()).toMatch(new RegExp(`Plan document[\\s\\S]*At Build, round 1: Plan document was missing\\. ${unplanned} has no plan document\\.`));
    // Escape puts the ticket down, and editing goes on.
    await page.keyboard.press("Escape");
    await soon(lit).toEqual([]);
    expect(await editing(page).count()).toBe(1);
    await page.locator('[data-test-group="same"] h4 button').click();
    await page.locator(`[data-test-ticket="${plain}"]`).click();
    await soon(lit).toContain("checks>review");

    await page.locator("[data-publish]").click();
    const said = page.locator("[data-publish-dialog] [data-last-test]");
    await said.waitFor();
    expect(await said.innerText()).toMatch(/^1 same path · 1 different route · 1 refused · 1 not testable · last 30 days · today \d\d:\d\d$/);
    expect(await page.locator("[data-publish-dialog] [data-test-stale]").count()).toBe(0);
    await button(page, "Cancel").click();
    // Changed since: the result stays, and says what it was before.
    await page.locator('[data-flow-stage="build"]').click();
    await page.locator('[data-field="name"] input').fill("Make");
    await page.getByRole("tab", { name: "Test" }).click();
    expect(await page.locator("[data-test-stale]").innerText()).toBe("Tested before your last change.");
    expect(await page.locator("[data-test-tab]").innerText()).toContain("Your unsaved change is saved to the draft first.");
    await page.locator("[data-publish]").click();
    await said.waitFor();
    expect(await page.locator("[data-publish-dialog] [data-test-stale]").innerText()).toBe("Tested before your last change.");
    await button(page, "Cancel").click();
    // Back at the draft that was tested, and at its test. Forward again, and before that one.
    const verb = page.locator("[data-edit-verbs]").getByRole("button", { name: /test/i });
    await button(page, "Undo").click();
    await soon(() => page.locator("[data-test-stale]").count()).toBe(0);
    await button(page, "Redo").click();
    await page.locator("[data-test-stale]").waitFor();
    // Asked for from another tab, it says that it saves, before and after.
    await page.getByRole("tab", { name: "Flow", exact: true }).click();
    await page.locator("[data-flow-name]").fill("Make and review");
    expect(await verb.innerText()).toBe("Save and test");
    await verb.click();
    await soon(() => page.locator("[data-test-tab]").innerText()).toContain("Your changes were saved to the draft first. The test itself wrote nothing.");
    expect(await page.locator("[data-test-tab]").innerText()).not.toContain("Nothing was written");
    expect(await page.locator("[data-test-stale]").count()).toBe(0);
    expect(await verb.innerText()).toBe("Test draft");
    // Between two drafts that were tested is one that was not. The first has its own result, although there is a newer.
    await button(page, "Undo").click();
    await page.locator("[data-test-stale]").waitFor();
    await button(page, "Undo").click();
    await soon(() => page.locator("[data-test-stale]").count()).toBe(0);
    await button(page, "Redo").click();
    await button(page, "Redo").click();
    // One ticket tested from a terminal does not take the place of it.
    readFlows(store, { action: "test", flow, tickets: [plain] });
    await page.reload();
    await page.getByRole("tab", { name: "Test" }).click();
    await page.locator("[data-test-figures]").waitFor();
    expect(await page.locator("[data-test-span]").innerText()).toBe("Finished on this flow · last 30 days");
    expect(await page.locator("[data-figure] dd").allInnerTexts()).toEqual(["1", "1", "1", "1"]);
    // Where the panel lies over the canvas, all of the way is beside it.
    for (const [width, height] of [[1024, 768], [768, 1024]] as const) {
      await page.setViewportSize({ width, height });
      await page.locator(`[data-test-ticket="${labelled}"]`).click();
      await soon(async () => {
        const [start, end, panel] = [await node(page, "start").boundingBox(), await node(page, "finished").boundingBox(), await page.locator("[data-edit-panel]").boundingBox()];
        return start!.x >= (await page.locator("[data-flow-diagram]").boundingBox())!.x && end!.x + end!.width <= panel!.x;
      }).toBe(true);
      await page.locator(`[data-test-ticket="${labelled}"]`).click();
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // What went wrong with one flow's test is not said of another's.
    const { flow: { id: other } } = writeFlows(store, { action: "duplicate", flow, name: "Quick fixes" }, SAM) as { flow: { id: string } };
    await page.route("**/api/flow/test?**", (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "conflict", message: "It went wrong." }) }));
    await button(page, "Run again").click();
    await page.locator("[data-test-tab]", { hasText: "It went wrong." }).waitFor();
    await page.locator("[data-flow-picker]").click();
    await page.getByRole("menuitem", { name: /Quick fixes/ }).or(page.getByRole("menuitemradio", { name: /Quick fixes/ })).or(page.getByRole("option", { name: /Quick fixes/ })).click();
    await page.locator(`[data-flows-page="${other}"]`).waitFor();
    if (await editing(page).count() === 0) await startEditing(page);
    await page.getByRole("tab", { name: "Test" }).click();
    await page.locator('[data-test-tab="before"]').waitFor();
    expect(await page.locator("[data-test-tab]").innerText()).not.toContain("It went wrong.");

    // With the draft gone there is nothing to test, and no result of it is shown for the published flow.
    writeFlows(store, { action: "discard", flow, baseRevision: detailOf(store, flow).revision }, SAM);
    for (const options of [DESK, PHONE]) {
      const again = await open("test", `&mode=edit&flow=${flow}`, options);
      await editing(again.page).waitFor();
      if (options === DESK) await again.page.getByRole("tab", { name: "Test" }).click();
      await soon(() => again.page.locator(options === DESK ? "[data-test-tab]" : "[data-last-test]").innerText()).toContain("Nothing to test yet");
      expect(await again.page.locator("[data-test-figures]").count()).toBe(0);
      expect(again.errors).toEqual([]);
      await again.close();
    }
    expect(errors).toEqual([]);
    await close();
  });

  it("adds a stage, connects it and says what it asks, all from the keyboard", async () => {
    // E is New epic with the unified workflow on, everywhere but where a flow is drawn.
    updateConfig(home, { labs: { unifiedWorkflow: true } });
    const { page, errors, store, close } = await open("keys");
    const press = async (...keys: string[]) => { for (const key of keys) await page.keyboard.press(key); };
    /** Tab until the focus is on it, as a person would. */
    const tabTo = async (selector: string) => {
      for (let n = 0; n < 60; n++) {
        if (await page.evaluate((wanted) => document.activeElement?.matches(wanted) === true, selector)) return;
        await press("Tab");
      }
      throw new Error(`Tab never got to ${selector}`);
    };
    /** From an open list, by the first letters of its name. */
    const pick = async (name: string) => {
      await press("Enter");
      await page.locator('[role="option"]').first().waitFor();
      await page.keyboard.type(name.slice(0, 3));
      await page.locator('[role="option"][data-highlighted]', { hasText: name }).waitFor();
      await press("Enter");
      await page.locator('[role="option"]').first().waitFor({ state: "detached" });
    };
    await page.locator('[data-flow-stage="build"]').waitFor();
    await press("e");
    await editing(page).waitFor();
    expect(await page.getByRole("dialog").count()).toBe(0);
    await tabTo('[data-flow-stage="build"]');
    await press("Enter");
    await page.locator('[data-stage-form="build"]').waitFor();
    // After the one selected.
    await page.locator('[data-palette-block="agent"]').focus();
    await press("Enter");
    await page.locator('[data-stage-form="agent-work"]').waitFor();
    await soon(() => problems(page)).toBe("1");
    await tabTo('[data-field="name"] input');
    await press("Control+a");
    await page.keyboard.type("Write the docs");
    await tabTo('[data-field="instructions"] textarea');
    await page.keyboard.type("Say what changed.");
    // A way out: its kind from a menu, its target from a select.
    await tabTo('[data-field="outcomes"] > button');
    await press("Enter");
    await page.locator('[role="menuitem"][data-highlighted]').waitFor();
    await press("Enter");
    const form = page.locator("[data-outcome-form]");
    await form.waitFor();
    await tabTo('[data-field="to"] [role="combobox"]');
    await pick("Checks");
    await soon(() => form.innerText()).toContain("Write the docs → Checks");
    // And the build goes to it.
    await page.locator('[data-flow-stage="build"]').focus();
    await press("Enter");
    await tabTo("[data-goes-to]");
    await pick("Write the docs");
    await soon(() => problems(page)).toBe("0");
    await press("Control+s");
    await soon(() => detailOf(store).draft?.problems).toEqual([]);
    const flow = drafted(store);
    expect(flow.stages.map(({ id }) => id)).toEqual(["start", "build", "agent-work", "checks", "review", "approval", "finished"]);
    expect(at(flow, "agent-work")).toMatchObject({ name: "Write the docs", fields: { instructions: "Say what changed." }, gates: [{ kind: "worklog-current" }], outcomes: [{ kind: "pass", to: "checks" }] });
    expect(at(flow, "build").outcomes).toMatchObject([{ to: "agent-work", fields: { name: "done" } }]);
    // The letters of one field are one step back.
    await press("Control+z", "Control+z");
    await soon(() => page.locator("[data-unsaved]").count()).toBe(1);
    await press("Control+Shift+z", "Control+Shift+z");
    await soon(() => page.locator("[data-unsaved]").count()).toBe(0);
    updateConfig(home, { labs: { unifiedWorkflow: false } });
    expect(errors).toEqual([]);
    await close();
  });

  it("takes a block where it is let go, a way drawn from a handle, and a stage where it is dragged", async () => {
    const { page, errors, store, close } = await open("drag");
    await startEditing(page);
    await page.locator('[data-palette-block="review:review"]').dragTo(page.locator("[data-flow-diagram]"), { targetPosition: { x: 420, y: 180 } });
    const added = node(page, "review-2");
    await added.waitFor();
    expect(await added.locator("[data-added]").count()).toBe(1);
    // Whoever has to be another session is judged by the gate for it.
    expect(await page.locator('[data-gate-row="independent-review"] input').isChecked()).toBe(true);

    await drag(page, await middle(page, '.react-flow__node[data-id="build"] .react-flow__handle-right'), await middle(page, '.react-flow__node[data-id="review-2"]'));
    await page.locator("[data-flow-kinds]").getByRole("menuitem", { name: /^Pass/ }).click();
    await soon(() => ways(page)).toContain("build>review-2:forward");
    // It is another path of the outcome that is there, tried first, and nothing tells the two apart yet.
    expect(await page.locator("[data-outcome-form]").innerText()).toContain("Paths for done from Build");
    await soon(() => page.locator("[data-problem-count]").innerText()).toContain("problem");
    await button(page, "Add condition").click();
    await page.locator('[data-add-entry="label"]').click();
    await page.locator('[data-field="when.0.label"] input').fill("security");
    await soon(() => page.locator('[data-flow-way="build>review-2:forward"]').textContent()).toContain("label is security");

    // A line two outcomes share gives the first of them, whatever was selected on another stage, and then the next.
    await page.locator('[data-flow-stage="build"]').click();
    await button(page, "Add outcome").click();
    await page.locator('[data-add-entry="merged"]').click();
    await page.locator('[data-outcome-form] [data-field="to"] [role="combobox"]').click();
    await page.getByRole("option", { name: "Review 2" }).click();
    await page.locator('[data-flow-way="review>approval:forward"] .staple-flow-label > span').first().click();
    await page.locator('[data-outcome-form="0"]').waitFor();
    const shared = page.locator('[data-flow-way="build>review-2:forward"] .staple-flow-label > span').first();
    for (const index of [0, 2, 0]) {
      await shared.click();
      await soon(() => page.locator("[data-outcome-form]").innerText()).toContain("Build → Review 2");
      await soon(() => page.locator("[data-outcome-form]").getAttribute("data-outcome-form")).toBe(String(index));
    }
    await page.locator('[data-outcome-form] [data-field="kind"] [role="combobox"]').focus();
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");

    // A way is selected by its line.
    await page.locator('[data-flow-way="review>build:back"] .staple-flow-label').click();
    await soon(() => page.locator("[data-outcome-form]").innerText()).toContain("Review → Build");
    await page.keyboard.press("Delete");
    await soon(() => ways(page)).not.toContain("review>build:back");
    await page.keyboard.press("Control+z");
    await soon(() => ways(page)).toContain("review>build:back");

    const [was, others] = [(await node(page, "approval").boundingBox())!, (await node(page, "checks").boundingBox())!];
    await drag(page, { x: was.x + 60, y: was.y + 12 }, { x: was.x + 60, y: was.y - 120 });
    await soon(async () => Math.round((await node(page, "approval").boundingBox())!.y - was.y)).toBeLessThan(-100);
    expect((await node(page, "checks").boundingBox())!).toEqual(others);
    await button(page, "Save draft").click();
    await soon(() => detailOf(store).draft !== null).toBe(true);
    const flow = drafted(store);
    expect(at(flow, "approval").position!.y).toBeLessThan(at(flow, "checks").position!.y - 60);
    expect(at(flow, "review-2").position!.y).toBeLessThan(at(flow, "build").position!.y);
    // Opened again it is where it was put.
    await page.reload();
    await editing(page).waitFor();
    await soon(async () => (await node(page, "approval").boundingBox())!.y < (await node(page, "checks").boundingBox())!.y - 40).toBe(true);
    expect(errors).toEqual([]);
    await close();
  });

  it("flags what is wrong on the canvas and at its field, and publishes none of it", async () => {
    const { page, errors, store, close } = await open("wrong");
    await startEditing(page);
    await page.locator('[data-flow-stage="review"]').click();
    await button(page, "Remove stage").click();
    await soon(() => page.locator("[data-flow-flag]").allInnerTexts()).toEqual(["Pass goes nowhere", "Nothing leads to Approval.", "Nothing leads to Finished."]);
    expect(await page.locator("[data-publish]").isDisabled()).toBe(true);
    await page.locator("[data-problem-count] button").click();
    // The count goes to the field, which says it in full.
    await soon(() => page.evaluate(() => document.activeElement?.closest("[data-field]")?.getAttribute("data-field"))).toBe("to");
    expect(await page.locator("[data-outcome-form]").innerText()).toContain("Pass from Checks has no target. Drag it to a stage, or choose one.");
    await button(page, "Save draft").click();
    await soon(() => detailOf(store).draft?.problems.length).toBe(3);
    const refused = await page.evaluate(async ({ token, flow, baseRevision }) => {
      const answer = await fetch("/api/flow/write", { method: "POST", headers: { "content-type": "application/json", "x-staple-token": token }, body: JSON.stringify({ ws: "wrong", action: "publish", flow, note: "x", baseRevision, person: true }) });
      return { status: answer.status, body: await answer.text() };
    }, { token: ui.token, flow: detailOf(store).id, baseRevision: detailOf(store).revision });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body).toContain("Not published");
    expect(detailOf(store).published!.number).toBe(1);
    expect(errors).toEqual([]);
    await close();
  });

  it("asks before what is unsaved is lost, whichever way it is left", async () => {
    const { page, errors, store, close } = await open("leave");
    await startEditing(page);
    const change = async (words: string) => {
      await page.locator('[data-flow-stage="build"]').click();
      await page.locator('[data-field="instructions"] textarea').fill(words);
      await soon(() => page.locator("[data-edit-strip]").innerText()).toContain("1 change");
    };
    await change("One");
    await page.goBack();
    await question(page, "leave").waitFor();
    expect(await question(page, "leave").innerText()).toContain("Leave without saving?");
    await button(page, "Keep editing").click();
    await soon(() => question(page, "leave").count()).toBe(0);
    expect(await page.locator('[data-field="instructions"] textarea').inputValue()).toBe("One");
    expect(param(page, "mode")).toBe("edit");
    // Back is the safe answer to the question, and is asked again after it.
    await page.goBack();
    await question(page, "leave").waitFor();
    await page.goBack();
    await soon(() => question(page, "leave").count()).toBe(0);
    await editing(page).waitFor();

    // Another page waits for the answer, and is gone to once it is given.
    await page.locator('[data-nav-item="view:queue"]').click();
    await question(page, "leave").waitFor();
    expect(param(page, "view")).toBe("flows");
    await question(page, "leave").getByRole("button", { name: "Save draft" }).click();
    await soon(() => param(page, "view")).toBe("queue");
    expect(at(drafted(store), "build").fields.instructions).toBe("One");
    await page.goBack();
    await soon(() => param(page, "view")).toBe("flows");

    // The draft tag opens it.
    await page.locator('[data-flow-tag="draft"]').click();
    await editing(page).waitFor();
    await change("Two");
    await page.locator('[data-workspace-switcher="head"]').click();
    await page.locator('[data-workspace-option="copy"]').click();
    await question(page, "leave").waitFor();
    await question(page, "leave").getByRole("button", { name: "Discard changes" }).click();
    await soon(() => param(page, "ws")).toBe("copy");
    expect(at(drafted(store), "build").fields.instructions).toBe("One");

    await page.locator('[data-workspace-switcher="head"]').click();
    await page.locator('[data-workspace-option="leave"]').click();
    await page.locator('[data-flow-tag="draft"]').click();
    await editing(page).waitFor();
    await button(page, "Discard").click();
    expect(await question(page, "discard").innerText()).toContain("Build and review goes back to v1. Agents were never given the draft.");
    await question(page, "discard").getByRole("button", { name: "Discard draft" }).click();
    await soon(() => editing(page).count()).toBe(0);
    await soon(() => detailOf(store).draft).toBeNull();
    expect(errors).toEqual([]);
    await close();
  });

  it("never writes over a draft saved on another device", async () => {
    const { page, errors, store, close } = await open("conflict");
    const elsewhere = (words: string) => writeFlows(store, {
      action: "draft", flow: detailOf(store).id, baseRevision: detailOf(store).revision, stored: serializeFlow(withStage("build", { fields: { instructions: words, suggestedAgent: "" } }, { ...oneLine, name: "Build and review" })),
    }, SAM);
    await startEditing(page);
    await page.locator('[data-flow-stage="build"]').click();
    const told = page.locator('[data-field="instructions"] textarea');
    // With nothing unsaved here, it is taken up as it arrives.
    elsewhere("Theirs");
    await soon(() => told.inputValue()).toBe("Theirs");
    await told.fill("Mine");
    elsewhere("Theirs again");
    await button(page, "Save draft").click();
    await question(page, "conflict").waitFor();
    expect(await question(page, "conflict").innerText()).toMatch(/Someone saved this draft on another device[\s\S]*Reload it, or keep editing a copy\./);
    expect(at(drafted(store), "build").fields.instructions).toBe("Theirs again");
    await button(page, "Reload it").click();
    await soon(() => told.inputValue()).toBe("Theirs again");
    expect(await page.locator("[data-unsaved]").count()).toBe(0);

    await told.fill("Mine");
    elsewhere("Theirs, a third time");
    await button(page, "Save draft").click();
    await button(page, "Keep editing a copy").click();
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("Build and review copy");
    await editing(page).waitFor();
    await soon(() => at(drafted(store, "Build and review copy"), "build").fields.instructions).toBe("Mine");
    expect(at(drafted(store), "build").fields.instructions).toBe("Theirs, a third time");
    expect(errors).toEqual([]);
    await close();
  });

  it("publishes with the tickets a person chose, once each whose stage is gone has another", async () => {
    const { page, errors, store, close } = await open("publish");
    const [building, checking, staying] = ["Being built", "Being checked", "Left where it is"].map((title) => claim(store, title)) as [ReturnType<typeof claim>, ReturnType<typeof claim>, ReturnType<typeof claim>];
    await recordOutcome(store, checking.id, { outcome: "done" }, { actor: "claude" });
    const finished = claim(store, "Done with");
    store.updateIssue(finished.id, { status: "cancelled" }, "sam", undefined, { writer: { person: { via: "cli" } } });
    await startEditing(page);
    await page.locator('[data-flow-stage="checks"]').click();
    await button(page, "Remove stage").click();
    await page.locator('[data-flow-stage="build"]').click();
    await page.locator('[data-goes-to="0"]').click();
    await page.getByRole("option", { name: "Review" }).click();
    // What is unsaved is saved on the way.
    await page.locator("[data-publish]").click();
    const dialog = page.locator("[data-publish-dialog]");
    await dialog.locator("[data-move-summary]").waitFor();
    expect(await dialog.evaluate((each) => { const { width, height } = each.getBoundingClientRect(); return [width, height]; })).toEqual([920, 580]);
    expect(await dialog.innerText()).toMatch(/Publish Build and review v2[\s\S]*Changes since v1[\s\S]*Stage removed: Checks[\s\S]*Build: done goes to Review, not Checks[\s\S]*Not tested[\s\S]*3 active\. Finished tickets keep their version\./);
    // Every one of them unless the workspace says otherwise.
    expect(await dialog.locator('[data-move-choice="all"]').getAttribute("aria-pressed")).toBe("true");
    const now = dialog.locator("[data-publish-now]");
    expect(await now.innerText()).toBe("Publish v2 and move 3");
    expect(await now.isDisabled()).toBe(true);
    // What is missing leads to its field.
    await dialog.locator("[data-publish-missing]").focus();
    await button(page, "Write what changed to publish.").click();
    await page.keyboard.type("Checks fold into the build.");
    expect(await now.isDisabled()).toBe(true);
    expect(await dialog.locator('[data-move-group="Checks"]').innerText()).toContain(`${checking.ref} is at Checks, which v2 does not have.`);
    await dialog.locator('[data-move-choice="choose"]').click();
    // The one with an answer to give comes first.
    expect(await dialog.locator("[data-move-row]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-move-row")))).toEqual([checking.ref, building.ref, staying.ref]);
    expect([await dialog.locator("[data-move-guide]").innerText(), await now.innerText(), await now.isDisabled()]).toEqual(["1 still needs a version.", "Publish v2 and move 2", true]);
    const pick = async (selector: string, option: string) => {
      await dialog.locator(selector).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    await pick(`[data-move-version="${staying.ref}"]`, "Stay on v1");
    await pick(`[data-move-version="${checking.ref}"]`, "Move to v2");
    expect([await dialog.locator("[data-move-guide]").innerText(), await now.isDisabled()]).toEqual(["1 still needs a stage.", true]);
    expect(await dialog.locator(`[data-move-row="${checking.ref}"]`).innerText()).toContain("Checks is not in v2");
    await pick(`[data-move-target="${checking.ref}"]`, "Build");
    expect([await dialog.locator("[data-move-guide]").innerText(), await now.innerText(), await now.isDisabled()]).toEqual(["2 move to v2, 1 stays.", "Publish v2 and move 2", false]);
    await button(page, "Show the stored form").click();
    await dialog.locator('[data-diff-line="remove"]').first().waitFor();
    await now.click();
    const notice = page.locator("[data-published-notice]");
    await notice.waitFor();
    expect(await notice.innerText()).toMatch(/v2 is published\.\s*2 tickets moved to it\./);
    await soon(() => editing(page).count()).toBe(0);
    const { published, draft } = detailOf(store);
    expect([published!.number, published!.note, published!.author, draft]).toEqual([2, "Checks fold into the build.", "Sam", null]);
    const [one, two] = [published!.versionId, ticketFlowState(store.db, staying.id)!.flowVersionId];
    const place = ({ id }: { id: string }) => { const { flowVersionId, flowStage } = ticketFlowState(store.db, id)!; return [flowVersionId === one, flowStage]; };
    expect([place(building), place(checking), place(staying)]).toEqual([[true, "build"], [true, "build"], [false, "build"]]);
    expect(ticketFlowState(store.db, finished.id)!.flowVersionId).toBe(two);
    await notice.getByRole("button", { name: "Show in Versions" }).click();
    await soon(() => page.locator("[data-versions-sheet]").innerText()).toContain("Checks fold into the build.");
    expect(errors).toEqual([]);
    await close();
  });

  it("publishes nothing when one of the tickets went on meanwhile, and moves none unless the workspace offers it", async () => {
    const { page, errors, store, close } = await open("race");
    const [first, second] = [claim(store, "Holds still"), claim(store, "Goes on")];
    const offer = { on: true };
    await page.route("**/api/flow/editor?**", async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...(await answer.json()), offerBulkMove: offer.on } });
    });
    await startEditing(page);
    await page.getByRole("tab", { name: "Flow" }).click();
    await page.locator('[data-field="roundCap"] input').fill("5");
    await page.locator("[data-publish]").click();
    const dialog = page.locator("[data-publish-dialog]");
    await page.getByLabel("What changed").fill("Five rounds");
    await soon(() => dialog.locator("[data-publish-now]").innerText()).toBe("Publish v2 and move 2");
    await recordOutcome(store, second.id, { outcome: "done" }, { actor: "claude" });
    await dialog.locator("[data-publish-now]").click();
    await soon(() => dialog.getByRole("alert").innerText()).toContain(`${second.ref} moved since you read it`);
    expect(detailOf(store).published!.number).toBe(1);
    expect(ticketFlowState(store.db, first.id)!.flowVersionId).toBe(detailOf(store).published!.versionId);
    // It is listed where it is now, and what was written stands.
    await dialog.locator('[data-move-choice="choose"]').click();
    await soon(() => dialog.locator(`[data-move-row="${second.ref}"]`).innerText()).toContain("Checks");
    expect(await page.getByLabel("What changed").inputValue()).toBe("Five rounds");
    await button(page, "Cancel").click();

    // `flows.offerBulkMove` off: nobody is moved unless they are asked for.
    offer.on = false;
    await page.reload();
    await editing(page).waitFor();
    await page.locator("[data-publish]").click();
    await dialog.locator("[data-move-summary]").waitFor();
    expect(await dialog.locator('[data-move-choice="none"]').getAttribute("aria-pressed")).toBe("true");
    await page.getByLabel("What changed").fill("Five rounds");
    expect(await dialog.locator("[data-publish-now]").innerText()).toBe("Publish v2");
    await page.keyboard.press("Control+Enter");
    await soon(() => page.locator("[data-published-notice]").innerText()).toContain("No ticket was moved.");
    expect(ticketFlowState(store.db, first.id)!.flowVersionId).not.toBe(detailOf(store).published!.versionId);
    expect(errors).toEqual([]);
    await close();
  });

  it("compares two versions, and brings an older one back as a draft", async () => {
    const { page, errors, store, close } = await open("versions");
    const flow = detailOf(store).id;
    const named = { ...oneLine, name: "Build and review" };
    publish(store, { ...named, fields: { ...named.fields, roundCap: 5 } }, { id: flow, note: "Five rounds" });
    publish(store, withStage("build", { name: "Make it" }, { ...named, fields: { ...named.fields, roundCap: 5 } }), { id: flow, note: "Build is Make it" });
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("v3");
    await button(page, "Versions").click();
    const sheet = page.locator("[data-versions-sheet]");
    await sheet.locator("[data-compared]").waitFor();
    await soon(() => sheet.evaluate((each) => each.getBoundingClientRect().width)).toBe(520);
    // The one agents follow, beside the one before it.
    expect(await sheet.locator("[data-compared]").getAttribute("data-compared")).toBe("2 3");
    await soon(() => sheet.innerText()).toContain("Make it: renamed from Build");
    expect(await sheet.locator('[data-version-row="3"]').innerText()).toMatch(/v3\s*Current\s*sam/);
    await sheet.getByLabel("Compare v3").uncheck();
    await sheet.getByLabel("Compare v1").check();
    await soon(() => sheet.locator("[data-compared]").getAttribute("data-compared")).toBe("1 2");
    await soon(() => sheet.innerText()).toContain("Round cap: 3 to 5");
    await soon(() => sheet.locator('[data-diff-line="add"]').innerText()).toContain('"roundCap": 5');
    await sheet.getByRole("button", { name: "Restore v1 as a draft" }).click();
    expect(await sheet.locator("[data-restoring]").innerText()).toContain("Agents keep following v3 until you publish.");
    await sheet.locator("[data-restoring]").getByRole("button", { name: /Restore v1/ }).click();
    await editing(page).waitFor();
    await soon(() => detailOf(store).draft?.stored).toBe(serializeFlow(named));
    expect(detailOf(store).published!.number).toBe(3);
    await soon(() => node(page, "build").innerText()).toContain("Build");
    // Published again, it is the version it was.
    await page.locator("[data-publish]").click();
    await soon(() => page.locator("[data-publish-dialog]").innerText()).toContain("Publish Build and review v1");
    expect(errors).toEqual([]);
    await close();
  });

  it("draws a proposal over the flow, and publishes it or turns it down", async () => {
    const { page: listed, store, close: done } = await open("proposal");
    const flow = detailOf(store).id;
    const propose = (id: string, note: string) => (writeFlows(store, {
      action: "propose", flow, note, stored: serializeFlow({
        ...oneLine, name: "Build and review", stages: [withStage("start", { outcomes: [path("pass", id)] }, oneLine).stages[0]!, { ...stage("agent", id, {}, [path("pass", "build")]), position: undefined } as Stage, ...oneLine.stages.slice(1)],
      }),
    }, { actor: "claude" }) as unknown as { proposal: { id: string } }).proposal.id;
    const refused = propose("plan", "Plan first");
    const taken = propose("reproduce", "Reproduce before fixing");
    await soon(() => listed.locator("[data-proposal-strip]").innerText()).toMatch(/claude proposes v2 of Build and review\. Reproduce before fixing/);
    await done();

    const { page, errors, close } = await open("proposal", `&workspace=proposal&flow=${flow}&proposal=${refused}`);
    const strip = page.locator(`[data-proposal-strip="${refused}"]`);
    await strip.waitFor();
    await soon(() => page.locator(".staple-flow-stage[data-added]").innerText()).toContain("Plan");
    expect(await page.locator("[data-proposal-view]").innerText()).toMatch(/Proposed changes[\s\S]*Stage added: Plan · Agent work · 1 gate[\s\S]*Claimed: pass goes to Plan, not Build[\s\S]*Plan first/);
    expect(await page.locator(".staple-flow-hint").innerText()).toBe("Showing the proposed v2. Agents follow v1.");
    await strip.getByRole("button", { name: "Dismiss" }).click();
    await page.getByLabel("Why (optional)").fill("Not now");
    await page.locator("[data-dismiss-proposal]").getByRole("button", { name: "Dismiss" }).click();
    await soon(() => detailOf(store).proposals.find(({ id }) => id === refused)!.decision).toMatchObject({ state: "dismissed", by: "Sam", note: "Not now" });

    // The next one that waits.
    await page.locator(`[data-proposal-strip="${taken}"]`).getByRole("button", { name: "Review and publish…" }).click();
    await soon(() => page.getByLabel("What changed").inputValue()).toBe("Reproduce before fixing");
    await page.locator("[data-publish-now]").click();
    await page.locator("[data-published-notice]").waitFor();
    expect(detailOf(store).proposals.find(({ id }) => id === taken)!.decision).toMatchObject({ state: "published", by: "Sam" });
    await soon(() => page.locator("[data-proposal-strip]").count()).toBe(0);
    await soon(() => page.locator("[data-flow-stage]").evaluateAll((all) => all.map((each) => each.getAttribute("data-flow-stage")))).toContain("reproduce");
    // The link is still good for saying what became of it.
    await page.goto(page.url().replace(/&proposal=[^&]*/, "") + `&proposal=${refused}`);
    await soon(() => page.locator("[data-proposal-answered]").innerText()).toMatch(/Sam dismissed that proposal .*Not now/);
    expect(errors).toEqual([]);
    await close();
  });

  it("opens a proposal made from an older version as a draft, and asks before one is replaced", async () => {
    const store = stores.get("stale")!;
    const flow = detailOf(store).id;
    const named = { ...oneLine, name: "Build and review" };
    writeFlows(store, { action: "propose", flow, note: "Two rounds", stored: serializeFlow({ ...named, fields: { ...named.fields, roundCap: 2 } }) }, { actor: "claude" });
    publish(store, { ...named, fields: { ...named.fields, roundCap: 6 } }, { id: flow, note: "Six" });
    writeFlows(store, { action: "draft", flow, stored: serializeFlow({ ...named, fields: { ...named.fields, roundCap: 9 } }), baseRevision: detailOf(store).revision }, SAM);
    const { page, errors, close } = await open("stale");
    const strip = page.locator("[data-proposal-strip][data-stale]");
    await strip.waitFor();
    expect(await strip.innerText()).toContain("v2 was published since");
    expect(await strip.getByRole("button", { name: "Review and publish…" }).count()).toBe(0);
    await strip.getByRole("button", { name: "Open as a draft…" }).click();
    expect(await question(page, "adopt").innerText()).toMatch(/This replaces the draft sam saved/);
    await button(page, "Replace the draft").click();
    await editing(page).waitFor();
    await soon(() => drafted(store).fields.roundCap).toBe(2);
    await page.getByRole("tab", { name: "Flow" }).click();
    await soon(() => page.locator('[data-field="roundCap"] input').inputValue()).toBe("2");
    expect(errors).toEqual([]);
    await close();
  });

  it("duplicates Staple's own to edit it, and applies nowhere until it is published", async () => {
    const { page, errors, store, close } = await open("copy");
    await page.locator('[data-flow-stage="work"]').click();
    expect(await button(page, "Edit").count()).toBe(0);
    await button(page, "Duplicate to edit").click();
    const dialog = page.locator("[data-new-flow-dialog]");
    await dialog.waitFor();
    expect(await dialog.evaluate((each) => each.getBoundingClientRect().width)).toBe(512);
    expect(await dialog.innerText()).toMatch(/Duplicate Staple default[\s\S]*Applies to\s*Nothing yet/);
    // The name is ready to be typed over.
    await page.keyboard.type("Bug fix");
    await dialog.getByLabel("Applies to").click();
    await page.getByRole("option", { name: "Task type: Bug" }).click();
    await button(page, "Create draft").click();
    await editing(page).waitFor();
    await soon(() => page.locator("[data-edit-strip]").innerText()).toContain("Editing a draft of Bug fix. No agent follows it until you publish.");
    expect(detailOf(store, "Bug fix")).toMatchObject({ published: null, appliesTo: [] });

    await soon(() => page.locator("[data-publish]").isEnabled()).toBe(true);
    await page.locator("[data-publish]").click();
    const publishing = page.locator("[data-publish-dialog]");
    await soon(() => publishing.locator("[data-applies-to]").innerText()).toContain("Task type: Bug");
    await page.getByLabel("What changed").fill("Ours now");
    await soon(() => publishing.locator("[data-publish-now]").isEnabled()).toBe(true);
    await publishing.locator("[data-publish-now]").click();
    await page.locator("[data-published-notice]").waitFor();
    expect(detailOf(store, "Bug fix").appliesTo).toEqual([{ kind: "kind", id: "bug" }]);

    // One never published goes with its draft.
    await page.locator("[data-flow-picker]").click();
    await page.getByRole("menuitem", { name: "New flow…" }).click();
    await dialog.getByLabel("Name").fill("A try");
    await button(page, "Create draft").click();
    await soon(() => page.locator("[data-edit-strip]").innerText()).toContain("A try");
    await button(page, "Discard").click();
    await button(page, "Discard draft").click();
    await soon(() => editing(page).count()).toBe(0);
    await soon(() => (readFlows(store, { action: "list" }) as { flows: { name: string }[] }).flows.map(({ name }) => name)).toEqual(["Staple default", "Bug fix"]);

    // A published one is put somewhere else at once, by itself.
    await page.locator("[data-flow-picker]").click();
    await page.getByRole("menuitem", { name: /Bug fix/ }).click();
    await startEditing(page);
    await page.getByRole("tab", { name: "Flow" }).click();
    await page.getByLabel("Applies to").click();
    await page.getByRole("option", { name: "Workspace default" }).click();
    expect(detailOf(store, "Bug fix").appliesTo).toEqual([{ kind: "kind", id: "bug" }]);
    await button(page, "Apply now").click();
    await soon(() => detailOf(store, "Bug fix").appliesTo).toEqual([{ kind: "workspace" }]);
    expect(detailOf(store, "Bug fix").draft).toBeNull();
    expect(errors).toEqual([]);
    await close();
  });

  it("is a list of stages on a phone, each a screen of fields that do not zoom", async () => {
    const { page, errors, store, close } = await open("phone", "", PHONE);
    await page.locator("[data-flow-menu]").tap();
    await page.getByRole("menuitem", { name: "Edit" }).tap();
    await page.locator("[data-flow-outline]").waitFor();
    expect(await page.locator("[data-flow-diagram]").count()).toBe(0);
    expect(await page.locator("[data-outline-stage]").evaluateAll((all) => all.map((each) => each.getAttribute("data-outline-stage")))).toEqual(["start", "build", "checks", "review", "approval", "finished"]);
    const sheet = page.locator('[data-sheet="flow-settings"]');
    /** The size of every field on the screen. */
    const sizes = () => sheet.locator('input:not([type="checkbox"]), textarea, [role="combobox"]').evaluateAll((all) => [...new Set(all.map((each) => getComputedStyle(each).fontSize))]);
    await page.locator('[data-outline-stage="review"]').tap();
    await sheet.waitFor();
    await soon(() => sheet.evaluate((each) => { const { x, y, width, height } = each.getBoundingClientRect(); return [x, y, width, height]; })).toEqual([0, 0, 390, 844]);
    expect(await sizes()).toEqual(["16px"]);
    await sheet.locator('[data-field="instructions"] textarea').fill("Read it twice.");
    await sheet.locator('[data-outcome-row="0"] button').first().tap();
    await sheet.locator("[data-outcome-form]").waitFor();
    expect(await sizes()).toEqual(["16px"]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // Back closes the screen, and what was typed stays.
    await page.goBack();
    await soon(() => sheet.count()).toBe(0);
    await editing(page).waitFor();
    await page.locator("[data-outline-flow]").tap();
    await sheet.waitFor();
    expect(await sizes()).toEqual(["16px"]);
    await sheet.getByRole("button", { name: "Save draft" }).tap();
    await soon(() => detailOf(store).draft !== null && at(drafted(store), "review").fields.instructions).toBe("Read it twice.");
    await sheet.getByRole("button", { name: "Done" }).tap();

    await button(page, "Add a stage").tap();
    await page.locator('[data-sheet="add-stage"] [data-palette-block="check"]').tap();
    await soon(() => sheet.innerText()).toContain("Check stage");
    await sheet.getByRole("button", { name: "Done" }).tap();
    await soon(() => page.locator('[data-outline-stage="check"]').innerText()).toContain("Command is required.");
    expect(await page.locator("[data-publish]").isDisabled()).toBe(true);
    await soon(() => sheet.count()).toBe(0);
    await page.goBack();
    await question(page, "leave").waitFor();
    await button(page, "Discard changes").tap();
    await soon(() => editing(page).count()).toBe(0);
    await soon(() => page.locator("[data-strip-stage]").count()).toBe(4);
    expect(errors).toEqual([]);
    await close();
  });

  it("saves what a newer Staple wrote byte for byte", async () => {
    const { page, errors, store, close } = await open("newer");
    const kept = ['{ "kind":"vote",  "id":"vote","name":"Vote","fields":{"quorum":[1.0]},"outcomes":[] }', '{"kind":"signed",  "fields":{"by":1.50}}', '{"kind":"moon","fields":{"phase":"full"} }'] as const;
    const stored = serializeFlow(withStage("build", { outcomes: [path("pass", "review", { name: "done", when: [{ kind: "label", fields: { match: "has", label: "x" } }] }), path("pass", "checks", { name: "done" })] }, { ...oneLine, name: "Build and review" }))
      .replace('"stages":[', `"stages":[${kept[0]},`).replace('"gates":[{"fields":{},"kind":"worklog-current"}],"id":"build"', `"gates":[{"fields":{},"kind":"worklog-current"},${kept[1]}],"id":"build"`).replace('"when":[{', `"when":[${kept[2]},{`);
    writeFlows(store, { action: "draft", flow: detailOf(store).id, stored, baseRevision: detailOf(store).revision }, SAM);
    await startEditing(page);
    await soon(() => page.locator("[data-edit-strip]").innerText()).toContain("Saved");
    await page.locator('[data-flow-stage="vote"]').click();
    await page.locator("[data-kept]").waitFor();
    expect(await page.locator("[data-stage-form] :is(input, textarea)").count()).toBe(0);
    await page.locator('[data-flow-stage="build"]').click();
    await page.locator('[data-field="instructions"] textarea').fill("Changed");
    await button(page, "Save draft").click();
    await soon(() => detailOf(store).draft!.stored).toContain('"instructions":"Changed"');
    for (const source of kept) expect(detailOf(store).draft!.stored).toContain(source);
    expect(await page.locator("[data-publish]").isDisabled()).toBe(true);
    expect(errors).toEqual([]);
    await close();
  });

  it("asks whichever way another page, workspace or flow is gone to, and before the tab is closed", async () => {
    const store = stores.get("routes")!;
    const project = store.projects().create({ name: "Docs site" }, "setup").id;
    publish(store, { ...oneLine, name: "Bug fix" }, { scope: "kind:bug" });
    const { page, errors, close } = await open("routes", `&flow=${detailOf(store).id}`);
    const dirty = async (to: Page) => {
      await startEditing(to);
      await to.locator('[data-flow-stage="build"]').click();
      await to.locator('[data-field="instructions"] textarea').fill("Unsaved");
      await soon(() => to.locator("[data-edit-strip]").innerText()).toContain("1 change");
    };
    await dirty(page);
    const palette = async (words: string) => {
      await page.keyboard.press("Control+k");
      await page.locator("[data-palette-list]").waitFor();
      await page.keyboard.type(words);
      await page.getByRole("option", { name: words }).first().waitFor();
      await page.keyboard.press("Enter");
    };
    const flowOption = async (name: RegExp) => {
      await page.locator("[data-flow-picker]").click();
      await page.getByRole("menuitem", { name }).click();
    };
    const routes: Record<string, () => Promise<unknown>> = {
      "the rail's Tasks": () => page.locator('[data-nav-item="view:tree"]').click(),
      "the rail's Queue": () => page.locator('[data-nav-item="view:queue"]').click(),
      "Flows itself": () => page.locator('[data-nav-item="view:flows"]').click(),
      "a project": () => page.locator(`[data-nav-project="${project}"]`).click(),
      "the palette's Tasks": () => palette("Go to Tasks"),
      "the palette's Graph": () => palette("Go to Graph"),
      "Settings' workspaces": () => page.evaluate(() => window.dispatchEvent(new CustomEvent("staple:open-workspaces-page"))),
      "another workspace": async () => { await page.locator('[data-workspace-switcher="head"]').click(); await page.locator('[data-workspace-option="copy"]').click(); },
      "another flow": () => flowOption(/Bug fix/),
    };
    const address = () => ["ws", "view", "mode", "flow"].map((name) => param(page, name));
    const before = address();
    for (const [name, go] of Object.entries(routes)) {
      await go();
      await question(page, "leave").waitFor().catch(() => { throw new Error(`${name} asked nothing`); });
      expect(address(), name).toEqual(before);
      await question(page, "leave").getByRole("button", { name: "Keep editing" }).click();
      await question(page, "leave").waitFor({ state: "detached" });
      expect(await page.locator('[data-field="instructions"] textarea').inputValue(), name).toBe("Unsaved");
      // No part of the step was taken: a project declined does not narrow Tasks from behind. What is kept of the lists is written a quarter of a second late.
      if (name === "a project") await page.waitForTimeout(600);
      expect(await page.evaluate((id) => Object.values(localStorage).filter((value) => value.includes(id)), project), name).toEqual([]);
    }
    // The tab is the browser's to ask about, with something to lose and without.
    let asked = 0;
    page.on("dialog", (dialog) => { asked += dialog.type() === "beforeunload" ? 1 : 0; void dialog.dismiss(); });
    await page.close({ runBeforeUnload: true });
    await soon(() => asked).toBe(1);
    // Answered, it goes where it was asked to, all of it.
    await routes["a project"]!();
    await question(page, "leave").getByRole("button", { name: "Discard changes" }).click();
    await soon(() => param(page, "view")).toBe("tasks");
    await soon(() => param(page, "project")).toBe(project);
    expect(detailOf(store).draft).toBeNull();
    expect(errors).toEqual([]);
    await close();

    const phone = await open("routes", `&flow=${detailOf(store).id}`, PHONE);
    await phone.page.locator("[data-flow-menu]").tap();
    await phone.page.getByRole("menuitem", { name: "Edit" }).tap();
    await phone.page.locator('[data-outline-stage="build"]').tap();
    await phone.page.locator('[data-field="instructions"] textarea').fill("Unsaved");
    await button(phone.page, "Done").tap();
    await phone.page.locator('[data-sheet="flow-settings"]').waitFor({ state: "detached" });
    for (const tab of ["tree", "queue"]) {
      await phone.page.locator(`[data-view-tab="${tab}"]`).tap();
      await question(phone.page, "leave").waitFor();
      await phone.page.getByRole("button", { name: "Keep editing" }).tap();
      await question(phone.page, "leave").waitFor({ state: "detached" });
    }
    expect(param(phone.page, "view")).toBe("flows");
    await phone.close();

    // On All workspaces the page has a workspace of its own.
    const all = await open("", `&workspace=routes&flow=${detailOf(store).id}`);
    await dirty(all.page);
    await all.page.locator("[data-flows-workspace]").click();
    await all.page.locator('[data-flows-workspace-option="shared"]').click();
    await question(all.page, "leave").waitFor();
    expect(param(all.page, "workspace")).toBe("routes");
    await all.page.getByRole("button", { name: "Discard changes" }).click();
    await soon(() => param(all.page, "workspace")).toBe("shared");
    expect(all.errors).toEqual([]);
    await all.close();
  });

  it("keeps a draft on the version it was begun from until it takes the newer one in, and names what both changed", async () => {
    const { page, errors, store, close } = await open("older");
    const flow = detailOf(store).id;
    const named = { ...oneLine, name: "Build and review" };
    const told = (instructions: string, over: Flow = named) => withStage("build", { fields: { instructions, suggestedAgent: "" } }, over);
    writeFlows(store, { action: "draft", flow, stored: serializeFlow(told("The draft's", { ...named, fields: { ...named.fields, roundCap: 7 } })), baseRevision: detailOf(store).revision }, SAM);
    const { proposal } = writeFlows(store, { action: "propose", flow, note: "Build is Make it", stored: serializeFlow(withStage("build", { name: "Make it" }, told("Theirs"))) }, { actor: "claude" }) as unknown as { proposal: { id: string } };
    await startEditing(page);
    await soon(() => page.locator("[data-publish]").isEnabled()).toBe(true);
    // Published while the draft is open, by nobody who touched the draft.
    writeFlows(store, { action: "publish", flow, proposal: proposal.id, note: "Theirs", baseRevision: detailOf(store).revision }, SAM);
    const strip = page.locator("[data-older-draft]");
    await soon(() => strip.innerText()).toContain("This draft starts from v1; v2 was published since.");
    expect(await page.locator("[data-publish]").isDisabled()).toBe(true);
    await strip.getByRole("button", { name: "What v2 changed" }).click();
    expect(await strip.innerText()).toContain("Make it: renamed from Build; what the agent is told changed");

    // Saved again it is still the older one: nothing v2 changed is taken back by a save.
    await page.getByRole("tab", { name: "Flow" }).click();
    await page.locator('[data-field="escalationOwner"] input').fill("kim");
    await page.keyboard.press("Control+s");
    await soon(() => drafted(store).fields.escalationOwner).toBe("kim");
    expect(detailOf(store).draft!.stale).toBe(true);
    await strip.waitFor();

    await strip.getByRole("button", { name: "Update the draft" }).click();
    const clashes = page.locator("[data-draft-clashes]");
    expect(await clashes.innerText()).toMatch(/The draft is on v2 now\.[\s\S]*Make it: Both changed What the agent is told\. The draft's is kept\./);
    expect(await page.locator("[data-flow-flag]").allInnerTexts()).toEqual(["v2 changed this too"]);
    await clashes.getByRole("button", { name: "Make it" }).click();
    expect(await page.locator("[data-clash]").innerText()).toContain("v2 changed this stage too.");
    // Undone, it is the older draft again.
    await page.keyboard.press("Control+z");
    await strip.waitFor();
    await page.keyboard.press("Control+Shift+z");
    await soon(() => strip.count()).toBe(0);
    await clashes.getByRole("button", { name: "Looks right" }).click();
    await soon(() => page.locator("[data-flow-flag]").count()).toBe(0);
    await button(page, "Save draft").click();
    await soon(() => detailOf(store).draft!.stale).toBe(false);
    const flowNow = drafted(store);
    expect(flowNow.fields).toMatchObject({ roundCap: 7, escalationOwner: "kim" });
    expect(at(flowNow, "build")).toMatchObject({ name: "Make it", fields: { instructions: "The draft's" } });
    await soon(() => page.locator("[data-publish]").isEnabled()).toBe(true);

    // One published behind the open dialog is named as what it is.
    await page.locator("[data-publish]").click();
    await page.getByLabel("What changed").fill("Mine");
    await soon(() => page.locator("[data-publish-now]").isEnabled()).toBe(true);
    await page.route("**/api/flow/write", (route) => route.fulfill({ status: 409, json: { code: "revision_conflict", message: "older", detail: { flowId: flow, baseVersionId: "fv_1", headVersionId: "fv_2" } } }));
    await page.locator("[data-publish-now]").click();
    await soon(() => page.locator("[data-publish-dialog]").getByRole("alert").innerText()).toContain("Another version was published since this draft was begun. Nothing was published.");
    expect(errors).toEqual([]);
    await close();
  });

  it("gives a new stage no id a version had, so a ticket left at the old one is asked about", async () => {
    const { page, errors, store, close } = await open("reuse");
    const flow = detailOf(store).id;
    const named = { ...oneLine, name: "Build and review" };
    // v2 has Check beside Checks, and a ticket stops there. v3 drops it.
    const second = { ...stage("check", "check", { command: "npm run lint" }, [path("pass", "checks")]), position: undefined } as Stage;
    const withCheck = { ...named, stages: named.stages.flatMap((each) => (each.id === "build" ? [withStage("build", { outcomes: [path("pass", "check", { name: "done" })] }, named).stages[1]!, second] : [each])) };
    publish(store, withCheck, { id: flow, note: "Lint too" });
    const ticket = claim(store, "At the lint");
    await recordOutcome(store, ticket.id, { outcome: "done" }, { actor: "claude" });
    expect(ticketFlowState(store.db, ticket.id)!.flowStage).toBe("check");
    publish(store, { ...named, fields: { ...named.fields, roundCap: 4 } }, { id: flow, note: "No lint" });
    // v4 gets another check, for something else.
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("v3");
    await startEditing(page);
    await page.locator('[data-flow-stage="build"]').click();
    await page.locator('[data-palette-block="check"]').click();
    const form = page.locator('[data-stage-form="check-2"]');
    await form.waitFor();
    await form.locator('[data-field="command"] input').fill("npm run e2e");
    await form.getByRole("button", { name: "Add outcome" }).click();
    await page.locator('[data-add-entry="pass"]').click();
    await page.locator('[data-outcome-form] [data-field="to"] [role="combobox"]').click();
    await page.getByRole("option", { name: "Checks", exact: true }).click();
    await page.locator('[data-flow-stage="build"]').click();
    await page.locator('[data-goes-to="0"]').click();
    await page.getByRole("option", { name: "Check 2", exact: true }).click();
    await page.locator("[data-publish]").click();
    const lost = page.locator('[data-move-group="Check"]');
    await soon(() => lost.innerText()).toContain(`${ticket.ref} is at Check, which v4 does not have.`);
    await page.getByLabel("What changed").fill("End to end");
    expect(await page.locator("[data-publish-now]").isDisabled()).toBe(true);
    await lost.locator('[role="combobox"]').click();
    await page.getByRole("option", { name: "Build", exact: true }).click();
    await page.locator("[data-publish-now]").click();
    await page.locator("[data-published-notice]").waitFor();
    expect(ticketFlowState(store.db, ticket.id)!.flowStage).toBe("build");
    // The note is in the way of nothing once something is opened.
    await page.locator('[data-flow-stage="build"]').click();
    await soon(() => page.locator("[data-published-notice]").count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("says a flow was removed elsewhere, and keeps the work on it as a new one", async () => {
    const { page, errors, store, close } = await open("removed");
    await startEditing(page);
    await page.locator('[data-flow-stage="build"]').click();
    await page.locator('[data-field="instructions"] textarea').fill("Mine");
    const old = detailOf(store).id;
    writeFlows(store, { action: "remove", flow: old }, SAM);
    await question(page, "gone").waitFor();
    expect(await question(page, "gone").innerText()).toMatch(/Build and review was removed on another device[\s\S]*1 change nobody saved/);
    await button(page, "Keep it as a new flow").click();
    await soon(() => page.locator("[data-edit-strip]").innerText()).toContain("Editing a draft of Build and review. No agent follows it until you publish.");
    expect(detailOf(store).id).not.toBe(old);
    expect(at(drafted(store), "build").fields.instructions).toBe("Mine");

    // Never published, it goes with its draft and with what was proposed for it, which is answered.
    const { proposal } = writeFlows(store, { action: "propose", flow: detailOf(store).id, note: "Four rounds", stored: serializeFlow({ ...oneLine, name: "Build and review", fields: { ...oneLine.fields, roundCap: 4 } }) }, { actor: "claude" }) as unknown as { proposal: { id: string } };
    const mine = detailOf(store).id;
    await page.waitForTimeout(100);
    await button(page, "Discard").click();
    await soon(() => question(page, "discard").innerText()).toContain("the flow goes with it. So does what claude proposed for it, which is dismissed.");
    // Published behind the question, it is not removed.
    const parts = { flow: mine, note: "Behind", proposal: proposal.id };
    await page.route("**/api/flow/write", async (route) => {
      writeFlows(store, { action: "publish", ...parts, baseRevision: detailOf(store, mine).revision }, SAM);
      await route.continue();
    }, { times: 1 });
    await button(page, "Discard draft").click();
    await question(page, "conflict").waitFor();
    expect(detailOf(store, mine)).toMatchObject({ retired: false, published: { number: 1 } });
    await button(page, "Reload it").click();
    await soon(() => page.locator("[data-edit-strip]").innerText()).toContain("Agents follow v1");
    expect(errors).toEqual([]);
    await close();
  });

  it("dismisses what was proposed for a flow discarded before it was published, saying why", async () => {
    const { page, errors, store, close } = await open("shared");
    const { flow } = writeFlows(store, { action: "duplicate", flow: "staple-default", name: "A try" }, SAM) as { flow: { id: string } };
    const { proposal } = writeFlows(store, { action: "propose", flow: flow.id, note: "Four rounds", stored: serializeFlow({ ...oneLine, name: "A try" }) }, { actor: "claude" }) as unknown as { proposal: { id: string } };
    await page.locator("[data-flow-picker]").click();
    await page.getByRole("menuitem", { name: /A try/ }).click();
    await startEditing(page);
    await button(page, "Discard").click();
    await soon(() => question(page, "discard").innerText()).toContain("claude proposed");
    await button(page, "Discard draft").click();
    await soon(() => detailOf(store, flow.id)).toMatchObject({ retired: true, proposals: [{ id: proposal.id, decision: { state: "dismissed", by: "Sam", note: "Its draft was discarded, and the flow was never published." } }] });
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("Build and review");
    expect(errors).toEqual([]);
    await close();
  });

  it("asks before a version brought back takes the place of what is unsaved, and shows it", async () => {
    const { page, errors, store, close } = await open("typing");
    const flow = detailOf(store).id;
    const named = { ...oneLine, name: "Build and review" };
    publish(store, withStage("build", { fields: { instructions: "Second", suggestedAgent: "" } }, named), { id: flow, note: "Two" });
    writeFlows(store, { action: "draft", flow, stored: serializeFlow(withStage("build", { fields: { instructions: "Drafted", suggestedAgent: "" } }, named)), baseRevision: detailOf(store).revision }, SAM);
    await soon(() => page.locator("[data-flow-picker]").innerText()).toContain("v2");
    await startEditing(page);
    await page.locator('[data-flow-stage="build"]').click();
    const told = page.locator('[data-field="instructions"] textarea');
    await soon(() => told.inputValue()).toBe("Drafted");
    await told.fill("Unsaved");
    await page.locator("[data-flow-menu]").click();
    await page.getByRole("menuitem", { name: "Versions" }).click();
    await page.getByRole("button", { name: "Restore v1 as a draft" }).click();
    const foot = page.locator("[data-restoring]");
    expect(await foot.innerText()).toMatch(/This replaces the draft saved[\s\S]*Your 1 change nobody saved goes too\./);
    await foot.getByRole("button", { name: "Cancel" }).click();
    expect(at(drafted(store), "build").fields.instructions).toBe("Drafted");
    await page.getByRole("button", { name: "Restore v1 as a draft" }).click();
    await foot.getByRole("button", { name: "Discard my changes and restore v1" }).click();
    await soon(() => told.inputValue()).toBe("Work on the branch.");
    expect(await page.locator("[data-unsaved]").count()).toBe(0);
    await told.fill("After it");
    await button(page, "Save draft").click();
    await soon(() => at(drafted(store), "build").fields.instructions).toBe("After it");
    expect(await question(page, "conflict").count()).toBe(0);

    // What is typed as it is being published goes nowhere, rather than into nothing.
    await told.fill("Published");
    let free = () => {};
    const held = new Promise<void>((done) => { free = done; });
    await page.route("**/api/flow/write", async (route) => { await held; await route.continue(); });
    await page.locator("[data-publish]").click();
    await page.locator("[inert] [data-edit-panel]").waitFor();
    await page.keyboard.type(" and more");
    await page.keyboard.press("Control+z");
    expect(await told.inputValue()).toBe("Published");
    free();
    const dialog = page.locator("[data-publish-dialog]");
    await dialog.waitFor();
    // Nothing else is in the way: only the note is missing.
    await soon(() => dialog.innerText()).toContain("Write what changed to publish.");
    expect(await dialog.locator("[data-publish-now]").isDisabled()).toBe(true);
    await page.getByLabel("What changed").fill("   ");
    expect(await dialog.locator("[data-publish-now]").isDisabled()).toBe(true);
    await button(page, "Cancel").click();
    await soon(() => page.locator("[inert] [data-edit-panel]").count()).toBe(0);
    await told.fill("Free again");
    expect(await told.inputValue()).toBe("Free again");
    expect(errors).toEqual([]);
    await close();
  });

  it("takes a number as it is typed, a name no ticket has, and Delete on the canvas alone", async () => {
    const { page, errors, store, close } = await open("names");
    await startEditing(page);
    await page.getByRole("tab", { name: "Flow" }).click();
    const cap = page.locator('[data-field="roundCap"] input');
    await cap.fill("");
    expect(await cap.inputValue()).toBe("");
    expect(await problems(page)).toBe("0");
    await cap.pressSequentially("1e999");
    expect(await page.locator("[data-flow-tab]").count()).toBe(1);
    await cap.fill("40");
    expect(await page.locator('[data-field="roundCap"] [data-field-problem]').count()).toBe(0);
    await cap.blur();
    expect(await page.locator('[data-field="roundCap"]').innerText()).toContain("Round cap is a whole number from 1 to 20.");
    await cap.fill("");
    await cap.blur();
    expect(await cap.inputValue()).toBe("40");
    await cap.fill("12");
    await cap.blur();
    await soon(() => problems(page)).toBe("0");

    const name = page.locator("[data-flow-name]");
    for (const taken of ["2026", "NAM-3", "I-4", "Staple default"]) {
      await name.fill(taken);
      expect(await name.getAttribute("aria-invalid"), taken).toBe("true");
      expect(await page.locator("[data-publish]").isDisabled(), taken).toBe(true);
      // In the words the save refuses it with.
      const said = await page.locator('[data-field="name"] [data-field-problem]').innerText();
      await button(page, "Save draft").click();
      await soon(() => page.locator("[data-edit-strip]").getByRole("alert").innerText()).toBe(said);
    }
    await name.fill("Ours");
    await soon(() => problems(page)).toBe("0");

    const stages = () => page.locator("[data-flow-stage]").count();
    const all = await stages();
    await page.locator('[data-flow-stage="review"]').click();
    for (const key of ["Backspace", "Delete"]) {
      await button(page, "Remove stage").focus();
      await page.keyboard.press(key);
      expect(await stages(), key).toBe(all);
    }
    await page.locator('[data-flow-stage="review"]').focus();
    await page.keyboard.press("Delete");
    await soon(stages).toBe(all - 1);
    await page.keyboard.press("Control+z");
    await soon(stages).toBe(all);
    expect(detailOf(store).draft).toBeNull();
    expect(errors).toEqual([]);
    await close();
  });

  it("says in the body of the publish dialog what each way of moving tickets asks, and scrolls it on a phone", async () => {
    // Fourteen: five begun before any flow applied, five at a stage the draft drops, four at stages it keeps.
    const store = stores.get("moves")!;
    const before = Array.from({ length: 5 }, (_, at) => claim(store, `Begun early ${at}`));
    const named = { ...oneLine, name: "Build and review" };
    const flow = publish(store, named, { scope: "workspace" });
    const dropped = Array.from({ length: 5 }, (_, at) => claim(store, `At checks ${at}`));
    for (const { id } of dropped) await recordOutcome(store, id, { outcome: "done" }, { actor: "claude" });
    const kept = Array.from({ length: 4 }, (_, at) => claim(store, `Being built ${at}`));
    const without = withStage("build", { outcomes: [path("pass", "review", { name: "done" })] }, named);
    writeFlows(store, { action: "draft", flow, stored: serializeFlow({ ...without, stages: without.stages.filter(({ id }) => id !== "checks") }), baseRevision: detailOf(store).revision }, SAM);

    // As tall as a phone's browser leaves it.
    for (const options of [{ ...PHONE, viewport: { width: 390, height: 664 } }, DESK]) {
      const { page, errors, close } = await open("moves", "&mode=edit", options);
      const width = options.viewport!.width;
      await page.locator("[data-publish]").click();
      const dialog = page.locator("[data-publish-dialog]");
      await dialog.locator("[data-move-summary]").waitFor();
      await page.getByLabel("What changed").fill("Checks fold into the build.");
      const now = dialog.locator("[data-publish-now]");
      const state = async () => [await now.innerText(), await now.isEnabled()];
      const choose = (id: string) => dialog.locator(`[data-move-choice="${id}"]`).click();
      const pick = async (selector: string, option: string) => {
        await dialog.locator(selector).click();
        await page.getByRole("option", { name: option, exact: true }).click();
      };
      /** Nothing under the tickets' heading is cut: each box shows all it holds, and the footer stands at the foot. */
      const whole = () => dialog.evaluate((each) => {
        const foot = each.querySelector("[data-publish-footer]")!.getBoundingClientRect();
        const edge = each.getBoundingClientRect();
        // What a focus or a script would shift the whole dialog by.
        each.scrollTop = 500;
        const shifted = each.scrollTop;
        each.scrollTop = 0;
        const boxes = [...each.querySelectorAll<HTMLElement>("[data-move-summary], [data-move-group], [data-move-guide], [data-move-list]")];
        return { shifted, foot: Math.round(edge.bottom - foot.bottom) <= 1, cut: boxes.filter((box) => box.scrollHeight - box.clientHeight > 1).length, least: Math.min(...boxes.map((box) => box.clientHeight)) };
      });
      const fine = { shifted: 0, foot: true, cut: 0, least: expect.any(Number) };

      expect(await dialog.locator("[data-publish-footer]").evaluate((foot) => [...foot.childNodes].map((each) => [each.nodeName, each.textContent])), String(width)).toEqual([["BUTTON", "Cancel"], ["BUTTON", "Publish v2 and move 14"]]);
      // All: a line, and one question for each reason a ticket has no stage to keep.
      expect(await dialog.locator("[data-move-summary]").innerText()).toBe("14 active tickets move to v2.");
      expect(await dialog.locator("[data-move-row]").count()).toBe(0);
      expect((await dialog.locator("[data-move-group]").allInnerTexts()).map((words) => words.split("\n")[0])).toEqual(["5 began before this flow applied, so they have no stage yet.", "5 are at Checks, which v2 does not have."]);
      expect(await state()).toEqual(["Publish v2 and move 14", false]);
      expect(await whole()).toEqual(fine);
      await pick('[data-move-group=""] [role="combobox"]', "Review");
      expect(await state()).toEqual(["Publish v2 and move 14", false]);
      await pick('[data-move-group="Checks"] [role="combobox"]', "Build");
      expect(await state()).toEqual(["Publish v2 and move 14", true]);

      // None: a line.
      await choose("none");
      expect(await dialog.locator("[data-move-summary]").innerText()).toBe("They stay as they are.");
      expect(await state()).toEqual(["Publish v2", true]);
      expect(await whole()).toEqual(fine);

      // Choose: what was said for all of them stands, and the list is as tall as its tickets.
      await choose("choose");
      expect(await state()).toEqual(["Publish v2 and move 14", true]);
      await pick(`[data-move-version="${before[0]!.ref}"]`, "Leave as it is");
      expect([await dialog.locator("[data-move-guide]").innerText(), await state()]).toEqual(["13 move to v2, 1 stays.", ["Publish v2 and move 13", true]]);
      expect((await dialog.locator("[data-move-list]").boundingBox())!.height).toBeGreaterThan(14 * 50);
      expect(await whole()).toEqual(fine);
      // The last of them can be read above the footer.
      const last = dialog.locator(`[data-move-row="${kept[3]!.ref}"]`);
      // Wheeled there, which only what a person can scroll follows.
      const list = (await dialog.locator("[data-move-choice='choose']").boundingBox())!;
      await page.mouse.move(list.x, Math.min(list.y, 500));
      await page.mouse.wheel(0, 5000);
      await soon(() => last.evaluate((row) => row.getBoundingClientRect().bottom <= row.closest("[data-publish-dialog]")!.querySelector("[data-publish-footer]")!.getBoundingClientRect().top)).toBe(true);
      if (width < 768) {
        expect(await dialog.evaluate((each) => { const { x, y, width, height } = each.getBoundingClientRect(); return [x, y, width, height]; })).toEqual([0, 0, 390, 664]);
        expect(await dialog.locator('[role="combobox"], textarea').evaluateAll((all) => [...new Set(all.map((each) => getComputedStyle(each).fontSize))])).toEqual(["16px"]);
      }

      // Opened afresh, those with no stage to keep wait to be asked.
      await button(page, "Cancel").click();
      await page.locator("[data-publish]").click();
      await dialog.locator("[data-move-summary]").waitFor();
      await page.getByLabel("What changed").fill("Checks fold into the build.");
      await choose("choose");
      expect([await dialog.locator("[data-move-guide]").innerText(), await state()]).toEqual(["10 still need a version.", ["Publish v2 and move 4", false]]);
      expect(errors).toEqual([]);
      await close();
    }
  });
});
