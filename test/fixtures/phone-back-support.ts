/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Shared Playwright harness for `test/ui-phone-back.test.ts` and
 * `test/ui-phone-back-overlays.test.ts`.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { initWorkspace, openWorkspace } from "../../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../../src/ui/server.js";
import { chromium } from "./browser-support.js";

export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
export const DESK = { viewport: { width: 1440, height: 900 } };
/** A tablet held upright: the desk layout, under a finger. */
export const TABLET = { viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

export interface PhoneBackHarness {
  start(): Promise<void>;
  stop(): Promise<void>;
  origin(): string;
  token(): string;
  browser(): Browser;
  page(path: string, device?: Parameters<Browser["newContext"]>[0]): Promise<{ page: Page; context: BrowserContext }>;
  startAgents(...actors: string[]): { runs: string[]; stop: () => void; end: () => void };
}

export function createPhoneBackHarness(prefix: string): PhoneBackHarness {
  let home = "";
  const dbs: Record<string, string> = {};
  let ui: UiHandle | undefined;
  let originUrl = "";
  let uiToken = "";
  let sharedBrowser: Browser | undefined;

  return {
    async start() {
      home = mkdtempSync(join(tmpdir(), prefix));
      process.env.STAPLE_HOME = home;
      process.env.NODE_NO_WARNINGS = "1";
      for (const slug of ["alpha", "beta"]) {
        const ws = initWorkspace({ global: true, slug });
        for (const title of ["Set up the repository", "Write the README", "Fix the login", "Plan the release"]) {
          ws.store.createIssue({ title: `${title} (${slug})` });
        }
        if (slug === "alpha") {
          // A milestone with one member, for the Milestones view's member menu (ALP-7 holds ALP-6).
          ws.store.milestones().create({ title: "October cut" }, null);
          ws.store.milestones().addMember("ALP-7", "ALP-6", {}, null);
        }
        if (slug === "beta") {
          // One task waiting on another (the Tasks rows carry dependency badges), and an epic
          // holding two more, one waiting on the other: the Graph has a canvas, a toolbar and
          // an epic box to test on.
          ws.store.setBlockedBy("BET-4", ["BET-3"], null);
          ws.store.createIssue({ title: "Release plan (beta)", kind: "epic" });
          ws.store.createChild("BET-7", { title: "Cut the release branch (beta)" });
          ws.store.createChild("BET-7", { title: "Publish the release notes (beta)" });
          ws.store.setBlockedBy("BET-9", ["BET-8"], null);
          // BET-8 both waits and blocks: two badges side by side on a wide row.
          ws.store.setBlockedBy("BET-8", ["BET-4"], null);
        }
        dbs[slug] = ws.dbPath;
        ws.store.db.close();
      }
      ui = startUiServer({ port: 0, hub: true });
      await once(ui.server, "listening");
      uiToken = ui.token;
      originUrl = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
      sharedBrowser = await chromium.launch();
    },

    async stop() {
      await sharedBrowser?.close();
      ui?.close();
      if (home) rmSync(home, { recursive: true, force: true });
    },

    origin: () => originUrl,
    token: () => uiToken,
    browser: () => sharedBrowser!,

    async page(path: string, device: Parameters<Browser["newContext"]>[0] = PHONE): Promise<{ page: Page; context: BrowserContext }> {
      const context = await sharedBrowser!.newContext(device);
      const p = await context.newPage();
      const errors: string[] = [];
      p.on("pageerror", (error) => errors.push(String(error)));
      (p as Page & { errors: string[] }).errors = errors;
      await p.goto(`${originUrl}${path}${path.includes("?") ? "&" : "?"}token=${uiToken}`);
      await p.locator("[data-view-tab], [data-nav-item], [data-workspace-switcher], [data-settings-dialog]").first().waitFor({ timeout: 10_000 });
      await p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      return { page: p, context };
    },

    startAgents(...actors: string[]): { runs: string[]; stop: () => void; end: () => void } {
      const { store } = openWorkspace(dbs.alpha!);
      const scope = store.createIssue({ title: `Work for ${actors.join(" and ")}`, kind: "epic", allowDuplicate: true }).identifier;
      const tickets = actors.map((actor) => store.createIssue({ title: `A ticket for ${actor}`, parent: scope, status: "todo" }).identifier);
      const runs = actors.map((actor) => store.runs().start({ actor, scope }).id);
      let live = true;
      const stop = () => {
        if (live) for (const id of runs) store.runs().stop(id, "tester");
        live = false;
      };
      return {
        runs,
        stop,
        end: () => {
          stop();
          for (const ref of [...tickets, scope]) store.updateIssue(ref, { status: "cancelled" });
          store.db.close();
        },
      };
    },
  };
}

export const settle = async (p: Page, ms = 40) => {
  if (ms > 0) await p.waitForTimeout(Math.min(ms, 80));
  await p.evaluate(async () => {
    // A live run's dot breathes for as long as it is on screen.
    const ending = document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity);
    await Promise.all(ending.map((a) => a.finished.catch(() => {})));
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  });
};

export const back = async (p: Page) => {
  await p.goBack();
  await settle(p, 80);
};

export const viewOf = (p: Page) => new URL(p.url()).searchParams.get("view");

export const overlayIds = (p: Page) =>
  p.evaluate(() => ((history.state as Record<string, unknown> | null)?.stapleOverlay as unknown[] | undefined)?.length ?? 0);

export const count = (p: Page, selector: string) => p.locator(selector).count();

export const tap = (p: Page, selector: string) => p.locator(selector).first().tap();

/** One finger down at the middle of `selector`, moved by `by` in steps; it stays down until the answer is called. */
export async function drag(p: Page, selector: string, by: number): Promise<() => Promise<void>> {
  const box = (await p.locator(selector).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let step = 1; step <= 6; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (by * step) / 6 }] });
  return async () => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle(p, 80);
  };
}

/** A view through the tab bar: its own tab, or for a view outside the bar, More and then its row in the sheet. */
export async function tapView(p: Page, view: string): Promise<void> {
  if (["attention", "tree", "plan", "milestones"].includes(view)) return tap(p, `[data-view-tab="${view}"]`);
  await tap(p, '[data-view-tab="more"]');
  await p.locator(`[data-more-view="${view}"]`).waitFor();
  await tap(p, `[data-more-view="${view}"]`);
}
