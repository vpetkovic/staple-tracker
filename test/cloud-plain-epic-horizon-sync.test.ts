/**
 * A plain epic's horizon travels as the epic's own `planHorizonId` field: no new entity and no
 * migration. The device that pulls it, and one that hydrates from the snapshot, derive the same
 * membership (the epic in the horizon), so its tasks read the same ◇ everywhere. A later edit of
 * the epic from another device, which names no plan field, leaves the horizon where it is.
 */
import { afterEach, describe, expect, it } from "vitest";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

const REPO = "5eed0000-0000-4000-8000-0000000001b7";
const PERSON = { person: { via: "cli" } } as const;

let fleet: Fleet | null = null;
afterEach(() => {
  fleet?.close();
  fleet = null;
});

/** What a device reads: the epic's horizon field, the horizon's members, and the task's ◇. */
function reading(machine: Machine, epic: string, task: string, horizon: string) {
  machine.use();
  const plan = machine.store.plan();
  const taskId = machine.store.getIssue(task).id;
  return {
    scheduled: plan.epicHorizon(epic).horizon?.id ?? null,
    members: machine.store.milestones().get(horizon).members.map((m) => m.identifier),
    taskHorizon: plan.horizonsOf([taskId]).get(taskId)?.id ?? null,
  };
}

describe("a plain epic's horizon across devices", () => {
  it("derives the same membership on the device that pulls it and on one that hydrates, and survives another device's edit", async () => {
    const server = new FakeSyncServer({ repositoryId: REPO });
    fleet = new Fleet(server, REPO);
    const a = fleet.machine("a");
    a.store.plan().upgradeRecords();
    const next = a.store.plan().view().horizons[1]!;
    const epic = a.store.createIssue({ title: "Checkout redesign", kind: "epic" });
    const task = a.store.createIssue({ title: "Card form", parent: epic.identifier });
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();

    a.use();
    a.store.plan().scheduleEpic(epic.identifier, next.id, "vp", PERSON);
    await a.sync();
    b.use();
    await b.sync();
    const expected = { scheduled: next.id, members: [epic.identifier], taskHorizon: next.id };
    expect(reading(a, epic.identifier, task.identifier, next.id)).toEqual(expected);
    expect(reading(b, epic.identifier, task.identifier, next.id)).toEqual(expected);

    // Another device edits the epic as a ticket: its payload names no plan field, so nothing moves.
    b.use();
    b.store.updateIssue(epic.id, { title: "Checkout, redesigned" }, "agent");
    await b.sync();
    a.use();
    await a.sync();
    expect(reading(a, epic.identifier, task.identifier, next.id)).toEqual(expected);

    const fresh = fleet.machine("fresh");
    await fresh.sync();
    expect(reading(fresh, epic.identifier, task.identifier, next.id)).toEqual(expected);

    // Taken off on one device, it is off on every one.
    a.use();
    a.store.plan().scheduleEpic(epic.identifier, null, "vp", PERSON);
    await a.sync();
    b.use();
    await b.sync();
    const off = { scheduled: null, members: [], taskHorizon: null };
    expect(reading(a, epic.identifier, task.identifier, next.id)).toEqual(off);
    expect(reading(b, epic.identifier, task.identifier, next.id)).toEqual(off);
  });
});
