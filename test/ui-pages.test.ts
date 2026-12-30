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
  let hub: UiHandle;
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
    const other = initWorkspace({ global: true, slug: "other" }).store;
    try {
      other.pages().putPage("notes", "Unfiled", { tags: ["internal"] });
      other.pages().putPage("retired", "Older guidance");
      other.pages().putPage("retired", "Final guidance", { baseRevision: 1 });
      other.pages().retractPage("retired", { baseRevision: 2, author: "Pat", reason: "Superseded", person: { via: "test" } });
    } finally {
      other.db.close();
    }
    hub = startUiServer({ port: 0, hub: true });
    await once(hub.server, "listening");
    ui = startUiServer({ port: 0, hub: false, db: dbPath });
    await once(ui.server, "listening");
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    ui?.close();
    hub?.close();
    if (home) rmSync(home, { recursive: true, force: true });
    overrideLabsEnvForTests(null);
    vi.unstubAllEnvs();
  });

  async function visit(query: string, run: (page: Page) => Promise<void>, flags = "pages", phone = false, server = ui) {
    overrideLabsEnvForTests(flags);
    const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));
    page.setDefaultTimeout(6500);
    try {
      await page.goto(`http://127.0.0.1:${(server.server.address() as AddressInfo).port}/?${query}&token=${server.token}`);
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
      await page.locator("[data-pages-filter=Tag]").click();
      await page.getByRole("menuitem", { name: "sales" }).click();
      expect(await page.locator("[data-page-row]").evaluateAll(rows => rows.map(row => row.getAttribute("data-page-row")))).toEqual(["guide"]);
      await page.getByRole("button", { name: "Clear tag" }).click();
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
      await page.keyboard.type("mar");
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

  it("shows who retracted the page, when, why and only the last standing body", async () => {
    await visit("ws=other&view=pages&open=retired&open-ws=other", async page => {
      const notice = page.locator("[data-detail-notice]");
      expect(await notice.innerText()).toContain("Retracted by Pat");
      expect(await notice.innerText()).toContain("Superseded");
      expect(await notice.locator("time").getAttribute("datetime")).toBeTruthy();
      expect(await page.locator(".staple-page-prose").innerText()).toBe("Final guidance");
      await page.getByRole("button", { name: /History/ }).click();
      await page.getByRole("button", { name: "Revision 1", exact: true }).click();
      expect(await page.locator(".staple-page-prose").innerText()).toBe("Older guidance");
      expect(await notice.first().innerText()).toContain("Retracted by Pat");
    }, "pages", false, hub);
  });

  it.each(["drawer", "full record", "phone record"])("reveals a palette selection over an open %s on Pages", async kind => {
    const full = kind !== "drawer";
    const phone = kind === "phone record";
    await visit(`view=pages&open=guide&open-ws=acme${full ? `&issue=${epic}&page=full&tab=overview` : ""}`, async page => {
      if (!full) await page.locator(`[data-linked="${ref}"] button`).click();
      await page.locator(full ? "[data-record-page]" : "[data-detail-overlay]").waitFor();
      await page.keyboard.press("Control+k");
      await page.locator("[cmdk-input]").fill("handbook");
      await page.locator("[data-palette-group=pages]").getByText("Staff manual").click();
      await page.locator('[data-page="handbook"]').waitFor();
      await expect.poll(() => page.locator("[data-record-page], [data-detail-overlay]").count()).toBe(0);
      await expect.poll(() => new URL(page.url()).searchParams.get("open")).toBe("handbook");
      const params = new URL(page.url()).searchParams;
      for (const key of ["issue", "page", "tab"]) expect(params.has(key), key).toBe(false);
      if (phone) expect(await page.locator("#pages-phone-title h1").innerText()).toBe("Staff manual");
    }, "pages,unifiedWorkflow", phone);
  });

  it("keeps a 45rem column and moves a single title into the phone header after resizing", async () => {
    await visit("view=pages&open=guide&open-ws=acme", async page => {
      expect(await page.locator(".staple-page-prose").evaluate(el =>
        parseFloat(getComputedStyle(el).maxWidth) / parseFloat(getComputedStyle(document.documentElement).fontSize))).toBe(45);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator("#pages-phone-title h1").waitFor();
      expect(await page.getByRole("heading", { name: "Guide", exact: true }).count()).toBe(1);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.locator("[data-page-head] h2").waitFor();
    });
  });

  it.each(["workspace", "view"])("forgets the reader and return address when switching %s", async target => {
    await visit(`ws=acme&view=pages&open=guide&open-ws=acme&mode=history&from=1&to=2&back=acme:${ref}&back-title=Paid+plans&back-view=tasks`, async page => {
      await page.locator("[data-diff-word]").first().waitFor();
      if (target === "workspace") {
        await page.locator('[data-workspace-switcher="head"]').click();
        await page.locator('[data-workspace-option="other"]').click();
        await page.locator('[data-page="notes"]').waitFor();
        expect(await page.locator("[data-pages-filter=Project]").count()).toBe(0);
        await page.locator("[data-pages-filter=Tag]").waitFor();
        await expect.poll(() => new URL(page.url()).searchParams.get("open-ws")).toBe("other");
      } else {
        await page.locator('[data-nav-item="view:tree"]').click();
        await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("tasks");
        expect(new URL(page.url()).searchParams.has("open")).toBe(false);
        await page.locator('[data-nav-item="view:pages"]').click();
        await page.locator("[data-page]").waitFor();
      }
      const params = new URL(page.url()).searchParams;
      for (const key of ["back", "back-title", "back-view", "from", "to"]) expect(params.has(key), key).toBe(false);
      expect(params.get("mode")).not.toBe("history");
      expect(await page.locator("[data-page-return]").count()).toBe(0);
    }, "pages", false, hub);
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
      for (const label of ["Project", "Tag"]) {
        const trigger = page.locator(`[data-pages-filter="${label}"]`);
        expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await trigger.tap();
        const option = page.getByRole("menuitem", { name: /sales/i });
        await option.waitFor();
        expect(await option.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(44);
        await option.tap();
        const clear = page.getByRole("button", { name: `Clear ${label.toLowerCase()}` });
        expect((await clear.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await clear.tap();
      }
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
