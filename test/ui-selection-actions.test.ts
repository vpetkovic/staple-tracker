/// <reference lib="dom" />
/**
 * ACTING ON THE TREE'S SELECTION, in a real browser against the real server and the built app.
 *
 * Rows are selected the way a person does it: Space and Shift+Arrow on the keyboard, or Select
 * in a row's `⋯` menu. Queue, Priority, Label and Cancel then go to every selected row; the
 * summary names every row that changed and every row that did not, with the reason, and the
 * store holds the result. Cancel asks once for the whole selection.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the
 * same rule as ui-queue-row-menu.test.ts; in CI it must run). Everything is scratch: STAPLE_HOME
 * is a temp dir and the server is in-process on port 0.
 */
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { openWorkspace } from "../src/core/open.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, uiBundleExists, type UiHandle } from "../src/ui/server.js";

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const cache =
    process.platform === "darwin"
      ? join(userInfo().homedir, "Library", "Caches", "ms-playwright")
      : join(userInfo().homedir, ".cache", "ms-playwright");
  if (existsSync(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
}

const { chromium } = await import("playwright-core");

async function chromiumAvailable(): Promise<boolean> {
  try {
    const probe = await chromium.launch();
    await probe.close();
    return true;
  } catch {
    return false;
  }
}

const bundle = uiBundleExists();
const browserReady = bundle && (await chromiumAvailable());
const reason = !bundle ? "no UI bundle (run npm run build:ui)" : !browserReady ? "no Chromium for playwright-core" : "";
if (reason) console.warn(`ui-selection-actions: skipped — ${reason}`);
if (reason && process.env.CI) {
  describe("ui-selection-actions: a browser to run in", () => {
    it("has the UI bundle and Chromium", () => {
      throw new Error(`ui-selection-actions cannot run in CI: ${reason}.`);
    });
  });
}

let home: string;
let dbPath: string;
let ui: UiHandle;
let browser: Browser;

function withStore<T>(run: (store: WorkspaceStore) => T): T {
  const { store } = openWorkspace(dbPath);
  try {
    return run(store);
  } finally {
    store.db.close();
  }
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-selection-actions-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "pick" });
  dbPath = ws.dbPath;
  ws.store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: dbPath });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

async function openTasks(): Promise<{ page: Page; context: BrowserContext; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const port = (ui.server.address() as AddressInfo).port;
  await page.goto(`http://127.0.0.1:${port}/?view=tasks&token=${ui.token}`, { waitUntil: "networkidle" });
  return { page, context, errors };
}

const row = (page: Page, ref: string) => page.locator(`[data-testid="task-row"][data-identifier="${ref}"]:not([data-ghost])`);

/** The identifiers in screen order, for picking adjacent rows. */
const screenOrder = (page: Page) =>
  page.locator('[data-testid="task-row"]:not([data-ghost])').evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.identifier!));

/** Focus `first`, Space to select it, then Shift+ArrowDown over the next `more` rows. */
async function selectRun(page: Page, first: string, more: number): Promise<void> {
  await row(page, first).focus();
  await page.keyboard.press("Space");
  for (let i = 0; i < more; i++) await page.keyboard.press("Shift+ArrowDown");
}

describe.skipIf(Boolean(reason))("acting on a keyboard selection", () => {
  it("sets the priority of every selected row and names the row already there", async () => {
    const [a, b, c] = withStore((store) => {
      const made = ["Draft the onboarding email", "Fix the export filename", "Tidy the settings copy"].map(
        (title) => store.createIssue({ title }).identifier,
      );
      store.updateIssue(made[1]!, { priority: "high" }, "vp");
      return made;
    });
    const { page, context, errors } = await openTasks();
    try {
      const order = await screenOrder(page);
      const run = order.filter((ref) => [a, b, c].includes(ref));
      expect(run).toHaveLength(3);
      // Adjacent on screen: the three are the newest rows, in one block.
      expect(order.indexOf(run[2]!) - order.indexOf(run[0]!)).toBe(2);
      await selectRun(page, run[0]!, 2);
      const bar = page.locator("[data-selection-bar]");
      await expect.poll(() => bar.getAttribute("data-selection-bar")).toBe("3");
      expect(await bar.locator("[data-selection-count]").innerText()).toBe("3 selected");

      await bar.locator('[data-selection-action="priority"]').click();
      await page.locator('[data-selection-priority="high"]').click();
      const summary = page.locator("[data-selection-summary]");
      await summary.waitFor();
      expect(await summary.locator("[data-selection-summary-counts]").innerText()).toBe("2 changed, 1 not changed");
      const changed = await summary.locator("[data-selection-changed]").innerText();
      for (const ref of run.filter((ref) => ref !== b)) expect(changed).toContain(ref);
      expect(await summary.locator(`[data-unchanged-ref="${b}"]`).innerText()).toBe(`${b}: already high priority`);
      expect(withStore((store) => [a, b, c].map((ref) => store.getIssue(ref!).priority))).toEqual(["high", "high", "high"]);

      // The selection stays for the next action; Escape on the row clears it and the bar goes.
      await row(page, run[2]!).focus();
      await page.keyboard.press("Escape");
      await bar.waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("asks once before cancelling, cancels what it can and names the parked epic", async () => {
    const [open, epic] = withStore((store) => {
      const epic = store.createIssue({ title: "Parked billing epic", kind: "epic" }).identifier;
      store.createIssue({ title: "Billing child", parent: epic });
      store.gateIssue(epic, { owner: "vp" }, "vp");
      const open = store.createIssue({ title: "Retire the old billing page" }).identifier;
      return [open, epic];
    });
    const { page, context, errors } = await openTasks();
    try {
      await row(page, open).focus();
      await page.keyboard.press("Space");
      await row(page, epic).focus();
      await page.keyboard.press("Space");
      const bar = page.locator("[data-selection-bar]");
      await expect.poll(() => bar.getAttribute("data-selection-bar")).toBe("2");

      await bar.locator('[data-selection-action="cancel"]').click();
      const dialog = page.locator("[data-confirm-dialog]");
      await dialog.waitFor();
      expect(await dialog.innerText()).toContain("Cancel 2 tasks?");
      // Keep them: nothing is written.
      await dialog.getByRole("button", { name: "Keep them" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(withStore((store) => store.getIssue(open).status)).toBe("backlog");

      await bar.locator('[data-selection-action="cancel"]').click();
      await page.locator("[data-confirm-dialog]").getByRole("button", { name: "Cancel 2 tasks" }).click();
      const summary = page.locator("[data-selection-summary]");
      await summary.waitFor();
      expect(await summary.locator("[data-selection-summary-counts]").innerText()).toBe("1 changed, 1 not changed");
      expect(await summary.locator("[data-selection-changed]").innerText()).toBe(`Changed: ${open}`);
      expect(await summary.locator(`[data-unchanged-ref="${epic}"]`).innerText()).toMatch(/review gate/i);
      withStore((store) => {
        expect(store.getIssue(open).status).toBe("cancelled");
        expect(store.getIssue(epic).status).not.toBe("cancelled");
      });
      // The cancelled row left the list (Done hidden), so it left the selection; the epic stays.
      await expect.poll(() => bar.getAttribute("data-selection-bar")).toBe("1");
      // Focus is on the answer, not lost to the page.
      expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-selection-summary"))).toBe(true);

      // Cancel the last selected row too: nothing selected stays behind, invisibly.
      const last = withStore((store) => store.createIssue({ title: "Remove the billing banner" }).identifier);
      await page.locator("[data-selection-clear]").click();
      await row(page, last).waitFor();
      await row(page, last).focus();
      await page.keyboard.press("Space");
      await page.locator('[data-selection-action="cancel"]').click();
      await page.locator("[data-confirm-dialog]").getByRole("button", { name: "Cancel task" }).click();
      await bar.waitFor({ state: "detached" });
      await row(page, last).waitFor({ state: "detached" });
      expect(await page.locator(".staple-row-selecting").count()).toBe(0);
      expect(await page.locator('[aria-selected="true"]').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

describe.skipIf(Boolean(reason))("a one-row selection made from the row menu", () => {
  it("selects through Select, adds a label like the drawer does, and queues", async () => {
    const ref = withStore((store) => store.createIssue({ title: "Write the release notes", labels: ["docs"] }).identifier);
    const { page, context, errors } = await openTasks();
    try {
      const target = row(page, ref);
      await target.hover();
      await target.getByRole("button", { name: `Actions for ${ref}` }).click();
      await page.locator(`[data-queue-row-menu="${ref}"] [data-menu-item="select"]`).click();
      const bar = page.locator("[data-selection-bar]");
      await expect.poll(() => bar.getAttribute("data-selection-bar")).toBe("1");
      expect(await target.getAttribute("aria-selected")).toBe("true");

      await bar.locator('[data-selection-action="label"]').click();
      await page.locator("[data-selection-label-input]").fill("release");
      await page.locator("[data-selection-label-add]").click();
      const summary = page.locator("[data-selection-summary]");
      await expect.poll(() => summary.innerText()).toContain("Add label release: 1 changed");
      expect(withStore((store) => store.getIssue(ref).labels)).toEqual(["docs", "release"]);

      await bar.locator('[data-selection-action="queue"]').click();
      await expect.poll(() => summary.innerText()).toContain("Queue: 1 changed");
      expect(withStore((store) => store.queue().entries().map((entry) => entry.identifier))).toContain(ref);

      // Queue again: the same row is now named, not counted.
      await bar.locator('[data-selection-action="queue"]').click();
      await expect.poll(() => summary.innerText()).toContain(`${ref}: already queued`);

      // The menu now offers Deselect; Clear empties the selection.
      await page.locator("[data-selection-clear]").click();
      await bar.waitFor({ state: "detached" });
      expect(await target.getAttribute("aria-selected")).toBe("false");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
