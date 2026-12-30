/**
 * What a ticket's row says of its flow (`core/flow-rows.ts`): which rows wear a cue under each choice of
 * the setting, what it says of a stage, a round and a version, and what it costs the list.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordReview } from "../src/core/flow-evidence-store.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import { rowFlows, stapleTrail, type RowFlow } from "../src/core/flow-rows.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { FLOWS_ROW_CUE } from "../src/core/settings-registry.js";
import { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { oneLine } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
});
afterEach(() => vi.restoreAllMocks());

function publish(flow: Flow, on = store, id = (writeFlows(on, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } }).flow.id): string {
  const revision = () => (readFlows(on, { action: "show", flow: id }) as { revision: string }).revision;
  writeFlows(on, { action: "draft", flow: id, stored: serializeFlow(flow), baseRevision: revision() }, SAM);
  writeFlows(on, { action: "publish", flow: id, note: "Next", baseRevision: revision(), scope: "workspace", replace: true }, SAM);
  return id;
}
function claim(title: string, on = store): string {
  const { id } = on.createIssue({ title });
  on.checkoutIssue(id, "claude");
  writeCheckpoint(on, id, { done: "d", next: "n", filesTouched: "f" }, "claude");
  return id;
}
const record = (id: string, outcome: string, note?: string) => recordOutcome(store, id, { outcome, ...(note ? { note } : {}) }, { actor: "claude" });
async function sentBack(id: string): Promise<void> {
  await record(id, "done");
  await record(id, "pass");
  recordReview(store, id, { reviewer: "Reviewer", verdict: "changes", findings: 0 }, "codex");
  await record(id, "changes");
}
const at = (id: string, shown?: Parameters<typeof rowFlows>[1]): RowFlow | undefined => rowFlows(store, shown).get(id);

describe("which rows wear a cue", () => {
  it("is the tickets on a flow the workspace made, until they are finished", async () => {
    const early = claim("Before any flow");
    publish(oneLine);
    const id = claim("On it");
    const idle = store.createIssue({ title: "Not started" }).id;
    expect([...rowFlows(store).keys()]).toEqual([id]);
    expect([at(early), at(idle)]).toEqual([undefined, undefined]);
    store.updateIssue(id, { status: "cancelled", comment: "Not needed" }, "sam");
    expect(rowFlows(store).size).toBe(0);
  });

  it("is every ticket being worked where the workspace asks for that, and none where it asks for none", () => {
    const early = claim("Before any flow");
    const review = claim("Looked at");
    store.updateIssue(review, { status: "in_review" }, "claude");
    const epic = store.createIssue({ title: "Epic", kind: "epic" }).id;
    const child = store.createIssue({ title: "Under it", parent: epic }).id;
    store.checkoutIssue(child, "claude");
    publish(oneLine);
    const id = claim("On it");
    expect(new Set(rowFlows(store, "every").keys())).toEqual(new Set([early, review, child, id]));
    expect(at(early, "every")).toMatchObject({ id: "staple-default", name: "Staple default", stages: ["Work", "In review"], stage: { name: "Work" }, place: { index: 1, count: 2 }, state: "working", heldBy: "claude" });
    expect(at(review, "every")).toMatchObject({ stage: { name: "In review" }, place: { index: 2, count: 2 } });
    expect(rowFlows(store, "never").size).toBe(0);
    // The workspace asks by its setting.
    const counts = (["never", "every", "made"] as const).map((choice) => {
      store.setSetting(FLOWS_ROW_CUE, choice, "sam", { via: "settings" });
      return rowFlows(store).size;
    });
    expect(counts).toEqual([0, 4, 1]);
  });

  it("opens a ticket on Staple's own flow only where its row wears a cue", () => {
    const id = claim("Before any flow");
    expect(stapleTrail(store, id)).toBeNull();
    expect(stapleTrail(store, id, "every")).toMatchObject({ ticket: { title: "Before any flow", state: "working" }, flow: { id: "staple-default" }, steps: [], gates: null, move: null });
    // One worked through the tickets under it wears none.
    store.createIssue({ title: "Under it", parent: id });
    expect([rowFlows(store, "every").has(id), stapleTrail(store, id, "every")]).toEqual([false, null]);
    publish(oneLine);
    expect(stapleTrail(store, claim("On it"), "every")).toBeNull();
  });
});

it("does not take a ticket for one worked through others because of one filed under it by mistake and voided", () => {
  store.setSetting("labs.retraction", true, "sam", { via: "settings" });
  const id = claim("Kept");
  const under = store.createIssue({ title: "Filed under it", parent: id }).id;
  expect(at(id, "every")).toBeUndefined();
  store.voids().void(under, { reason: "Filed twice" }, "sam", { person: { via: "cli" } });
  expect(at(id, "every")).toMatchObject({ stage: { name: "Work" }, heldBy: "claude" });
  expect(stapleTrail(store, id, "every")?.ticket.title).toBe("Kept");
});

describe("what a row says", () => {
  it("is the stage among the flow's, the round of the cap, who has it, and the version once a newer one is out", async () => {
    const flow = publish(oneLine);
    const id = claim("On it");
    expect(at(id)).toEqual({
      id: flow, name: "Build and review", stages: ["Build", "Checks", "Review", "Approval"], state: "working", stage: { id: "build", name: "Build", kind: "agent" },
      place: { index: 1, count: 4 }, round: 1, cap: 3, version: { id: expect.any(String), number: 1 }, newer: null, heldBy: "claude", waitsOn: null,
    });
    await sentBack(id);
    expect(at(id)).toMatchObject({ round: 2, cap: 3, place: { index: 1 } });
    publish({ ...oneLine, name: "Build, then review" }, store, flow);
    expect(at(id)).toMatchObject({ name: "Build and review", version: { number: 1 }, newer: { number: 2 } });
  });

  it("is little of a version that is not on this device", () => {
    publish(oneLine);
    const id = claim("On it");
    store.db.prepare("DELETE FROM flow_versions").run();
    expect(at(id)).toMatchObject({ name: null, stages: [], place: null, stage: { name: "build" }, version: { number: null } });
  });
});

describe("what it costs a list", () => {
  const cost = (read: () => unknown): number => {
    const spies = (["get", "all"] as const).map((method) => vi.spyOn(StatementSync.prototype, method));
    read();
    const calls = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    vi.restoreAllMocks();
    return calls;
  };

  it("is one statement beside the statuses with no flow, none where no row wears a cue, and the same few for any number of tickets", () => {
    claim("Before any flow");
    store.getStatuses();
    expect(cost(() => rowFlows(store))).toBe(2);
    expect(cost(() => rowFlows(store, "never"))).toBe(0);
    publish(oneLine);
    claim("One");
    const one = [cost(() => rowFlows(store)), cost(() => rowFlows(store, "every"))];
    for (const title of ["Two", "Three", "Four"]) claim(title);
    expect([cost(() => rowFlows(store)), cost(() => rowFlows(store, "every"))]).toEqual(one);
    expect(one).toEqual([7, 8]);
  });
});

it("is on the list's rows that have one, and nowhere on the others", async () => {
  const home = mkdtempSync(join(tmpdir(), "staple-flow-rows-"));
  const previous = process.env.STAPLE_HOME;
  process.env.STAPLE_HOME = home;
  const { store: orchard } = initWorkspace({ global: true, slug: "orchard" });
  claim("Before any flow", orchard);
  const flow = publish(oneLine, orchard);
  claim("On it", orchard);
  const ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  try {
    const url = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/api/issues?ws=orchard`;
    const response = await fetch(url, { headers: { "x-staple-token": ui.token } });
    const rows = (await response.json()) as Array<{ issue: { title: string }; flow?: RowFlow }>;
    const row = (title: string) => rows.find(({ issue }) => issue.title === title)!;
    expect(row("On it").flow).toMatchObject({ id: flow, stage: { name: "Build" } });
    expect(row("Before any flow")).not.toHaveProperty("flow");

    // The whole list costs the same statements with one ticket on a flow and with six.
    // A write first, so every measured read builds the list and none is answered from the cache.
    const list = async () => {
      orchard.db.exec("UPDATE issues SET updated_at = updated_at");
      const spies = (["get", "all"] as const).map((method) => vi.spyOn(StatementSync.prototype, method));
      await (await fetch(url, { headers: { "x-staple-token": ui.token } })).json();
      const calls = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      vi.restoreAllMocks();
      return calls;
    };
    await list();
    const one = await list();
    for (const title of ["Two", "Three", "Four", "Five", "Six"]) claim(title, orchard);
    await list();
    expect(await list()).toBe(one);
  } finally {
    ui.close();
    orchard.db.close();
    if (previous === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
