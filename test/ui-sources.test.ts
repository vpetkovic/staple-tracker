/// <reference lib="dom" />
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const skip = browserSkipReason("ui-sources");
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
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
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
    await dialog.getByLabel("Repository").fill("github.com/example/sdk");
    await dialog.getByLabel("Paths", { exact: true }).fill("api/**");
    await choose("Agree");
    await card.getByText("SDK schema", { exact: true }).waitFor();
    expect(await card.textContent()).toContain("Used by 2");
    await card.getByText("Update source").click();
    await choose("Release tags");
    await dialog.getByLabel("Next release").fill("v2");
    await choose("Save source");
    await card.getByText(/v2/).waitFor();
    store.checkoutIssue(consumer.id, "sam");
    await page.reload();
    await card.getByText("Revoke", { exact: true }).click();
    await dialog.getByText(/keeps its claim/).waitFor();
    expect(await dialog.textContent()).toContain(other.identifier);
    expect(await dialog.getByRole("button", { name: "Revoke" }).isDisabled()).toBe(true);
    await dialog.getByLabel("Reason").fill("Schema changed");
    await choose("Revoke");
    await card.getByText(/Schema changed/).waitFor();
    await open(consumer.identifier);
    await page.getByText("Its contract is no longer agreed").waitFor();
    expect(store.getIssue(consumer.id).checkoutAgent).toBe("sam");
    updateConfig(home, { labs: { unifiedWorkflow: false } });
    await open(producer.identifier);
    await page.locator("[data-detail-layout]").waitFor();
    expect(await card.count()).toBe(0);
  } finally {
    await browser.close();
    ui.close();
    store.db.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);
