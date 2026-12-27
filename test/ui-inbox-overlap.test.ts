/// <reference lib="dom" />
/** A read receipt belongs to this browser. Only an explicit confirmation may change pickup. */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { workspaceAttention } from "../src/core/attention.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-inbox-overlap");
const devices = [
  { name: "desktop", options: { viewport: { width: 1280, height: 860 } } },
  { name: "phone", options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
];

describe.skipIf(Boolean(reason))("overlap triage in the built Inbox", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  it("replays seven inherited matches, an eighth direct match, then completion on a phone", async () => {
    const root = mkdtempSync(join(tmpdir(), "staple-inbox-branches-"));
    vi.stubEnv("STAPLE_HOME", join(root, "home"));
    const dir = join(root, "app");
    mkdirSync(dir);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", ...args], { cwd: dir });
    git("init", "-q", "-b", "main");
    git("commit", "-qm", "base", "--allow-empty");
    const { store, dbPath } = initWorkspace({ dir, slug: "app" });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const ui = startUiServer({ port: 0, hub: false, db: dbPath, discoverPullRequests: false });
    try {
      await once(ui.server, "listening");
      const shared = "test/run-hook.test.ts";
      const related = ["design/runs.md", "src/core/run-hook.ts"];
      for (const folder of ["test", "design", "src/core"]) mkdirSync(join(dir, folder), { recursive: true });
      // Seven branches include the same test change. All eight also change the hook and its guide.
      git("switch", "-qc", "hook");
      for (const file of related) writeFileSync(join(dir, file), "work in progress");
      git("add", ...related);
      git("commit", "-qm", "update hook");
      git("switch", "-qc", "hook-tests");
      writeFileSync(join(dir, shared), "agreed test");
      git("add", shared);
      git("commit", "-qm", "update test");
      for (let n = 1; n <= 8; n++) {
        const branch = "review-" + n;
        git("branch", branch, n === 8 ? "hook" : "hook-tests");
        const ticket = store.createIssue({ title: "Review hook change " + n, status: "in_review" });
        setTicketBranch(store, ticket.id, { branch }, "reviewer");
      }
      git("switch", "-q", "main");
      mkdirSync(join(dir, "test"), { recursive: true });
      writeFileSync(join(dir, shared), "agreed test");
      git("add", shared);
      git("commit", "-qm", "land test separately");
      const focal = store.checkoutIssue(store.createIssue({ title: "Check run handoff" }).id, "worker");
      const matches = () => workspaceAttention(store).filter(row => row.kind === "overlap" && row.ref === focal.identifier);
      expect(matches()).toHaveLength(0);
      writeCheckpoint(store, focal.id, { filesTouched: shared }, "worker");
      expect(matches()).toHaveLength(7);
      expect(matches().every(row => row.meta?.inherited)).toBe(true);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      const port = (ui.server.address() as AddressInfo).port;
      await page.goto(`http://127.0.0.1:${port}/?view=inbox&token=${ui.token}`, { waitUntil: "networkidle" });
      const tab = page.locator('[data-attention-filter="updates"]');
      const overlaps = page.locator('[data-attention-kind="overlap"]');
      const focalRows = overlaps.filter({ hasText: focal.identifier + " shares" });
      expect(await overlaps.count()).toBe(0);
      await tab.tap();
      expect(await focalRows.count()).toBe(1);
      expect(await overlaps.count()).toBe(3); // 7 matches on the active ticket + two sets among reviews
      expect(await focalRows.innerText()).toContain(shared);
      await focalRows.locator("[data-attention-action]").tap();
      expect(await focalRows.locator("details").count()).toBe(7);
      await focalRows.locator("summary").first().tap();
      expect(await focalRows.innerText()).toContain("matches default branch");
      expect(await focalRows.getByText("Proceed anyway").count()).toBe(0);
      await focalRows.locator("[data-attention-clear]").tap();
      expect(await focalRows.count()).toBe(0);
      writeCheckpoint(store, focal.id, { filesTouched: [shared, ...related].join(", ") }, "worker");
      expect(matches()).toHaveLength(8);
      await page.reload({ waitUntil: "networkidle" });
      await tab.tap();
      expect(await focalRows.count()).toBe(2);
      expect(await overlaps.count()).toBe(4);
      expect(await focalRows.allInnerTexts()).toEqual(expect.arrayContaining([
        expect.stringContaining("7 other tickets"), expect.stringContaining("2 files"),
      ]));
      store.updateIssue(focal.id, { status: "done" }, "worker");
      expect(matches()).toEqual([]);
      await page.reload({ waitUntil: "networkidle" });
      await tab.tap();
      expect(await focalRows.count()).toBe(0);
    } finally {
      await context.close();
      ui.close();
      store.db.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("shows only my hold in Needs you and records its resolution without moving another owner's work", async () => {
    const home = mkdtempSync(join(tmpdir(), "staple-inbox-hold-"));
    vi.stubEnv("STAPLE_HOME", home);
    const { store, dbPath } = initWorkspace({ global: true, slug: "box" });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const ui = startUiServer({ port: 0, hub: false, db: dbPath, discoverPullRequests: false });
    try {
      await once(ui.server, "listening");
      const hold = (owner: string) => store.updateIssue(store.createIssue({ title: "Check with " + owner }).id,
        { pickupHold: { owner, action: "Confirm release" } }, "agent");
      const mine = hold("Kim");
      const other = hold("Sam");
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      await page.addInitScript(() => localStorage.setItem("staple:me", "Kim"));
      const port = (ui.server.address() as AddressInfo).port;
      await page.goto(`http://127.0.0.1:${port}/?view=inbox&token=${ui.token}`, { waitUntil: "networkidle" });
      const row = page.locator('[data-attention-kind="person_blocked"]');
      expect(await row.innerText()).toContain("Check with Kim");
      const second = await context.newPage();
      await second.goto(page.url(), { waitUntil: "networkidle" });
      await second.evaluate(() => localStorage.setItem("staple:me", "Sam"));
      await expect.poll(() => row.innerText()).toContain("Check with Sam");
      await second.evaluate(() => localStorage.setItem("staple:me", "Kim"));
      await expect.poll(() => row.innerText()).toContain("Check with Kim");
      await row.locator("[data-attention-action]").click();
      await row.getByRole("button", { name: "Open " + mine.identifier }).click();
      await expect.poll(() => new URL(page.url()).searchParams.get("issue")).toBe(mine.identifier);
      expect(store.getIssue(mine.id).pickupHold).toEqual(mine.pickupHold);
      await page.keyboard.press("Escape");
      await expect.poll(() => new URL(page.url()).searchParams.has("issue")).toBe(false);
      const submit = page.getByRole("button", { name: "Save note and lift hold" });
      await page.getByRole("textbox", { name: /How was the hold/ }).fill("   ");
      expect(await submit.isDisabled()).toBe(true);
      await page.getByRole("textbox", { name: /How was the hold/ }).fill("Release approved by QA");
      await submit.click();
      await page.locator('[data-attention-empty="needs"]').waitFor();
      expect(store.getIssue(mine.id).pickupHold).toBeUndefined();
      expect(store.listComments(mine.id)).toContainEqual(expect.objectContaining({ body: "Release approved by QA", author: "Kim" }));
      await page.locator('[data-attention-filter="waiting"]').click();
      expect(await row.innerText()).toContain("Check with Sam");
      expect(await row.innerText()).not.toContain("Resolve hold");
      expect(store.getIssue(other.id).pickupHold).toEqual(other.pickupHold);
    } finally {
      await context.close();
      ui.close();
      store.db.close();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);

  it("counts a shared decision once and withholds zero after a failed refresh", async () => {
    const home = mkdtempSync(join(tmpdir(), "staple-inbox-count-"));
    vi.stubEnv("STAPLE_HOME", home);
    const { store } = initWorkspace({ global: true, slug: "app" });
    initWorkspace({ global: true, slug: "web" }).store.db.close();
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const ui = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
    try {
      await once(ui.server, "listening");
      const page = await context.newPage();
      page.setDefaultTimeout(6_000);
      const ticket = store.createIssue({ title: "Waiting for a review", status: "in_review" });
      let fail = false;
      await page.route("**/api/attention*", async route => {
        if (fail) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        const response = await route.fetch();
        const data = await response.json();
        for (const row of data.rows) {
          row.kind = "behind_source";
          row.group = "behind:repo/source@1";
          row.children = ["app", "web"].map(workspace => ({ workspace, issueId: workspace, identifier: workspace + "-1" }));
        }
        return route.fulfill({ response, json: data });
      });
      const port = (ui.server.address() as AddressInfo).port;
      await page.goto(`http://127.0.0.1:${port}/?view=inbox&token=${ui.token}`, { waitUntil: "networkidle" });
      await page.locator('[data-workspace-switcher="head"]').click();
      for (const slug of ["", "app", "web"]) {
        expect(await page.locator(`[data-workspace-option="${slug}"] [data-workspace-waiting]`).innerText()).toBe("1");
      }
      await page.keyboard.press("Escape");
      store.updateIssue(ticket.id, { status: "done" });
      await page.locator('[data-attention-empty="needs"]').waitFor();
      fail = true;
      store.createIssue({ title: "Refresh" });
      await page.locator("[data-attention-stale]").waitFor();
      expect(await page.locator('[data-attention-empty="incomplete"]').count()).toBe(1);
      expect(await page.locator('[data-attention-empty="needs"]').count()).toBe(0);
    } finally {
      await context.close();
      ui.close();
      store.db.close();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);

  it.each(devices)("keeps read and cancel local, then defers and releases exactly the held pair on $name", async ({ options }) => {
    const home = mkdtempSync(join(tmpdir(), "staple-inbox-overlap-"));
    vi.stubEnv("STAPLE_HOME", home);
    const { store, dbPath } = initWorkspace({ global: true, slug: "box" });
    const context = await browser.newContext(options);
    const ui = startUiServer({ port: 0, hub: false, db: dbPath, discoverPullRequests: false });
    try {
      await once(ui.server, "listening");
      const claim = (actor: string, path: string) =>
        store.checkoutIssue(store.createIssue({ title: actor + " work", paths: [path] }).id, actor);
      claim("alex", "src/warning.ts");
      claim("bea", "src/warning.ts");
      const worker = claim("cam", "src/held.ts");
      const next = store.createIssue({ title: "Awaiting pickup", paths: ["src/held.ts"] });
      store.queue().enqueue(next.id);
      store.setSetting("queue.overlapPolicy", "hold");
      const decisions = () => store.listEvents(0, 100).filter(event => event.kind.startsWith("overlap_")).map(event => event.kind);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      const errors: string[] = [];
      const writes: string[] = [];
      page.on("pageerror", error => errors.push(String(error)));
      page.on("request", request => {
        const path = new URL(request.url()).pathname;
        if (request.method() === "POST" && (path === "/api/attention/dismiss" || path === "/api/overlaps/decide")) {
          writes.push(path);
          if (path === "/api/overlaps/decide" && !request.postDataJSON().inboxVersion) errors.push("Missing overlap revision");
        }
      });
      const port = (ui.server.address() as AddressInfo).port;
      await page.goto(`http://127.0.0.1:${port}/?view=inbox&token=${ui.token}`, { waitUntil: "networkidle" });
      const tab = (name: string) => page.locator(`[data-attention-filter="${name}"]`);
      const row = page.locator('[data-attention-kind="overlap"]');
      const button = (name: string) => row.getByRole("button", { name, exact: true });
      const expand = () => row.locator("[data-attention-action]").click();
      await tab("updates").click();
      await expand();
      expect(await row.innerText()).toContain("src/warning.ts");
      expect(await row.locator("[data-attention-dismiss]").count()).toBe(0);
      await row.locator("[data-attention-clear]").click();
      await row.waitFor({ state: "detached" });
      await page.locator('[data-update-filter="cleared"]').click();
      await row.locator("[data-attention-unread]").click();
      await row.waitFor({ state: "detached" });

      await tab("needs").click();
      await expand();
      expect(await row.innerText()).toContain("Pickup held");
      expect(await button("Defer " + worker.identifier).count()).toBe(0);
      await button("Defer " + next.identifier).click();
      await button("Cancel").click();
      await button("Defer " + next.identifier).click();
      expect(writes).toEqual([]);
      expect(decisions()).toEqual([]);
      await button("Confirm deferral").click();
      await row.waitFor({ state: "detached" });
      expect(decisions()).toEqual(["overlap_deferred"]);
      expect(store.queue().effectiveQueue().next).toBeFalsy();

      await tab("waiting").click();
      await expand();
      expect(await row.innerText()).toContain("Pickup deferred");
      await button("Proceed anyway").click();
      await button("Cancel").click();
      await button("Proceed anyway").click();
      expect(await row.getByRole("group", { name: "Confirm overlap decision" }).innerText()).toContain("src/held.ts");
      expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(writes).toEqual(["/api/overlaps/decide"]);
      await button("Confirm proceed").click();
      await row.waitFor({ state: "detached" });
      expect(decisions()).toEqual(["overlap_deferred", "overlap_proceeded"]);
      expect(store.queue().effectiveQueue().next?.identifier).toBe(next.identifier);
      await tab("updates").click();
      await page.locator('[data-update-filter="unread"]').click();
      await row.waitFor();
      expect(await row.innerText()).toContain("src/warning.ts");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      ui.close();
      store.db.close();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
});
