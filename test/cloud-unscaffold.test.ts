/**
 * Undoing a scaffold on several devices (`src/core/unscaffold.ts`, `design/sync.md`,
 * "Retractions"): every device holds the same idea, the same voided tasks and the same scaffold
 * made again, whichever way it learned of them, and one that hydrated from a snapshot can undo
 * what another scaffolded. Two devices that act offline still make one task per row and settle on
 * one number, with nothing left to decide.
 */
import { afterEach, describe, expect, it } from "vitest";
import { listConflicts } from "../src/core/cloud/conflicts.js";
import type { PlanPatch } from "../src/core/plan-sections.js";
import { voidConflictSql } from "../src/core/visibility.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";

const REPO = "5eed0000-0000-4000-8000-000000000867";
const PERSON = { person: { via: "cli" } } as const;
const VP = "Ada Person";
const PLAN: PlanPatch = {
  goal: "Checkout as a product.",
  breakdown: [
    { key: "1", title: "Spike", estimate: "1h", dependsOn: [], acceptance: "Written" },
    { key: "2", title: "Limits", estimate: "1h", dependsOn: ["1"], acceptance: null },
  ],
  acceptance: ["It works"],
};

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
  for (const machine of machines) await machine.sync();
}

/** Run a write on a machine, at an instant no earlier write shares. */
function on<T>(machine: Machine, write: (store: Machine["store"]) => T): T {
  machine.use();
  const until = Date.now() + 2;
  while (Date.now() < until) {
    /* a millisecond or two */
  }
  return write(machine.store);
}

const scaffold = (machine: Machine, id: string) => on(machine, (store) => store.plan().scaffold(id, store.plan().scaffoldPreview(id).fingerprint, VP, PERSON));
const undo = (machine: Machine, id: string) => on(machine, (store) => store.unscaffolds().unscaffold(id, { reason: "wrong breakdown" }, VP, PERSON));

/** An idea with a shaped sub-idea, both ready to scaffold, on a machine with the experiment on. */
function build(machine: Machine): { root: string; child: string } {
  return on(machine, (store) => {
    store.setSetting("labs.retraction", true, VP, PERSON.person);
    const plan = store.plan();
    plan.upgradeRecords();
    const root = plan.capture({ title: "Checkout", plan: PLAN }, "agent").id;
    const child = plan.capture({ title: "Keys", plan: PLAN, parent: root }, "agent").id;
    for (const id of [root, child]) plan.update(id, { maturity: "shaped" }, VP, PERSON);
    plan.update(root, { horizon: plan.view().horizons[0]!.id }, VP, PERSON);
    return { root, child };
  });
}

const rowOf = (machine: Machine, id: string) =>
  machine.db.prepare(`SELECT identifier, kind, status, status_version, derived_status, started_at, cancelled_at, acceptance_criteria, plan_idea_number, plan_ticket_number,
      plan_horizon_id, scaffold_generation, scaffold_promoted, updated_at FROM issues WHERE id = ?`).get(id) as Record<string, unknown>;
const tasksOf = (machine: Machine, id: string) => machine.store.listIssues({ parent: id, includeResolved: true }).filter((issue) => issue.kind === "task");
const everyTask = (machine: Machine) => machine.db.prepare("SELECT id, origin_id, voided_at IS NOT NULL AS voided FROM issues WHERE origin_kind = 'plan-row' ORDER BY origin_id").all() as Array<{ id: string; origin_id: string; voided: number }>;
const membersOf = (machine: Machine) => machine.db.prepare("SELECT issue_id, milestone_id FROM plan_members ORDER BY issue_id").all();
const unresolved = (machine: Machine) => listConflicts(machine.db).map((conflict) => `${conflict.entity} ${conflict.field}`);

function expectSame(writer: Machine, ...others: Machine[]): void {
  for (const other of others) {
    // Two devices that make one edge each keep the instant they made it, as for any scaffold.
    const found = differences(other.label, stateOf(writer.db), stateOf(other.db)).filter((line) => !/: relations\[.*\]\.created_at /.test(line));
    expect(found).toEqual([]);
    expect(membersOf(other), other.label).toEqual(membersOf(writer));
  }
}

for (const fold of ["service", "tail"] as const) {
  describe(`an undone scaffold on several devices (${fold} fold)`, () => {
    const options = fold === "tail" ? { maxSnapshotFoldOps: 3 } : {};

    it("reads the same everywhere, undone by a device that hydrated and scaffolded again by another", async () => {
      const machines = start(options);
      const [a, b] = [machines.machine("a"), machines.machine("b")];
      const { root, child } = build(a);
      await sync(a, b);
      scaffold(a, root);
      const epic = a.store.getIssue(root).identifier;
      const number = rowOf(a, root).plan_idea_number;
      await sync(a, b);
      const joined = machines.machine("joined");
      await sync(joined);
      // Whose promotion it was travels, tail and snapshot alike.
      for (const machine of [a, b, joined]) for (const id of [root, child]) expect(rowOf(machine, id), machine.label).toMatchObject({ kind: "epic", scaffold_promoted: 1, scaffold_generation: null });

      const old = tasksOf(joined, root);
      expect(undo(joined, root).records).toHaveLength(4);
      await sync(joined, a, b);
      const later = machines.machine("later");
      await sync(later);
      for (const machine of [joined, a, b, later]) {
        expect(rowOf(machine, root), machine.label).toEqual(rowOf(joined, root));
        expect(rowOf(machine, root), machine.label).toMatchObject({
          identifier: number, kind: "idea", status: "backlog", derived_status: null, acceptance_criteria: null,
          plan_idea_number: null, plan_ticket_number: epic, scaffold_generation: 1, scaffold_promoted: 0,
        });
        expect(rowOf(machine, child), machine.label).toMatchObject({ kind: "idea", scaffold_generation: 1 });
        expect(tasksOf(machine, root), machine.label).toEqual([]);
        expect(machine.store.retractedDocuments(root).map((doc) => doc.key), machine.label).toEqual(["plan"]);
        // By either number, on a device that never saw the number move too.
        expect(machine.store.getIssue(epic).id, machine.label).toBe(root);
        on(machine, (store) => expect(() => store.voids().restore(old[0]!.id, VP, PERSON)).toThrow(/is an idea again and holds no tickets/));
      }
      expectSame(joined, a, b, later);
      // The tail narrates it; a snapshot has no events.
      for (const machine of [a, b]) {
        expect(machine.store.listEvents(0, 5000).filter((event) => event.kind === "idea_unscaffolded").map((event) => event.issueId).sort(), machine.label).toEqual([root, child].sort());
      }

      scaffold(later, root);
      await sync(later, a, b, joined);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      for (const machine of [later, a, b, joined, fresh]) {
        expect(rowOf(machine, root), machine.label).toMatchObject({ identifier: epic, kind: "epic", plan_idea_number: number, scaffold_generation: 1, scaffold_promoted: 1, acceptance_criteria: '["It works"]' });
        expect(tasksOf(machine, root).map((task) => task.originId!.endsWith("#g1")), machine.label).toEqual([true, true]);
        expect(machine.store.getDocument(root, "plan").body, machine.label).toContain("Checkout as a product.");
        expect(unresolved(machine), machine.label).toEqual([]);
        // The epic is the same record under the number it had, so nobody's write through it is stopped.
        on(machine, (store) => {
          expect(store.writeTarget(epic).id).toBe(root);
          expect(store.writeTarget(String(number)).id).toBe(root);
        });
      }
      expectSame(later, a, b, joined, fresh);
    }, 120_000);

    it("two devices that scaffold it again offline make one task per row, under one number", async () => {
      const machines = start(options);
      const [a, b] = [machines.machine("a"), machines.machine("b")];
      const { root } = build(a);
      scaffold(a, root);
      const epic = a.store.getIssue(root).identifier;
      await sync(a, b);
      undo(a, root);
      await sync(a, b);
      scaffold(a, root);
      scaffold(b, root);
      await sync(a, b, a, b);
      const joined = machines.machine("joined");
      await sync(joined);
      for (const machine of [a, b, joined]) {
        expect(rowOf(machine, root), machine.label).toMatchObject({ identifier: epic, kind: "epic", scaffold_generation: 1 });
        const made = everyTask(machine);
        expect(made.filter((task) => !task.voided).map((task) => task.origin_id.includes("#g1")), machine.label).toEqual([true, true, true, true]);
        expect(made, machine.label).toHaveLength(8);
        expect(unresolved(machine), machine.label).toEqual([]);
      }
      expectSame(a, b, joined);
    }, 120_000);

    it("two devices that undo it offline hold one idea, and only disagree about whose void of its tasks it was", async () => {
      const machines = start(options);
      const [a, b] = [machines.machine("a"), machines.machine("b")];
      const { root, child } = build(a);
      scaffold(a, root);
      await sync(a, b);
      undo(a, root);
      undo(b, root);
      await sync(a, b, a);
      const joined = machines.machine("joined");
      await sync(joined);
      for (const machine of [a, b, joined]) {
        for (const id of [root, child]) expect(rowOf(machine, id), machine.label).toEqual(rowOf(a, id));
        expect(rowOf(machine, root), machine.label).toMatchObject({ kind: "idea", scaffold_generation: 1 });
        expect(tasksOf(machine, root), machine.label).toEqual([]);
        expect(machine.store.retractedDocuments(root), machine.label).toHaveLength(1);
        // As for any record voided on two devices: hidden on both, and the reason is a person's to pick.
        expect(new Set(unresolved(machine)), machine.label).toEqual(new Set(machine === joined ? [] : ["issue voided_at"]));
      }
    }, 90_000);

    it("keeps an undone epic an epic everywhere when no scaffold is known to have made it one", async () => {
      const machines = start(options);
      const [a, b] = [machines.machine("a"), machines.machine("b")];
      const { root } = build(a);
      scaffold(a, root);
      a.db.prepare("UPDATE issues SET scaffold_promoted = NULL").run();
      const epic = a.store.getIssue(root).identifier;
      undo(a, root);
      await sync(a, b);
      const joined = machines.machine("joined");
      await sync(joined);
      for (const machine of [a, b, joined]) expect(rowOf(machine, root), machine.label).toMatchObject({ identifier: epic, kind: "epic", status: "backlog", scaffold_generation: 1, acceptance_criteria: null });
    }, 90_000);
  });
}

describe("a scaffold one device undoes while another works on it", () => {
  it("shows the claimed task instead of hiding it, and undoes the rest", async () => {
    const machines = start();
    const [a, b] = [machines.machine("a"), machines.machine("b")];
    const { root } = build(a);
    scaffold(a, root);
    await sync(a, b);
    const [first, second] = tasksOf(b, root);
    undo(a, root);
    on(b, (store) => store.checkoutIssue(first!.id, "bot"));
    await sync(a, b, a);
    const conflict = (machine: Machine, id: string) => (machine.db.prepare(`SELECT ${voidConflictSql(machine.db)} AS hit FROM issues WHERE id = ?`).get(id) as { hit: number }).hit;
    for (const machine of [a, b]) {
      expect([conflict(machine, first!.id), conflict(machine, second!.id)], machine.label).toEqual([1, 0]);
      expect(rowOf(machine, root), machine.label).toMatchObject({ kind: "idea", scaffold_generation: 1 });
    }
  }, 60_000);

  it("undoes the tasks another device added to it meanwhile, when it is undone again", async () => {
    const machines = start();
    const [a, b] = [machines.machine("a"), machines.machine("b")];
    const { root } = build(a);
    scaffold(a, root);
    await sync(a, b);
    undo(a, root);
    on(b, (store) => store.plan().update(root, { plan: { breakdown: [...PLAN.breakdown!, { key: "3", title: "Late", estimate: "1h", dependsOn: [], acceptance: "Late" }] } }, VP, PERSON));
    scaffold(b, root);
    await sync(a, b, a);
    const late = tasksOf(a, root);
    expect(late.map((task) => task.title)).toEqual(["3 Late"]);
    expect(undo(a, root).records.map((record) => record.id)).toEqual(late.map((task) => task.id));
    await sync(a, b);
    for (const machine of [a, b]) {
      expect(rowOf(machine, root), machine.label).toMatchObject({ kind: "idea", scaffold_generation: 2 });
      expect(tasksOf(machine, root), machine.label).toEqual([]);
    }
  }, 60_000);
});
