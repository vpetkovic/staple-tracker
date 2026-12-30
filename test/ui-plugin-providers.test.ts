/// <reference lib="dom" />
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { changeActivation, disablePlugin } from "../src/core/plugins/activation.js";
import { installPlugin, removePlugin } from "../src/core/plugins/install.js";
import { removePluginTree } from "../src/core/plugins/inventory.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { asForeignPage } from "./fixtures/foreign-page.js";
import { selectDetailTab } from "./fixtures/detail-tabs.js";

const id = "cedar.tiny-issues";
const providerId = id + "/issues";
const confirm = () => true;
let ticket: string, home: string, src: string, ui: UiHandle, origin: string;
async function install() {
  await installPlugin(src, { home, confirm });
  await changeActivation(id, { home, action: "enable", confirm });
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "ui-provider-"));
  vi.stubEnv("STAPLE_HOME", home);
  vi.stubEnv("CARDS_KEY", "fixture-value-only");
  src = join(home, "source");
  mkdirSync(src);
  copyFileSync("test/fixtures/plugins/provider.mjs", join(src, "main.mjs"));
  writeFileSync(join(src, "staple-plugin.json"), JSON.stringify({
    manifestVersion: 1, id, name: "Tiny Issues", version: "1.0.0", description: "Read cards.", license: "MIT",
    entrypoint: { type: "node", path: "main.mjs" }, runtime: { type: "node", minVersion: "22.5.0" },
    api: { min: "1.0" }, capabilities: [], contributes: { providers: [{
      name: "issues", label: "Cedar cards", itemLabel: "Card", host: { value: "cards.example" }, containerKind: "list",
      containerLabel: { singular: "Collection", plural: "Collections" }, supports: { search: true, resolve: true },
      config: [
        { key: "team", label: "Team name", type: "string", required: true, description: "The team that owns the collection." },
        { key: "token", label: "Token variable", type: "envVar", required: true },
        { key: "limit", label: "Page size", type: "number", integer: true, default: 3, min: 1 },
        { key: "active", label: "Active lists", type: "boolean", default: true },
        { key: "region", label: "Region", type: "enum", options: [{ label: "West", value: "west" }, { label: "East", value: "east" }], default: "west" },
      ],
    }] },
  }));
  await install();
  const ws = initWorkspace({ global: true, slug: "harbor" });
  ticket = ws.store.createIssue({ title: "Plan the crossing" }).identifier;
  ws.store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: ws.dbPath });
  await once(ui.server, "listening");
  origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
});
afterEach(() => {
  ui?.close();
  vi.unstubAllEnvs();
  removePluginTree(home);
});

it("keeps plugin configuration on the Origin-checked integration route", async () => {
  const configure = (originHeader: string, action: string) => fetch(origin + "/api/integrations/configure", {
    method: "POST", headers: asForeignPage({ origin: originHeader, "x-staple-token": ui.token, "content-type": "application/json" }, origin),
    body: JSON.stringify({ action, providerId, config: { team: "coast", token: "CARDS_KEY" } }),
  });
  expect((await configure("https://other.example", "configure")).status).toBe(403);
  for (const action of ["install", "enable", "grant"]) expect((await configure(origin, action)).status).toBe(409);
  expect((await configure(origin, "configure")).status).toBe(200);
});

describe.skipIf(Boolean(browserSkipReason("ui-plugin-providers")))("plugin provider UI", () => {
  it("connects, maps, links and recovers the saved copy after disable, removal and reinstall", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      page.setDefaultTimeout(5000);
      const go = (query: string) => page.goto(origin + "/?" + query + "&token=" + ui.token, { waitUntil: "networkidle" });
      const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
      const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
      const settings = "settings=integrations&settings-ws=harbor";
      const row = page.locator('[data-connection-row="' + providerId + '"]');
      const form = page.locator('[data-connection-form="' + providerId + '"]');
      await go(settings);
      await page.getByText("Map a source below to start receiving issues.").waitFor();
      await click("Add connection");
      const menu = page.getByRole("menuitem");
      expect((await menu.allTextContents()).at(-1)).toMatch(/Cedar cards.*Tiny Issues/);
      await menu.last().click();
      await expect.poll(async () => (await form.boundingBox())?.y ?? 0).toBeGreaterThan(40);
      expect(await form.innerText()).toContain("Name of the variable, not the secret itself");
      expect(await form.innerText()).toContain("The team that owns the collection.");
      expect(await form.getByLabel("Page size").inputValue()).toBe("3");
      expect(await form.getByLabel("Active lists").isChecked()).toBe(true);
      expect(await form.getByLabel("Region").inputValue()).toBe("west");
      await form.getByLabel("Region").selectOption("east");
      expect(await form.locator("input, select").evaluateAll(fields => fields.every(f => parseFloat(getComputedStyle(f).fontSize) >= 16))).toBe(true);
      await form.getByLabel("Team name").fill("coast");
      await form.getByLabel("Token variable").fill("invalid-name");
      await click("Save");
      await form.locator('[aria-invalid="true"]').waitFor();
      expect(await form.getByLabel("Token variable").getAttribute("aria-invalid")).toBe("true");
      expect(await form.getByLabel("Team name").inputValue()).toBe("coast");
      await form.getByLabel("Token variable").fill("CARDS_KEY");
      await form.getByLabel("Team name").fill("deny");
      await click("Save");
      await form.getByText(/Sign in/).waitFor();
      expect(await form.getByLabel("Token variable").inputValue()).toBe("CARDS_KEY");
      expect(await form.getByLabel("Region").inputValue()).toBe("east");
      await form.getByLabel("Team name").fill("coast");
      await click("Save");
      await row.locator('[data-connection-state="ready"]').waitFor();
      await fits();
      for (const width of [320, 600, 768, 1024, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await fits();
        // Let the sheet finish its transition when crossing the desktop breakpoint.
        await expect.poll(() => row.evaluate(el => el.scrollWidth - el.clientWidth),
          { message: "Connection row overflow at " + width }).toBe(0);
      }
      await click("Add a source to harbor");
      const option = page.getByRole("option", { name: /List one/ });
      await option.waitFor();
      expect(await page.locator("[cmdk-input]").evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
      await option.click();
      await page.getByRole("option", { name: /List one.*chosen/ }).waitFor();
      await page.keyboard.press("Escape");
      expect.soft(await page.locator("[data-incoming]").innerText()).toContain("Incoming issues come from built-in providers. Plugin sources are for search and links.");
      await go("issue=" + ticket);
      await click("Link an issue or pull request");
      const dialog = page.locator("[data-link-external]");
      await page.keyboard.type("cards");
      await dialog.getByRole("option", { name: /Card first/ }).waitFor();
      await page.keyboard.press("Enter");
      await dialog.getByText("Linked here").first().waitFor();
      await page.keyboard.press("Escape");
      await page.reload({ waitUntil: "networkidle" });
      await selectDetailTab(page, "relations");
      const detail = page.locator("#external-links");
      await detail.getByText("Card first").first().waitFor();
      await disablePlugin(id, undefined, home);
      for (const state of ["disabled", "not installed"]) {
        if (state === "not installed") await removePlugin(id, { home, confirm });
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        const notice = detail.locator("[data-plugin-notice]");
        await expect.poll(() => notice.textContent({ timeout: 1000 })).toContain(state);
        await notice.getByRole("button", { name: "Copy command" }).waitFor();
        expect.soft(await notice.locator("code").innerText()).toBe(state === "disabled" ? "staple plugins enable " + id : "staple plugins add <source>");
        if (state === "not installed") {
          expect.soft(await notice.innerText()).toContain("The Cedar cards plugin is not installed on this computer, so this saved copy cannot be refreshed.");
          expect.soft(await detail.innerText()).toContain("Cedar cards");
        }
        expect(await notice.innerText()).toContain("refresh");
        expect(await detail.getByRole("button", { name: "Refresh all" }).isDisabled()).toBe(true);
        expect(await detail.innerText()).toContain("Card first");
        expect(await detail.innerText()).toContain("In progress");
        await fits();
      }
      await go("");
      await page.locator('[data-link-badge="issue"]').first().tap();
      const card = page.locator('[data-link-card="list"]');
      await card.locator("[data-plugin-notice]").waitFor();
      expect.soft(await card.innerText()).toContain("Cedar cards");
      expect.soft(await card.locator("code").innerText()).toBe("staple plugins add <source>");
      expect(await card.innerText()).toContain("Saved copy from");
      expect(await card.innerText()).toContain("In progress");
      expect(await card.locator("a").getAttribute("href")).toBe("https://cards.example/one/first");
      await page.setViewportSize({ width: 1440, height: 900 });
      await go(settings);
      expect.soft(await row.innerText()).toContain("Cedar cards");
      expect.soft(await row.innerText()).toContain("This plugin is not installed on this computer. Add it again from where you got it, then enable it.");
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await row.getByRole("button", { name: "Copy command" }).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("staple plugins add <source>");
      // Keep the detail panel open across reinstall and exercise the two-minute poll.
      const panel = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      panel.setDefaultTimeout(5000);
      await panel.clock.install();
      await panel.goto(origin + "/?issue=" + ticket + "&token=" + ui.token, { waitUntil: "networkidle" });
      await selectDetailTab(panel, "relations");
      const saved = panel.locator("#external-links");
      await saved.locator("[data-plugin-notice]").waitFor();
      await install();
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await row.locator('[data-connection-state="ready"]').waitFor();
      expect(await row.innerText()).toContain("Cedar cards");
      await panel.clock.fastForward(121_000);
      await expect.poll(() => saved.getByRole("button", { name: "Refresh all" }).isEnabled()).toBe(true);
      expect(await saved.locator("[data-plugin-notice]").count()).toBe(0);
      expect(await saved.innerText()).toContain("Card first");
      await fits();
    } finally { await browser.close(); }
  }, 60_000);
});
