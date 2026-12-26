/**
 * A void and its restore on several devices (`src/core/void-store.ts`, `design/sync.md`,
 * "Retractions"): every device holds the same void, whichever way it learned of it, and any of them
 * can restore it, one that hydrated from a snapshot included, because what a restore reads
 * travels with the record. Two devices that disagree about one keep the disagreement visible.
 */
import { afterEach, describe, expect, it } from "vitest";
import { runDiagnostics } from "../src/commands/doctor.js";
import { applyToDatabase } from "../src/core/cloud/apply.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { releaseClaim } from "../src/core/cloud/lease.js";
import { voidConflictSql, voidedSql } from "../src/core/visibility.js";
import { assertHandoffWorklog } from "../src/core/worklog-standing.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";

const REPO = "5eed0000-0000-4000-8000-000000000391";
const PERSON = { person: { via: "cli" } } as const;
const VP = "Ada Person";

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

const enable = (machine: Machine) => on(machine, (store) => store.setSetting("labs.retraction", true, VP, PERSON.person));
const voidOn = (machine: Machine, id: string, reason = "scaffolded by mistake", who = VP) => on(machine, (store) => store.voids().void(id, { reason }, who, PERSON));
const restoreOn = (machine: Machine, id: string) => on(machine, (store) => store.voids().restore(id, VP, PERSON));

/** The plan's own tables, which `synchronized-state.ts` leaves out. */
const planOf = (machine: Machine) => ({
  links: machine.db.prepare("SELECT * FROM plan_links ORDER BY idea_id, issue_id").all(),
  blockers: machine.db.prepare("SELECT * FROM plan_blockers ORDER BY idea_id, blocker_id").all(),
  members: machine.db.prepare("SELECT issue_id, milestone_id FROM plan_members ORDER BY issue_id").all(),
});

function expectSame(writer: Machine, ...others: Machine[]): void {
  for (const other of others) {
    expect(differences(other.label, stateOf(writer.db), stateOf(other.db))).toEqual([]);
    expect(planOf(other), other.label).toEqual(planOf(writer));
  }
}

const rowOf = (machine: Machine, id: string) =>
  machine.db.prepare("SELECT status, assignee, cancelled_at, started_at, checkout_agent, voided_at, voided_by, void_reason, void_root, void_prior FROM issues WHERE id = ?").get(id) as Record<string, unknown>;
const reads = (machine: Machine, id: string) =>
  machine.db.prepare(`SELECT ${voidedSql(machine.db)} AS voided, ${voidConflictSql(machine.db)} AS conflict FROM issues WHERE id = ?`).get(id);

/** What the readers of a machine show of a record. */
function shownOn(machine: Machine, id: string) {
  const { store } = machine;
  const has = (issues: readonly { id: string }[]) => issues.some((issue) => issue.id === id);
  return {
    listed: has(store.listIssues({ includeResolved: true })),
    voided: has(store.listIssues({ voided: true })),
    tree: has(store.tree().map((node) => node.issue)),
    queue: store.queue().effectiveQueue().rows.some((row) => row.issueId === id),
  };
}

function voidCheck(machine: Machine) {
  machine.use();
  return runDiagnostics({ dir: machine.dir }).checks.find((check) => check.id === "void-conflicts")!;
}

/** A wrong epic with everything a void has to take out and keep, beside work that is right. */
function build(machine: Machine) {
  enable(machine);
  return on(machine, (store) => {
    const plan = store.plan();
    const [before, after, first, last] = ["Before", "After", "First", "Last"].map((title) => store.createIssue({ title }).id);
    const epic = store.createIssue({ title: "Wrong epic", kind: "epic" }).id;
    const ready = store.createIssue({ title: "Wrong task", parent: epic, status: "todo", blockParentUntilDone: true }).id;
    const waiting = store.createIssue({ title: "Wrong and blocked", parent: epic }).id;
    store.updateIssue(waiting, { status: "blocked", unblockOwner: VP, unblockAction: "decide" }, "agent");
    const dropped = store.createIssue({ title: "Wrong and dropped", parent: epic }).id;
    store.updateIssue(dropped, { status: "cancelled" }, "agent");
    store.setBlockedBy(ready, [before!], "alice");
    store.setBlockedBy(after!, [ready, before!], "bob");
    for (const id of [first!, ready, epic, last!]) store.queue().enqueue(id, { note: "soon" }, "alice");
    const { milestone } = store.milestones().create({ title: "October", acceptanceCriteria: ["Works", "Documented"] }, "agent") as { milestone: { id: string } };
    for (const id of [first!, ready, last!]) store.milestones().addMember(milestone.id, id, {}, "alice");
    store.milestones().markCriterion(milestone.id, 1, { verdict: "met", evidence: [store.getIssue(ready).identifier] }, "bot");
    store.milestones().markCriterion(milestone.id, 2, { verdict: "unmet", evidence: [store.getIssue(waiting).identifier, "a note"], note: "no" }, "bot");
    // Another milestone names one of them without holding it.
    store.setSetting("labs.coordination", true, VP, PERSON.person);
    const november = (store.milestones().create({ title: "November" }, "agent") as { milestone: { id: string } }).milestone.id;
    store.milestones().addMember(november, store.getIssue(waiting).identifier, { reference: true, note: "watch it" }, "carol");
    const idea = plan.capture({ title: "Real idea", plan: READY_PLAN }, "agent").id;
    const other = plan.capture({ title: "Other idea" }, "agent").id;
    plan.update(idea, { maturity: "shaped", horizon: plan.view().horizons[0]!.id }, VP, PERSON);
    plan.adopt(idea, epic, "alice");
    plan.adopt(idea, waiting, "alice", { purpose: "exploration" });
    plan.block(other, idea, "agent");
    return { epic, ready, waiting, dropped, after: after!, milestone: milestone.id, idea, other, ids: [epic, ready, waiting, dropped] };
  });
}

/** What a restore must bring back: everything but the marks a write leaves (its instant, its version). */
function facts(machine: Machine) {
  const state = stateOf(machine.db);
  const strip = (table: string, ...columns: string[]) =>
    [...state[table]!].map(([key, row]) => [key, Object.fromEntries(Object.entries(row).filter(([column]) => !columns.includes(column)))]);
  return {
    issues: strip("issues", "updated_at", "status_version"),
    relations: strip("relations"),
    queue: strip("queue_entries"),
    members: strip("milestone_members"),
    marks: strip("milestone_criterion_marks"),
    references: strip("milestone_refs"),
    plan: planOf(machine),
  };
}

for (const fold of ["service", "tail"] as const) {
  describe(`a void on several devices (${fold} fold)`, () => {
    const options = fold === "tail" ? { maxSnapshotFoldOps: 3 } : {};

    it("reads the same everywhere, and a device that joined by snapshot restores all of it", async () => {
      const machines = start(options);
      const a = machines.machine("a");
      const b = machines.machine("b");
      const made = build(a);
      await sync(a, b);
      expectSame(a, b);
      const was = facts(a);
      expect(was.references).toHaveLength(1);

      const result = voidOn(a, made.epic);
      expect(result.records.map((row) => row.id).sort()).toEqual([...made.ids].sort());
      await sync(a, b);
      const joined = machines.machine("joined");
      await sync(joined);
      for (const machine of [a, b, joined]) {
        expect(made.ids.map((id) => shownOn(machine, id)), machine.label).toEqual(made.ids.map(() => ({ listed: false, voided: true, tree: false, queue: false })));
        for (const id of made.ids) {
          expect(rowOf(machine, id), machine.label).toMatchObject({ status: "cancelled", voided_by: VP, void_reason: "scaffolded by mistake", void_root: made.epic });
          expect(rowOf(machine, id), machine.label).toEqual(rowOf(a, id));
          expect(reads(machine, id), machine.label).toEqual({ voided: 1, conflict: 0 });
        }
        expect(machine.db.prepare("SELECT COUNT(*) AS n FROM milestone_refs").get(), machine.label).toEqual({ n: 0 });
        expect(machine.db.prepare("SELECT COUNT(*) AS n FROM relations WHERE blocker_id = ? OR blocked_id = ?").get(made.ready, made.ready), machine.label).toEqual({ n: 0 });
      }
      expectSame(a, b, joined);
      expect(joined.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'issue_voided'").get()).toEqual({ n: 0 });
      expect(b.store.listEvents(0, 5000).filter((event) => event.kind === "issue_voided").map((event) => event.issueId).sort()).toEqual([...made.ids].sort());

      expect(restoreOn(joined, made.epic).notes).toEqual([]);
      await sync(joined, a, b);
      const later = machines.machine("later");
      await sync(later);
      for (const machine of [joined, a, b, later]) expect(facts(machine), machine.label).toEqual(was);
      expectSame(joined, a, b, later);
      for (const machine of [a, b]) expect(listConflicts(machine.db), machine.label).toEqual([]);
    }, 90_000);

    it("of an idea keeps its status everywhere, and its place in the plan comes back", async () => {
      const machines = start(options);
      const a = machines.machine("a");
      const b = machines.machine("b");
      const made = build(a);
      await sync(a, b);
      const was = facts(a);
      // Its work is a ticket of its own, linked and not beneath it: it stays.
      voidOn(b, made.idea);
      await sync(b, a);
      const joined = machines.machine("joined");
      await sync(joined);
      for (const machine of [a, b, joined]) {
        expect(rowOf(machine, made.idea), machine.label).toMatchObject({ status: "backlog", cancelled_at: null, void_root: made.idea });
        expect(rowOf(machine, made.epic), machine.label).toMatchObject({ voided_at: null });
        expect(planOf(machine), machine.label).toEqual({ links: [], blockers: [], members: [] });
      }
      expectSame(b, a, joined);
      restoreOn(joined, made.idea);
      await sync(joined, a, b);
      for (const machine of [joined, a, b]) expect(facts(machine), machine.label).toEqual(was);
      expectSame(joined, a, b);
    }, 90_000);

    it("clears what described it when it is restored, on a device that hydrates between the two", async () => {
      const machines = start(options);
      const a = machines.machine("a");
      enable(a);
      const id = on(a, (store) => store.createIssue({ title: "Wrong", status: "todo" }).id);
      voidOn(a, id);
      await sync(a);
      const joined = machines.machine("joined");
      await sync(joined);
      restoreOn(a, id);
      await sync(a, joined);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      const cleared = { status: "todo", assignee: null, cancelled_at: null, started_at: null, checkout_agent: null, voided_at: null, voided_by: null, void_reason: null, void_root: null, void_prior: null };
      for (const machine of [a, joined, fresh]) expect(rowOf(machine, id), machine.label).toEqual(cleared);
      expectSame(a, joined, fresh);
    }, 60_000);
  });
}

describe("a void one device makes while another works", () => {
  async function pair() {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    enable(a);
    const id = on(a, (store) => store.createIssue({ title: "Contested", status: "todo", assignee: "alice" }).id);
    await sync(a, b);
    return { machines, a, b, id };
  }

  it("shows beside a claim instead of hiding it, on the device that holds the claim and the one that voided", async () => {
    const { a, b, id } = await pair();
    voidOn(a, id);
    on(b, (store) => store.checkoutIssue(id, "bot"));
    await sync(a, b, a);
    // The claim stands on B, marked; A holds its void, and both hold the disagreement about the status.
    expect(rowOf(b, id)).toMatchObject({ status: "in_progress", checkout_agent: "bot", voided_by: VP, void_root: id });
    expect(reads(b, id)).toEqual({ voided: 0, conflict: 1 });
    expect(rowOf(a, id)).toMatchObject({ status: "cancelled", voided_by: VP });
    for (const machine of [a, b]) expect(listConflicts(machine.db).map((conflict) => conflict.field), machine.label).toContain("status");
    // Every list on B still has it, so the agent working on it and whoever picks up next both see it.
    expect(shownOn(b, id)).toEqual({ listed: true, voided: false, tree: true, queue: true });
    // A learned of the claim, and shows the ticket for it, though its void holds the status there.
    expect(rowOf(a, id)).toMatchObject({ status: "cancelled", checkout_agent: "bot" });
    expect(shownOn(a, id)).toEqual({ listed: true, voided: false, tree: true, queue: false });
    // Nothing tells B's readers it was voided: what the event would narrate did not happen there.
    expect(b.store.listEvents(0, 5000).filter((event) => event.kind === "issue_voided")).toEqual([]);
    // Doctor names it, on the device where the two stand side by side, whether or not the experiment is on.
    on(b, (store) => store.setSetting("labs.retraction", false, VP, PERSON.person));
    expect(voidCheck(b)).toMatchObject({ status: "warn", data: { open: [{ identifier: b.store.getIssue(id).identifier, status: "in_progress", checkedOutBy: "bot", voidedBy: VP, contested: true }], beneath: [] } });
    expect(voidCheck(b).detail).toContain(`staple void restore ${b.store.getIssue(id).identifier} --person`);
    expect(voidCheck(a)).toMatchObject({ status: "warn", data: { open: [{ status: "cancelled", checkedOutBy: "bot", contested: true }] } });
    expect(() => on(b, (store) => store.addComment(id, "still going", "bot", "agent"))).toThrow(/was voided by Ada Person/);
  }, 60_000);

  it("is offered to nobody while the two disagree, and holds up nothing queued behind it", async () => {
    const { a, b, id } = await pair();
    voidOn(a, id);
    const next = on(b, (store) => {
      store.queue().enqueue(id, {}, "bot");
      const other = store.createIssue({ title: "Behind it", status: "todo" });
      store.queue().enqueue(other.id, {}, "bot");
      store.setSetting("queue.policy", "strict", VP, PERSON.person);
      // Moved, not taken: open on B, voided on A, and no one's.
      store.updateIssue(id, { title: "Contested, renamed", status: "backlog" }, "bot");
      return other.id;
    });
    await sync(a, b, a);
    expect(reads(b, id)).toEqual({ voided: 0, conflict: 1 });
    on(b, (store) => {
      const { identifier } = store.getIssue(id);
      const answer = store.queue().effectiveQueue({ actor: "bot" });
      expect(answer.next?.issueId).toBe(next);
      expect(answer.skipped).toMatchObject([{ issueId: id, eligibility: "unavailable", detail: { conflict: "voided_conflict" } }]);
      expect(answer.skipped[0]!.reason).toMatch(new RegExp(`^${identifier} was voided while open on another device; only a person can restore it`));
      const inbox = store.inbox();
      expect(inbox.ready.map((entry) => entry.id)).not.toContain(id);
      expect(inbox.blocked.map((entry) => entry.id)).toContain(id);
      const run = store.runs().start({ actor: "bot", scope: "queue" });
      expect(store.runs().facts(run).waiting).toMatchObject([{ issueId: id, eligibility: "voided_conflict" }]);
      // Strict order steps over it as well: what is behind it is what comes first.
      expect(store.runs().continue({ actor: "bot" })).toMatchObject({ action: "take", issueId: next });
      expect(store.getIssue(next)).toMatchObject({ status: "in_progress", checkoutAgent: "bot" });
    });
  }, 60_000);

  it("ends the run that was working it: the claim is given back, and nothing is resumed", async () => {
    for (const [scope, how] of [["queue", "continue"], ["queue", "stop"], ["epic", "continue"], ["queue", "done"]] as const) {
      const machines = start();
      const [a, b] = [machines.machine("a"), machines.machine("b")];
      enable(a);
      const epic = on(a, (store) => store.createIssue({ title: "Epic", kind: "epic" }).id);
      const id = on(a, (store) => store.createIssue({ title: "Contested", status: "todo", parent: epic }).id);
      const after = on(a, (store) => store.createIssue({ title: "After it", parent: epic }).id);
      await sync(a, b);
      const run = on(b, (store) => {
        const started = store.runs().start({ actor: "bot", scope: scope === "epic" ? epic : "queue" });
        expect(store.runs().continue({ actor: "bot" })).toMatchObject({ action: "take", issueId: id });
        return started.id;
      });
      voidOn(a, id);
      await sync(a, b);
      expect(reads(b, id), how).toEqual({ voided: 0, conflict: 1 });
      on(b, (store) => {
        // Its worklog cannot be written any more, so letting it go does not ask for one.
        expect(() => assertHandoffWorklog(store, id, "bot", "release")).not.toThrow();
        if (how === "stop") {
          expect(store.runs().stop(run, VP)).toMatchObject({ state: "stopped", tickets: [{ issueId: id, outcome: "failed" }] });
        } else {
          expect(store.runs().facts(store.runs().get(run)).workable.map((row) => row.issueId)).not.toContain(id);
          const answer = store.runs().continue({ actor: "bot", ...(how === "done" ? { outcome: "done" as const } : {}) });
          expect(answer).toMatchObject({ action: "take", issueId: after, recorded: { outcome: "failed", reason: expect.stringMatching(/was voided by Ada Person while bot worked it/) } });
        }
        expect(store.getIssue(id)).toMatchObject({ checkoutAgent: null, voided: { by: VP } });
      });
    }
  }, 120_000);

  it("is given back by its holder, lease and claim, and by nothing else", async () => {
    const { a, b, id } = await pair();
    voidOn(a, id);
    on(b, (store) => store.checkoutIssue(id, "bot"));
    await sync(a, b);
    on(b, (store) => {
      expect(() => store.updateIssue(id, { status: "todo" }, "bot")).toThrow(/was voided by/);
      expect(() => store.checkoutIssue(id, "bot")).toThrow(/was voided by/);
    });
    const answer = await releaseClaim(b.store, REPO, id, { home: b.home });
    expect(answer.issue).toMatchObject({ checkoutAgent: null, voided: { by: VP } });
    expect(() => on(b, (store) => store.checkoutIssue(id, "bot"))).toThrow(/was voided by/);
  }, 60_000);

  for (const decision of ["void", "claim"] as const) {
    it(`ends the same on both once a person decides for the ${decision}`, async () => {
      const { machines, a, b, id } = await pair();
      voidOn(a, id);
      on(b, (store) => store.checkoutIssue(id, "bot"));
      await sync(a, b, a);
      if (decision === "void") {
        on(b, () => {
          for (const conflict of listConflicts(b.db)) resolveConflict(b.db, { id: conflict.id, choice: "remote", actor: VP });
        });
        await sync(b, a, b);
        const fresh = machines.machine("fresh");
        await sync(fresh);
        for (const machine of [a, b, fresh]) expect(rowOf(machine, id), machine.label).toMatchObject({ status: "cancelled", cancelled_at: rowOf(a, id).voided_at, voided_by: VP });
        // The claim on B lost the status and still stands, so the ticket stays in sight until it is given up.
        expect(reads(b, id)).toEqual({ voided: 0, conflict: 1 });
        expect(voidCheck(b).detail).toContain(`Keep the void: staple release ${b.store.getIssue(id).identifier} --if-stale 1m`);
        on(b, (store) => store.releaseIssue(id, VP, { ifIdleSeconds: 60 }));
        await sync(b, a);
        for (const machine of [a, b]) {
          expect(rowOf(machine, id), machine.label).toMatchObject({ status: "cancelled", checkout_agent: null, voided_by: VP });
          expect(reads(machine, id), machine.label).toEqual({ voided: 1, conflict: 0 });
          expect(listConflicts(machine.db), machine.label).toEqual([]);
        }
        restoreOn(b, id);
        await sync(b, a);
        for (const machine of [a, b]) expect(rowOf(machine, id), machine.label).toMatchObject({ status: "todo", assignee: "alice", started_at: null, checkout_agent: null, voided_at: null });
        // Nothing of the claim that lost is left to refuse voiding it again.
        for (const machine of [a, b]) expect(on(machine, (store) => store.voids().preview(id)).blockers, machine.label).toEqual([]);
        voidOn(a, id);
        await sync(a, b);
        for (const machine of [a, b]) expect(reads(machine, id), machine.label).toEqual({ voided: 1, conflict: 0 });
      } else {
        expect(restoreOn(b, id).records).toMatchObject([{ from: "in_progress", to: "in_progress" }]);
        on(b, () => {
          for (const conflict of listConflicts(b.db)) resolveConflict(b.db, { id: conflict.id, choice: "local", actor: VP });
        });
        await sync(b, a, b);
        const fresh = machines.machine("fresh");
        await sync(fresh);
        for (const machine of [a, b, fresh]) expect(rowOf(machine, id), machine.label).toMatchObject({ status: "in_progress", cancelled_at: null, voided_at: null, voided_by: null, void_root: null, void_prior: null });
      }
      for (const machine of [a, b]) expect(listConflicts(machine.db), machine.label).toEqual([]);
    }, 60_000);
  }

  it("sends the blockers it stores, the one its readers leave out too", async () => {
    const machines = start();
    const a = machines.machine("a");
    enable(a);
    const { first, second, waits } = on(a, (store) => {
      const [first, second, waits] = ["First", "Second", "Waits"].map((title) => store.createIssue({ title }).id) as [string, string, string];
      store.setBlockedBy(waits, [first, second], "agent");
      return { first, second, waits };
    });
    await sync(a);
    // Voided on another device, its edge added here meanwhile: hidden, and still a row every device holds.
    a.db.prepare("UPDATE issues SET status = 'cancelled', voided_at = '2026-12-01T00:00:00.000Z', void_root = id WHERE id = ?").run(first);
    voidOn(a, second);
    await sync(a);
    expect(a.store.blockersOf(waits)).toEqual([]);
    const sent = machines.server.ops.filter((op) => op.entity === "relation" && op.entityId === waits).at(-1)!.payload as { blockedBy: string[]; edges: object };
    expect(sent.blockedBy).toEqual([first]);
    expect(Object.keys(sent.edges)).toEqual([first]);
  }, 60_000);

  it("says a restore is a reopen, so what it was filed for is its again on every device", async () => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    enable(a);
    const id = on(a, (store) => store.createIssue({ title: "Imported", originKind: "import", originId: "acme#7" }).id);
    await sync(a, b);
    voidOn(a, id);
    await sync(a, b);
    restoreOn(a, id);
    await sync(a);
    const ops = machines.server.ops.filter((op) => op.entity === "issue" && op.entityId === id).map((op) => op.payload as Record<string, unknown>);
    expect(ops.map((payload) => [payload.status, payload.reopens])).toEqual([["backlog", undefined], ["cancelled", undefined], ["backlog", true]]);
    await sync(b);
    expect(b.store.getIssue(id)).toMatchObject({ status: "backlog", originId: "acme#7" });
  }, 60_000);

  it("keeps each person's own void whole until one is chosen, and then has one everywhere", async () => {
    const { machines, a, b, id } = await pair();
    voidOn(a, id, "alice's reason", "alice");
    voidOn(b, id, "bob's reason", "bob");
    await sync(a, b, a);
    expect(rowOf(a, id)).toMatchObject({ voided_by: "alice", void_reason: "alice's reason" });
    expect(rowOf(b, id)).toMatchObject({ voided_by: "bob", void_reason: "bob's reason" });
    for (const machine of [a, b]) expect(listConflicts(machine.db).map((conflict) => conflict.field)).toContain("voided_at");
    on(a, () => {
      for (const conflict of listConflicts(a.db)) resolveConflict(a.db, { id: conflict.id, choice: "remote", actor: VP });
    });
    await sync(a, b, a);
    restoreOn(b, id);
    await sync(b, a);
    const fresh = machines.machine("fresh");
    await sync(fresh);
    for (const machine of [a, b, fresh]) expect(rowOf(machine, id), machine.label).toMatchObject({ status: "todo", voided_at: null, void_prior: null });
    expectSame(a, b, fresh);
  }, 60_000);

  for (const first of ["the void", "the removal"] as const) {
    it(`stays voided everywhere when the cancelled status it went to is removed on another device, ${first} synced first`, async () => {
      const machines = start();
      const [a, b, c] = [machines.machine("a"), machines.machine("b"), machines.machine("c")];
      enable(a);
      const id = on(a, (store) => {
        store.applyStatusOps([{ op: "add", id: "binned", label: "Binned", category: "cancelled" }], VP);
        return store.createIssue({ title: "Wrong", status: "todo" }).id;
      });
      await sync(a, b, c);
      voidOn(a, id);
      on(b, (store) => store.applyStatusOps([{ op: "remove", id: "cancelled", migrateTo: "todo" }], VP));
      const [one, two] = first === "the void" ? [a, b] : [b, a];
      // Never open in between either, on the device the other's write has just reached.
      for (const machine of [one, two, c, one, two, c]) {
        await sync(machine);
        if (rowOf(machine, id).voided_at !== null) expect(reads(machine, id), machine.label).toEqual({ voided: 1, conflict: 0 });
      }
      const fresh = machines.machine("fresh");
      await sync(fresh);
      for (const machine of [a, b, c, fresh]) {
        expect(rowOf(machine, id), machine.label).toMatchObject({ status: "binned", voided_by: VP });
        expect(reads(machine, id), machine.label).toEqual({ voided: 1, conflict: 0 });
      }
      expectSame(a, b, fresh);
      restoreOn(fresh, id);
      await sync(fresh, a, b);
      for (const machine of [a, b, fresh]) expect(rowOf(machine, id), machine.label).toMatchObject({ status: "todo", voided_at: null });
    }, 60_000);
  }

  it("stays voided from the moment a removal arrives, before anything else says where it went", async () => {
    const { a, id } = await pair();
    on(a, (store) => store.applyStatusOps([{ op: "add", id: "binned", label: "Binned", category: "cancelled" }], VP));
    const dropped = on(a, (store) => store.createIssue({ title: "Cancelled, not voided", status: "cancelled" }).id);
    voidOn(a, id);
    const removal = { entity: "status", entityId: "cancelled", verb: "delete", payload: { migrateTo: "todo" }, actor: "b", deviceId: "device-b", at: new Date().toISOString(), opId: "c".repeat(32) };
    on(a, () => applyToDatabase(a.db, removal as Parameters<typeof applyToDatabase>[1]));
    expect(rowOf(a, dropped)).toMatchObject({ status: "todo" });
    expect(rowOf(a, id)).toMatchObject({ status: "binned" });
  }, 60_000);

  it("leaves a ticket filed under it meanwhile in sight, and the restore of the epic takes nothing from it", async () => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    enable(a);
    const epic = on(a, (store) => store.createIssue({ title: "Epic", kind: "epic" }).id);
    await sync(a, b);
    voidOn(a, epic);
    const child = on(b, (store) => store.createIssue({ title: "Filed meanwhile", parent: epic }).id);
    await sync(a, b, a);
    for (const machine of [a, b]) expect(rowOf(machine, child), machine.label).toMatchObject({ status: "backlog", voided_at: null });
    // Out of sight above it, the epic takes neither the ticket nor its place in the queue along.
    for (const machine of [a, b]) {
      expect(shownOn(machine, child), machine.label).toEqual({ listed: true, voided: false, tree: true, queue: true });
      expect(machine.store.context(child).ancestors, machine.label).toEqual([]);
    }
    for (const machine of [a, b]) {
      const identifier = machine.store.getIssue(child).identifier;
      expect(voidCheck(machine), machine.label).toMatchObject({ status: "warn", data: { open: [], beneath: [{ identifier, status: "backlog", parent: machine.store.getIssue(epic).identifier }] } });
    }
    restoreOn(a, epic);
    await sync(a, b);
    for (const machine of [a, b]) expect(rowOf(machine, epic), machine.label).toMatchObject({ status: "backlog", voided_at: null });
    expectSame(a, b);
  }, 60_000);
});

describe("an idea one device links to a live epic while another voids it", () => {
  it("claims nothing: the epic stays a feature on its horizon, and can be moved to another", async () => {
    const machines = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    enable(a);
    const { epic, ticket, idea, now, next } = on(a, (store) => {
      const plan = store.plan();
      const [first, second] = plan.view().horizons;
      const epic = store.createIssue({ title: "Live epic", kind: "epic" }).id;
      const ticket = store.createIssue({ title: "Its ticket", parent: epic, status: "todo" }).id;
      plan.scheduleEpic(epic, first!.id, VP, PERSON);
      return { epic, ticket, idea: plan.capture({ title: "Wrong idea", plan: READY_PLAN, maturity: "shaped" }, VP, PERSON).id, now: first!.id, next: second!.id };
    });
    await sync(a, b);
    on(b, (store) => store.plan().adopt(idea, epic, "bot"));
    voidOn(a, idea);
    await sync(a, b, a);
    on(b, (store) => store.checkoutIssue(ticket, "bot"));
    await sync(b, a);

    const seen = (machine: Machine) => {
      machine.use();
      const plan = machine.store.plan();
      const [onNow, onNext] = [now, next].map((id) => plan.view().horizons.find((horizon) => horizon.id === id)!.memberCount);
      return {
        voided: machine.store.getIssue(idea).voided !== undefined,
        features: plan.plainEpics().map((feature) => [feature.title, feature.state, feature.horizonId]),
        started: plan.startedFeatures().features.map((feature) => feature.title),
        ticketOn: plan.horizonsOf([ticket]).get(ticket)?.id,
        members: [onNow, onNext],
      };
    };
    for (const machine of [a, b]) {
      expect(seen(machine), machine.label).toEqual({ voided: true, features: [["Live epic", "started", now]], started: ["Live epic"], ticketOn: now, members: [1, 0] });
    }
    on(b, (store) => store.plan().scheduleEpic(epic, next, VP, PERSON));
    await sync(b, a);
    for (const machine of [a, b]) {
      expect(seen(machine), machine.label).toEqual({ voided: true, features: [["Live epic", "started", next]], started: ["Live epic"], ticketOn: next, members: [0, 1] });
    }
    expectSame(a, b);
  }, 60_000);
});
