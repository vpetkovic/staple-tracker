/// <reference lib="dom" />
/**
 * Retract their work…, in the built page: an actor's name on a ticket's Activity opens the menu, and
 * the dialog shows everything they wrote from the day of that line on, what stays and what nothing
 * reverses, asks for a reason and takes all of it back. What is in the way is named and can be left
 * standing; what changed meanwhile is shown again; and with the experiment off a name is a name.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const reason = browserSkipReason("ui-actor-retraction");
const PERSON = "Pat Example";

let browser: Browser;
let ui: UiHandle;
let home: string;
let store: WorkspaceStore;

const flag = (on: boolean) => store.setSetting("labs.retraction", on, "sam", { via: "settings" });

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-ui-actor-retraction-"));
  process.env.STAPLE_HOME = home;
  store = initWorkspace({ global: true, slug: "app" }).store;
  updateConfig(home, { humanName: PERSON });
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

/** What a bot of its own left on the person's ticket and beside it. */
function mess(bot: string) {
  const ours = store.createIssue({ title: `Send receipts by email (${bot})`, createdBy: PERSON });
  store.putDocument(ours.id, "notes", "Use the new template.", { author: PERSON });
  const junk = store.createIssue({ title: `Delete the cache (${bot})`, createdBy: bot });
  const started = store.createIssue({ title: `Rewrite the parser (${bot})`, createdBy: bot });
  store.addComment(ours.id, "The cache is safe to delete.", bot, "agent");
  store.putDocument(ours.id, "notes", "Use the old template.", { author: bot });
  store.setEstimate(ours.id, 3600, bot);
  return { ours, junk, started };
}

async function activity(ref: string, viewport: { width: number; height: number }): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  const page = await context.newPage();
  const origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  await page.goto(`${origin}/?ws=app&issue=${ref}&token=${ui.token}`);
  await page.getByRole("tab", { name: /^Activity/ }).click({ timeout: 10_000 });
  await page.locator("[data-activity-composer]").first().waitFor({ timeout: 10_000 });
  return { page, close: () => context.close() };
}

describe.skipIf(Boolean(reason))("an actor's name on Activity", () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    it(`opens the preview of everything they wrote and takes it back at ${viewport.width}px`, async () => {
      flag(true);
      const bot = `stray-${viewport.width}`;
      const { ours, junk, started } = mess(bot);
      const { page, close } = await activity(ours.identifier, viewport);
      try {
        const row = page.locator('[data-timeline-kind="comment"]', { hasText: "safe to delete" });
        // A name that opens a menu is no taller than one that does not: the line keeps its height under a finger.
        expect(await page.locator(`[data-timeline-kind="revision"] [data-actor-menu="${bot}"]`).first().evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(26);
        await row.locator(`[data-actor-menu="${bot}"]`).click();
        await page.getByRole("menuitem", { name: "Retract their work…" }).click();
        const dialog = page.getByRole("dialog", { name: `Retract what ${bot} wrote?` });
        await dialog.locator('[data-retract-list="records"]').waitFor();
        const text = await dialog.innerText();
        for (const said of ["Voids 2 records", junk.identifier, "Retracts 1 comment", "“The cache is safe to delete.”", "Takes back 1 document", "back to revision 1", "1 other change to put right by hand", "this device's event log"]) {
          expect(text).toContain(said);
        }
        const confirm = dialog.locator("[data-retract-confirm]");
        expect(await confirm.isDisabled()).toBe(true);
        if (viewport.width < 768) {
          for (const field of ["[data-retract-since]", "[data-retract-until]", "[data-retract-reason]"]) {
            expect(await dialog.locator(field).evaluate((element) => getComputedStyle(element).fontSize), field).toBe("16px");
          }
        }
        await dialog.locator("[data-retract-reason]").fill("It misread the brief");

        // Somebody took one up meanwhile: read again, named, and left standing.
        store.checkoutIssue(started.id, "carol");
        await confirm.click();
        await dialog.locator("[data-retract-problem]").waitFor();
        expect(await dialog.locator("[data-retract-problem]").innerText()).toContain("changed while you were reading");
        await dialog.locator("[data-retract-blockers]").waitFor();
        expect(await dialog.locator("[data-retract-blockers]").innerText()).toContain("is checked out by carol");
        expect(await confirm.count()).toBe(0);
        expect(store.getIssue(junk.id).voided).toBeFalsy();
        await dialog.locator("[data-retract-leave]").click();
        await confirm.waitFor();
        expect(await dialog.locator("[data-retract-except]").innerText()).toContain(started.identifier);
        expect(await dialog.locator("[data-retract-reason]").inputValue()).toBe("It misread the brief");
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("[data-retract-confirm]")!.disabled);
        await confirm.click();

        const done = page.locator('[data-retract-actor="done"]');
        await done.waitFor();
        expect(await done.innerText()).toContain("Voided 1 record");
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        await done.getByRole("button", { name: "Done" }).click();
        await row.waitFor({ state: "detached" });
        expect(store.getIssue(junk.id).voided).toMatchObject({ by: PERSON, reason: "It misread the brief" });
        expect(store.getIssue(started.id).voided).toBeFalsy();
        expect(store.getDocument(ours.id, "notes")).toMatchObject({ body: "Use the new template.", author: PERSON });
      } finally {
        await close();
      }
    }, 60_000);
  }

  it("says what others wrote is hidden with it, and that what is on a scaffold's tasks is not given back", async () => {
    flag(true);
    const { ours, junk } = mess("scaffolder");
    store.addComment(junk.id, "I need this one", "mira", "agent");
    const plan = store.plan();
    const { id } = plan.capture({ title: "Checkout", maturity: "shaped", plan: READY_PLAN }, PERSON, { person: { via: "cli" } });
    plan.scaffold(id, plan.scaffoldPreview(id).fingerprint, "scaffolder", { person: { via: "cli" } });
    const { page, close } = await activity(ours.identifier, { width: 1440, height: 900 });
    try {
      await page.locator('[data-timeline-kind="comment"] [data-actor-menu="scaffolder"]').click();
      await page.getByRole("menuitem", { name: "Retract their work…" }).click();
      const dialog = page.locator("[data-retract-actor]");
      await dialog.locator('[data-retract-list="hidden"]').waitFor();
      expect(await dialog.locator('[data-retract-list="hidden"]').innerText()).toContain(`${junk.identifier} mira's comment “I need this one”`);
      expect(await dialog.locator('[data-retract-list="removes"]').innerText()).toMatch(/of theirs on the scaffold's tasks go with them and do not come back/);
      expect(await dialog.innerText()).toContain("Each can be restored on its own; a scaffold is made again instead.");
    } finally {
      await close();
    }
  }, 60_000);

  it("offers to leave standing only what that clears, and says what the rest needs", async () => {
    flag(true);
    const { ours, junk, started } = mess("mixed");
    const plan = store.plan();
    const { id } = plan.capture({ title: "Search", maturity: "exploring", plan: { goal: "Find things" } }, PERSON, { person: { via: "cli" } });
    plan.update(id, { plan: { goal: "Lose things" } }, "mixed", {});
    plan.update(id, { maturity: "dropped" }, PERSON, { person: { via: "cli" } });
    store.checkoutIssue(started.id, "carol");
    const { page, close } = await activity(ours.identifier, { width: 390, height: 844 });
    try {
      await page.locator('[data-timeline-kind="comment"] [data-actor-menu="mixed"]').click();
      await page.getByRole("menuitem", { name: "Retract their work…" }).click();
      const blockers = page.locator("[data-retract-blockers]");
      await blockers.waitFor();
      expect(await blockers.innerText()).toContain("First: change its document goal by hand");
      const leave = page.locator("[data-retract-leave]");
      expect(await leave.innerText()).toBe(`Leave ${started.identifier} standing`);
      await leave.click();
      await leave.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.querySelector("[data-retract-blockers]")?.closest("[aria-busy]")?.getAttribute("aria-busy") === "false");
      expect(await blockers.innerText()).toContain("Search");
      expect(await blockers.innerText()).not.toContain(started.identifier);
      expect(await page.locator("[data-retract-except]").innerText()).toContain(started.identifier);
      expect(await page.locator("[data-retract-confirm]").count()).toBe(0);
      expect(store.getIssue(junk.id).voided).toBeFalsy();
    } finally {
      await close();
    }
  }, 60_000);

  it("reads the window again as its fields change, and says when it holds nothing", async () => {
    flag(true);
    const { ours } = mess("windowed");
    const { page, close } = await activity(ours.identifier, { width: 1440, height: 900 });
    try {
      // From an event's line as from a comment's.
      await page.locator('[data-timeline-kind="revision"] [data-actor-menu="windowed"]').first().click();
      await page.getByRole("menuitem", { name: "Retract their work…" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.locator('[data-retract-list="records"]').waitFor();
      await dialog.locator("[data-retract-since]").fill("2020-01-01T00:00");
      await dialog.locator("[data-retract-until]").fill("2020-01-02T00:00");
      await dialog.locator("[data-retract-nothing]").waitFor();
      expect(await dialog.locator("[data-retract-confirm], [data-retract-reason]").count()).toBe(0);
      await dialog.locator("[data-retract-until]").fill("2019-01-02T00:00");
      expect(await dialog.getByRole("alert").innerText()).toContain("ends");
      await dialog.locator("[data-retract-since]").fill("");
      await page.waitForFunction(() => document.querySelector("[data-retract-problem]")?.textContent === "Say from when.");
      await dialog.locator("[data-retract-until]").fill("");
      await dialog.locator("[data-retract-since]").fill("2020-01-01T00:00");
      await dialog.locator('[data-retract-list="records"]').waitFor();
    } finally {
      await close();
    }
  }, 60_000);

  it("is only a name while the experiment is off", async () => {
    const { ours } = mess("quiet");
    flag(false);
    const { page, close } = await activity(ours.identifier, { width: 1440, height: 900 });
    try {
      await page.locator('[data-timeline-kind="comment"]', { hasText: "quiet" }).waitFor();
      expect(await page.locator("[data-actor-menu]").count()).toBe(0);
    } finally {
      await close();
    }
  }, 60_000);
});
