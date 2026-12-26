/**
 * Undoing a scaffold (`src/core/unscaffold.ts`, design/plan.md, "Undoing a scaffold"): its tasks
 * are voided, what it wrote on the epic is taken back while it still says what it wrote, the epic
 * is the idea it was under the number it kept, and scaffolding it again makes fresh tickets under
 * the epic's old number. What anybody else did stands in the way, named, or stays.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { criteriaMarks, markCriterion } from "../src/core/criterion-marks.js";
import { Hub } from "../src/core/hub.js";
import type { PlanPatch } from "../src/core/plan-sections.js";
import { scaffoldOriginId, scaffoldTaskId } from "../src/core/plan-provenance.js";
import type { PlanStore } from "../src/core/plan-store.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { scopeFactsOf } from "../src/core/scoped-graph.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError } from "../src/core/types.js";
import { ticketCard } from "../src/mcp-ticket-card.js";
import { voidedLine } from "../src/core/void-words.js";
import { initWorkspace } from "../src/core/workspace.js";

const VP = "Ada Person";
const PERSON = { person: { via: "cli" } } as const;
const PLAN: PlanPatch = {
  goal: "Checkout as a product.",
  breakdown: [
    { key: "1.1", title: "Spike the provider", estimate: "3h", dependsOn: [], acceptance: "Findings written" },
    { key: "1.2", title: "Rate limits", estimate: "2h", dependsOn: ["1.1"], acceptance: null },
  ],
  acceptance: ["A pinned client keeps working"],
};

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

function refused(fn: () => unknown, code = "validation"): StapleError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StapleError);
    expect((error as StapleError).code).toBe(code);
    return error as StapleError;
  }
  throw new Error(`expected a ${code} refusal`);
}

const shaped = (title = "Checkout", sections: PlanPatch = PLAN, extra: { parent?: string } = {}): string =>
  plan.capture({ title, maturity: "shaped", plan: sections, ...extra }, VP, PERSON).id;
const scaffold = (id: string) => plan.scaffold(id, plan.scaffoldPreview(id).fingerprint, "agent", PERSON);
const undo = (id: string, reason = "wrong breakdown") => store.unscaffolds().unscaffold(id, { reason }, VP, PERSON);
const preview = (id: string) => store.unscaffolds().preview(id);
const row = (id: string) => store.db.prepare("SELECT * FROM issues WHERE id = ?").get(id) as Record<string, unknown>;
const tasks = (id: string) => store.listIssues({ parent: id, includeResolved: true }).filter((issue) => issue.kind === "task");
const problemsOf = (id: string) => Object.fromEntries(preview(id).blockers.map((entry) => [entry.identifier, entry.problems.join("; ")]));
const events = (id: string, kind: string) => store.listEvents(0, 1000).filter((event) => event.issueId === id && event.kind === kind);

describe("undoing a scaffold", () => {
  it("voids the tasks it made, takes back what it wrote and returns the epic to the idea it was", () => {
    const id = shaped();
    plan.update(id, { horizon: plan.view().horizons[0]!.id, plannedStart: "2026-12-01", plannedTarget: "2026-12-20" }, VP, PERSON);
    const before = row(id);
    scaffold(id);
    const epic = store.getIssue(id);
    const made = tasks(id);
    expect(made).toHaveLength(2);
    expect(row(id)).toMatchObject({ scaffold_promoted: 1, plan_idea_number: before.identifier, plan_baseline_target: "2026-12-20" });
    store.queue().enqueue(id, {}, VP);
    store.addComment(id, "Keep this", "agent", "agent");

    const shown = preview(id);
    expect(shown).toMatchObject({ root: { identifier: epic.identifier, number: before.identifier, becomesIdea: true }, subIdeas: [], blockers: [], keeps: [] });
    expect(shown.records.map((record) => record.identifier)).toEqual(made.map((task) => task.identifier));
    expect(shown.removes).toEqual([
      `${epic.identifier} loses the plan document and acceptance criteria the scaffold wrote`,
      `${epic.identifier} leaves the pickup queue`,
    ]);

    const done = store.unscaffolds().unscaffold(epic.identifier, { reason: "wrong breakdown", expect: shown.fingerprint }, VP, PERSON);
    expect(done).toMatchObject({ reason: "wrong breakdown", warnings: [] });
    expect(row(id)).toMatchObject({
      identifier: before.identifier,
      kind: "idea",
      status: before.status,
      derived_status: null,
      acceptance_criteria: null,
      plan_maturity: "shaped",
      // Permanent: it never leaves the record.
      plan_idea_number: before.identifier,
      plan_ticket_number: epic.identifier,
      plan_horizon_id: before.plan_horizon_id,
      plan_baseline_start: "2026-12-01",
      plan_baseline_target: "2026-12-20",
      scaffold_generation: 1,
      scaffold_promoted: 0,
      voided_at: null,
    });
    for (const task of made) expect(row(task.id)).toMatchObject({ status: "cancelled", voided_by: VP, void_reason: "wrong breakdown", void_root: id });
    expect(tasks(id)).toEqual([]);
    expect(store.retractedDocuments(id)).toMatchObject([{ key: "plan", by: VP, reason: "wrong breakdown" }]);
    expect(store.queue().entries()).toEqual([]);
    // It is an idea by both its numbers, with everything else on it.
    expect(store.getIssue(epic.identifier)).toMatchObject({ id, identifier: before.identifier, ticketNumber: epic.identifier });
    expect(store.listComments(id)).toHaveLength(1);
    expect(plan.ideaView(id)).toMatchObject({ state: "shaped", promoted: false, scaffolded: false, identifier: null, number: before.identifier });
    expect(events(id, "idea_unscaffolded").map((event) => event.payload)).toEqual([
      { identifier: epic.identifier, generation: 1, reason: "wrong breakdown", root: before.identifier, rootId: id, tasks: 2, via: "cli" },
    ]);
    // No idea number was minted for it: the next capture takes the next one.
    const next = plan.capture({ title: "Next" }, "agent");
    expect(next.number).toBe(`I-TST-${Number(String(before.identifier).split("-").at(-1)) + 1}`);
  });

  it("scaffolds again into fresh tickets, under the number the epic had", () => {
    const id = shaped();
    scaffold(id);
    const first = store.getIssue(id).identifier;
    const old = tasks(id);
    undo(id);
    const rows = plan.detail(id).plan.breakdown;
    expect(plan.scaffoldPreview(id).tasks.map((task) => task.existing)).toEqual([null, null]);
    plan.update(id, { plan: { acceptance: ["Another criterion"] } }, VP, PERSON);
    scaffold(id);

    expect(store.getIssue(id)).toMatchObject({ identifier: first, kind: "epic", acceptanceCriteria: ["Another criterion"] });
    expect(store.getIssue(id).ticketNumber).toBeUndefined();
    const fresh = tasks(id);
    expect(fresh.map((task) => task.id)).toEqual(rows.map((entry) => scaffoldTaskId(id, entry.id, 1)));
    expect(fresh.map((task) => task.originId)).toEqual(rows.map((entry) => `${id}/${entry.id}#g1`));
    expect(fresh.some((task) => old.some((gone) => gone.id === task.id || gone.identifier === task.identifier))).toBe(false);
    expect(store.blockersOf(fresh[1]!.id).map((blocker) => blocker.id)).toEqual([fresh[0]!.id]);
    expect(store.getDocument(id, "plan").body).toContain("Checkout as a product.");
    // The mark on the origin is no part of the row it names.
    expect(store.context(fresh[0]!.id).scaffoldedFrom).toMatchObject({ ideaId: id, rowId: rows[0]!.id, rowKey: "1.1", identifier: first });
    // Nor is a row planned work beside the task made from it.
    const facts = scopeFactsOf(store, "test", first);
    expect(facts.records.flatMap((record) => record.rows.map((entry) => entry.task))).toEqual(fresh.map((task) => task.identifier));
    // And round again: the third scaffold is its own.
    undo(id);
    scaffold(id);
    expect(tasks(id).map((task) => task.originId)).toEqual(rows.map((entry) => scaffoldOriginId(id, entry.id, 2)));
    expect(store.getIssue(id).identifier).toBe(first);
  });

  it("keeps the first scaffold's ids and origins as they were", () => {
    expect(scaffoldTaskId("idea", "row", null)).toBe(scaffoldTaskId("idea", "row", 0));
    expect(scaffoldTaskId("idea", "row", 0)).toBe("e164f0dd-7a05-837f-b68d-3556ae46d954");
    expect(scaffoldOriginId("idea", "row", null)).toBe("idea/row");
    expect(scaffoldTaskId("idea", "row", 1)).not.toBe(scaffoldTaskId("idea", "row", 0));
  });

  it("makes the tasks afresh in a workspace whose cancelled status the live-origin index does not know", () => {
    store.applyStatusOps([{ op: "add", id: "binned", label: "Binned", category: "cancelled" }], VP);
    store.applyStatusOps([{ op: "remove", id: "cancelled", migrateTo: "binned" }], VP);
    const id = shaped();
    scaffold(id);
    const old = tasks(id);
    undo(id);
    expect(row(old[0]!.id).status).toBe("binned");
    scaffold(id);
    expect(store.listIssues({ parent: id })).toHaveLength(2);
  });

  it("undoes the sub-ideas scaffolded under it, and leaves one that is still an idea", () => {
    const root = plan.capture({ title: "Platform", plan: { ...PLAN, breakdown: [] } }, "agent").id;
    const child = shaped("Keys", PLAN, { parent: root });
    const grandchild = shaped("Rotation", { ...PLAN, breakdown: [{ key: "a", title: "Rotate", estimate: "1h", dependsOn: [], acceptance: "Rotated" }] }, { parent: child });
    const waiting = plan.capture({ title: "Later", parent: root }, "agent").id;
    plan.update(root, { maturity: "shaped" }, VP, PERSON);
    scaffold(root);
    expect([root, child, grandchild].map((id) => row(id).scaffold_promoted)).toEqual([1, 1, 1]);
    const made = [...tasks(child), ...tasks(grandchild)];
    expect(made).toHaveLength(3);
    const numbers = [root, child, grandchild].map((id) => row(id).plan_idea_number);

    const done = undo(root);
    expect(done.subIdeas.map((entry) => entry.id).sort()).toEqual([child, grandchild].sort());
    expect([root, child, grandchild].map((id) => row(id).identifier)).toEqual(numbers);
    expect([root, child, grandchild, waiting].map((id) => [row(id).kind, row(id).scaffold_generation])).toEqual([["idea", 1], ["idea", 1], ["idea", 1], ["idea", null]]);
    expect(new Set(made.map((task) => row(task.id).void_root))).toEqual(new Set([root]));
    expect(row(child).parent_id).toBe(root);
    scaffold(root);
    expect([...tasks(child), ...tasks(grandchild)]).toHaveLength(3);
  });

  it("undoes one sub-idea alone, and its parent epic no longer counts it", () => {
    const root = plan.capture({ title: "Platform", plan: { ...PLAN, breakdown: [] } }, "agent").id;
    const child = shaped("Keys", PLAN, { parent: root });
    plan.update(root, { maturity: "shaped" }, VP, PERSON);
    scaffold(root);
    // The epic says what is under it, by derivation.
    for (const task of tasks(child)) store.updateIssue(task.id, { status: "blocked", unblockOwner: VP, unblockAction: "decide" }, "agent");
    expect([row(root).status, row(child).status]).toEqual(["blocked", "blocked"]);
    undo(child);
    expect(row(child)).toMatchObject({ kind: "idea", status: "backlog", scaffold_generation: 1 });
    expect(row(root)).toMatchObject({ kind: "epic", status: "backlog", scaffold_generation: null });
  });

  it("takes the epic out of what an idea has no place in, and leaves nothing waiting on it", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    const [waits, before] = [store.createIssue({ title: "Waits" }), store.createIssue({ title: "Before" })];
    store.setBlockedBy(waits.id, [id], "agent");
    store.setBlockedBy(id, [before.id], "agent");
    const { milestone } = store.milestones().create({ title: "October" }, "agent") as { milestone: { id: string; identifier: string } };
    store.milestones().addMember(milestone.id, id, {}, "agent");
    expect(preview(id).removes).toEqual(expect.arrayContaining([
      `${waits.identifier} no longer waits on ${identifier}`,
      `${identifier} no longer waits on ${before.identifier}`,
      `${identifier} leaves milestone ${milestone.identifier}`,
    ]));
    undo(id);
    expect([store.blockersOf(waits.id), store.blockersOf(id)]).toEqual([[], []]);
    expect(store.milestones().milestoneOf(id)).toBeNull();
  });

  it("follows a task that was moved out from under the epic, and one that was cancelled as a stand-in for this", () => {
    const id = shaped();
    scaffold(id);
    const [first, second] = tasks(id);
    const elsewhere = store.createIssue({ title: "Elsewhere", kind: "epic" }).id;
    store.updateIssue(first!.id, { parent: elsewhere }, "agent");
    store.updateIssue(second!.id, { status: "cancelled" }, "agent");
    expect(row(id).status).toBe("cancelled");
    expect(undo(id).records.map((record) => record.id).sort()).toEqual([first!.id, second!.id].sort());
    expect(row(id)).toMatchObject({ kind: "idea", status: "backlog", cancelled_at: null });
    expect(store.listIssues({ parent: elsewhere, includeResolved: true })).toEqual([]);
  });
});

describe("what stays", () => {
  it("keeps a plan document and criteria somebody changed since, and says so", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    store.putDocument(id, "plan", "# Mine now\n", { author: VP });
    store.updateIssue(id, { acceptanceCriteria: ["Mine too"] }, VP);
    const shown = preview(id);
    expect(shown.removes).toEqual([]);
    expect(shown.keeps).toEqual([
      `The plan document of ${identifier} stays: it was written or changed by somebody else`,
      `The acceptance criteria of ${identifier} stay: they are not the ones the scaffold wrote`,
    ]);
    undo(id);
    expect(store.getDocument(id, "plan").body).toBe("# Mine now\n");
    expect(store.getIssue(id).acceptanceCriteria).toEqual(["Mine too"]);
  });

  it("knows what it wrote after the plan was corrected, or the document put back", () => {
    const id = shaped();
    scaffold(id);
    const written = store.getDocument(id, "plan");
    store.putDocument(id, "plan", "# Mine\n", { author: "agent" });
    store.revertDocument(id, "plan", written.revision, { reason: "back", person: PERSON.person }, VP);
    plan.update(id, { plan: { acceptance: ["Corrected"] } }, VP, PERSON);
    undo(id);
    expect(store.listDocuments(id).map((doc) => doc.key)).not.toContain("plan");
    expect(store.getIssue(id).acceptanceCriteria).toBeNull();
  });

  it("keeps the criteria a converted ticket already had, though the plan repeats them", () => {
    const criteria = PLAN.acceptance!;
    const ticket = store.createIssue({ title: "Should have been an idea", acceptanceCriteria: criteria });
    plan.convertTicket(ticket.identifier, "agent");
    plan.update(ticket.id, { plan: PLAN }, "agent");
    plan.update(ticket.id, { maturity: "shaped" }, VP, PERSON);
    for (let round = 0; round < 2; round += 1) {
      scaffold(ticket.id);
      const { identifier } = store.getIssue(ticket.id);
      const shown = preview(ticket.id);
      expect(shown.removes).toEqual([`${identifier} loses the plan document the scaffold wrote`]);
      expect(shown.keeps).toEqual([`The acceptance criteria of ${identifier} stay: nothing records that the scaffold wrote them`]);
      undo(ticket.id);
      expect(store.getIssue(ticket.id).acceptanceCriteria).toEqual(criteria);
    }
  });

  it("keeps criteria no record says a scaffold wrote: one an earlier build made, or beside a plan document of somebody's own", () => {
    const older = shaped("Older");
    scaffold(older);
    store.db.prepare("UPDATE document_revisions SET change_summary = 'scaffolded from the idea' WHERE issue_id = ? AND key = 'plan'").run(older);
    expect(preview(older).keeps).toEqual([expect.stringMatching(/^The acceptance criteria of .* stay: nothing records/)]);
    expect(preview(older).removes).toEqual([expect.stringMatching(/loses the plan document the scaffold wrote$/)]);
    // The scaffold before last wrote criteria; a person wrote these, and the last scaffold left them.
    const again = shaped("Again");
    scaffold(again);
    store.putDocument(again, "plan", "# Mine\n", { author: VP });
    undo(again);
    expect(store.getIssue(again).acceptanceCriteria).toBeNull();
    store.db.prepare("UPDATE issues SET acceptance_criteria = ? WHERE id = ?").run(JSON.stringify(PLAN.acceptance), again);
    scaffold(again);
    undo(again);
    expect(store.getIssue(again).acceptanceCriteria).toEqual(PLAN.acceptance);
  });

  it("takes the marks on the criteria it clears with them, so the next scaffold's are unmarked", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    markCriterion(store, id, 1, { verdict: "met", evidence: ["Seen in the demo"] }, VP);
    expect(criteriaMarks(store, store.getIssue(id))?.met).toBe(true);
    expect(preview(id).removes).toEqual([`${identifier} loses the plan document and acceptance criteria the scaffold wrote, with the marks on them`]);
    undo(id);
    scaffold(id);
    expect(store.getIssue(id).acceptanceCriteria).toEqual(PLAN.acceptance);
    expect(criteriaMarks(store, store.getIssue(id))).toBeNull();
  });

  it("keeps a plan document a person made an instruction", () => {
    const id = shaped();
    scaffold(id);
    store.putDocument(id, "plan", store.getDocument(id, "plan").body, { author: VP, instructions: true });
    undo(id);
    expect(store.getDocument(id, "plan").instructions).toBe(true);
  });

  it("leaves an epic scaffolded before the promotion was recorded an epic, and scaffolds it again", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    store.db.prepare("UPDATE issues SET scaffold_promoted = NULL WHERE id = ?").run(id);
    const old = tasks(id);
    expect(preview(id)).toMatchObject({ root: { becomesIdea: false }, keeps: [`${identifier} stays an epic: it was promoted on its own, or scaffolded before that was recorded`] });
    undo(id);
    expect(row(id)).toMatchObject({ identifier, kind: "epic", scaffold_generation: 1, plan_ticket_number: null, acceptance_criteria: null });
    expect(tasks(id)).toEqual([]);
    expect(refused(() => store.voids().restore(old[0]!.id, VP, PERSON)).message).toMatch(/has been undone since/);
    scaffold(id);
    expect(tasks(id)).toHaveLength(2);
  });

  it("undoes a scaffold an earlier build made without naming its origin", () => {
    const id = shaped();
    scaffold(id);
    store.db.prepare("UPDATE issues SET origin_kind = 'manual', origin_id = NULL WHERE parent_id = ?").run(id);
    expect(undo(id).records).toHaveLength(2);
  });

  it("keeps the number a converted ticket had, and takes that one when it is scaffolded again", () => {
    const ticket = store.createIssue({ title: "Should have been an idea" });
    plan.convertTicket(ticket.identifier, "agent");
    plan.update(ticket.id, { plan: PLAN }, "agent");
    plan.update(ticket.id, { maturity: "shaped" }, VP, PERSON);
    scaffold(ticket.id);
    const epic = store.getIssue(ticket.id).identifier;
    expect(epic).not.toBe(ticket.identifier);
    undo(ticket.id);
    expect(row(ticket.id).plan_ticket_number).toBe(ticket.identifier);
    // The epic's own number is an alias here, and names the idea still.
    expect(store.getIssue(epic).id).toBe(ticket.id);
    scaffold(ticket.id);
    expect(store.getIssue(ticket.id).identifier).toBe(ticket.identifier);
  });

  it("takes the next number when another issue holds the one the epic had", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    undo(id);
    const other = store.createIssue({ title: "Renumbered onto it" });
    store.db.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run(identifier, other.id);
    scaffold(id);
    const minted = store.getIssue(id).identifier;
    expect(minted).not.toBe(identifier);
    // It no longer claims the number the other issue holds, and the next undo keeps the one it has.
    expect(store.getIssue(id).ticketNumber).toBeUndefined();
    undo(id);
    expect(row(id).plan_ticket_number).toBe(minted);
    scaffold(id);
    expect(store.getIssue(id).identifier).toBe(minted);
  });

  it("takes the next number when another record keeps the one the epic had", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    undo(id);
    const other = plan.capture({ title: "Keeps it" }, "agent");
    store.db.prepare("UPDATE issues SET plan_ticket_number = ? WHERE id = ?").run(identifier, other.id);
    scaffold(id);
    expect(store.getIssue(id).identifier).not.toBe(identifier);
    expect(row(id).plan_ticket_number).toBeNull();
  });

  it("leaves a converted ticket's number alone at its first scaffold, held elsewhere or not", () => {
    const ticket = store.createIssue({ title: "Should have been an idea" });
    plan.convertTicket(ticket.identifier, "agent");
    plan.update(ticket.id, { plan: PLAN }, "agent");
    plan.update(ticket.id, { maturity: "shaped" }, VP, PERSON);
    const other = store.createIssue({ title: "Renumbered onto it" });
    store.db.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run(ticket.identifier, other.id);
    scaffold(ticket.id);
    expect(row(ticket.id).plan_ticket_number).toBe(ticket.identifier);
  });

  it("takes the epic's old number back when it is promoted without a scaffold, and that promotion is not undone", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    undo(id);
    plan.promote(id, VP, PERSON);
    expect(row(id)).toMatchObject({ identifier, kind: "epic", scaffold_promoted: 0 });
    expect(refused(() => preview(id)).message).toMatch(/no scaffold to undo/);
  });
});

describe("what refuses it", () => {
  it("names every task somebody started, claimed or finished", () => {
    const id = shaped();
    scaffold(id);
    const [first] = tasks(id);
    store.checkoutIssue(first!.id, "agent");
    expect(problemsOf(id)[first!.identifier]).toMatch(/is checked out by agent/);
    const error = refused(() => undo(id));
    expect(error.message).toMatch(new RegExp(`cannot be undone: ${first!.identifier} "1.1 Spike the provider" is checked out by agent`));
    // The epic only reports it.
    expect(preview(id).blockers.map((entry) => entry.identifier)).toEqual([first!.identifier]);
    expect(row(id)).toMatchObject({ kind: "epic", scaffold_generation: null });
    expect(row(first!.id).voided_at).toBeNull();
  });

  it("names work somebody added: a child of the epic, one under a task, and one an idea they promoted", () => {
    const root = shaped("Platform");
    const child = shaped("Keys", PLAN, { parent: root });
    scaffold(root);
    const promoted = shaped("On its own", PLAN, { parent: root });
    plan.promote(promoted, VP, PERSON);
    const added = store.createIssue({ title: "Added", parent: root });
    const under = store.createIssue({ title: "Subtask", parent: tasks(child)[0]!.id });
    const problems = problemsOf(root);
    expect(problems[added.identifier]).toMatch(new RegExp(`is under ${store.getIssue(root).identifier} and the scaffold did not make it`));
    expect(problems[store.getIssue(promoted).identifier]).toMatch(/the scaffold did not make it/);
    expect(problems[under.identifier]).toMatch(/was added under a task the scaffold made/);
    expect(Object.keys(problems)).toHaveLength(3);
  });

  it("names a sub-idea somebody promoted after its scaffold was undone", () => {
    const root = shaped("Platform");
    const child = shaped("Keys", PLAN, { parent: root });
    scaffold(root);
    undo(child);
    plan.promote(child, VP, PERSON);
    const { identifier } = store.getIssue(child);
    expect(problemsOf(root)).toEqual({ [identifier]: `is under ${store.getIssue(root).identifier} and the scaffold did not make it (move it out or void it first)` });
    expect(preview(root).subIdeas).toEqual([]);
    refused(() => undo(root));
    expect(row(child)).toMatchObject({ kind: "epic", scaffold_generation: 1 });
  });

  it("names a task voided here and moved on another device", () => {
    const id = shaped();
    scaffold(id);
    const [first] = tasks(id);
    store.voids().void(first!.id, { reason: "not this one" }, VP, PERSON);
    // As a merge leaves it: the void, and the status somebody else set meanwhile.
    store.db.prepare("UPDATE issues SET status = 'todo', cancelled_at = NULL WHERE id = ?").run(first!.id);
    expect(problemsOf(id)).toEqual({ [first!.identifier]: "was voided on one device and worked on on another (staple doctor says how to settle it)" });
  });

  it("names an epic somebody worked through a flow, which an idea has no place in", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    store.db.prepare("UPDATE issues SET flow_id = 'review-twice' WHERE id = ?").run(id);
    expect(problemsOf(id)).toEqual({ [identifier]: "was worked through a flow, and an idea follows none" });
    // One that stays an epic keeps its place.
    store.db.prepare("UPDATE issues SET scaffold_promoted = NULL WHERE id = ?").run(id);
    expect(preview(id).blockers).toEqual([]);
  });

  it("names a hold on pickup, and an idea number that is not the epic's alone", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    const number = String(row(id).plan_idea_number);
    store.db.prepare("UPDATE issues SET pickup_hold = '{}' WHERE id = ?").run(id);
    expect(problemsOf(id)).toEqual({ [identifier]: "is held from pickup (settle the hold first)" });
    store.db.prepare("UPDATE issues SET pickup_hold = NULL WHERE id = ?").run(id);
    const contested = (held: string) => ({ [identifier]: `has an idea number another device's idea holds too, ${held} (sync first)` });
    // A stand-in, until sync settles it.
    store.db.prepare("UPDATE issues SET plan_idea_number = ? WHERE id = ?").run(`${number}+4`, id);
    expect(problemsOf(id)).toEqual(contested(`${number}+4`));
    store.db.prepare("UPDATE issues SET plan_idea_number = ? WHERE id = ?").run(number, id);
    expect(preview(id).blockers).toEqual([]);
    // Another idea holds it.
    const other = plan.capture({ title: "Other" }, "agent");
    store.db.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run(number, other.id);
    expect(problemsOf(id)).toEqual(contested(number));
  });

  it("does not count work that was voided on its own", () => {
    const id = shaped();
    scaffold(id);
    const added = store.createIssue({ title: "Added by mistake", parent: id });
    store.voids().void(added.id, { reason: "mistake" }, VP, PERSON);
    undo(id);
    expect(row(added.id).void_root).toBe(added.id);
  });

  it("names delivery links either way, and lets research be", () => {
    const id = shaped();
    const spike = store.createIssue({ title: "Spike", kind: "spike" });
    plan.adopt(id, spike.id, "agent", { purpose: "exploration" });
    scaffold(id);
    expect(preview(id).blockers).toEqual([]);
    const work = store.createIssue({ title: "Work" });
    plan.adopt(id, work.id, "agent");
    const { identifier } = store.getIssue(id);
    expect(problemsOf(id)[identifier]).toMatch(new RegExp(`is delivered by ${work.identifier}`));
    plan.unlink(id, work.id, "agent");
    const other = plan.capture({ title: "Other", maturity: "shaped", plan: PLAN }, VP, PERSON);
    plan.adopt(other.id, id, "agent");
    expect(problemsOf(id)[identifier]).toMatch(new RegExp(`is linked to the idea "Other" \\(${other.number}\\)`));
  });

  it("names what an idea cannot have on the epic itself, and asks an epic that stays one for none of it", () => {
    const id = shaped();
    scaffold(id);
    const { identifier } = store.getIssue(id);
    const outside = store.createIssue({ title: "Ordinary work", kind: "epic" });
    // As another device, or an earlier build, may have left it.
    const under = (parent: string | null) => store.db.prepare("UPDATE issues SET parent_id = ? WHERE id = ?").run(parent, id);
    under(outside.id);
    expect(problemsOf(id)[identifier]).toBe(`is under ${outside.identifier}, which is not part of the plan (move it out first)`);
    under(null);
    store.gateIssue(id, { owner: VP }, "agent");
    expect(problemsOf(id)[identifier]).toMatch(/is parked behind a review gate awaiting Ada Person/);
    // One that stays an epic keeps its gate; its tasks are all that is asked about.
    store.db.prepare("UPDATE issues SET scaffold_promoted = NULL WHERE id = ?").run(id);
    expect(preview(id).blockers).toEqual([]);
  });

  it("says when there is nothing to undo", () => {
    const ticket = store.createIssue({ title: "Plain" });
    expect(refused(() => preview(ticket.id)).message).toMatch(/not part of the plan/);
    expect(refused(() => preview(shaped())).message).toMatch(/it is an idea that made no tasks/);
    const promoted = shaped("Promoted");
    plan.promote(promoted, VP, PERSON);
    expect(refused(() => preview(promoted)).message).toMatch(/no scaffold to undo/);
  });

  it("needs a reason, a person, and what the preview showed", () => {
    const id = shaped();
    scaffold(id);
    const { fingerprint } = preview(id);
    const { unscaffold } = { unscaffold: (input: { reason: string; expect?: string }, options: object = PERSON) => store.unscaffolds().unscaffold(id, input, VP, options) };
    expect(refused(() => unscaffold({ reason: "  " })).message).toMatch(/needs a reason/);
    expect(refused(() => unscaffold({ reason: "wrong" }, {})).detail).toMatchObject({ personOnly: true });
    expect(refused(() => unscaffold({ reason: "wrong", expect: "" })).message).toMatch(/fingerprint is empty/);
    store.updateIssue(tasks(id)[0]!.id, { status: "todo" }, "agent");
    expect(refused(() => unscaffold({ reason: "wrong", expect: fingerprint }), "revision_conflict").message).toMatch(/changed since the preview/);
    unscaffold({ reason: "wrong", expect: preview(id).fingerprint });
  });

  it("is off with the experiment, and what was undone stays undone", () => {
    const id = shaped();
    scaffold(id);
    store.setSetting("labs.retraction", false, VP, PERSON.person);
    expect(refused(() => preview(id), "feature_off").message).toBeTruthy();
    expect(refused(() => undo(id), "feature_off").message).toBeTruthy();
    // Refused by the undo itself, not by the document it would retract.
    store.putDocument(id, "plan", "# Mine\n", { author: "agent" });
    expect(refused(() => undo(id), "feature_off").message).toBeTruthy();
    store.setSetting("labs.retraction", true, VP, PERSON.person);
    const old = tasks(id);
    undo(id);
    store.setSetting("labs.retraction", false, VP, PERSON.person);
    expect(store.listIssues({ parent: id, includeResolved: true })).toEqual([]);
    scaffold(id);
    expect(tasks(id).some((task) => old.some((gone) => gone.id === task.id))).toBe(false);
  });
});

describe("what is offered", () => {
  /** The view's offer and the preview's answer are one decision. */
  const offered = (id: string): boolean => {
    let undoable = true;
    try {
      preview(id);
    } catch {
      undoable = false;
    }
    expect(plan.ideaView(id).scaffolded).toBe(undoable);
    return undoable;
  };
  const unmarked = (...ids: string[]) => ids.forEach((id) => store.db.prepare("UPDATE issues SET scaffold_promoted = NULL WHERE id = ?").run(id));

  it("agrees with the preview on an epic scaffolded before that was recorded", () => {
    const id = shaped();
    expect(offered(id)).toBe(false);
    scaffold(id);
    unmarked(id);
    expect(offered(id)).toBe(true);
    // Every task cancelled, which derivation says of the epic too.
    for (const task of tasks(id)) store.updateIssue(task.id, { status: "cancelled" }, "agent");
    expect(row(id).status).toBe("cancelled");
    expect(offered(id)).toBe(true);
    // Every task voided on its own: nothing is left to undo.
    for (const task of tasks(id)) store.voids().void(task.id, { reason: "mistake" }, VP, PERSON);
    expect(offered(id)).toBe(false);
  });

  it("agrees with it on an umbrella with no rows, and on what is beneath one", () => {
    const root = plan.capture({ title: "Platform", plan: { ...PLAN, breakdown: [] } }, "agent").id;
    const middle = plan.capture({ title: "Middle", plan: { ...PLAN, breakdown: [] }, parent: root }, "agent").id;
    const leaf = shaped("Keys", PLAN, { parent: middle });
    for (const id of [middle, root]) plan.update(id, { maturity: "shaped" }, VP, PERSON);
    scaffold(root);
    unmarked(root, middle, leaf);
    expect([root, middle, leaf].map(offered)).toEqual([true, true, true]);
    expect(preview(root)).toMatchObject({ subIdeas: [{ id: middle }, { id: leaf }], blockers: [] });
    undo(leaf);
    expect([root, middle, leaf].map(offered)).toEqual([false, false, false]);
  });

  it("is not made of an idea's sub-ideas, and is of tasks left under an idea", () => {
    const root = plan.capture({ title: "Platform", plan: PLAN }, "agent").id;
    const child = shaped("Keys", PLAN, { parent: root });
    plan.update(root, { maturity: "shaped" }, VP, PERSON);
    scaffold(child);
    expect(offered(root)).toBe(false);
    expect(offered(child)).toBe(true);
    // As another device's late scaffold leaves them.
    const left = tasks(child)[0]!;
    undo(child);
    store.db.prepare("UPDATE issues SET voided_at = NULL, void_root = NULL, status = 'todo' WHERE id = ?").run(left.id);
    // An idea's own status never moves for what is under it.
    store.db.prepare("UPDATE issues SET status = 'in_progress', derived_status = 'in_progress' WHERE id = ?").run(child);
    expect(offered(child)).toBe(true);
    undo(child);
    expect(row(child)).toMatchObject({ kind: "idea", status: "in_progress", scaffold_generation: 2 });
    expect(events(child, "status_changed").filter((event) => (event.payload as { derived?: string }).derived !== undefined)).toEqual([]);
  });

  it("is a scaffold that makes something: one whose every task is already voided is refused", () => {
    const id = shaped();
    scaffold(id);
    undo(id);
    // As a device that read the count wrong would hold it.
    store.db.prepare("UPDATE issues SET scaffold_generation = 0 WHERE id = ?").run(id);
    expect(refused(() => scaffold(id), "conflict").message).toMatch(/would make no task: every one of its breakdown was made before and voided/);
    expect(row(id).kind).toBe("idea");
  });
});

describe("a task of an undone scaffold", () => {
  it("is not restored, under the idea or under the epic made again, and says what to do instead", () => {
    const id = shaped();
    scaffold(id);
    const epic = store.getIssue(id).identifier;
    const [task] = tasks(id);
    undo(id);
    const number = store.getIssue(id).identifier;
    expect(refused(() => store.voids().restore(task!.id, VP, PERSON)).message).toMatch(/is an idea again and holds no tickets\. Scaffold the idea instead/);
    expect(refused(() => store.voids().restore(id, VP, PERSON)).message).toMatch(/Its scaffold was undone, and the tasks that voided do not come back/);
    expect(refused(() => store.addComment(task!.id, "hello", "agent", "agent")).message).toContain(`Its scaffold was undone: scaffolding ${number} again makes the task afresh.`);
    scaffold(id);
    expect(refused(() => store.voids().restore(task!.id, VP, PERSON)).message).toMatch(new RegExp(`has been undone since\\. Scaffold ${epic} again`));
  });

  it("voided on its own before the undo is not restored after it either", () => {
    const id = shaped();
    scaffold(id);
    const [task] = tasks(id);
    store.voids().void(task!.id, { reason: "not this one" }, VP, PERSON);
    undo(id);
    scaffold(id);
    expect(row(task!.id).void_root).toBe(task!.id);
    expect(refused(() => store.voids().restore(task!.id, VP, PERSON)).message).toMatch(/has been undone since/);
  });
});

describe("voiding what was scaffolded and undone before", () => {
  it("restores the idea, and the epic scaffolded again, without the tasks of the undone scaffold", () => {
    const id = shaped();
    scaffold(id);
    const old = tasks(id);
    undo(id);
    // The idea: only it comes back, and its undone tasks stay where they were.
    store.voids().void(id, { reason: "not ours" }, VP, PERSON);
    expect(store.voids().restore(id, VP, PERSON).records.map((record) => record.id)).toEqual([id]);
    expect(row(id)).toMatchObject({ voided_at: null, kind: "idea" });
    // The epic of the next scaffold, with its own tasks.
    scaffold(id);
    const fresh = tasks(id);
    store.voids().void(id, { reason: "not ours" }, VP, PERSON);
    expect(store.voids().restore(id, VP, PERSON).records.map((record) => record.id).sort()).toEqual([id, ...fresh.map((task) => task.id)].sort());
    expect(tasks(id).map((task) => task.id)).toEqual(fresh.map((task) => task.id));
    for (const task of old) {
      expect(row(task.id)).toMatchObject({ voided_by: VP, void_reason: "wrong breakdown" });
      expect(refused(() => store.voids().restore(task.id, VP, PERSON)).message).toMatch(/has been undone since/);
    }
  });

  it("says a task's scaffold was undone by its generation, whatever is voided now", () => {
    const id = shaped();
    scaffold(id);
    const [first, second] = tasks(id);
    // Voided on its own, so its root is itself.
    store.voids().void(first!.id, { reason: "not this one" }, VP, PERSON);
    undo(id);
    store.voids().void(id, { reason: "not ours" }, VP, PERSON);
    for (const task of [first!, second!]) {
      expect(voidedLine(store, store.getIssue(task.id))).toMatch(/Its scaffold was undone; scaffolding I-TST-1 again/);
      expect(refused(() => store.addComment(task.id, "hello", "agent", "agent")).message).toMatch(/Its scaffold was undone: scaffolding I-TST-1 again/);
      expect(ticketCard(store, task.id).voided).toMatchObject({ scaffoldUndone: "I-TST-1", restorable: false });
    }
    // One voided with a scaffold nobody undid is an ordinary void.
    const other = shaped("Other");
    scaffold(other);
    const [task] = tasks(other);
    store.voids().void(other, { reason: "not ours" }, VP, PERSON);
    expect(voidedLine(store, store.getIssue(task!.id))).toContain(`staple void restore ${store.getIssue(other).identifier} --person`);
    expect(ticketCard(store, task!.id).voided).toMatchObject({ scaffoldUndone: null, restorable: true });
  });

  it("knows a task an earlier build made without an origin, once it was moved away too", () => {
    const id = shaped();
    scaffold(id);
    store.db.prepare("UPDATE issues SET origin_kind = 'manual', origin_id = NULL WHERE parent_id = ?").run(id);
    const [first] = tasks(id);
    store.updateIssue(first!.id, { parent: store.createIssue({ title: "Elsewhere", kind: "epic" }).id }, "agent");
    undo(id);
    expect(refused(() => store.voids().restore(first!.id, VP, PERSON)).message).toMatch(/has been undone since/);
  });
});

describe("links to other workspaces, which live in the hub", () => {
  it("go with the epic and its tasks, whose old numbers name them there", () => {
    const home = mkdtempSync(join(tmpdir(), "staple-undo-hub-"));
    const previous = process.env.STAPLE_HOME;
    process.env.STAPLE_HOME = home;
    try {
      const [a, b] = ["alpha", "beta"].map((slug) => initWorkspace({ global: true, slug }).store);
      [store, plan] = [a!, a!.plan()];
      store.setSetting("labs.retraction", true, VP, PERSON.person);
      const id = shaped();
      scaffold(id);
      const epic = store.getIssue(id).identifier;
      const [first] = tasks(id);
      const waits = b!.createIssue({ title: "Waits" });
      const links = () => {
        const hub = Hub.open();
        try {
          return hub.listCrossLinks().length;
        } finally {
          hub.close();
        }
      };
      const hub = Hub.open();
      hub.addCrossLink(epic, waits.identifier);
      hub.addCrossLink(first!.identifier, waits.identifier);
      hub.close();
      expect(links()).toBe(2);
      const done = undo(id);
      expect(done.warnings).toEqual([]);
      expect(done.removes).toEqual(expect.arrayContaining([`${waits.identifier} no longer waits on ${epic}`, `${waits.identifier} no longer waits on ${first!.identifier}`]));
      expect(links()).toBe(0);
      for (const made of [a!, b!]) made.db.close();
    } finally {
      if (previous === undefined) delete process.env.STAPLE_HOME;
      else process.env.STAPLE_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });
});
