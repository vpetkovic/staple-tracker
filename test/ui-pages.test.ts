/// <reference lib="dom" />
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { overrideLabsEnvForTests } from "../src/core/labs-registry.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-pages");
describe.skipIf(!!reason)("Pages in the built app", () => {
  let home: string;
  let browser: Browser;
  let ui: UiHandle;
  let ref: string;
  let epic: string;
  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "ui-pages-"));
    vi.stubEnv("STAPLE_HOME", home);
    const { store, dbPath } = initWorkspace({ global: true, slug: "acme" });
    try {
      epic = store.createIssue({ title: "Pricing", kind: "epic" }).identifier;
      ref = store.createIssue({ title: "Paid plans", parent: epic }).identifier;
      store.putDocument(ref, "notes", "Check margin");
      store.putDocument(epic, "notes", "Plans");
      const pages = store.pages();
      const project = store.projects().create({ name: "Sales" }, "Sam");
      const body = "# Guide\n\n## Team\n\n| Plan | Cost | Margin | Revenue |\n| --- | --- | --- | --- |\n| Business | $14 | example | example |";
      pages.putPage("guide", body, { title: "Guide", author: "Sam", tags: ["sales"], projectId: project.id });
      pages.linkPage("guide", ref, { mode: "pinned" });
      pages.linkPage("guide", epic);
      pages.putPage("guide", body.replace("$14", "$16"), { baseRevision: 1, author: "Sam" });
      pages.putPage("handbook", "Policy", { title: "Staff manual" });
    } finally {
      store.db.close();
    }
    ui = startUiServer({ port: 0, hub: false, db: dbPath });
    await once(ui.server, "listening");
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    ui?.close();
    if (home) rmSync(home, { recursive: true, force: true });
    overrideLabsEnvForTests(null);
    vi.unstubAllEnvs();
  });

  async function visit(query: string, run: (page: Page) => Promise<void>, flags = "pages", phone = false) {
    overrideLabsEnvForTests(flags);
    const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));
    page.setDefaultTimeout(6500);
    try {
      await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?${query}&token=${ui.token}`);
      await page.locator("[data-shell]").waitFor();
      await run(page);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }

  it("hides the rail, palette and shortcut while off", async () => {
    await visit("view=tasks", async page => {
      await page.locator("[data-nav-item]").first().waitFor();
      expect(await page.locator('[data-nav-item="view:pages"]').count()).toBe(0);
      await page.keyboard.press("g");
      await page.keyboard.press("p");
      await page.keyboard.press("Control+k");
      await page.locator("[cmdk-input]").fill("pages");
      expect(await page.getByText("Go to Pages").count()).toBe(0);
      expect(await page.locator("[data-palette-group=pages]").count()).toBe(0);
      expect(new URL(page.url()).searchParams.get("view")).toBe("tasks");
    }, "pages=off,unifiedWorkflow");
  });

  it("keeps a disabled deep link locked without reading the page", async () => {
    await visit("view=pages&open=guide", async page => {
      const locked = page.locator("[data-locked-view=pages]");
      await locked.getByText("Pages is an experiment", { exact: false }).waitFor();
      expect(await page.locator("[data-pages]").count()).toBe(0);
      expect(await page.evaluate(() => performance.getEntriesByType("resource").some(entry => entry.name.includes("/api/pages")))).toBe(false);
    }, "pages=off");
  });

  it("filters the index and clears the return address on a new visit, restoring it on browser Back", async () => {
    await visit(`view=pages&open=guide&open-ws=acme&back=acme:${ref}&back-view=tasks`, async page => {
      const back = page.locator("[data-page-return]");
      await back.waitFor();
      await page.locator("[data-pages-filter=Project]").click();
      await page.getByRole("menuitem", { name: "Sales" }).click();
      expect(await page.locator("[data-page-row]").count()).toBe(1);
      await page.getByRole("button", { name: "Clear project" }).click();
      await page.locator('[data-page-row="handbook"]').click();
      await page.locator('[data-page="handbook"]').waitFor();
      expect(await back.count()).toBe(0);
      await expect.poll(() => new URL(page.url()).searchParams.get("back")).toBeNull();
      await page.goBack();
      await back.waitFor();
      await page.goForward();
      await page.locator('[data-page="handbook"]').waitFor();
      expect(await back.count()).toBe(0);
    });
  });

  it.each(["pages", "pages,unifiedWorkflow"])("uses the rail, G P, search, history, and linked ticket drawer with %s", async flags => {
    await visit("view=tasks", async page => {
      await page.locator('[data-nav-item="view:pages"]').waitFor();
      await page.keyboard.press("g");
      await page.keyboard.press("p");
      const search = page.locator("[data-pages-search]");
      await search.waitFor();
      await page.keyboard.press("/");
      await expect.poll(() => search.evaluate(el => el === document.activeElement)).toBe(true);
      await page.keyboard.type("margin");
      await page.locator("[data-page-row] mark").first().waitFor();
      expect(await page.locator("[data-pages-fold]").first().getAttribute("aria-expanded")).toBe("false");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.locator('[data-page="guide"]').waitFor();
      await page.keyboard.press("2");
      await page.locator("[data-diff-word]").first().waitFor();
      await page.getByRole("button", { name: "Revision 1", exact: true }).click();
      await page.getByText("You are reading revision 1.", { exact: false }).waitFor();
      await page.getByText("See what changed").click();
      await page.locator("[data-diff-word]").first().waitFor();
      await expect.poll(() => new URL(page.url()).searchParams.get("from")).toBe("1");
      await page.keyboard.press("1");
      await page.locator(`[data-linked="${ref}"] button`).click();
      await page.locator("[data-detail-overlay]").waitFor();
    }, flags);
  });

  it("opens a title from the palette and searches page text", async () => {
    await visit("view=tasks", async page => {
      await page.keyboard.press("Control+k");
      await page.locator("[cmdk-input]").fill("handbook");
      await page.locator("[data-palette-group=pages]").getByText("Staff manual").click();
      await page.locator('[data-page="handbook"]').waitFor();
      await page.keyboard.press("Control+k");
      await page.locator("[cmdk-input]").fill("margin");
      await page.getByText("Search pages for", { exact: false }).click();
      await page.locator("[data-page-row] mark").first().waitFor();
      await page.locator("[data-pages-fold]").click();
      await page.locator("[data-page-row]").filter({ hasText: ref }).click();
      await page.locator('[data-detail-overlay] [role=tab][aria-selected=true]', { hasText: "Documents" }).waitFor();
    });
  });

  it.each(["drawer", "full", "nested"])("returns to the %s on Documents after a reload", async kind => {
    const full = kind === "full";
    const target = full ? epic : ref;
    const extra = full ? "&back-full=1" : kind === "nested" ? `&back-under=${epic}/work` : "";
    await visit(`view=pages&open=guide&open-ws=acme&mode=history&back=acme:${target}&back-view=tasks${extra}`, async page => {
      const back = page.locator("[data-page-return]");
      await back.waitFor();
      await page.reload();
      await back.click();
      const scope = full ? "[data-record-page]" : "[data-detail-overlay]";
      await page.locator(`${scope} [role=tab][aria-selected=true]`, { hasText: "Documents" }).waitFor();
      if (kind === "nested") await page.locator("[data-record-page] [role=tab][aria-selected=true]", { hasText: "Work" }).waitFor();
      const params = new URL(page.url()).searchParams;
      expect(params.get("view")).toBe("tasks");
      expect(params.has("back")).toBe(false);
    }, "pages,unifiedWorkflow");
  });

  it("keeps the index, reader and older revision notice inside a 390px phone", async () => {
    await visit("view=pages", async page => {
      const search = page.locator("[data-pages-search]");
      expect(await search.evaluate(el => getComputedStyle(el).fontSize)).toBe("16px");
      await page.locator('[data-page-row="guide"]').tap();
      await page.locator(".staple-page-prose td").first().waitFor();
      expect(await page.locator(".staple-page-prose td").first().evaluate(el => getComputedStyle(el).overflowWrap)).toBe("normal");
      await page.getByRole("button", { name: /History/ }).first().tap();
      await page.getByRole("button", { name: "Revision 1", exact: true }).tap();
      const actions = page.getByText("See what changed");
      await actions.waitFor();
      const title = await page.locator("[data-detail-notice] p").first().boundingBox();
      const action = await actions.boundingBox();
      expect(action!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
      expect(action!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      expect(await page.locator("[data-page-scroll]").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
      await page.getByRole("button", { name: "Back to Pages" }).tap();
      await search.waitFor();
    }, "pages", true);
  });
});
