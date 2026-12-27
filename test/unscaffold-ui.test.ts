/// <reference lib="dom" />
/**
 * Undoing a scaffold as a person clicks it in the web UI: ⋯ → Undo scaffold… on the epic reads what
 * it would take, asks for a reason and undoes it; the same address then shows the idea, ready to
 * scaffold again, on a desk and on a phone. A voided task says so and offers no Restore. Off, the
 * experiment hides the action.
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

const VP = "Ada Person";
const PERSON = { person: { via: "cli" } } as const;

describe.skipIf(Boolean(browserSkipReason("unscaffold-ui")))("Undo scaffold in the web UI", () => {
  let home: string;
  let store: WorkspaceStore;
  let ui: UiHandle;
  let browser: Browser;

  const previousHome = process.env.STAPLE_HOME;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "undo-page-"));
    process.env.STAPLE_HOME = home;
    updateConfig(home, { humanName: VP });
    store = initWorkspace({ global: true, slug: "app" }).store;
    store.setSetting("labs.retraction", true, VP, { via: "settings" });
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

  function scaffolded(title: string) {
    const plan = store.plan();
    const { id, number } = plan.capture({ title, maturity: "shaped", plan: READY_PLAN }, VP, PERSON);
    plan.scaffold(id, plan.scaffoldPreview(id).fingerprint, "agent", PERSON);
    return { id, number: number!, epic: store.getIssue(id).identifier, tasks: store.listIssues({ parent: id }) };
  }

  async function open(ref: string, viewport = { width: 1280, height: 900 }): Promise<Page> {
    const page = await browser.newPage({ viewport });
    // The page and its server share this process with the other suites of the shard.
    page.setDefaultTimeout(20_000);
    await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?ws=app&issue=${ref}&token=${ui.token}`);
    await page.locator("[data-detail-header]").waitFor();
    return page;
  }

  const askUndo = async (page: Page) => {
    await page.locator("[data-overflow-menu]").first().click();
    await page.locator('[data-action="unscaffold"]').click();
    return page.locator("[data-unscaffold-dialog]");
  };

  it("undoes it for a reason, and the same address shows the idea ready to scaffold again", async () => {
    const { id, number, epic, tasks } = scaffolded("Checkout");
    const page = await open(epic);
    const dialog = await askUndo(page);
    await dialog.getByText(`${tasks[0]!.identifier} ${tasks[0]!.title}`).waitFor();
    expect(await dialog.innerText()).toContain(`${epic} Checkout is the idea ${number} again`);
    const confirm = dialog.locator("[data-unscaffold-confirm]");
    expect(await confirm.isDisabled()).toBe(true);
    await dialog.getByLabel("Reason").fill("Wrong breakdown");
    // A task moves before the person confirms: read again, not undone unseen.
    store.updateIssue(tasks[0]!.id, { status: "todo" }, "agent");
    await confirm.click();
    await dialog.locator("[data-unscaffold-problem]").waitFor();
    expect(await dialog.locator("[data-unscaffold-problem]").innerText()).toContain("changed while you were reading");
    expect(store.getIssue(id).kind).toBe("epic");
    await confirm.click();
    await dialog.waitFor({ state: "hidden" });

    await page.locator(`[data-detail-idea="${id}"]`).waitFor();
    expect(await page.locator('[data-plan-action="scaffold"]').count()).toBeGreaterThan(0);
    expect(store.getIssue(id)).toMatchObject({ kind: "idea", identifier: number });
    expect(store.getIssue(tasks[0]!.id).voided).toMatchObject({ by: VP, reason: "Wrong breakdown", root: id });
    await page.close();

    const gone = await open(tasks[0]!.identifier);
    const notice = gone.locator("[data-voided]");
    expect(await notice.innerText()).toContain(`Its scaffold was undone. Scaffold ${number} again to make this task afresh.`);
    expect(await gone.locator('[data-action="restore"]').count()).toBe(0);
    await gone.close();
  }, 60_000);

  it("names what stops it and offers no way past it", async () => {
    const { epic, tasks } = scaffolded("Being worked on");
    store.checkoutIssue(tasks[0]!.id, "bot");
    const page = await open(epic);
    const dialog = await askUndo(page);
    await dialog.getByText(/is checked out by bot/).waitFor();
    expect(await dialog.locator("[data-unscaffold-confirm]").count()).toBe(0);
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await dialog.waitFor({ state: "hidden" });
    await page.close();
  }, 60_000);

  it("works from a phone without the page zooming or scrolling sideways", async () => {
    const { id, epic } = scaffolded("From a phone");
    const page = await open(epic, { width: 390, height: 844 });
    const dialog = await askUndo(page);
    const reason = dialog.getByLabel("Reason");
    await reason.waitFor();
    expect(await reason.evaluate((node) => getComputedStyle(node).fontSize)).toBe("16px");
    await reason.fill("Not ready");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await dialog.locator("[data-unscaffold-confirm]").click();
    await page.locator(`[data-detail-idea="${id}"]`).waitFor();
    expect(store.getIssue(id).kind).toBe("idea");
    await page.close();
  }, 60_000);

  it("is offered only on an epic Scaffold made, and only while the experiment is on", async () => {
    const { epic } = scaffolded("Off");
    const plain = store.createIssue({ title: "Plain epic", kind: "epic" });
    const offered = async (ref: string) => {
      const page = await open(ref);
      await page.locator("[data-overflow-menu]").first().click();
      await page.locator('[data-action="copy-id"]').waitFor();
      const count = await page.locator('[data-action="unscaffold"]').count();
      await page.close();
      return count;
    };
    expect([await offered(epic), await offered(plain.identifier)]).toEqual([1, 0]);
    store.setSetting("labs.retraction", false, VP, { via: "settings" });
    try {
      expect(await offered(epic)).toBe(0);
    } finally {
      store.setSetting("labs.retraction", true, VP, { via: "settings" });
    }
  }, 60_000);
});
