/**
 * Plain epics as features: an epic created directly, with no plan record, is listed beside the
 * plan's records with `plan: null` and a state derived from the epic alone. Nothing is written
 * for it, and the read is derived once per state of the database like the rest of the plan. The
 * rail's started features read the same facts: started plan records and started plain epics at
 * the top of the plan, newest activity first, capped.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/core/db.js";
import type { PlanStore } from "../src/core/plan-store.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const PERSON = { person: { via: "plan_view" } } as const;

let store: WorkspaceStore;
let plan: PlanStore;
let tick: number;

beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "TST");
  plan = store.plan();
  plan.clock = () => new Date("2026-11-08T12:00:00.000Z");
  plan.upgradeRecords();
  tick = 0;
});

/** Pin an issue's last change, so the activity order does not hang on the clock's resolution. */
function touch(identifier: string): void {
  tick += 1;
  store.db.prepare("UPDATE issues SET updated_at = ? WHERE identifier = ?").run(`2026-11-0${Math.min(tick, 9)}T0${tick % 10}:00:00.000Z`, identifier);
}

const epic = (title: string, parent?: string) => store.createIssue({ title, kind: "epic", ...(parent ? { parent } : {}) }).identifier;
const task = (title: string, parent: string) => store.createIssue({ title, parent }).identifier;
const byTitle = (title: string) => plan.plainEpics().find((feature) => feature.title === title);

describe("a plain epic as a feature", () => {
  it("is started while open, with plan null and progress from its own leaves", () => {
    const checkout = epic("Checkout redesign");
    const form = task("Card form", checkout);
    task("Receipt email", checkout);
    store.updateIssue(form, { status: "done" }, "agent");
    expect(byTitle("Checkout redesign")).toMatchObject({
      identifier: checkout,
      kind: "epic",
      plan: null,
      state: "started",
      parentId: null,
      horizonId: null,
      leaves: 2,
      doneLeaves: 1,
      progress: 0.5,
      percent: 50,
    });
  });

  it("is shipped once done and dropped once cancelled; a backlog epic with no work is started at 0%", () => {
    const shipped = epic("Shipped thing");
    task("Only task", shipped);
    store.updateIssue(shipped, { status: "done" }, "agent");
    const cancelled = epic("Cancelled thing");
    store.updateIssue(cancelled, { status: "cancelled" }, "agent");
    epic("Empty thing");
    expect(byTitle("Shipped thing")).toMatchObject({ state: "shipped" });
    expect(byTitle("Cancelled thing")).toMatchObject({ state: "dropped" });
    expect(byTitle("Empty thing")).toMatchObject({ state: "started", leaves: 1, doneLeaves: 0, percent: 0 });
  });

  it("names the plain epic above it, through a task between, as its parent", () => {
    const top = epic("Payments");
    const sub = epic("Refunds", top);
    const between = task("Spike", top);
    const deep = epic("Partial refunds", between);
    expect(byTitle("Refunds")?.parentId).toBe(store.getIssue(top)!.id);
    expect(byTitle("Refunds")?.identifier).toBe(sub);
    expect(byTitle("Partial refunds")?.parentId).toBe(store.getIssue(top)!.id);
    expect(byTitle("Payments")?.parentId).toBeNull();
    expect(deep).toBeTruthy();
  });

  it("leaves out an epic that is a plan record's work: beneath a promoted epic, or linked by an idea", () => {
    const idea = plan.capture({ title: "Audit log", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    const promoted = plan.promote(idea, "vp", PERSON).identifier!;
    epic("Export audit", promoted);
    const other = plan.capture({ title: "Search", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    const linked = epic("Search index");
    plan.adopt(other, linked, "vp");
    epic("Standalone");
    expect(plan.plainEpics().map((feature) => feature.title)).toEqual(["Standalone"]);
  });

  it("takes the horizon its membership gives, or one a person scheduled it on", () => {
    const next = plan.createHorizon({ name: "Spring" }, "vp", PERSON);
    const later = plan.createHorizon({ name: "Autumn" }, "vp", PERSON);
    const member = epic("Member epic");
    store.milestones().addMember(next.identifier, member, {}, "vp");
    const scheduled = epic("Scheduled epic");
    // What setting a plain epic's horizon (a person's write) leaves behind: only the column.
    store.db.prepare("UPDATE issues SET plan_horizon_id = ? WHERE identifier = ?").run(later.id, scheduled);
    const under = epic("Under member", member);
    expect(byTitle("Member epic")?.horizonId).toBe(next.id);
    expect(byTitle("Under member")?.horizonId).toBe(next.id);
    expect(byTitle("Scheduled epic")?.horizonId).toBe(later.id);
    expect(under).toBeTruthy();
  });

  it("keeps the horizon above it when a person also put it in a plain milestone", () => {
    const spring = plan.createHorizon({ name: "Spring" }, "vp", PERSON);
    const outer = epic("Outer on horizon");
    store.milestones().addMember(spring.identifier, outer, {}, "vp");
    const inner = epic("Inner in a milestone", outer);
    const launch = store.milestones().create({ title: "Launch" }, "vp") as { milestone: { identifier: string } };
    store.milestones().addMember(launch.milestone.identifier, inner, {}, "vp");
    expect(byTitle("Inner in a milestone")?.horizonId).toBe(spring.id);
  });

  it("writes nothing and is derived once per state of the database", () => {
    const checkout = epic("Checkout redesign");
    task("Card form", checkout);
    const before = store.db.prepare("SELECT id, updated_at, plan_maturity, plan_horizon_id FROM issues ORDER BY id").all();
    const { changes: changesBefore } = store.db.prepare("SELECT total_changes() AS changes").get() as { changes: number };
    const builds = vi.spyOn(plan as unknown as { buildPlainEpics: () => unknown }, "buildPlainEpics");
    plan.plainEpics();
    plan.plainEpics();
    plan.startedFeatures();
    expect(builds).toHaveBeenCalledTimes(1);
    expect(store.db.prepare("SELECT total_changes() AS changes").get()).toEqual({ changes: changesBefore });
    expect(store.db.prepare("SELECT id, updated_at, plan_maturity, plan_horizon_id FROM issues ORDER BY id").all()).toEqual(before);
    task("Receipt email", checkout);
    expect(byTitle("Checkout redesign")?.leaves).toBe(2);
    expect(builds).toHaveBeenCalledTimes(2);
  });

  it("is not in the plan view itself: the core view answers as it always has", () => {
    epic("Checkout redesign");
    expect(Object.keys(plan.view()).sort()).toEqual(["enabled", "horizons", "ideas", "today"]);
  });
});

describe("the rail's started features", () => {
  it("lists started plan records and plain epics at the top, newest activity first, at most four, and counts the rest", () => {
    const idea = plan.capture({ title: "Audit log", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    const promoted = plan.promote(idea, "vp", PERSON).identifier!;
    const titles = ["Alpha", "Bravo", "Charlie", "Delta"];
    const epics = titles.map((title) => epic(title));
    const sub = epic("Sub feature", epics[0]);
    const shipped = epic("Shipped");
    store.updateIssue(shipped, { status: "done" }, "agent");
    // Activity order, oldest first: Alpha, Bravo, Audit log, Charlie, Delta. A change beneath a feature is its activity.
    touch(epics[0]!);
    touch(sub);
    touch(epics[1]!);
    touch(promoted);
    touch(epics[2]!);
    touch(epics[3]!);
    touch(shipped);
    const read = plan.startedFeatures();
    expect(read.features.map((feature) => feature.title)).toEqual(["Delta", "Charlie", "Audit log", "Bravo"]);
    expect(read.more).toBe(1);
    expect(read.features.find((feature) => feature.title === "Audit log")).toMatchObject({ identifier: promoted, number: expect.stringMatching(/^I-TST-\d+$/) });
    expect(read.features.find((feature) => feature.title === "Delta")).toMatchObject({ identifier: epics[3], number: null, percent: 0 });
    const all = plan.allStartedFeatures().map((feature) => feature.title);
    expect(all).not.toContain("Sub feature");
    expect(all).not.toContain("Shipped");
    // The sub-feature's change is its parent's activity.
    expect(plan.allStartedFeatures().find((feature) => feature.title === "Alpha")?.lastActivityAt).toBe(store.getIssue(sub)!.updatedAt);
  });

  it("prints the same percent the plan's own view of a started record prints", () => {
    const idea = plan.capture({ title: "Audit log", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    const promoted = plan.promote(idea, "vp", PERSON).identifier!;
    const one = task("Schema", promoted);
    task("Writer", promoted);
    task("Reader", promoted);
    store.updateIssue(one, { status: "done" }, "agent");
    const view = plan.view().ideas.find((record) => record.id === idea)!;
    expect(view.state).toBe("started");
    expect(plan.startedFeatures().features[0]).toMatchObject({ title: "Audit log", percent: view.percent });
  });

  it("lists a started feature beneath one that is not started, and leaves one beneath a started feature to it", () => {
    // A started plain sub-epic under a shipped plain epic is listed itself.
    const old = epic("Old payments");
    const open = epic("Refund follow-up", old);
    store.updateIssue(old, { status: "done" }, "agent");
    store.updateIssue(open, { status: "todo" }, "agent");
    // A started sub-record under a shaped parent idea is listed itself.
    const parent = plan.capture({ title: "Parent idea", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    const child = plan.capture({ title: "Child idea", maturity: "shaped", brief: "b", plan: READY_PLAN, parent }, "vp", PERSON).id;
    plan.promote(child, "vp", PERSON);
    // A promoted record placed under a started plain epic is that epic's work, listed once.
    const outer = epic("Outer plain");
    const inner = plan.capture({ title: "Inner record", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    plan.promote(inner, "vp", PERSON);
    store.db.prepare("UPDATE issues SET parent_id = ? WHERE id = ?").run(store.getIssue(outer)!.id, inner);
    const titles = plan.allStartedFeatures().map((feature) => feature.title);
    expect(titles).toContain("Refund follow-up");
    expect(titles).toContain("Child idea");
    expect(titles).not.toContain("Parent idea");
    expect(titles).toContain("Outer plain");
    expect(titles).not.toContain("Inner record");
    expect(titles.filter((title) => title === "Outer plain")).toHaveLength(1);
  });

  it("is empty with nothing started", () => {
    plan.capture({ title: "Raw idea" }, "vp", PERSON);
    expect(plan.startedFeatures()).toEqual({ features: [], more: 0 });
  });
});
