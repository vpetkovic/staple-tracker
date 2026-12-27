/**
 * Instruction documents (`core/instructions.ts`, migration 019): the flag on a revision,
 * which tickets a document reaches and in what order, a run's own instructions, the
 * `instructions_changed` news a live run reports, the brief a driven session reads, and the
 * flag surviving every path a revision travels between devices.
 */
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { localInventory } from "../src/core/cloud/seed.js";
import { renderInstructions, runInstructionKey } from "../src/core/instructions.js";
import { MILESTONE_KIND } from "../src/core/milestones.js";
import { buildBrief } from "../src/core/run-brief.js";
import { takeReason } from "../src/core/run-hook.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError, nowIso, setClock } from "../src/core/types.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

const BOT = "bot";

function memStore(): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  return new WorkspaceStore(db, "test", "TST");
}

let store: WorkspaceStore;
beforeEach(() => {
  store = memStore();
});
afterEach(() => setClock(null));

function issue(title: string, input: Record<string, unknown> = {}): string {
  return store.createIssue({ title, ...input }).identifier;
}

function changes(): Array<Record<string, unknown>> {
  return store
    .listEvents(0, 1000)
    .filter((event) => event.kind === "instructions_changed")
    .map((event) => ({ ...event.payload, issueId: event.issueId }));
}

/** Source and key of each instruction, nearest first, with whether it is in effect. */
function shape(ref: string, runId?: string): Array<[string, string | null, string, boolean]> {
  return store.instructions(ref, { runId }).map((entry) => [entry.source.kind, entry.source.ref, entry.key, entry.effective]);
}

describe("the flag on a revision", () => {
  it("is set by instructions: true, kept by a write that leaves it out, and cleared by instructions: false", () => {
    const epic = issue("Epic", { kind: "epic" });
    expect(store.putDocument(epic, "rules", "one", { instructions: true, author: "vp" })).toEqual({ key: "rules", revision: 1, instructions: true });
    expect(store.listDocuments(epic)).toMatchObject([{ key: "rules", currentRevision: 1, instructions: true }]);
    // Somebody who never heard of the flag edits it: still instructions.
    expect(store.putDocument(epic, "rules", "two", { author: "agent" }).instructions).toBe(true);
    expect(store.getDocument(epic, "rules")).toMatchObject({ revision: 2, body: "two", instructions: true });
    expect(store.putDocument(epic, "rules", "three", { instructions: false }).instructions).toBe(false);
    expect(store.listDocuments(epic)[0]!.instructions).toBe(false);
    // History keeps what each revision was.
    expect([1, 2, 3].map((revision) => store.getDocument(epic, "rules", revision).instructions)).toEqual([true, true, false]);
  });

  it("is off for a plain document, which reaches nobody", () => {
    const epic = issue("Epic", { kind: "epic" });
    const child = issue("Child", { parent: epic });
    store.putDocument(epic, "plan", "a plan");
    expect(store.listDocuments(epic)[0]!.instructions).toBe(false);
    expect(store.instructions(child)).toEqual([]);
    expect(changes()).toEqual([]);
  });
});

describe("which instructions reach a ticket", () => {
  it("walks the parent chain nearest first, the ticket's own before its parents'", () => {
    const epic = issue("Epic", { kind: "epic" });
    const mid = issue("Mid", { parent: epic });
    const leaf = issue("Leaf", { parent: mid });
    store.putDocument(epic, "rules", "epic rules", { instructions: true });
    store.putDocument(mid, "review", "mid review", { instructions: true });
    store.putDocument(leaf, "local", "leaf only", { instructions: true });
    expect(shape(leaf)).toEqual([
      ["self", leaf, "local", true],
      ["parent", mid, "review", true],
      ["parent", epic, "rules", true],
    ]);
    // The epic's own list is its own; nothing below it reaches up.
    expect(shape(epic)).toEqual([["self", epic, "rules", true]]);
    const [own] = store.instructions(leaf);
    expect(own).toMatchObject({ body: "leaf only", revision: 1, source: { kind: "self", ref: leaf, title: "Leaf", runId: null }, shadowedBy: null });
  });

  it("reaches a milestone's members and a member epic's descendants, which membership alone would not", () => {
    store.addKind({ id: MILESTONE_KIND, label: "Milestone" }, "vp");
    const milestone = issue("October", { kind: MILESTONE_KIND });
    const epic = issue("Epic", { kind: "epic" });
    const child = issue("Child", { parent: epic });
    const direct = issue("Direct");
    const outside = issue("Outside");
    store.milestones().addMember(milestone, epic, {}, "vp");
    store.milestones().addMember(milestone, direct, {}, "vp");
    store.putDocument(milestone, "rules", "milestone rules", { instructions: true });
    expect(shape(child)).toEqual([["milestone", milestone, "rules", true]]);
    expect(shape(epic)).toEqual([["milestone", milestone, "rules", true]]);
    expect(shape(direct)).toEqual([["milestone", milestone, "rules", true]]);
    expect(shape(outside)).toEqual([]);
  });

  it("lets the nearest source win a key, and lists the farther one shadowed by it", () => {
    store.addKind({ id: MILESTONE_KIND, label: "Milestone" }, "vp");
    const milestone = issue("October", { kind: MILESTONE_KIND });
    const epic = issue("Epic", { kind: "epic" });
    const child = issue("Child", { parent: epic });
    store.milestones().addMember(milestone, epic, {}, "vp");
    store.putDocument(milestone, "rules", "milestone rules", { instructions: true });
    store.putDocument(milestone, "stacking", "stack PRs", { instructions: true });
    store.putDocument(epic, "rules", "epic rules win", { instructions: true });
    expect(shape(child)).toEqual([
      ["parent", epic, "rules", true],
      ["milestone", milestone, "rules", false],
      ["milestone", milestone, "stacking", true],
    ]);
    const shadowed = store.instructions(child).find((entry) => !entry.effective)!;
    expect(shadowed.shadowedBy).toMatchObject({ kind: "parent", ref: epic });
    const text = renderInstructions(store.instructions(child));
    expect(text).toContain("epic rules win");
    expect(text).toContain("stack PRs");
    expect(text).not.toContain("milestone rules");
    expect(text).toContain(`rules from milestone ${milestone}, overridden by parent ${epic}`);
  });

  it("does not read a milestone twice when the ticket is filed under it", () => {
    store.addKind({ id: MILESTONE_KIND, label: "Milestone" }, "vp");
    const milestone = issue("October", { kind: MILESTONE_KIND });
    const child = issue("Child", { parent: milestone });
    store.putDocument(milestone, "rules", "milestone rules", { instructions: true });
    expect(shape(child)).toEqual([["parent", milestone, "rules", true]]);
  });

  it("is on the detail every surface reads", () => {
    const epic = issue("Epic", { kind: "epic" });
    const child = issue("Child", { parent: epic });
    store.putDocument(epic, "rules", "epic rules", { instructions: true });
    expect(store.context(child).instructions.map((entry) => entry.key)).toEqual(["rules"]);
  });
});

describe("instructions_changed", () => {
  it("is raised when an instruction document is written, and when one stops being one", () => {
    const epic = issue("Epic", { kind: "epic" });
    const epicId = store.getIssue(epic).id;
    store.putDocument(epic, "rules", "one", { instructions: true, author: "vp" });
    store.putDocument(epic, "rules", "two");
    store.putDocument(epic, "rules", "off", { instructions: false });
    store.putDocument(epic, "rules", "still off");
    expect(changes()).toEqual([
      { key: "rules", revision: 1, instructions: true, was: false, issueId: epicId },
      { key: "rules", revision: 2, instructions: true, was: true, issueId: epicId },
      { key: "rules", revision: 3, instructions: false, was: true, issueId: epicId },
    ]);
  });
});

describe("a run's own instructions", () => {
  function epicWithTwo(): { epic: string; a: string; b: string } {
    const epic = issue("Epic", { kind: "epic" });
    return { epic, a: issue("A", { parent: epic }), b: issue("B", { parent: epic }) };
  }

  it("ride every take after the ticket's own sources, and a document with the same key wins", () => {
    const { epic, a } = epicWithTwo();
    store.putDocument(epic, "rules", "epic rules", { instructions: true });
    const run = store.runs().start({
      actor: BOT,
      scope: epic,
      instructions: [
        { key: "rules", body: "run rules" },
        { key: "gates", body: "npm test" },
      ],
    });
    expect(run.instructions).toEqual([
      { key: "rules", body: "run rules" },
      { key: "gates", body: "npm test" },
    ]);
    const take = store.runs().continue({ actor: BOT });
    if (take.action !== "take") throw new Error(`expected a take, got ${take.action}`);
    expect(take.ref).toBe(a);
    expect(take.instructions.map((entry) => [entry.source.kind, entry.key, entry.effective])).toEqual([
      ["parent", "rules", true],
      ["run", "rules", false],
      ["run", "gates", true],
    ]);
    expect(take.instructions[2]!.source).toEqual({ kind: "run", ref: null, issueId: null, title: null, runId: run.id });
    expect(take.instructionsChanged).toEqual([]);
    // The detail read for the run adds them too; without the run it does not.
    expect(shape(a, run.id).map(([kind, , key]) => `${kind}:${key}`)).toEqual(["parent:rules", "run:rules", "run:gates"]);
    expect(shape(a).map(([kind, , key]) => `${kind}:${key}`)).toEqual(["parent:rules"]);
  });

  it("refuses two with one key, an empty one, and a bad key", () => {
    const { epic } = epicWithTwo();
    const refuse = (instructions: Array<{ key: string; body: string }>): string => {
      try {
        store.runs().start({ actor: BOT, scope: epic, instructions });
      } catch (error) {
        expect(error).toBeInstanceOf(StapleError);
        expect((error as StapleError).code).toBe("validation");
        return (error as StapleError).message;
      }
      throw new Error("expected a refusal");
    };
    expect(refuse([{ key: "rules", body: "a" }, { key: "Rules", body: "b" }])).toMatch(/share the key "rules"/);
    expect(refuse([{ key: "rules", body: "  " }])).toMatch(/is empty/);
    expect(refuse([{ key: "no spaces", body: "x" }])).toMatch(/key must be/);
    expect(store.runs().list({ all: true })).toEqual([]);
  });

  it("are keyed by the file name they came from", () => {
    expect(runInstructionKey("/tmp/x/rules.md")).toBe("rules");
    expect(runInstructionKey("Review Policy.txt")).toBe("review-policy");
    expect(runInstructionKey(".md")).toBe("run");
  });
});

describe("a live run hears that its instructions changed", () => {
  it("reports the ticket and lost keys when clearing its parent and moving away from its last rule", () => {
    store.addKind({ id: MILESTONE_KIND, label: "Milestone" }, "vp");
    const a = issue("A", { kind: MILESTONE_KIND });
    const b = issue("B", { kind: MILESTONE_KIND });
    const epic = issue("Epic", { kind: "epic" });
    const child = issue("Child", { parent: epic });
    store.milestones().addMember(a, child, {}, "vp");
    store.putDocument(epic, "review", "Get a review", { instructions: true });
    store.putDocument(a, "checks", "Run checks", { instructions: true });
    const runs = store.runs();
    const run = runs.start({ actor: BOT, scope: "queue", maxTickets: 1 });
    const pending = () => runs.status(run.id).instructionsChanged;
    expect(pending()).toEqual([]);

    store.updateIssue(child, { parent: null }, "vp");
    expect(shape(child)).toEqual([["milestone", a, "checks", true]]);
    const lost = { ref: child, issueId: store.getIssue(child).id, revision: null, instructions: false, actor: "vp" };
    expect(pending()).toMatchObject([{ ...lost, key: "review" }]);

    store.milestones().moveMember(child, { to: b }, "vp");
    expect(store.instructions(child)).toEqual([]);
    expect(pending()).toMatchObject([{ ...lost, key: "review" }, { ...lost, key: "checks" }]);
    store.putDocument(b, "checks", "Other checks", { instructions: true });
    expect(pending()).toMatchObject([{ ...lost, key: "review" }, { ...lost, key: "checks" }, { ref: b, key: "checks", revision: 1, instructions: true }]);
  });

  it("reports only effective changes in a moved subtree, once on the next scoped take", () => {
    const root = issue("Root", { kind: "epic" });
    const a = issue("A", { parent: root });
    const b = issue("B", { parent: root });
    const mid = issue("Mid", { parent: a });
    const leaf = issue("Leaf", { parent: mid });
    const other = issue("Other", { parent: mid });
    const elsewhere = issue("Elsewhere");
    const outside = issue("Outside", { parent: elsewhere });
    store.putDocument(elsewhere, "outside", "Unrelated", { instructions: true });
    for (const parent of [a, b]) {
      store.putDocument(parent, "review", parent, { instructions: true });
      store.putDocument(parent, "same", "Same rule", { instructions: true });
    }
    store.putDocument(other, "review", "Local review", { instructions: true });
    const runs = store.runs();
    const run = runs.start({ actor: BOT, scope: root });
    store.updateIssue(outside, { parent: null }, "vp");
    store.updateIssue(mid, { parent: b }, "vp");
    const pending = runs.status(run.id).instructionsChanged;
    expect(pending).toMatchObject([mid, leaf].map((ref) => ({ ref, key: "review", instructions: true, revision: 1 })));
    expect(runs.continue({ actor: BOT })).toMatchObject({ action: "take", instructionsChanged: pending });
    expect(runs.status(run.id).instructionsChanged).toEqual([]);
  });

  it("follows milestone joins and leaves but ignores reordering and unchanged inheritance", () => {
    store.addKind({ id: MILESTONE_KIND, label: "Milestone" }, "vp");
    const a = issue("A", { kind: MILESTONE_KIND });
    const b = issue("B", { kind: MILESTONE_KIND });
    const epic = issue("Epic", { kind: "epic" });
    const child = issue("Child", { parent: epic });
    const pinned = issue("Pinned", { parent: epic });
    store.milestones().addMember(b, pinned, {}, "vp");
    store.putDocument(a, "checks", "Run checks", { instructions: true });
    const runs = store.runs();
    const run = runs.start({ actor: BOT, scope: "queue" });
    store.milestones().addMember(a, epic, {}, "vp");
    store.milestones().addMember(a, child, {}, "vp");
    store.milestones().moveMember(child, { before: epic }, "vp");
    store.milestones().removeMember(a, child, {}, "vp");
    store.milestones().removeMember(a, epic, {}, "vp");
    expect(runs.status(run.id).instructionsChanged.map((c) => [c.ref, c.key, c.instructions])).toEqual([
      [epic, "checks", true], [child, "checks", true],
      [epic, "checks", false], [child, "checks", false],
    ]);
  });

  it("keeps the loss of the last rule visible in a resumed ticket's brief and stop hook", () => {
    const epic = issue("Epic", { kind: "epic" });
    const parent = issue("Parent", { parent: epic });
    const child = issue("Child", { parent });
    store.putDocument(parent, "checks", "Run checks", { instructions: true });
    const run = store.runs().start({ actor: BOT, scope: epic });
    expect(store.runs().continue({ actor: BOT })).toMatchObject({ action: "take", ref: child });
    store.updateIssue(child, { parent: epic }, "vp");
    const answer = store.runs().continue({ actor: BOT });
    if (answer.action !== "take") throw new Error("expected a resumed take");
    expect(answer.instructions).toEqual([]);
    expect(takeReason({ answer, db: "/w/db" })).toContain(`${child} checks`);
    const brief = buildBrief({
      ref: child, title: "Child", workspace: "/w", db: "/w/db", runId: run.id, actor: BOT, finish: "done",
      instructions: null, ticketInstructions: answer.instructions, instructionsChanged: answer.instructionsChanged,
    });
    expect(brief).toContain(`${child} checks`);
  });

  it("compares against each run's own fallback when a key appears or disappears", () => {
    const epic = issue("Epic", { kind: "epic" });
    const child = issue("Child", { parent: epic });
    store.putDocument(epic, "rules", "same", { instructions: true });
    const runs = store.runs();
    const same = runs.start({ actor: BOT, scope: "queue", instructions: [{ key: "rules", body: "same" }] });
    const different = runs.start({ actor: "other", scope: "queue", instructions: [{ key: "rules", body: "fallback" }] });
    store.updateIssue(child, { parent: null }, "vp");
    store.updateIssue(child, { parent: epic }, "vp");
    expect(runs.status(same.id).instructionsChanged).toEqual([]);
    expect(runs.status(different.id).instructionsChanged).toMatchObject([
      { ref: child, key: "rules", instructions: true, revision: null },
      { ref: child, key: "rules", instructions: true, revision: 1 },
    ]);
  });

  it("does not turn an ancestor's own move notification into a change on a scope with an override", () => {
    const parent = issue("Parent");
    const mid = issue("Mid", { parent });
    const epic = issue("Epic", { kind: "epic", parent: mid });
    issue("Child", { parent: epic });
    store.putDocument(parent, "rules", "old", { instructions: true });
    store.putDocument(epic, "rules", "override", { instructions: true });
    const run = store.runs().start({ actor: BOT, scope: epic });
    store.updateIssue(mid, { parent: null }, "vp");
    expect(store.runs().status(run.id).instructionsChanged).toEqual([]);
  });

  it("keeps a held ticket's pending loss on the next take when it moves out of scope", () => {
    const epic = issue("Epic", { kind: "epic" });
    const a = issue("A", { parent: epic });
    const b = issue("B", { parent: epic });
    store.putDocument(epic, "rules", "Review", { instructions: true });
    const runs = store.runs();
    const run = runs.start({ actor: BOT, scope: epic });
    expect(runs.continue({ actor: BOT })).toMatchObject({ ref: a });
    store.updateIssue(a, { parent: null }, "vp");
    const pending = runs.status(run.id).instructionsChanged;
    expect(pending).toMatchObject([{ ref: a, key: "rules", instructions: false }]);
    expect(runs.continue({ actor: BOT })).toMatchObject({ ref: b, instructionsChanged: pending });
    expect(runs.status(run.id).instructionsChanged).toEqual([]);
  });

  it("reports an edit made since its last take on the next take, once, and in run status before that", () => {
    const epic = issue("Epic", { kind: "epic" });
    const a = issue("A", { parent: epic });
    const b = issue("B", { parent: epic });
    const elsewhere = issue("Elsewhere", { kind: "epic" });
    store.putDocument(epic, "rules", "v1", { instructions: true, author: "vp" });
    const runs = store.runs();
    const run = runs.start({ actor: BOT, scope: epic });
    const first = runs.continue({ actor: BOT });
    if (first.action !== "take") throw new Error("expected a take");
    expect(first.ref).toBe(a);
    // Written before the run started: not news.
    expect(first.instructionsChanged).toEqual([]);

    store.putDocument(epic, "rules", "v2", { author: "vp" });
    // Outside the run's scope: not news to it.
    store.putDocument(elsewhere, "rules", "other", { instructions: true, author: "vp" });
    expect(runs.status(run.id).instructionsChanged.map((change) => [change.ref, change.key, change.revision])).toEqual([[epic, "rules", 2]]);

    store.updateIssue(a, { status: "done" }, BOT);
    const second = runs.continue({ actor: BOT });
    if (second.action !== "take") throw new Error(`expected a take, got ${second.action}`);
    expect(second.ref).toBe(b);
    expect(second.instructionsChanged).toMatchObject([{ ref: epic, key: "rules", revision: 2, instructions: true, actor: "vp" }]);
    expect(second.instructions.find((entry) => entry.key === "rules")?.body).toBe("v2");
    expect(runs.status(run.id).instructionsChanged).toEqual([]);
  });
});

describe("a change the run has not reached yet", () => {
  it("is on the next take, as run status promised, and is not lost when the watermark moves", () => {
    const epic = issue("Epic", { kind: "epic" });
    const a = issue("A", { parent: epic });
    const b = issue("B", { parent: epic });
    const c = issue("C", { parent: epic });
    store.putDocument(c, "rules", "v1", { instructions: true, author: "vp" });
    const runs = store.runs();
    const run = runs.start({ actor: BOT, scope: epic });
    const first = runs.continue({ actor: BOT });
    if (first.action !== "take") throw new Error("expected a take");
    expect(first.ref).toBe(a);
    store.putDocument(c, "rules", "v2", { author: "vp" });
    const promised = runs.status(run.id).instructionsChanged.map((change) => [change.ref, change.key, change.revision]);
    expect(promised).toEqual([[c, "rules", 2]]);
    store.updateIssue(a, { status: "done" }, BOT);
    const second = runs.continue({ actor: BOT });
    if (second.action !== "take") throw new Error(`expected a take, got ${second.action}`);
    expect(second.ref).toBe(b);
    // B does not read C's rules, but the run's rules moved: the take says so, once.
    expect(second.instructionsChanged.map((change) => [change.ref, change.key, change.revision])).toEqual(promised);
    expect(runs.status(run.id).instructionsChanged).toEqual([]);
  });
});

describe("the brief a driven session reads", () => {
  it("carries every instruction in effect with its source, what changed, and the file", () => {
    const epic = issue("Epic", { kind: "epic" });
    const a = issue("A", { parent: epic });
    store.putDocument(epic, "rules", "Never merge to master.", { instructions: true });
    const brief = buildBrief({
      ref: a,
      title: "A",
      workspace: "/w",
      db: "/w/.staple/staple.db",
      runId: "run-1",
      actor: BOT,
      finish: "in_review",
      instructions: null,
      ticketInstructions: store.instructions(a),
      instructionsChanged: [{ seq: 9, ref: epic, issueId: "x", key: "rules", revision: 1, instructions: true, actor: "vp", at: nowIso() }],
      instructionsFile: "/w/.staple/runs/run-1/001.instructions.json",
    });
    expect(brief).toContain("## Instructions for this ticket");
    expect(brief).toContain(`### rules (parent ${epic}, r1)`);
    expect(brief).toContain("Never merge to master.");
    expect(brief).toContain(`Changed since the run's last ticket: ${epic} rules r1`);
    expect(brief).toContain("$STAPLE_RUN_INSTRUCTIONS (/w/.staple/runs/run-1/001.instructions.json)");
  });

  it("keeps large moves complete in JSON and puts the current ticket first in short summaries", () => {
    const group = issue("Group", { kind: "epic" });
    const parent = issue("Parent");
    store.putDocument(parent, "rules", "Review", { instructions: true });
    const children = Array.from({ length: 30 }, (_, i) => issue(`Task ${i}`, { parent: group }));
    const run = store.runs().start({ actor: BOT, scope: group });
    store.updateIssue(group, { parent }, "vp");
    const answer = store.runs().continue({ actor: BOT });
    if (answer.action !== "take") throw new Error("expected a take");
    expect(answer.instructionsChanged).toHaveLength(children.length + 1);
    const brief = buildBrief({
      ref: answer.ref, title: answer.title, workspace: "/w", db: "/w/db", runId: run.id, actor: BOT, finish: "done",
      instructions: null, ticketInstructions: answer.instructions, instructionsChanged: answer.instructionsChanged,
    });
    for (const text of [brief, takeReason({ answer, db: "/w/db" })]) {
      expect(text).toContain(`ticket: ${answer.ref} rules r1`);
      expect(text).toContain("21 more changes");
    }
  });

  it("has no instructions section when none apply", () => {
    const brief = buildBrief({ ref: "TST-1", title: "t", workspace: "/w", db: "/w/db", runId: "r", actor: BOT, finish: "done", instructions: null, ticketInstructions: [] });
    expect(brief).not.toContain("## Instructions for this ticket");
    expect(brief).toContain("waitingOn");
    expect(brief).toContain("contracts");
  });
});

// ------------------------------------------------------------------ sync

const REPO = "5eed0000-0000-4000-8000-000000000385";
let fleet: Fleet | null = null;
afterEach(() => {
  fleet?.close();
  fleet = null;
});

function flags(db: DatabaseSync, issueId: string): unknown {
  return db.prepare("SELECT revision, instructions FROM document_revisions WHERE issue_id = ? AND key = 'rules' ORDER BY revision").all(issueId);
}

it.each([1, 500])("reports a synced move once, with no alert for identical rules (pull limit %i)", async (pullLimit) => {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
  const a = fleet.machine("a");
  const b = fleet.machine("b");
  a.use();
  const parent = a.store.createIssue({ title: "Parent" });
  const child = a.store.createIssue({ title: "Child", parent: parent.id });
  const from = a.store.createIssue({ title: "From", kind: MILESTONE_KIND });
  const to = a.store.createIssue({ title: "To", kind: MILESTONE_KIND });
  a.store.milestones().addMember(from.id, child.id, {}, "vp");
  a.store.putDocument(parent.id, "review", "Review", { instructions: true });
  a.store.putDocument(from.id, "checks", "First", { instructions: true });
  a.store.putDocument(to.id, "checks", "Second", { instructions: true });
  a.store.putDocument(child.id, "local", "One", { instructions: true });
  for (const milestone of [from, to]) a.store.putDocument(milestone.id, "same", "Same", { instructions: true });
  await a.sync();
  b.use();
  await b.sync();
  const run = b.store.runs().start({ actor: BOT, scope: "queue" });
  a.use();
  a.store.updateIssue(child.id, { parent: null }, "vp");
  a.store.milestones().moveMember(child.id, { to: to.id }, "vp");
  a.store.putDocument(child.id, "local", "Two");
  await a.sync();
  b.use();
  await b.sync({ pullLimit });
  await b.sync();
  expect(b.store.instructions(child.id).map((rule) => rule.body)).toEqual(["Two", "Second", "Same"]);
  const changes = b.store.runs().status(run.id).instructionsChanged;
  expect(changes.map((change) => [change.issueId, change.key, change.instructions]).sort()).toEqual([
    [child.id, "checks", true],
    [child.id, "local", true],
    [child.id, "review", false],
  ]);
  expect(changes.find((change) => change.key === "checks")?.actor).toBe("vp");
});

const planPerson = { person: { via: "plan_view" } } as const;

function interruptPull(server: FakeSyncServer, afterPages: number): typeof fetch {
  let pages = 0;
  return async (input, init) => {
    if (String(input).includes("/ops?") && ++pages > afterPages) throw new Error("interrupted pull");
    return server.fetch(input, init);
  };
}

it("reports a committed horizon edit when the next pull page fails and resumes without duplicates", async () => {
  const server = new FakeSyncServer({ repositoryId: REPO });
  fleet = new Fleet(server, REPO);
  const a = fleet.machine("a");
  const b = fleet.machine("b");
  a.use();
  const plan = a.store.plan();
  const horizon = plan.view().horizons[0]!;
  const task = a.store.createIssue({ title: "Member" });
  a.store.milestones().addMember(horizon.id, task.id, {}, "vp");
  await a.sync();
  await b.sync();
  const run = b.store.runs().start({ actor: BOT, scope: "queue" });
  a.use();
  plan.setHorizonRun(horizon.id, { mode: "work" }, "vp", planPerson);
  plan.setHorizonRun(horizon.id, { mode: null }, "vp", planPerson);
  await a.sync();
  const notices = () => b.store.runs().status(run.id).instructionsChanged.filter(c => c.issueId === task.id);
  await expect(b.sync({ attempts: 1, pullLimit: 1, fetchImpl: interruptPull(server, 1) })).rejects.toMatchObject({ code: "offline" });
  const committed = notices();
  expect(committed).toMatchObject([{ key: "horizon-run", instructions: true }]);
  await b.sync();
  expect(notices()).toEqual([...committed, expect.objectContaining({ key: "horizon-run", instructions: false })]);
});

it.each([1, 500, "snapshot"] as const)("compares derived members once after a move and source edits (%s)", async (pull) => {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
  const a = fleet.machine("a");
  const b = fleet.machine("b");
  a.use();
  const plan = a.store.plan();
  plan.upgradeRecords();
  const horizons = plan.view().horizons;
  const now = horizons[0]!;
  const next = horizons[1]!;
  const winter = plan.createHorizon({ name: "Winter" }, "vp", planPerson);
  const epic = a.store.createIssue({ title: "Scheduled", kind: "epic" });
  const child = a.store.createIssue({ title: "Child", parent: epic.id });
  const idea = plan.capture({ title: "Checkout", maturity: "exploring", horizon: now.id }, "vp", planPerson);
  const linked = a.store.createIssue({ title: "Ledger" });
  plan.adopt(idea.id, linked.id, "agent");
  a.store.queue().enqueue(child.id, {}, "vp");
  plan.scheduleEpic(epic.identifier, now.id, "vp", planPerson);
  plan.setHorizonRun(next.id, { mode: "work" }, "vp", planPerson);
  await a.sync();
  await b.sync();
  const run = b.store.runs().start({ actor: BOT, scope: "queue" });

  a.use();
  plan.scheduleEpic(epic.identifier, next.id, "vp", planPerson);
  plan.update(idea.id, { horizon: winter.id }, "vp", planPerson);
  plan.updateHorizon(now.id, { name: "Spring" }, "vp", planPerson);
  plan.setHorizonRun(now.id, { mode: "epic" }, "vp", planPerson);
  await a.sync();
  if (pull === "snapshot") {
    const request = { fetchImpl: fleet.server.fetch };
    await setBackupConsent(a.home, REPO, true, request);
    const { backupId } = await createBackup(a.home, REPO, null, request);
    await restoreFromBackup(a.db, a.home, REPO, backupId, request);
    await a.sync();
  }
  const report = await b.sync({ pullLimit: pull === "snapshot" ? 1 : pull });
  if (pull === "snapshot") expect(report.bootstrap).not.toBeNull();
  const changes = b.store.runs().status(run.id).instructionsChanged;
  for (const work of [epic, child, linked]) {
    const target = work === linked ? winter : next;
    const keys = work === linked ? ["horizon-plan"] : ["horizon-plan", "horizon-run"];
    expect(b.store.instructions(work.id).map(rule => rule.source.issueId)).toEqual(keys.map(() => target.id));
    expect.soft(changes.filter(c => c.issueId === work.id).map(c => c.key).sort(), work.title).toEqual(keys);
  }
  await b.sync();
  expect(b.store.runs().status(run.id).instructionsChanged).toEqual(changes);
  expect(b.store.runs().continue({ actor: BOT })).toMatchObject({ action: "take", instructionsChanged: changes });
  expect(b.store.runs().status(run.id).instructionsChanged).toEqual([]);
});

it.each([1, 500])("reports a horizon identifier settlement on its owner and its peer (pull limit %i)", async (pullLimit) => {
  const server = new FakeSyncServer({ repositoryId: REPO });
  fleet = new Fleet(server, REPO);
  const a = fleet.machine("a");
  const b = fleet.machine("b");
  a.use();
  const member = a.store.createIssue({ title: "Shared", kind: "epic" });
  await a.sync();
  await b.sync();
  a.use();
  const rival = a.store.createIssue({ title: "Rival" });
  b.use();
  const plan = b.store.plan();
  const horizon = plan.createHorizon({ name: "Winter" }, "vp", planPerson);
  expect(horizon.identifier).toBe(rival.identifier);
  plan.setHorizonRun(horizon.id, { mode: "work" }, "vp", planPerson);
  b.store.milestones().addMember(horizon.id, member.id, {}, "vp");
  const child = b.store.createIssue({ title: "Shadowed", parent: member.id });
  b.store.putDocument(child.id, "horizon-run", "Own rule", { instructions: true });
  await a.sync();
  // Publish the later claim but pause before B learns it has to yield. A sees
  // the temporary number, so its next pull changes only the identifier.
  await expect(b.sync({ attempts: 1, fetchImpl: interruptPull(server, 0) })).rejects.toMatchObject({ code: "offline" });
  await a.sync();
  expect(a.store.getIssue(horizon.id).identifier).toContain(rival.identifier + "+");
  const runs = [a, b].map(device => device.store.runs().start({ actor: BOT, scope: "queue" }));
  await b.sync({ pullLimit });
  await a.sync({ pullLimit });
  const settled = b.store.getIssue(horizon.id).identifier;
  expect(settled).toMatch(/^TRA-\d+$/);
  expect(settled).not.toBe(rival.identifier);
  for (const [i, device] of [a, b].entries()) {
    await device.sync();
    const changes = device.store.runs().status(runs[i]!.id).instructionsChanged;
    for (const work of [horizon, member, child]) {
      const keys = work === child ? ["horizon-plan"] : ["horizon-plan", "horizon-run"];
      const rules = device.store.instructions(work.id).filter(rule => rule.effective && rule.source.issueId === horizon.id);
      expect(rules.map(rule => rule.key).sort()).toEqual(keys);
      for (const rule of rules) expect(rule.body).toContain(settled);
      expect.soft(changes.filter(c => c.issueId === work.id).map(c => c.key).sort(), device.label).toEqual(keys);
    }
  }
});

it("reports one effective horizon edit across pull pages, including a later goal-only edit", async () => {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
  const a = fleet.machine("a");
  const b = fleet.machine("b");
  a.use();
  const plan = a.store.plan();
  plan.upgradeRecords();
  const horizon = plan.view().horizons[0]!;
  const task = a.store.createIssue({ title: "Ledger" });
  a.store.milestones().addMember(horizon.id, task.id, {}, "vp");
  await a.sync();
  await b.sync();
  const run = b.store.runs().start({ actor: BOT, scope: "queue" });
  for (const goal of ["Ship", "Publish"]) {
    a.use();
    plan.setHorizonRun(horizon.id, { mode: "epic", goal: [goal] }, "vp", planPerson);
    await a.sync();
    b.use();
    await b.sync({ pullLimit: 1 });
    expect(b.store.instructions(task.id).find(rule => rule.key === "horizon-run")?.body).toContain(goal);
  }
  const changes = b.store.runs().status(run.id).instructionsChanged.filter(c => c.issueId === task.id);
  expect(changes.map(c => [c.key, c.instructions, c.actor])).toEqual([["horizon-run", true, "vp"], ["horizon-run", true, "vp"]]);
});

it("reports the loss of planning from a partial sync, then its restoration on setup", async () => {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
  const a = fleet.machine("a");
  const b = fleet.machine("b");
  a.use();
  const horizon = a.store.plan().view().horizons[0]!;
  const task = a.store.createIssue({ title: "Ledger" });
  a.store.milestones().addMember(horizon.id, task.id, {}, "vp");
  await a.sync();
  await b.sync();
  const run = b.store.runs().start({ actor: BOT, scope: "queue" });
  // An older peer can remove a kind that the current writer protects.
  a.use();
  a.store.journaled(() => {
    a.store.journal.record({ entity: "kind", entityId: "idea", verb: "delete", payload: { migrateTo: "task" }, actor: "peer" });
  });
  await a.sync();
  b.use();
  await b.sync();
  expect(b.store.instructions(task.id)).toEqual([]);
  b.store.plan().upgradeRecords();
  expect(b.store.instructions(task.id)).toMatchObject([{ key: "horizon-plan" }]);
  const changes = b.store.runs().status(run.id).instructionsChanged.filter(c => c.issueId === task.id);
  expect(changes.map(c => [c.key, c.instructions])).toEqual([["horizon-plan", false], ["horizon-plan", true]]);
});

it("reports the chosen parent on the resolving and receiving devices", async () => {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
  const a = fleet.machine("a");
  const b = fleet.machine("b");
  a.use();
  const child = a.store.createIssue({ title: "Child" });
  const first = a.store.createIssue({ title: "First" });
  const second = a.store.createIssue({ title: "Second" });
  const chosen = a.store.createIssue({ title: "Chosen" });
  a.store.putDocument(chosen.id, "review", "Review", { instructions: true });
  await a.sync();
  await b.sync();
  a.use();
  a.store.updateIssue(child.id, { parent: first.id }, "alice");
  b.use();
  b.store.updateIssue(child.id, { parent: second.id }, "bob");
  await a.sync();
  await b.sync();
  await a.sync();
  const conflict = listConflicts(a.db).find((entry) => entry.field === "parent_id")!;
  const runs = [a, b].map((device) => device.store.runs().start({ actor: BOT, scope: "queue" }));
  a.use();
  resolveConflict(a.db, { id: conflict.id, choice: "custom", value: chosen.id, actor: "alice" });
  await a.sync();
  await b.sync({ pullLimit: 1 });
  for (const [index, device] of [a, b].entries()) {
    expect(device.store.instructions(child.id)).toMatchObject([{ key: "review" }]);
    expect(device.store.runs().status(runs[index]!.id).instructionsChanged, device.label).toMatchObject([
      { issueId: child.id, key: "review", actor: "alice", instructions: true },
    ]);
  }
});

it("reports a parent restored from a snapshot to a run on another device", async () => {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
  const a = fleet.machine("a");
  const b = fleet.machine("b");
  const request = { fetchImpl: fleet.server.fetch };
  a.use();
  const parent = a.store.createIssue({ title: "Parent" });
  const child = a.store.createIssue({ title: "Child", parent: parent.id });
  a.store.putDocument(parent.id, "review", "Review", { instructions: true });
  await a.sync();
  await setBackupConsent(a.home, REPO, true, request);
  const { backupId } = await createBackup(a.home, REPO, null, request);
  a.store.updateIssue(child.id, { parent: null }, "vp");
  await a.sync();
  b.use();
  await b.sync();
  expect(b.store.instructions(child.id)).toEqual([]);
  const run = b.store.runs().start({ actor: BOT, scope: "queue" });
  a.use();
  await restoreFromBackup(a.db, a.home, REPO, backupId, request);
  await a.sync();
  b.use();
  await b.sync();
  expect(b.store.instructions(child.id)).toMatchObject([{ key: "review" }]);
  expect(b.store.runs().status(run.id).instructionsChanged).toMatchObject([{ issueId: child.id, key: "review", instructions: true }]);
});

describe("the flag travels with the revision", () => {
  for (const fold of ["service", "tail"] as const) {
    it(`reaches another device, the tail and a fresh device, and raises instructions_changed on the device it lands on (${fold} fold)`, async () => {
      const server = new FakeSyncServer({ repositoryId: REPO, ...(fold === "tail" ? { maxSnapshotFoldOps: 3 } : {}) });
      fleet = new Fleet(server, REPO);
      const a: Machine = fleet.machine("a");
      const b: Machine = fleet.machine("b");
      a.use();
      const epic = a.store.createIssue({ title: "Epic", kind: "epic" });
      const child = a.store.createIssue({ title: "Child", parent: epic.identifier });
      await a.sync();
      b.use();
      await b.sync();

      a.use();
      a.store.putDocument(epic.id, "rules", "one", { instructions: true, author: "vp" });
      a.store.putDocument(epic.id, "rules", "two", { author: "vp" });
      a.store.putDocument(epic.id, "rules", "off", { instructions: false, author: "vp" });
      await a.sync();
      b.use();
      await b.sync();
      const expected = [
        { revision: 1, instructions: 1 },
        { revision: 2, instructions: 1 },
        { revision: 3, instructions: 0 },
      ];
      expect(flags(b.db, epic.id)).toEqual(expected);
      const received = b.store
        .listEvents(0, 1000)
        .filter((event) => event.kind === "instructions_changed")
        .map((event) => [event.payload.revision, event.payload.instructions]);
      // One per head the pulled page moved: the device that wrote them is not the only one a run lives on.
      expect(received.at(-1)).toEqual([3, false]);
      expect(received.length).toBeGreaterThanOrEqual(1);

      const fresh = fleet.machine("fresh");
      fresh.use();
      await fresh.sync();
      expect(flags(fresh.db, epic.id)).toEqual(expected);

      // Turned back on, on B: A hears it and the child reads it.
      b.use();
      b.store.putDocument(epic.id, "rules", "on again", { instructions: true, author: "bob" });
      await b.sync();
      a.use();
      await a.sync();
      expect(a.store.instructions(child.id).map((entry) => [entry.key, entry.body, entry.revision])).toEqual([["rules", "on again", 4]]);
    });
  }

  it("is in the entity a seed uploads", () => {
    const epic = issue("Epic", { kind: "epic" });
    store.putDocument(epic, "rules", "one", { instructions: true });
    store.putDocument(epic, "plan", "a plan");
    const revisions = localInventory(store.db, nowIso()).filter((entity) => entity.entity === "documentRevision");
    expect(revisions.map((entity) => [entity.payload.key, entity.payload.instructions])).toEqual([
      ["plan", false],
      ["rules", true],
    ]);
  });
});
