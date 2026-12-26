/// <reference lib="dom" />
/**
 * From a figure on Analytics › Flows to its tickets, in the built app against the real server: Tasks
 * opens with exactly those, in a workspace that has them, finished ones and a teammate's included,
 * and says what they are. The person's own filters are as they were when they come back to them, and
 * the address is as short for thousands of tickets as for two.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium (`browserSkipReason`).
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MEMBERS_CACHE_VERSION, writeMembersCache } from "../src/core/cloud/members-cache.js";
import { writeFlows } from "../src/core/flow-actions.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { buildAndReview } from "./flow-fixtures.js";

const reason = browserSkipReason("ui-analytics-flows");
const MAYA = { actor: "maya", person: { via: "cli" as const } };

let home: string;
let ui: UiHandle;
let browser: Browser;
const finished: string[] = [];
let oven = "";

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-analytics-flows-"));
  process.env.STAPLE_HOME = home;
  const { store } = initWorkspace({ global: true, slug: "acme" });
  publishFlow(store);
  store.setSetting("filters.saved", [{ name: "Mine to approve", address: "?view=tasks&assignee=maya" }]);
  // One finished by each member and one still open, all on the flow.
  for (const [title, who] of [["Card form", "maya"], ["Receipt email", "marko"], ["Refund flow", "maya"]] as const) {
    const { id, identifier } = store.createIssue({ title });
    store.checkoutIssue(id, who);
    if (title === "Refund flow") continue;
    finished.push(identifier);
    store.updateIssue(id, { status: "done", assignee: who }, "maya", undefined, { writer: { person: { via: "cli" } } });
  }
  const { repository_id: repositoryId } = store.db.prepare("SELECT repository_id FROM sync_state WHERE id = 1").get() as { repository_id: string };
  writeMembersCache(home, {
    version: MEMBERS_CACHE_VERSION, repositoryId, fetchedAt: "2026-12-01T12:00:00.000Z", self: { memberId: "m-maya", deviceId: "d-maya" },
    members: ["maya", "marko"].map((name) => ({ memberId: `m-${name}`, name, isOwner: name === "maya", removed: false, devices: [] })),
  });
  store.db.close();
  const other = initWorkspace({ global: true, slug: "bakery" });
  other.store.createIssue({ title: "Order flour" });
  oven = other.store.createIssue({ title: "Fix the oven", priority: "high" }).identifier;
  // The computer's work goes back further than its flows do.
  other.store.db.prepare("UPDATE issues SET created_at = ? WHERE identifier = ?").run(new Date(Date.now() - 40 * 86_400_000).toISOString(), oven);
  other.store.db.close();
  const big = initWorkspace({ global: true, slug: "depot" });
  makeMany(big.store, 3_000);
  big.store.db.close();
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

/** `count` finished tickets on a flow: one walked there by the store, and its rows copied. */
function makeMany(store: WorkspaceStore, count: number): void {
  publishFlow(store);
  const { id } = store.createIssue({ title: "Move a crate" });
  store.checkoutIssue(id, "bot");
  store.updateIssue(id, { status: "done" }, "maya", undefined, { writer: { person: { via: "cli" } } });
  const copy = (table: string, where: string, changed: Record<string, string>) => {
    const columns = (store.db.prepare("SELECT name FROM pragma_table_info(?)").all(table) as Array<{ name: string }>).map(({ name }) => name);
    store.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count - 1})
      INSERT INTO ${table} (${columns.join(", ")}) SELECT ${columns.map((name) => changed[name] ?? `t.${name}`).join(", ")} FROM ${table} t, n WHERE t.${where} = ?`).run(id);
  };
  copy("issues", "id", { id: "'crate-' || i", identifier: "'DEP-' || (1000 + i)", title: "'Move crate ' || i", number: "1000 + i", idempotency_key: "NULL" });
  copy("flow_stage_entries", "issue_id", { id: "t.id || '-' || i", issue_id: "'crate-' || i" });
}

function publishFlow(store: WorkspaceStore): void {
  const { flow } = writeFlows(store, { action: "duplicate", flow: "staple-default" }, MAYA);
  const { revision } = writeFlows(store, { action: "draft", flow: flow.id, stored: serializeFlow(buildAndReview), baseRevision: flow.revision }, MAYA).flow;
  writeFlows(store, { action: "publish", flow: flow.id, note: "First", baseRevision: revision, scope: "workspace" }, MAYA);
}

const listed = (page: Page) => page.evaluate(() => [...new Set(document.querySelector("main")!.textContent!.match(/(ACM|BAK)-\d+/g) ?? [])].sort());
const strip = (page: Page) => page.locator("[data-figure-strip]");
const finishedTile = (page: Page) => page.locator("[data-kpi-row]").getByRole("button", { name: /^Finished/ });
const address = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);

async function onPage(query: string, run: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?token=${ui.token}&${query}`);
    await run(page);
  } finally {
    await context.close();
  }
}

describe.skipIf(Boolean(reason))("a figure on Analytics › Flows", () => {
  it("opens its tickets in Tasks from whichever workspace the page is in, says what they are, and Back returns to it", async () => {
    await onPage("ws=bakery&view=analytics&lens=flows&workspace=acme", async (page) => {
      await finishedTile(page).click();
      await expect.poll(() => strip(page).textContent()).toMatch(/^Finished: 2 ticketsall flows · acme · .+ – .+ · as of \d+:\d\d [AP]M/);
      expect(address(page)).toMatchObject({ ws: "acme", view: "tasks", figure: expect.stringContaining("figure=finished") });
      // Mine is what a shared workspace opens on, and would have hidden marko's.
      await expect.poll(() => listed(page)).toEqual(finished);
      // The address alone opens the same list.
      await page.reload();
      await expect.poll(() => listed(page)).toEqual(finished);

      await page.goBack();
      await finishedTile(page).waitFor();
      expect(address(page)).toMatchObject({ ws: "bakery", view: "analytics", lens: "flows", workspace: "acme" });
    });
  }, 60_000);

  it("leaves the filters a person keeps alone, whatever they do to its list", async () => {
    await onPage("view=tasks&priority=high", async (page) => {
      const own = async () => {
        await expect.poll(() => listed(page)).toEqual([oven]);
        expect(address(page)).toMatchObject({ view: "tasks", priority: "high" });
        expect(address(page)).not.toHaveProperty("figure");
        expect(await strip(page).count()).toBe(0);
      };
      const openFinished = async () => {
        await page.getByRole("button", { name: "Analytics" }).first().click();
        await page.getByRole("tab", { name: "Flows" }).click();
        await finishedTile(page).click();
        await strip(page).waitFor();
        expect(address(page)).not.toHaveProperty("priority");
      };
      await own();
      await openFinished();
      // A filter chosen over the figure's tickets is of the visit too.
      await page.locator('[data-filter-preset="unassigned"]').click();
      await expect.poll(() => address(page).assignee).toBeTruthy();

      const rail = (name: string) => page.getByRole("button", { name }).first().click();
      await rail("Queue");
      await rail("Tasks");
      await own();
      // Back to the figure, with what was chosen over it, and from there straight to their own list.
      await page.goBack();
      await page.goBack();
      await strip(page).waitFor();
      expect(address(page).assignee).toBeTruthy();
      await rail("Tasks");
      await own();

      await openFinished();
      await strip(page).getByRole("button", { name: "My list" }).click();
      await own();

      // What the browser remembers for the next visit is theirs as well.
      const remembered = () => page.evaluate(() => localStorage.getItem("staple:view:v1"));
      await expect.poll(remembered).toContain('"priority":["high"]');
      expect(await remembered()).not.toContain("assignee");
    });
  }, 60_000);

  it("says the days the lens is about, which for all time begin with the flows and not with the work before them", async () => {
    await onPage("view=analytics&lens=flows&period=all", async (page) => {
      await finishedTile(page).waitFor();
      const days = () => page.locator("[data-period-picker]").textContent();
      const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });
      await expect.poll(days).toBe(`All time${today} – ${today}`);
      await page.getByRole("tab", { name: "Overview" }).click();
      await expect.poll(days).toMatch(new RegExp(`– ${today}$`));
      expect(await days()).not.toBe(`All time${today} – ${today}`);
    });
  }, 60_000);

  it("gives way to a saved filter opened over it", async () => {
    await onPage("ws=acme&view=analytics&lens=flows&workspace=acme", async (page) => {
      await finishedTile(page).click();
      await strip(page).waitFor();
      await page.keyboard.press("Control+k");
      await page.locator("[role=dialog] [role=combobox]").fill("Mine to approve");
      await page.getByRole("option", { name: /Mine to approve/ }).first().click();
      await expect.poll(() => address(page)).toMatchObject({ view: "tasks", assignee: "maya" });
      expect(address(page)).not.toHaveProperty("figure");
      expect(await strip(page).count()).toBe(0);
    });
  }, 60_000);

  it("opens thousands of tickets by an address the server takes on a reload", async () => {
    await onPage("view=analytics&lens=flows", async (page) => {
      await finishedTile(page).click();
      const says = () => strip(page).textContent();
      await expect.poll(says, { timeout: 20_000 }).toMatch(/^Finished: 3,002 ticketsall flows · all workspaces/);
      expect(page.url().length).toBeLessThan(500);
      const response = await page.reload();
      expect(response!.status()).toBe(200);
      await expect.poll(says, { timeout: 20_000 }).toMatch(/^Finished: 3,002 tickets/);
    });
  }, 90_000);

  it("says so where a figure's flow is gone, and gives the person their list back", async () => {
    await onPage(`ws=acme&view=tasks&figure=${encodeURIComponent("flows?figure=finished&scope=acme&flow=acme:gone")}`, async (page) => {
      await page.getByText("The tickets behind this figure could not be found").waitFor();
      expect(await listed(page)).toEqual([]);
      await strip(page).getByRole("button", { name: "My list" }).click();
      await expect.poll(() => listed(page)).not.toEqual([]);
    });
  }, 60_000);
});
