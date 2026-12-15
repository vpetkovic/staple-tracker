/// <reference lib="dom" />
/**
 * `?add=<folder>`, end to end in a real browser: bare `staple` started in a folder that is not
 * a Git checkout opens the page for every workspace there. The page opens on Workspaces with
 * Add workspace on its From a folder tab, the folder in the path field and its read-only preview
 * on screen, with nothing written, whether the list is empty or not. The address loses `add`, so
 * a reload opens the page without the dialog. A page for one workspace ignores it.
 */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { Hub } from "../src/core/hub.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-add-folder-param");

const DESK = { viewport: { width: 1440, height: 900 } } satisfies BrowserContextOptions;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } satisfies BrowserContextOptions;

function listed(): string[] {
  const hub = Hub.open();
  try {
    return hub.list().map((entry) => entry.slug).sort();
  } finally {
    hub.close();
  }
}

describe.skipIf(Boolean(reason))("opening the page with ?add=<folder>", () => {
  let browser: Browser;
  let hub: UiHandle;
  let root: string;
  let home: string;
  let folder: string;
  const saved = { HOME: process.env.HOME, STAPLE_HOME: process.env.STAPLE_HOME };

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "staple-add-param-")));
    home = join(root, "home");
    process.env.HOME = home;
    process.env.STAPLE_HOME = join(root, "staple-home");
    // The folder staple was started in: a Git checkout with no workspace yet, under the home folder.
    folder = join(home, "code", "acme-notes");
    mkdirSync(folder, { recursive: true });
    execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q"], { cwd: folder, stdio: "ignore" });

    hub = startUiServer({ port: 0, hub: true });
    await once(hub.server, "listening");
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    hub?.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const originOf = (ui: UiHandle) => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;

  async function withPage(ui: UiHandle, options: BrowserContextOptions, run: (page: Page) => Promise<void>): Promise<void> {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(`${originOf(ui)}/?token=${ui.token}&add=${encodeURIComponent(folder)}`);
      await run(page);
    } finally {
      await context.close();
    }
  }

  const dialog = (page: Page) => page.locator("[data-workspace-dialog]");
  const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);

  async function expectOpenedOnFolder(page: Page): Promise<void> {
    await page.locator('[data-workspace-dialog="folder"]').waitFor();
    expect(await dialog(page).locator('[data-workspace-tab="folder"]').getAttribute("data-state")).toBe("active");
    // The path field shows the folder the way the field writes paths, under ~.
    await expect.poll(() => dialog(page).locator("[data-path-field]").inputValue()).toBe("~/code/acme-notes");
    // The preview ran for it, as if it had been chosen: a new workspace, nothing written yet.
    await expect.poll(() => dialog(page).locator("[data-verdict]").first().getAttribute("data-verdict")).toBe("create");
    expect(await dialog(page).locator('[data-folder="acme-notes"]').getAttribute("aria-selected")).toBe("true");
    expect(existsSync(join(folder, ".staple"))).toBe(false);
    // On the Workspaces view, and the address no longer carries add.
    await expect.poll(() => param(page, "view")).toBe("workspaces");
    expect(param(page, "add")).toBeNull();
  }

  it("with nothing on the list, opens the first run with Add workspace on the folder, and a reload does not reopen it", async () => {
    expect(listed()).toEqual([]);
    await withPage(hub, DESK, async (page) => {
      await expectOpenedOnFolder(page);
      expect(await dialog(page).locator("[data-workspace-footer]").textContent()).toContain("Nothing is written until you choose Create workspace.");
      await page.reload();
      await page.locator("[data-workspaces-onboarding]").waitFor();
      expect(await dialog(page).count()).toBe(0);
      expect(listed()).toEqual([]);
    });
  });

  it("with workspaces on the list, opens Workspaces with Add workspace on the folder", async () => {
    const other = initWorkspace({ dir: join(home, "code", "acme-app"), slug: "acme-app" });
    other.store.db.close();
    await withPage(hub, DESK, async (page) => {
      await expectOpenedOnFolder(page);
      await page.locator('[data-workspaces-view="desk"]').waitFor();
      // Cancel closes it, and the page stays on Workspaces.
      await dialog(page).getByRole("button", { name: "Cancel" }).click();
      await dialog(page).waitFor({ state: "detached" });
      expect(param(page, "view")).toBe("workspaces");
    });
    expect(listed()).toEqual(["acme-app"]);
  });

  it("on a phone, opens the sheet's first step on the folder with its verdict line", async () => {
    await withPage(hub, PHONE, async (page) => {
      await page.locator('[data-workspace-dialog="folder"]').waitFor();
      await expect.poll(() => dialog(page).locator("[data-phone-verdict]").textContent()).toContain("acme-notes · New workspace");
      expect(await dialog(page).locator("[data-path-field]").inputValue()).toBe("~/code/acme-notes");
      expect(param(page, "add")).toBeNull();
    });
  });

  it("is ignored by a page for one workspace", async () => {
    const single = startUiServer({ port: 0, hub: false, db: join(home, "code", "acme-app", ".staple", "staple.db") });
    await once(single.server, "listening");
    try {
      await withPage(single, DESK, async (page) => {
        await page.getByRole("heading", { level: 1, name: "Tasks" }).waitFor();
        // Long enough for a lazy dialog to have opened, had the page read add.
        await page.waitForTimeout(500);
        expect(await dialog(page).count()).toBe(0);
        expect(param(page, "view")).not.toBe("workspaces");
      });
    } finally {
      single.close();
    }
  });
});
