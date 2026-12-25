/// <reference lib="dom" />
/**
 * Retract and Restore on a ticket's Activity, in the built page: a reason is asked for, the
 * comment leaves the list, Show retracted brings it back into view with who, when and why, and
 * Restore puts it back. A refusal stays in the dialog, and with the experiment off neither
 * button is drawn while Show retracted still is.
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

const reason = browserSkipReason("ui-comment-retraction");

let browser: Browser;
let ui: UiHandle;
let home: string;
let store: WorkspaceStore;

const flag = (on: boolean) => store.setSetting("labs.retraction", on, "sam", { via: "settings" });

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-ui-comment-retraction-"));
  process.env.STAPLE_HOME = home;
  const ws = initWorkspace({ global: true, slug: "app" });
  store = ws.store;
  updateConfig(home, { humanName: "Pat Example" });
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

async function activity(ref: string, viewport: { width: number; height: number }): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  const page = await context.newPage();
  const origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  await page.goto(`${origin}/?ws=app&issue=${ref}&token=${ui.token}`);
  await page.getByRole("tab", { name: /^Activity/ }).click({ timeout: 10_000 });
  await page.locator("[data-activity-composer]").first().waitFor({ timeout: 10_000 });
  return { page, close: () => context.close() };
}

describe.skipIf(Boolean(reason))("a comment's Retract and Restore", () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    it(`retracts with a reason, shows it on request and restores it at ${viewport.width}px`, async () => {
      flag(true);
      const issue = store.createIssue({ title: `Tidy the cache at ${viewport.width}` });
      const wrong = store.addComment(issue.id, "The cache is safe to delete", "bot", "agent");
      store.addComment(issue.id, "Looking at the cache", "bot", "agent");
      const { page, close } = await activity(issue.identifier, viewport);
      try {
        const row = page.locator('[data-timeline-kind="comment"]', { hasText: "safe to delete" });
        await row.getByRole("button", { name: "Retract" }).click();
        const dialog = page.getByRole("dialog", { name: "Retract this comment?" });
        const field = dialog.getByLabel("Reason");
        expect(await dialog.getByRole("button", { name: "Retract" }).isDisabled()).toBe(true);
        if (viewport.width < 768) expect(await field.evaluate((element) => getComputedStyle(element).fontSize)).toBe("16px");
        await field.fill("It holds the live prices");
        await dialog.getByRole("button", { name: "Retract" }).click();
        await dialog.waitFor({ state: "detached" });
        await row.waitFor({ state: "detached" });
        expect(store.retractedOutput(issue.id).comments).toMatchObject([{ id: wrong.id, retractedBy: "Pat Example", retractionReason: "It holds the live prices" }]);

        await page.getByRole("button", { name: "Show retracted" }).click();
        await row.waitFor();
        expect(await row.innerText()).toMatch(/retracted.*Retracted by Pat Example .*: It holds the live prices/s);
        await row.getByRole("button", { name: "Restore" }).click();
        await page.getByRole("button", { name: "Show retracted" }).waitFor({ state: "detached" });
        await row.getByRole("button", { name: "Retract" }).waitFor();
        expect(store.listComments(issue.id).map((comment) => comment.id)).toContain(wrong.id);

        // Nothing was left to show, so the next retraction hides its comment again.
        await row.getByRole("button", { name: "Retract" }).click();
        expect(await dialog.locator("[data-gate-may-stand]").count()).toBe(0);
        await field.fill("Wrong after all");
        await dialog.getByRole("button", { name: "Retract" }).click();
        await page.locator('[data-activity-retracted][aria-pressed="false"]').waitFor();
        expect(await row.count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      } finally {
        await close();
      }
    }, 60_000);
  }

  it("keeps a refusal in the dialog, and draws neither button while the experiment is off", async () => {
    flag(true);
    const epic = store.createIssue({ title: "Release" });
    store.createIssue({ title: "One", parent: epic.id });
    const wrong = store.addComment(epic.id, "Ship on Friday", "bot", "agent");
    store.retractComment(wrong.id, { reason: "a guess", person: { via: "cli" } }, "Pat Example");
    store.gateIssue(epic.id, { owner: "vp", comment: "Ready for you" }, "bot");
    store.requestChanges(epic.id, { comment: "Rename the button" }, "vp");
    const open = await activity(epic.identifier, { width: 1440, height: 900 });
    try {
      await open.page.locator('[data-timeline-kind="comment"]', { hasText: "Rename the button" }).getByRole("button", { name: "Retract" }).click();
      const dialog = open.page.getByRole("dialog", { name: "Retract this comment?" });
      await dialog.getByLabel("Reason").fill("changed my mind");
      await dialog.getByRole("button", { name: "Retract" }).click();
      await dialog.getByRole("alert").waitFor();
      expect(await dialog.getByRole("alert").innerText()).toContain("records vp's decision");
      expect(await dialog.locator("[data-gate-may-stand]").count()).toBe(0);
      await dialog.getByRole("button", { name: "Cancel" }).click();

      // One nothing marks as a decision's: warned first, then retracted.
      await open.page.locator('[data-timeline-kind="comment"]', { hasText: "Ready for you" }).getByRole("button", { name: "Retract" }).click();
      expect(await dialog.locator("[data-gate-may-stand]").innerText()).toContain("the decision stays");
      await dialog.getByLabel("Reason").fill("it was not ready");
      await dialog.getByRole("button", { name: "Retract" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(store.retractedOutput(epic.id).comments.map((comment) => comment.body)).toContain("Ready for you");
    } finally {
      await open.close();
    }
    flag(false);
    const off = await activity(epic.identifier, { width: 1440, height: 900 });
    try {
      await off.page.getByRole("button", { name: "Show retracted" }).click();
      await off.page.locator("[data-retracted]", { hasText: "Ship on Friday" }).waitFor();
      expect(await off.page.locator("[data-comment-retract], [data-comment-restore]").count()).toBe(0);
    } finally {
      await off.close();
    }
  }, 60_000);
});
