/// <reference lib="dom" />
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { writeConnection } from "../src/core/cloud/connection.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const local = "Pages stay on this computer. Your tickets sync; pages do not yet.";
const reader = "ws=lumen&view=pages&open=pricing-model&open-ws=lumen";

describe.skipIf(!!browserSkipReason("ui-pages-matrix"))("Pages across workspaces and screen sizes", () => {
  let home: string;
  let browser: Browser;
  let ui: UiHandle;
  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "pages-matrix-"));
    vi.stubEnv("STAPLE_HOME", home);
    updateConfig(home, { humanName: "Mira", labs: { pages: true, unifiedWorkflow: true } });
    for (const slug of ["atlas", "lumen", "studio", "retired", "drafts", "compact", "imports", "promotions", "steady"]) {
      const { store } = initWorkspace({ global: true, slug });
      try {
        if (slug === "studio" || slug === "lumen") writeConnection(home, {
          schemaVersion: 1, repositoryId: readStoredRepositoryId(store.db)!, endpoint: "https://sync.invalid",
          deviceId: "test", label: "test", credentialMechanism: "file", connectedAt: new Date().toISOString(),
          auto: false, backup: false, protocol: 4,
        });
        const pages = store.pages();
        if (slug === "imports" || slug === "promotions") store.projects().create({ name: "Editorial" }, "Mira");
        if (slug === "compact") {
          pages.putPage("rates", "Approved fees", { title: "Pricing" });
        } else if (slug === "promotions" || slug === "steady") {
          const ticket = store.createIssue({ title: "Document our workflow" });
          store.putDocument(ticket.id, slug === "promotions" ? "search" : "workflow", "Original workflow");
        } else if (slug === "retired") {
          pages.putPage("old", "No longer used.");
          pages.archivePage("old", { person: { via: "test" } });
          pages.putPage("wrong", "Incorrect.");
          pages.retractPage("wrong", { person: { via: "test" }, baseRevision: 1, reason: "Out of date" });
        } else if (slug === "drafts") {
          const ticket = store.createIssue({ title: "Search design" });
          store.putDocument(ticket.id, "search", "Search flow");
        } else if (slug === "studio") {
          const ticket = store.createIssue({ title: "Prepare the first release" });
          const project = store.projects().create({ name: "Delivery" }, "Mira");
          store.projects().assign(ticket.id, project.id, "Mira");
          store.putDocument(ticket.id, "checklist", "Verify the signed build.");
          store.putDocument(ticket.id, "brief", "Private brief");
        } else if (slug === "atlas") {
          pages.putPage("launch", "Review the release plan and pricing before launch.", { title: "Launch checklist" });
          for (let i = 1; i <= 8; i++) pages.putPage(`guide-${i}`, "Publish the approved release notes.");
        } else if (slug === "lumen") {
          const ticket = store.createIssue({ title: "Update checkout" });
          store.putDocument(ticket.id, "research", "Pricing interviews with retailers");
          const body = "# Pricing model\n\n## Monthly plans\n\nThe displayed price includes support.\n\n| Plan | Price | Margin |\n| --- | --- | --- |\n| Business | $18 | 65% |";
          pages.putPage("pricing-model", body, { title: "Pricing model", tags: ["sales"], author: "Mira" });
          pages.linkPage("pricing-model", ticket.id, { mode: "pinned" });
          pages.putPage("pricing-model", body.replace("$18", "$22"), { baseRevision: 1, author: "Mira", changeSummary: "Adjust the Business rate" });
          pages.putPage("runbook", "Publish the release.", { title: "Release runbook" });
          pages.putPage("refunds", "Review refund requests.", { title: "Refund policy" });
        }
      } finally {
        store.db.close();
      }
    }
    ui = startUiServer({ port: 0, hub: true });
    await once(ui.server, "listening");
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    ui?.close();
    vi.unstubAllEnvs();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  async function visit(query: string, check: (page: Page) => Promise<void>, width = 1440, colorScheme: "light" | "dark" = "light") {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone, colorScheme });
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?${query}&token=${ui.token}`);
      await page.locator("[data-shell]").waitFor();
      await check(page);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }

  async function checkWidth(page: Page) {
    expect(await page.evaluate(() => [...document.querySelectorAll("html,[data-pages],[data-pages-index],[data-pages-list],[data-page-head],[data-page-scroll],[data-page-dialog]")]
      .filter(el => el.scrollWidth > el.clientWidth).map(el => el.outerHTML.slice(0, 90)))).toEqual([]);
  }

  async function checkPhone(page: Page) {
    await checkWidth(page);
    const controls = page.locator(":is([data-pages],[data-page-dialog],[data-create-split]) :is(button,input,select,textarea):visible, [role=menuitem]:visible, [role=option]:visible, [data-select-search]:visible");
    expect(await controls.count()).toBeGreaterThan(0);
    expect(await controls.evaluateAll(items => items.flatMap(el => {
      const { width, height } = el.getBoundingClientRect();
      const font = getComputedStyle(el).fontSize;
      return width < 44 || height < 44 || (el.matches("input,select,textarea") && font !== "16px")
        ? [`${el.outerHTML.slice(0, 95)} ${width}x${height} ${font}`] : [];
    }))).toEqual([]);
  }

  for (const theme of ["light", "dark"] as const) {
    it.each([390, 900, 1280, 1440, 1920])(`opens New page from the New task menu and Pages toolbar in ${theme} at %i px`, async width => {
      await visit("view=pages&ws=", async page => {
        const press = (control: Locator) => width === 390 ? control.tap() : control.click();
        const check = () => width === 390 ? checkPhone(page) : checkWidth(page);
        const toolbar = page.locator("[data-pages-index] [data-new-page]");
        await toolbar.waitFor();
        const split = page.locator("[data-create-split]");
        expect(await split.getByRole("button", { name: "New task" }).isVisible()).toBe(true);
        await check();
        await press(split.getByRole("button", { name: "More to create" }));
        const item = page.locator("[data-create-item=page]");
        await item.waitFor();
        await check();
        await press(item);
        const workspace = page.locator("#page-workspace[data-slot=select-trigger]");
        await press(workspace);
        const lumen = page.getByRole("option", { name: "lumen", exact: true });
        await lumen.waitFor();
        await check();
        await press(lumen);
        await page.getByRole("dialog").getByText(local).waitFor();
        await press(page.locator("#page-tags"));
        const tag = page.locator("[data-select-option=sales]");
        await tag.waitFor();
        await check();
        await press(tag);
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Remove sales" }).waitFor();
        await check();
        await press(page.getByRole("button", { name: "Cancel" }));
        await press(toolbar);
        await workspace.waitFor();
        await check();
      }, width, theme);
    });

    it.each([390, 900, 1280, 1440, 1920])(`fits the ${theme} reader at %i px with legible text and responsive linked work`, async width => {
      await visit(reader, async page => {
        const article = page.locator("[data-page=pricing-model]");
        const side = article.locator("aside");
        await side.waitFor();
        expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(theme === "dark");
        await checkWidth(page);
        const narrow = await article.evaluate(el => el.clientWidth < 52 * parseFloat(getComputedStyle(document.documentElement).fontSize));
        expect(await article.getByRole("button", { name: "1 linked, 1 behind" }).isVisible()).toBe(narrow);
        const body = await article.locator(".staple-page-prose").boundingBox();
        const about = await side.boundingBox();
        if (narrow) expect(about!.y).toBeGreaterThanOrEqual(body!.y + body!.height);
        else expect(about!.x).toBeGreaterThanOrEqual(body!.x + body!.width);
        // Resolve theme colors through canvas, including oklch tokens.
        const contrast = await article.locator(".staple-page-prose p").first().evaluate(el => {
          const ctx = document.createElement("canvas").getContext("2d")!;
          const luminance = (color: string) => {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const rgb = ctx.getImageData(0, 0, 1, 1).data;
            return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
              const c = rgb[i]! / 255;
              return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
            }, 0);
          };
          let bg: Element = el;
          while (bg.parentElement && getComputedStyle(bg).backgroundColor === "rgba(0, 0, 0, 0)") bg = bg.parentElement;
          const a = luminance(getComputedStyle(el).color);
          const b = luminance(getComputedStyle(bg).backgroundColor);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
        expect(contrast).toBeGreaterThanOrEqual(4.5);
        if (width !== 390) return;
        await checkPhone(page);
        await page.locator("[data-page-menu]").tap();
        await page.getByRole("menuitem").first().waitFor();
        await checkPhone(page);
        await page.keyboard.press("Escape");
        await page.locator("[data-page-edit]").tap();
        await page.locator("[data-page-text]").waitFor();
        await checkPhone(page);
        await page.getByRole("button", { name: "Cancel" }).tap();
        await page.getByRole("button", { name: /History/ }).first().tap();
        await page.locator("[data-diff-word]").first().waitFor();
        await checkPhone(page);
        await page.getByRole("button", { name: "Revision 1", exact: true }).tap();
        const notice = page.locator("[data-detail-notice]");
        await notice.waitFor();
        const words = await notice.locator("p").first().boundingBox();
        for (const button of await notice.getByRole("button").all()) {
          expect((await button.boundingBox())!.y).toBeGreaterThanOrEqual(words!.y + words!.height);
        }
        await checkPhone(page);
        await page.getByRole("button", { name: "Back to Pages" }).tap();
        await page.locator("[data-pages-search]").waitFor();
        await checkPhone(page);
        await page.keyboard.press("n");
        await page.locator("#page-title").waitFor();
        await checkPhone(page);
      }, width, theme);
    });
  }

  it("shows the index without a selected page when the hub has both populated and empty workspaces", async () => {
    await visit("view=pages&ws=", async page => {
      await page.locator("[data-page-row=rates]").waitFor();
      expect(new URL(page.url()).searchParams.has("open")).toBe(false);
      expect(await page.locator("[data-pages-empty]").count()).toBe(0);
    }, 390);
  });

  it("ranks a one-page Pricing title above a passing body mention in a nine-page workspace", async () => {
    await visit("view=pages&ws=", async page => {
      // Within the title tier, the stronger local score must put lumen before compact.
      const rows = (slug: string) => page.locator(`[data-pages-list] section[aria-label="${slug}"] [data-page-row]`);
      await rows("compact").first().waitFor();
      expect(await rows("compact").count()).toBe(1);
      expect(await rows("atlas").count()).toBe(9);
      await page.locator("[data-pages-search]").fill("pricing");
      await rows("atlas").locator("mark").waitFor();
      expect(await page.locator("[data-pages-list] h2").allTextContents()).toEqual(["lumen", "compact", "atlas"]);
    });
  });

  it("orders whole search sections by their best hit, opens a result and auto-expands document-only matches", async () => {
    await visit(reader, async page => {
      const switchTo = async (slug: string) => {
        await page.locator("[data-workspace-switcher=head]").click();
        await page.locator(`[data-workspace-option="${slug}"]`).click();
      };
      await switchTo("");
      const headings = page.locator("[data-pages-list] h2");
      await expect.poll(() => headings.allTextContents()).toEqual(["atlas", "compact", "lumen"]);
      const search = page.locator("[data-pages-search]");
      await search.fill("pricing");
      await expect.poll(() => headings.allTextContents()).toEqual(["lumen", "compact", "atlas"]);
      expect(await page.locator('[data-pages-fold="In ticket documents"]').getAttribute("aria-expanded")).toBe("false");
      expect(await page.locator('[aria-label="atlas"] [data-page-row]').count()).toBe(1);
      await page.locator("[data-page-row=launch]").click();
      await page.locator("[data-page=launch]").waitFor();
      await search.press("Enter");
      await page.locator("[data-page=pricing-model]").waitFor();
      expect(new URL(page.url()).searchParams.get("open-ws")).toBe("lumen");
      await page.reload();
      await page.locator("[data-page=pricing-model]").waitFor();
      await search.fill("retailers");
      await page.getByText(/No page matches/).waitFor();
      await page.locator("[data-pages-list]").getByText("Update checkout", { exact: true }).waitFor();
      expect(await page.locator('[data-pages-fold="In ticket documents"]').getAttribute("aria-expanded")).toBe("true");
      await page.locator("[data-empty-state]").getByText("Clear search").click();
      await expect.poll(() => headings.allTextContents()).toEqual(["atlas", "compact", "lumen"]);
      await switchTo("atlas");
      await page.locator("[data-page]").waitFor();
      await expect.poll(() => new URL(page.url()).searchParams.get("open-ws")).toBe("atlas");
      expect(await page.locator("[data-pages-local]").count()).toBe(0);
      await page.keyboard.press("n");
      await page.locator("#page-title").waitFor();
      expect(await page.getByText(local).count()).toBe(0);
    });
  });

  it.each(["lumen", "absent"])("explains a missing page from %s", async ws => {
    await visit(`view=pages&open=missing&open-ws=${ws}`, async page => {
      await page.getByText("It may belong to a workspace that is not on this computer.").waitFor();
      const centered = await page.locator('[data-empty-state="missing"]').evaluate(el => {
        const box = el.getBoundingClientRect();
        const parent = el.parentElement!.getBoundingClientRect();
        return Math.abs(box.top - parent.top - (parent.bottom - box.bottom)) < 1;
      });
      expect(centered).toBe(true);
    });
  });

  it("keeps archived and retracted pages reachable even with nothing active", async () => {
    await visit("ws=retired&view=pages", async page => {
      await page.locator("[data-pages-search]").fill("   ");
      await page.locator("[data-empty-state]").getByText("No pages", { exact: true }).waitFor();
      await page.locator("[data-pages-fold=Archived]").click();
      await page.locator("[data-page-row=old]").waitFor();
      await page.locator("[data-pages-fold=Retracted]").click();
      await page.locator("[data-page-row=wrong]").waitFor();
      expect(await page.locator("[data-pages-empty]").count()).toBe(0);
    });
  });

  it.each(["imports", "promotions"])("preserves the %s dialog draft when another writer creates the first page", async ws => {
    await visit(`ws=${ws}&view=pages`, async page => {
      const empty = page.locator("[data-pages-empty]");
      if (ws === "imports") {
        await empty.locator("input[type=file]").setInputFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Notes") });
        await expect.poll(() => page.locator("#page-title").inputValue()).toBe("Notes");
      } else {
        await empty.getByText("Promote to page").click();
      }
      const title = page.locator("#page-title");
      await title.fill("Keep this draft");
      await page.locator("#page-project[data-slot=select-trigger]").click();
      await page.getByRole("option", { name: "Editorial" }).click();
      await page.locator("#page-tags[data-searchable-select]").click();
      await page.locator("[data-select-search]").fill("reviewed");
      await page.locator("[data-select-create]").click();
      await page.keyboard.press("Escape");
      const { store } = resolveWorkspace({ ws });
      try {
        store.pages().putPage("background", "Another writer");
      } finally {
        store.db.close();
      }
      await page.locator("[data-page-row=background]").waitFor({ state: "attached" });
      expect(await title.isVisible()).toBe(true);
      expect(await title.inputValue()).toBe("Keep this draft");
      await page.getByRole("button", { name: ws === "imports" ? "Create page" : "Promote", exact: true }).click();
      await page.locator("[data-page=keep-this-draft]").waitFor();
      await page.locator("aside").getByText("Editorial", { exact: true }).waitFor();
      await page.locator("aside").getByText("reviewed", { exact: true }).waitFor();
      expect(await page.locator(".staple-page-prose").innerText()).toBe(ws === "imports" ? "Notes" : "Original workflow");
    });
  });

  it("keeps the first suggestion through a document write and reports a failed one-click promotion", async () => {
    await visit("ws=steady&view=pages", async page => {
      const empty = page.locator("[data-pages-empty]");
      await empty.getByText("Document our workflow").waitFor();
      const refreshed = page.waitForResponse(async response => {
        const url = new URL(response.url());
        return url.pathname === "/api/pages" && url.searchParams.get("ws") === "steady" &&
          (await response.json()).suggestion?.key === "replacement";
      });
      const { store } = resolveWorkspace({ ws: "steady" });
      try {
        const ticket = store.createIssue({ title: "Newer ticket" });
        store.putDocument(ticket.id, "replacement", "Another document");
      } finally {
        store.db.close();
      }
      await refreshed;
      await page.route("**/api/pages/promote", route => route.fulfill({ status: 409, json: { message: "Page name already in use" } }), { times: 1 });
      const promote = empty.getByText("Promote to page");
      await promote.click();
      expect(await empty.getByRole("alert").innerText()).toBe("Page name already in use");
      expect(await empty.innerText()).toContain("Document our workflow");
      await promote.click();
      await page.locator("[data-page=workflow]").waitFor();
      expect(await page.locator(".staple-page-prose").innerText()).toBe("Original workflow");
    });
  });

  it("asks for a usable name when a suggested document uses a reserved command", async () => {
    await visit("ws=drafts&view=pages", async page => {
      await page.locator("[data-pages-empty]").waitFor();
      await checkPhone(page);
      expect(await page.getByText(local).count()).toBe(0);
      await page.getByText("Promote to page").tap();
      await page.getByText(/reserved for a command/).waitFor();
      await page.locator("#page-name").fill("search-flow");
      await page.getByRole("button", { name: "Promote", exact: true }).tap();
      await page.locator("[data-page=search-flow]").waitFor();
    }, 390);
  });

  it("offers import and promotion on first visit and explains sync at the point of use", async () => {
    await visit("ws=studio&view=pages", async page => {
      const empty = page.locator("[data-pages-empty]");
      await empty.getByText(local).waitFor();
      await empty.getByText("New page").click();
      await page.getByRole("dialog").getByText(local).waitFor();
      await page.getByText("Cancel", { exact: true }).click();
      const chooser = page.waitForEvent("filechooser");
      await empty.getByText("Import a Markdown file").click();
      await (await chooser).setFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Notes") });
      await expect.poll(() => page.locator("#page-title").inputValue()).toBe("Notes");
      await page.getByText("Cancel", { exact: true }).click();
      await empty.getByText("Promote to page").click();
      await page.locator("[data-page=checklist]").waitFor();
      await page.locator(".staple-page-prose").getByText("Verify the signed build.").waitFor();
      await page.locator("[data-linked-work]").getByText("Prepare the first release").waitFor();
      await page.locator("[data-pages-index]").getByText(local).waitFor();
      await page.locator("aside").getByText(local).waitFor();
      expect(await page.locator("aside").innerText()).toContain("Delivery");
    });
  });

  it("tabs through reader controls with visible focus and keeps global commands available", async () => {
    await visit("ws=lumen&view=tasks", async page => {
      await page.locator('[data-nav-item="view:pages"]').waitFor();
      await page.keyboard.press("g");
      await page.keyboard.press("p");
      await page.locator("[data-page-row=pricing-model]").click();
      await page.locator("[data-page-edit]").waitFor();
      await page.keyboard.press("/");
      await page.locator("[data-pages-search]:focus").waitFor();
      const controls = page.locator("[data-pages] :is(button,input,select,a[href]):visible:not(:disabled)");
      const count = await controls.count();
      expect(count).toBeGreaterThan(8);
      for (let i = 0; i < count; i++) {
        const control = controls.nth(i);
        expect(await control.evaluate(el => el === document.activeElement && el.matches(":focus-visible") &&
          getComputedStyle(el).outlineStyle !== "none" && parseFloat(getComputedStyle(el).outlineWidth) >= 2), await control.evaluate(el => el.outerHTML.slice(0, 120))).toBe(true);
        await page.keyboard.press("Tab");
      }
      await page.keyboard.press("2");
      await page.locator("[data-page-history]").waitFor();
      await page.keyboard.press("1");
      await page.locator("[data-page-edit]").waitFor();
      await page.keyboard.press("n");
      await page.locator("#page-title").waitFor();
      await page.keyboard.press("Escape");
      await page.keyboard.press("c");
      await page.locator("[data-create-dialog]").waitFor();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Meta+k");
      await page.locator("[cmdk-input]").waitFor();
    });
  });

  it("shows the approved Labs details and toggles Pages without losing the reader", async () => {
    await visit("ws=lumen&view=tasks&settings=labs", async page => {
      const row = page.locator("[data-labs-flag=pages]");
      await row.getByText("Living documents that belong to a workspace instead of a ticket, such as a pricing model or a runbook, for you and your agents to keep current.").waitFor();
      await row.locator("summary").click();
      await row.getByText("The rail lists Pages. You and agents can write, search and link them to tickets, features and milestones, and a ticket document can be promoted to a page. Pages stay on this computer: they do not sync yet.").waitFor();
      await row.getByText("Pages leaves the rail, agents lose the page tools and tickets stop showing linked pages. Every page, revision and link stays on this computer and returns when it is on again.").waitFor();
      const toggle = row.getByRole("switch");
      for (const checked of [false, true]) {
        await toggle.click();
        await expect.poll(() => toggle.getAttribute("aria-checked")).toBe(String(checked));
        await expect.poll(() => page.locator('[data-nav-item="view:pages"]').count()).toBe(Number(checked));
      }
    });
  });
});
