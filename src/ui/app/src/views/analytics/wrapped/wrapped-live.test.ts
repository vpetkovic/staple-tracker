/**
 * THE YEAR IN REVIEW IN A REAL BROWSER, against the real server and the built app: what the lens
 * does while it reads, when a read fails and when there is nothing, on a page for every workspace
 * and on a page for one; and the year-end cue, from the day it shows to the day it is put away.
 *
 * The server's clock and the page's are both set to one day in December, so the season is the
 * test's and not the calendar's. Everything is scratch: a temp STAPLE_HOME, servers in this process
 * on port 0. SKIPPED, SAYING WHY, without a built bundle or a Chromium (in CI it must run).
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WrappedReport } from "@/lib/analytics-api";
import { setClock } from "../../../../../../core/types.ts";
import { initWorkspace } from "../../../../../../core/workspace.ts";
import { startUiServer, type UiHandle } from "../../../../../server.ts";
import { browserSkipReason, chromium } from "../../../../../../../test/fixtures/browser-support.ts";

const reason = browserSkipReason("wrapped-live");
const DECEMBER = Date.parse("2026-12-20T15:00:00.000Z");
const REPORT = /\/api\/analytics\/wrapped\?/;
const YEARS = /\/api\/analytics\/wrapped\/years\?/;

let home: string;
let hub: UiHandle;
let one: UiHandle;
let bare: UiHandle;
let browser: Browser;
let context: BrowserContext;
const errors: string[] = [];

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "wrapped-live-"));
  vi.stubEnv("STAPLE_HOME", home);
  let clock = DECEMBER;
  setClock(() => clock);
  const finish = (slug: string, days: readonly string[]) => {
    const { store } = initWorkspace({ global: true, slug });
    for (const [index, day] of days.entries()) {
      clock = Date.parse(`${day}T12:00:00.000Z`);
      const { id } = store.createIssue({ title: `${slug} work ${index + 1}`, kind: index % 3 === 0 ? "bug" : "task", estimatedSeconds: 7200 });
      store.checkoutIssue(id, `${slug}-worker`, undefined, { attempt: { harness: "claude_code", model: "claude-opus-5-5" } });
      clock += 3_600_000;
      store.updateIssue(id, { status: "done" }, `${slug}-worker`);
    }
    return store;
  };
  const december = Array.from({ length: 12 }, (_, index) => `2026-12-${String(index + 1).padStart(2, "0")}`);
  finish("alpha", december).db.close();
  finish("beta", ["2025-06-02", "2025-06-03", "2026-12-01"]).db.close();
  finish("bare", []).db.close();
  clock = DECEMBER;
  hub = startUiServer({ port: 0, hub: true });
  one = startUiServer({ port: 0, hub: false, ws: "alpha" });
  bare = startUiServer({ port: 0, hub: false, ws: "bare" });
  await Promise.all([hub, one, bare].map((ui) => once(ui.server, "listening")));
  browser = await chromium.launch();
}, 60_000);

afterEach(async () => {
  await context?.close();
  expect(errors.splice(0)).toEqual([]);
});

afterAll(async () => {
  await browser?.close();
  for (const ui of [hub, one, bare]) ui?.close();
  setClock(null);
  vi.unstubAllEnvs();
  if (home) rmSync(home, { recursive: true, force: true });
});

const addressOf = (ui: UiHandle, query: string): string => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?${query}&token=${ui.token}`;

async function newPage({ now = DECEMBER, width = 1440, height = 900 }: { now?: number; width?: number; height?: number } = {}): Promise<Page> {
  context = await browser.newContext({ viewport: { width, height }, timezoneId: "UTC", hasTouch: width < 600 });
  await context.clock.setFixedTime(now);
  context.on("weberror", (error) => errors.push(String(error.error())));
  return context.newPage();
}
async function open(ui: UiHandle, query: string, options?: Parameters<typeof newPage>[0]): Promise<Page> {
  const page = await newPage(options);
  await page.goto(addressOf(ui, query));
  return page;
}
const WRAPPED = "view=analytics&lens=wrapped";
const story = (page: Page) => page.locator('[data-wrapped] [data-chapter="cover"]').first();
const busy = (page: Page) => page.locator("[data-analytics-scroll]").getAttribute("aria-busy");
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
/** Holds every matching request until it is let go. */
function gate() {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => (release = resolve));
  return { release, hold: async (route: Route) => { await opened; await route.continue(); } };
}

describe.skipIf(Boolean(reason))("the lens on a page for every workspace", () => {
  it("waits, then shows the server's own figures, and marks nothing as a sample", async () => {
    const page = await newPage();
    const held = gate();
    await page.route(REPORT, held.hold);
    await page.goto(addressOf(hub, `${WRAPPED}&year=1999&edition=else`));
    await page.getByText("Loading the year in review").waitFor({ state: "attached" });
    expect(await busy(page)).toBe("true");
    const [answer] = await Promise.all([page.waitForResponse(REPORT), held.release()]);
    await story(page).waitFor();
    const report = (await answer.json()) as WrappedReport;
    expect(report.delivery.done).toBe(13);
    expect(await story(page).innerText()).toContain("Everything you shipped, across 2 workspaces.");
    await expect.poll(() => busy(page)).toBe("false");
    expect(await page.getByText("Sample figures").count()).toBe(0);
    // A year nobody worked in gave way to one there is, in the address too.
    await expect.poll(() => param(page, "year")).toBe("2026");
    expect(param(page, "edition")).toBe("overall");
  });

  it("keeps the last report, dimmed, while another edition is read, and shows the one asked for last", async () => {
    const page = await open(hub, WRAPPED);
    await story(page).waitFor();
    const held = gate();
    await page.route(/wrapped\?.*edition=ai/, held.hold);
    const choose = async (name: string) => {
      await page.locator("[data-wrapped-edition]").click();
      await page.getByRole("menuitemradio", { name }).click();
    };
    await choose("Your year in AI");
    await page.locator("[data-stale]").waitFor();
    expect(await busy(page)).toBe("true");
    expect(await story(page).innerText()).toContain("Everything you shipped");
    // Asked for something else before the first answer came: the late one must not take its place.
    await choose("beta");
    await expect.poll(() => story(page).innerText()).toContain("What beta did this year.");
    held.release();
    await page.waitForTimeout(300);
    expect(await story(page).innerText()).toContain("What beta did this year.");
    expect(await busy(page)).toBe("false");
    await choose("Your year in AI");
    await expect.poll(() => story(page).innerText()).toContain("How you directed agents");
  });

  it("says when a read failed, and tries again when asked", async () => {
    const page = await newPage();
    let broken = true;
    await page.route(REPORT, (route) => (broken ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom", message: "The database is locked.", code: "unknown", retryable: true }) }) : route.continue()));
    await page.goto(addressOf(hub, WRAPPED));
    await page.getByText("The database is locked.").waitFor();
    expect(await busy(page)).toBe("false");
    broken = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await story(page).waitFor();
  });

  it("reads again when the tracker changes under it", async () => {
    const page = await open(hub, WRAPPED);
    await story(page).waitFor();
    await page.waitForResponse((response) => response.url().endsWith("/api/poll") && response.ok());

    // On a slow connection the bootstrap can show the report before any poll answers.
    const slow = await context.newPage();
    const held = gate();
    await slow.route("**/api/poll", held.hold);
    await slow.goto(addressOf(hub, WRAPPED));
    await story(slow).waitFor();
    const tabs = [page, slow];
    for (const tab of tabs) expect(await story(tab).innerText()).toMatch(/Tickets finished\s*13/);

    const refreshed = tabs.map(async (tab) => {
      const answer = await tab.waitForResponse(REPORT, { timeout: 45_000 });
      expect(((await answer.json()) as WrappedReport).delivery.done).toBe(14);
      await expect.poll(() => story(tab).innerText()).toMatch(/Tickets finished\s*14/);
      expect(await tab.locator("[data-stale]").count()).toBe(0);
    });
    const { store } = initWorkspace({ global: true, slug: "beta" });
    const { id } = store.createIssue({ title: "One more" });
    store.updateIssue(id, { status: "done" }, "user");
    store.db.close();
    held.release();
    await Promise.all(refreshed);
  }, 60_000);

  it("says there is nothing for a workspace and a year without a finished ticket, and offers the year that has", async () => {
    const page = await open(hub, `${WRAPPED}&edition=workspace&workspace=alpha&year=2025`);
    await page.getByText("No ticket was finished in alpha in 2025.").waitFor();
    await page.getByRole("button", { name: "See 2026" }).click();
    await expect.poll(() => story(page).innerText()).toContain("What alpha did this year.");
  });
});

describe.skipIf(Boolean(reason))("what leaves the page", () => {
  it("is a full-size picture, a share and the Markdown, with no name or amount in any of them once hidden", async () => {
    const page = await newPage();
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    // A desktop Chromium has no share sheet: this one keeps what it was handed.
    await page.addInitScript(() => {
      const handed: unknown[] = ((window as unknown as { handed: unknown[] }).handed = []);
      Object.assign(navigator, { canShare: () => true });
      navigator.share = async (data) => void handed.push([data?.title, data?.text, data?.files?.[0]?.name]);
    });
    await page.goto(addressOf(hub, `${WRAPPED}&edition=workspace&workspace=beta`));
    await story(page).waitFor();
    const markdown = async (): Promise<string> => {
      await page.locator("[data-wrapped-copy]").click();
      await page.getByRole("status").getByText("Markdown copied").waitFor({ state: "attached" });
      return page.evaluate(() => navigator.clipboard.readText());
    };
    const plain = await markdown();
    expect(plain).toContain("# 2026 in review: beta");
    expect(plain).toMatch(/Spent: \$/);
    await page.locator("[data-wrapped-redact]").click();
    await page.locator("[data-wrapped-hide-money]").click();
    // Third by name among alpha, bare and beta.
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("[data-wrapped-save]").click()]);
    expect(download.suggestedFilename()).toBe("staple-2026-workspace-c.png");
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
    const png = Buffer.concat(chunks);
    expect([png.subarray(1, 4).toString(), png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(["PNG", 2160, 2700]);
    await page.locator("[data-wrapped-share]").first().click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { handed: unknown[] }).handed.length)).toBe(1);
    const handed = await page.evaluate(() => JSON.stringify((window as unknown as { handed: unknown[] }).handed));
    expect(handed).toContain("2026 in review: Workspace C");
    const hidden = [await markdown(), handed];
    for (const text of hidden) expect(text).not.toMatch(/beta|\$|hidden|Spent|Recorded cost/i);
  });
});

describe.skipIf(Boolean(reason))("the lens on a page for one workspace", () => {
  it("opens on that workspace and offers no edition for every one", async () => {
    const page = await open(one, `${WRAPPED}&edition=overall`);
    await story(page).waitFor();
    expect(await story(page).innerText()).toContain("What alpha did this year.");
    await page.locator('[data-wrapped-edition="workspace"]').click();
    expect(await page.getByRole("menuitemradio").allInnerTexts()).toEqual(["Your year in AI", "alpha"]);
    // Alone, it is not a share of anything.
    expect(await page.locator('[data-story-page] [aria-label$="Share"]').count()).toBe(0);
  });

  it("says there is nothing yet on a new tracker", async () => {
    const page = await open(bare, WRAPPED);
    await page.getByText("Nothing to wrap up yet").waitFor();
    expect(await page.locator("[data-wrapped-year], [data-wrapped-edition]").count()).toBe(0);
    expect(await busy(page)).toBe("false");
  });
});

describe.skipIf(Boolean(reason))("the year-end cue", () => {
  beforeAll(() => {
    const { store: alpha } = initWorkspace({ global: true, slug: "alpha" });
    // Only the Inbox needs a gate. Its 30-second clock would refresh Wrapped even without a write.
    const parent = alpha.createIssue({ title: "Release", kind: "epic" }).identifier;
    alpha.createIssue({ title: "Publish it", parent });
    alpha.gateIssue(parent, { owner: "user", comment: "Look before it ships" }, "alpha-worker");
    alpha.db.close();
  });

  const INBOX = "view=attention";
  const card = (page: Page) => page.locator('[data-wrapped-teaser="2026"]');
  const row = (page: Page) => page.locator('[data-nav-wrapped="2026"]');
  const dismissed = (page: Page) => page.evaluate(() => window.localStorage.getItem("staple:wrapped-dismissed:2026"));
  /** Everything the Inbox counts and lists, and where its keyboard is. */
  const inbox = (page: Page) =>
    page.evaluate(() => {
      const view = document.querySelector("[data-attention-view]")!;
      return {
        nav: document.querySelector("[data-nav-inbox-count], [data-nav-view='attention'], [data-nav-item='attention']")?.textContent ?? null,
        title: document.title,
        toolbar: view.querySelector("[data-attention-toolbar]")?.textContent,
        sections: [...view.querySelectorAll("[data-attention-section]")].map((section) => section.textContent),
        stops: [...view.querySelectorAll("[data-attention-section] [tabindex='0']")].length,
      };
    });

  it("shows in the Inbox and on the rail, changes no count, and stays dismissed across a reload", async () => {
    const page = await open(hub, INBOX);
    await card(page).waitFor();
    expect(await card(page).innerText()).toMatch(/1[34] tickets finished in 2026 so far, 12 days in a row/);
    expect(await row(page).innerText()).toContain("2026 Wrapped");
    const before = await inbox(page);
    expect(before.sections).toHaveLength(1);
    expect(before.nav).toContain("1");
    await card(page).getByRole("button", { name: "Dismiss" }).click();
    await card(page).waitFor({ state: "detached" });
    expect(await row(page).count()).toBe(0);
    expect(await inbox(page)).toEqual(before);
    // The keyboard is left in the Inbox, not at the top of the page.
    expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-attention-view"))).toBe(true);
    expect(await dismissed(page)).toBe("1");
    const asked: string[] = [];
    page.on("request", (request) => { if (YEARS.test(request.url())) asked.push(request.url()); });
    await page.reload();
    await page.locator("[data-attention-section]").waitFor();
    await page.waitForTimeout(500);
    expect(await card(page).count()).toBe(0);
    expect(await inbox(page)).toEqual(before);
    // Put away, it is not asked about either.
    expect(asked).toEqual([]);
  });

  it("has done its work once the review it names was opened", async () => {
    const page = await open(hub, INBOX);
    await card(page).getByRole("button", { name: /^Open 2026 Wrapped/ }).click();
    await story(page).waitFor();
    expect(param(page, "year")).toBe("2026");
    await expect.poll(() => row(page).count()).toBe(0);
    expect(await dismissed(page)).toBe("1");
    await page.goBack();
    await page.locator("[data-attention-section]").waitFor();
    expect(await card(page).count()).toBe(0);
  });

  it("is left alone by a look at another year", async () => {
    const page = await open(hub, `${WRAPPED}&year=2025`);
    await story(page).waitFor();
    await row(page).waitFor();
    expect(await dismissed(page)).toBeNull();
  });

  it("previews any year the address asks for, dismissed or not, until it is dismissed there", async () => {
    const page = await newPage({ now: Date.parse("2026-07-01T12:00:00Z") });
    await page.addInitScript(() => window.localStorage.setItem("staple:wrapped-dismissed:2025", "1"));
    await page.goto(addressOf(hub, `${INBOX}&wrappedPromo=2025`));
    const teaser = page.locator('[data-wrapped-teaser="2025"]');
    await teaser.waitFor();
    expect(await teaser.innerText()).toContain("2 tickets finished in 2025, 2 days in a row at the longest");
    await teaser.getByRole("button", { name: "Dismiss" }).click();
    await teaser.waitFor({ state: "detached" });
    expect(param(page, "wrappedPromo")).toBeNull();
  });

  it("is neither shown nor asked about in the middle of the year", async () => {
    const page = await newPage({ now: Date.parse("2026-07-01T12:00:00Z") });
    const asked: string[] = [];
    page.on("request", (request) => { if (YEARS.test(request.url())) asked.push(request.url()); });
    await page.goto(addressOf(hub, INBOX));
    await page.locator("[data-attention-section]").waitFor();
    await page.waitForTimeout(500);
    expect([asked, await card(page).count(), await row(page).count()]).toEqual([[], 0, 0]);
  });

  it("is a dotted icon with its name on the narrow rail, and a command of its own in the palette", async () => {
    const page = await open(hub, INBOX, { width: 900 });
    await row(page).waitFor();
    expect(await row(page).getAttribute("aria-label")).toBe("2026 Wrapped, your year in review");
    await row(page).hover();
    await page.getByRole("tooltip", { name: "2026 Wrapped" }).waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("wrapped");
    await page.getByRole("option", { name: /Go to Wrapped/ }).waitFor();
    await page.getByRole("option", { name: /Open 2026 Wrapped/ }).click();
    await story(page).waitFor();
    expect(param(page, "year")).toBe("2026");
  });

  it("is a row in More on a phone", async () => {
    const page = await open(hub, INBOX, { width: 390, height: 844 });
    await card(page).waitFor();
    await page.getByRole("button", { name: /^More/ }).click();
    await page.locator('[data-more-wrapped="2026"]').click();
    await story(page).waitFor();
    await page.getByRole("button", { name: /^More/ }).last().click();
    expect(await page.locator("[data-more-wrapped]").count()).toBe(0);
  });
});
