/// <reference lib="dom" />
/**
 * Fresh hub opens and the configurable startup workspace setting (`machine.startupWorkspace`),
 * verified end to end in a real browser against a live hub UI server.
 */
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { updateConfig } from "../src/config/index.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-startup-workspace");

describe.skipIf(Boolean(reason))("startup workspace on fresh hub open", () => {
  let browser: Browser;
  let hubUi: UiHandle;
  let home: string;
  let origin: string;
  let alphaRef: string;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "staple-startup-ws-"));
    process.env.STAPLE_HOME = home;
    const alpha = initWorkspace({ global: true, slug: "alpha" });
    alphaRef = alpha.store.createIssue({ title: "Alpha sprint item" }).identifier;
    alpha.store.db.close();
    const beta = initWorkspace({ global: true, slug: "beta" });
    beta.store.createIssue({ title: "Beta release item" });
    beta.store.db.close();
    hubUi = startUiServer({ port: 0, hub: true });
    await once(hubUi.server, "listening");
    origin = `http://127.0.0.1:${(hubUi.server.address() as AddressInfo).port}`;
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    hubUi?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  beforeEach(() => {
    updateConfig(home, { startupWorkspace: "last" });
  });

  async function withContext(run: (context: BrowserContext) => Promise<void>): Promise<void> {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await run(context);
    } finally {
      await context.close();
    }
  }

  const openFresh = async (context: BrowserContext, extraSearch = ""): Promise<Page> => {
    const page = await context.newPage();
    await page.goto(`${origin}/?token=${hubUi.token}${extraSearch}`);
    await page.locator('[data-workspace-switcher="head"]').waitFor();
    return page;
  };

  const switcherName = (page: Page) => page.locator('[data-workspace-switcher="head"] [data-workspace-name]').textContent();
  const urlParam = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
  const configJson = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as Record<string, unknown>;

  it("defaults to last used workspace: opens a specific workspace or All workspaces on fresh open, with no bogus Back entry", async () => {
    await withContext(async (context) => {
      // First-ever fresh open with no history lands on All workspaces.
      const first = await openFresh(context);
      await first.getByRole("main").getByText("Alpha sprint item").waitFor();
      await first.getByRole("main").getByText("Beta release item").waitFor();
      expect(await switcherName(first)).toBe("All workspaces");
      expect(urlParam(first, "ws")).toBeNull();

      // Switch to alpha.
      await first.locator('[data-workspace-switcher="head"]').click();
      await first.locator('[data-workspace-option="alpha"]').click();
      await expect.poll(() => urlParam(first, "ws")).toBe("alpha");
      await first.getByRole("main").getByText("Alpha sprint item").waitFor();
      await first.close();

      // Fresh open in a new tab lands directly on alpha without pushing an All-workspaces Back entry.
      const second = await openFresh(context);
      await expect.poll(() => urlParam(second, "ws")).toBe("alpha");
      expect(await switcherName(second)).toBe("alpha");
      await second.getByRole("main").getByText("Alpha sprint item").waitFor();
      expect(await second.getByText("Beta release item").count()).toBe(0);
      expect(await second.evaluate(() => history.length)).toBe(2); // about:blank + landed page, no extra push

      // Switch explicitly back to All workspaces, then open fresh again -> lands on All workspaces.
      await second.locator('[data-workspace-switcher="head"]').click();
      await second.locator('[data-workspace-option=""]').click();
      await expect.poll(() => urlParam(second, "ws")).toBeNull();
      expect(await switcherName(second)).toBe("All workspaces");
      await second.close();

      const third = await openFresh(context);
      await third.getByRole("main").getByText("Alpha sprint item").waitFor();
      await third.getByRole("main").getByText("Beta release item").waitFor();
      expect(urlParam(third, "ws")).toBeNull();
      expect(await switcherName(third)).toBe("All workspaces");
    });
  }, 30_000);

  it("can be configured in Settings -> General to All workspaces, a specific workspace, or reset to Last used", async () => {
    await withContext(async (context) => {
      const page = await openFresh(context);
      // Visit alpha so "last used" is alpha.
      await page.locator('[data-workspace-switcher="head"]').click();
      await page.locator('[data-workspace-option="alpha"]').click();
      await expect.poll(() => urlParam(page, "ws")).toBe("alpha");

      // Open Settings -> General ("machine") and set Workspace on open -> All workspaces.
      await page.locator("[data-nav-settings]").click();
      await page.locator("[data-settings-dialog]").waitFor();
      await page.locator('[data-settings-category="machine"]').click();
      const trigger = page.locator("#setting-machine\\.startupWorkspace");
      await trigger.waitFor();
      expect(await trigger.textContent()).toContain("Last used workspace");

      await trigger.click();
      await page.getByRole("option", { name: "All workspaces" }).click();
      await expect.poll(() => configJson().startupWorkspace).toBe("all");
      await expect.poll(() => trigger.textContent()).toContain("All workspaces");

      // Fresh open now lands on All workspaces even though alpha was last used.
      const allTab = await openFresh(context);
      await allTab.getByRole("main").getByText("Alpha sprint item").waitFor();
      await allTab.getByRole("main").getByText("Beta release item").waitFor();
      expect(urlParam(allTab, "ws")).toBeNull();
      expect(await switcherName(allTab)).toBe("All workspaces");
      await allTab.close();

      // Switch setting to specific workspace `beta`.
      await trigger.click();
      await page.getByRole("option", { name: "beta", exact: true }).click();
      await expect.poll(() => configJson().startupWorkspace).toBe("workspace:beta");

      // Fresh open now lands on beta even though alpha was last used.
      const betaTab = await openFresh(context);
      await expect.poll(() => urlParam(betaTab, "ws")).toBe("beta");
      expect(await switcherName(betaTab)).toBe("beta");
      await betaTab.getByRole("main").getByText("Beta release item").waitFor();
      expect(await betaTab.getByText("Alpha sprint item").count()).toBe(0);
      await betaTab.close();

      // Reset to default returns to "last".
      await page.getByRole("button", { name: "Reset Workspace on open to default" }).click();
      await expect.poll(() => configJson().startupWorkspace).toBe("last");
      await expect.poll(() => trigger.textContent()).toContain("Last used workspace");
    });
  }, 30_000);

  it("never overrides explicit URLs (?view=..., ?ws=...&view=..., ?ws=...&issue=...) and falls back cleanly for unregistered workspaces", async () => {
    updateConfig(home, { startupWorkspace: "workspace:beta" });
    await withContext(async (context) => {
      // Explicit All-workspaces URL wins over workspace:beta.
      const explicitAll = await openFresh(context, "&view=tasks");
      await explicitAll.getByRole("main").getByText("Alpha sprint item").waitFor();
      await explicitAll.getByRole("main").getByText("Beta release item").waitFor();
      expect(urlParam(explicitAll, "ws")).toBeNull();
      await explicitAll.close();

      // Explicit workspace URL wins over workspace:beta (with or without `view`).
      const explicitAlpha = await openFresh(context, "&ws=alpha&view=tasks");
      await expect.poll(() => urlParam(explicitAlpha, "ws")).toBe("alpha");
      await explicitAlpha.getByRole("main").getByText("Alpha sprint item").waitFor();
      await explicitAlpha.close();

      const bareAlpha = await openFresh(context, "&ws=alpha");
      await expect.poll(() => urlParam(bareAlpha, "ws")).toBe("alpha");
      await bareAlpha.getByRole("main").getByText("Alpha sprint item").waitFor();
      await bareAlpha.close();

      // Short ticket link with ws wins over workspace:beta.
      const ticketLink = await openFresh(context, `&ws=alpha&issue=${alphaRef}`);
      await expect.poll(() => urlParam(ticketLink, "ws")).toBe("alpha");
      await expect.poll(() => urlParam(ticketLink, "issue")).toBe(alphaRef);
      await ticketLink.close();

      // Unregistered configured workspace falls back cleanly to All workspaces.
      updateConfig(home, { startupWorkspace: "workspace:removed-ws" });
      const fallback = await openFresh(context);
      await fallback.getByRole("main").getByText("Alpha sprint item").waitFor();
      await fallback.getByRole("main").getByText("Beta release item").waitFor();
      expect(urlParam(fallback, "ws")).toBeNull();
      await fallback.locator("[data-nav-settings]").click();
      await fallback.locator('[data-settings-category="machine"]').click();
      await fallback.locator('[data-startup-workspace-missing="removed-ws"]').waitFor();
    });
  }, 30_000);
});
