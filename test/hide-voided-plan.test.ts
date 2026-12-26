/**
 * What a voided record leaves in the plan and in the figures (`src/core/visibility.ts`,
 * `design/semantics.md`, "Voided records"): the Plan's records, rollups, horizons and steps, plan
 * comparison, forecasts, calibration, timing quality and analytics. Most records here are voided
 * as another device's void arrives, with what this one wrote meanwhile still naming them, so what
 * hides them is the read and not what the void took out.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { StatementSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readAnalytics } from "../src/core/analytics/service.js";
import { readWorkspaceRows } from "../src/core/analytics/rows.js";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { rebuildPlanMembers } from "../src/core/plan-members.js";
import type { IdeaView, PlanStore, PlanView } from "../src/core/plan-store.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const PERSON = { person: { via: "cli" } } as const;
const VP = "Ada Person";
const WHY = { reason: "scaffolded by mistake" };

let store: WorkspaceStore;
let plan: PlanStore;

beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "TST");
  plan = store.plan();
  plan.upgradeRecords();
  store.setSetting("labs.retraction", true, VP, PERSON.person);
});

const task = (title: string, extra: Record<string, unknown> = {}) => store.createIssue({ title, ...extra });
const idea = (title: string, extra: Record<string, unknown> = {}) => plan.capture({ title, maturity: "shaped", plan: READY_PLAN, ...extra }, VP, PERSON);
const voided = (ref: string) => store.voids().void(ref, WHY, VP, PERSON);
const restore = (ref: string) => store.voids().restore(ref, VP, PERSON);
const horizonNamed = (name: string, view: PlanView = plan.view()) => view.horizons.find((horizon) => horizon.name === name)!;
const viewOf = (id: string, view: PlanView = plan.view()): IdeaView => view.ideas.find((entry) => entry.id === id)!;
const titles = (entries: ReadonlyArray<{ title: string }>) => entries.map((entry) => entry.title);

/** Voided on another device, with everything here that names it still standing: what sync leaves when both wrote. */
function voidedElsewhere(...ids: string[]): void {
  for (const id of ids) {
    store.db
      .prepare(
        `UPDATE issues SET voided_at = '2026-12-01T00:00:00.000Z', voided_by = ?, void_reason = 'elsewhere', void_root = ?,
                status = CASE kind WHEN 'idea' THEN status ELSE 'cancelled' END, updated_at = '2026-12-01T00:00:00.000Z' WHERE id = ?`,
      )
      .run(VP, ids[0]!, id);
  }
}

describe("the plan's records", () => {
  it("lists no voided one, and with voided those instead, saying who, when and why", () => {
    const first = idea("First");
    const wrong = idea("Wrong", { parent: first.id });
    const under = idea("Under wrong", { parent: wrong.id });
    const epic = idea("Wrong epic");
    plan.promote(epic.id, VP, PERSON);
    const last = idea("Last");
    const before = plan.view();
    voided(wrong.id);
    voided(epic.id);

    const view = plan.view();
    expect(titles(view.ideas)).toEqual(["First", "Last"]);
    expect(viewOf(first.id, view)).toMatchObject({ childIds: [], umbrella: false });
    const all = plan.view({ voided: true });
    expect(titles(all.ideas)).toEqual(["Wrong", "Under wrong", "Wrong epic"]);
    expect(viewOf(wrong.id, all)).toMatchObject({ voided: { by: VP, reason: WHY.reason, root: wrong.id }, parentId: first.id, childIds: [under.id], state: "shaped", actions: [] });
    expect(viewOf(under.id, all)).toMatchObject({ voided: { root: wrong.id }, parentId: wrong.id });
    expect(all.horizons).toEqual(view.horizons);
    expect(view.ideas.some((entry) => "voided" in entry)).toBe(false);

    // Whatever the experiment says; and back where they were once restored.
    store.setSetting("labs.retraction", false, VP, PERSON.person);
    expect(titles(plan.view().ideas)).toEqual(["First", "Last"]);
    store.setSetting("labs.retraction", true, VP, PERSON.person);
    restore(wrong.id);
    restore(epic.id);
    expect(titles(plan.view().ideas)).toEqual(titles(before.ideas));
    expect(viewOf(last.id).title).toBe("Last");
  });

  it("answers for one named by its ref, with what went with it", () => {
    const parent = idea("Parent");
    const wrong = idea("Wrong", { parent: parent.id });
    idea("Under wrong", { parent: wrong.id });
    voided(wrong.id);
    expect(plan.detail(wrong.id)).toMatchObject({ idea: { title: "Wrong", voided: { by: VP } }, parent: { title: "Parent" }, children: [{ title: "Under wrong" }] });
    expect(plan.ideaView(wrong.id).voided).toMatchObject({ reason: WHY.reason });
    expect(plan.detail(parent.id).children).toEqual([]);
  });

  it("shows one a device started while another voided it, and offers nothing on it", () => {
    const wrong = idea("Started meanwhile");
    const epic = plan.promote(wrong.id, VP, PERSON).identifier!;
    voidedElsewhere(wrong.id);
    expect(plan.view().ideas).toEqual([]);
    store.db.prepare("UPDATE issues SET status = 'in_progress' WHERE id = ?").run(wrong.id);
    expect(plan.view().ideas).toMatchObject([{ identifier: epic, voided: { reason: "elsewhere" }, actions: [] }]);
    expect(plan.view({ voided: true }).ideas).toEqual([]);
  });

  it("counts one that is claimed by its claim, whatever its status: shown in the plan, and in the way of a conversion", () => {
    const wrong = idea("Claimed epic");
    plan.promote(wrong.id, VP, PERSON);
    const ticket = task("Ticket");
    const child = task("Claimed task", { parent: ticket.id });
    const gone = task("Gone", { parent: ticket.id });
    voidedElsewhere(wrong.id);
    voidedElsewhere(child.id);
    voidedElsewhere(gone.id);
    expect(titles(plan.view().ideas)).toEqual([]);
    // The void won the status, and the claim stands until its holder gives it up.
    store.db.prepare("UPDATE issues SET checkout_agent = 'bot', checkout_at = '2026-12-01T00:00:00.000Z' WHERE id IN (?, ?)").run(wrong.id, child.id);
    expect(plan.view().ideas).toMatchObject([{ title: "Claimed epic", voided: { reason: "elsewhere" }, actions: [] }]);
    expect(plan.view({ voided: true }).ideas).toEqual([]);
    // Nor is it left behind as a voided child is: somebody holds it, so the ticket is not converted from over them.
    expect(() => plan.convertTicket(ticket.id, "agent")).toThrow(new RegExp(`${child.identifier} "Claimed task" under it is checked out by bot`));
    store.db.prepare("UPDATE issues SET checkout_agent = NULL, checkout_at = NULL WHERE id = ?").run(child.id);
    expect(plan.convertTicket(ticket.id, "agent").converted.map((entry) => entry.title)).toEqual(["Ticket"]);
  });

  it("names no voided link, blocker or dependency another device left", () => {
    const wrong = idea("Wrong");
    const [work, poc] = [task("Wrong work"), task("Wrong research")];
    const keep = plan.capture({ title: "Keep", maturity: "shaped", plan: { ...READY_PLAN, dependencies: ["Wrong"] } }, VP, PERSON);
    plan.adopt(keep.id, work.id, "alice");
    plan.adopt(keep.id, poc.id, "alice", { purpose: "exploration" });
    plan.block(keep.id, wrong.id, "alice");
    expect(viewOf(keep.id)).toMatchObject({ links: [work.id], explorations: [poc.id], blockedBy: [wrong.id], dependsOn: [wrong.id], heldBy: { blockers: [{ title: "Wrong" }] }, state: "started" });

    voidedElsewhere(wrong.id);
    voidedElsewhere(work.id);
    voidedElsewhere(poc.id);
    // As if none had ever been named: not missing, not started by it, not held by it.
    expect(viewOf(keep.id)).toMatchObject({ links: [], explorations: [], missingLinks: [], linkCount: 0, blockedBy: [], dependsOn: [], heldBy: null, state: "shaped" });
    expect(plan.detail(keep.id)).toMatchObject({ linked: [], exploration: [], blockedBy: [] });
    // Nor does one a voided idea still waits on make a loop.
    const other = idea("Other");
    store.db.prepare("INSERT INTO plan_blockers (idea_id, blocker_id) VALUES (?, ?)").run(wrong.id, other.id);
    expect(plan.block(other.id, keep.id, "alice").blockedBy).toEqual([keep.id]);
  });

  it("waits for the record a dependency names by a key a voided one leads with too", () => {
    const wrong = idea("R1 Payments, again");
    const right = idea("R1 Payments");
    const waits = plan.capture({ title: "Waits", maturity: "shaped", horizon: horizonNamed("Now").id, plan: { ...READY_PLAN, dependencies: ["R1"] } }, VP, PERSON);
    // A key two records share names neither.
    expect(viewOf(waits.id).dependsOn).toEqual([]);
    voidedElsewhere(wrong.id);
    expect(viewOf(waits.id).dependsOn).toEqual([right.id]);
    expect(horizonNamed("Now").planSteps).toMatchObject([{ need: "wait", waitingOn: { records: [{ id: right.id }] } }]);
  });

  it("reads an idea filed under a voided one as under the nearest that stands, held by that and not by it", () => {
    const now = horizonNamed("Now").id;
    const top = idea("Top", { horizon: now });
    const wrong = plan.capture({ title: "Wrong", parent: top.id }, "agent");
    const meanwhile = idea("Filed meanwhile", { parent: wrong.id });
    expect(viewOf(meanwhile.id)).toMatchObject({ parentId: wrong.id, heldBy: { parents: [{ title: "Wrong" }] } });
    voidedElsewhere(wrong.id);
    expect(viewOf(meanwhile.id)).toMatchObject({ parentId: top.id, heldBy: null, carriedBy: now });
    // Reached through the voided one as through a dropped one: rolled up, and no sub-idea of the one above.
    const reached = { childIds: [meanwhile.id], umbrella: false, units: { planned: 2 } };
    expect(viewOf(top.id)).toMatchObject(reached);
    expect(plan.scaffoldPreview(top.id)).toMatchObject({ children: [], problems: [] });
  });

  it("builds no voided sub-idea with its parent, and never says one is waiting", () => {
    const top = idea("Top");
    const wrong = idea("Wrong", { parent: top.id });
    plan.block(wrong.id, idea("Later").id, "agent");
    expect(plan.scaffoldPreview(top.id).warnings.join()).toContain("Wrong");
    voidedElsewhere(wrong.id);
    expect(plan.scaffoldPreview(top.id)).toMatchObject({ children: [], warnings: [] });
  });

  it("offers a plan file whose import was voided as new", () => {
    const root = mkdtempSync(join(tmpdir(), "staple-hide-plan-files-"));
    try {
      mkdirSync(join(root, "plans"), { recursive: true });
      writeFileSync(join(root, "plans", "checkout.md"), "# Checkout\n\n## Goal\n\nPay by card.\n");
      const states = () => plan.discoverFiles(root).files.map((file) => [file.path, file.state, file.idea?.title ?? null]);
      const path = states()[0]![0] as string;
      const { imported } = plan.importDiscovered(root, [path], {}, VP, PERSON);
      expect(states()).toEqual([[path, "imported", "Checkout"]]);
      voided(imported[0]!.idea.id);
      expect(states()).toEqual([[path, "new", null]]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("costs a plan read nothing, however many are voided", () => {
    const top = idea("Top", { horizon: horizonNamed("Now").id });
    task("Its work", { parent: plan.promote(top.id, VP, PERSON).identifier! });
    const cost = () => {
      const spies = (["get", "all"] as const).map((method) => vi.spyOn(StatementSync.prototype, method));
      try {
        // A changed row, so the read is derived afresh.
        store.db.exec("UPDATE issues SET rowid = rowid WHERE 0");
        (plan as unknown as { viewMemo: unknown }).viewMemo = null;
        plan.view();
        return spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    };
    const clean = cost();
    for (let at = 0; at < 10; at += 1) voidedElsewhere(idea(`Wrong ${at}`, { parent: top.id }).id, task(`Wrong task ${at}`).id);
    expect(cost()).toBe(clean);
  });
});

describe("horizons and epics", () => {
  it("counts, shows and steps through no voided record another device left on a horizon", () => {
    const now = horizonNamed("Now").id;
    const read = () => {
      const { memberCount, ideaCount, units, records, unsizedCount, needsYou, planSteps } = horizonNamed("Now");
      return { memberCount, ideaCount, units, records, unsizedCount, needsYou, steps: planSteps.map((step) => step.title) };
    };
    idea("Right", { horizon: now });
    task("By hand");
    const clean = read();
    const wrong = plan.capture({ title: "Wrong", horizon: now, maturity: "exploring" }, VP, PERSON);
    const built = idea("Wrong and built", { horizon: now });
    const epic = plan.promote(built.id, VP, PERSON).identifier!;
    const hand = task("Wrong by hand");
    store.milestones().addMember(now, hand.id, {}, "alice");
    expect(read()).toMatchObject({ memberCount: 2, ideaCount: 3 });
    expect(horizonNamed("Now").actions.some((action) => action.id === "remove")).toBe(false);
    // Open work linked to it, which that record alone put there.
    plan.adopt(built.id, task("Open work").id, "alice");
    for (const id of [wrong.id, store.getIssue(epic).id, hand.id]) voidedElsewhere(id);
    // As a pull does.
    rebuildPlanMembers(store.db);
    expect(read()).toEqual(clean);
    // The horizon a voided record keeps does not hold it here.
    expect(plan.removeHorizon(now, VP, PERSON).horizons.map((horizon) => horizon.name)).not.toContain("Now");
  });

  it("counts no voided ticket an idea on the horizon links, in its members or before a gate", () => {
    const now = horizonNamed("Now").id;
    const right = idea("Right", { horizon: now });
    const [wrong, late] = [task("Wrong"), task("Wrong too")];
    plan.adopt(right.id, wrong.id, "alice");
    expect(horizonNamed("Now").memberCount).toBe(1);
    // Read before the next pull rebuilds the members, and after.
    voidedElsewhere(wrong.id);
    expect(horizonNamed("Now").memberCount).toBe(0);
    const placed = () => store.db.prepare("SELECT issue_id FROM plan_members").all();
    rebuildPlanMembers(store.db);
    expect(placed()).toEqual([]);
    store.milestones().addMember(now, late.id, {}, "alice");
    voidedElsewhere(late.id);
    expect(() => store.gateIssue(now, { owner: VP }, "alice")).toThrow(/no members and no children/);
  });

  it("reads the same on a voided idea's own page, and removing it writes to no voided record", () => {
    const now = horizonNamed("Now").id;
    const stands = idea("Right", { horizon: now });
    const wrong = idea("Wrong", { horizon: now });
    voidedElsewhere(wrong.id);
    expect(plan.detail(wrong.id).horizon).toEqual(horizonNamed("Now"));
    expect(plan.detail(wrong.id).horizon).toMatchObject({ ideaCount: 1 });
    const row = () => store.db.prepare("SELECT plan_horizon_id, updated_at FROM issues WHERE id = ?").get(wrong.id);
    const [was, seq] = [row(), store.listEvents(0, 10_000).at(-1)!.seq];
    plan.removeHorizon(now, VP, PERSON);
    expect(row()).toEqual(was);
    const written = store.db.prepare("SELECT issue_id FROM events WHERE seq > ? AND kind = 'idea_updated'").all(seq);
    expect(written).toEqual([{ issue_id: stands.id }]);
  });

  it("puts no work on the horizon of a voided epic above it, and still on the one above that", () => {
    const [now, next] = [horizonNamed("Now").id, horizonNamed("Next").id];
    const top = task("Top epic", { kind: "epic" });
    const wrong = task("Wrong epic", { kind: "epic", parent: top.id });
    const work = task("Work", { parent: wrong.id });
    store.milestones().addMember(now, top.id, {}, "alice");
    store.milestones().addMember(next, wrong.id, {}, "alice");
    const on = (options?: { decoupled: boolean }) => plan.horizonsOf([work.id], options).get(work.id)?.name;
    expect([on(), on({ decoupled: true })]).toEqual(["Next", "Next"]);
    voidedElsewhere(wrong.id);
    expect([on(), on({ decoupled: true })]).toEqual(["Now", "Now"]);
  });

  it("lists no voided epic as a feature, and one under it as its own feature under the epic above", () => {
    const ORDER = ["Top", "Wrong", "Filed meanwhile"];
    const top = task("Top", { kind: "epic" });
    const wrong = task("Wrong", { kind: "epic", parent: top.id });
    const inner = task("Filed meanwhile", { kind: "epic", parent: wrong.id });
    const doing = task("Doing", { parent: wrong.id });
    store.checkoutIssue(doing.id, "bot");
    const features = () => plan.plainEpics().map((epic) => [epic.title, epic.parentId, epic.state, epic.leaves]).sort((a, b) => ORDER.indexOf(a[0] as string) - ORDER.indexOf(b[0] as string));
    expect(features()).toEqual([["Top", null, "started", 2], ["Wrong", top.id, "started", 2], ["Filed meanwhile", wrong.id, "not_started", 1]]);
    expect(plan.plainEpicState(top.id)).toBe("started");
    expect(titles(plan.startedFeatures().features)).toEqual(["Top"]);
    voidedElsewhere(wrong.id, doing.id);
    // Work under what was filed there has begun: the list and the epic's own page leave it to that epic alike.
    store.checkoutIssue(task("Begun", { parent: inner.id }).id, "bot");
    // The device that voided it derived what is above it again; that arrives with the void.
    store.db.prepare("UPDATE issues SET status = 'backlog', started_at = NULL WHERE id = ?").run(top.id);
    expect(features()).toEqual([["Top", null, "not_started", 1], ["Filed meanwhile", top.id, "started", 1]]);
    expect(plan.plainEpicState(top.id)).toBe("not_started");
    expect(titles(plan.startedFeatures().features)).toEqual(["Filed meanwhile"]);
  });

  it("lists the voided plain epics apart, and marks one that is worked on all the same where it stands", () => {
    const [wrong, busy] = [task("Wrong", { kind: "epic" }), task("Busy", { kind: "epic" })];
    const promoted = idea("Was an idea");
    plan.promote(promoted.id, VP, PERSON);
    task("Kept", { kind: "epic" });
    for (const id of [wrong.id, busy.id, promoted.id]) voidedElsewhere(id);
    store.db.prepare("UPDATE issues SET status = 'in_progress' WHERE id = ?").run(busy.id);
    // The one that was an idea is a plan record, which the plan's own voided list holds.
    expect(plan.voidedEpics()).toEqual([{ id: wrong.id, identifier: wrong.identifier, title: "Wrong", voided: { at: "2026-12-01T00:00:00.000Z", by: VP, reason: "elsewhere", root: wrong.id } }]);
    expect(titles(plan.view({ voided: true }).ideas)).toEqual(["Was an idea"]);
    const features = plan.plainEpics();
    expect(features.map((feature) => [feature.title, feature.voided?.reason])).toEqual([["Busy", "elsewhere"], ["Kept", undefined]]);
    expect("voided" in features[1]!).toBe(false);
  });

  it("lets a person schedule an epic a voided idea still claims", () => {
    const wrong = idea("Wrong");
    const epic = task("Epic", { kind: "epic" });
    plan.adopt(wrong.id, epic.id, "alice");
    expect(plan.epicScheduleRefusal(epic.id)).toMatch(/is the work of/);
    voidedElsewhere(wrong.id);
    expect(plan.epicScheduleRefusal(epic.id)).toBeNull();
    // And doing it puts the epic there.
    const now = horizonNamed("Now").id;
    plan.scheduleEpic(epic.id, now, VP, PERSON);
    expect(plan.plainEpics()).toMatchObject([{ title: "Epic", horizonId: now }]);
    expect(horizonNamed("Now").memberCount).toBe(1);
    expect(titles(store.milestones().get(now).members)).toEqual(["Epic"]);
    // Nor does one that is a voided record itself, above it.
    const above = idea("Wrong above");
    plan.promote(above.id, VP, PERSON);
    const under = task("Under", { kind: "epic", parent: above.id });
    expect(plan.epicScheduleRefusal(under.id)).toMatch(/is the work of/);
    voidedElsewhere(above.id);
    expect(plan.epicScheduleRefusal(under.id)).toBeNull();
  });
});

/** A ticket worked for an hour against its estimate, then done. */
function worked(title: string, extra: Record<string, unknown> = {}) {
  const made = task(title, { estimatedSeconds: 3600, ...extra });
  store.checkoutIssue(made.id, "bot", undefined, { attempt: { harness: "claude_code", model: "claude-opus-5-5" } });
  store.updateIssue(made.id, { status: "done" }, "bot");
  return made;
}

describe("plans compared, forecast and calibrated", () => {
  it("plans no voided work and waits on no voided ticket", () => {
    const epic = task("Epic", { kind: "epic" });
    const kept = task("Kept", { parent: epic.id, estimatedSeconds: 3600 });
    const read = () => {
      const [compared] = store.comparePlans([epic.identifier]).plans;
      const { completion } = store.forecast({ ref: epic.identifier }, undefined, mkHome());
      return { compared, completion: { ...completion, method: undefined } };
    };
    const clean = read();
    const wrong = task("Wrong", { parent: epic.id, estimatedSeconds: 7200 });
    const outside = task("Wrong outside");
    store.setBlockedBy(kept.id, [wrong.id, outside.id], "agent");
    expect(JSON.stringify(read())).toContain(outside.identifier);
    voidedElsewhere(wrong.id);
    voidedElsewhere(outside.id);
    expect(read()).toEqual(clean);
  });

  it("counts none in a population, nor among its cancelled", () => {
    const epic = task("Epic", { kind: "epic" });
    worked("Right", { parent: epic.id });
    store.updateIssue(task("Decided against", { parent: epic.id }).id, { status: "cancelled" }, "agent");
    const quality = () => {
      const { population, cohort, ratio, records } = store.timingQuality({}, "2027-01-01T00:00:00.000Z") as unknown as Record<string, unknown>;
      return { population, cohort, ratio, records };
    };
    const calibrated = () => {
      const { population, snapshot } = store.calibration({}, "2027-01-01T00:00:00.000Z");
      return { population, id: snapshot.id };
    };
    const clean = { quality: quality(), calibrated: calibrated() };
    expect(clean.quality.population).toMatchObject({ issues: 3, notEligible: { cancelled: 1 } });
    const wrong = task("Wrong", { parent: epic.id });
    const landed = worked("Wrong and worked", { parent: epic.id });
    const alone = task("Kept", { estimatedSeconds: 60 });
    const under = task("Wrong under kept", { parent: alone.id, estimatedSeconds: 60 });
    expect(quality().population).toMatchObject({ issues: 7 });
    expect(calibrated().id).not.toBe(clean.calibrated.id);
    for (const id of [wrong.id, landed.id, alone.id]) voidedElsewhere(id);
    voidedElsewhere(under.id);
    expect({ quality: quality(), calibrated: calibrated() }).toEqual(clean);
  });
});

describe("analytics", () => {
  it("counts neither a voided ticket nor anything written or worked on it, and no more cancelled ones", () => {
    const ref = { slug: "test", prefix: "TST" };
    const report = () => {
      const sources = [{ ...ref, db: store.db }];
      const { asOf: _asOf, ...rest } = readAnalytics({ kind: "workspace", sources, refs: [] }, { now: new Date().toISOString().slice(0, 10) + "T23:59:59.000Z", tz: "UTC" } as never);
      return rest;
    };
    const right = worked("Right");
    store.db.prepare("INSERT INTO runs (id, actor, scope_kind, scope_key, state, started_at, updated_at, ended_at) VALUES ('run', 'bot', 'queue', 'queue', 'ended', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')").run();
    const landed = (issue: { id: string; identifier: string }, seq: number) =>
      store.db.prepare("INSERT INTO run_tickets (run_id, seq, issue_id, identifier, taken_at, outcome, recorded_at) VALUES ('run', ?, ?, ?, '2026-12-01T00:00:00.000Z', 'done', '2026-12-01T00:00:00.000Z')").run(seq, issue.id, issue.identifier);
    landed(right, 1);
    store.updateIssue(task("Decided against").id, { status: "cancelled" }, "agent");
    const clean = { rows: readWorkspaceRows(store.db, ref), report: report() };
    expect(clean.rows.issues.filter((issue) => issue.category === "cancelled")).toHaveLength(1);

    const wrong = worked("Wrong");
    store.addComment(wrong.id, "misleading", "bot");
    store.putDocument(wrong.id, "report", "misleading", { author: "bot" });
    store.attachFile(wrong.id, { filename: "wrong.txt", bytes: Buffer.from("wrong"), author: "bot" });
    const planned = idea("Wrong idea");
    // What a year in review reads beside them: the gates a person settled, and what a run landed.
    store.db.prepare("UPDATE issues SET gate_state = 'approved', gate_resolved_at = '2026-12-01T00:00:00.000Z', gate_resolved_by = ? WHERE id = ?").run(VP, wrong.id);
    landed(wrong, 2);
    expect(readWorkspaceRows(store.db, ref)).toMatchObject({ gates: [{ resolver: VP }], runs: [{ landedAt: ["2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"] }] });
    expect(readWorkspaceRows(store.db, ref).attempts).toHaveLength(2);
    expect(report()).not.toEqual(clean.report);
    voidedElsewhere(wrong.id);
    voidedElsewhere(planned.id);
    expect(readWorkspaceRows(store.db, ref)).toEqual(clean.rows);
    expect(report()).toEqual(clean.report);
  });

  it("reads a workspace an older build last opened, where nothing is voided", () => {
    worked("Right");
    const before = readWorkspaceRows(store.db, { slug: "test", prefix: "TST" });
    const old = openDb(":memory:");
    // The same rows in the shape they had before a record could be voided.
    for (const table of ["issues", "workspace_statuses", "attempts", "attempt_transitions", "comments", "documents", "document_revisions", "attachments", "sync_conflicts", "milestone_meta", "milestone_criterion_marks", "runs", "run_tickets"]) {
      const columns = (store.db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{ name: string }>).map((column) => column.name).filter((name) => !/^void|^retract/.test(name));
      const rows = store.db.prepare(`SELECT ${columns.join(", ")} FROM ${table}`).all() as Array<Record<string, never>>;
      old.exec(`CREATE TABLE ${table} (${columns.join(", ")})`);
      const insert = old.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
      for (const row of rows) insert.run(...columns.map((column) => row[column]!));
    }
    expect(readWorkspaceRows(old, { slug: "test", prefix: "TST" })).toEqual(before);
    old.close();
  });
});

function mkHome(): string {
  return (process.env.STAPLE_HOME ??= mkdtempSync(join(tmpdir(), "staple-hide-plan-home-")));
}
