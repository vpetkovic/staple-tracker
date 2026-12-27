/// <reference lib="dom" />
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { explainBlockers } from "../src/core/explain-blockers.js";
import { Hub } from "../src/core/hub.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { runCli, startMcpClient } from "./fixtures/contract-support.js";
import { selectDetailTab } from "./fixtures/detail-tabs.js";
import { hidePlanning, NOT_SET_UP } from "./fixtures/planning-hidden.js";

let home: string;
let store: WorkspaceStore;
const ws = "shop";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-explain-"));
  process.env.STAPLE_HOME = home;
  store = initWorkspace({ global: true, slug: ws }).store;
});
afterEach(() => {
  store.db.close();
  delete process.env.STAPLE_HOME;
  rmSync(home, { recursive: true, force: true });
});

function ticket(title: string, ...blockedBy: string[]) {
  return store.createIssue({ title, blockedBy }).identifier;
}

function explain(ref: string) {
  const result = runCli(["explain", ref, "--ws", ws, "--json"], { STAPLE_HOME: home });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

function checkout() {
  const root = ticket("Validate tax rates");
  store.checkoutIssue(root, "rowan");
  const totals = ticket("Compute totals", root);
  const review = ticket("Review checkout", totals);
  const copy = store.createIssue({ title: "Approve receipt", assignee: "sage" }).identifier;
  const target = ticket("Launch checkout", review, copy);
  return { target, review, totals, root, copy };
}

it("shows every hop, status and owner in text and returns the same paths over CLI, MCP and HTTP", async () => {
  const { target, review, totals, root, copy } = checkout();
  const answer = explain(target);
  expect(answer).toEqual({ identifier: target, truncated: false, chains: [
    { path: [target, copy], end: "root", title: "Approve receipt", status: "todo", owner: "sage", workspace: ws },
    { path: [target, review, totals, root], end: "root", title: "Validate tax rates", status: "in_progress", owner: "rowan", workspace: ws },
  ] });
  const text = runCli(["explain", target, "--ws", ws], { STAPLE_HOME: home }).stdout;
  expect(text).toContain([target, review, totals, root].join(" <- ") + " (in progress, @rowan)");
  const mcp = await startMcpClient({ home, cwd: home });
  const ui = startUiServer({ port: 0, hub: true });
  try {
    await once(ui.server, "listening");
    const tool = await mcp.call("explain_blockers", { ref: target, ws });
    expect(tool.structuredContent).toEqual(answer);
    const url = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
    const res = await fetch(url + "/api/explain?ws=" + ws + "&ref=" + target, { headers: { "x-staple-token": ui.token } });
    expect(await res.json()).toEqual(answer);
  } finally {
    ui.close();
    await mcp.close();
  }
}, 30000);

it("keeps both paths through a diamond and stops at configured terminal statuses", () => {
  const root = ticket("Check rates");
  const left = ticket("Check total", root);
  const right = ticket("Check receipt", root);
  const target = ticket("Release", left, right);
  expect(explain(target).chains).toMatchObject([
    { path: [target, left, root], owner: null }, { path: [target, right, root], owner: null },
  ]);
  store.addStatus({ id: "shipped", category: "done" });
  store.updateIssue(left, { status: "shipped" }, "sage");
  store.updateIssue(right, { status: "cancelled" }, "sage");
  for (const ref of [target, root, left]) expect(explain(ref)).toEqual({ identifier: ref, chains: [], truncated: false });
});

it("names the person who can unblock work and marks a foreign edge without following it", () => {
  const { store: external, dbPath } = initWorkspace({ global: true, slug: "shipping" });
  const foreign = external.createIssue({ title: "Set rates", blockedBy: [external.createIssue({ title: "Internal quote" }).id] });
  external.db.close();
  const local = ticket("Read rates");
  const hub = Hub.open();
  try { hub.addCrossLink(foreign.identifier, local); } finally { hub.close(); }
  const held = store.createIssue({ title: "Sign off", status: "blocked", unblockOwner: "legal", unblockAction: "Approve terms" });
  const target = ticket("Ship", held.id, local);
  expect(explain(target).chains).toMatchObject([
    { path: [target, local, foreign.identifier], end: "external", workspace: "shipping", owner: null },
    { path: [target, held.identifier], end: "root", owner: "legal", status: "blocked" },
  ]);
  const heldForReview = ticket("Review order");
  store.updateIssue(heldForReview, { pickupHold: { owner: "sales", action: "Confirm terms" } });
  expect(explain(ticket("Submit order", heldForReview)).chains[0]).toMatchObject({ end: "root", owner: "sales" });
  rmSync(dbPath);
  expect(explain(target).chains[0]).toMatchObject({
    path: [target, local, foreign.identifier], end: "unavailable", workspace: "shipping", title: null, status: null,
  });
});

it("marks a cycle without losing a live sibling and bounds repeated branching", () => {
  const a = ticket("First"), b = ticket("Second", a);
  store.db.prepare("INSERT INTO relations (blocked_id, blocker_id, type, created_at) VALUES (?, ?, 'blocks', ?)")
    .run(store.getIssue(a).id, store.getIssue(b).id, new Date().toISOString());
  const root = ticket("Check copy");
  const target = ticket("Release", b, root);
  expect(explain(target).chains).toMatchObject([
    { path: [target, root], end: "root" }, { path: [target, b, a, b], end: "cycle" },
  ]);
  let layer = [root];
  for (let i = 0; i < 16; i++) layer = [ticket("Left " + i, ...layer), ticket("Right " + i, ...layer)];
  const result = explain(ticket("Publish", ...layer));
  expect(result.truncated).toBe(true);
  expect(result.chains).toMatchObject([{ end: "limit", owner: null }]);
});

it.skipIf(Boolean(browserSkipReason("explain-blockers")))("opens the upstream owner’s ticket from Connections", async () => {
  const { target, root, totals } = checkout();
  const browser = await chromium.launch();
  const ui = startUiServer({ port: 0, hub: true });
  try {
    await once(ui.server, "listening");
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(5000);
    await page.goto("http://127.0.0.1:" + (ui.server.address() as AddressInfo).port + "/?ws=" + ws + "&issue=" + target + "&token=" + ui.token);
    await selectDetailTab(page, "relations");
    const chain = page.getByRole("region", { name: "Blocker chains" }).getByRole("button").filter({ hasText: root });
    expect(await chain.innerText()).toContain(totals);
    expect(await chain.innerText()).toContain("@rowan");
    await chain.click();
    await page.waitForURL(url => url.searchParams.get("issue") === root);
  } finally {
    ui.close();
    await browser.close();
  }
}, 30000);

it("follows inherited approval through release and recall", () => {
  const epic = store.createIssue({ title: "Review rates", kind: "epic" });
  const group = store.createChild(epic.id, { title: "Changes" });
  const child = store.createChild(group.id, { title: "Check rates" });
  const target = ticket("Launch", child.id);
  store.gateIssue(epic.id, { owner: "reviewer" });
  const owner = () => explainBlockers(store, target).chains[0]!.owner;
  expect(owner()).toBe("reviewer");
  store.approveGate(epic.id, { children: [group.id] });
  expect(owner()).toBeNull();
  store.recallGate(epic.id, [child.id], "reviewer");
  expect(owner()).toBe("reviewer");
});

it("refuses to explain a hidden idea when a sync has not delivered the planning kinds", () => {
  const idea = store.plan().capture({ title: "Gift wrapping" }, "sam");
  hidePlanning(store);
  expect(() => store.context(idea.id)).toThrow(NOT_SET_UP);
  expect(() => explainBlockers(store, idea.id)).toThrow(NOT_SET_UP);
});
