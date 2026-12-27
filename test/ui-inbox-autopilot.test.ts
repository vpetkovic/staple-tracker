/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * THE INBOX AND THE AUTOPILOT PAGE KEEP THE KEYBOARD — in a real browser, against the real
 * server and the built app.
 *
 * Where the focus is after an action is a property of the DOM that no string render can see:
 * a dismissed row takes its button with it, the one-pane Autopilot page swaps the list for a
 * run, and the phone's More sheet has no trigger of its own. Each of those used to drop the
 * focus to the page. This suite drives Chromium through `playwright-core` and asserts on
 * `document.activeElement` and the address.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle (`npm run build:ui`; the gate order
 * builds first) or no Chromium for `playwright-core` on this machine. Everything is scratch:
 * STAPLE_HOME is a temp dir, the server is in-process on port 0.
 */
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { startUiServer, uiBundleExists, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-inbox-autopilot");

let home: string;
let dbPath: string;
let ui: UiHandle;
let browser: Browser;
/** Two failed runs that need recovery, and two workers on one live epic. */
const runs: { stopped: string[]; live: string; peer: string } = { stopped: [], live: "", peer: "" };
/** The ticket each stopped run failed on: what its page offers to open. */
const failedOn: string[] = [];
let reviews: string[];

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-inbox-autopilot-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "box" });
  const { store } = ws;
  const tree = (title: string) => {
    const parent = store.createIssue({ title, kind: "epic" });
    const child = store.createIssue({ title: `${title}: the one ticket`, parent: parent.identifier, status: "todo" });
    return { parent: parent.identifier, child: child.identifier };
  };
  reviews = ["Review the first thing", "Review the second thing", "Review the third thing"].map(
    (title) => store.createIssue({ title, status: "in_review" }).identifier,
  );
  const store_runs = store.runs();
  for (const [index, title] of ["First failing epic", "Second failing epic"].entries()) {
    const actor = `opus-fail-${index}`;
    const work = tree(title);
    runs.stopped.push(store_runs.start({ actor, scope: work.parent }).id);
    store_runs.continue({ actor });
    store_runs.continue({ actor, outcome: "failed", reason: "session exited 1" });
    const streak = store_runs.continue({ actor, outcome: "failed", reason: "timed out: 30m" });
    if (streak.action !== "stop") throw new Error(`expected a stop, got ${JSON.stringify(streak)}`);
    failedOn.push(work.child);
  }
  // A driver stop without a recovery decision is an ordinary, dismissible update.
  for (const title of ["Weekly cleanup", "Documentation pass"]) {
    const scope = tree(title).parent;
    const run = store_runs.start({ actor: "driver", scope });
    store_runs.stop(run.id, "staple run drive");
  }
  const live = tree("An epic still being worked");
  runs.live = store_runs.start({ actor: "opus-live", scope: live.parent, maxTickets: 5 }).id;
  store_runs.continue({ actor: "opus-live" });
  store.createIssue({ title: "Independent second ticket", parent: live.parent, status: "todo" });
  runs.peer = store_runs.start({ actor: "opus-peer", scope: live.parent }).id;
  const peer = store_runs.continue({ actor: "opus-peer" });
  if (peer.action !== "take" || peer.ref === live.child) throw new Error("expected a separate worker ticket");
  dbPath = ws.dbPath;
  store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: dbPath });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const DESK = { viewport: { width: 1280, height: 860 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function open(device: typeof DESK | typeof PHONE, query: string): Promise<{ page: Page; context: BrowserContext; errors: string[] }> {
  const context = await browser.newContext(device);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const port = (ui.server.address() as AddressInfo).port;
  await page.goto(`http://127.0.0.1:${port}/?${query}&token=${ui.token}`, { waitUntil: "networkidle" });
  return { page, context, errors };
}

/** What holds the focus, as the attribute that names it. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return "body";
    const data = element.dataset;
    return (
      (data.attentionRow !== undefined && `row:${data.attentionRow}`) ||
      (data.runItem !== undefined && `run-item:${data.runItem}`) ||
      (data.runTitle !== undefined && "run-title") ||
      (data.viewTab !== undefined && `tab:${data.viewTab}`) ||
      element.tagName.toLowerCase()
    );
  });
const rowKeys = (page: Page) => page.locator("[data-attention-row]").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.attentionRow!));
const openedIssue = (page: Page) => new URL(page.url()).searchParams.get("issue");

describe.skipIf(Boolean(reason))("the Inbox from the keyboard", () => {
  it("is one tab stop that j, k, Home and End walk across sections, and Enter opens the ticket", async () => {
    const { page, context, errors } = await open(DESK, "view=inbox");
    try {
      await page.locator("[data-attention-row]").first().waitFor();
      const keys = await rowKeys(page);
      expect(keys.length).toBeGreaterThanOrEqual(5);
      expect(await page.locator('[data-attention-row][tabindex="0"]').count()).toBe(1);
      await page.locator("[data-attention-row]").first().focus();
      await page.keyboard.press("j");
      expect(await focused(page)).toBe(`row:${keys[1]}`);
      await page.keyboard.press("ArrowDown");
      expect(await focused(page)).toBe(`row:${keys[2]}`);
      await page.keyboard.press("k");
      expect(await focused(page)).toBe(`row:${keys[1]}`);
      await page.keyboard.press("End");
      expect(await focused(page)).toBe(`row:${keys.at(-1)}`);
      await page.keyboard.press("Home");
      expect(await focused(page)).toBe(`row:${keys[0]}`);
      // The first rows are the tickets in review: Enter opens that ticket in the drawer.
      await page.keyboard.press("Enter");
      await expect.poll(() => openedIssue(page)).toBe(reviews[0]);
      // Closing the drawer returns to the row it was opened from, not to the page.
      await page.locator("[data-detail-overlay]").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[data-detail-overlay]").waitFor({ state: "detached" });
      await expect.poll(() => focused(page)).toBe(`row:${keys[0]}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("marks only updates read, restores them with Undo and remembers collapsed subgroups", async () => {
    const { page, context, errors } = await open(DESK, "view=inbox");
    try {
      const rows = page.locator("[data-attention-row]");
      const actions = await rowKeys(page);
      expect(actions.length).toBe(5);
      await rows.first().focus();
      await page.keyboard.press("r");
      await page.keyboard.press("e");
      expect(await rowKeys(page)).toEqual(actions);
      const fold = page.getByRole("button", { name: /^Reviews ready/ });
      await fold.click();
      expect(await rowKeys(page)).toEqual(actions.slice(3));
      await page.reload({ waitUntil: "networkidle" });
      expect(await fold.getAttribute("aria-expanded")).toBe("false");
      await fold.click();
      const needs = page.locator('[data-attention-filter="needs"]');
      await needs.focus();
      await page.keyboard.press("End");
      const updates = page.locator('[data-attention-filter="updates"]');
      expect(await updates.getAttribute("aria-selected")).toBe("true");
      const keys = await rowKeys(page);
      expect(keys).toHaveLength(2);
      await rows.first().focus();
      await page.keyboard.press("r");
      await expect.poll(() => focused(page)).toBe(`row:${keys[1]}`);
      await page.locator("[data-attention-undo]").click();
      expect(await rowKeys(page)).toEqual(keys);
      await page.locator("[data-attention-clear-section]").click();
      expect(await rowKeys(page)).toEqual([]);
      await page.locator('[data-update-filter="cleared"]').click();
      expect(await rowKeys(page)).toEqual(keys);
      await page.locator("[data-attention-unread-all]").click();
      await needs.click();
      expect(await rowKeys(page)).toEqual(actions);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("keeps the three Inbox tabs beside the page title across resizes without a second strip", async () => {
    const { page, context, errors } = await open(PHONE, "view=inbox");
    try {
      const tabs = page.locator("[data-attention-filter]");
      const phone = page.locator("[data-phone-header-slot] [data-attention-filter]");
      for (const width of [390, 320, 430, 768, 1024, 1280]) {
        await page.setViewportSize({ width, height: 660 });
        const slot = width < 768 ? phone : page.locator("[data-top-bar-title] [data-attention-filter]");
        await expect.poll(() => slot.count()).toBe(3);
        expect(await tabs.count()).toBe(3);
        expect(await page.locator("[data-attention-view] [role=tablist]").count()).toBe(0);
        const title = (await page.locator("header h1").boundingBox())!;
        for (const tab of await tabs.all()) {
          const rect = (await tab.boundingBox())!;
          expect(rect.x).toBeGreaterThan(title.x + title.width);
          expect(rect.x + rect.width).toBeLessThanOrEqual(width);
          expect(Math.abs(rect.y + rect.height / 2 - title.y - title.height / 2)).toBeLessThan(2);
        }
      }
      await tabs.first().press("End");
      expect(await tabs.last().getAttribute("aria-selected")).toBe("true");
      await page.setViewportSize(PHONE.viewport);
      await expect.poll(() => phone.count()).toBe(3);
      expect(await tabs.last().getAttribute("aria-selected")).toBe("true");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("keeps labelled actions on a phone and lets a reader snooze a review and wake it early", async () => {
    const { page, context, errors } = await open(PHONE, "view=inbox");
    try {
      const inbox = page.locator("[data-attention-view]");
      const first = inbox.locator('[data-attention-kind="in_review"]').first();
      const needs = await rowKeys(page);
      expect(await first.locator("[data-attention-action]").innerText()).toBe("Review");
      expect(await inbox.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await first.locator('[data-attention-snooze="row"]').tap();
      await page.getByRole("menuitem", { name: "In one hour" }).tap();
      await expect.poll(() => rowKeys(page)).toEqual(needs.slice(1));
      await page.locator('[data-phone-header-slot] [data-attention-filter="waiting"]').tap();
      expect(await rowKeys(page)).toEqual(needs.slice(0, 1));
      expect(await inbox.innerText()).toContain("Returns");
      await inbox.locator("[data-attention-wake]").tap();
      await page.locator('[data-phone-header-slot] [data-attention-filter="needs"]').tap();
      expect(await rowKeys(page)).toEqual(needs);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("keeps the badge and reminder through a check rerun, then wakes on a new head", async () => {
    const { page, context, errors } = await open(DESK, "view=inbox");
    try {
      const review = page.locator('[data-attention-kind="in_review"]').first();
      let pending = false, head = "first";
      await page.route("**/api/attention*", async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.rows = [data.rows.find((row: { kind: string }) => row.kind === "in_review")];
        data.rows[0].triage = { pending, headSha: head };
        return route.fulfill({ response, json: data });
      });
      const reload = () => page.reload({ waitUntil: "networkidle" });
      await reload();
      const badge = page.locator("[data-nav-inbox-count]");
      expect(await badge.innerText()).toBe("1");
      await review.locator('[data-attention-snooze="row"]').click();
      await page.getByRole("menuitem", { name: "In one hour" }).click();
      await expect.poll(() => badge.count()).toBe(0);
      pending = true;
      await reload();
      await page.locator('[data-attention-filter="waiting"]').click();
      expect(await review.innerText()).toContain("Checks pending");
      pending = false;
      await reload();
      expect(await badge.count()).toBe(0);
      await page.locator('[data-attention-filter="waiting"]').click();
      expect(await review.innerText()).toContain("Returns");
      head = "next";
      await reload();
      expect(await badge.innerText()).toBe("1");
      head = "first";
      await reload();
      expect(await badge.innerText()).toBe("1");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  it("moves focus to the next update on dismissal and the Inbox when the last one leaves", async () => {
    const { page, context, errors } = await open(DESK, "view=inbox");
    try {
      expect(await page.locator("[data-attention-dismiss]").count()).toBe(0);
      await page.locator('[data-attention-filter="updates"]').click();
      const dismiss = page.locator("[data-attention-dismiss]");
      await dismiss.first().waitFor();
      expect(await dismiss.count()).toBe(2);
      const [first, second] = await dismiss.evaluateAll((buttons) => buttons.map((button) => (button as HTMLElement).dataset.attentionDismiss!));
      await dismiss.first().focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => rowKeys(page)).not.toContain(first);
      await expect.poll(() => focused(page)).toBe(`row:${second}`);
      // The last dismissible row leaves and the focus stays in the Inbox.
      await page.keyboard.press("e");
      await expect.poll(() => rowKeys(page)).toEqual([]);
      await expect.poll(() => page.locator("[data-attention-view]:focus").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("can retire one recovery notice only after confirmation, leaving the stopped run and sibling decision alone", async () => {
    const { page, context, errors } = await open(PHONE, "view=inbox");
    try {
      const notices = page.locator("[data-inbox-acknowledge]");
      const keys = await rowKeys(page);
      expect(await notices.count()).toBe(2);
      const key = await notices.first().getAttribute("data-inbox-acknowledge");
      await notices.first().tap();
      const dialog = page.getByRole("alertdialog");
      expect(await dialog.innerText()).toContain("The run stays stopped");
      await dialog.getByRole("button", { name: "Cancel" }).tap();
      expect(await rowKeys(page)).toEqual(keys);
      await notices.first().tap();
      await dialog.getByRole("button", { name: "Mark handled" }).tap();
      await expect.poll(() => rowKeys(page)).toEqual(keys.filter(k => k !== key));
      const { store } = openWorkspace(dbPath);
      try {
        expect(store.runs().list({ all: true }).filter(run => runs.stopped.includes(run.id)).map(run => run.state)).toEqual(["stopped", "stopped"]);
      } finally {
        store.db.close();
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

describe.skipIf(Boolean(reason))("the Autopilot page", () => {
  it("on one pane, lands on the run's title when a run opens and back on its item when it closes", async () => {
    const { page, context, errors } = await open(PHONE, "view=autopilot");
    try {
      const item = page.locator(`[data-run-item="${runs.live}"]`);
      await item.waitFor();
      await item.focus();
      await page.keyboard.press("Enter");
      await page.locator(`[data-run-detail="${runs.live}"]`).waitFor();
      expect(new URL(page.url()).searchParams.get("run")).toBe(runs.live);
      await expect.poll(() => focused(page)).toBe("run-title");
      await page.locator("[data-run-back]").focus();
      await page.keyboard.press("Enter");
      await item.waitFor();
      expect(new URL(page.url()).searchParams.get("run")).toBeNull();
      await expect.poll(() => focused(page)).toBe(`run-item:${runs.live}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("keeps both workers under one title and pauses only the worker opened", async () => {
    const { page, context, errors } = await open(DESK, "view=autopilot");
    try {
      const list = page.locator("[data-run-list]");
      await list.getByText("2 workers", { exact: false }).waitFor();
      expect(await list.getByText("An epic still being worked", { exact: true }).count()).toBe(1);
      await list.locator(`[data-run-item="${runs.live}"]`).click();
      const detail = page.locator(`[data-run-detail="${runs.live}"]`);
      await detail.locator('[data-run-pause="pause"]').click();
      await detail.locator('[data-run-pause="resume"]').waitFor();
      expect(await list.locator(`[data-run-item="${runs.peer}"]`).innerText()).toContain("Working on");
      await list.locator(`[data-run-item="${runs.peer}"]`).click();
      await page.locator(`[data-run-detail="${runs.peer}"] [data-run-pause="pause"]`).waitFor();
      expect(new URL(page.url()).searchParams.get("run")).toBe(runs.peer);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("controls the whole initiative and opens an earlier worker from a retry on a phone", async () => {
    const { store } = openWorkspace(dbPath);
    const tracker = store.runs();
    const epic = store.createIssue({ title: "Shared history", kind: "epic" });
    const ticket = store.createIssue({ title: "Retry this", parent: epic.identifier });
    const start = (actor: string) => tracker.start({ actor, scope: epic.identifier });
    const original = start("former");
    tracker.continue({ actor: original.actor });
    tracker.stop(original.id, "tester");
    const replacement = start("replacement");
    tracker.continue({ actor: replacement.actor });
    const peer = start("waiting");
    const { page, context, errors } = await open(PHONE, "view=autopilot");
    try {
      const group = page.locator("[data-run-list] li").filter({ has: page.getByRole("heading", { name: epic.title }) });
      const button = (name: string) => group.getByRole("button", { name, exact: true });
      await button("Pause all").click();
      await button("Resume all").waitFor();
      expect([replacement, peer].map(({ id }) => tracker.get(id).state)).toEqual(["paused", "paused"]);
      await button("Resume all").click();
      await button("Pause all").waitFor();
      expect([replacement, peer].map(({ id }) => tracker.get(id).state)).toEqual(["active", "active"]);
      await button("Stop all").click();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      expect(tracker.get(peer.id).state).toBe("active");
      await button("Stop all").click();
      // Limit the next list read to the two recent runs. History must still find the original.
      await page.route("**/api/runs*", async (route) => {
        const url = new URL(route.request().url());
        if (!url.searchParams.has("scopeId")) url.searchParams.set("limit", "2");
        await route.continue({ url: url.toString() });
      });
      await page.getByRole("button", { name: "Stop all workers" }).click();
      // Stopped, the group moves under Earlier, and what was open in it closes: open its history once it is there.
      // Its buttons going away says less: the dialog that asks hides them too.
      await page.getByRole("region", { name: "Earlier" }).getByRole("heading", { name: epic.title }).waitFor();
      expect([replacement, peer].map(({ id }) => tracker.get(id).state)).toEqual(["stopped", "stopped"]);
      expect(tracker.get(runs.peer).state).toBe("active");
      await group.locator("summary").click();
      await group.getByText(`${ticket.identifier} · Failed · Retry`, { exact: true }).waitFor();
      await group.getByText(`${ticket.identifier} · Failed`, { exact: true }).click();
      await page.locator(`[data-run-detail="${original.id}"]`).waitFor();
      await page.locator("[data-run-back]").click();
      await expect.poll(() => group.locator("summary").evaluate((node) => document.activeElement === node)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      store.db.close();
    }
  }, 60_000);

  it("keeps the run it opened on while a newer one starts and while that run ends", async () => {
    const { store } = openWorkspace(dbPath);
    const start = (title: string, actor: string) => {
      const scope = store.createIssue({ title, kind: "epic" }).identifier;
      store.createIssue({ title: `${title}: a ticket`, parent: scope, status: "todo" });
      return store.runs().start({ actor, scope });
    };
    const first = start("The run being read", "reader");
    const { page, context, errors } = await open({ viewport: { width: 1440, height: 860 } }, "view=autopilot");
    const title = page.locator("[data-run-title]");
    let newer: ReturnType<typeof start> | undefined;
    try {
      await expect.poll(() => title.innerText()).toContain("The run being read");
      await page.waitForResponse((response) => response.url().includes("/api/poll"));
      newer = start("A newer run", "newcomer");
      await page.locator(`[data-run-item="${newer.id}"]`).waitFor();
      expect(await title.innerText()).toContain("The run being read");
      store.runs().stop(first.id, "tester");
      await page.getByRole("region", { name: "Earlier" }).locator(`[data-run-item="${first.id}"]`).waitFor();
      expect(await title.innerText()).toContain("The run being read");
      // Arriving again chooses again.
      await page.locator('[data-nav-item="view:tree"]').click();
      await page.locator('[data-nav-item="view:autopilot"]').click();
      await expect.poll(() => title.innerText()).toContain("A newer run");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      if (newer) store.runs().stop(newer.id, "tester");
      store.db.close();
    }
  });

  it("stays with the work being read when a second worker joins it and when one of the two stops", async () => {
    const { store } = openWorkspace(dbPath);
    const { milestone } = store.milestones().create({ title: "The release being read" }, "tester") as { milestone: { identifier: string } };
    for (const title of ["Release notes", "Release build"]) {
      const { identifier } = store.createIssue({ title, status: "todo" });
      store.milestones().addMember(milestone.identifier, identifier, {}, "tester");
    }
    const first = store.runs().start({ actor: "release-one", scope: milestone.identifier });
    let second: { id: string } | undefined;
    let other: { id: string } | undefined;
    const { page, context, errors } = await open({ viewport: { width: 1440, height: 860 } }, "view=autopilot");
    const title = page.locator("[data-run-title]");
    const marked = page.locator('[data-run-item][aria-current="true"]');
    try {
      await expect.poll(() => title.innerText()).toContain("The release being read");
      await page.waitForResponse((response) => response.url().includes("/api/poll"));
      // The two are one group now: the list has it as one item, and that is what is read.
      second = store.runs().start({ actor: "release-two", scope: milestone.identifier });
      await page.locator("[data-run-group-item]").waitFor();
      await expect.poll(() => marked.evaluateAll((items) => items.map((item) => item.getAttribute("data-run-item")?.startsWith("group:")))).toEqual([true]);
      expect(await title.innerText()).toContain("The release being read");
      // Another run starts, newer than both, and one of the two stops: the group is gone, and what is
      // read is the worker that goes on, not the newest run.
      const unrelated = store.createIssue({ title: "Unrelated newer work", kind: "epic" }).identifier;
      store.createIssue({ title: "Unrelated newer ticket", parent: unrelated, status: "todo" });
      other = store.runs().start({ actor: "elsewhere", scope: unrelated });
      await page.locator(`[data-run-item="${other.id}"]`).waitFor();
      store.runs().stop(second.id, "tester");
      await page.locator("[data-run-group-item]").waitFor({ state: "detached" });
      expect(await title.innerText()).toContain("The release being read");
      expect(await marked.evaluateAll((items) => items.map((item) => item.getAttribute("data-run-item")))).toEqual([first.id]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      for (const run of [first, second, other]) if (run && store.runs().get(run.id).endedAt === null) store.runs().stop(run.id, "tester");
      store.db.close();
    }
  }, 30_000);

  it("keeps focus on a worker in the list, and on its epic's line in the rail, when a peer joins and leaves", async () => {
    const { store } = openWorkspace(dbPath);
    const scope = store.createIssue({ title: "Changing team", kind: "epic" }).identifier;
    store.createIssue({ title: "Shared work", parent: scope, status: "todo" });
    const active = store.runs().start({ actor: "first", scope });
    const { page, context, errors } = await open(DESK, "view=autopilot");
    try {
      const item = page.locator(`[data-run-item="${active.id}"]`);
      // Several agents work the other live epic: with this one, two lines.
      await page.locator('[data-nav-list-toggle="view:autopilot"]').click();
      const line = page.locator("[data-nav-scope]").filter({ hasText: "Changing team" });
      const target = async () => new URL((await line.getAttribute("href"))!).searchParams.get("run");
      expect(await target()).toBe(active.id);
      // The first poll establishes the page's baseline before the other worker starts.
      await page.waitForResponse((response) => response.url().includes("/api/poll"));
      await item.focus();
      const peer = store.runs().start({ actor: "second", scope });
      await page.locator(`[data-run-item="${peer.id}"]`).waitFor();
      expect(await focused(page)).toBe(`run-item:${active.id}`);
      // Two agents now: the epic's one line leads to the page, which lists both.
      await expect.poll(target, { timeout: 10_000 }).toBeNull();
      await line.focus();
      store.runs().stop(peer.id, "tester");
      await expect.poll(target, { timeout: 10_000 }).toBe(active.id);
      expect(await line.evaluate((node) => document.activeElement === node)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      store.runs().stop(active.id, "tester");
      store.db.close();
    }
  });

  it("an ended run's one action opens the ticket it names", async () => {
    const { page, context, errors } = await open(DESK, `view=autopilot&run=${runs.stopped[1]}`);
    try {
      const action = page.locator(`[data-run-detail="${runs.stopped[1]}"] [data-run-attention]`);
      await action.waitFor();
      await action.click();
      await expect.poll(() => openedIssue(page)).toBe(failedOn[1]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});

describe.skipIf(Boolean(reason))("the phone's More sheet", () => {
  it("hands the focus back to the More tab when Escape closes it", async () => {
    const { page, context, errors } = await open(PHONE, "view=inbox");
    try {
      const more = page.locator('[data-view-tab="more"]');
      await more.waitFor();
      await more.focus();
      await page.keyboard.press("Enter");
      await page.locator('[data-sheet="more-views"]').waitFor();
      await page.keyboard.press("Escape");
      await page.locator('[data-sheet="more-views"]').waitFor({ state: "detached" });
      await expect.poll(() => focused(page)).toBe("tab:more");
      expect(await more.getAttribute("aria-expanded")).toBe("false");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
