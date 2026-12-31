import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Browser } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { Hub } from "../src/core/hub.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import { editSource } from "../src/core/sources.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const skipBrowser = Boolean(browserSkipReason("ui-milestone-coordination"));
const browserTest = it.skipIf(skipBrowser);
let sharedBrowser: Browser | undefined;

beforeAll(async () => {
  if (!skipBrowser) sharedBrowser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await sharedBrowser?.close();
});

async function setup(hub = true) {
  const home = process.env.STAPLE_HOME = mkdtempSync(join(tmpdir(), "milestone-lenses-"));
  updateConfig(home, { labs: { unifiedWorkflow: true } });
  const app = initWorkspace({ global: true, slug: "app" }).store;
  const sdk = initWorkspace({ global: true, slug: "sdk" }).store;
  for (const store of [app, sdk]) store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const goal = app.createIssue({ title: "Launch", kind: "milestone", acceptanceCriteria: ["Works offline", "Signed off"] });
  const simple = app.createIssue({ title: "Small", kind: "milestone" });
  const plain = app.createIssue({ title: "Update help" });
  const consumer = app.createIssue({ title: "Ship mobile search" });
  const other = app.createIssue({ title: "Publish example" });
  const producer = sdk.createIssue({ title: "Build SDK", kind: "epic" });
  const child = sdk.createIssue({ title: "Export types", parent: producer.id });
  const advisory = sdk.createIssue({ title: "Refresh documentation" });
  const ms = app.milestones();
  ms.addMember(simple.id, plain.id, {}, "sam");
  ms.addMember(goal.id, consumer.id, {}, "sam");
  ms.addMember(goal.id, producer.identifier, {}, "sam");
  ms.editStream(goal.id, { action: "add", name: "Library", epic: producer.identifier }, "sam");
  ms.editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: producer.identifier }, "sam");
  for (const issue of [consumer, other]) app.relation("set", { type: "contract", producer: producer.identifier, consumer: issue.id });
  app.relation("set", { type: "blocks", producer: child.identifier, consumer: consumer.id });
  app.relation("set", { type: "may-affect", producer: advisory.identifier, consumer: consumer.id });
  editSource(sdk, producer.id, { action: "agree", definition: { name: "Search API", kind: "manual" } }, "sam");
  const ui = startUiServer({ port: 0, hub, ws: hub ? undefined : "app" });
  await once(ui.server, "listening");
  const origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
  const read = (path: string) => fetch(origin + "/api/" + path, { headers: { "x-staple-token": ui.token } });
  const get = async (path: string) => {
    const response = await read(path);
    expect(response.status).toBe(200);
    return response.json();
  };
  const add = async (body: object) => fetch(origin + "/api/milestone/add", {
    method: "POST", headers: { "content-type": "application/json", "x-staple-token": ui.token },
    body: JSON.stringify({ ws: "app", actor: "sam", ...body }),
  });
  const close = () => {
    ui.close();
    app.db.close();
    sdk.db.close();
    delete process.env.STAPLE_HOME;
    rmSync(home, { recursive: true, force: true });
  };
  return { app, sdk, goal, simple, consumer, other, producer, child, advisory, get, read, add, close,
    url: origin + "/?ws=app&issue=" + goal.identifier + "&page=full&tab=overview&token=" + ui.token };
}

it.each([true, false])("shares disclosure across list and detail without changing ownership (hub %s)", async hub => {
  const { get, goal, producer, consumer, other, simple, app, close } = await setup(hub);
  try {
    const list = await get("milestones?ws=app");
    const row = list.find((item: { milestone: { id: string } }) => item.milestone.id === goal.id);
    expect(row).toMatchObject({ memberCount: 1, references: [{ issueId: producer.id }], coordination: {
      shows: { streams: true, readiness: true, workspacesLine: true, sources: true, checkpointsColumn: true, behind: false },
      workspaces: ["app", "sdk"],
      sources: [{ name: "Search API", usedBy: 2, agreement: "agreed", producer: { ref: producer.identifier } }],
      checkpointEdges: [{ from: producer.identifier, checkpoint: 1 }],
    } });
    expect(row.coordination.streams.map((s: { name: string }) => s.name)).toContain("Library");
    expect(row.coordination.sources[0].consumers).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: consumer.identifier, outside: false }),
      expect.objectContaining({ ref: other.identifier, outside: true }),
    ]));
    const detail = await get("milestone?ws=app&ref=" + goal.id);
    expect(detail.members).toMatchObject([{ issueId: consumer.id, origin: "manual" }]);
    expect(detail.coordination).toEqual(row.coordination);
    expect((await get("issue?ws=app&ref=" + goal.id)).milestonePlan.coordination).toEqual(row.coordination);
    if (hub) expect(await get("milestones")).toContainEqual(expect.objectContaining({ workspace: "app", coordination: row.coordination }));
    expect(list.find((item: { milestone: { id: string } }) => item.milestone.id === simple.id)).toEqual(
      app.milestones().list({ horizons: "unified" }).find(item => item.milestone.id === simple.id));
    expect(await get("milestone?ws=app&ref=" + simple.id)).toEqual(app.milestones({ memberOrigins: true }).get(simple.id));
  } finally { close(); }
});

it.each([true, false])("draws a foreign stream, its descendants, one-hop typed edges and checkpoint pills (hub %s)", async hub => {
  const { get, goal, producer, consumer, other, child, advisory, close } = await setup(hub);
  try {
    const graph = await get("graph?ws=app&root=" + goal.identifier);
    const nodes = new Map<string, { outside?: boolean }>(graph.nodes.map((n: { id: string }) => [n.id, n]));
    expect(nodes.get(producer.identifier)).toMatchObject({ workspace: "sdk", usedBy: 2 });
    expect(nodes.get(child.identifier)).toMatchObject({ parent: producer.identifier });
    expect(nodes.get(child.identifier)?.outside).toBeUndefined();
    expect(nodes.get(other.identifier)?.outside).toBe(true);
    expect(nodes.get(advisory.identifier)?.outside).toBe(true);
    expect(graph.edges).toEqual(expect.arrayContaining([
      { from: child.identifier, to: consumer.identifier, cross: true, kind: "blocks" },
      // A contract or may-affect line carries where its pin stands (STA-797). Nothing is pinned yet.
      { from: producer.identifier, to: consumer.identifier, cross: true, kind: "contract",
        revisionAt: null, sourceRevision: null, state: "current", pill: "no revision yet" },
      { from: advisory.identifier, to: consumer.identifier, cross: true, kind: "affects",
        revisionAt: null, sourceRevision: null, state: "current", pill: "no revision yet" },
    ]));
    expect(graph.checkpoints).toMatchObject([{ position: 1, text: "Works offline", status: "unmet" }, { position: 2 }]);
    expect(graph.checkpointEdges).toMatchObject([{ from: producer.identifier, checkpoint: 1, kind: "verified" }]);
    const ticket = await get("graph?ws=app&root=" + consumer.identifier);
    expect(ticket.edges).toContainEqual(expect.objectContaining({ from: producer.identifier, to: consumer.identifier, cross: true, kind: "contract", state: "current" }));
    expect(ticket.nodes.map((n: { id: string }) => n.id)).not.toContain(other.identifier);
    expect(ticket.edges).not.toContainEqual(expect.objectContaining({ to: other.identifier }));
  } finally { close(); }
});

it("follows producer identity on number reuse, drops changed checkpoint edges and keeps missing references explicit", async () => {
  const { get, app, sdk, producer, goal, close } = await setup();
  try {
    moveIdentifier(sdk.db, producer.id, "SDK-91");
    moveIdentifier(sdk.db, sdk.createIssue({ title: "Wrong ticket" }).id, producer.identifier);
    const graph = await get("graph?ws=app&root=" + goal.id);
    expect(graph.checkpointEdges).toMatchObject([{ from: "SDK-91" }]);
    expect(JSON.stringify(graph)).not.toContain("Wrong ticket");
    app.updateIssue(goal.id, { acceptanceCriteria: ["Changed"] });
    expect((await get("graph?ws=app&root=" + goal.id)).checkpoints).toBeUndefined();
    const hub = Hub.open();
    try { hub.unregister("sdk"); } finally { hub.close(); }
    const view = await get("milestone?ws=app&ref=" + goal.id);
    expect(view.references).toMatchObject([{ unavailable: "Not on this computer" }]);
    expect(view.coordination.shows.checkpointsColumn).toBe(false);
    expect(JSON.stringify(view.coordination)).not.toContain("Wrong ticket");
  } finally { close(); }
});

browserTest("opens live streams, Used by, reference work and a map checkpoint", async () => {
  const { url, close, producer, other } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 920 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url);
    const tab = (name: string) => page.locator('[data-record-tabs] [role="tab"]', { hasText: name }).click();
    await page.locator("[data-milestone-stream]").getByText("Build SDK", { exact: true }).waitFor();
    const library = page.locator("[data-milestone-stream]").filter({ hasText: "Build SDK" });
    expect(await library.innerText()).toContain("Nothing next");
    await page.getByRole("button", { name: "Used by 2", exact: true }).first().click();
    await page.locator("[data-used-by-popover]").getByText(other.identifier, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await tab("Work");
    await page.locator('[data-milestone-reference="' + producer.identifier + '"]').waitFor();
    await tab("Map");
    await page.locator('[data-graph-lane="Library"]').waitFor();
    const checkpoint = page.locator('[data-graph-checkpoint="1"]');
    await checkpoint.waitFor();
    const fits = () => checkpoint.evaluate(node => {
      const canvas = node.closest(".react-flow")!.getBoundingClientRect();
      return [...node.closest(".react-flow")!.querySelectorAll(".react-flow__node")].every(item => {
        const bounds = item.getBoundingClientRect();
        return bounds.left >= canvas.left - 1 && bounds.right <= canvas.right + 1 &&
          bounds.top >= canvas.top - 1 && bounds.bottom <= canvas.bottom + 1;
      });
    });
    await expect.poll(fits, { timeout: 5000 }).toBe(true);
    expect(await page.locator(".react-flow__edge.verified").count()).toBe(1);
    await page.locator(".react-flow").getByRole("button", { name: "Used by 2" }).click();
    await page.locator("[data-used-by-popover]").waitFor();
    await page.keyboard.press("Escape");
    await checkpoint.click();
    await page.locator("[data-checkpoint-popover]").getByText("Works offline", { exact: true }).waitFor();
    expect(await page.locator("[data-checkpoint-popover] p").first().innerText()).toBe("Waits on " + producer.identifier);
    await page.keyboard.press("Escape");
    await tab("Readiness");
    await page.locator("[data-milestone-contracts]").getByText("Search API").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await tab("Map");
    await checkpoint.waitFor();
    await page.locator("[data-graph-fit]").click();
    await expect.poll(fits, { timeout: 5000 }).toBe(true);
  } finally { await context.close(); close(); }
}, 30_000);

it("checks the batch revision and every picked identity before committing references and streams", async () => {
  const { app, sdk, simple, other, producer, close } = await setup();
  try {
    const ms = app.milestones();
    const rev = ms.get(simple.id).revision;
    const prior = sdk.getIssue(producer.id);
    const picks = [{ ref: other.identifier, issueId: other.id }, { ref: producer.identifier, issueId: producer.id, stream: "Library" }];
    expect(() => ms.addReferences(simple.id, picks, rev + 1, "sam")).toThrow(/revision/);
    expect(() => ms.addReferences(simple.id, [picks[0], { ref: producer.identifier, issueId: other.id }], rev, "sam")).toThrow(/changed/);
    expect(ms.get(simple.id).references).toBeUndefined();
    expect(ms.get(simple.id).revision).toBe(rev);
    const updated = ms.addReferences(simple.id, picks, rev, "sam");
    expect(updated.references).toHaveLength(2);
    expect(updated.members).toHaveLength(1);
    expect(updated.streams).toContainEqual(expect.objectContaining({ name: "Library", members: [producer.identifier] }));
    expect(sdk.getIssue(producer.id)).toEqual(prior);
    app.setSetting("labs.coordination", false, "sam", { via: "settings" });
    expect(() => ms.addReferences(simple.id, picks, updated.revision, "sam")).toThrow(/coordination/i);
  } finally { close(); }
});

it("refreshes standalone references even when no start gate points at their workspace", async () => {
  const { get, app, sdk, goal, producer, child, consumer, other, advisory, close } = await setup(false);
  try {
    for (const item of [consumer, other]) app.relation("remove", { type: "contract", producer: producer.identifier, consumer: item.id });
    app.relation("remove", { type: "blocks", producer: child.identifier, consumer: consumer.id });
    app.relation("remove", { type: "may-affect", producer: advisory.identifier, consumer: consumer.id });
    app.milestones().editCheckpoint(goal.id, { action: "rm", checkpoint: 1, ticket: producer.identifier }, "sam");
    const before = await get("poll");
    sdk.updateIssue(producer.id, { title: "New name" });
    expect((await get("poll")).fingerprint).not.toBe(before.fingerprint);
    expect((await get("milestone?ws=app&ref=" + goal.id)).references[0].title).toBe("New name");
    app.milestones().removeMember(goal.id, producer.id, { reference: true }, "sam");
    app.milestones().editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: producer.identifier }, "sam");
    const checkpointOnly = await get("poll");
    sdk.updateIssue(producer.id, { title: "Checkpoint only" });
    expect((await get("poll")).fingerprint).not.toBe(checkpointOnly.fingerprint);
  } finally { close(); }
});

browserTest("adds and removes an epic reference without changing home progress", async () => {
  const { url, close, app, simple, producer, goal } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1280, height: 840 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url.replace(goal.identifier, simple.identifier));
    await page.getByRole("button", { name: "Add work", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add work to Small" });
    expect(await dialog.locator("select").count()).toBe(0);
    const filter = dialog.getByRole("combobox", { name: "Workspace" });
    expect(await filter.evaluate(el => getComputedStyle(el).height)).toBe("36px");
    await filter.click();
    await page.getByRole("option", { name: "sdk" }).click();
    expect(await dialog.getByText("Update help").count()).toBe(0);
    await filter.click();
    await page.getByRole("option", { name: "All workspaces" }).click();
    await dialog.getByText("Update help").waitFor();
    await dialog.getByRole("textbox").fill("Build SDK");
    const pick = dialog.getByRole("checkbox", { name: /Build SDK/ });
    expect(await pick.evaluate(el => getComputedStyle(el).accentColor)).not.toBe("auto");
    await pick.check();
    await dialog.getByLabel("Add as its own stream").check();
    expect(await dialog.getByLabel("Stream name").evaluate(el => getComputedStyle(el).height)).toBe("32px");
    await dialog.getByLabel("Stream name").fill("Client library");
    await dialog.getByRole("button", { name: "Add 1" }).click();
    await page.locator("[data-milestone-stream]").getByText("Client library").waitFor();
    await page.locator('[data-record-tabs] [role="tab"]', { hasText: "Work" }).click();
    await page.getByRole("button", { name: "Remove reference " + producer.identifier }).click();
    await page.locator('[data-milestone-work-tab="order"]').waitFor();
    expect(app.milestones().get(simple.id).members).toHaveLength(1);
    expect(app.milestones().get(simple.id).references).toBeUndefined();
  } finally { await context.close(); close(); }
}, 30_000);

it("keeps the same agreement and blocker verdicts as ticket detail for claimed and missing producers", async () => {
  const { get, app, sdk, consumer, producer, child, goal, close } = await setup();
  try {
    const page = async () => (await get("milestone?ws=app&ref=" + goal.id)).coordination;
    const local = app.createIssue({ title: "Local prerequisite" });
    app.relation("set", { type: "blocks", producer: local.id, consumer: consumer.id });
    const waits = async () => (await get("issue?ws=app&ref=" + consumer.id)).coordination.waitingOn;
    expect(await waits()).toEqual(expect.arrayContaining([local.identifier, child.identifier]));
    expect((await page()).tickets[0].waitsOn.sort()).toEqual((await waits()).sort());
    app.updateIssue(local.id, { status: "cancelled" });
    expect((await page()).tickets[0]).toMatchObject({ waitsOn: await waits(), needsAgreement: false });
    expect(await waits()).toEqual([child.identifier]);
    sdk.updateIssue(child.id, { status: "done" });
    app.checkoutIssue(consumer.id, "agent");
    editSource(sdk, producer.id, { action: "revoke", reason: "API changed" }, "sam");
    expect((await page()).tickets[0]).toMatchObject({ waitsOn: [], needsAgreement: false });
    app.updateIssue(consumer.id, { status: "in_review" });
    expect((await page()).tickets[0].needsAgreement).toBe(true);
    const hub = Hub.open();
    try { hub.unregister("sdk"); } finally { hub.close(); }
    const missing = await page();
    expect(missing.tickets[0]).toMatchObject({ needsAgreement: true, waitsOn: [child.identifier] });
    expect(missing.sources).toMatchObject([{ agreement: "unavailable", producer: { ref: producer.identifier } }]);
  } finally { close(); }
});

it("discloses a local source without streams, hides coordination for the classic workflow", async () => {
  const { get, app, simple, close } = await setup();
  try {
    const member = app.milestones().get(simple.id).members[0]!;
    editSource(app, member.issueId, { action: "set", definition: { kind: "manual", name: "Help" } }, "sam");
    expect((await get("milestone?ws=app&ref=" + simple.id)).coordination).toMatchObject({
      shows: { readiness: true, streams: false, sources: true, workspacesLine: false },
      sources: [{ agreement: "pending", usedBy: 0 }],
    });
    updateConfig(process.env.STAPLE_HOME!, { labs: { unifiedWorkflow: false } });
    expect(await get("milestone?ws=app&ref=" + simple.id)).toEqual(app.milestones().get(simple.id));
    expect((await get("graph?ws=app&root=" + simple.id)).scope).toBeUndefined();
  } finally { close(); }
});

it.each([true, false])("accepts the current holder of a reused number and rejects stale picks (foreign %s)", async foreign => {
  const { app, sdk, producer, other, simple, add, close } = await setup();
  try {
    const store = foreign ? sdk : app;
    const prior = foreign ? producer : other;
    const replacement = store.createIssue({ title: "Replacement", kind: "epic" });
    moveIdentifier(store.db, prior.id, store.prefix + "-91");
    moveIdentifier(store.db, replacement.id, prior.identifier);
    const request = (issueId: string, acknowledgeRenumber = false) => add({
      milestone: simple.id, baseRevision: app.milestones().get(simple.id).revision, acknowledgeRenumber,
      picks: [{ ref: prior.identifier, issueId, stream: "Replacement stream" }],
    });
    expect(() => app.milestones().addMember(simple.id, prior.identifier, { reference: true }, "sam")).toThrow(/renumber|changed hands/);
    expect((await request(prior.id, true)).status).toBe(409);
    expect(app.milestones().get(simple.id).references).toBeUndefined();
    const response = await request(replacement.id);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({ references: [{ issueId: replacement.id, identifier: prior.identifier }] });
    expect((await request(replacement.id, true)).status).toBe(200);
  } finally { close(); }
});

it("refreshes standalone usage when only a third workspace changes and flags unreadable consumer data", async () => {
  const { get, goal, producer, close } = await setup(false);
  const web = initWorkspace({ global: true, slug: "web" });
  try {
    web.store.setSetting("labs.coordination", true, "sam", { via: "settings" });
    const peer = web.store.createIssue({ title: "Web client" });
    const usage = async () => (await get("milestone?ws=app&ref=" + goal.id)).coordination.sources[0];
    expect(await usage()).toMatchObject({ usedBy: 2, incomplete: false });
    const before = (await get("poll")).fingerprint;
    web.store.updateIssue(peer.id, { title: "Unrelated change" });
    expect((await get("poll")).fingerprint).toBe(before);
    web.store.relation("set", { type: "contract", producer: producer.identifier, consumer: peer.id });
    expect((await usage()).usedBy).toBe(3);
    const linked = (await get("poll")).fingerprint;
    expect(linked).not.toBe(before);
    expect((await get("poll")).fingerprint).toBe(linked);
    web.store.db.close();
    rmSync(web.dbPath);
    expect((await get("poll")).fingerprint).not.toBe(linked);
    expect(await usage()).toMatchObject({ usedBy: 2, incomplete: true });
  } finally {
    if (web.store.db.isOpen) web.store.db.close();
    close();
  }
});

browserTest("picks a foreign number from a standalone milestone and excludes local references from progress", async () => {
  const { app, sdk, other, simple, producer, goal, url, close } = await setup(false);
  const context = await sharedBrowser!.newContext();
  try {
    const replacement = sdk.createIssue({ title: "Build SDK again", kind: "epic" });
    moveIdentifier(sdk.db, producer.id, "SDK-91");
    moveIdentifier(sdk.db, replacement.id, producer.identifier);
    app.updateIssue(other.id, { status: "done" });
    app.milestones().addMember(simple.id, other.id, { reference: true }, "sam");
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url.replace(goal.identifier, simple.identifier));
    const overview = page.locator("[data-milestone-work-in-order]");
    await overview.getByText("Publish example").waitFor();
    expect(await overview.innerText()).toContain("0 of 1 done");
    await page.getByRole("button", { name: "Add work", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add work to Small" });
    await dialog.getByRole("textbox").fill(producer.identifier);
    await dialog.getByRole("checkbox", { name: /Build SDK again/ }).check();
    await dialog.getByRole("button", { name: "Add 1" }).click();
    await page.locator("[data-milestone-stream]").getByText(replacement.title, { exact: true }).waitFor();
    const updated = app.milestones().get(simple.id);
    expect(updated.members).toHaveLength(1);
    expect(updated.references?.map(row => row.issueId)).toEqual([other.id, replacement.id]);
  } finally { await context.close(); close(); }
}, 30_000);

it("keeps standalone lists local and limits the candidate read to a single numbered task or epic", async () => {
  const { app, sdk, producer, simple, read, get, close } = await setup(false);
  try {
    const path = "milestone-candidate?ws=app&ref=";
    expect((await get("issues")).every((row: { workspace: string }) => row.workspace === "app")).toBe(true);
    expect(await get(path + "SDK")).toBeNull();
    expect(await get(path + simple.identifier)).toBeNull();
    const { id, identifier, kind, title, status, updatedAt } = sdk.getIssue(producer.id);
    expect(await get(path + identifier.toLowerCase())).toEqual({ workspace: "sdk", issue: { id, identifier, kind, title, status, updatedAt } });
    app.setSetting("labs.coordination", false, "sam", { via: "settings" });
    expect(await (await read(path + identifier)).json()).toMatchObject({ code: "feature_off" });
  } finally { close(); }
});

it("requires explicit acknowledgement when the milestone itself changed hands", async () => {
  const { app, simple, other, add, close } = await setup(false);
  try {
    const replacement = app.createIssue({ title: "New owner", kind: "milestone" });
    moveIdentifier(app.db, simple.id, "APP-91");
    moveIdentifier(app.db, replacement.id, simple.identifier);
    const body = { milestone: simple.identifier, baseRevision: app.milestones().get(replacement.id).revision,
      picks: [{ ref: other.identifier, issueId: other.id }] };
    expect((await add(body)).status).toBe(409);
    const response = await add({ ...body, acknowledgeRenumber: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ milestone: { id: replacement.id }, references: [{ issueId: other.id }] });
    expect(app.milestones().get(simple.id).references).toBeUndefined();
  } finally { close(); }
});

it("uses one typed graph with legacy links and draws a duplicated blocker once", async () => {
  const { get, child, consumer, other, goal, close } = await setup();
  const hub = Hub.open();
  const full = vi.spyOn(Hub.prototype, "graph");
  try {
    hub.addCrossLink(child.identifier, other.identifier);
    // Simulate a legacy record that predates the cross-store duplicate check.
    hub.db.prepare(`INSERT INTO cross_links (blocker_ws, blocker_identifier, blocked_ws, blocked_identifier, type, created_at)
      VALUES ('sdk', ?, 'app', ?, 'blocks', ?)`).run(child.identifier, consumer.identifier, new Date().toISOString());
    const graph = await get("graph?ws=app&root=" + goal.id);
    const blockers = graph.edges.filter((edge: { from: string; kind: string }) => edge.from === child.identifier && edge.kind === "blocks");
    expect(blockers.map((edge: { to: string }) => edge.to).sort()).toEqual([consumer.identifier, other.identifier].sort());
    expect(full).not.toHaveBeenCalled();
  } finally { full.mockRestore(); hub.close(); close(); }
});

it.each(["done", "cancelled"])("clears agreement holds for %s work in both ticket and milestone detail", async status => {
  const { app, sdk, get, goal, consumer, producer, close } = await setup();
  try {
    app.updateIssue(consumer.id, { status });
    editSource(sdk, producer.id, { action: "revoke", reason: "Changed API" }, "sam");
    expect((await get("issue?ws=app&ref=" + consumer.id)).coordination.dependencies).toBe("Clear");
    expect((await get("milestone?ws=app&ref=" + goal.id)).coordination.tickets).toContainEqual(
      expect.objectContaining({ identifier: consumer.identifier, category: status, needsAgreement: false }));
  } finally { close(); }
});

browserTest("keeps foreign map tickets visible without leaving the standalone workspace", async () => {
  const { url, child, consumer, producer, close } = await setup(false);
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 920 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const foreign: string[] = [];
    page.on("request", request => {
      const target = new URL(request.url());
      if (target.pathname === "/api/issue" && target.searchParams.get("ws") === "sdk") foreign.push(target.pathname);
    });
    await page.goto(url);
    await page.locator('[data-record-tabs] [role="tab"]', { hasText: "Map" }).click();
    await page.locator('[data-graph-checkpoint="1"]').click();
    expect.soft(await page.locator("[data-checkpoint-popover]").getByRole("button", { name: /Build SDK/ }).isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    await page.locator("[data-graph-list-toggle]").click();
    const list = page.getByTestId("graph-list");
    expect.soft(await list.getByRole("button", { name: /Export types/ }).first().isDisabled()).toBe(true);
    expect(await list.getByRole("button", { name: /Ship mobile search/ }).first().isEnabled()).toBe(true);
    const verified = list.locator("[data-graph-verified-list]");
    expect(await verified.getByRole("button", { name: /Build SDK/ }).isDisabled()).toBe(true);
    expect(await verified.innerText()).toContain(producer.identifier);
    expect(await verified.innerText()).toContain("checkpoint 1: Works offline");
    await page.locator("[data-graph-list-toggle]").click();
    const box = (id: string) => page.locator('.react-flow [data-issue="' + id + '"]');
    await box(child.identifier).dblclick();
    await box(consumer.identifier).dblclick();
    await page.waitForURL(target => target.searchParams.get("issue") === consumer.identifier);
    expect(foreign).toEqual([]);
  } finally { await context.close(); close(); }
}, 30_000);

browserTest("shows usage for a contract producer beneath a referenced epic", async () => {
  const { app, url, other, child, close } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 920 } });
  try {
    app.relation("set", { type: "contract", producer: child.identifier, consumer: other.id });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url);
    await page.locator('[data-record-tabs] [role="tab"]', { hasText: "Map" }).click();
    await page.locator('.react-flow [data-issue="' + child.identifier + '"]').getByRole("button", { name: "Used by 1" }).click();
    const usage = page.locator("[data-used-by-popover]");
    await usage.getByText(other.identifier, { exact: true }).waitFor();
    expect(await usage.innerText()).toContain("1 outside this milestone");
    await usage.getByRole("button", { name: /Publish example/ }).click();
    await page.waitForURL(target => target.searchParams.get("issue") === other.identifier);
    await page.locator("[data-detail-overlay]").waitFor();
    expect(await page.locator('[data-record-page="milestone"]').isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await page.locator("[data-detail-overlay]").waitFor({ state: "detached" });
    await page.waitForURL(target => target.searchParams.get("tab") === "map");
  } finally { await context.close(); close(); }
}, 30_000);

browserTest("reports unknown verification for offline references in both readiness summaries", async () => {
  const { url, get, goal, close } = await setup(false);
  const context = await sharedBrowser!.newContext();
  try {
    const hub = Hub.open();
    try { hub.unregister("sdk"); } finally { hub.close(); }
    const { coordination } = await get("milestone?ws=app&ref=" + goal.id);
    const stream = coordination.streams.find((row: { workspace: string }) => !row.workspace);
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url);
    await page.locator('[data-record-tabs] [role="tab"]', { hasText: "Readiness" }).click();
    const matrix = page.locator("[data-readiness-matrix]");
    const offline = matrix.locator('[data-readiness-row="' + stream.id + '"]');
    expect(await offline.locator("td").last().innerText()).toBe("Unknown");
    expect(await matrix.locator('[data-readiness-row="all"] td').last().innerText()).toBe("Unknown");
    expect(await matrix.innerText()).not.toContain("Not verified");
  } finally { await context.close(); close(); }
}, 30_000);

browserTest("goes back inside a nested drawer and closes to the milestone Work tab", async () => {
  const { url, goal, consumer, child, close } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url.replace("tab=overview", "tab=work"));
    await page.locator(`[data-milestone-member="${consumer.identifier}"]`).click();
    const drawer = page.locator("[data-detail-overlay]");
    const connections = drawer.getByRole("tab", { name: /Connections/ });
    await connections.click();
    await drawer.getByRole("region", { name: "Waiting on" }).getByText(child.title).click();
    await drawer.getByRole("button", { name: "Back to " + consumer.identifier }).click();
    await drawer.getByRole("region", { name: "Waiting on" }).waitFor();
    expect(await connections.getAttribute("aria-selected")).toBe("true");
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await page.waitForURL(target => target.searchParams.get("issue") === goal.identifier && target.searchParams.get("tab") === "work");
    expect(await page.locator("[data-milestone-work-tab]").isVisible()).toBe(true);
  } finally { await context.close(); close(); }
});

browserTest("starts a fresh drawer visit after promoting a linked feature to its page", async () => {
  const { url, goal, consumer, producer, close } = await setup();
  const context = await sharedBrowser!.newContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url.replace(goal.identifier + "&page=full&tab=overview", consumer.identifier));
    const drawer = page.locator("[data-detail-overlay]");
    await drawer.getByRole("tab", { name: /Connections/ }).click();
    await drawer.getByRole("region", { name: "Uses", exact: true }).getByText("Search API", { exact: true }).click();
    await drawer.getByRole("button", { name: "Back to " + consumer.identifier }).waitFor();
    await drawer.locator("[data-detail-open-page]").click();
    await page.locator('[data-record-page="feature"]').waitFor();
    await drawer.waitFor({ state: "detached" });
    await page.locator("[data-record-back-to-drawer]").click();
    await drawer.locator("[data-detail-identifier]").filter({ hasText: producer.identifier }).waitFor();
    expect(await drawer.locator("[data-detail-history-back]").count()).toBe(0);
  } finally { await context.close(); close(); }
});

browserTest("returns to milestone Work on phone Back and can promote a foreign reference to its page", async () => {
  const { url, goal, consumer, producer, close } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url.replace("tab=overview", "tab=work"));
    const work = page.locator("[data-milestone-work-tab]");
    await work.locator(`[data-milestone-member="${consumer.identifier}"]`).tap();
    await page.locator("[data-detail-overlay]").waitFor();
    expect(await work.isVisible()).toBe(true);
    await page.goBack();
    await page.locator("[data-detail-overlay]").waitFor({ state: "detached" });
    expect(new URL(page.url()).searchParams.get("issue")).toBe(goal.identifier);
    expect(new URL(page.url()).searchParams.get("tab")).toBe("work");
    await work.locator("[data-milestone-reference]").getByText(producer.title).click();
    await page.locator("[data-detail-open-page]").click();
    await page.locator(`[data-record-page="feature"] [data-record-identifier="${producer.identifier}"]`).waitFor();
    await page.locator("[data-detail-overlay]").waitFor({ state: "detached" });
    expect(new URL(page.url()).searchParams.get("issue-ws")).toBe("sdk");
    expect(new URL(page.url()).searchParams.get("tab")).toBe("overview");
  } finally { await context.close(); close(); }
});

browserTest("aligns Add work across the full Work tab and keeps errors below the fields", async () => {
  const { url, other, close } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 920 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url.replace("tab=overview", "tab=work"));
    const work = page.locator("[data-milestone-work-tab]");
    const form = work.locator("[data-milestone-add]");
    const id = form.getByLabel("Identifier to add");
    const note = form.getByLabel("Note for the new member");
    const add = form.getByRole("button", { name: "Add" });
    expect((await form.boundingBox())!.width).toBe((await work.boundingBox())!.width);
    const fields = await Promise.all([id, note, add].map(field => field.boundingBox()));
    expect(new Set(fields.map(box => box!.y + box!.height / 2)).size).toBe(1);
    await id.fill("APP-99999");
    await add.click();
    expect((await form.getByRole("alert").boundingBox())!.y).toBeGreaterThan(fields[2]!.y + fields[2]!.height);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect((await note.boundingBox())!.y).toBeGreaterThan((await id.boundingBox())!.y);
    await id.fill(other.identifier);
    await note.fill("Publish before launch");
    await add.click();
    await work.locator(`[data-milestone-member="${other.identifier}"]`).waitFor();
    expect(await id.inputValue()).toBe("");
  } finally { await context.close(); close(); }
});

browserTest("keeps Relate beside List on desktop and phone and available on an empty Map", async () => {
  const { url, app, goal, close } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 920 } });
  try {
    const empty = app.createIssue({ title: "Future", kind: "milestone" });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const map = url.replace("tab=overview", "tab=map");
    await page.goto(map);
    const scope = page.locator('[data-graph-scope="milestone"]');
    const relate = scope.getByRole("button", { name: "Relate", exact: true });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      if (width === 390) {
        await scope.locator("[data-graph-controls-line]").waitFor();
        await scope.locator("[data-graph-more]").click();
        await page.locator('[data-graph-menu="more"] [data-graph-list-toggle]').waitFor();
        await page.locator('[data-graph-menu="more"]').getByRole("button", { name: "Relate", exact: true }).click();
      } else {
        const list = scope.locator("[data-graph-list-toggle]");
        await list.waitFor();
        await expect.poll(() => relate.evaluate(el => {
          const line = el.closest("[data-graph-scope]")!;
          const list = line.querySelector("[data-graph-list-toggle]")!;
          const view = line.querySelector("[data-graph-view]")!;
          return [list, view].every(control => Math.abs(control.getBoundingClientRect().top - el.getBoundingClientRect().top) <= 2);
        })).toBe(true);
        await relate.click();
      }
      await page.locator("[data-relate]").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[data-relate]").waitFor({ state: "detached" });
    }
    await page.goto(map.replace(goal.identifier, empty.identifier));
    await scope.getByText("No work yet").waitFor();
    await scope.locator("[data-graph-more]").click();
    await page.locator('[data-graph-menu="more"]').getByRole("button", { name: "Relate", exact: true }).click();
    await page.locator("[data-relate]").waitFor();
  } finally { await context.close(); close(); }
});

browserTest("sizes a short Map list to its three sections and opens the verified epic", async () => {
  const { url, app, goal, producer, close } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    app.milestones().addMember(goal.id, app.createIssue({ title: "Release notes" }).id, {}, "sam");
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url.replace("tab=overview", "tab=map"));
    const map = page.locator(".staple-map-canvas");
    const toggle = map.locator("[data-graph-list-toggle]");
    await toggle.waitFor();
    const mapHeight = (await map.boundingBox())!.height;
    expect(mapHeight).toBeGreaterThanOrEqual(558);
    expect(mapHeight).toBeLessThanOrEqual(620);
    await toggle.click();
    const list = map.getByTestId("graph-list");
    expect(await list.locator("[data-edge-row]").count()).toBe(4);
    expect(await list.getByRole("region", { name: "Not linked" }).getByRole("listitem").count()).toBe(1);
    const verified = list.locator("[data-graph-verified-list]");
    expect(await verified.count()).toBe(1);
    expect(await verified.innerText()).toContain("checkpoint 1: Works offline");
    expect(await list.evaluate(el => el.scrollHeight === el.clientHeight &&
      Math.abs(el.getBoundingClientRect().bottom - el.lastElementChild!.getBoundingClientRect().bottom) <= 1)).toBe(true);
    expect((await map.boundingBox())!.height).toBeLessThan(mapHeight);
    await verified.getByRole("button", { name: /Build SDK/ }).click();
    await page.waitForURL(target => target.searchParams.get("issue") === producer.identifier);
    await page.locator("[data-detail-identifier]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("[data-detail-overlay]").waitFor({ state: "detached" });
    await toggle.click();
    await map.getByTestId("graph-canvas").waitFor();
    expect((await map.boundingBox())!.height).toBeCloseTo(mapHeight, 0);
  } finally { await context.close(); close(); }
});

browserTest("scrolls a long Map list with the record but keeps Tasks Graph scrolling internally", async () => {
  const { url, app, consumer, close } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const blockers = Array.from({ length: 41 }, (_, i) => app.createIssue({ title: "Check " + i }).id);
    app.setBlockedBy(consumer.id, blockers, "sam");
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url.replace("tab=overview", "tab=map"));
    const list = page.getByTestId("graph-list");
    const toggle = page.locator("[data-graph-list-toggle]");
    await toggle.click();
    expect(await list.locator("[data-edge-row]").count()).toBeGreaterThanOrEqual(41);
    expect(await list.evaluate(el => el.scrollHeight === el.clientHeight && el.clientHeight > innerHeight)).toBe(true);
    await list.locator("[data-edge-row]").last().scrollIntoViewIfNeeded();
    expect(await page.locator("[data-record-scroll]").evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    const graph = new URL(url);
    for (const param of ["issue", "page", "tab"]) graph.searchParams.delete(param);
    graph.searchParams.set("view", "tasks");
    graph.searchParams.set("lens", "graph");
    await page.goto(graph.href);
    await toggle.click();
    expect(await list.evaluate(el => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === "auto")).toBe(true);
  } finally { await context.close(); close(); }
});

browserTest("fits streams and Sources to the available Overview width with or without Details", async () => {
  const { url, app, sdk, goal, producer, consumer, close } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  try {
    sdk.updateIssue(producer.id, { title: "Build SDK and publish typed clients with a second line of release instructions for mobile developers" });
    // Measure settled columns, without the navigation rail's width transition.
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const overview = page.locator("[data-milestone-overview]");
    const streams = overview.locator("[data-milestone-streams]");
    const cards = streams.locator("[data-milestone-stream]");
    const checks = overview.locator("[data-milestone-checkpoints]");
    const sources = overview.locator("[data-milestone-sources]");
    const toggle = page.locator("[data-record-details-toggle]");
    for (const count of [2, 3, 4, 5]) {
      if (count > 2) {
        const epic = sdk.createIssue({ title: "Deliver module " + count, kind: "epic" });
        app.milestones().addMember(goal.id, epic.identifier, {}, "sam");
        app.milestones().editStream(goal.id, { action: "add", name: epic.title, epic: epic.identifier }, "sam");
        app.relation("set", { type: "contract", producer: epic.identifier, consumer: consumer.id });
      }
      await page.goto(url);
      await overview.waitFor();
      expect(await cards.count()).toBe(count);
      // With the rail collapsed, even the panel beside Details has room for both columns.
      for (const [rail, details] of [["full", false], ["narrow", false], ["narrow", true], ["full", true]] as const) {
        if (await page.locator("[data-nav-rail]").getAttribute("data-rail-mode") !== rail) {
          await page.keyboard.press("[");
          await page.locator(`[data-rail-mode="${rail}"]`).waitFor();
        }
        if (await page.locator("[data-record-details]").isVisible() !== details) await toggle.click();
        const bounds = (await streams.boundingBox())!;
        expect(await cards.first().evaluate(el => el.parentElement!.scrollWidth <= el.parentElement!.clientWidth)).toBe(true);
        const right = await cards.evaluateAll(els => Math.max(...els.map(el => el.getBoundingClientRect().right)));
        expect(right).toBeCloseTo(bounds.x + bounds.width, 0);
        expect((await sources.boundingBox())!.width).toBe((await overview.boundingBox())!.width);
        const checkpoint = (await checks.boundingBox())!;
        if ((await overview.boundingBox())!.width >= 896) expect(checkpoint.y).toBe(bounds.y);
        else expect(checkpoint.y).toBeGreaterThanOrEqual(bounds.y + bounds.height);
        if (count === 2) {
          const cues = await streams.locator("[data-stream-cue]").evaluateAll(els => els.map(el =>
            el.closest("li")!.getBoundingClientRect().right - el.getBoundingClientRect().right));
          expect(cues).toEqual([12, 12]);
          const pill = streams.getByRole("button", { name: "Used by 2" });
          expect(await pill.evaluate(el => {
            const rect = el.getBoundingClientRect();
            const row = el.closest("li")!;
            const title = row.querySelector("button")!.lastElementChild!;
            const box = title.getBoundingClientRect();
            return row.getBoundingClientRect().right - rect.right === 12 && Math.abs(box.bottom - rect.bottom) < 1 &&
              box.height > parseFloat(getComputedStyle(title).lineHeight) && box.right - parseFloat(getComputedStyle(title).paddingRight) < rect.left;
          })).toBe(true);
        } else {
          const columns = await sources.locator("li").evaluateAll(rows => rows.map(row =>
            Array.from(row.children, (cell, index) => cell.getBoundingClientRect()[index === 3 ? "right" : "left"])));
          expect(columns).toHaveLength(count - 1);
          for (const cells of columns) expect(cells).toEqual(columns[0]);
          expect(await sources.getByText("Not agreed yet").first().evaluate(el => getComputedStyle(el).fontFamily)).not.toMatch(/mono/i);
        }
      }
    }
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.locator('[data-rail-mode="full"]').waitFor();
    await page.locator("[data-record-details]").waitFor();
    const stack = (await streams.boundingBox())!;
    expect((await checks.boundingBox())!.y).toBeGreaterThan(stack.y + stack.height);
    expect(await overview.evaluate(el => el.scrollWidth === el.clientWidth)).toBe(true);
    expect(await page.locator("[data-record-scroll]").evaluate(el => el.scrollWidth === el.clientWidth)).toBe(true);
  } finally { await context.close(); close(); }
}, 30_000);

browserTest("keeps compact controls reachable and opens full-height coordination sheets on touch", async () => {
  const { url, close } = await setup();
  const context = await sharedBrowser!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(url);
    const used = page.locator("[data-milestone-streams]").getByRole("button", { name: "Used by 2" });
    const add = page.getByRole("button", { name: "Add work", exact: true });
    const reach = (el: Element) => [Math.round(el.getBoundingClientRect().height), parseFloat(getComputedStyle(el, "::before").height)];
    expect(await used.evaluate(reach)).toEqual([16, 44]);
    expect(await add.evaluate(reach)).toEqual([28, 44]);
    await used.tap();
    const popover = page.locator("[data-used-by-popover]");
    const item = popover.getByRole("button").first();
    expect(await item.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.marginLeft, style.paddingLeft, parseFloat(style.borderRadius) > 0];
    })).toEqual(["-4px", "4px", true]);
    await page.keyboard.press("Escape");
    await add.tap();
    const sheet = page.getByRole("dialog");
    const checkSheet = async () => {
      await expect.poll(() => sheet.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return [Math.round(rect.top), Math.round(rect.height), el.scrollWidth <= el.clientWidth];
      })).toEqual([0, 844, true]);
      for (const field of [sheet.getByRole("textbox"), sheet.getByRole("combobox")]) {
        expect(await field.evaluate(el => getComputedStyle(el).fontSize)).toBe("16px");
      }
    };
    await checkSheet();
    await sheet.getByRole("button", { name: "Cancel" }).tap();
    await page.locator('[data-record-tabs] [role="tab"]', { hasText: "Map" }).tap();
    const lanes = page.locator("[data-map-lanes]");
    const none = lanes.getByRole("button", { name: "None" });
    expect(await none.evaluate(reach)).toEqual([24, 44]);
    await none.tap();
    expect(await none.getAttribute("aria-pressed")).toBe("true");
    // In Map › List on a phone, wrapped two-end rows must not steal taps from the first endpoint,
    // while single-end Verified-with rows keep an inline 20px button with a 44px touch reach.
    await page.locator("[data-graph-more]").tap();
    await page.locator('[data-graph-menu="more"] [data-graph-list-toggle]').tap();
    const list = page.getByTestId("graph-list");
    const firstRow = list.locator("[data-edge-row]").first();
    const firstEnd = firstRow.getByRole("button").first();
    const firstId = (await firstEnd.locator("span").first().innerText()).trim();
    const endBox = (await firstEnd.boundingBox())!;
    expect(endBox.height).toBeGreaterThanOrEqual(44);
    const verifiedEnd = list.locator("[data-graph-verified-list] button").first();
    const [verifiedDrawn, verifiedReach] = await verifiedEnd.evaluate(reach);
    expect(verifiedDrawn).toBeLessThanOrEqual(24);
    expect(verifiedReach).toBeGreaterThanOrEqual(44);
    await page.touchscreen.tap(endBox.x + endBox.width / 2, endBox.y + endBox.height - 4);
    await page.locator("[data-detail-overlay]").waitFor();
    await expect.poll(() => new URL(page.url()).searchParams.get("issue")).toBe(firstId);
    await page.locator("[data-detail-back]").tap();
    await page.locator("[data-detail-overlay]").waitFor({ state: "detached" });
    await page.locator("[data-graph-more]").tap();
    await page.locator('[data-graph-menu="more"]').getByRole("button", { name: "Relate" }).tap();
    await checkSheet();
  } finally { await context.close(); close(); }
});
