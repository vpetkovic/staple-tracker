/// <reference lib="dom" />
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { Hub } from "../src/core/hub.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { selectDetailTab } from "./fixtures/detail-tabs.js";

const skipBrowser = Boolean(browserSkipReason("ui-relate"));
let sharedBrowser: Browser | undefined;

beforeAll(async () => {
  if (!skipBrowser) sharedBrowser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await sharedBrowser?.close();
});

it.skipIf(skipBrowser)("relates tickets by effect on desktop and phone", async () => {
  const home = mkdtempSync(join(tmpdir(), "relate-page-"));
  process.env.STAPLE_HOME = home;
  updateConfig(home, { labs: { unifiedWorkflow: true } });
  const app = initWorkspace({ global: true, slug: "app" }).store;
  const sdk = initWorkspace({ global: true, slug: "sdk" }).store;
  for (const store of [app, sdk]) store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const task = app.createIssue({ title: "Ship the app" });
  const other = app.createIssue({ title: "Review fonts" });
  const api = sdk.createIssue({ title: "Publish SDK" });
  const goal = sdk.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Works offline"] });
  sdk.milestones().addMember(goal.id, task.identifier, {}, "sam");
  const ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  const context = await sharedBrowser!.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const open = async (ref: string) => {
      await page.goto("http://127.0.0.1:" + (ui.server.address() as AddressInfo).port + "/?ws=app&issue=" + ref + "&token=" + ui.token);
      await selectDetailTab(page, "relations");
    };
    await open(task.identifier);
    const lens = (name: "Map" | "List") =>
      page.getByRole("group", { name: "Connections view" }).getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog", { name: "Relate", exact: true });
    const launch = () => page.getByRole("button", { name: "Relate", exact: true }).click();
    const save = async () => {
      await dialog.getByRole("button", { name: "Relate", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
    };
    await page.keyboard.press("r");
    await dialog.getByRole("radio").first().waitFor();
    expect(await dialog.getByRole("radio").count()).toBe(4);
    expect(await dialog.getByText("Related", { exact: true }).count()).toBe(0);
    await page.keyboard.press("2");
    expect(await dialog.getByRole("radio", { name: /Contract/ }).isChecked()).toBe(true);
    const filter = dialog.getByRole("combobox", { name: "Workspace" });
    expect(await dialog.locator("select").count()).toBe(0);
    expect(await filter.getAttribute("data-slot")).toBe("select-trigger");
    expect(await filter.evaluate(el => getComputedStyle(el).height)).toBe("36px");
    await filter.press("1");
    await filter.click();
    await page.getByRole("option", { name: "sdk" }).waitFor();
    await page.keyboard.press("1");
    await page.keyboard.press("x");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.getByRole("listbox").waitFor({ state: "hidden" });
    expect(await dialog.getByRole("radio", { name: /Contract/ }).isChecked()).toBe(true);
    expect(await dialog.getByText("Ship the app", { exact: true }).isVisible()).toBe(true);
    expect(await dialog.getByRole("button", { name: "Swap" }).count()).toBe(0);
    expect(await dialog.getByRole("button", { name: "Relate", exact: true }).isDisabled()).toBe(true);
    await filter.click();
    await page.getByRole("option", { name: "sdk" }).click();
    expect(await dialog.getByRole("button", { name: /Review fonts/ }).count()).toBe(0);
    await dialog.getByRole("button", { name: /Publish SDK/ }).click();
    await dialog.getByText(/Not agreed yet/).first().waitFor();
    await save();
    await page.getByRole("region", { name: "Uses", exact: true }).getByText("Publish SDK", { exact: true }).waitFor();
    expect(await page.getByRole("region", { name: "Waiting on" }).count()).toBe(0);
    await page.getByText("Waiting for a contract agreement", { exact: true }).waitFor();
    await lens("Map").click();
    const map = page.locator('[data-graph-scope="ticket"]');
    await map.locator(".react-flow__node").filter({ hasText: "Publish SDK" }).waitFor();
    await map.locator("[data-graph-list-toggle]").click();
    const card = map.getByTestId("graph-list");
    expect((await card.boundingBox())!.height).toBeLessThan(150);
    expect(await card.evaluate(el => getComputedStyle(el).overflowY)).toBe("visible");
    await lens("List").click();
    await page.setViewportSize({ width: 390, height: 844 });
    await launch();
    await dialog.getByRole("radio", { name: /Verified with/ }).check();
    await dialog.getByRole("button", { name: /Works offline/ }).click();
    expect(await dialog.getByRole("button", { name: "Swap" }).count()).toBe(0);
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await save();
    await page.getByRole("region", { name: "Verified with" }).getByText("Works offline", { exact: true }).waitFor();
    expect(sdk.milestones().get(goal.id).checkpointLinks).toMatchObject([{ issueId: task.id }]);
    await lens("Map").click();
    const pill = map.locator(".react-flow__node-checkpoint");
    await pill.waitFor();
    await expect.poll(() => pill.evaluate(node =>
      node.getBoundingClientRect().right <= node.closest(".react-flow")!.getBoundingClientRect().right),
      { timeout: 3000 }).toBe(true);
    await lens("List").click();
    await launch();
    await dialog.getByRole("radio", { name: /May affect/ }).check();
    await dialog.getByRole("button", { name: /Review fonts/ }).click();
    await dialog.getByRole("button", { name: "Swap" }).click();
    await save();
    await page.getByRole("region", { name: "May affect", exact: true }).getByText("Review fonts", { exact: true }).waitFor();
    const menu = async (name: string, action: string) => {
      await page.getByRole("button", { name: "Actions for " + name, exact: true }).click();
      await page.getByRole("menuitem", { name: action }).click();
    };
    await menu("checkpoint 1", "Remove relation");
    await page.getByRole("region", { name: "Verified with" }).waitFor({ state: "hidden" });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toBeUndefined();
    await menu(other.identifier, "Change relation");
    await dialog.getByRole("radio", { name: /Blocks/ }).check();
    await dialog.getByRole("button", { name: "Change to Blocks" }).click();
    await page.getByRole("region", { name: "Holding up" }).getByText("Review fonts").waitFor();
    await launch();
    await dialog.getByRole("button", { name: /Review fonts/ }).click();
    await dialog.getByRole("alert").filter({ hasText: /cycle|loop/i }).waitFor();
    expect(await dialog.getByRole("button", { name: "Relate", exact: true }).isDisabled()).toBe(true);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await open(other.identifier);
    await page.getByRole("region", { name: "Waiting on" }).getByText("Ship the app").waitFor();
    await launch();
    await dialog.getByRole("radio", { name: /May affect/ }).check();
    await dialog.getByRole("button", { name: /Ship the app/ }).click();
    await dialog.getByRole("button", { name: "Change to May affect" }).click();
    await page.getByRole("region", { name: "May be affected by" }).waitFor();
    await launch();
    expect(await dialog.getByRole("radio", { name: /Verified with/ }).isDisabled()).toBe(true);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await menu(task.identifier, "Remove relation");
    await page.getByRole("region", { name: "May be affected by" }).waitFor({ state: "hidden" });
    await launch();
    await dialog.getByRole("radio", { name: /Contract/ }).check();
    await dialog.getByRole("button", { name: /Publish SDK/ }).click();
    await dialog.getByRole("button", { name: "Agree contract" }).click();
    const agreement = page.locator("[data-source-dialog]");
    await agreement.getByRole("button", { name: "Manual" }).click();
    await agreement.getByRole("button", { name: "Agree", exact: true }).click();
    await dialog.getByText(/Agreed. This contract/).waitFor();
    await save();
    await page.getByRole("region", { name: "Uses", exact: true }).getByText(/Agreed.*Manual/).waitFor();
    app.setSetting("labs.coordination", false, "sam", { via: "settings" });
    await open(task.identifier);
    await page.getByRole("region", { name: "Uses", exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Relate", exact: true }).count()).toBe(0);
  } finally {
    await context.close();
    ui.close();
    app.db.close();
    sdk.db.close();
    delete process.env.STAPLE_HOME;
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);

it.skipIf(skipBrowser).each([
  "milestone selection", "unavailable blocker", "producer Labs off", "producer disabled during agreement", "shortcut while a popover is open",
])("handles %s in Connections", async scenario => {
  const home = mkdtempSync(join(tmpdir(), "relate-guard-"));
  process.env.STAPLE_HOME = home;
  updateConfig(home, { labs: { unifiedWorkflow: true } });
  const app = initWorkspace({ global: true, slug: "app" }).store;
  const sdk = initWorkspace({ global: true, slug: "sdk" }).store;
  app.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const task = app.createIssue({ title: "Ship app" });
  const producer = sdk.createIssue({ title: "Publish API" });
  const goal = app.createIssue({ title: "Release", kind: "milestone" });
  if (scenario === "producer disabled during agreement") {
    sdk.setSetting("labs.coordination", true, "sam", { via: "settings" });
    app.relation("set", { type: "contract", producer: producer.identifier, consumer: task.id });
  }
  if (scenario === "unavailable blocker") {
    app.relation("set", { type: "blocks", producer: producer.identifier, consumer: task.id });
    const hub = Hub.open();
    try { hub.unregister("sdk"); } finally { hub.close(); }
  }
  const ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  const context = await sharedBrowser!.newContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const ref = scenario === "milestone selection" ? goal.identifier : task.identifier;
    await page.goto("http://127.0.0.1:" + (ui.server.address() as AddressInfo).port + "/?ws=app&issue=" + ref + "&token=" + ui.token);
    await selectDetailTab(page, "relations");
    const launch = page.getByRole("button", { name: "Relate", exact: true });
    const dialog = page.locator("[data-relate]");
    if (scenario === "milestone selection") {
      await page.getByRole("group", { name: "Connections view" }).waitFor();
      expect.soft(await launch.count()).toBe(0);
      await page.keyboard.press("r");
      await dialog.getByRole("button", { name: /Ship app/ }).click();
      await dialog.getByRole("button", { name: "Change", exact: true }).click();
      await dialog.getByLabel("This ticket", { exact: true }).waitFor();
    } else if (scenario === "unavailable blocker") {
      const waiting = page.getByRole("region", { name: "Waiting on" });
      await waiting.getByText(/Not on this computer/).waitFor();
      await waiting.getByRole("button", { name: "Actions for " + producer.identifier }).click();
      expect(await page.getByRole("menuitem").allTextContents()).toEqual(["Remove relation"]);
      await page.getByRole("menuitem", { name: "Remove relation" }).click();
      await waiting.waitFor({ state: "hidden" });
      expect(app.checkoutIssue(task.id, "bot").checkoutAgent).toBe("bot");
    } else if (scenario === "producer disabled during agreement") {
      await launch.click();
      await dialog.getByRole("radio", { name: /Contract/ }).check();
      await dialog.getByRole("button", { name: /Publish API/ }).click();
      await dialog.getByRole("button", { name: "Agree contract" }).click();
      const editor = page.locator("[data-source-dialog]");
      await editor.waitFor();
      sdk.resetSetting("labs.coordination", "sam", { via: "settings" });
      await editor.waitFor({ state: "hidden", timeout: 10000 });
      await dialog.getByText(/Not agreed yet/).waitFor();
      expect(await dialog.getByRole("button", { name: "Agree contract" }).count()).toBe(0);
      // Hiding the editor alone would leave its parent ready to reopen the stale form.
      sdk.setSetting("labs.coordination", true, "sam", { via: "settings" });
      await dialog.getByText("Agree contract", { exact: true }).waitFor({ timeout: 10000 });
      expect(await editor.count()).toBe(0);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await launch.waitFor();
      await page.getByText("Waiting for a contract agreement", { exact: true }).waitFor();
    } else if (scenario === "producer Labs off") {
      await launch.click();
      await dialog.getByRole("radio", { name: /Contract/ }).check();
      await dialog.getByRole("button", { name: /Publish API/ }).click();
      await dialog.getByText(/Not agreed yet/).waitFor();
      expect(await dialog.getByRole("button", { name: "Agree contract" }).count()).toBe(0);
    } else {
      await launch.waitFor();
      // The detail drawer is itself a dialog. Only an additional surface should consume R.
      const prevented = await page.evaluate(() => {
        const popover = document.createElement("div");
        popover.dataset.slot = "popover-content";
        document.body.append(popover);
        const event = new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true });
        popover.dispatchEvent(event);
        popover.remove();
        return event.defaultPrevented;
      });
      expect(prevented).toBe(false);
      await page.keyboard.press("r");
      await dialog.waitFor();
    }
  } finally {
    await context.close();
    ui.close();
    app.db.close();
    sdk.db.close();
    delete process.env.STAPLE_HOME;
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

it.skipIf(skipBrowser).each(["desktop", "phone"])(
  "goes back through contract and map links to the original drawer tabs on %s", async device => {
  const home = process.env.STAPLE_HOME = mkdtempSync(join(tmpdir(), "relate-history-"));
  updateConfig(home, { labs: { unifiedWorkflow: true } });
  const app = initWorkspace({ global: true, slug: "app" }).store;
  const sdk = initWorkspace({ global: true, slug: "sdk" }).store;
  for (const store of [app, sdk]) store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const task = app.createIssue({ title: "Ship the app" });
  const producer = sdk.createIssue({ title: "Publish SDK" });
  const other = sdk.createIssue({ title: "Publish a sample" });
  app.relation("set", { type: "contract", producer: producer.identifier, consumer: task.id });
  sdk.relation("set", { type: "contract", producer: producer.id, consumer: other.id });
  const ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  const phone = device === "phone";
  const context = await sharedBrowser!.newContext(phone
    ? { viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto("http://127.0.0.1:" + (ui.server.address() as AddressInfo).port + "/?ws=app&issue=" + task.identifier + "&token=" + ui.token);
    const drawer = page.locator("[data-detail-overlay]");
    const connections = drawer.locator('[data-tab-trigger="relations"]');
    const back = drawer.locator("[data-detail-history-back]");
    const returned = async (identifier: string) => {
      await drawer.locator("[data-detail-identifier]").filter({ hasText: identifier }).waitFor();
      expect(await connections.getAttribute("aria-selected")).toBe("true");
    };
    await selectDetailTab(page, "relations");
    const openProducer = drawer.getByRole("button", { name: "Open " + producer.identifier, exact: true });
    await openProducer.click();
    const usedBy = drawer.locator("[data-source-card]").getByText(other.title);
    await usedBy.waitFor();
    expect(new URL(page.url()).searchParams.get("issue-ws")).toBe("sdk");
    expect(await back.getAttribute("aria-label")).toBe("Back to " + task.identifier);
    if (phone) {
      const bar = drawer.locator("[data-detail-bar]");
      expect(await bar.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      for (const button of await bar.getByRole("button").all()) {
        const bounds = await button.boundingBox();
        expect(bounds!.width).toBeGreaterThanOrEqual(44);
        expect(bounds!.height).toBeGreaterThanOrEqual(44);
      }
      await back.tap();
    } else {
      // Dispatch without invoking the browser's own Alt+Left action.
      const shortcut = { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true };
      await drawer.locator("[data-edit-title]").click();
      const title = drawer.locator("[data-edit-title-input]");
      await title.dispatchEvent("keydown", shortcut);
      await title.press("Escape");
      await selectDetailTab(page, "relations");
      await drawer.getByRole("button", { name: "Actions for " + other.identifier }).click();
      await page.getByRole("menu").waitFor();
      await drawer.dispatchEvent("keydown", shortcut);
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      await drawer.getByRole("button", { name: "Expand to full screen" }).click();
      await back.click();
    }
    await returned(task.identifier);
    expect(await back.count()).toBe(0);

    // The Uses row opens by UUID. The next step must display its human ticket number.
    await drawer.getByRole("region", { name: "Uses", exact: true }).getByText(producer.title).click();
    await usedBy.waitFor();
    await selectDetailTab(page, "relations");
    await usedBy.click();
    await drawer.locator("[data-edit-title]").getByText(other.title).waitFor();
    await drawer.getByRole("button", { name: "Back to " + producer.identifier }).waitFor();
    await page.keyboard.press("Alt+ArrowLeft");
    await returned(producer.identifier);
    expect(new URL(page.url()).searchParams.get("issue")).toBe(producer.id);
    await back.click();
    await returned(task.identifier);
    expect(new URL(page.url()).searchParams.get("issue-ws")).toBeNull();

    await drawer.getByRole("group", { name: "Connections view" }).getByRole("button", { name: "Map", exact: true }).click();
    await drawer.locator(`.react-flow [data-issue="${producer.identifier}"]`).click();
    await drawer.locator("[data-graph-peek]").getByRole("button", { name: /Open/ }).click();
    await usedBy.waitFor();
    await back.click();
    await returned(task.identifier);
    await openProducer.click();
    await usedBy.waitFor();
    if (phone) {
      await back.tap();
      await returned(task.identifier);
      await drawer.getByRole("button", { name: "Back to the list" }).tap();
    } else await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await page.locator(`[data-testid="task-row"][data-identifier="${task.identifier}"]`).first().click();
    await connections.waitFor({ state: "attached" });
    expect(await back.count()).toBe(0);
    expect(await connections.getAttribute("aria-selected")).toBe("false");
  } finally {
    await context.close();
    ui.close();
    app.db.close();
    sdk.db.close();
    delete process.env.STAPLE_HOME;
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
