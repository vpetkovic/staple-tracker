import { afterEach, describe, expect, it, vi } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { journalFor } from "../src/core/journal.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

const REPO = "5eed0000-0000-4000-8000-00000000d2e0";

let fleet: Fleet;
afterEach(() => {
  vi.useRealTimers();
  fleet.close();
});

async function sync(...machines: Machine[]): Promise<void> {
  // Separate each resolving write from the conflict operation that follows it.
  for (const machine of machines) await machine.sync({ pullLimit: 1 });
}

function withLimits(server: FakeSyncServer, limits: { maxBatchSize: number; maxOpBytes?: number }): typeof fetch {
  return async (input, init) => {
    const response = await server.fetch(input, init);
    if (!String(input).endsWith("/capabilities")) return response;
    return Response.json({ ...await response.json(), ...limits });
  };
}

async function race(field: "status" | "title") {
  const server = new FakeSyncServer({ repositoryId: REPO });
  fleet = new Fleet(server, REPO);
  const a = fleet.machine("a");
  const { id } = a.store.createIssue({ title: "Shared" });
  await sync(a);
  const b = fleet.machine("b");
  const c = fleet.machine("c");
  const observer = fleet.machine("observer");
  await sync(b, c, observer);

  for (const [machine, value] of [[a, "todo"], [b, "blocked"], [c, "cancelled"]] as const) {
    machine.use();
    machine.store.updateIssue(id, { [field]: value }, machine.label);
  }
  await sync(a, b, c, a, b);

  const records = (m: Machine) => listConflicts(m.db).filter(r => r.entityId === id && r.field === field);
  function decide(machine: Machine, against: Machine, choice: "local" | "remote") {
    machine.use();
    const record = records(machine).find(r => r.remoteDeviceId === against.deviceId)!;
    resolveConflict(machine.db, { id: record.id, choice, actor: machine.label });
    return record.id;
  }

  async function expectConvergence(expected: string) {
    const fresh = fleet.machine("fresh");
    await sync(fresh);
    const all = [a, b, c, observer, fresh];
    const valueOn = (m: Machine) => m.db.prepare(`SELECT ${field} AS value FROM issues WHERE id = ?`).get(id)?.value;
    const count = server.ops.length;
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await sync(...all);
      expect(all.map(valueOn)).toEqual(all.map(() => expected));
      for (const machine of all) expect(listConflicts(machine.db), machine.label).toEqual([]);
      expect(server.ops).toHaveLength(count);
    }
  }

  return { id, a, b, c, observer, server, records, decide, expectConvergence };
}

for (const field of ["status", "title"] as const) {
  describe(`competing decisions about one ${field}`, () => {
    it("keeps the resolving write with its decision when another writer pushes between batches", async () => {
      const { id, a, b, c, observer, server, decide, expectConvergence } = await race(field);
      const start = server.ops.length;
      a.use();
      // Even unrelated mutations can share a clock tick with the decision.
      vi.useFakeTimers({ toFake: ["Date"] });
      for (let i = 0; i < 24; i++) a.store.addComment(id, `note ${i}`, "a");
      decide(a, c, "local");
      vi.useRealTimers();

      let pushes = 0;
      await a.sync({
        pullLimit: 1,
        fetchImpl: async (input, init) => {
          const response = await server.fetch(input, init);
          if (init?.method === "POST" && String(input).endsWith("/ops") && ++pushes === 1) {
            decide(b, c, "local");
            await sync(b);
            a.use();
          }
          return response;
        },
      });
      await sync(b, c, observer);
      await expectConvergence("todo");
      expect(pushes).toBe(2);
      expect(server.ops.slice(start + 24).map(op => [op.deviceId, op.entity])).toEqual([
        [b.deviceId, "issue"], [b.deviceId, "conflict"],
        [a.deviceId, "issue"], [a.deviceId, "conflict"],
      ]);
    });

    it.each(["remote", "local"])("accepts a new decision on a sibling closed by a %s decision before upgrade", async (origin) => {
      const { a, b, c, observer, records, decide, expectConvergence } = await race(field);
      const bc = records(c).find(r => r.remoteDeviceId === b.deviceId)!;
      if (origin === "remote") decide(a, c, "local");
      else decide(c, a, "remote");
      await sync(a, c);

      // Generation 4 saved the log position on A-C alone, even after C
      // pulled its own decision. Exercise B arriving both after the upgrade
      // catch-up and in the tail just before that snapshot is read.
      c.db.prepare("UPDATE sync_conflicts SET decided_seq = NULL WHERE id = ?").run(bc.id);
      c.db.prepare("UPDATE meta SET value = '4' WHERE key = 'sync_applier_version'").run();
      if (origin === "remote") expect((await c.sync()).caughtUp).not.toBeNull();
      expect(c.db.prepare("SELECT resolution, decided_seq FROM sync_conflicts WHERE id = ?").get(bc.id))
        .toEqual({ resolution: '"todo"', decided_seq: null });

      expect(decide(b, c, "local")).toBe(bc.id);
      await sync(b, c, a, observer);
      await expectConvergence("blocked");
      expect(c.db.prepare("SELECT resolved_by FROM sync_conflicts WHERE id = ?").get(bc.id))
        .toEqual({ resolved_by: b.label });
    });

    // C learns both decisions remotely. In the other race A closes both records
    // locally and only learns the log position of its decision on replay.
    it.each([
      { shared: "c", first: "a", expected: "blocked" },
      { shared: "c", first: "b", expected: "todo" },
      { shared: "a", first: "a", expected: "todo" },
      { shared: "a", first: "b", expected: "cancelled" },
    ])("converges on $expected when $shared holds both records and $first lands first", async ({ shared, first, expected }) => {
      const { a, b, c, observer, server, records, decide, expectConvergence } = await race(field);
      const holder = shared === "c" ? c : a;
      const ids = records(holder).map(r => r.id).sort();
      // A clock tie must not merge the history of two different decisions.
      vi.useFakeTimers({ toFake: ["Date"] });
      const choice = shared === "c" ? "local" : "remote";
      const ac = decide(a, c, choice);
      const other = decide(b, holder, choice);
      vi.useRealTimers();
      expect(ac).not.toBe(other);
      expect(ids).toEqual([ac, other].sort());

      const [loser, winner] = first === "a" ? [a, b] : [b, a];
      await sync(loser, c, winner, c, loser, observer);
      await expectConvergence(expected);
      const decisions = server.ops.filter(op => op.entity === "conflict");
      expect(decisions.map(op => op.deviceId)).toEqual([loser.deviceId, winner.deviceId]);
      for (const op of decisions) {
        // A pending local decision stands even while the earlier one is pulled.
        const standing = holder === winner ? decisions[1]! : op;
        expect(holder.db.prepare("SELECT resolved_by, decided_seq FROM sync_conflicts WHERE id = ?").get(op.entityId))
          .toEqual({ resolved_by: standing.actor, decided_seq: standing.seq });
      }
    });
  });
}

it("applies a later decision even when its record still says what it chose", async () => {
  const { a, b, c, observer, decide, expectConvergence } = await race("title");
  // A closes A-C to "todo" too. B's intervening decision changes the field,
  // so C's choice of "todo" from A-C is a new decision despite that record.
  decide(a, b, "local");
  decide(b, c, "local");
  decide(c, a, "remote");
  await sync(a, b, c, a, b, observer);
  await expectConvergence("todo");
});

it("keeps both decisions when resolving a status also settles an attempt end", async () => {
  const server = new FakeSyncServer({ repositoryId: REPO });
  fleet = new Fleet(server, REPO);
  const a = fleet.machine("a");
  const b = fleet.machine("b");
  await sync(a, b);
  a.use();
  const { id } = a.store.createIssue({ title: "Shared checkout" });
  a.store.checkoutIssue(id, "worker");
  await sync(a, b);
  a.use();
  a.store.updateIssue(id, { status: "in_review" }, "worker");
  b.use();
  b.store.updateIssue(id, { status: "done" }, "worker");
  await sync(a, b, a);

  const status = listConflicts(a.db).find(r => r.field === "status")!;
  resolveConflict(a.db, { id: status.id, choice: "local", actor: "a" });
  const pending = () => journalFor(a.db).pending().map(op => op.entity);
  const group = ["issue", "attempt", "conflict", "conflict"];
  expect(pending()).toEqual(group);
  const before = server.ops.length;
  for (const maxBatchSize of [1, 2, 3]) {
    await expect(a.sync({ fetchImpl: withLimits(server, { maxBatchSize }) })).rejects.toMatchObject({
      code: "payload_too_large", detail: { maxBatchSize },
    });
    expect(server.ops).toHaveLength(before);
    expect(pending()).toEqual(group);
  }
  await expect(a.sync({ fetchImpl: withLimits(server, { maxBatchSize: 0 }) })).rejects.toMatchObject({ code: "validation" });
  expect((await a.sync({ fetchImpl: withLimits(server, { maxBatchSize: 4 }) })).pending).toBe(0);
  expect(server.ops.slice(before).map(op => op.entity)).toEqual(group);
});

it("checks decisions appended while a push is in flight, even after an edit on the same clock tick", async () => {
  const { id, a, c, server, decide } = await race("title");
  a.use();
  a.store.addComment(id, "start", "a");
  const limited = withLimits(server, { maxBatchSize: 2 });
  const sizes: number[] = [];
  await a.sync({
    fetchImpl: async (input, init) => {
      const before = server.ops.length;
      const response = await limited(input, init);
      if (server.ops.length > before) {
        sizes.push(server.ops.length - before);
        if (sizes.length === 1) {
          vi.useFakeTimers({ toFake: ["Date"] });
          a.store.updateIssue(id, { description: "Independent edit" }, "a");
          decide(a, c, "local");
          vi.useRealTimers();
        }
      }
      return response;
    },
  });
  expect(sizes).toEqual([1, 1, 2]);
});

it("does not send a resolving write alone when the decision exceeds the byte cap", async () => {
  const { id, a, c, server, decide } = await race("title");
  a.use();
  a.store.addComment(id, "first", "a");
  decide(a, c, "local");
  const queued = journalFor(a.db).pending();
  const before = server.ops.length;
  const maxOpBytes = Buffer.byteLength(JSON.stringify(queued[2]!.payload)) - 1;
  await expect(a.sync({ fetchImpl: withLimits(server, { maxBatchSize: 2, maxOpBytes }) }))
    .rejects.toMatchObject({ code: "payload_too_large" });
  expect(server.ops.slice(before).map(op => op.entity)).toEqual(["comment"]);
  expect(journalFor(a.db).pending()).toEqual(queued.slice(1));
  expect((await a.sync()).pushed.applied).toBe(2);
});

it("never rebuilds an oversized resolving write from a later edit", async () => {
  const { id, a, records, server } = await race("title");
  a.use();
  // The issue also carries the normalized title, so only its write exceeds the limit.
  resolveConflict(a.db, { id: records(a)[0]!.id, choice: "custom", value: "x".repeat(2000), actor: "a" });
  a.store.updateIssue(id, { title: "Later" }, "a");
  const queued = journalFor(a.db).pending();
  const before = server.ops.length;
  await expect(a.sync({ fetchImpl: withLimits(server, { maxBatchSize: 2, maxOpBytes: 3000 }) }))
    .rejects.toMatchObject({ code: "payload_too_large" });
  expect(server.ops).toHaveLength(before);
  expect(journalFor(a.db).pending()).toEqual(queued);
});
