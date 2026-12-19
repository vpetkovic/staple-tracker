import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { Hub } from "../src/core/hub.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import { editSource } from "../src/core/sources.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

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
  const get = async (path: string) => {
    const response = await fetch(origin + "/api/" + path, { headers: { "x-staple-token": ui.token } });
    expect(response.status).toBe(200);
    return response.json();
  };
  const close = () => {
    ui.close();
    app.db.close();
    sdk.db.close();
    delete process.env.STAPLE_HOME;
    rmSync(home, { recursive: true, force: true });
  };
  return { app, sdk, goal, simple, consumer, other, producer, child, advisory, get, close,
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
    expect(detail.members).toMatchObject([{ issueId: consumer.id }]);
    expect(detail.coordination).toEqual(row.coordination);
    expect((await get("issue?ws=app&ref=" + goal.id)).milestonePlan.coordination).toEqual(row.coordination);
    if (hub) expect(await get("milestones")).toContainEqual(expect.objectContaining({ workspace: "app", coordination: row.coordination }));
    expect(list.find((item: { milestone: { id: string } }) => item.milestone.id === simple.id)).toEqual(
      app.milestones().list().find(item => item.milestone.id === simple.id));
    expect(await get("milestone?ws=app&ref=" + simple.id)).toEqual(app.milestones().get(simple.id));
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
      { from: producer.identifier, to: consumer.identifier, cross: true, kind: "contract" },
      { from: advisory.identifier, to: consumer.identifier, cross: true, kind: "affects" },
    ]));
    expect(graph.checkpoints).toMatchObject([{ position: 1, text: "Works offline", status: "unmet" }, { position: 2 }]);
    expect(graph.checkpointEdges).toMatchObject([{ from: producer.identifier, checkpoint: 1, kind: "verified" }]);
    const ticket = await get("graph?ws=app&root=" + consumer.identifier);
    expect(ticket.edges).toContainEqual({ from: producer.identifier, to: consumer.identifier, cross: true, kind: "contract" });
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

it.skipIf(Boolean(browserSkipReason("ui-milestone-coordination")))("opens live streams, Used by, reference work and a map checkpoint", async () => {
  const { url, close, producer, other } = await setup();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    page.setDefaultTimeout(5000);
    await page.goto(url);
    const tab = (name: string) => page.locator('[data-record-tabs] [role="tab"]', { hasText: name }).click();
    await page.locator("[data-milestone-stream]").getByText("Build SDK", { exact: true }).waitFor();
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
    await page.keyboard.press("Escape");
    await tab("Readiness");
    await page.locator("[data-milestone-contracts]").getByText("Search API").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await tab("Map");
    await checkpoint.waitFor();
    await expect.poll(fits, { timeout: 5000 }).toBe(true);
  } finally { await browser.close(); close(); }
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
    const before = await get("poll");
    sdk.updateIssue(producer.id, { title: "New name" });
    expect((await get("poll")).fingerprint).not.toBe(before.fingerprint);
    expect((await get("milestone?ws=app&ref=" + goal.id)).references[0].title).toBe("New name");
  } finally { close(); }
});

it.skipIf(Boolean(browserSkipReason("ui-milestone-coordination")))("adds and removes an epic reference without changing home progress", async () => {
  const { url, close, app, simple, producer, goal } = await setup();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    page.setDefaultTimeout(5000);
    await page.goto(url.replace(goal.identifier, simple.identifier));
    await page.getByRole("button", { name: "Add work", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add work to Small" });
    await dialog.getByRole("searchbox").fill("Build SDK");
    await dialog.getByRole("checkbox", { name: /Build SDK/ }).check();
    await dialog.getByLabel("Add as its own stream").check();
    await dialog.getByLabel("Stream name").fill("Client library");
    await dialog.getByRole("button", { name: "Add 1" }).click();
    await page.locator("[data-milestone-stream]").getByText("Client library").waitFor();
    await page.locator('[data-record-tabs] [role="tab"]', { hasText: "Work" }).click();
    await page.getByRole("button", { name: "Remove reference " + producer.identifier }).click();
    await page.locator('[data-milestone-work-tab="order"]').waitFor();
    expect(app.milestones().get(simple.id).members).toHaveLength(1);
    expect(app.milestones().get(simple.id).references).toBeUndefined();
  } finally { await browser.close(); close(); }
}, 30_000);

it("keeps the same agreement and blocker verdicts as ticket detail for claimed and missing producers", async () => {
  const { get, app, sdk, consumer, producer, child, goal, close } = await setup();
  try {
    const page = async () => (await get("milestone?ws=app&ref=" + goal.id)).coordination;
    expect((await page()).tickets[0]).toMatchObject({ waitsOn: [child.identifier], needsAgreement: false });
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
