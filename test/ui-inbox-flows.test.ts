/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * ANSWERING WHAT A FLOW LEAVES TO A PERSON, IN THE INBOX — in a real browser, against the real server
 * and the built app: the keys of an open row, the note a send back needs, where the focus is once a row
 * has left, and a field a phone does not zoom into. `views/attention/flow-in-place.test.tsx` has what is drawn.
 *
 * Skipped, saying why, without a built bundle or a Chromium. Everything is scratch: STAPLE_HOME is a temp
 * dir, the server is in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import { stageHistory } from "../src/core/flow-records.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { buildAndReview, path, withStage } from "./flow-fixtures.js";

const reason = browserSkipReason("ui-inbox-flows");
const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
let home: string;
let ui: UiHandle;
let store: WorkspaceStore;
let browser: Browser;
let page: Page;
let errors: string[];

const DESK = { viewport: { width: 1280, height: 860 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

function publish(flow: Flow, scope: string): string {
  const write = (action: string, command: object): any => writeFlows(store, { action, ...command }, SAM);
  const copy = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: copy.id, stored: serializeFlow(flow), baseRevision: copy.revision }).flow;
  write("publish", { flow: copy.id, note: "First", baseRevision: revision, scope });
  return copy.id;
}
/** A ticket at the person's stage. */
async function atApproval(title: string, kind = "task"): Promise<{ id: string; ref: string }> {
  const { id, identifier: ref } = store.createIssue({ title, kind });
  store.checkoutIssue(id, "bot");
  writeCheckpoint(store, id, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
  for (const outcome of ["done", "pass"]) await recordOutcome(store, id, { outcome }, { actor: "bot" });
  return { id, ref };
}
async function open(device: typeof DESK | typeof PHONE): Promise<void> {
  const context = await browser.newContext(device);
  page = await context.newPage();
  errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?view=inbox&token=${ui.token}`, { waitUntil: "networkidle" });
  await page.locator("[data-attention-row]").first().waitFor();
}
const row = (ref: string) => page.locator(`[data-attention-kind="stage_reached"][data-identifier="${ref}"]`);
const focused = () => page.evaluate(() => {
  const element = document.activeElement as HTMLElement | null;
  return element?.dataset.identifier ?? (element === document.body ? "body" : element?.tagName.toLowerCase());
});
const last = (id: string) => stageHistory(store.db, id).at(-1)!;
const field = () => page.getByLabel("What needs to change");

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-inbox-flows-"));
  process.env.STAPLE_HOME = home;
  const ws = initWorkspace({ global: true, slug: "box" });
  store = ws.store;
  publish(buildAndReview, "workspace");
  publish(withStage("approval", { outcomes: [path("merged", "finished"), path("pass", "finished", { name: "ship" }), path("pass", "build", { name: "rework" }), path("send_back", "build")] }), "kind:bug");
  ui = startUiServer({ port: 0, hub: false, db: ws.dbPath });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  ui?.close();
  store?.db.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

describe.skipIf(Boolean(reason))("a ticket at your stage", () => {
  let tickets: Array<{ id: string; ref: string }>;
  beforeEach(async () => {
    tickets = [];
    for (const title of ["First", "Second", "Third", "Fourth"]) tickets.push(await atApproval(`${title} ${Math.random()}`));
  });
  afterEach(async () => {
    await page?.context().close();
    for (const { id } of tickets) if (!store.isResolvedStatus(store.getIssue(id).status)) store.updateIssue(id, { status: "done" }, "sam");
    expect(errors).toEqual([]);
  });

  it("is approved with a and sent back with s and a note, and leaves the focus on the row that takes its place", async () => {
    await open(DESK);
    const [first, second, third, fourth] = tickets as [typeof tickets[0], typeof tickets[0], typeof tickets[0], typeof tickets[0]];
    // Closed, neither key does anything.
    await row(first.ref).focus();
    await page.keyboard.press("a");
    await page.keyboard.press("s");
    expect(await page.locator("[data-attention-flow]").count()).toBe(0);
    expect(last(first.id).toStage).toBe("approval");

    // The first of the list: the next one had the tab stop before it had the focus.
    await page.keyboard.press("ArrowRight");
    await page.locator("[data-attention-flow]").waitFor();
    await page.keyboard.press("a");
    await row(first.ref).waitFor({ state: "detached" });
    await expect.poll(focused).toBe(second.ref);
    expect(last(first.id)).toMatchObject({ outcome: "pass", toStage: "finished", detail: { person: "ui" } });

    // One in the middle, sent from the field, which goes with its row.
    await row(third.ref).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("s");
    await expect.poll(focused).toBe("input");
    await page.keyboard.press("Enter");
    expect(await page.getByRole("alert").innerText()).toBe("A note is needed to send it back.");
    expect(await focused()).toBe("input");
    expect(last(third.id).toStage).toBe("approval");
    await page.keyboard.type("Name the columns");
    await page.keyboard.press("Enter");
    await row(third.ref).waitFor({ state: "detached" });
    await expect.poll(focused).toBe(fourth.ref);
    expect(last(third.id)).toMatchObject({ outcome: "send_back", note: "Name the columns", toStage: "build" });
  }, 60_000);

  it("puts the note away with Escape, back on the button that opened it", async () => {
    await open(DESK);
    await row(tickets[1]!.ref).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("s");
    await field().fill("Not this");
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Send back to Build…");
    expect(await field().count()).toBe(0);
  }, 60_000);

  it("has no key that approves it where its stage has more than one way to", async () => {
    const bug = await atApproval(`Several ways ${Math.random()}`, "bug");
    tickets.push(bug);
    await open(DESK);
    await row(bug.ref).focus();
    await page.keyboard.press("ArrowRight");
    await page.locator("[data-attention-flow]").waitFor();
    await page.keyboard.press("a");
    // The keys are the row's: s is there, and shows that a was heard and did nothing.
    await page.keyboard.press("s");
    await field().waitFor();
    expect(last(bug.id).toStage).toBe("approval");
    await page.getByRole("button", { name: "Approve as ship" }).click();
    await row(bug.ref).waitFor({ state: "detached" });
    expect(last(bug.id)).toMatchObject({ outcome: "ship" });
  }, 60_000);

  it("has a note a phone does not zoom into, with its buttons in view", async () => {
    // As much of it as a keyboard leaves.
    await open({ ...PHONE, viewport: { width: 390, height: 480 } });
    const { ref } = tickets[1]!;
    await row(ref).tap({ position: { x: 60, y: 14 } });
    const opener = page.getByRole("button", { name: "Send back to Build…" });
    // Room under it for the field and no more.
    await opener.evaluate((element) => {
      const list = element.closest("[data-attention-view]")!;
      list.scrollTop += element.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom + 84;
    });
    await opener.tap();
    await field().waitFor();
    expect(await field().evaluate((element) => getComputedStyle(element).fontSize)).toBe("16px");
    const list = page.locator("[data-attention-view]");
    const [send, shown] = [await page.getByRole("button", { name: "Send back", exact: true }).boundingBox(), await list.boundingBox()];
    expect(send!.y + send!.height).toBeLessThanOrEqual(Math.ceil(shown!.y + shown!.height));
  }, 60_000);
});
