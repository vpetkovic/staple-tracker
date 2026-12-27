/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * A FIRST VISIT GETS THE LAYOUT THE EXPERIMENT ASKS FOR, in a real browser against the real server
 * and the built app. A fresh context opens a link with the token in its address (how `staple open`
 * and a tailnet link arrive): with the unified workflow on, the first page that shows a title is
 * Features; off, it is Plan, as before.
 *
 * The page reads the experiment from the bootstrap and refetches the bootstrap when the poll's
 * fingerprint moves, and the poll's first answer is only a baseline. A flag turned on (or off) just
 * after the first bootstrap was read used to be folded into that baseline, so the page kept the old
 * layout until a reload. The baseline is now read before the first bootstrap: the page switches
 * within one bootstrap, with no reload and no new entry in history.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same
 * rule as ui-issue-link.test.ts; in CI it must run). The server is in-process on port 0.
 */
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

const reason = browserSkipReason("ui-first-visit-labs");

let home: string;
let hub: UiHandle;
let browser: Browser;
const at = (ui: UiHandle) => `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;

/** This computer's choice for the experiment, in the scratch config.json, written the way `staple labs` writes it. */
function setUnified(on: boolean): void {
  updateConfig(home, { labs: { unifiedWorkflow: on } });
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-first-visit-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  for (const slug of ["acme", "globex"]) {
    const ws = initWorkspace({ global: true, slug });
    const epic = ws.store.createIssue({ title: `Checkout: one page (${slug})`, kind: "epic" });
    ws.store.createIssue({ title: `Card form (${slug})`, parent: epic.identifier });
    ws.store.db.close();
  }
  hub = startUiServer({ port: 0, hub: true });
  await once(hub.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  hub?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

interface Visit {
  page: Page;
  /** Every page title the page showed, in order, a repeat folded in. */
  titles: () => Promise<string[]>;
  /** `history.length` when the page first showed a title. */
  historyAtFirstTitle: () => Promise<number>;
  bootstraps: () => number;
  errors: string[];
  close: () => Promise<void>;
}

/**
 * A fresh context (no storage, no cache) opening `path` with the token in the address.
 * `onFirstBootstrap` runs after the server answered the page's first bootstrap and before the
 * page has it: the moment a flag change used to be lost.
 */
async function firstVisit(path: string, onFirstBootstrap?: () => void): Promise<Visit> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  let bootstraps = 0;
  await page.route("**/api/bootstrap*", async (route) => {
    bootstraps += 1;
    if (bootstraps > 1 || !onFirstBootstrap) return route.continue();
    const response = await route.fetch();
    onFirstBootstrap();
    await route.fulfill({ response });
  });
  // Every frame: the page's title as drawn, kept when it changes.
  await page.addInitScript(() => {
    const seen: string[] = [];
    const w = window as unknown as { __titles: string[]; __historyAtFirstTitle: number | null };
    w.__titles = seen;
    w.__historyAtFirstTitle = null;
    const tick = () => {
      const title = document.querySelector("h1")?.textContent?.trim() ?? "";
      if (title && seen[seen.length - 1] !== title) seen.push(title);
      if (title && w.__historyAtFirstTitle === null) w.__historyAtFirstTitle = history.length;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.goto(`${at(hub)}${path}&token=${hub.token}`);
  await page.locator("[data-nav-item]").first().waitFor({ timeout: 10_000 });
  return {
    page,
    titles: () => page.evaluate(() => [...(window as unknown as { __titles: string[] }).__titles]),
    historyAtFirstTitle: () => page.evaluate(() => (window as unknown as { __historyAtFirstTitle: number }).__historyAtFirstTitle),
    bootstraps: () => bootstraps,
    errors,
    close: () => context.close(),
  };
}

const rail = (page: Page) =>
  page.locator('[data-nav-group="work"] [data-nav-item]').evaluateAll((rows) => rows.map((row) => row.getAttribute("data-nav-item")));
const UNIFIED_RAIL = ["view:attention", "view:tree", "view:plan", "view:milestones"];
const CLASSIC_RAIL = ["view:attention", "view:tree", "view:plan", "view:milestones", "view:graph"];
const LINK = "/?ws=acme&view=plan";

describe.skipIf(Boolean(reason))("a first visit with the token in the address", () => {
  it("with the unified workflow on, the first page it shows is Features", async () => {
    setUnified(true);
    const visit = await firstVisit(LINK);
    await expect.poll(visit.titles, { timeout: 10_000 }).toEqual(["Features"]);
    expect(await rail(visit.page)).toEqual(UNIFIED_RAIL);
    // The token is out of the address, and the link is the page it names.
    const url = new URL(visit.page.url());
    expect(url.searchParams.get("token")).toBeNull();
    expect(url.searchParams.get("view")).toBe("plan");
    // Settled: still Features after the polls that follow.
    await visit.page.waitForTimeout(3500);
    expect(await visit.titles()).toEqual(["Features"]);
    expect(visit.bootstraps()).toBe(1);
    expect(visit.errors).toEqual([]);
    await visit.close();
  }, 60_000);

  it("with it off, the first page it shows is Plan, as before", async () => {
    setUnified(false);
    const visit = await firstVisit(LINK);
    await expect.poll(visit.titles, { timeout: 10_000 }).toEqual(["Plan"]);
    expect(await rail(visit.page)).toEqual(CLASSIC_RAIL);
    await visit.page.waitForTimeout(3500);
    expect(await visit.titles()).toEqual(["Plan"]);
    expect(visit.bootstraps()).toBe(1);
    expect(new URL(visit.page.url()).searchParams.get("token")).toBeNull();
    expect(visit.errors).toEqual([]);
    await visit.close();
  }, 60_000);

  it("turned on while the first bootstrap is answered, switches to Features within one bootstrap: no reload, no new history entry", async () => {
    setUnified(false);
    const visit = await firstVisit(LINK, () => setUnified(true));
    await visit.page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));
    await expect.poll(visit.titles, { timeout: 10_000 }).toEqual(["Plan", "Features"]);
    expect(await rail(visit.page)).toEqual(UNIFIED_RAIL);
    expect(visit.bootstraps()).toBe(2);
    // The same document (no reload), and the switch added nothing to Back.
    expect(await visit.page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);
    expect(await visit.page.evaluate(() => history.length)).toBe(await visit.historyAtFirstTitle());
    expect(new URL(visit.page.url()).searchParams.get("view")).toBe("plan");
    expect(visit.errors).toEqual([]);
    await visit.close();
  }, 60_000);

  it("turned off while the first bootstrap is answered, switches back to Plan the same way", async () => {
    setUnified(true);
    const visit = await firstVisit(LINK, () => setUnified(false));
    await visit.page.evaluate(() => ((window as unknown as { __sameDocument: boolean }).__sameDocument = true));
    await expect.poll(visit.titles, { timeout: 10_000 }).toEqual(["Features", "Plan"]);
    expect(await rail(visit.page)).toEqual(CLASSIC_RAIL);
    expect(visit.bootstraps()).toBe(2);
    expect(await visit.page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);
    expect(await visit.page.evaluate(() => history.length)).toBe(await visit.historyAtFirstTitle());
    expect(new URL(visit.page.url()).searchParams.get("view")).toBe("plan");
    expect(visit.errors).toEqual([]);
    await visit.close();
  }, 60_000);

  it("is not held on its loading screen by a first poll that never answers", async () => {
    setUnified(false);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    let polls = 0;
    // The first poll is lost (a phone's network changing under it); the ones after it answer.
    await page.route("**/api/poll*", (route) => (++polls === 1 ? undefined : route.continue()));
    await page.goto(`${at(hub)}${LINK}&token=${hub.token}`);
    await page.locator("h1").filter({ hasText: "Plan" }).waitFor({ timeout: 10_000 });
    expect(await rail(page)).toEqual(CLASSIC_RAIL);
    await context.close();
  }, 60_000);
});
