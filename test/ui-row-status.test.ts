import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-row-status");
let home: string;
let ui: UiHandle;
let browser: Browser;

describe.skipIf(Boolean(reason))("first open of a task row menu", () => {
  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "staple-row-status-"));
    process.env.STAPLE_HOME = home;
    updateConfig(home, { humanName: "Sam" });
    ui = startUiServer({ port: 0, hub: true });
    await once(ui.server, "listening");
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
    ui?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  const visit = async (page: Page, ws: string) => {
    page.setDefaultTimeout(10_000);
    const port = (ui.server.address() as AddressInfo).port;
    await page.goto(`http://127.0.0.1:${port}/?view=tasks&ws=${ws}&token=${ui.token}`);
  };

  for (const scope of ["one", "all"]) {
    for (const via of ["button", "shortcut", "submenu"]) {
      it(`uses the row's own statuses via ${via} in ${scope} workspace scope`, async () => {
        const page = await browser.newPage();
        const slug = scope + via;
        const { store } = initWorkspace({ global: true, slug });
        try {
          store.addStatus({ id: slug, label: "Ready for testing", category: "unstarted" });
          const ref = store.createIssue({ title: "Verify the release" }).identifier;
          await visit(page, scope === "all" ? "" : slug);
          const row = page.locator(`[data-identifier="${ref}"]`);
          await row.hover();
          if (via === "button") await row.locator('[data-quick="status"]').click();
          if (via === "shortcut") await row.press("s");
          if (via === "submenu") {
            await row.getByRole("button", { name: `Actions for ${ref}` }).click();
            await page.locator('[data-menu-item="queue-next"]:not([aria-disabled=true])').waitFor();
            await page.locator('[data-menu-item="change-status"]').hover();
            // Radix uses pointer direction to keep the left-opening submenu active.
            await page.locator("[data-row-status-submenu]").waitFor();
            await page.locator('[data-menu-item="change-status"]').hover({ position: { x: 6, y: 14 } });
          }
          await page.locator(`[data-status-choice="${slug}"]`).click();
          await expect.poll(() => store.getIssue(ref).status).toBe(slug);
        } finally {
          store.db.close();
          await page.close();
        }
      });
    }
  }
  it("retries a failed settings request on reopen", async () => {
    const { store } = initWorkspace({ global: true, slug: "garden" });
    const ref = store.createIssue({ title: "Confirm delivery dates" }).identifier;
    store.db.close();
    const page = await browser.newPage();
    try {
      await visit(page, "garden");
      const row = page.locator(`[data-identifier="${ref}"]`);
      await row.hover();
      await page.route("**/api/settings?*", (route) => route.abort(), { times: 1 });
      await row.locator('[data-quick="status"]').click();
      await page.locator("[data-status-failed]").waitFor();
      await page.keyboard.press("Escape");
      await row.locator('[data-quick="status"]').click();
      await page.locator("[data-status-choice]").first().waitFor();
    } finally {
      await page.close();
    }
  });
});
