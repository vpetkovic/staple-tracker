/**
 * Retracting and restoring a comment across devices, through the store's own writes: every
 * device ends with the same mark, author and reason, whichever way it learned of them, and one
 * that joined from a snapshot, which holds no events, restores like any other.
 * `cloud-retraction.test.ts` has what the columns themselves do in sync.
 */
import { afterEach, describe, expect, it } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";

const REPO = "5eed0000-0000-4000-8000-000000000391";
const PERSON = { person: { via: "cli" } };

let fleet: Fleet | null = null;
afterEach(() => {
  fleet?.close();
  fleet = null;
});

function start(options: { maxSnapshotFoldOps?: number } = {}): Fleet {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO, ...options }), REPO);
  return fleet;
}

async function sync(...machines: Machine[]): Promise<void> {
  for (const machine of machines) {
    machine.use();
    await machine.sync();
  }
}

const storeOf = (machine: Machine) => {
  machine.use();
  return machine.store;
};
const rowOf = (machine: Machine, id: string) =>
  machine.db.prepare("SELECT deleted_at, retracted_by, retraction_reason FROM comments WHERE id = ?").get(id);
const eventsOf = (machine: Machine, kind: string) =>
  machine.store.listEvents(0, 1000).filter((event) => event.kind === kind).map((event) => ({ actor: event.actor, at: event.createdAt, payload: event.payload as Record<string, unknown> }));

function expectSame(first: Machine, ...others: Machine[]): void {
  for (const other of others) expect(differences(other.label, stateOf(first.db), stateOf(other.db))).toEqual([]);
}

/** A connected workspace with the experiment on and one ticket `bot` holds, with two comments. */
async function twoDevices(options: { maxSnapshotFoldOps?: number } = {}) {
  const machines = start(options);
  const a = machines.machine("a");
  const store = storeOf(a);
  store.setSetting("labs.retraction", true, "sam", { via: "settings" });
  const issue = store.createIssue({ title: "Tidy the cache", status: "todo" }).id;
  store.checkoutIssue(issue, "bot");
  const wrong = store.addComment(issue, "the cache is safe to delete", "bot", "agent").id;
  const right = store.addComment(issue, "looking at the cache", "bot", "agent").id;
  await sync(a);
  const b = machines.machine("b");
  await sync(b);
  return { machines, a, b, issue, wrong, right };
}

describe("a comment's retraction and its restore reach every device", () => {
  for (const fold of ["service", "tail"] as const) {
    it(`and a device that joined from a snapshot restores it (${fold} fold)`, async () => {
      const { machines, a, b, issue, wrong, right } = await twoDevices(fold === "tail" ? { maxSnapshotFoldOps: 3 } : {});
      const retracted = storeOf(a).retractComment(wrong, { reason: "wrong cache" }, "bot");
      await sync(a, b);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      const mark = { deleted_at: retracted.deletedAt, retracted_by: "bot", retraction_reason: "wrong cache" };
      for (const machine of [a, b, fresh]) {
        expect(rowOf(machine, wrong), machine.label).toEqual(mark);
        expect(storeOf(machine).listComments(issue).map((comment) => comment.id), machine.label).toEqual([right]);
        expect(machine.store.retractedOutput(issue).comments, machine.label).toEqual([retracted]);
      }
      const [written] = eventsOf(a, "comment_retracted");
      expect(eventsOf(b, "comment_retracted")).toEqual([{ ...written!, payload: { ...written!.payload, commentId: wrong, reason: "wrong cache", deviceId: "device-a" } }]);
      expect(eventsOf(fresh, "comment_retracted")).toEqual([]);
      expectSame(a, b, fresh);

      storeOf(fresh).restoreComment(wrong, PERSON, "Pat Example");
      await sync(fresh, a, b);
      const later = machines.machine("later");
      await sync(later);
      for (const machine of [a, b, fresh, later]) {
        expect(rowOf(machine, wrong), machine.label).toEqual({ deleted_at: null, retracted_by: null, retraction_reason: null });
        expect(storeOf(machine).listComments(issue).map((comment) => comment.id), machine.label).toEqual([wrong, right]);
      }
      for (const machine of [a, b]) expect(eventsOf(machine, "retraction_restored"), machine.label).toMatchObject([{ actor: "Pat Example", payload: { commentId: wrong } }]);
      expectSame(a, b, fresh, later);
    }, 60_000);
  }

  it("when it was written, retracted and restored before it was ever sent", async () => {
    const { a, b, issue } = await twoDevices();
    const store = storeOf(a);
    const [gone, back] = ["one", "two"].map((body) => store.addComment(issue, body, "bot", "agent").id) as [string, string];
    for (const id of [gone, back]) store.retractComment(id, { reason: "wrong" }, "bot");
    store.restoreComment(back, PERSON, "Pat Example");
    await sync(a, b);
    expect(rowOf(b, gone)).toEqual(rowOf(a, gone));
    expect(rowOf(b, gone)).toMatchObject({ retracted_by: "bot", retraction_reason: "wrong" });
    expect(rowOf(b, back)).toEqual({ deleted_at: null, retracted_by: null, retraction_reason: null });
    expectSame(a, b);
  }, 60_000);

  it("as one question when one device restores what the other retracts again", async () => {
    const { machines, a, b, wrong } = await twoDevices();
    storeOf(a).retractComment(wrong, { reason: "alice's reason", ...PERSON }, "alice");
    await sync(a, b);
    storeOf(a).restoreComment(wrong, PERSON, "alice");
    const again = storeOf(b);
    again.restoreComment(wrong, PERSON, "bob");
    again.retractComment(wrong, { reason: "bob's reason", ...PERSON }, "bob");
    await sync(a, b, a);
    // B's own stands whole until somebody decides, and the decision writes all three or none.
    const open = listConflicts(b.db);
    expect(open.map((conflict) => conflict.field)).toEqual(["deleted_at"]);
    expect(rowOf(b, wrong)).toMatchObject({ retracted_by: "bob", retraction_reason: "bob's reason" });
    b.use();
    resolveConflict(b.db, { id: open[0]!.id, choice: "remote", actor: "vp" });
    await sync(b, a);
    const fresh = machines.machine("fresh");
    await sync(fresh);
    for (const machine of [a, b, fresh]) expect(rowOf(machine, wrong), machine.label).toEqual({ deleted_at: null, retracted_by: null, retraction_reason: null });
    expectSame(a, b, fresh);
  }, 60_000);
});

it("warns about a comment from before gate decisions were marked, on a device that never saw them, and hides its words everywhere once retracted", async () => {
  const { machines, a, b, right } = await twoDevices();
  const store = storeOf(a);
  const epic = store.createIssue({ title: "Release", status: "todo" }).id;
  store.createIssue({ title: "One", parent: epic });
  store.gateIssue(epic, { owner: "vp" }, "bot");
  store.requestChanges(epic, { comment: "rename the quokka" }, "vp");
  store.gateIssue(epic, { owner: "vp" }, "bot");
  store.approveGate(epic, {}, "vp");
  // As a build before the key wrote it.
  store.journaled(() => store.db.exec("UPDATE comments SET idempotency_key = NULL"));
  await sync(a, b);
  const fresh = machines.machine("fresh");
  await sync(fresh);
  const legacy = storeOf(fresh).listComments(epic).find((comment) => comment.body === "rename the quokka")!;
  expect(legacy.idempotencyKey).toBeNull();
  const retract = (acknowledgeGate?: boolean) => storeOf(fresh).retractComment(legacy.id, { reason: "wrong", ...PERSON, acknowledgeGate }, "Pat Example");
  expect(() => retract()).toThrow(expect.objectContaining({ code: "conflict", detail: expect.objectContaining({ gateHistory: true }) }));
  // The device that decided it still knows, and refuses it outright.
  expect(() => storeOf(a).retractComment(legacy.id, { reason: "wrong", ...PERSON, acknowledgeGate: true }, "Pat Example")).toThrow(/leave the decision standing/);
  expect(JSON.stringify(storeOf(a).listEvents(0, 1000))).toContain("quokka");
  retract(true);
  await sync(fresh, a, b);
  for (const machine of [a, b, fresh]) {
    expect(rowOf(machine, legacy.id), machine.label).toMatchObject({ retracted_by: "Pat Example" });
    expect(JSON.stringify(storeOf(machine).listEvents(0, 1000)), machine.label).not.toContain("quokka");
    expect(machine.store.gate(epic), machine.label).toMatchObject({ state: "approved", resolvedBy: "vp" });
  }
  // A ticket that was never gated warns of nothing.
  storeOf(fresh).retractComment(right, { reason: "wrong", ...PERSON }, "Pat Example");
  expectSame(a, b);
}, 60_000);

it("refuses to retract a gate decision's comment on a device that never saw it decided", async () => {
  const { machines, a } = await twoDevices();
  const store = storeOf(a);
  const epic = store.createIssue({ title: "Release" }).id;
  const child = store.createIssue({ title: "One", parent: epic }).identifier;
  store.gateIssue(epic, { owner: "vp" }, "bot");
  store.approveGate(epic, { children: [child], comment: "this one is fine" }, "vp");
  store.requestChanges(epic, { comment: "rename it" }, "vp");
  store.gateIssue(epic, { owner: "vp" }, "bot");
  store.approveGate(epic, { comment: "good now" }, "vp");
  await sync(a);
  const fresh = machines.machine("fresh");
  await sync(fresh);
  const comments = storeOf(fresh).listComments(epic);
  expect(comments.map((comment) => comment.body)).toEqual(["this one is fine", "rename it", "good now"]);
  for (const comment of comments) {
    expect(() => storeOf(fresh).retractComment(comment.id, { reason: "changed my mind", ...PERSON }, "Pat Example"), comment.body).toThrow(/leave the decision standing/);
  }
}, 60_000);
