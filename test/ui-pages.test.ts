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
  let regional: string;
  let pin: string;
  let done: string;
  let source: string;
  let empty: string;
  let milestone: string;
  let idea: string;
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
      pin = store.createIssue({ title: "Update checkout" }).identifier;
      done = store.createIssue({ title: "Last quarter" }).identifier;
      source = store.createIssue({ title: "Billing policy" }).identifier;
      empty = store.createIssue({ title: "Review rates" }).identifier;
      store.putDocument(source, "plan", "Plan for next quarter");
      store.putDocument(source, "billing-notes", "Old invoices");
      store.putDocument(source, "billing-notes", "Keep existing invoices");
      store.putDocument(source, "worklog", "Notes");
      store.putDocument(source, "brief", "Summary");
      store.putDocument(source, "evidence", `Media type: image/png\nSHA-256: ${"0".repeat(64)}\n\n${"Z".repeat(100)}`);
      pages.putPage("rates", "Initial", { title: "Pricing model" });
      pages.putPage("rates", "Business costs $14", { baseRevision: 1, author: "Sam" });
      for (const target of [pin, done]) pages.linkPage("rates", target, { mode: "pinned" });
      pages.putPage("rates", "Annual discount", { baseRevision: 2, changeSummary: "Adjust annual discount" });
      pages.putPage("rates", "Business costs $18", { baseRevision: 3, changeSummary: "Raise monthly rate" });
      pages.putPage("obsolete", "Withdrawn instructions");
      pages.linkPage("obsolete", done);
      pages.retractPage("obsolete", { baseRevision: 1, reason: "No longer approved", author: "Sam", person: { via: "test" } });
      store.updateIssue(done, { status: "done" }, "Sam");
      const launch = store.milestones().create({ title: "Launch" }, "Sam");
      if (!("id" in launch.milestone)) throw new Error("Expected a saved milestone");
      milestone = store.getIssue(launch.milestone.id).identifier;
      store.putDocument(milestone, "plan", "Rollout criteria");
      pages.linkPage("rates", milestone);
      idea = store.plan().capture({ title: "New regions" }, "Sam", { person: { via: "plan_view" } }).id;
      store.putDocument(idea, "locations", "Regional pricing");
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
      other.createIssue({ title: "Other workspace work" });
      other.pages().putPage("notes", "Unfiled", { tags: ["internal"] });
      regional = other.createIssue({ title: "Regional checklist" }).identifier;
      other.putDocument(regional, "notes", "Regional guidance");
      other.pages().linkPage("notes", regional);
      other.pages().putPage("legacy", "Original guidance");
      other.pages().archivePage("legacy", { person: { via: "test" } });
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
      await page.locator("[data-create-menu-trigger]").click();
      await page.locator("[data-create-item=task]").waitFor();
      expect(await page.locator("[data-create-item=page]").count()).toBe(0);
      await page.keyboard.press("Escape");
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
      await page.locator(`[data-linked="${ref}"] button:first-child`).click();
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
      if (!full) await page.locator(`[data-linked="${ref}"] button:first-child`).click();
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
      await page.locator("[data-bar-new-task]").waitFor();
      await page.locator("[data-pages-index] [data-new-page]").tap();
      await page.locator("#page-title").waitFor();
      expect(await page.getByRole("dialog").evaluate(el => [el.clientWidth, el.scrollWidth])).toEqual([390, 390]);
      await button(page, "Cancel").tap();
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

  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
  async function drawerTab(page: Page, id: string) {
    const drawer = page.locator("[data-detail-overlay]");
    await drawer.locator("[data-tab-trigger]").first().waitFor();
    const tab = drawer.locator(`[data-tab-trigger="${id}"]`);
    if (await tab.isVisible()) await tab.click();
    else {
      await drawer.locator("[data-tab-more]").click();
      await page.locator(`[data-tab-more-item="${id}"]`).click();
    }
    await drawer.locator(`[data-tab-trigger="${id}"][aria-selected=true]`).waitFor();
  }

  it("reads the held revision, compares exactly the missed changes and moves the pin", async () => {
    await visit(`view=tasks&issue=${pin}`, async page => {
      await drawerTab(page, "documents");
      const chip = page.locator("[data-page-chip=rates]");
      expect(await chip.innerText()).toMatch(/pinned r2.*2 behind/s);
      await chip.click();
      const reader = page.locator("[data-ticket-page=rates]");
      expect(await reader.innerText()).toContain("Business costs $14");
      expect(await reader.innerText()).not.toContain("Business costs $18");
      expect(await reader.innerText()).toMatch(/r3.*Adjust annual discount.*r4.*Raise monthly rate/s);
      await button(page, "See what changed").click();
      await page.locator("[data-page-history] [data-diff-word]").first().waitFor();
      const params = new URL(page.url()).searchParams;
      expect([params.get("from"), params.get("to")]).toEqual(["2", "4"]);
      await page.reload();
      await page.locator("[data-page-return]").click();
      await reader.waitFor();
      await button(page, "Move the pin to r4").click();
      await reader.getByText(/Business costs \$18/).waitFor();
      expect(await chip.innerText()).toContain("pinned r4");
      expect(await page.locator("[data-page-behind]").count()).toBe(0);
    });
  });

  it("keeps finished pins quiet and replaces withdrawn text with the reason", async () => {
    await visit(`view=tasks&issue=${done}`, async page => {
      await drawerTab(page, "documents");
      const chip = page.locator("[data-page-chip=rates]");
      await chip.click();
      expect(await chip.innerText()).toContain("pinned r2");
      const docs = page.locator("[data-documents-tab]");
      expect(await docs.innerText()).not.toContain("behind");
      expect(await docs.locator("[data-page-behind]").count()).toBe(0);
      await docs.locator("[data-page-chip=obsolete] .line-through").click();
      const reader = docs.locator("[data-ticket-page=obsolete]");
      expect(await reader.innerText()).toContain("No longer approved");
      expect(await reader.innerText()).not.toContain("Withdrawn instructions");
      expect(await reader.locator(".staple-document-prose").count()).toBe(0);
    });
  });

  it.each(["drawer", "full", "nested", "nested without reload"])("opens Pages from the %s and restores the chosen link", async kind => {
    const full = kind === "full";
    const nested = kind.startsWith("nested");
    await visit(`view=tasks&issue=${full || nested ? epic : ref}${full || nested ? "&page=full&tab=" + (full ? "documents" : "work") : ""}`, async page => {
      if (nested) await page.locator(`[data-feature-work] [data-identifier="${ref}"]`).click();
      if (!full) await drawerTab(page, "documents");
      const scope = page.locator(full ? "[data-record-page]" : "[data-detail-overlay]");
      await scope.locator("[data-page-chip=guide]").click();
      const prose = scope.locator("[data-ticket-page=guide] .staple-document-prose");
      const width = (await prose.boundingBox())!.width;
      if (full) {
        expect(width).toBeGreaterThan(720);
        expect(width).toBe((await scope.locator("[data-documents-tab]").boundingBox())!.width);
      } else expect(width).toBeLessThanOrEqual(720);
      await button(page, "Open in Pages").click();
      const back = page.locator("[data-page-return]");
      await back.waitFor();
      expect(await back.innerText()).toContain(full ? epic : ref);
      expect(await back.innerText()).toContain(full ? "Pricing" : "Paid plans");
      const origin = new URL(page.url()).searchParams;
      expect(origin.get("back-issue")).toBe(full ? epic : ref);
      expect(origin.get("back-tab")).toBe(full ? null : nested ? "work" : "documents");
      expect(origin.get("back-selected")).toMatch(/^page:/);
      expect(origin.get("back-page")).toBe(nested ? epic : null);
      if (!full) expect(await page.locator(".staple-page-prose").innerText()).toContain("$14");
      if (kind === "nested without reload") await expect.poll(() => page.locator("[data-detail-overlay]").count()).toBe(0);
      else await page.reload();
      await back.click();
      await prose.waitFor();
      expect(await scope.locator("[data-page-chip=guide]").getAttribute("aria-pressed")).toBe("true");
      const restored = new URL(page.url()).searchParams;
      expect(restored.get("view")).toBe("tasks");
      expect([...restored.keys()].some(key => key.startsWith("back"))).toBe(false);
      if (nested) await page.locator("[data-record-page] [role=tab][aria-selected=true]", { hasText: "Work" }).waitFor();
    }, "pages,unifiedWorkflow");
  });

  it("restores a drawer immediately when Back is pressed as soon as Pages renders", async () => {
    await visit("view=tasks", async page => {
      await page.locator(`[data-identifier="${pin}"]`).first().click();
      await drawerTab(page, "documents");
      await page.locator("[data-page-chip=rates]").click();
      // Click in the first render and inspect the destination before another timer can repair it.
      const returned = page.evaluate(() => new Promise<string | null>(resolve => {
        const observer = new MutationObserver(() => {
          const back = document.querySelector<HTMLButtonElement>("[data-page-return]");
          if (!back) return;
          observer.disconnect();
          const push = history.pushState.bind(history);
          history.pushState = (...args) => {
            push(...args);
            if (new URLSearchParams(location.search).get("view") !== "tasks") return;
            history.pushState = push;
            queueMicrotask(() => resolve(new URLSearchParams(location.search).get("issue")));
          };
          back.click();
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }));
      await button(page, "Open in Pages").click();
      expect(await returned).toBe(pin);
      await page.locator("[data-detail-overlay][data-state=open] [data-ticket-page=rates]").waitFor();
      await page.goBack();
      await page.locator("[data-detail-overlay]").waitFor({ state: "detached" });
      expect(new URL(page.url()).searchParams.get("view")).toBe("tasks");
    }, "pages,unifiedWorkflow");
  });

  it("keeps the host feature in its own workspace when returning to a nested ticket", async () => {
    await visit(`view=tasks&issue=${epic}&issue-ws=acme&page=full&tab=work`, async page => {
      await page.locator("[data-feature-work]").waitFor();
      await page.keyboard.press("Control+k");
      await page.locator("[cmdk-input]").fill("Regional checklist");
      await page.locator(`[cmdk-item][data-value="open:other:${regional}"]`).click();
      await drawerTab(page, "documents");
      await page.locator("[data-page-chip=notes]").click();
      await button(page, "Open in Pages").click();
      await page.locator("[data-page-return]").waitFor();
      expect(new URL(page.url()).searchParams.get("back-page-ws")).toBe("acme");
      await page.reload();
      await page.locator("[data-page-return]").click();
      await page.locator("[data-detail-overlay] [data-ticket-page=notes]").waitFor();
      await page.locator(`[data-feature-work] [data-identifier="${ref}"]`).waitFor();
      await page.keyboard.press("Escape");
      await page.waitForURL(url => url.searchParams.get("issue") === epic && url.searchParams.get("issue-ws") === "acme" && url.searchParams.get("tab") === "work");
    }, "pages,unifiedWorkflow", false, hub);
  });

  it("checks promote names in the ticket workspace across all page states", async () => {
    await visit(`ws=acme&view=tasks&issue=${regional}&issue-ws=other`, async page => {
      await drawerTab(page, "documents");
      await button(page, "Promote to page").click();
      for (const [name, state] of [["notes", "active"], ["legacy", "archived"], ["retired", "retracted"]] as const) {
        await page.locator("#page-name").fill(name);
        await page.getByText(`other already has a page called ${name} (${state}).`).waitFor();
        expect(await button(page, "Promote").isDisabled()).toBe(true);
      }
    }, "pages", false, hub);
  });

  it.each([true, false])("fills the milestone tab with its own and linked text (Pages enabled %s)", async on => {
    await visit(`view=tasks&issue=${milestone}&page=full&tab=documents`, async page => {
      const docs = page.locator("[data-record-page] [data-documents-tab]");
      for (const width of [900, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        if (on) await docs.locator("[data-document-chip] button").click();
        await docs.locator("[data-document-body]").waitFor();
        // Compare in one layout frame, including during the rail's resize transition.
        const gap = () => docs.locator(".staple-document-prose").evaluate(el =>
          el.closest("[data-documents-tab]")!.getBoundingClientRect().width - el.getBoundingClientRect().width);
        expect(await gap()).toBe(0);
        if (on) {
          await docs.locator("[data-page-chip=rates]").click();
          await docs.locator("[data-ticket-page=rates]").waitFor();
          expect(await gap()).toBe(0);
        } else expect(await docs.locator("[data-ticket-pages]").count()).toBe(0);
      }
    }, on ? "pages,unifiedWorkflow" : "pages=off,unifiedWorkflow");
  });

  it("can promote an idea document and return from its page", async () => {
    await visit(`view=plan&issue=${idea}&page=full&tab=documents`, async page => {
      await button(page, "Promote to page").click();
      await button(page, "Promote").click();
      const became = button(page, "Became Locations");
      await became.click();
      await page.locator("[data-page-return]").click();
      await became.waitFor();
      expect(await page.locator("[data-document-body]").innerText()).toContain("Regional pricing");
    }, "pages,unifiedWorkflow");
  });

  it("promotes a document without changing it and returns to that document", async () => {
    await visit(`view=tasks&issue=${source}`, async page => {
      await drawerTab(page, "documents");
      const promote = button(page, "Promote to page");
      for (const key of ["Worklog", "Brief", "Evidence"]) {
        await button(page, key).click();
        await page.locator("[data-document-body]").waitFor();
        expect(await promote.count(), key).toBe(0);
      }
      await button(page, "Billing notes").click();
      await promote.click();
      expect(await page.locator("#page-title").inputValue()).toBe("Billing notes");
      expect(await page.locator("#page-name").inputValue()).toBe("billing-notes");
      await page.locator("[role=dialog]").getByRole("button", { name: "Promote" }).click();
      const became = button(page, "Became Billing notes");
      await became.waitFor();
      await page.locator("[data-page-chip=billing-notes]").waitFor();
      expect(await page.locator("[data-document-head]").innerText()).toContain("revision 2");
      await became.click();
      await page.locator(`[data-linked="${source}"]`).waitFor();
      expect(await page.locator(".staple-page-prose").innerText()).toContain("Keep existing invoices");
      await page.reload();
      await page.locator("[data-page-return]").click();
      await became.waitFor();
      expect(await page.locator("[data-document-body]").innerText()).toContain("Keep existing invoices");
      await button(page, "History 2").click();
      const rows = page.locator("[data-document-revisions]");
      expect(await rows.locator("li").count()).toBe(2);
      expect(await rows.evaluate(el => parseFloat(getComputedStyle(el).marginBottom))).toBeGreaterThan(0);
    });
  });

  it("links a specific revision, unlinks it and follows the latest", async () => {
    await visit(`view=tasks&issue=${empty}`, async page => {
      await drawerTab(page, "documents");
      const chip = page.locator("[data-page-chip=rates]");
      for (const pinned of [true, false]) {
        await button(page, "Link a page").click();
        const picker = page.locator("[data-searchable-select=link-page]");
        await picker.click();
        await page.locator("[data-select-search=link-page]").fill(pinned ? "pricing" : "rates");
        const option = page.locator("[data-select-option=rates]");
        await option.getByText("Pricing model").waitFor();
        expect(await page.locator("[data-select-option=guide]").count()).toBe(0);
        await option.getByText("rates", { exact: true }).click();
        await button(page, "Remove rates").waitFor();
        expect(await picker.innerText()).toBe("Change page");
        expect(await page.locator("#link-kind").innerText()).toBe("Live");
        if (pinned) {
          await choose(page, "link-kind", "Pinned");
          const revision = page.locator("#link-revision[data-slot=select-trigger]");
          await revision.getByText("r4 · Raise monthly rate").waitFor();
          await revision.click();
          await page.getByRole("option", { name: "r3 · Adjust annual discount" }).waitFor();
          await page.getByRole("option", { name: "r2", exact: true }).click();
        } else {
          expect(await page.locator("#link-revision").count()).toBe(0);
        }
        await button(page, "Link").click();
        await chip.click();
        expect(await chip.innerText()).toContain(pinned ? "pinned r2" : "live");
        expect(await page.locator("[data-ticket-page=rates]").innerText()).toContain(pinned ? "$14" : "$18");
        await button(page, "More for this link").click();
        await page.getByRole("menuitem", { name: "Unlink" }).click();
        await chip.waitFor({ state: "detached" });
      }
    });
  });

  it.each([true, false])("shows page costs without adding page text only with Pages enabled (%s)", async on => {
    await visit(`view=tasks&issue=${ref}`, async page => {
      await drawerTab(page, "documents");
      await page.locator("[data-document-body]").waitFor();
      const docs = page.locator("[data-documents-tab]");
      expect(await docs.innerText()).toContain("Check margin");
      expect(await docs.locator("[data-ticket-pages]").count()).toBe(on ? 1 : 0);
      expect(await button(page, "Promote to page").count()).toBe(on ? 1 : 0);
      await drawerTab(page, "agent");
      const pane = page.getByRole("group", { name: "Agent context" });
      await pane.waitFor();
      if (on) {
        expect(await pane.innerText()).toContain("1 page");
        expect(await pane.innerText()).toContain("1 pin is behind");
        expect(await page.getByLabel("Where the size goes").innerText()).toMatch(/Pages <?\d+%/);
        await page.getByText(/The linked page is named here, not included.*get_page/).waitFor();
      } else {
        expect(await pane.innerText()).not.toContain("Pages");
        expect(await page.getByText(/get_page/).count()).toBe(0);
      }
      await page.getByRole("switch", { name: "Include document bodies" }).click();
      await page.getByRole("button", { name: /Show all .* lines/ }).click();
      const payload = page.getByRole("region", { name: "Agent payload" }).locator("pre");
      await payload.getByText(/Check margin/).waitFor();
      expect(await payload.innerText()).not.toContain("$14");
      expect((await payload.innerText()).includes('"pages"')).toBe(on);
    }, on ? "pages" : "pages=off");
  });

  async function write(page: Page, path: string, data: object) {
    const response = await page.request.post(new URL("/api/pages" + path, page.url()).href, {
      headers: { "x-staple-token": ui.token },
      data: { ws: "acme", ...data },
    });
    expect(response.status()).toBe(200);
  }
  async function put(page: Page, name: string, body: string, baseRevision?: number) {
    await write(page, "", { name, body, baseRevision, actor: "Sam", changeSummary: "Adjusted the price" });
  }
  async function edit(page: Page, name: string, body = "Original") {
    await put(page, name, body);
    await page.locator(`[data-page-row="${name}"]`).click();
    await page.locator(`[data-page="${name}"] [data-page-edit]`).click();
    return page.locator("[data-page-text]");
  }
  async function menu(page: Page, name: string) {
    await page.locator("[data-page-menu]").click();
    await page.getByRole("menuitem", { name }).click();
  }

  it.each(["pages,unifiedWorkflow=off", "pages,unifiedWorkflow"])("opens New page from the New task menu with %s", async flags => {
    await visit("view=pages&open=guide", async page => {
      await page.locator("[data-top-new-task]").click();
      await page.locator("[data-create-dialog]").waitFor();
      await page.keyboard.press("Escape");
      await button(page, "More to create").click();
      await page.locator("[data-create-item=page]").getByText("New page").click();
      await page.locator("#page-title").waitFor();
    }, flags);
  });

  it("keeps C for tasks, opens New page from the index and palette and imports the original Markdown", async () => {
    await visit("view=pages&open=guide", async page => {
      await page.locator("[data-page-edit]").waitFor();
      expect(await page.locator("[data-top-new-task]").count()).toBe(1);
      await page.keyboard.press("c");
      await page.locator("[data-create-dialog]").waitFor();
      await page.keyboard.press("Escape");
      await button(page, "New page").click();
      await page.locator("#page-title").fill("Guide");
      await page.getByText(/already has a page called guide \(active\)/).waitFor();
      await page.locator("#page-name").fill("link");
      await page.getByText(/reserved for a command/).waitFor();
      await button(page, "Cancel").click();
      await page.keyboard.press("Control+k");
      await page.locator("[cmdk-input]").fill("new page");
      await page.getByRole("option", { name: "New page", exact: true }).click();
      const body = "Introduction\r\n\r\n# Release Checklist\r\n\r\nKeep **everything**.\r\n";
      const picker = page.locator('[role=dialog] input[type=file]');
      await picker.setInputFiles({ name: "Team Handbook.md", mimeType: "text/markdown", buffer: Buffer.from("No title") });
      await expect.poll(() => page.locator("#page-name").inputValue()).toBe("team-handbook");
      await picker.setInputFiles({ name: "import.md", mimeType: "text/markdown", buffer: Buffer.from(body) });
      await expect.poll(() => page.locator("#page-name").inputValue()).toBe("release-checklist");
      await button(page, "Create page").click();
      await page.locator('[data-page="release-checklist"] .staple-page-prose strong').waitFor();
      const response = await page.request.get(new URL("/api/pages/get?ws=acme&name=release-checklist", page.url()).href, { headers: { "x-staple-token": ui.token } });
      expect((await response.json()).body).toBe(body);
    });
  });

  async function choose(page: Page, id: string, name: string) {
    await page.locator(`#${id}[data-slot=select-trigger]`).click();
    await page.getByRole("option", { name, exact: true }).click();
  }

  it("creates with N, previews and saves, edits details and links a pinned task", async () => {
    await visit("view=pages&open=guide", async page => {
      await page.locator("[data-page-edit]").waitFor();
      await page.keyboard.press("n");
      await page.locator("#page-title").fill("Billing policy");
      await choose(page, "page-project", "Sales");
      await page.locator("#page-tags[data-searchable-select]").click();
      await page.locator("[data-select-option=sales]").click();
      await page.keyboard.press("Escape");
      await button(page, "Remove sales").waitFor();
      await button(page, "Create and write").click();
      const text = page.locator("[data-page-text]");
      expect(await text.inputValue()).toBe("# Billing policy\n\n");
      await text.fill("## Terms\n\nDue **today**");
      await button(page, "Preview").click();
      await page.locator("[data-page-editor] strong").waitFor();
      await button(page, "Write").click();
      await page.getByLabel("What changed", { exact: true }).fill("Clarify payment terms");
      await page.keyboard.press("Control+Enter");
      await page.locator('[data-page-row="billing-policy"]').getByText("Clarify payment terms").waitFor();
      await menu(page, "Edit details");
      expect(await page.locator("#page-name").isEditable()).toBe(false);
      await page.locator("#page-title").fill("Billing terms");
      await choose(page, "page-project", "No project");
      await button(page, "Remove sales").click();
      await page.locator("#page-tags").click();
      await page.locator("[data-select-option=sales]").waitFor();
      await page.locator("[data-select-search]").fill("policy, terms");
      await page.locator("[data-select-create]").click();
      await page.keyboard.press("Escape");
      await button(page, "Remove policy").waitFor();
      await button(page, "Remove terms").waitFor();
      await button(page, "Save").click();
      await page.locator("[data-page-head]").getByText("Billing terms").waitFor();
      await page.locator("aside").getByText("policy, terms").waitFor();
      await button(page, "Link").click();
      await page.locator("#page-work").click();
      await page.getByPlaceholder("Search tasks…").fill("Paid plans");
      await page.locator(`[data-select-option="${ref}"]`).click();
      await page.keyboard.press("Escape");
      await page.getByRole("radio", { name: /Pinned to revision 2/ }).check();
      await page.getByRole("dialog").getByRole("button", { name: "Link", exact: true }).click();
      await page.locator("[data-linked-work]").getByText(/Pinned to r2/).waitFor();
      await button(page, `Unlink ${ref}`).click();
      await page.getByText("Nothing links here yet.").waitFor();
    });
  });

  it("loads work on direct Pages entry, links multiple tasks and omits linked and foreign work", async () => {
    await visit("view=pages&open=handbook&open-ws=acme", async page => {
      await page.locator("[data-page=handbook]").waitFor();
      const fetched = page.waitForResponse(response => new URL(response.url()).pathname === "/api/issues");
      await button(page, "Link").click();
      expect((await fetched).ok()).toBe(true);
      await page.locator("#page-work").click();
      await page.locator(`[data-select-option="${ref}"]`).getByText("Paid plans").click();
      expect(await page.getByText("Other workspace work").count()).toBe(0);
      await page.locator(`[data-select-option="${epic}"]`).click();
      await page.keyboard.press("Escape");
      for (const id of [ref, epic]) {
        const chip = page.locator(`[data-select-chip="${id}"]`);
        await chip.locator(".font-mono").getByText(id).waitFor();
        await chip.locator(":scope > svg").waitFor();
        await button(page, `Remove ${id}`).waitFor();
      }
      await page.getByRole("dialog").getByRole("button", { name: "Link", exact: true }).click();
      for (const id of [ref, epic]) await page.locator(`[data-linked="${id}"]`).getByText(/Live/).waitFor();
      await button(page, "Link").click();
      await page.locator("#page-work").click();
      await page.locator(`[data-select-option="${empty}"]`).waitFor();
      for (const id of [ref, epic]) expect(await page.locator(`[data-select-option="${id}"]`).count()).toBe(0);
      await page.locator("[data-select-search=page-work]").fill("Paid plans");
      await page.getByText("no task matches").waitFor();
    }, "pages", false, hub);
  });

  it("accepts pasted refs and retries only the links that have not been saved", async () => {
    await visit("view=pages&open=guide", async page => {
      await put(page, "link-retry", "Project plan");
      await page.locator('[data-page-row="link-retry"]').click();
      await page.locator("[data-page=link-retry]").waitFor();
      await button(page, "Link").click();
      await page.locator("#page-work").click();
      await page.locator(`[data-select-option="${ref}"]`).waitFor();
      await page.getByPlaceholder("Search tasks…").evaluate((field, text) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);
        field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      }, `${ref}, ${epic}`);
      await page.keyboard.press("Escape");
      const writes: string[] = [];
      await page.route("**/api/pages/link", route => {
        writes.push(route.request().postDataJSON().ref);
        return writes.length === 2 ? route.fulfill({ status: 503, json: { message: "Offline" } }) : route.continue();
      });
      const submit = page.getByRole("dialog").getByRole("button", { name: "Link", exact: true });
      await submit.click();
      await page.getByRole("alert").filter({ hasText: "Offline" }).waitFor();
      expect(await button(page, `Remove ${ref}`).count()).toBe(0);
      await button(page, `Remove ${epic}`).waitFor();
      await submit.click();
      await page.locator(`[data-linked="${epic}"]`).waitFor();
      expect(writes).toEqual([ref, epic, epic]);
    });
  });

  it("detects another writer on poll and combines disjoint edits before saving", async () => {
    await visit("view=pages&open=guide", async page => {
      await put(page, "pricing", "Price: 20\n\nAnnual billing");
      await page.locator('[data-page-row="pricing"]').click();
      await page.locator("[data-page-edit]").click();
      const text = page.locator("[data-page-text]");
      await text.fill("Price: 20\n\nMonthly billing");
      await put(page, "pricing", "Price: 25\n\nAnnual billing", 1);
      const banner = page.locator("[data-page-conflict][role=alert]");
      expect(await banner.innerText()).toContain("Sam saved revision 2");
      expect(await banner.innerText()).toContain("Adjusted the price");
      expect(await page.locator("[data-page-save]").isDisabled()).toBe(true);
      await button(page, "Show their changes").click();
      await page.locator("[data-diff-word]").first().waitFor();
      await button(page, "Combine both").click();
      expect(await text.inputValue()).toBe("Price: 25\n\nMonthly billing");
      await page.keyboard.press("Control+s");
      await page.locator("[data-page-head]").getByText("revision 3").waitFor();
      expect(await page.locator(".staple-page-prose").innerText()).toMatch(/Price: 25\s+Monthly billing/);
    });
  });

  it("preserves the draft on a save-time conflict and requires a choice on overlapping lines", async () => {
    await visit("view=pages&open=guide", async page => {
      await put(page, "overlap", "First");
      await page.locator('[data-page-row="overlap"]').click();
      await page.locator("[data-page-edit]").click();
      const text = page.locator("[data-page-text]");
      await text.fill("My decision");
      await page.route("**/api/pages", async route => {
        await put(page, "overlap", "Another decision", 1);
        await route.continue();
      }, { times: 1 });
      const refused = page.waitForResponse(r => r.url().endsWith("/api/pages") && r.status() === 409);
      await page.locator("[data-page-save]").click();
      await refused;
      await button(page, "Keep mine").waitFor();
      expect(await button(page, "Combine both").count()).toBe(0);
      expect(await text.inputValue()).toBe("My decision");
      await button(page, "Keep mine").click();
      await page.getByText(/Your text leaves out what Sam changed/).waitFor();
      await page.locator("[data-page-save]").click();
      await page.locator(".staple-page-prose").getByText("My decision").waitFor();
    });
  });

  it("guards Cancel, browser Back, another view and a page change while allowing index search", async () => {
    await visit("view=pages&open=guide", async page => {
      await page.locator("[data-page-edit]").click();
      const text = page.locator("[data-page-text]");
      await text.fill("Unsaved change");
      await page.getByText(/1 live link will read revision 3; 1 pinned link stays where it is/).waitFor();
      await page.locator("[data-pages-search]").fill("Staff");
      await page.locator('[data-page-row="handbook"]').waitFor();
      expect(await page.getByRole("dialog").count()).toBe(0);
      for (const leave of [() => button(page, "Cancel").click(), () => page.goBack(), () => page.locator('[data-nav-item="view:tree"]').click()]) {
        await leave();
        await button(page, "Keep editing").click();
        expect(await text.inputValue()).toBe("Unsaved change");
      }
      await page.locator('[data-page-row="handbook"]').click();
      await button(page, "Discard").click();
      await page.locator('[data-page="handbook"]').waitFor();
      await expect.poll(() => new URL(page.url()).searchParams.get("open")).toBe("handbook");
    });
  });

  it("archives, undoes, unarchives, reverts forward, retracts and restores", async () => {
    await visit("view=pages&open=guide", async page => {
      await put(page, "decisions", "Original");
      await put(page, "decisions", "Revised", 1);
      await page.locator('[data-page-row="decisions"]').click();
      await page.locator('[data-page="decisions"]').waitFor();
      await menu(page, "Archive");
      await button(page, "Move back to the list").waitFor();
      await button(page, "Undo").click();
      await button(page, "Move back to the list").waitFor({ state: "hidden" });
      await menu(page, "Archive");
      await button(page, "Move back to the list").click();
      await button(page, "Move back to the list").waitFor({ state: "hidden" });
      await page.getByRole("button", { name: /History/ }).first().click();
      await button(page, "Revert").click();
      await page.getByLabel("Reason", { exact: true }).fill("Original was correct");
      await page.getByRole("dialog").getByRole("button", { name: "Revert" }).click();
      await page.locator('[data-document-revision="3"]').waitFor();
      await button(page, "Read").click();
      await page.locator(".staple-page-prose").getByText("Original").waitFor();
      await menu(page, "Retract");
      await page.locator("#page-reason").fill("Wrong audience");
      await button(page, "Retract").click();
      await page.locator("[data-detail-notice]").getByText("Wrong audience").waitFor();
      expect(await page.locator("[data-page-edit]").count()).toBe(0);
      await button(page, "Restore…").click();
      await button(page, "Restore").click();
      await page.locator("[data-page-edit]").waitFor();
      await page.locator("[data-page-head]").getByText("revision 5").waitFor();
      expect(await page.locator(".staple-page-prose").innerText()).toBe("Original");
    });
  });

  it("creates from another view in the chosen workspace and warns about retracted names", async () => {
    await visit("view=tasks", async page => {
      await page.keyboard.press("Control+k");
      await page.locator("[cmdk-input]").fill("new page");
      await page.getByRole("option", { name: "New page", exact: true }).click();
      await choose(page, "page-workspace", "other");
      await page.locator("#page-title").fill("Retired");
      await page.getByText(/already has a page called retired \(retracted\)/).waitFor();
      await page.locator("#page-title").fill("Team reminders");
      await button(page, "Create and write").click();
      await page.locator('[data-page="team-reminders"] [data-page-text]').waitFor();
      await expect.poll(() => new URL(page.url()).searchParams.get("open-ws")).toBe("other");
    }, "pages", false, hub);
  });

  it("holds a revert to the head that the person saw and keeps their reason on a conflict", async () => {
    await visit("view=pages&open=guide", async page => {
      await put(page, "prior", "Original");
      await put(page, "prior", "Current", 1);
      await page.locator('[data-page-row="prior"]').click();
      await page.locator('[data-page="prior"]').getByRole("button", { name: /History/ }).click();
      await button(page, "Revert").click();
      await page.locator("#page-reason").fill("Check the rate");
      await put(page, "prior", "Latest", 2);
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Revert" }).click();
      expect(await dialog.getByRole("alert").innerText()).toContain("at revision 3");
      expect(await page.locator("#page-reason").inputValue()).toBe("Check the rate");
      expect(await dialog.getByRole("button", { name: "Revert" }).isDisabled()).toBe(true);
      await button(page, "Cancel").click();
      await page.locator('[data-document-revision="3"]').waitFor();
    });
  });
  it("keeps the draft through a failed refresh and locks it on a subsequent retraction", async () => {
    await visit("view=pages&open=guide", async page => {
      const text = await edit(page, "withheld");
      await text.fill("Unpublished correction");
      await page.route("**/api/pages/get?**", route => route.fulfill({ status: 503, json: { message: "Offline" } }), { times: 1 });
      const failed = page.waitForResponse(r => r.url().includes("/api/pages/get?") && r.status() === 503);
      await put(page, "withheld", "Updated", 1);
      await failed;
      await page.locator('[data-page-row="withheld"]').getByText("Adjusted the price").waitFor();
      expect(await text.inputValue()).toBe("Unpublished correction");
      await write(page, "/retract", { name: "withheld", baseRevision: 2, reason: "Wrong audience" });
      await page.getByText("This page was retracted while you were editing.").waitFor();
      expect(await text.inputValue()).toBe("Unpublished correction");
      expect(await text.isEditable()).toBe(false);
      expect(await page.locator("[data-page-save]").isDisabled()).toBe(true);
      expect(await page.locator("[data-page-conflict]").count()).toBe(0);
    });
  });

  it("warns before unload only while dirty and discards to the newest revision", async () => {
    await visit("view=pages&open=guide", async page => {
      const text = await edit(page, "line-endings", "One\r\nTwo\r\n");
      const warned = () => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
      await text.fill("One\nTwo!\n");
      expect(await warned()).toBe(true);
      await text.fill("One\nTwo\n");
      expect(await warned()).toBe(false);
      expect(await page.locator("[data-page-save]").isDisabled()).toBe(true);
      await text.fill("Draft");
      await write(page, "", { name: "line-endings", body: "Final wording", baseRevision: 1 });
      expect(await page.locator("[data-page-conflict]").innerText()).toContain("Someone in the web app saved revision 2");
      await button(page, "Discard mine").click();
      await page.locator(".staple-page-prose").getByText("Final wording").waitFor();
      expect(await warned()).toBe(false);
    });
  });

  it("adopts a newer revision when untouched and recognizes identical edits", async () => {
    await visit("view=pages&open=guide", async page => {
      const text = await edit(page, "converge");
      await put(page, "converge", "New text", 1);
      await page.getByText("Editing revision 2").waitFor();
      expect(await text.inputValue()).toBe("New text");
      await text.fill("Same decision");
      await put(page, "converge", "Same decision", 2);
      await page.getByText("Editing revision 3").waitFor();
      await page.getByText(/matches your text/).waitFor();
      expect(await page.locator("[data-page-conflict]").count()).toBe(0);
      await button(page, "Cancel").click();
      await page.locator("[data-page-edit]").waitFor();
    });
  });

  it("uses the browser identity and ignores its own poll update while a Caps Lock save is pending", async () => {
    await visit("view=pages&open=guide", async page => {
      const text = await edit(page, "latency");
      await page.evaluate(() => localStorage.setItem("staple:me", "Riley"));
      await text.fill("A slow save");
      let release!: () => void;
      const paused = new Promise<void>(resolve => { release = resolve; });
      await page.route("**/api/pages", async route => {
        const response = await route.fetch();
        await paused;
        await route.fulfill({ response });
      }, { times: 1 });
      try {
        await text.dispatchEvent("keydown", { key: "S", ctrlKey: true });
        await page.locator("[data-page-head]").getByText("revision 2").waitFor();
        expect(await page.locator("[data-page-head]").innerText()).toContain("Riley");
        expect(await page.locator("[data-page-editor] [data-detail-notice]").count()).toBe(0);
        expect(await text.isEditable()).toBe(false);
      } finally { release(); }
      await page.locator(".staple-page-prose").getByText("A slow save").waitFor();
    });
  });

  it("recovers from an invalid file, allows removing a valid file, and creates a blank page", async () => {
    await visit("view=pages&open=guide", async page => {
      await button(page, "New page").click();
      const picker = page.locator('[role=dialog] input[type=file]');
      await picker.setInputFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Notes\nFile content") });
      await button(page, "Remove file").click();
      await picker.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Wrong type") });
      await page.getByText(/Choose a Markdown file/).waitFor();
      await page.locator("#page-title").fill("Meeting notes");
      expect(await page.getByText(/Choose a Markdown file/).count()).toBe(0);
      await button(page, "Create and write").click();
      expect(await page.locator("[data-page-text]").inputValue()).toBe("# Meeting notes\n\n");
    });
  });

  it("sends only changed metadata and preserves concurrent tags", async () => {
    await visit("view=pages&open=guide", async page => {
      await put(page, "metadata", "Guide");
      await page.locator('[data-page-row="metadata"]').click();
      await menu(page, "Edit details");
      await page.locator("#page-title").fill("Team reference");
      await write(page, "/details", { name: "metadata", tags: ["concurrent"] });
      const request = page.waitForRequest(r => r.url().endsWith("/api/pages/details"));
      await button(page, "Save").click();
      expect((await request).postDataJSON()).toEqual({ ws: "acme", name: "metadata", title: "Team reference" });
      await page.locator("[data-page-head]").getByText("Team reference").waitFor();
      await page.locator("aside").getByText("concurrent").waitFor();
    });
  });

  it("copies a reference and keeps the download URL alive until the browser accepts it", async () => {
    await visit("view=pages&open=guide", async page => {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await menu(page, "Copy reference");
      await page.getByText("Copied acme:guide").waitFor();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("acme:guide");
      await page.clock.install();
      await page.evaluate(() => {
        const revoke = URL.revokeObjectURL;
        URL.revokeObjectURL = url => { document.body.dataset.revoked = url; revoke(url); };
      });
      const downloaded = page.waitForEvent("download");
      await menu(page, "Download Markdown");
      const file = await downloaded;
      expect(file.suggestedFilename()).toBe("guide.md");
      expect(await file.failure()).toBeNull();
      expect(await page.locator("body").getAttribute("data-revoked")).toBeNull();
      await page.clock.fastForward(10_000);
      expect(await page.locator("body").getAttribute("data-revoked")).toMatch(/^blob:/);
    });
  });

  it("offers no New page command or shortcut in an empty hub on desktop or phone", async () => {
    vi.stubEnv("STAPLE_HOME", join(home, "empty"));
    const empty = startUiServer({ port: 0, hub: true });
    try {
      await once(empty.server, "listening");
      for (const phone of [false, true]) {
        await visit("view=pages", async page => {
          await page.locator("[data-pages-search]").waitFor();
          expect(await page.locator("[data-new-page]").count()).toBe(0);
          await page.keyboard.press("n");
          await page.keyboard.press("Control+k");
          await page.locator("[cmdk-input]").fill("new page");
          await page.getByText("Search pages for", { exact: false }).waitFor();
          expect(await page.getByRole("option", { name: "New page", exact: true }).count()).toBe(0);
          expect(await page.locator("#page-title").count()).toBe(0);
        }, "pages", phone, empty);
      }
    } finally {
      empty.close();
      vi.stubEnv("STAPLE_HOME", home);
    }
  });
});
