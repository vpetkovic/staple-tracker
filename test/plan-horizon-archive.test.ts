/**
 * Archiving a horizon (migration 041, design/plan.md "Archiving a horizon"): the person is done
 * with it, so it moves to History and out of every place work is moved to, and nothing else
 * changes. It stays a listed horizon: what it carries stays carried, its members stay its members
 * and its accounting is unchanged, so nothing it delivered lands in Not scheduled. Archiving is
 * held back, with the reason, while anything keeps the horizon from being finished with; work
 * that comes back to an archived horizon shows it reopened without anyone writing the flag. Over
 * sync the flag converges with no conflict. Also here: what removing a horizon keeps, the batch
 * writes the Roadmap's bulk moves use, and the activity, milestone and research facts a plain
 * epic and an idea carry for the feature lists.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { overrideLabsEnvForTests } from "../src/core/labs-registry.js";
import { openWorkspace } from "../src/core/open.js";
import type { HorizonView, PlanStore } from "../src/core/plan-store.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError } from "../src/core/types.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { bundledCli, runBundledCli } from "./fixtures/cli-bundle.js";
import { CONTRACT_AGENT } from "./fixtures/contract-support.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

const PERSON = { person: { via: "plan_view" } } as const;

function memStore(): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  return new WorkspaceStore(db, "test", "TST");
}

function refused(fn: () => unknown): StapleError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StapleError);
    return error as StapleError;
  }
  throw new Error("expected a refusal");
}

describe("archiving a horizon, in the store", () => {
  let store: WorkspaceStore;
  let plan: PlanStore;
  beforeEach(() => {
    store = memStore();
    plan = store.plan();
    plan.clock = () => new Date("2026-11-07T12:00:00.000Z");
    plan.upgradeRecords();
  });

  const horizonOf = (id: string): HorizonView => plan.view().horizons.find((h) => h.id === id)!;
  const shaped = (title: string, horizon: string | null = null) => plan.capture({ title, maturity: "shaped", plan: READY_PLAN, horizon }, "vp", PERSON).id;

  /** A horizon whose one idea shipped: its work landed. */
  function shippedHorizon(name: string): { horizon: string; idea: string; task: string } {
    const horizon = plan.createHorizon({ name }, "vp", PERSON).id;
    const idea = shaped(`${name} work`, horizon);
    const task = store.createIssue({ title: `${name} task` });
    plan.adopt(idea, task.identifier, "agent");
    store.updateIssue(task.id, { status: "done" }, "agent");
    expect(horizonOf(horizon).state).toBe("shipped");
    return { horizon, idea, task: task.id };
  }

  it("keeps a shipped horizon's records, members and accounting, and takes it out of every move target", () => {
    const { horizon, idea, task } = shippedHorizon("Beta");
    const before = horizonOf(horizon);
    expect(before.actions.map((a) => a.id)).toEqual(["remove", "archive"]);
    expect(before).toMatchObject({ archived: false, effectivelyArchived: false, reopened: false, openWork: 0, held: 0, queued: false });
    expect(before.shippedAt).not.toBeNull();
    const after = plan.archiveHorizon(horizon, "vp", PERSON);
    expect(after).toMatchObject({ archived: true, effectivelyArchived: true, reopened: false, shipped: true, memberCount: before.memberCount, units: before.units, records: before.records, percent: before.percent });
    expect(after.actions.map((a) => a.id)).toEqual(["remove", "rename", "unarchive"]);
    // Still the horizon that carries its idea: nothing lands in Not scheduled.
    expect(plan.ideaView(idea)).toMatchObject({ horizonId: horizon, carriedBy: horizon, state: "shipped" });
    expect(plan.horizonsOf([task]).get(task)?.id).toBe(horizon);
    expect(store.milestones().get(horizon).members.map((m) => m.issueId)).toEqual([task]);
    // No place to move work to.
    expect(plan.horizonChoices().map((h) => h.id)).not.toContain(horizon);
    expect(refused(() => plan.update(shaped("Late addition"), { horizon }, "vp", PERSON)).message).toMatch(/is archived\. Unarchive the horizon first/);
    expect(refused(() => plan.capture({ title: "Captured onto it", maturity: "shaped", plan: READY_PLAN, horizon }, "vp", PERSON)).message).toMatch(/Unarchive the horizon first/);
    const epic = store.createIssue({ title: "Loose epic", kind: "epic" });
    expect(refused(() => plan.scheduleEpic(epic.identifier, horizon, "vp", PERSON)).message).toMatch(/Unarchive the horizon first/);
    // The stored flag, journaled as the issue field `planArchived`.
    expect((store.db.prepare("SELECT plan_archived FROM issues WHERE id = ?").get(horizon) as { plan_archived: number | null }).plan_archived).toBe(1);
  });

  it("archives an empty planned horizon, and restores it to the Roadmap", () => {
    const horizon = plan.createHorizon({ name: "Someday" }, "vp", PERSON).id;
    expect(horizonOf(horizon).actions.map((a) => a.id)).toEqual(["rename", "date", "reorder", "run", "remove", "archive"]);
    expect(plan.archiveHorizon(horizon, "vp", PERSON)).toMatchObject({ state: "planned", archived: true, effectivelyArchived: true, memberCount: 0 });
    expect(refused(() => plan.archiveHorizon(horizon, "vp", PERSON)).message).toMatch(/is archived already/);
    expect(plan.unarchiveHorizon(horizon, "vp", PERSON)).toMatchObject({ archived: false, effectivelyArchived: false });
    expect(refused(() => plan.unarchiveHorizon(horizon, "vp", PERSON)).message).toMatch(/is not archived/);
    expect(plan.horizonChoices().map((h) => h.id)).toContain(horizon);
  });

  it("lets a record another device put on an archived horizon stay there: a write that does not move it is no refusal", () => {
    const horizon = plan.createHorizon({ name: "Archived early" }, "vp", PERSON).id;
    plan.archiveHorizon(horizon, "vp", PERSON);
    const idea = shaped("Scheduled offline");
    store.db.prepare("UPDATE issues SET plan_horizon_id = ? WHERE id = ?").run(horizon, idea);
    expect(() => plan.update(idea, { horizon }, "vp", PERSON)).not.toThrow();
    expect(horizonOf(horizon)).toMatchObject({ archived: true, held: 1, reopened: true, effectivelyArchived: false });
  });

  it("is the person's: an agent is refused archiving and restoring", () => {
    const horizon = plan.createHorizon({ name: "Agents" }, "vp", PERSON).id;
    expect(refused(() => plan.archiveHorizon(horizon, "agent")).message).toMatch(/the person's call/);
    plan.archiveHorizon(horizon, "vp", PERSON);
    expect(refused(() => plan.unarchiveHorizon(horizon, "agent")).message).toMatch(/the person's call/);
  });

  it("refuses an active horizon, and holds a planned one back while an idea on it is not shipped or its close waits for approval", () => {
    const active = plan.createHorizon({ name: "Busy" }, "vp", PERSON).id;
    const idea = shaped("Busy work", active);
    plan.adopt(idea, store.createIssue({ title: "Open task" }).identifier, "agent");
    expect(horizonOf(active).state).toBe("active");
    expect(horizonOf(active).actions.map((a) => a.id)).not.toContain("archive");
    expect(refused(() => plan.archiveHorizon(active, "vp", PERSON)).message).toMatch(/is active; it cannot be archived while it holds open work/);

    const held = plan.createHorizon({ name: "Held" }, "vp", PERSON).id;
    shaped("Not built yet", held);
    const view = horizonOf(held);
    expect(view).toMatchObject({ state: "planned", held: 1 });
    expect(view.actions.find((a) => a.id === "archive")?.disabledReason).toMatch(/An idea on it is not shipped yet/);
    expect(refused(() => plan.archiveHorizon(held, "vp", PERSON)).message).toMatch(/cannot be archived yet\. An idea on it is not shipped yet/);

    const gated = plan.createHorizon({ name: "Gated" }, "vp", PERSON).id;
    store.db.prepare("UPDATE issues SET gate_state = 'pending' WHERE id = ?").run(gated);
    expect(horizonOf(gated).actions.find((a) => a.id === "archive")?.disabledReason).toMatch(/waits for the person's approval/);
    expect(refused(() => plan.archiveHorizon(gated, "vp", PERSON)).message).toMatch(/waits for the person's approval/);
  });

  it("holds a queued horizon back: take it off the queue first", () => {
    const horizon = plan.createHorizon({ name: "Queued" }, "vp", PERSON).id;
    store.db.prepare("INSERT INTO queue_entries (issue_id, rank, added_by, added_at) VALUES (?, 1024, 'vp', '2026-11-07T00:00:00.000Z')").run(horizon);
    const view = horizonOf(horizon);
    expect(view.queued).toBe(true);
    expect(view.actions.find((a) => a.id === "archive")?.disabledReason).toBe("It is in the queue; take it off the queue before archiving.");
    expect(refused(() => plan.archiveHorizon(horizon, "vp", PERSON)).message).toMatch(/take it off the queue before archiving/);
  });

  it("counts an open plain epic scheduled on it as its open work even when a person also put it in a plain milestone", () => {
    const horizon = plan.createHorizon({ name: "Epic home" }, "vp", PERSON).id;
    const epic = store.createIssue({ title: "Running epic", kind: "epic" });
    const task = store.createIssue({ title: "Its task", parent: epic.identifier });
    plan.scheduleEpic(epic.identifier, horizon, "vp", PERSON);
    const milestone = store.milestones().create({ title: "Polish" }, "vp") as { milestone: { identifier: string } };
    store.milestones().addMember(milestone.milestone.identifier, epic.id, {}, "vp");
    store.updateIssue(task.id, { status: "in_progress", assignee: "codex" }, "agent");
    // The hand placement wins for membership, but the epic is still this horizon's open work.
    expect(store.milestones().get(horizon).members.map((m) => m.issueId)).toEqual([]);
    const view = horizonOf(horizon);
    expect(view).toMatchObject({ state: "active", openWork: 1 });
    expect(view.actions.map((a) => a.id)).not.toContain("archive");
    expect(refused(() => plan.archiveHorizon(horizon, "vp", PERSON)).message).toMatch(/is active; it cannot be archived while it holds open work/);
    // Removing it is refused for the same work.
    expect(refused(() => plan.removeHorizon(horizon, "vp", PERSON)).message).toMatch(/holds open work/);
    // Its work landing settles it: planned, and Archive is offered again.
    store.updateIssue(task.id, { status: "done" }, "agent");
    store.updateIssue(epic.id, { status: "done" }, "agent");
    expect(horizonOf(horizon).openWork).toBe(0);
    expect(horizonOf(horizon).actions.map((a) => a.id)).toContain("archive");
  });

  it("is not finished with while queued or waiting for approval: an archived horizon then reads reopened", () => {
    const queued = plan.createHorizon({ name: "Queued later" }, "vp", PERSON).id;
    plan.archiveHorizon(queued, "vp", PERSON);
    expect(horizonOf(queued)).toMatchObject({ effectivelyArchived: true, reopened: false });
    store.db.prepare("INSERT INTO queue_entries (issue_id, rank, added_by, added_at) VALUES (?, 2048, 'vp', '2026-11-07T00:00:00.000Z')").run(queued);
    expect(horizonOf(queued)).toMatchObject({ archived: true, queued: true, effectivelyArchived: false, reopened: true });

    const gated = plan.createHorizon({ name: "Gated later" }, "vp", PERSON).id;
    plan.archiveHorizon(gated, "vp", PERSON);
    store.db.prepare("UPDATE issues SET gate_state = 'pending' WHERE id = ?").run(gated);
    expect(horizonOf(gated)).toMatchObject({ archived: true, awaitingApproval: true, effectivelyArchived: false, reopened: true });
  });

  it("shows an archived horizon reopened when work comes back to it, and never writes the flag", () => {
    const { horizon } = shippedHorizon("Reopens");
    plan.archiveHorizon(horizon, "vp", PERSON);
    // A member put there by hand, as another device or a person in Milestones may.
    const late = store.createIssue({ title: "A late fix" });
    store.milestones().addMember(horizon, late.id, {}, "vp");
    const view = horizonOf(horizon);
    expect(view).toMatchObject({ archived: true, effectivelyArchived: false, reopened: true, state: "active", openWork: 1 });
    expect(view.actions.map((a) => a.id)).toEqual(["rename", "date", "reorder", "queue", "run", "unarchive"]);
    expect((store.db.prepare("SELECT plan_archived FROM issues WHERE id = ?").get(horizon) as { plan_archived: number }).plan_archived).toBe(1);
    // Its work landing settles it again: archived and finished with.
    store.updateIssue(late.id, { status: "done" }, "agent");
    expect(horizonOf(horizon)).toMatchObject({ effectivelyArchived: true, reopened: false });
  });

  it("renames an archived horizon so its name is free, and keeps names unique across archived ones", () => {
    const { horizon } = shippedHorizon("Launch");
    plan.archiveHorizon(horizon, "vp", PERSON);
    expect(refused(() => plan.createHorizon({ name: "Launch" }, "vp", PERSON)).message).toMatch(/already named Launch/);
    plan.updateHorizon(horizon, { name: "Launch (2026)" }, "vp", PERSON);
    expect(plan.createHorizon({ name: "Launch" }, "vp", PERSON).name).toBe("Launch");
    expect(horizonOf(horizon).name).toBe("Launch (2026)");
  });

  it("keeps what a removed horizon delivered on it, and unschedules only what it had not", () => {
    const { horizon, idea } = shippedHorizon("Old");
    const waiting = plan.capture({ title: "Still exploring", maturity: "exploring", horizon }, "vp", PERSON).id;
    const dropped = shaped("Dropped one", horizon);
    plan.update(dropped, { maturity: "dropped" }, "vp", PERSON);
    plan.removeHorizon(horizon, "vp", PERSON);
    const column = (id: string) => (store.db.prepare("SELECT plan_horizon_id FROM issues WHERE id = ?").get(id) as { plan_horizon_id: string | null }).plan_horizon_id;
    expect(column(idea)).toBe(horizon);
    expect(column(dropped)).toBe(horizon);
    expect(column(waiting)).toBeNull();
    // The plan reads a removed horizon as none, so the shipped idea is shipped without a horizon.
    expect(plan.ideaView(idea)).toMatchObject({ horizonId: null, state: "shipped" });
  });

  it("moves many ideas and plain epics at once, each held to its own state, and says what it left", () => {
    const next = plan.view().horizons[1]!.id;
    const a = shaped("First");
    const b = shaped("Second");
    const raw = plan.capture({ title: "Raw thought" }, "agent").id;
    const epic = store.createIssue({ title: "Plain", kind: "epic" });
    const done = store.createIssue({ title: "Finished", kind: "epic" });
    store.updateIssue(done.id, { status: "done" }, "agent");
    const result = plan.bulkSchedule([a, b, epic.identifier, raw, done.identifier, a], next, "vp", PERSON);
    expect(result.done).toEqual([a, b, epic.id]);
    expect(result.refused.map((r) => r.ref)).toEqual([raw, done.identifier]);
    expect(result.refused[0]!.message).toMatch(/is raw; it cannot be scheduled/);
    expect(result.refused[1]!.message).toMatch(/a finished epic keeps the horizon it finished on/);
    expect(plan.ideaView(a).horizonId).toBe(next);
    expect(plan.epicHorizon(epic.identifier).horizon?.id).toBe(next);
    // Off every horizon: Not scheduled.
    expect(plan.bulkSchedule([a, epic.identifier], null, "vp", PERSON).done).toEqual([a, epic.id]);
    expect(plan.ideaView(a).horizonId).toBeNull();
    // The person's; an archived target and an empty batch refuse before anything moves.
    expect(refused(() => plan.bulkSchedule([b], null, "agent")).message).toMatch(/the person's call/);
    const archived = plan.createHorizon({ name: "Archived" }, "vp", PERSON).id;
    plan.archiveHorizon(archived, "vp", PERSON);
    expect(refused(() => plan.bulkSchedule([b], archived, "vp", PERSON)).message).toMatch(/Unarchive the horizon first/);
    expect(plan.ideaView(b).horizonId).toBe(next);
    expect(refused(() => plan.bulkSchedule([], next, "vp", PERSON)).message).toMatch(/needs the ideas or epics to move/);
  });

  it("names one issue once however it is spelled, and counts what is already there as unchanged, not moved", () => {
    const next = plan.view().horizons[1]!.id;
    const a = shaped("Spelled twice");
    const epic = store.createIssue({ title: "Epic spelled twice", kind: "epic" });
    const first = plan.bulkSchedule([epic.id, epic.identifier, a], next, "vp", PERSON);
    expect(first).toEqual({ done: [epic.id, a], unchanged: [], refused: [] });
    const again = plan.bulkSchedule([a, epic.identifier], next, "vp", PERSON);
    expect(again).toEqual({ done: [], unchanged: [a, epic.id], refused: [] });
    // Nothing was written for them: no new schedule event.
    const events = () => (store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind IN ('idea_updated', 'epic_scheduled')").get() as { n: number }).n;
    const before = events();
    plan.bulkSchedule([a, epic.id], next, "vp", PERSON);
    expect(events()).toBe(before);
    // A plain epic is refused where the caller says the unified workflow is off.
    const off = plan.bulkSchedule([epic.id, a], null, "vp", { ...PERSON, plainEpics: false });
    expect(off.done).toEqual([a]);
    expect(off.refused).toEqual([{ ref: epic.id, message: expect.stringMatching(/is a plain epic .*unified workflow, which is off/) }]);
    // A ref that names nothing is refused, the rest go ahead.
    expect(plan.bulkSchedule(["NOPE-999", a], next, "vp", PERSON).refused.map((r) => r.ref)).toEqual(["NOPE-999"]);
  });

  it("archives the visible horizons an Archive all names, and says which it held back", () => {
    const empty = plan.createHorizon({ name: "Empty" }, "vp", PERSON).id;
    const held = plan.createHorizon({ name: "Still held" }, "vp", PERSON).id;
    shaped("Unbuilt", held);
    const result = plan.archiveHorizons([empty, held], "vp", PERSON);
    expect(result.done).toEqual([empty]);
    expect(result.refused).toEqual([{ ref: held, message: expect.stringMatching(/not shipped yet/) }]);
    // Nothing it did not name.
    expect(plan.view().horizons.filter((h) => h.archived).map((h) => h.id)).toEqual([empty]);
  });

  it("says where a plain epic's work stands: underway and on what, moving, its milestone, research-only, and Schedule held back once finished", () => {
    const epic = store.createIssue({ title: "Checkout", kind: "epic" });
    const idle = store.createIssue({ title: "Idle task", parent: epic.identifier });
    const busy = store.createIssue({ title: "Busy task", parent: epic.identifier });
    const feature = () => plan.plainEpics().find((f) => f.id === epic.id)!;
    expect(feature()).toMatchObject({ underway: false, activeWork: null, milestone: null, researchOnly: false });
    expect(feature().actions).toEqual([{ id: "schedule", label: "Schedule on a horizon", who: "person" }]);
    store.updateIssue(busy.id, { status: "in_progress", assignee: "claude" }, "agent");
    expect(feature()).toMatchObject({ underway: true, moving: true, activeWork: { ref: busy.identifier, agent: "claude", status: "in_progress" } });
    expect(feature().lastActivityAt >= store.getIssue(busy.id).updatedAt).toBe(true);
    // Edited lately, nothing underway: moving, not underway.
    store.updateIssue(busy.id, { status: "todo" }, "agent");
    store.updateIssue(idle.id, { title: "Idle task, renamed" }, "agent");
    expect(feature()).toMatchObject({ underway: false, moving: true, activeWork: null });
    // Long quiet: neither.
    plan.clock = () => new Date("2027-06-01T00:00:00.000Z");
    expect(feature()).toMatchObject({ underway: false, moving: false });
    plan.clock = () => new Date("2026-11-07T12:00:00.000Z");

    // In a plain milestone by hand: the milestone it is in, apart from any horizon.
    const milestone = store.milestones().create({ title: "Q1 polish" }, "vp") as { milestone: { id: string; identifier: string } };
    store.milestones().addMember(milestone.milestone.identifier, epic.id, {}, "vp");
    expect(feature().milestone).toEqual({ id: milestone.milestone.id, identifier: milestone.milestone.identifier, title: "Q1 polish" });

    // Linked to an idea only as research.
    const spike = store.createIssue({ title: "Passkey spike", kind: "epic" });
    const idea = plan.capture({ title: "Passkeys" }, "agent").id;
    plan.adopt(idea, spike.identifier, "agent", { purpose: "exploration" });
    expect(plan.plainEpics().find((f) => f.id === spike.id)).toMatchObject({ researchOnly: true });

    // Finished: Schedule is held back with the reason.
    const done = store.createIssue({ title: "Shipped epic", kind: "epic" });
    store.updateIssue(done.id, { status: "done" }, "agent");
    expect(plan.plainEpics().find((f) => f.id === done.id)!.actions[0]!.disabledReason).toMatch(/a finished epic keeps the horizon it finished on/);
  });

  it("names the checked-out ticket over a more recent unclaimed one, and inherits research and milestone from an epic above", () => {
    const epic = store.createIssue({ title: "Two tasks", kind: "epic" });
    const claimed = store.createIssue({ title: "Claimed", parent: epic.identifier });
    const unclaimed = store.createIssue({ title: "Unclaimed", parent: epic.identifier });
    store.checkoutIssue(claimed.identifier, "claude");
    store.updateIssue(unclaimed.id, { status: "in_progress", assignee: "codex" }, "agent");
    expect(store.getIssue(unclaimed.id).updatedAt >= store.getIssue(claimed.id).updatedAt).toBe(true);
    expect(plan.plainEpics().find((f) => f.id === epic.id)!.activeWork).toMatchObject({ ref: claimed.identifier, agent: "claude" });

    const parent = store.createIssue({ title: "Research parent", kind: "epic" });
    const child = store.createIssue({ title: "Research child", kind: "epic", parent: parent.identifier });
    const idea = plan.capture({ title: "Explored" }, "agent").id;
    plan.adopt(idea, parent.identifier, "agent", { purpose: "exploration" });
    const milestone = store.milestones().create({ title: "Spikes" }, "vp") as { milestone: { id: string; identifier: string } };
    store.milestones().addMember(milestone.milestone.identifier, parent.id, {}, "vp");
    const childFeature = plan.plainEpics().find((f) => f.id === child.id)!;
    expect(childFeature).toMatchObject({ researchOnly: true, parentId: parent.id, milestone: { id: milestone.milestone.id, title: "Spikes" } });
  });

  it("says where an idea's work stands, its sub-ideas' included", () => {
    const parent = shaped("Parent idea");
    const child = plan.capture({ title: "Child idea", maturity: "shaped", plan: READY_PLAN, parent }, "vp", PERSON).id;
    const task = store.createIssue({ title: "Child work" });
    plan.adopt(child, task.identifier, "agent");
    expect(plan.ideaView(parent)).toMatchObject({ underway: false, activeWork: null });
    store.checkoutIssue(task.identifier, "codex");
    expect(plan.ideaView(child)).toMatchObject({ underway: true, moving: true, activeWork: { ref: task.identifier, agent: "codex" } });
    expect(plan.ideaView(parent)).toMatchObject({ underway: true, activeWork: { ref: task.identifier } });
  });
});

describe("the archive flag over sync", () => {
  const REPO = "5eed0000-0000-4000-8000-000000000041";
  let fleet: Fleet | null = null;
  afterEach(() => {
    fleet?.close();
    fleet = null;
  });
  const conflicts = (machine: Machine): unknown[] => machine.db.prepare("SELECT field FROM sync_conflicts WHERE resolved_at IS NULL").all();
  const reading = (machine: Machine, horizon: string) => {
    machine.use();
    const view = machine.store.plan().view().horizons.find((h) => h.id === horizon)!;
    return { archived: view.archived, effectivelyArchived: view.effectivelyArchived, reopened: view.reopened, members: view.memberCount };
  };
  async function both(a: Machine, b: Machine): Promise<void> {
    for (let round = 0; round < 2; round += 1) {
      for (const machine of [a, b]) {
        machine.use();
        await machine.sync();
      }
    }
  }

  for (const fold of ["service", "tail"] as const) {
    it(`two devices archiving one horizon offline converge with no conflict, and a fresh device reads it archived (${fold} fold)`, async () => {
      const server = new FakeSyncServer({ repositoryId: REPO, ...(fold === "tail" ? { maxSnapshotFoldOps: 3 } : {}) });
      fleet = new Fleet(server, REPO);
      const a = fleet.machine("a");
      a.store.plan().upgradeRecords();
      const horizon = a.store.plan().createHorizon({ name: "Done with" }, "vp", PERSON).id;
      await a.sync();
      const b = fleet.machine("b");
      await b.sync();
      a.use();
      a.store.plan().archiveHorizon(horizon, "vp", PERSON);
      b.use();
      b.store.plan().archiveHorizon(horizon, "vp", PERSON);
      await both(a, b);
      const archived = { archived: true, effectivelyArchived: true, reopened: false, members: 0 };
      expect(reading(a, horizon)).toEqual(archived);
      expect(reading(b, horizon)).toEqual(archived);
      expect(conflicts(a)).toEqual([]);
      expect(conflicts(b)).toEqual([]);
      const fresh = fleet.machine("fresh");
      await fresh.sync();
      expect(reading(fresh, horizon)).toEqual(archived);
    });
  }

  it("reads reopened on every device when one archives and another adds work offline, and keeps the flag", async () => {
    const server = new FakeSyncServer({ repositoryId: REPO });
    fleet = new Fleet(server, REPO);
    const a = fleet.machine("a");
    a.store.plan().upgradeRecords();
    const horizon = a.store.plan().createHorizon({ name: "Finished" }, "vp", PERSON).id;
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();
    a.use();
    a.store.plan().archiveHorizon(horizon, "vp", PERSON);
    b.use();
    const task = b.store.createIssue({ title: "A fix found later" });
    b.store.milestones().addMember(horizon, task.id, {}, "vp");
    await both(a, b);
    const reopened = { archived: true, effectivelyArchived: false, reopened: true, members: 1 };
    expect(reading(a, horizon)).toEqual(reopened);
    expect(reading(b, horizon)).toEqual(reopened);
    expect(conflicts(a)).toEqual([]);
    expect(conflicts(b)).toEqual([]);
  });
});

describe("archiving and bulk moves on the CLI and HTTP", () => {
  const WS = "arch";
  let home: string;
  let dbPath: string;
  let ui: UiHandle;
  let origin: string;

  const withStore = <T>(read: (store: ReturnType<typeof openWorkspace>["store"]) => T): T => {
    const { store } = openWorkspace(dbPath);
    try {
      return read(store);
    } finally {
      store.db.close();
    }
  };
  async function http(path: string, body: Record<string, unknown>) {
    const response = await fetch(`${origin}${path}`, {
      method: "POST",
      headers: { "x-staple-token": ui.token, "content-type": "application/json", origin },
      body: JSON.stringify({ ws: WS, actor: "ui", ...body }),
    });
    return { status: response.status, body: (await response.json()) as any };
  }
  const cli = (...args: string[]) => runBundledCli([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
  const newHorizon = (name: string) => withStore((store) => store.plan().createHorizon({ name }, "vp", PERSON));

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "staple-archive-"));
    process.env.STAPLE_HOME = home;
    process.env.NODE_NO_WARNINGS = "1";
    await bundledCli();
    const ws = initWorkspace({ global: true, slug: WS });
    dbPath = ws.dbPath;
    ws.store.plan().upgradeRecords();
    ws.store.db.close();
    expect((await runBundledCli(["config", "set", "humanName", "VP"], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT })).status).toBe(0);
    ui = startUiServer({ port: 0, hub: true });
    await once(ui.server, "listening");
    origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(() => {
    overrideLabsEnvForTests(null);
    ui?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it("archives, lists and restores a horizon on the CLI, as the person only", async () => {
    const horizon = newHorizon("Cli horizon");
    const agent = await cli("horizon", "archive", horizon.identifier);
    expect(agent.status).not.toBe(0);
    expect(agent.stderr).toMatch(/the person's call/);
    expect((await cli("horizon", "archive", horizon.identifier, "--person")).status).toBe(0);
    const listed = await cli("horizon", "ls", "--json");
    expect((JSON.parse(listed.stdout) as Array<{ id: string }>).map((h) => h.id)).not.toContain(horizon.id);
    const archived = JSON.parse((await cli("horizon", "ls", "--archived", "--json")).stdout) as Array<{ id: string; archived: boolean; effectivelyArchived: boolean }>;
    expect(archived.find((h) => h.id === horizon.id)).toMatchObject({ archived: true, effectivelyArchived: true });
    expect((await cli("horizon", "ls", "--archived")).stdout).toMatch(/Cli horizon.*archived/);
    expect((await cli("horizon", "unarchive", horizon.identifier, "--person")).status).toBe(0);
    expect((JSON.parse((await cli("horizon", "ls", "--json")).stdout) as Array<{ id: string; archived: boolean }>).find((h) => h.id === horizon.id)?.archived).toBe(false);
  }, 60_000);

  it("archives one horizon or the visible ones named, and restores one, over HTTP", async () => {
    const one = newHorizon("Http one");
    const two = newHorizon("Http two");
    const three = newHorizon("Http three");
    const single = await http("/api/plan/horizon-archive", { ref: one.id });
    expect(single.status, JSON.stringify(single.body)).toBe(200);
    expect(single.body.archived).toEqual([one.id]);
    expect((single.body.plan.horizons as Array<{ id: string; archived: boolean }>).find((h) => h.id === one.id)?.archived).toBe(true);
    // One horizon named alone is refused as any write is.
    const again = await http("/api/plan/horizon-archive", { ref: one.id });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/is archived already/);
    const many = await http("/api/plan/horizon-archive", { refs: [two.id, three.identifier, one.id] });
    expect(many.status).toBe(200);
    expect(many.body.archived).toEqual([two.id, three.id]);
    expect(many.body.refused).toEqual([{ ref: one.id, message: expect.stringMatching(/is archived already/) }]);
    const back = await http("/api/plan/horizon-unarchive", { ref: two.id });
    expect(back.status).toBe(200);
    expect((back.body.plan.horizons as Array<{ id: string; archived: boolean }>).find((h) => h.id === two.id)?.archived).toBe(false);
    expect((await http("/api/plan/horizon-archive", {})).body.error).toMatch(/needs the horizons to archive/);
  }, 60_000);

  it("moves ideas and plain epics in one call and answers the plan with its features, what moved and what it refused", async () => {
    const target = newHorizon("Bulk target");
    const made = withStore((store) => {
      const plan = store.plan();
      const idea = plan.capture({ title: "Bulk idea", maturity: "shaped", plan: READY_PLAN }, "vp", PERSON).id;
      const epic = store.createIssue({ title: "Bulk epic", kind: "epic" });
      const done = store.createIssue({ title: "Bulk done epic", kind: "epic" });
      store.updateIssue(done.id, { status: "done" }, "agent");
      return { idea, epic: epic.id, done: done.identifier };
    });
    overrideLabsEnvForTests("unifiedWorkflow=on");
    try {
      const moved = await http("/api/plan/bulk-schedule", { refs: [made.idea, made.epic, made.done], horizonId: target.id });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect(moved.body.moved).toEqual([made.idea, made.epic]);
      expect(moved.body.refused).toEqual([{ ref: made.done, message: expect.stringMatching(/a finished epic keeps the horizon/) }]);
      expect((moved.body.plan.ideas as Array<{ id: string; horizonId: string | null }>).find((i) => i.id === made.idea)?.horizonId).toBe(target.id);
      expect((moved.body.plan.features as Array<{ id: string; horizonId: string | null }>).find((f) => f.id === made.epic)?.horizonId).toBe(target.id);
      const off = await http("/api/plan/bulk-schedule", { refs: [made.idea], horizonId: null });
      expect(off.body.moved).toEqual([made.idea]);
      expect((await http("/api/plan/bulk-schedule", { refs: [made.idea] })).body.error).toMatch(/needs horizonId/);
      for (const horizonId of [42, true, { id: target.id }]) {
        const bad = await http("/api/plan/bulk-schedule", { refs: [made.idea], horizonId });
        expect(bad.status, JSON.stringify(horizonId)).toBe(409);
        expect(bad.body.error).toMatch(/needs horizonId/);
      }
    } finally {
      overrideLabsEnvForTests(null);
    }
    // With the unified workflow off, a plain epic is refused, as epic-horizon is absent; ideas still move.
    const off = await http("/api/plan/bulk-schedule", { refs: [made.epic, made.idea], horizonId: target.id });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.moved).toEqual([made.idea]);
    expect(off.body.refused).toEqual([{ ref: made.epic, message: expect.stringMatching(/unified workflow, which is off/) }]);
    expect(off.body.plan.features).toBeUndefined();
  }, 60_000);
});
