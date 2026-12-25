/// <reference lib="dom" />
/**
 * Void and Restore as a person clicks them in the web UI: ⋯ → Void… reads what it would take, asks
 * for a reason and voids; the record then says who voided it and offers Restore, on a desk and on a
 * phone. Off, the experiment hides both and leaves the mark.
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

const PERSON = "Ada Person";

describe.skipIf(Boolean(browserSkipReason("void-ui")))("Void and Restore in the web UI", () => {
  let home: string;
  let store: WorkspaceStore;
  let ui: UiHandle;
  let browser: Browser;

  const previousHome = process.env.STAPLE_HOME;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "void-page-"));
    process.env.STAPLE_HOME = home;
    updateConfig(home, { humanName: PERSON });
    store = initWorkspace({ global: true, slug: "app" }).store;
    store.setSetting("labs.retraction", true, PERSON, { via: "settings" });
    ui = startUiServer({ port: 0, hub: true });
    await once(ui.server, "listening");
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    ui?.close();
    store?.db.close();
    if (previousHome === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });

  async function open(ref: string, viewport = { width: 1280, height: 900 }): Promise<Page> {
    const page = await browser.newPage({ viewport });
    // The page and its server share this process with the other suites of the shard.
    page.setDefaultTimeout(20_000);
    await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?ws=app&issue=${ref}&token=${ui.token}`);
    await page.locator("[data-detail-header]").waitFor();
    return page;
  }

  const askVoid = async (page: Page) => {
    await page.locator("[data-overflow-menu], [data-plan-overflow]").first().click();
    await page.locator('[data-action="void"]').click();
    return page.locator("[data-void-dialog]");
  };

  it("voids an epic with everything under it for a reason, and restores it", async () => {
    const epic = store.createIssue({ title: "Scaffolded twice", kind: "epic" });
    const child = store.createIssue({ title: "Same task again", parent: epic.id, status: "todo" });
    const waits = store.createIssue({ title: "Waits on the copy" });
    store.setBlockedBy(waits.id, [child.id], "agent");
    const page = await open(epic.identifier);
    const dialog = await askVoid(page);
    await dialog.getByText(`${child.identifier} Same task again`).waitFor();
    expect(await dialog.innerText()).toContain(`${waits.identifier} no longer waits on ${child.identifier}`);
    const confirm = dialog.locator("[data-void-confirm]");
    expect(await confirm.innerText()).toBe("Void 2 records");
    expect(await confirm.isDisabled()).toBe(true);
    await dialog.getByLabel("Reason").fill("Filed twice");
    // Something is filed under it before the person confirms: read again, not voided unseen.
    const late = store.createIssue({ title: "Filed meanwhile", parent: epic.id });
    await confirm.click();
    await dialog.getByText(`${late.identifier} Filed meanwhile`).waitFor();
    expect(await dialog.locator("[data-void-problem]").innerText()).toContain("changed while you were reading");
    expect(store.getIssue(epic.id).voided).toBeUndefined();
    await confirm.click();
    await dialog.waitFor({ state: "hidden" });

    const notice = page.locator("[data-voided]");
    await notice.waitFor();
    expect(await notice.innerText()).toMatch(/Voided by Ada Person[\s\S]*Filed twice/);
    expect(store.getIssue(child.id).voided).toMatchObject({ by: PERSON, reason: "Filed twice", root: epic.id });
    expect(await page.locator('[data-action="primary"]').count()).toBe(0);

    // Opened by its own link, the child names the record it was voided with and restores that.
    const under = await open(child.identifier);
    expect(await under.locator("[data-voided]").innerText()).toContain(`with ${epic.identifier}`);
    await under.getByRole("button", { name: `Restore ${epic.identifier}` }).click();
    await under.locator("[data-voided]").waitFor({ state: "detached" });
    expect(store.getIssue(child.id)).toMatchObject({ status: "todo" });
    expect(store.blockersOf(waits.id).map((row) => row.id)).toEqual([child.id]);
    await page.close();
    await under.close();
  }, 60_000);

  it("names what stops a void and offers no way past it", async () => {
    const held = store.createIssue({ title: "Being worked on" });
    store.checkoutIssue(held.id, "bot");
    const page = await open(held.identifier);
    const dialog = await askVoid(page);
    await dialog.getByText(/is checked out by bot/).waitFor();
    expect(await dialog.locator("[data-void-confirm]").count()).toBe(0);
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await dialog.waitFor({ state: "hidden" });
    await page.close();
  }, 60_000);

  it("voids an idea from a phone without the page zooming or scrolling sideways", async () => {
    const idea = store.plan().capture({ title: "Not an idea" }, "agent");
    const page = await open(idea.number!, { width: 390, height: 844 });
    const dialog = await askVoid(page);
    const reason = dialog.getByLabel("Reason");
    await reason.waitFor();
    expect(await reason.evaluate((node) => getComputedStyle(node).fontSize)).toBe("16px");
    await reason.fill("A test capture");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await dialog.locator("[data-void-confirm]").click();
    await page.locator("[data-voided]").waitFor();
    expect(store.getIssue(idea.id).voided).toMatchObject({ by: PERSON, reason: "A test capture" });
    expect(await page.locator("[data-plan-primary]").count()).toBe(0);
    await page.close();
  }, 60_000);

  it("offers neither while the experiment is off, and still says it was voided", async () => {
    const wrong = store.createIssue({ title: "Voided before" });
    const right = store.createIssue({ title: "Never voided" });
    store.voids().void(wrong.id, { reason: "Filed twice" }, PERSON, { person: { via: "cli" } });
    store.setSetting("labs.retraction", false, PERSON, { via: "settings" });
    try {
      const page = await open(right.identifier);
      await page.locator("[data-overflow-menu]").click();
      await page.locator('[data-action="copy-id"]').waitFor();
      expect(await page.locator('[data-action="void"]').count()).toBe(0);
      await page.close();
      const voided = await open(wrong.identifier);
      expect(await voided.locator("[data-voided]").innerText()).toContain("turn on Retract mistaken output");
      expect(await voided.locator('[data-action="restore"]').count()).toBe(0);
      await voided.close();
    } finally {
      store.setSetting("labs.retraction", true, PERSON, { via: "settings" });
    }
  }, 60_000);
});
