/**
 * Testing a draft on several devices: what a ticket's branch was as it left a stage is told only by what
 * every device holds of it, so one that joined later, or heard of another's writes late, answers as the
 * one it was worked on does, and never takes what it did not hear of for a gate that was not met.
 */
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import type { FlowTest } from "../src/core/flow-test.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { buildAndReview, withStage } from "./flow-fixtures.js";

let fleet: Fleet | undefined;
afterEach(() => {
  fleet?.close();
  fleet = undefined;
});

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
const asking: Flow = withStage("build", { gates: ["worklog-current", "branch-set"].map((kind) => ({ kind, fields: {} })) });

/** Two devices with a flow, its draft that asks Build for a branch, and a ticket finished on the first. `before`: as it was built. */
async function finishedOnOne(before: (a: Machine, ticket: string) => void) {
  const repo = randomUUID();
  fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  const [a, b] = [fleet.machine("a"), fleet.machine("b")];
  a.use();
  const flow = (writeFlows(a.store, { action: "duplicate", flow: "staple-default" }, SAM) as any).flow.id as string;
  const save = (text: Flow) => writeFlows(a.store, { action: "draft", flow, stored: serializeFlow(text), baseRevision: (readFlows(a.store, { action: "show", flow }) as { revision: string }).revision }, SAM);
  save(buildAndReview);
  writeFlows(a.store, { action: "publish", flow, note: "First", baseRevision: (readFlows(a.store, { action: "show", flow }) as { revision: string }).revision, scope: "workspace" }, SAM);
  const ticket = a.store.createIssue({ title: "Export the report" }).id;
  a.store.checkoutIssue(ticket, "bot");
  await a.sync();
  await b.sync();
  a.use();
  writeCheckpoint(a.store, ticket, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
  before(a, ticket);
  for (const [outcome, by] of [["done", { actor: "bot" }], ["pass", { actor: "bot" }], ["pass", SAM]] as const) await recordOutcome(a.store, ticket, { outcome }, by);
  save(asking);
  return { a, b, flow, ticket };
}
const answerOf = (machine: Machine, flow: string) => {
  machine.use();
  const { tickets, counts } = readFlows(machine.store, { action: "test", flow }) as FlowTest;
  return { tickets, counts };
};
const branchEvents = (machine: Machine) => (machine.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'branch_set'").get() as { n: number }).n;
const UNTOLD = { result: "not_testable", missing: [], untested: [{ gate: "branch-set", stage: { name: "Build" }, message: "Branch recorded was not judged as it left Build, and nothing recorded says whether it was met then." }] };

it("does not take a branch it never heard of for none: one that was cleared since", async () => {
  const { a, b, flow, ticket } = await finishedOnOne((a, ticket) => setTicketBranch(a.store, ticket, { branch: "feature/export" }, "bot"));
  setTicketBranch(a.store, ticket, { branch: null }, "bot");
  await a.sync();
  await b.sync();
  const fresh = fleet!.machine("fresh");
  await fresh.sync();
  expect([branchEvents(a), branchEvents(fresh)]).toEqual([2, 0]);
  expect(answerOf(fresh, flow).tickets).toMatchObject([UNTOLD]);
  for (const machine of [a, b]) expect(answerOf(machine, flow), machine.label).toEqual(answerOf(fresh, flow));
});

it("nor one another device set it over without having heard of it", async () => {
  const { a, b, flow, ticket } = await finishedOnOne((a, ticket) => setTicketBranch(a.store, ticket, { branch: "feature/export" }, "bot"));
  await a.sync();
  const fresh = fleet!.machine("fresh");
  await fresh.sync();
  // From none, as far as it knows.
  b.use();
  setTicketBranch(b.store, ticket, { branch: "feature/other" }, "bee");
  await b.sync();
  for (const { id } of listConflicts(b.db)) resolveConflict(b.db, { id, choice: "remote", actor: "sam", person: { via: "cli" } });
  for (const machine of [b, a, fresh]) await machine.sync();
  const heard = b.db.prepare("SELECT json_extract(payload, '$.from.branch') AS was FROM events WHERE kind = 'branch_set' ORDER BY seq").all();
  expect(heard[0]).toEqual({ was: null });
  expect(answerOf(fresh, flow).tickets).toMatchObject([UNTOLD]);
  for (const machine of [a, b]) expect(answerOf(machine, flow), machine.label).toEqual(answerOf(fresh, flow));
});

it("is told by a comment that named one by then, which every device holds", async () => {
  const { a, b, flow, ticket } = await finishedOnOne((a, ticket) => a.store.addComment(ticket, "Branch pointer: branch feature/export, base 3f2a1bc.", "bot", "agent"));
  setTicketBranch(a.store, ticket, { branch: "feature/other" }, "bot");
  await a.sync();
  await b.sync();
  const fresh = fleet!.machine("fresh");
  await fresh.sync();
  for (const machine of [a, b, fresh]) expect(answerOf(machine, flow).counts, machine.label).toEqual({ same: 1, different: 0, refused: 0, not_testable: 0 });
});
