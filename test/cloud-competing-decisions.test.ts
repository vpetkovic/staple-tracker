import { afterEach, describe, expect, it, vi } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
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
      for (const machine of all) expect(records(machine), machine.label).toEqual([]);
      expect(server.ops).toHaveLength(count);
    }
  }

  return { a, b, c, observer, server, records, decide, expectConvergence };
}

for (const field of ["status", "title"] as const) {
  describe(`competing decisions about one ${field}`, () => {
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
