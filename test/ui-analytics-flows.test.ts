/// <reference lib="dom" />
/**
 * From a figure on Analytics › Flows to its tickets, in the built app against the real server: Tasks
 * opens with exactly those, in a workspace that has them, finished ones and a teammate's included,
 * and Back returns to the figure.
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
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { buildAndReview } from "./flow-fixtures.js";

const reason = browserSkipReason("ui-analytics-flows");
const MAYA = { actor: "maya", person: { via: "cli" as const } };

let home: string;
let ui: UiHandle;
let browser: Browser;

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-analytics-flows-"));
  process.env.STAPLE_HOME = home;
  const { store } = initWorkspace({ global: true, slug: "acme" });
  const { flow } = writeFlows(store, { action: "duplicate", flow: "staple-default" }, MAYA);
  const { revision } = writeFlows(store, { action: "draft", flow: flow.id, stored: serializeFlow(buildAndReview), baseRevision: flow.revision }, MAYA).flow;
  writeFlows(store, { action: "publish", flow: flow.id, note: "First", baseRevision: revision, scope: "workspace" }, MAYA);
  // One finished by each member and one still open, all on the flow.
  for (const [title, who] of [["Card form", "maya"], ["Receipt email", "marko"], ["Refund flow", "maya"]] as const) {
    const { id } = store.createIssue({ title });
    store.checkoutIssue(id, who);
    if (title !== "Refund flow") store.updateIssue(id, { status: "done", assignee: who }, "maya", undefined, { person: { via: "cli" } });
  }
  const { repository_id: repositoryId } = store.db.prepare("SELECT repository_id FROM sync_state WHERE id = 1").get() as { repository_id: string };
  writeMembersCache(home, {
    version: MEMBERS_CACHE_VERSION, repositoryId, fetchedAt: "2026-12-01T12:00:00.000Z", self: { memberId: "m-maya", deviceId: "d-maya" },
    members: ["maya", "marko"].map((name) => ({ memberId: `m-${name}`, name, isOwner: name === "maya", removed: false, devices: [] })),
  });
  store.db.close();
  const other = initWorkspace({ global: true, slug: "bakery" });
  other.store.createIssue({ title: "Order flour" });
  other.store.db.close();
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const listed = (page: Page) => page.evaluate(() => [...new Set(document.querySelector("main")!.textContent!.match(/(ACM|BAK)-\d+/g) ?? [])].sort());

describe.skipIf(Boolean(reason))("a figure on Analytics › Flows", () => {
  it("opens its tickets in Tasks from whichever workspace the page is in, and Back returns to it", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await context.newPage();
      const origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
      await page.goto(`${origin}/?token=${ui.token}&ws=bakery&view=analytics&lens=flows&workspace=acme`);
      const tile = page.locator("[data-kpi-row]").getByRole("button", { name: /^Finished/ });
      await tile.click();
      const chip = page.locator("[data-filter-chip=ticket]");
      await chip.waitFor();
      expect(new URL(page.url()).searchParams.get("ws")).toBe("acme");
      expect(await chip.textContent()).toBe("Finished (2)");
      const finished = new URL(page.url()).searchParams.get("ticket")!.replace("Finished:ACM-", "").split(".").map((n) => `ACM-${n}`);
      expect(finished).toHaveLength(2);
      // Mine is what a shared workspace opens on, and would have hidden marko's.
      await expect.poll(() => listed(page)).toEqual(finished.sort());

      await page.goBack();
      await tile.waitFor();
      expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({ ws: "bakery", view: "analytics", lens: "flows", workspace: "acme" });
    } finally {
      await context.close();
    }
  }, 60_000);
});
