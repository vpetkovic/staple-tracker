/**
 * Plain epics as features: an epic created directly, with no plan record, is listed beside the
 * plan's records with `plan: null` and a state derived from the epic and the work under it: not
 * started until any of it is done or underway. Nothing is written for it, and the read is derived
 * once per state of the database like the rest of the plan. The rail's started features read the
 * same facts: started plan records and started plain epics whose work is moving (underway,
 * claimed, or changed in the last week), newest activity first, capped.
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

/** Every issue's last change set long before the plan's day: nothing has moved this week. */
function stale(): void {
  store.db.prepare("UPDATE issues SET updated_at = '2026-09-01T00:00:00.000Z'").run();
}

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

  it("is shipped once done and dropped once cancelled; a backlog epic with no work is not started at 0%", () => {
    const shipped = epic("Shipped thing");
    task("Only task", shipped);
    store.updateIssue(shipped, { status: "done" }, "agent");
    const cancelled = epic("Cancelled thing");
    store.updateIssue(cancelled, { status: "cancelled" }, "agent");
    epic("Empty thing");
    expect(byTitle("Shipped thing")).toMatchObject({ state: "shipped" });
    expect(byTitle("Cancelled thing")).toMatchObject({ state: "dropped" });
    expect(byTitle("Empty thing")).toMatchObject({ state: "not_started", leaves: 1, doneLeaves: 0, percent: 0 });
  });

  it("is not started while nothing under it has begun, and started once anything under it is done or underway", () => {
    const untouched = epic("Untouched");
    task("Backlog one", untouched);
    task("Backlog two", untouched);
    const dropped = epic("Cancelled and backlog work");
    store.updateIssue(task("Dropped task", dropped), { status: "cancelled" }, "agent");
    task("Still to do", dropped);
    const blocked = epic("Blocked epic");
    task("Waiting task", blocked);
    store.updateIssue(blocked, { status: "blocked" }, "agent");
    const partly = epic("Partly done");
    store.updateIssue(task("Done task", partly), { status: "done" }, "agent");
    task("Open task", partly);
    const moving = epic("In progress below");
    store.updateIssue(task("Active task", moving), { status: "in_progress", assignee: "agent" }, "agent");
    const reviewed = epic("In review below");
    const between = task("Between", reviewed);
    store.updateIssue(task("Deep review", between), { status: "in_review", assignee: "agent" }, "agent");
    const self = epic("Itself in progress");
    task("Backlog under it", self);
    store.updateIssue(self, { status: "in_progress", assignee: "agent" }, "agent");
    // A task started and then blocked has begun: its epic is started, as its "from" day says.
    const stuck = epic("Started then blocked");
    const stuckTask = task("Stuck task", stuck);
    task("Next task", stuck);
    store.updateIssue(stuckTask, { status: "in_progress", assignee: "agent" }, "agent");
    store.updateIssue(stuckTask, { status: "blocked" }, "agent");
    for (const title of ["Untouched", "Cancelled and backlog work", "Blocked epic"]) expect(byTitle(title)?.state, title).toBe("not_started");
    for (const title of ["Partly done", "In progress below", "In review below", "Itself in progress", "Started then blocked"]) expect(byTitle(title)?.state, title).toBe("started");
    expect(byTitle("Started then blocked")?.actual.start).not.toBeNull();
    // The detail's one-epic read agrees with the list for every epic.
    for (const feature of plan.plainEpics()) expect(plan.plainEpicState(feature.id), feature.title).toBe(feature.state);
    // The detail's read is the same derivation, one epic at a time.
    expect(plan.plainEpicState(store.getIssue(untouched)!.id)).toBe("not_started");
    expect(plan.plainEpicState(store.getIssue(partly)!.id)).toBe("started");
  });

  it("answers a single epic's state for its detail, and null for anything that is not an epic without a plan record", () => {
    const top = epic("Payments");
    const leaf = task("Card form", top);
    task("Receipt email", top);
    const idea = plan.capture({ title: "Audit log", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    const promoted = plan.promote(idea, "vp", PERSON).identifier!;
    const work = epic("Export audit", promoted);
    expect(plan.plainEpicState(store.getIssue(top)!.id)).toBe("not_started");
    expect(plan.plainEpicState(store.getIssue(leaf)!.id)).toBeNull();
    expect(plan.plainEpicState(store.getIssue(promoted)!.id)).toBeNull();
    // An epic that is a record's work is not a listed feature, but its page still reads its own state.
    expect(plan.plainEpicState(store.getIssue(work)!.id)).toBe("not_started");
    store.updateIssue(leaf, { status: "done" }, "agent");
    expect(plan.plainEpicState(store.getIssue(top)!.id)).toBe("started");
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
  /** A plain epic with work begun under it: one task done, one open. */
  const begun = (title: string, parent?: string) => {
    const id = epic(title, parent);
    store.updateIssue(task(`${title} done`, id), { status: "done" }, "agent");
    task(`${title} open`, id);
    return id;
  };

  it("lists started plan records and plain epics at the top, newest activity first, every one of them", () => {
    const idea = plan.capture({ title: "Audit log", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    const promoted = plan.promote(idea, "vp", PERSON).identifier!;
    const titles = ["Alpha", "Bravo", "Charlie", "Delta"];
    const epics = titles.map((title) => begun(title));
    stale();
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
    expect(read.features.map((feature) => feature.title)).toEqual(["Delta", "Charlie", "Audit log", "Bravo", "Alpha"]);
    expect(read.more).toBe(0);
    expect(read.features.find((feature) => feature.title === "Audit log")).toMatchObject({ identifier: promoted, number: expect.stringMatching(/^I-TST-\d+$/) });
    expect(read.features.find((feature) => feature.title === "Delta")).toMatchObject({ identifier: epics[3], number: null, percent: 50 });
    const all = plan.allStartedFeatures().map((feature) => feature.title);
    expect(all).not.toContain("Sub feature");
    expect(all).not.toContain("Shipped");
    // The sub-feature's change is its parent's activity.
    expect(plan.allStartedFeatures().find((feature) => feature.title === "Alpha")?.lastActivityAt).toBe(store.getIssue(sub)!.updatedAt);
  });

  it("sends the rail at most fifty, and counts the rest", () => {
    for (let i = 0; i < 52; i += 1) begun(`Feature ${i}`);
    const read = plan.startedFeatures();
    expect(read.features).toHaveLength(50);
    expect(read.more).toBe(2);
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
    const open = begun("Refund follow-up", old);
    store.updateIssue(old, { status: "done" }, "agent");
    store.updateIssue(open, { status: "todo" }, "agent");
    // A started sub-record under a shaped parent idea is listed itself.
    const parent = plan.capture({ title: "Parent idea", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    const child = plan.capture({ title: "Child idea", maturity: "shaped", brief: "b", plan: READY_PLAN, parent }, "vp", PERSON).id;
    plan.promote(child, "vp", PERSON);
    // A promoted record placed under a started plain epic is that epic's work, listed once.
    const outer = begun("Outer plain");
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

  it("lists no plain epic nothing under has begun, however recent", () => {
    const fresh = epic("Fresh plan");
    task("First task", fresh);
    expect(byTitle("Fresh plan")?.state).toBe("not_started");
    expect(plan.allStartedFeatures()).toEqual([]);
  });

  it("lists only features with work moving: underway or claimed work, or a change in the last seven days", () => {
    const stalled = begun("Stalled");
    const recent = begun("Changed this week");
    const underway = begun("Underway");
    const claimed = begun("Claimed");
    const reviewing = begun("In review");
    const idea = plan.capture({ title: "Stalled record", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", PERSON).id;
    const record = plan.promote(idea, "vp", PERSON).identifier!;
    store.updateIssue(task("Record done", record), { status: "done" }, "agent");
    task("Record open", record);
    const active = task("Active", underway);
    store.updateIssue(active, { status: "in_progress", assignee: "agent" }, "agent");
    store.updateIssue(task("Reviewed", reviewing), { status: "in_review", assignee: "agent" }, "agent");
    const held = task("Claimed task", claimed);
    stale();
    // A claimed backlog ticket is work moving, whatever its status says.
    store.db.prepare("UPDATE issues SET checkout_agent = 'agent' WHERE identifier = ?").run(held);
    // Six days before the plan's day: inside the week. Eight days: outside it.
    store.db.prepare("UPDATE issues SET updated_at = '2026-11-02T12:00:00.000Z' WHERE identifier = ?").run(recent);
    store.db.prepare("UPDATE issues SET updated_at = '2026-10-31T12:00:00.000Z' WHERE identifier = ?").run(stalled);
    const titles = plan.allStartedFeatures().map((feature) => feature.title);
    expect(titles.sort()).toEqual(["Changed this week", "Claimed", "In review", "Underway"]);
    expect(titles).not.toContain("Stalled");
    expect(plan.view().ideas.find((view) => view.id === idea)?.state).toBe("started");
    expect(titles).not.toContain("Stalled record");
    // Newest activity first: the week's change leads the ones moving on old changes.
    expect(plan.allStartedFeatures()[0]?.title).toBe("Changed this week");
    expect(plan.startedFeatures()).toMatchObject({ more: 0 });
    // A done ticket left checked out is not work moving.
    store.updateIssue(active, { status: "done" }, "agent");
    store.db.prepare("UPDATE issues SET checkout_agent = 'agent' WHERE identifier = ?").run(active);
    stale();
    expect(plan.allStartedFeatures().map((feature) => feature.title)).not.toContain("Underway");
  });

  it("does not count an epic's own status as work moving: only a leaf being worked or claimed is", () => {
    const set = begun("Set by hand");
    stale();
    // A person moves the epic itself to in progress; nothing under it is being worked.
    store.db.prepare("UPDATE issues SET status = 'in_progress', updated_at = '2026-09-01T00:00:00.000Z' WHERE identifier = ?").run(set);
    expect(byTitle("Set by hand")?.state).toBe("started");
    expect(plan.allStartedFeatures()).toEqual([]);
  });

  it("leaves a moving sub-feature to a started feature above it, which its work moves too", () => {
    const outer = begun("Outer");
    const inner = begun("Inner", outer);
    stale();
    store.updateIssue(task("Inner active", inner), { status: "in_progress", assignee: "agent" }, "agent");
    stale();
    expect(plan.allStartedFeatures().map((feature) => feature.title)).toEqual(["Outer"]);
  });
});
