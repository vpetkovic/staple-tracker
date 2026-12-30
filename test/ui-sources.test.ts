/// <reference lib="dom" />
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { selectDetailTab } from "./fixtures/detail-tabs.js";

const skip = browserSkipReason("ui-sources");
let sharedBrowser: Browser | undefined;

beforeAll(async () => {
  if (!skip) sharedBrowser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await sharedBrowser?.close();
});
it.skipIf(Boolean(skip))("agrees, edits and revokes a source on a narrow ticket, preserving the claimant", async () => {
  const home = mkdtempSync(join(tmpdir(), "source-card-"));
  process.env.STAPLE_HOME = home;
  updateConfig(home, { labs: { unifiedWorkflow: true } });
  const { store } = initWorkspace({ global: true, slug: "sdk" });
  store.setSetting("labs.coordination", true, "lee", { via: "settings" });
  const producer = store.createIssue({ title: "Publish the API" });
  const consumer = store.createIssue({ title: "Build the client" });
  const other = store.createIssue({ title: "Update the guide" });
  for (const ticket of [consumer, other]) store.relation("set", { type: "contract", producer: producer.id, consumer: ticket.id });
  const ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  const context = await sharedBrowser!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const open = (ref: string) => page.goto("http://127.0.0.1:" + (ui.server.address() as AddressInfo).port +
      "/?ws=sdk&issue=" + ref + "&token=" + ui.token);
    await open(producer.identifier);
    const card = page.locator("[data-source-card]");
    const dialog = page.locator("[data-source-dialog]");
    const choose = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
    await card.getByText("Agree contract").click();
    await dialog.getByLabel("Source name").fill("SDK schema");
    await choose("Repo paths");
    expect(await dialog.getByRole("button", { name: "Repo paths" }).getAttribute("aria-pressed")).toBe("true");
    expect(await dialog.locator("fieldset").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.getByLabel("Repository").fill("github.com/example/sdk");
    await dialog.getByLabel("Paths", { exact: true }).fill("api/**");
    await dialog.getByLabel("Branch", { exact: true }).fill("stable");
    await dialog.getByText(/Detected now.*Not tracked here/).waitFor();
    await choose("Agree");
    await card.getByText("SDK schema", { exact: true }).waitFor();
    const usage = card.locator("[data-section-heading]").filter({ hasText: "Used by" });
    expect(await usage.locator("[data-section-count]").innerText()).toBe("2");
    expect(await card.locator("time[datetime][title]").count()).toBe(1);
    await card.getByText("Update source").click();
    expect(await dialog.getByLabel("Branch", { exact: true }).inputValue()).toBe("stable");
    await dialog.getByLabel("Paths", { exact: true }).fill("api");
    await dialog.getByText(/Revision numbers may change/).waitFor();
    await choose("Release tags");
    await dialog.getByLabel("Include prereleases").check();
    await dialog.getByLabel("Next release").fill("v2");
    await choose("Save source");
    await card.getByText(/v2/).waitFor();
    await card.getByText("Update source").click();
    expect(await dialog.getByLabel("Include prereleases").isChecked()).toBe(true);
    expect(await dialog.getByLabel("Paths (optional)").inputValue()).toBe("api");
    await choose("Cancel");
    const review = store.createIssue({ title: "Check SDK" });
    store.relation("set", { type: "contract", producer: producer.id, consumer: review.id });
    store.checkoutIssue(review.id, "lee");
    store.updateIssue(review.id, { status: "in_review" }, "lee");
    store.checkoutIssue(consumer.id, "sam");
    await page.reload();
    await card.getByText("Revoke", { exact: true }).click();
    await dialog.getByText(/keeps its claim/).waitFor();
    expect(await dialog.textContent()).toContain(other.identifier);
    expect(await dialog.getByText(/start again/).textContent()).toContain(review.identifier);
    expect(await dialog.getByRole("button", { name: "Revoke" }).isDisabled()).toBe(true);
    await dialog.getByLabel("Reason").fill("Schema changed");
    await choose("Revoke");
    await card.getByText(/Schema changed/).waitFor();
    expect(await card.getByText(/Revoked by/).locator("time[datetime][title]").count()).toBe(1);
    store.setSetting("labs.coordination", false, "lee", { via: "settings" });
    await open(producer.identifier);
    await card.getByText(/Schema changed/).waitFor();
    expect(await card.getByRole("button", { name: /Agree contract|Update source|Revoke/ }).count()).toBe(0);
    await open(consumer.identifier);
    await page.getByText("Its contract is no longer agreed").waitFor();
    expect(store.getIssue(consumer.id).checkoutAgent).toBe("sam");
    updateConfig(home, { labs: { unifiedWorkflow: false } });
    await open(producer.identifier);
    await page.locator("[data-detail-layout]").waitFor();
    expect(await card.count()).toBe(0);
  } finally {
    await context.close();
    ui.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);

it.skipIf(Boolean(skip))("agrees from empty Connections and shows foreign usage on the full record", async () => {
  const home = mkdtempSync(join(tmpdir(), "source-connections-"));
  process.env.STAPLE_HOME = home;
  updateConfig(home, { labs: { unifiedWorkflow: true } });
  const { store } = initWorkspace({ global: true, slug: "sdk" });
  const client = initWorkspace({ global: true, slug: "client" }).store;
  for (const ws of [store, client]) ws.setSetting("labs.coordination", true, "lee", { via: "settings" });
  const producer = store.createIssue({ title: "Publish a release" });
  const epic = store.createIssue({ title: "SDK rollout", kind: "epic" });
  const consumer = client.createIssue({ title: "Adopt release" });
  client.relation("set", { type: "contract", producer: epic.identifier, consumer: consumer.id });
  const ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  const context = await sharedBrowser!.newContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const open = (tail: string) => page.goto("http://127.0.0.1:" + (ui.server.address() as AddressInfo).port +
      "/?ws=sdk&issue=" + tail + "&token=" + ui.token);
    await open(producer.identifier);
    await selectDetailTab(page, "relations");
    await page.getByText("This task stands on its own").waitFor();
    expect(await page.locator("[data-source-card]").count()).toBe(0);
    await page.getByRole("button", { name: "Agree contract" }).click();
    const dialog = page.locator("[data-source-dialog]");
    const choose = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
    await choose("Ticket outcome");
    await choose("Agree");
    await page.locator("[data-source-card]").getByText(/Tracks Ticket outcome/).waitFor();
    await open(epic.identifier + "&page=full&tab=overview");
    const card = page.locator("[data-record-page] [data-source-card]");
    await card.getByText(consumer.identifier).waitFor();
    await card.getByText("Agree contract").click();
    await choose("Manual");
    await choose("Agree");
    await card.getByText(/Tracks Manual/).waitFor();
    expect(client.checkoutIssue(consumer.id, "sam").checkoutAgent).toBe("sam");
  } finally {
    await context.close();
    ui.close();
    client.db.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);
