/// <reference lib="dom" />
/**
 * The Workspaces page and the first run, end to end in a real browser against a live
 * all-workspaces server: a computer with no workspace lands on Workspaces inside the shell with
 * four ways in; a list with workspaces draws "Needs attention" above "On this computer", with
 * middle-truncated paths, the filter toolbar from seven workspaces, a roving keyboard and an
 * inline removal that unregisters and deletes nothing; Settings' sync list no longer carries
 * removal or the rows not on this computer, and each surface links to the other once.
 */
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { Hub } from "../src/core/hub.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-workspaces-page");

const DESK = { viewport: { width: 1440, height: 900 } } satisfies BrowserContextOptions;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } satisfies BrowserContextOptions;

describe.skipIf(Boolean(reason))("the Workspaces page", () => {
  let browser: Browser;
  let ui: UiHandle;
  let home: string;
  let code: string;
  let origin: string;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "staple-workspaces-page-"));
    code = join(home, "code");
    process.env.STAPLE_HOME = join(home, "staple");
    ui = startUiServer({ port: 0, hub: true });
    await once(ui.server, "listening");
    origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    ui?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  async function withPage(options: BrowserContextOptions, search: string, run: (page: Page) => Promise<void>): Promise<void> {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(`${origin}/?token=${ui.token}${search}`);
      await run(page);
    } finally {
      await context.close();
    }
  }

  const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);

  describe("with nothing on the list", () => {
    it("opens the real shell on Workspaces, with Add a folder and three other ways in", async () => {
      await withPage(DESK, "", async (page) => {
        await page.locator("[data-workspaces-onboarding]").waitFor();
        expect(param(page, "view")).toBe("workspaces");
        // Inside the shell: the rail is live, and the Workspaces icon is the place.
        await page.locator("[data-nav-rail]").waitFor();
        await expect.poll(() => page.locator('[data-nav-rail] [aria-current="page"]').getAttribute("aria-label")).toContain("Workspaces");
        expect(await page.getByRole("heading", { name: "Add your first workspace" }).count()).toBe(1);
        expect(await page.locator("[data-onboarding-add]").textContent()).toContain("Add a folder");
        expect(await page.locator("[data-onboarding-way]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-onboarding-way")))).toEqual([
          "global",
          "find",
          "link",
        ]);
        // The empty state carries the actions: the top bar draws neither Add workspace nor New task.
        expect(await page.locator("[data-top-add-workspace], [data-top-find-workspaces], [data-top-new-task]").count()).toBe(0);

        // Join from a link: a pasted link that is not a share link is refused in words.
        await page.locator('[data-onboarding-way="link"]').click();
        const form = page.locator("[data-workspace-link-form]");
        await form.waitFor();
        await form.getByRole("textbox").fill("https://example.com/not-a-share-link");
        await form.getByRole("button", { name: "Continue" }).click();
        await form.getByText("This is not a share link.").waitFor();
      });
    });

    it("lands on the first run on a phone too, and an address naming a view keeps it", async () => {
      await withPage(PHONE, "", async (page) => {
        await page.locator("[data-workspaces-onboarding]").waitFor();
        expect(param(page, "view")).toBe("workspaces");
      });
      await withPage(DESK, "&view=tasks", async (page) => {
        await page.getByRole("heading", { level: 1, name: "Tasks" }).waitFor();
        expect(param(page, "view")).toBe("tasks");
        expect(await page.locator("[data-workspaces-onboarding]").count()).toBe(0);
      });
    });

    it("opens this computer's Settings, says a workspace's sections need one, and offers no New task", async () => {
      await withPage(DESK, "&settings=machine", async (page) => {
        const dialog = page.locator("[data-settings-dialog]");
        await dialog.getByText("Your name").first().waitFor();
        await page.locator('[data-settings-category="statuses"]').click();
        await dialog.locator("[data-settings-no-workspace]").getByText("No workspace to set these for").waitFor();
        await page.locator('[data-settings-category="cloud"]').click();
        await dialog.getByText("No workspaces on this computer yet").waitFor();
        await page.locator('[data-settings-category="labs"]').click();
        // This computer's experiments need no workspace: the unified workflow is listed, off.
        await dialog.locator('[data-labs-switch="unifiedWorkflow"][aria-checked="false"]').waitFor();
        expect(await dialog.locator("[data-settings-read-problem]").count()).toBe(0);
        expect(await dialog.getByText("couldn't be loaded").count()).toBe(0);
      });
      await withPage(DESK, "&view=tasks", async (page) => {
        await page.getByRole("heading", { level: 1, name: "Tasks" }).waitFor();
        await page.locator("[data-add-workspace]").waitFor();
        expect(await page.locator("[data-top-new-task], [data-new-task]").count()).toBe(0);
        // C does nothing: there is no workspace for a task to go in.
        await page.locator("body").press("c");
        await page.waitForTimeout(300);
        expect(await page.getByRole("dialog").count()).toBe(0);
      });
      await withPage(PHONE, "&view=tasks", async (page) => {
        await page.getByRole("heading", { level: 1, name: "Tasks" }).waitFor();
        expect(await page.locator("[data-bar-new-task]").count()).toBe(0);
      });
    });
  });

  describe("with workspaces on the list", () => {
    beforeAll(() => {
      const make = (slug: string, tasks: number, under = "") => {
        const dir = join(code, under, slug);
        mkdirSync(join(dir, ".git"), { recursive: true });
        const ws = initWorkspace({ dir, slug });
        for (let i = 0; i < tasks; i++) ws.store.createIssue({ title: `${slug} task ${i + 1}` });
        ws.store.db.close();
        return dir;
      };
      make("acme-app", 3);
      make("docs-site", 2);
      make("pinecone", 1);
      make("recipes", 0);
      make("inventory-sync", 1, "clients/northwind/projects/2026/fourth-quarter/internal/tooling/services");
      const gone = make("archive-tools", 1);
      rmSync(gone, { recursive: true, force: true });
      const global = initWorkspace({ global: true, slug: "reading-list" });
      global.store.db.close();
      const hub = Hub.open();
      hub.registerAbsent({ slug: "travel-plans", prefix: "TRA", kind: "repo", repositoryId: "11111111-2222-3333-4444-555555555555" });
      hub.close();
    });

    const rows = (page: Page) => page.locator("[data-workspace-row]").evaluateAll((all) => all.map((row) => row.getAttribute("data-workspace-row")));
    const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-workspace-row") ?? null);

    it("draws Needs attention above On this computer, with middle-truncated paths and the filter from seven", async () => {
      await withPage(DESK, "&view=workspaces", async (page) => {
        await page.locator('[data-workspaces-view="desk"]').waitFor();
        expect(await page.locator("[data-workspaces-group]").evaluateAll((groups) => groups.map((group) => group.getAttribute("data-workspaces-group")))).toEqual([
          "Needs attention",
          "On this computer",
        ]);
        expect((await rows(page)).slice(0, 2).sort()).toEqual(["archive-tools", "travel-plans"]);
        expect(await page.locator('[data-workspace-row="archive-tools"]').textContent()).toContain("Folder not found");
        expect(await page.locator('[data-workspace-row="travel-plans"]').textContent()).toContain("Not on this computer");
        expect(await page.locator('[data-workspace-row="reading-list"]').textContent()).toContain("No folder · kept by Staple");
        expect(await page.getByRole("columnheader").allTextContents()).toEqual(["Workspace", "Location", "Sync", "Inbox", "Open tasks", "Last activity", "Actions"]);

        // A long path: the head truncates, the last segment is whole, the full path is the title.
        const long = page.locator('[data-workspace-row="inventory-sync"] [title]').first();
        expect(await long.getAttribute("title")).toContain("/clients/northwind/projects/2026/fourth-quarter/internal/tooling/services/inventory-sync");
        const [head, tail] = await long.locator("> span").evaluateAll((spans) => spans.map((span) => ({ text: span.textContent, clipped: span.scrollWidth > span.clientWidth })));
        expect(tail!.text).toBe("inventory-sync");
        expect(tail!.clipped).toBe(false);
        expect(head!.text!.endsWith("/")).toBe(true);
        expect(head!.clipped).toBe(true);

        // Eight workspaces: the toolbar is drawn, and says how many need attention.
        expect(await page.locator("[data-workspaces-toolbar] [role=status]").textContent()).toBe("8 workspaces · 2 need attention");
        await page.keyboard.press("/");
        expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-workspaces-filter"))).toBe(true);
        await page.keyboard.type("pine");
        await expect.poll(() => rows(page)).toEqual(["pinecone"]);
        expect(await page.locator("[data-workspaces-toolbar] [role=status]").textContent()).toBe("1 of 8 workspaces");
        await page.keyboard.press("Escape");
        await expect.poll(async () => (await rows(page)).length).toBe(8);

        // The top bar's verbs on this view: Add workspace filled, Find in folder beside it, no New task.
        expect(await page.locator("[data-top-add-workspace]").count()).toBe(1);
        expect(await page.locator("[data-top-find-workspaces]").count()).toBe(1);
        expect(await page.locator("[data-top-new-task]").count()).toBe(0);
      });
    });

    it("walks the rows with the keyboard: arrows move, N adds, L locates, Enter opens on Tasks", async () => {
      await withPage(DESK, "&view=workspaces", async (page) => {
        await page.locator('[data-workspaces-view="desk"]').waitFor();
        const order = await rows(page);
        await page.locator("[data-workspaces-filter]").focus();
        await page.keyboard.press("ArrowDown");
        expect(await focused(page)).toBe(order[0]);
        // Only one row is in the tab order at a time.
        expect(await page.locator('[data-workspace-row][tabindex="0"]').count()).toBe(1);
        await page.keyboard.press("ArrowUp");
        expect(await focused(page)).toBe(order[order.length - 1]);
        await page.keyboard.press("Home");
        expect(await focused(page)).toBe(order[0]);

        await page.keyboard.press("l");
        await page.locator('[data-workspace-dialog="locate"]').waitFor();
        await page.keyboard.press("Escape");
        await page.locator("[data-workspace-dialog]").waitFor({ state: "detached" });

        await page.locator('[data-workspace-row="pinecone"]').focus();
        await page.keyboard.press("n");
        await page.locator('[data-workspace-dialog="folder"]').waitFor();
        await page.keyboard.press("Escape");
        await page.locator("[data-workspace-dialog]").waitFor({ state: "detached" });

        // A folded group's rows leave the walk, and a row on screen keeps the one tab stop.
        await page.locator('[data-workspaces-group="Needs attention"] > [role=row] button[aria-expanded]').click();
        await page.locator('[data-workspace-row="archive-tools"]').waitFor({ state: "detached" });
        expect(await page.locator('[data-workspace-row][tabindex="0"]').count()).toBe(1);
        await page.locator('[data-workspace-row][tabindex="0"]').focus();
        await page.keyboard.press("End");
        await page.keyboard.press("ArrowDown");
        expect(await focused(page)).toBe(order.find((slug) => slug !== "archive-tools" && slug !== "travel-plans"));
        // The row's menu opens from the keyboard.
        await page.keyboard.press("Shift+F10");
        await page.getByRole("menuitem", { name: "Sync settings…" }).waitFor();
        await page.keyboard.press("Escape");

        await page.locator('[data-workspace-row="pinecone"]').focus();
        await page.keyboard.press("Enter");
        await expect.poll(() => param(page, "ws")).toBe("pinecone");
        expect(param(page, "view")).toBe("tasks");
      });
    });

    it("asks in the row before removing, keeps on Keep, and removes from the list only", async () => {
      await withPage(DESK, "&view=workspaces", async (page) => {
        await page.locator('[data-workspaces-view="desk"]').waitFor();
        await page.locator('[data-workspace-row="recipes"]').focus();
        await expect.poll(() => focused(page)).toBe("recipes");
        await page.keyboard.press("Delete");
        // The server previews first; whatever it answered, the row says it.
        const asked = page.locator('[data-workspace-remove="recipes"]');
        await asked.waitFor();
        await expect.poll(() => asked.getAttribute("data-remove-stage")).not.toBe("checking");
        expect(`${await asked.getAttribute("data-remove-stage")}: ${await asked.textContent()}`).toMatch(/^ready: /);
        const confirm = page.locator('[data-workspace-remove="recipes"][data-remove-stage="ready"]');
        expect(await confirm.textContent()).toContain("Remove recipes from your list?");
        expect(await confirm.textContent()).toContain("Its folder stays where it is, and you can add it again.");
        await confirm.getByRole("button", { name: "Keep" }).click();
        await confirm.waitFor({ state: "detached" });
        const before = Hub.open();
        try {
          expect(before.list().some((entry) => entry.slug === "recipes")).toBe(true);
        } finally {
          before.close();
        }

        // From the row menu this time, then confirm.
        await page.locator('[data-workspace-row="recipes"]').hover();
        await page.locator('[data-workspace-menu="recipes"]').click();
        expect(await page.getByRole("menuitem").allTextContents()).toEqual(["Open", "Open in new tab", "Copy path", "Sync settings…", "Remove from list…"]);
        await page.getByRole("menuitem", { name: "Remove from list…" }).click();
        await page.locator('[data-workspace-remove-confirm="recipes"]').click();
        await page.locator('[data-workspace-row="recipes"]').waitFor({ state: "detached" });
        const hub = Hub.open();
        try {
          expect(hub.list().some((entry) => entry.slug === "recipes")).toBe(false);
        } finally {
          hub.close();
        }
        // Unregistered, nothing deleted.
        expect(existsSync(join(code, "recipes", ".staple", "staple.db"))).toBe(true);
        // The corner notice says so, with Add it back.
        await page.locator('[data-workspace-notice="recipes"]').waitFor();
      });
    });

    it("leaves sync to Settings, and each surface links to the other once", async () => {
      await withPage(DESK, "&view=workspaces", async (page) => {
        await page.locator('[data-workspaces-view="desk"]').waitFor();
        await page.locator('[data-workspace-sync="acme-app"]').click();
        await expect.poll(() => param(page, "settings")).toBe("workspace-cloud");
        expect(param(page, "settings-ws")).toBe("acme-app");
        await page.getByRole("button", { name: "Close settings" }).click();
        await expect.poll(() => param(page, "settings")).toBeNull();

        await page.getByRole("button", { name: "Open sync settings" }).click();
        await expect.poll(() => param(page, "settings")).toBe("cloud");
        const list = page.locator("[data-cloud-hub-list]");
        await list.waitFor();
        // Settings keeps sync only: no Remove from list, no "Not on this computer" group.
        expect(await page.locator("[data-cloud-workspaces-unreachable]").count()).toBe(0);
        const actions = await page.locator("[data-cloud-workspace-menu]").evaluateAll((menus) => menus.map((menu) => menu.getAttribute("data-actions")));
        expect(actions.length).toBeGreaterThan(0);
        for (const listed of actions) expect(listed).not.toContain("remove");
        expect(await page.locator('[data-cloud-workspace="archive-tools"], [data-cloud-workspace="travel-plans"]').count()).toBe(0);

        await page.locator("[data-cloud-workspaces-pointer]").getByRole("button", { name: "Add, find or remove workspaces" }).click();
        await expect.poll(() => param(page, "settings")).toBeNull();
        await expect.poll(() => param(page, "view")).toBe("workspaces");
        await page.locator('[data-workspaces-view="desk"]').waitFor();
      });
    });

    it("stacks the rows on a phone, reached from More, with the add button in the page's header", async () => {
      await withPage(PHONE, "&view=tasks", async (page) => {
        await page.getByRole("button", { name: "More" }).click();
        await page.locator('[data-more-view="workspaces"]').click();
        await page.locator('[data-workspaces-view="phone"]').waitFor();
        expect(param(page, "view")).toBe("workspaces");
        expect(await page.locator("[data-workspaces-phone-add]").count()).toBe(1);
        // Two lines per row: the name over the location.
        expect(await page.locator('[data-workspace-row="acme-app"]').textContent()).toMatch(/acme-app.*\/code\/acme-app/);
        // Nothing wider than the screen, and the filter field's text is 16px so focus never zooms.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
        expect(await page.locator("[data-workspaces-filter]").evaluate((field) => getComputedStyle(field).fontSize)).toBe("16px");
        await page.locator("[data-workspaces-phone-add]").click();
        await page.locator('[data-workspace-dialog="folder"]').waitFor();
      });
    });
  });

  describe("with a database that will not open", () => {
    beforeAll(() => {
      const dir = join(code, "broken-db");
      mkdirSync(join(dir, ".git"), { recursive: true });
      const ws = initWorkspace({ dir, slug: "broken-db" });
      const dbPath = ws.dbPath;
      ws.store.db.close();
      for (const suffix of ["-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
      writeFileSync(dbPath, "not a database ".repeat(512));
    });

    it("still boots, serves the others, and shows the row in Needs attention as Cannot be opened", async () => {
      await withPage(DESK, "&view=workspaces", async (page) => {
        await page.locator('[data-workspaces-view="desk"]').waitFor();
        const row = page.locator('[data-workspace-row="broken-db"]');
        await row.waitFor();
        expect(await row.textContent()).toContain("Cannot be opened");
        expect(await page.locator('[data-workspaces-group="Needs attention"] [data-workspace-row="broken-db"]').count()).toBe(1);
        // The others are still served: one opens on its tasks.
        await page.locator('[data-workspace-row="pinecone"]').focus();
        await page.keyboard.press("Enter");
        await expect.poll(() => param(page, "ws")).toBe("pinecone");
        await page.getByText("pinecone task 1").first().waitFor();
      });
    });
  });
});
