/// <reference lib="dom" />
/**
 * Reordering the navigation, in the built page: by button, by key, by mouse and by finger; saved
 * once for the computer and followed by a page open elsewhere; and the phone's sheet that holds it.
 */
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright-core";
import { readConfig, updateConfig } from "../src/config/index.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const cache = process.platform === "darwin" ? join(userInfo().homedir, "Library", "Caches", "ms-playwright") : join(userInfo().homedir, ".cache", "ms-playwright");
  if (existsSync(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
}
const { chromium } = await import("playwright-core");

let browser: Browser;
let ui: UiHandle;
let home: string;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-nav-order-"));
  process.env.STAPLE_HOME = home;
  const ws = initWorkspace({ global: true, slug: "acme" });
  ws.store.createIssue({ title: "A task to list" });
  ws.store.db.close();
  // The order is the computer's: it saves with several workspaces on the list and none named.
  initWorkspace({ global: true, slug: "borough" }).store.db.close();
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterEach(() => void updateConfig(home, { navigation: "" }));

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const DESK = { viewport: { width: 1280, height: 800 } } satisfies BrowserContextOptions;
const PHONE = { viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true } satisfies BrowserContextOptions;
const DEFAULT = ["tree", "plan", "milestones", "graph", "/", "autopilot", "queue", "flows"];

/** A page on Tasks, or on `search`, and how many times it saved a computer setting. */
async function open(options: BrowserContextOptions, search = ""): Promise<{ page: Page; saves: () => string[]; close: () => Promise<void> }> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const saves: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/settings")) saves.push((request.postDataJSON() as { ops: { value: string }[] }).ops[0]!.value);
  });
  await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?token=${ui.token}&ws=acme${search}`);
  await page.locator("[data-nav-rail], [data-view-tabs]").first().waitFor();
  return { page, saves: () => saves, close: () => context.close() };
}

const stored = () => readConfig(home).config.navigation;
const ids = (page: Page, selector: string, attribute: string) => page.locator(selector).evaluateAll((nodes, name) => nodes.map((node) => node.getAttribute(name)!), attribute);
const listed = (page: Page) => page.locator("[data-reorder-list] > *").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-reorder-row") ?? node.getAttribute("data-reorder-fixed")!));
const tabs = (page: Page) => ids(page, "[data-view-tabs] [data-view-tab]", "data-view-tab");
const spoken = (page: Page) => page.locator("[data-reorder-spoken]").textContent();
/** The rail's workspace pages, top to bottom. */
const rail = async (page: Page) => (await ids(page, '[data-nav-rail] [data-nav-item^="view:"]', "data-nav-item")).map((id) => id.slice(5)).filter((id) => DEFAULT.includes(id));
const centre = async (target: Locator) => {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

describe("Settings › Navigation", () => {
  it("moves a page by its buttons and by Alt with the arrows, says where it went, keeps the focus, and saves a burst once", async () => {
    const { page, saves, close } = await open(DESK, "&settings=navigation");
    try {
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
      await button("Move Graph down").click();
      // Across the divider: the same place in the count, in the other group.
      await expect.poll(() => listed(page)).toEqual(["tree", "plan", "milestones", "/", "graph", "autopilot", "queue", "flows"]);
      await expect.poll(() => spoken(page)).toBe("Graph, 4 of 7, second group");
      expect(await focused()).toBe("Move Graph down");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Alt+ArrowDown");
      await page.keyboard.press("Alt+ArrowDown");
      expect(await listed(page)).toEqual(["tree", "plan", "milestones", "/", "autopilot", "queue", "flows", "graph"]);
      await expect.poll(() => spoken(page)).toBe("Graph, 7 of 7, second group");
      // Its down button is disabled at the end, so the focus is on the other one.
      expect(await button("Move Graph down").isDisabled()).toBe(true);
      expect(await focused()).toBe("Move Graph up");
      // The page behind follows at once, and the computer once the moves stop.
      expect(await rail(page)).toEqual(["tree", "plan", "milestones", "autopilot", "queue", "flows", "graph"]);
      await expect.poll(stored).toBe("tree,plan,milestones/autopilot,queue,flows,graph");
      await page.getByText("Saved for this computer; the phone follows.").waitFor();
      // Moves made in one go are one save, however long the ones above took.
      const before = saves().length;
      await page.evaluate(async () => {
        for (let i = 0; i < 3; i += 1) {
          document.querySelector<HTMLElement>('[data-reorder-row="graph"] [data-reorder-control="up"]')!.click();
          await new Promise(requestAnimationFrame);
        }
      });
      await expect.poll(stored).toBe("tree,plan,milestones/graph,autopilot,queue,flows");
      await page.waitForTimeout(1_000);
      expect(saves().slice(before)).toEqual(["tree,plan,milestones/graph,autopilot,queue,flows"]);

      const reset = button("Reset to default");
      await reset.click();
      expect(await listed(page)).toEqual(DEFAULT);
      expect(await reset.getAttribute("aria-disabled")).toBe("true");
      expect(await reset.evaluate((node) => node === document.activeElement)).toBe(true);
      await expect.poll(stored).toBe("");
      await page.getByText("This is the default order. It is the phone's too.").waitFor();
    } finally {
      await close();
    }
  });

  it("moves a page dragged by its handle, over the divider, and lets go of a drag taken nowhere", async () => {
    const { page, close } = await open(DESK, "&settings=navigation");
    try {
      const handle = (name: string) => page.getByRole("button", { name: `Drag ${name} to reorder` });
      const from = await centre(handle("Queue"));
      const to = await centre(page.locator('[data-reorder-row="plan"]'));
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x, from.y - 20, { steps: 4 });
      await page.mouse.move(from.x, to.y, { steps: 8 });
      // The line says where it lands.
      await page.locator('[data-reorder-row="plan"] [data-reorder-drop]').waitFor();
      await page.mouse.up();
      await expect.poll(() => listed(page)).toEqual(["tree", "queue", "plan", "milestones", "graph", "/", "autopilot", "flows"]);
      await expect.poll(() => spoken(page)).toBe("Queue, 2 of 7, first group");

      const tasks = await centre(handle("Tasks"));
      await page.mouse.move(tasks.x, tasks.y);
      await page.mouse.down();
      await page.mouse.move(tasks.x, tasks.y + 8, { steps: 3 });
      await page.mouse.up();
      expect((await listed(page))[0]).toBe("tree");
      // Closing the sheet saves what the pause has not.
      await page.keyboard.press("Escape");
      await expect.poll(stored, { timeout: 550 }).toBe("tree,queue,plan,milestones,graph/autopilot,flows");
    } finally {
      await close();
    }
  });

  it("says in the page's corner that a save sent as the editor closed was refused, and puts the order back", async () => {
    const { page, close } = await open(DESK, "&settings=navigation");
    try {
      await page.route("**/api/settings", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "The disk is full.", message: "The disk is full.", code: "conflict" }) }) : route.continue()));
      await page.getByRole("button", { name: "Move Flows up", exact: true }).click();
      await page.keyboard.press("Escape");
      const notice = page.locator("[data-navigation-notice]");
      await notice.filter({ hasText: "The disk is full." }).waitFor();
      expect(await rail(page)).toEqual(DEFAULT.filter((id) => id !== "/"));
      await notice.getByRole("button", { name: /^Dismiss/ }).click();
      await notice.waitFor({ state: "detached" });
      expect(stored()).toBe("");
    } finally {
      await close();
    }
  });

  it("is opened from the palette, whose Go to list and the narrow rail follow the order", async () => {
    updateConfig(home, { navigation: "flows,tree/graph,plan,milestones,autopilot,queue" });
    const { page, close } = await open(DESK);
    const order = ["flows", "tree", "graph", "plan", "milestones", "autopilot", "queue"];
    try {
      expect(await rail(page)).toEqual(order);
      await page.keyboard.press("[");
      await page.locator('[data-nav-rail][data-rail-mode="narrow"]').waitFor();
      expect(await rail(page)).toEqual(order);
      await page.keyboard.press("ControlOrMeta+k");
      const names = ["Flows", "Graph", "Plan", "Milestones", "Autopilot", "Queue"];
      const goTo = async () => (await page.getByRole("option").allTextContents()).map((text) => /Go to (\w+)/.exec(text)?.[1] ?? "").filter((name) => names.includes(name));
      await expect.poll(goTo).toEqual(names);
      await page.getByPlaceholder(/./).last().fill("customize");
      await page.getByRole("option", { name: /Customize navigation/ }).click();
      await page.getByRole("heading", { name: "Navigation", exact: true }).waitFor();
      // The heading is drawn before the list it names.
      await expect.poll(() => listed(page)).toEqual(["flows", "tree", "/", ...order.slice(2)]);
    } finally {
      await close();
    }
  });
});

describe("the phone's More › Edit", () => {
  it("is one sheet that does not scroll at 375x667; its order is the desk's a moment later, and the desk's reset the phone's", async () => {
    const desk = await open(DESK, "&settings=navigation");
    const phone = await open(PHONE);
    try {
      expect(await tabs(phone.page)).toEqual(["attention", "tree", "plan", "milestones", "more"]);
      await phone.page.locator('[data-view-tab="more"]').tap();
      await phone.page.getByRole("button", { name: "Edit navigation" }).tap();
      const sheet = phone.page.locator('[data-sheet="edit-navigation"]');
      await sheet.locator("[data-reorder-list]").waitFor();
      expect(await phone.page.locator('[data-sheet="more-views"]').count()).toBe(0);
      expect(await sheet.evaluate((node) => [...node.querySelectorAll("*")].filter((child) => child.scrollHeight > child.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(child).overflowY)).length)).toBe(0);
      expect(await sheet.locator("[data-reorder-row]").first().evaluate((node) => node.getBoundingClientRect().height)).toBe(44);
      // The handle is drawn 28x32 and answers a finger over 44x44.
      const handle = () => sheet.getByRole("button", { name: "Drag Plan to reorder" }).evaluate((node) => {
        const box = node.getBoundingClientRect();
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        return { drawn: [box.width, box.height], reached: [[-21, 0], [21, 0], [0, -21], [0, 21]].map(([dx, dy]) => document.elementFromPoint(x + dx!, y + dy!)?.closest("button") === node) };
      });
      // Once the sheet has risen.
      await expect.poll(handle).toEqual({ drawn: [28, 32], reached: [true, true, true, true] });

      await sheet.getByRole("button", { name: "Move Autopilot up", exact: true }).tap();
      for (let i = 0; i < 4; i += 1) await sheet.getByRole("button", { name: "Move Autopilot up", exact: true }).tap();
      expect(await tabs(phone.page)).toEqual(["attention", "autopilot", "tree", "plan", "more"]);
      await expect.poll(() => rail(desk.page), { timeout: 6_000 }).toEqual(["autopilot", "tree", "plan", "milestones", "graph", "queue", "flows"]);

      await desk.page.getByRole("button", { name: "Reset to default" }).click();
      await expect.poll(() => tabs(phone.page), { timeout: 6_000 }).toEqual(["attention", "tree", "plan", "milestones", "more"]);
      expect(await sheet.locator("[data-nav-order-reset]").getAttribute("aria-disabled")).toBe("true");

      // Back closes the sheet, and the focus is on More.
      await phone.page.goBack();
      await sheet.waitFor({ state: "detached" });
      await expect.poll(() => phone.page.evaluate(() => document.activeElement?.getAttribute("data-view-tab"))).toBe("more");
    } finally {
      await phone.close();
      await desk.close();
    }
  }, 40_000);

  it("moves a page under a finger, and the page does not scroll with it", async () => {
    const { page, close } = await open(PHONE);
    try {
      await page.locator('[data-view-tab="more"]').tap();
      await page.getByRole("button", { name: "Edit navigation" }).tap();
      const handle = page.getByRole("button", { name: "Drag Flows to reorder" });
      await handle.waitFor();
      // Where the list does scroll (Settings on a short phone), the browser would take the drag for a scroll.
      expect(await handle.evaluate((node) => getComputedStyle(node).touchAction)).toBe("none");
      await page.waitForTimeout(350); // The sheet has risen.
      const from = await centre(handle);
      const to = await centre(page.locator('[data-reorder-row="tree"]'));
      const touch = await page.context().newCDPSession(page);
      const at = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x: from.x, y }] });
      await at("touchStart", from.y);
      for (let step = 1; step <= 10; step += 1) await at("touchMove", from.y + ((to.y - from.y) * step) / 10);
      await page.locator('[data-reorder-row="tree"] [data-reorder-drop]').waitFor();
      await at("touchEnd");
      await expect.poll(() => listed(page)).toEqual(["flows", "tree", "plan", "milestones", "graph", "/", "autopilot", "queue"]);
      expect(await tabs(page)).toEqual(["attention", "flows", "tree", "plan", "more"]);
      await expect.poll(() => spoken(page)).toBe("Flows, 1 of 7, first group");
      expect(await page.locator('[data-sheet="edit-navigation"]').count()).toBe(1);
    } finally {
      await close();
    }
  });
});
