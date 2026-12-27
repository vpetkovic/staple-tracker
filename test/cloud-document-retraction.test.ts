/**
 * A document reverted, retracted or restored on one device reads the same on every other,
 * whichever way that device learns of it: the ordered tail, or a snapshot, which carries no
 * events (`design/sync.md`). The commands' own writes, end to end; `cloud-retraction.test.ts`
 * holds the columns and the events they are made of.
 */
import { afterEach, describe, expect, it } from "vitest";
import { deleteConnection } from "../src/core/cloud/connection.js";
import { setClock, StapleError } from "../src/core/types.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";

const REPO = "5eed0000-0000-4000-8000-000000000391";
const PERSON = { person: { via: "test" } } as const;

let fleet: Fleet | null = null;
afterEach(() => {
  setClock(null);
  fleet?.close();
  fleet = null;
});

function start(options: { maxSnapshotFoldOps?: number } = {}): Fleet {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO, ...options }), REPO);
  return fleet;
}

async function sync(...machines: Machine[]): Promise<void> {
  for (const machine of machines) await machine.sync();
}

/** One write on a machine, at an instant no other shares. */
function on<T>(machine: Machine, write: (store: Machine["store"]) => T): T {
  machine.use();
  const until = Date.now() + 2;
  while (Date.now() < until) {
    /* a millisecond or two */
  }
  return write(machine.store);
}

function expectSame(writer: Machine, ...others: Machine[]): void {
  for (const other of others) expect(differences(other.label, stateOf(writer.db), stateOf(other.db))).toEqual([]);
}

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof StapleError) return error.code;
    throw error;
  }
  return "written";
}

const bodies = (machine: Machine, ref: string) => on(machine, (store) => store.instructions(ref).map((entry) => entry.body));
const events = (machine: Machine, kind: string) =>
  on(machine, (store) => store.listEvents(0, 1000).filter((event) => event.kind === kind).map((event) => ({ actor: event.actor, payload: event.payload as Record<string, unknown> })));

/** An epic whose `rules` instruct the ticket beneath it, on every machine; the second revision is wrong. */
async function world(a: Machine, ...others: Machine[]): Promise<{ epic: string; child: string }> {
  const made = on(a, (store) => {
    store.setSetting("labs.retraction", true, "vp", { via: "settings" });
    const epic = store.createIssue({ title: "Epic", kind: "epic" }).id;
    const child = store.createIssue({ title: "Child", parent: epic }).id;
    store.putDocument(epic, "rules", "agreed", { author: "vp", instructions: true });
    store.putDocument(epic, "rules", "never agreed", { author: "agent", instructions: true });
    return { epic, child };
  });
  await sync(a, ...others);
  return made;
}

for (const fold of ["service", "tail"] as const) {
  describe(`a document taken back on one device (${fold} fold)`, () => {
    it("is absent on the others, stops instructing there and says so, and comes back from any of them", async () => {
      const machines = start(fold === "tail" ? { maxSnapshotFoldOps: 3 } : {});
      const a = machines.machine("a");
      const b = machines.machine("b");
      await sync(a, b);
      const { epic, child } = await world(a, b);
      expect(bodies(b, child)).toEqual(["never agreed"]);

      on(a, (store) => store.retractDocument(epic, "rules", { reason: "nobody agreed", ...PERSON }, "vp"));
      await sync(a, b);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      expectSame(a, b, fresh);
      for (const machine of [b, fresh]) {
        expect(code(() => on(machine, (store) => store.getDocument(epic, "rules"))), machine.label).toBe("not_found");
        expect(on(machine, (store) => store.listDocuments(epic)), machine.label).toEqual([]);
        expect(bodies(machine, child), machine.label).toEqual([]);
        expect(on(machine, (store) => store.retractedDocuments(epic)), machine.label).toMatchObject([{ key: "rules", revision: 3, by: "vp", reason: "nobody agreed", restores: 2 }]);
      }
      // A run working under those rules on B hears that they are gone, and B's log says who took them back.
      expect(events(b, "instructions_changed").at(-1)!.payload).toMatchObject({ key: "rules", revision: 3, instructions: false, was: true });
      expect(events(b, "document_retracted")).toMatchObject([{ actor: "vp", payload: { key: "rules", revision: 3, reason: "nobody agreed" } }]);

      // The device that joined from the snapshot never saw an event of it, and restores it all the same.
      expect(events(fresh, "document_retracted")).toEqual([]);
      on(fresh, (store) => store.restoreDocument(epic, "rules", PERSON, "vp"));
      await sync(fresh, a, b);
      const later = machines.machine("later");
      await sync(later);
      expectSame(fresh, a, b, later);
      for (const machine of [a, b, later]) expect(bodies(machine, child), machine.label).toEqual(["never agreed"]);
      expect(events(b, "instructions_changed").at(-1)!.payload).toMatchObject({ revision: 4, instructions: true, was: false });
      expect(events(b, "retraction_restored")).toMatchObject([{ payload: { key: "rules", revision: 4, from: 2 } }]);

      on(b, (store) => store.revertDocument(epic, "rules", 1, { reason: "as agreed", ...PERSON }, "vp"));
      await sync(b, a, fresh);
      const last = machines.machine("last");
      await sync(last);
      expectSame(b, a, fresh, last);
      for (const machine of [a, fresh, last]) expect(bodies(machine, child), machine.label).toEqual(["agreed"]);
      expect(events(a, "document_reverted")).toMatchObject([{ actor: "vp", payload: { key: "rules", revision: 5, to: 1, reason: "as agreed" } }]);
    }, 60_000);
  });
}

describe("a document taken back while another device writes it", () => {
  for (const first of ["the retraction", "the other write"] as const) {
    it(`is what the log says last, on every device, when ${first} is sent first`, async () => {
      const machines = start();
      const a = machines.machine("a");
      const b = machines.machine("b");
      await sync(a, b);
      const { epic } = await world(a, b);
      on(a, (store) => store.retractDocument(epic, "rules", { reason: "nobody agreed", ...PERSON }, "vp"));
      on(b, (store) => store.putDocument(epic, "rules", "written since", { author: "bob" }));
      await sync(...(first === "the retraction" ? [a, b, a] : [b, a, b]));
      const fresh = machines.machine("fresh");
      await sync(fresh);
      expectSame(a, b, fresh);
      for (const machine of [a, b, fresh]) {
        const listed = on(machine, (store) => store.listDocuments(epic).map((doc) => [doc.key, doc.currentRevision]));
        const retracted = on(machine, (store) => store.retractedDocuments(epic));
        if (first === "the retraction") {
          // A newer document on the key takes its place; the retraction stays in the history.
          expect([listed, retracted], machine.label).toEqual([[["rules", 4]], []]);
        } else {
          expect(listed, machine.label).toEqual([]);
          // The reason is what was written, not what the renumbering added to it.
          expect(retracted, machine.label).toMatchObject([{ revision: 4, reason: "nobody agreed", restores: 3 }]);
        }
        expect(on(machine, (store) => store.listDocumentRevisions(epic, "rules").filter((rev) => rev.retracted)), machine.label).toHaveLength(1);
      }
      // Its event names the number the log gave it, on the device that wrote it and on the other.
      for (const machine of [a, b]) {
        expect(events(machine, "document_retracted").map((event) => event.payload.revision), machine.label).toEqual([first === "the retraction" ? 3 : 4]);
      }
    }, 60_000);
  }
});

describe("a revert naming a revision this device has not sent", () => {
  it("is refused while its number may still change, and written once it cannot", async () => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    await sync(a, b);
    const { epic } = await world(a, b);
    on(b, (store) => store.putDocument(epic, "rules", "B's third", { author: "bob" }));
    on(a, (store) => {
      store.putDocument(epic, "rules", "A's third", { author: "alice" });
      store.putDocument(epic, "rules", "A's fourth", { author: "alice" });
    });
    // On A "revision 3" is A's text; the log is about to give that number to B's.
    const revert = (machine: Machine, revision: number) => on(machine, (store) => store.revertDocument(epic, "rules", revision, { reason: "r", ...PERSON }, "vp"));
    expect(code(() => revert(a, 3))).toBe("validation");
    // A revision the log holds keeps its number, so it can be named.
    await sync(b, a);
    expect(on(a, (store) => store.getDocument(epic, "rules", 3).body)).toBe("B's third");
    expect(on(a, (store) => store.getDocument(epic, "rules", 4).body)).toBe("A's third");
    expect(revert(a, 4)).toMatchObject({ revision: 6, revertedTo: 4 });
    await sync(a, b);
    expectSame(a, b);
    expect(on(b, (store) => store.getDocument(epic, "rules").body)).toBe("A's third");
  }, 60_000);
});

/** A sync whose push lands and whose pull never does: the machine's own work is acknowledged, and unplaced. */
async function pushOnly(server: FakeSyncServer, machine: Machine): Promise<void> {
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = input instanceof Request ? input.method : (init?.method ?? "GET");
    if (method === "GET" && /\/(ops|operations|pull)\b/.test(url)) return Promise.reject(new TypeError("offline"));
    return server.fetch(input as never, init as never);
  }) as typeof fetch;
  await expect(machine.sync({ attempts: 1, fetchImpl })).rejects.toThrow();
  const pending = machine.db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE acknowledged_seq IS NULL").get() as { n: number };
  expect(pending.n).toBe(0);
}

describe("a revision that was sent and not placed yet", () => {
  /** B's r2 is in the log first; A's own r2 is acknowledged after it, and A has not pulled. */
  async function unplaced(write: (store: Machine["store"], epic: string) => void) {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    await sync(a, b);
    const { epic } = await world(a, b);
    on(b, (store) => store.putDocument(epic, "rules", "B's third", { author: "bob" }));
    on(a, (store) => write(store, epic));
    await b.sync();
    await pushOnly(machines.server, a);
    return { a, b, epic };
  }

  it("is not reverted to by a number that is about to be somebody else's", async () => {
    const { a, b, epic } = await unplaced((store, id) => {
      store.putDocument(id, "rules", "A's third", { author: "alice" });
      store.putDocument(id, "rules", "A's fourth", { author: "alice" });
    });
    const revert = (revision: number) => on(a, (store) => store.revertDocument(epic, "rules", revision, { reason: "r", ...PERSON }, "vp"));
    expect(code(() => revert(3))).toBe("validation");
    await sync(a);
    expect(revert(4)).toMatchObject({ revision: 6, revertedTo: 4 });
    await sync(a, b);
    expect(on(b, (store) => store.getDocument(epic, "rules").body)).toBe("A's third");
    expectSame(a, b);
  }, 60_000);

  it("is not restored under that number either", async () => {
    const { a, b, epic } = await unplaced((store, id) => {
      store.putDocument(id, "rules", "A's third", { author: "alice" });
      store.retractDocument(id, "rules", { reason: "r", ...PERSON }, "vp");
    });
    const restore = () => on(a, (store) => store.restoreDocument(epic, "rules", PERSON, "vp"));
    expect(code(restore)).toBe("validation");
    await sync(a);
    expect(restore()).toMatchObject({ revision: 6, restoredFrom: 4 });
    await sync(a, b);
    expect(on(b, (store) => [store.getDocument(epic, "rules").body, store.listDocumentRevisions(epic, "rules")[0]!.changeSummary])).toEqual(["A's third", "restore revision 4"]);
    expectSame(a, b);
  }, 60_000);

  it("is settled on a machine that joined, and on one that read it all from a snapshot", async () => {
    const machines = start();
    const a = machines.machine("a");
    const { epic } = await world(a);
    // Nobody else ever writes: the machine's own operations, back from the log, are what settles them.
    expect(on(a, (store) => store.revertDocument(epic, "rules", 1, { reason: "r", ...PERSON }, "vp"))).toMatchObject({ revision: 3 });
    await sync(a);
    a.db.exec("UPDATE sync_state SET cursor = NULL, bootstrap_cursor = NULL; DELETE FROM sync_applied");
    await sync(a);
    expect(on(a, (store) => store.revertDocument(epic, "rules", 2, { reason: "r", ...PERSON }, "vp"))).toMatchObject({ revision: 4 });
  }, 60_000);

  it("is settled by a snapshot whose cutoff passes it, though the log merged it away", async () => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    await sync(a, b);
    const { epic } = await world(a, b);
    // One empty text, by one person, on two devices: the log keeps B's, and A's is no entity of its own.
    for (const machine of [b, a]) on(machine, (store) => store.putDocument(epic, "rules", "", { author: "vp", instructions: false }));
    await sync(b, a);
    a.db.exec("UPDATE sync_state SET cursor = NULL, bootstrap_cursor = NULL; DELETE FROM sync_applied");
    const retract = () => on(a, (store) => store.retractDocument(epic, "rules", { reason: "r", ...PERSON }, "vp"));
    // Part-way through a snapshot its first page has named the cutoff, and the revisions may be on the next.
    a.db.exec("INSERT INTO sync_applied (op_id, seq, applied_at) VALUES ('snap:999:issue first-page', 1, '2026-09-01T00:00:00.000Z')");
    expect(code(retract)).toBe("validation");
    a.db.exec("DELETE FROM sync_applied");
    await sync(a);
    expect(retract()).toMatchObject({ revision: 4 });
    await sync(a, b);
    expect(on(b, (store) => store.listDocuments(epic))).toEqual([]);
    expectSame(a, b);
  }, 60_000);
});

describe("a document taken back twice before the first is placed", () => {
  // Every retraction by one person is the same empty text, and the log takes one of a device's
  // own revisions sent twice for one (`placeRevision`). Written, the second was dropped once its
  // number moved, and the text it retracted instructed everybody again.
  it("asks for a sync before a second retraction, which then holds everywhere", async () => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    await sync(a, b);
    const { epic, child } = await world(a, b);
    on(b, (store) => {
      store.putDocument(epic, "rules", "p", { author: "bob" });
      store.putDocument(epic, "rules", "q", { author: "bob" });
    });
    const retract = (reason: string) => on(a, (store) => store.retractDocument(epic, "rules", { reason, ...PERSON }, "vp"));
    retract("first");
    on(a, (store) => store.restoreDocument(epic, "rules", PERSON, "vp"));
    expect(code(() => retract("final"))).toBe("validation");
    await sync(b, a, b);
    retract("final");
    await sync(a, b);
    const fresh = machines.machine("fresh");
    await sync(fresh);
    expectSame(a, b, fresh);
    for (const machine of [a, b, fresh]) {
      expect(on(machine, (store) => store.listDocuments(epic)), machine.label).toEqual([]);
      expect(bodies(machine, child), machine.label).toEqual([]);
      expect(on(machine, (store) => store.retractedDocuments(epic)), machine.label).toMatchObject([{ reason: "final" }]);
    }
  }, 60_000);

  it("asks the same after the person emptied the document themselves", async () => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    await sync(a, b);
    const { epic } = await world(a, b);
    on(b, (store) => store.putDocument(epic, "rules", "p", { author: "bob" }));
    on(a, (store) => store.putDocument(epic, "rules", "", { author: "vp", instructions: false }));
    const retract = (by: string) => on(a, (store) => store.retractDocument(epic, "rules", { reason: "r", ...PERSON }, by));
    expect(code(() => retract("vp"))).toBe("validation");
    // Somebody else's empty text is not the same revision, so it needs no sync.
    expect(code(() => retract("mira"))).toBe("written");
    await sync(b, a, b);
    expectSame(a, b);
    expect(on(b, (store) => store.retractedDocuments(epic))).toMatchObject([{ by: "mira" }]);
  }, 60_000);

  it("allows a revert that differs from an unplaced revision only by its instructions flag", async () => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    await sync(a, b);
    const { epic, child } = await world(a, b);
    on(b, (store) => store.putDocument(epic, "rules", "other", { author: "bob" }));
    on(a, (store) => store.putDocument(epic, "rules", "agreed", { author: "vp", instructions: false }));
    on(a, (store) => store.revertDocument(epic, "rules", 1, { reason: "restore rules", ...PERSON }, "vp"));
    await sync(b, a, b, a);
    expectSame(a, b);
    expect(b.store.getDocument(epic, "rules", 4)).toMatchObject({ body: "agreed", instructions: false });
    expect(b.store.getDocument(epic, "rules")).toMatchObject({ revision: 5, body: "agreed", instructions: true });
    expect(bodies(b, child)).toEqual(["agreed"]);
    expect(events(b, "document_reverted").at(-1)!.payload).toMatchObject({ revision: 5 });
  }, 60_000);

  it.each(["log", "snapshot"])("keeps same-millisecond reverts tied to their own revisions through the %s", async (source) => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    await sync(a, b);
    const epic = on(a, (store) => {
      store.setSetting("labs.retraction", true, "vp", { via: "settings" });
      const id = store.createIssue({ title: "Epic", kind: "epic" }).id;
      store.putDocument(id, "rules", "X", { author: "vp", instructions: false });
      store.putDocument(id, "rules", "X", { author: "vp", instructions: true });
      store.putDocument(id, "rules", "Z", { author: "vp" });
      return id;
    });
    await sync(a, b);
    on(b, (store) => store.putDocument(epic, "rules", "other", { author: "bob" }));
    on(a, (store) => {
      const now = Date.now();
      setClock(() => now);
      for (const to of [1, 2]) store.revertDocument(epic, "rules", to, { reason: "restore", ...PERSON }, "vp");
      setClock(null);
    });

    // B takes r4. A's first revert moves to r5, the second revert's provisional number.
    await sync(b);
    const replay = () => a.db.exec("UPDATE sync_state SET cursor = NULL, bootstrap_cursor = NULL; DELETE FROM sync_applied");
    if (source === "snapshot") {
      await pushOnly(machines.server, a);
      replay();
    }
    for (const phase of ["initial", "repeat", "replay"]) {
      if (phase === "replay") replay();
      await sync(a, b);
      for (const machine of [a, b]) {
        machine.use();
        const label = `${machine.label} (${phase})`;
        expect(machine.store.getDocument(epic, "rules", 5), label).toMatchObject({ body: "X", instructions: false });
        expect(machine.store.getDocument(epic, "rules", 6), label).toMatchObject({ body: "X", instructions: true });
        expect(events(machine, "document_reverted").map(({ payload }) => [payload.to, payload.revision]), label).toEqual([[1, 5], [2, 6]]);
      }
    }
  }, 60_000);

  it("asks the same before a second revert to one text", async () => {
    const machines = start();
    const a = machines.machine("a");
    await sync(a);
    const { epic } = await world(a);
    const revert = () => on(a, (store) => store.revertDocument(epic, "rules", 1, { reason: "r", ...PERSON }, "vp"));
    revert();
    on(a, (store) => store.putDocument(epic, "rules", "wrong again", { author: "agent" }));
    expect(code(revert)).toBe("validation");
    await sync(a);
    expect(revert()).toMatchObject({ revision: 5 });
  }, 60_000);
});

describe("a workspace whose connection is gone", () => {
  it("reverts to what it never sent: no sync is coming that could renumber it", async () => {
    const machines = start();
    const a = machines.machine("a");
    await sync(a);
    const { epic } = await world(a);
    on(a, (store) => {
      store.putDocument(epic, "rules", "unsent", { author: "vp" });
      store.putDocument(epic, "rules", "wrong", { author: "vp" });
    });
    const revert = () => on(a, (store) => store.revertDocument(epic, "rules", 3, { reason: "r", ...PERSON }, "vp"));
    expect(code(revert)).toBe("validation");
    deleteConnection(a.home, REPO);
    expect(revert()).toMatchObject({ revision: 5, revertedTo: 3 });
  }, 60_000);
});

describe("a new document on a retracted key", () => {
  it("has its own title on every device, one that reads it from a snapshot included", async () => {
    for (const options of [{}, { maxSnapshotFoldOps: 3 }]) {
      fleet?.close();
      const machines = start(options);
      const a = machines.machine("a");
      const b = machines.machine("b");
      await sync(a, b);
      const { epic } = await world(a, b);
      on(a, (store) => store.putDocument(epic, "rules", "wrong", { author: "agent", title: "Rules nobody agreed" }));
      on(a, (store) => store.retractDocument(epic, "rules", { reason: "r", ...PERSON }, "vp"));
      // Past ten revisions, where a snapshot's page order is not the order they were written in.
      for (let n = 0; n < 8; n += 1) on(a, (store) => store.putDocument(epic, "rules", `text ${n}`, { author: "agent" }));
      await sync(a, b);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      expectSame(a, b, fresh);
      for (const machine of [a, b, fresh]) {
        expect(on(machine, (store) => store.getDocument(epic, "rules")), machine.label).toMatchObject({ revision: 12, title: null });
      }
    }
  }, 60_000);
});

describe("the experiment turned off on every device", () => {
  it("still replicates a retraction written before it was, and keeps it hidden", async () => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    await sync(a, b);
    const { epic, child } = await world(a, b);
    on(a, (store) => store.retractDocument(epic, "rules", { reason: "r", ...PERSON }, "vp"));
    on(a, (store) => store.setSetting("labs.retraction", false, "vp", { via: "settings" }));
    await sync(a, b);
    expect(on(b, (store) => store.labFlagState("retraction").effective)).toBe(false);
    expect(on(b, (store) => store.listDocuments(epic))).toEqual([]);
    expect(bodies(b, child)).toEqual([]);
    expect(code(() => on(b, (store) => store.restoreDocument(epic, "rules", PERSON, "vp")))).toBe("feature_off");
    expectSame(a, b);
  }, 60_000);
});
