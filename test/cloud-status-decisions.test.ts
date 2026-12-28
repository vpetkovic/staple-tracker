import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { attemptsOfIssue } from "../src/core/telemetry/attempt-records.js";
import { foldOperations } from "../src/core/cloud/tail-fold.js";
import { OlderBuildDevice } from "./fixtures/older-build.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

const repositoryId = "5eed0000-0000-4000-8000-0000000713e0";
const time = (minutes: number) => new Date(Date.UTC(2026, 8, 1, 9, minutes));
const at = (minutes: number) => vi.setSystemTime(time(minutes));
let fleet: Fleet;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  fleet = new Fleet(new FakeSyncServer({ repositoryId }), repositoryId);
});
afterEach(() => {
  vi.useRealTimers();
  fleet.close();
});

async function sync(...machines: Machine[]) {
  for (const machine of machines) await machine.sync({ pullLimit: 1 });
}

async function dispute(move: "checkout" | "testing" | "done" | "shipped") {
  const a = fleet.machine("a"), b = fleet.machine("b"), tail = fleet.machine("tail");
  a.use();
  if (move === "testing") a.store.addStatus({ id: move, label: "Testing", category: "active" });
  if (move === "shipped") a.store.addStatus({ id: move, label: "Shipped", category: "done" });
  const { id } = a.store.createIssue({ title: "Release readiness" });
  if (move !== "checkout") a.store.checkoutIssue(id, "agent-a");
  await sync(a, b, tail);
  at(10);
  a.use();
  a.store.updateIssue(id, { status: "in_review" }, "agent-a");
  at(90);
  b.use();
  if (move === "checkout" || move === "done") b.store.checkoutIssue(id, "agent-b", undefined, { stealIfIdleSeconds: 0 });
  at(95);
  if (move !== "checkout") b.store.updateIssue(id, { status: move }, move === "done" ? "agent-b" : "agent-a");
  await sync(a, b, a);
  at(100);

  const open = (m: Machine, field: string) => listConflicts(m.db).find(r => r.entityId === id && r.field === field)!;
  function decide(m: Machine, choice: "local" | "remote" | "custom", value?: string) {
    m.use();
    resolveConflict(m.db, { id: open(m, "status").id, choice, value, actor: "person" });
  }
  async function check(first: Machine, status: string, completed: number | null = null, agent: string | null = null, checkout: number | null = null) {
    const second = first === a ? b : a;
    const fresh = fleet.machine("fresh");
    await sync(first, second, first, tail, fresh);
    const expected = { status, completedAt: completed === null ? null : time(completed).toISOString(),
      checkoutAgent: agent, checkoutAt: checkout === null ? null : time(checkout).toISOString() };
    const folded = foldOperations(fleet.server.ops.map(op => ({ ...op, protocol: 1, payload: op.payload as Record<string, unknown> })));
    expect(folded.find(row => row.entityId === id && row.entity === "issue")!.state, "tail fold").toMatchObject(expected);
    const machines = [a, b, tail, fresh];
    for (const m of machines) {
      expect(m.store.getIssue(id), m.label).toMatchObject(expected);
      expect(listConflicts(m.db), m.label).toEqual([]);
    }
    return machines;
  }
  return { a, b, id, open, decide, check };
}

for (const first of ["a", "b"]) {
  it.each([false, true])(`an offline steal survives a decision for the previous active status (${first} first, both decide = %s)`, async both => {
    const { a, b, id, decide, check } = await dispute("checkout");
    b.use();
    b.store.checkoutIssue(id, "agent-c", undefined, { stealIfIdleSeconds: 0 });
    // Neither an unrelated edit nor a clock behind the checkout changes which claim was replaced.
    at(80);
    a.use();
    a.store.updateIssue(id, { title: "After the race" });
    decide(a, "remote");
    if (both) decide(b, "local");
    for (const m of await check(first === "a" ? a : b, "in_progress", null, "agent-c", 100)) {
      expect(m.store.getIssue(id).title).toBe("After the race");
    }
  });
}

it("refuses partial status decisions while the completing peer chooses review", async () => {
  const { a, b, open, decide, check } = await dispute("done");
  a.use();
  for (const field of ["checkout_agent", "checkout_at", "completed_at"]) {
    const record = open(a, field);
    expect(() => resolveConflict(a.db, { id: record.id, choice: "remote" })).toThrow(/resolve.*status/i);
  }
  decide(b, "remote");
  await check(b, "in_review");
});

for (const first of ["status", "legacy"]) {
  it.each(["checkout_agent", "checkout_at", "completed_at"])(
    `an older peer's separate %s decision cannot undo the chosen review status (${first} first)`,
    async field => {
      const { a, b, id, open, decide, check } = await dispute("done");
      const part = open(a, field);
      const schema = Number(a.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()!.value);
      const old = new OlderBuildDevice(fleet.server, repositoryId, "older", schema);
      const updatedAt = time(115).toISOString(); // A clock ahead of the status decision.
      const baseVersion = fleet.server.ops.filter(op => op.entity === "issue" && op.entityId === id).length;
      const send = () => old.push([
        { entity: "issue", entityId: id, verb: "update", baseVersion, payload: {
          [field.replace(/_(.)/g, (_, c) => c.toUpperCase())]: part.remoteValue, updatedAt, originEvents: [],
        } },
        { entity: "conflict", entityId: part.id, verb: "update", payload: {
          entity: "issue", targetId: id, field, value: part.remoteValue, resolvedAt: updatedAt, updatedAt,
        } },
      ]);
      decide(b, "remote");
      if (first === "status") await sync(b);
      await send();
      await check(b, "in_review");
    },
  );
}

it("settles just the stolen attempt when the completing peer chooses review", async () => {
  const { b, id, decide, check } = await dispute("done");
  decide(b, "remote");
  for (const m of await check(b, "in_review")) {
    expect(attemptsOfIssue(m.db, id).map(r => r.endReason)).toEqual(["review", "done"]);
  }
});

it.each(["checkout_agent", "checkout_at"])("recovers the original checkout after a legacy %s decision", async field => {
  const { a, open, decide, check } = await dispute("done");
  const status = open(a, "status"), part = open(a, field);
  expect(part.remoteOpId).toBe(status.remoteOpId);
  a.db.prepare("DELETE FROM meta WHERE key = ?").run(`conflict_companions:${status.id}`);
  a.db.prepare("UPDATE sync_conflicts SET resolved_at = ?, resolution = ? WHERE id = ?")
    .run(time(99).toISOString(), JSON.stringify(part.remoteValue), part.id);
  decide(a, "remote");
  await check(a, "in_progress", null, "agent-b", 90);
});

it.each(["a", "b"])("keeps an unchanged checkout when %s selects an active-to-active move", async resolver => {
  const { a, b, decide, check } = await dispute("testing");
  const m = resolver === "a" ? a : b;
  decide(m, m === a ? "remote" : "local");
  await check(m, "testing", null, "agent-a", 0);
});

it("uses the migration target and the original completion when a terminal status was removed", async () => {
  const { a, decide, check } = await dispute("shipped");
  a.use();
  a.store.removeStatus("shipped", { migrateTo: "done" });
  at(110);
  decide(a, "remote");
  await check(a, "done", 95);
});

it("dates a new custom completion at the decision", async () => {
  const { a, decide, check } = await dispute("checkout");
  decide(a, "custom", "done");
  await check(a, "done", 100);
});

it("restores checkout fields sent under their column names by an older device", async () => {
  const a = fleet.machine("a");
  const { id } = a.store.createIssue({ title: "Older checkout" });
  await sync(a);
  const schema = Number(a.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()!.value);
  const old = new OlderBuildDevice(fleet.server, repositoryId, "older", schema);
  a.store.updateIssue(id, { status: "in_review" });
  await old.push([{
    entity: "issue", entityId: id, verb: "update", baseVersion: 1,
    payload: { status: "in_progress", checkout_agent: "agent-b", checkout_at: time(5).toISOString() },
  }]);
  await sync(a);
  const status = listConflicts(a.db).find(r => r.field === "status")!;
  resolveConflict(a.db, { id: status.id, choice: "remote" });
  const fresh = fleet.machine("fresh");
  await sync(a, fresh);
  for (const m of [a, fresh]) expect(m.store.getIssue(id)).toMatchObject({
    status: "in_progress", checkoutAgent: "agent-b", checkoutAt: time(5).toISOString(),
  });
});
