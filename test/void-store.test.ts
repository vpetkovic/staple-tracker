/**
 * Voiding a record that should never have existed, and restoring it (`src/core/void-store.ts`,
 * `design/semantics.md`, "Voided records"), on one device: what a void takes and keeps, what
 * refuses it, that nothing but a restore writes to a voided record, and that a restore puts back
 * what still applies and says what does not.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { Hub } from "../src/core/hub.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { ExternalLinkStore } from "../src/core/integrations/link-store.js";
import { WorkspaceStore } from "../src/core/store.js";
import { markCriterion } from "../src/core/criterion-marks.js";
import { recordOverlapDecision } from "../src/core/coordination/overlap.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { StapleError } from "../src/core/types.js";
import { initWorkspace } from "../src/core/workspace.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const PERSON = { person: { via: "cli" } } as const;
const VP = "Ada Person";
const WHY = { reason: "scaffolded by mistake" };

/** A pull request, as a provider answers it. */
const RESOURCE = {
  ref: { providerId: "github", host: "github.com", scopeId: "", containerId: "9", id: "1", kind: "pull_request" as const },
  key: "acme/app#1", url: "https://github.com/acme/app/pull/1", title: "One",
  state: "open" as const, activity: { at: null, by: null, byUrl: null, isBot: false },
};

let store: WorkspaceStore;

function refused(fn: () => unknown, code = "validation", what = "it"): StapleError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StapleError);
    expect((error as StapleError).code, (error as StapleError).message).toBe(code);
    return error as StapleError;
  }
  throw new Error(`expected ${what} to be refused`);
}

function open(): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  const made = new WorkspaceStore(db, "test", "TST");
  made.plan().upgradeRecords();
  made.setSetting("labs.retraction", true, VP, PERSON.person);
  return made;
}

beforeEach(() => {
  store = open();
});

const task = (title: string, extra: Record<string, unknown> = {}) => store.createIssue({ title, ...extra });
const voided = (ref: string) => store.voids().void(ref, WHY, VP, PERSON);
const restore = (ref: string) => store.voids().restore(ref, VP, PERSON);
const statusOf = (id: string) => store.getIssue(id).status;
const prior = (id: string) => JSON.parse((store.db.prepare("SELECT void_prior AS p FROM issues WHERE id = ?").get(id) as { p: string }).p) as Record<string, unknown>;
/** The stored edges, whatever a reader shows of them. */
const blockers = (id: string) =>
  (store.db.prepare("SELECT r.blocker_id AS id FROM relations r JOIN issues i ON i.id = r.blocker_id WHERE r.blocked_id = ? AND r.type = 'blocks' ORDER BY i.identifier").all(id) as Array<{ id: string }>).map((row) => row.id);
const queued = () => store.queue().entries({ all: true }).map((entry) => entry.issueId);
const events = (kind: string) => store.listEvents(0, 5000).filter((event) => event.kind === kind);
/** Everything a void may write, but what counts writes: what a refused one must leave as it was. */
const everything = () =>
  ["issues", "relations", "queue_entries", "milestone_members", "plan_links", "plan_blockers", "milestone_criterion_marks", "events"].map((table) =>
    store.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
  );

describe("what a void takes", () => {
  it("the whole subtree, already cancelled work included, under one root", () => {
    const epic = task("Wrong epic", { kind: "epic" });
    const open = task("Wrong task", { parent: epic.id, status: "todo" });
    const deep = task("Deeper", { parent: open.id });
    const dropped = task("Dropped before", { parent: epic.id });
    store.updateIssue(dropped.id, { status: "cancelled" }, "agent");
    const droppedAt = store.getIssue(dropped.id).cancelledAt;

    const result = voided(epic.identifier);

    expect(result.records.map((row) => [row.id, row.from, row.to])).toEqual([
      [epic.id, "backlog", "cancelled"],
      [open.id, "todo", "cancelled"],
      [dropped.id, "cancelled", "cancelled"],
      [deep.id, "backlog", "cancelled"],
    ]);
    for (const id of [epic.id, open.id, deep.id, dropped.id]) {
      expect(store.getIssue(id)).toMatchObject({ status: "cancelled", voided: { by: VP, reason: WHY.reason, root: epic.id, at: expect.any(String) } });
    }
    // It was cancelled when it was cancelled, not when it was voided.
    expect(store.getIssue(dropped.id).cancelledAt).toBe(droppedAt);
    expect(events("issue_voided").map((event) => [event.issueId, event.actor, event.payload.from, event.payload.to, event.payload.root])).toEqual(
      result.records.map((row) => [row.id, VP, row.from, row.to, epic.identifier]),
    );
  });

  it("the workspace's own cancelled status, whatever it is called", () => {
    store.applyStatusOps([{ op: "add", id: "binned", label: "Binned", category: "cancelled", after: "done" }], VP);
    const id = task("Wrong").id;
    const expected = store.primaryStatusFor("cancelled");
    expect(expected).toBe("binned");
    voided(id);
    expect(statusOf(id)).toBe("binned");
  });

  it("an idea and its sub-ideas, whose status never moves", () => {
    const idea = store.plan().capture({ title: "Wrong idea" }, "agent");
    const sub = store.plan().capture({ title: "Wrong sub-idea", parent: idea.id }, "agent");
    const before = statusOf(idea.id);
    voided(idea.number!);
    for (const id of [idea.id, sub.id]) {
      expect(store.getIssue(id)).toMatchObject({ status: before, voided: { root: idea.id } });
      expect(store.getIssue(id).cancelledAt).toBeNull();
    }
    restore(idea.number!);
    for (const id of [idea.id, sub.id]) expect(store.getIssue(id).voided).toBeUndefined();
  });

  it("leaves a record voided on its own before with its own void", () => {
    const epic = task("Epic", { kind: "epic" });
    const first = task("Voided first", { parent: epic.id });
    task("Voided with it", { parent: epic.id });
    voided(first.id);
    voided(epic.id);
    expect(store.getIssue(first.id).voided!.root).toBe(first.id);
    restore(epic.id);
    expect(store.getIssue(first.id).voided!.root).toBe(first.id);
    restore(first.id);
    expect(store.getIssue(first.id).voided).toBeUndefined();
  });
});

describe("what refuses a void", () => {
  const problemsOf = (ref: string) => store.voids().preview(ref).blockers.flatMap((entry) => entry.problems.map((problem) => `${entry.identifier} ${problem}`));

  /** Refused whole, naming the child, from the child's parent: nothing in the workspace moved. */
  function expectRefused(rootId: string, child: { identifier: string }, words: RegExp): void {
    const before = everything();
    const error = refused(() => voided(rootId));
    expect(error.message).toContain(child.identifier);
    expect(error.message).toMatch(words);
    expect(everything()).toEqual(before);
  }

  let epic: { id: string; identifier: string };
  let child: { id: string; identifier: string };
  beforeEach(() => {
    epic = task("Epic", { kind: "epic" });
    child = task("Child", { parent: epic.id });
  });

  it("a claim", () => {
    store.checkoutIssue(child.id, "bot");
    expectRefused(epic.id, child, /is checked out by bot/);
  });

  it("a lease this device holds", () => {
    store.db
      .prepare("INSERT INTO sync_leases (entity_id, fencing_token, holder, device_id, server_expires_at, acquired_at) VALUES (?, 1, 'bot', 'd', '2999-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')")
      .run(child.id);
    expectRefused(epic.id, child, /is leased by this device/);
  });

  it("work that was started, though it was put back", () => {
    store.checkoutIssue(child.id, "bot");
    store.releaseIssue(child.id, "bot");
    expectRefused(epic.id, child, /was started on \d{4}-/);
  });

  it("work in review", () => {
    store.updateIssue(child.id, { status: "in_review" }, "agent");
    expectRefused(epic.id, child, /was started \(it is in_review\)/);
  });

  it("work that is done", () => {
    store.updateIssue(child.id, { status: "done" }, "agent");
    expectRefused(epic.id, child, /is done/);
  });

  it("a gate that waits, and one that asked for changes", () => {
    store.gateIssue(epic.id, { owner: VP }, "agent");
    expect(problemsOf(epic.id).join()).toMatch(/is parked behind a review gate awaiting Ada Person/);
    refused(() => voided(epic.id));
    store.requestChanges(epic.id, { comment: "not yet" }, VP);
    expectRefused(epic.id, epic, /asked for changes/);
  });

  it("a stand-in number", () => {
    store.db.prepare("UPDATE issues SET identifier = 'TST-2+1' WHERE id = ?").run(child.id);
    expectRefused(epic.id, { identifier: "TST-2+1" }, /stand-in number/);
  });

  it("an open attempt", () => {
    store.openOrchestratorAttempt(epic.id, "lead", "orchestrator");
    expectRefused(epic.id, epic, /has an open attempt by lead/);
  });

  it("a live run that holds it, by its scope or by taking it, until the run stops", () => {
    const run = store.runs().start({ actor: "bot", scope: epic.identifier });
    expectRefused(child.id, child, /belongs to the live run/);
    expectRefused(epic.id, epic, /belongs to the live run/);
    store.runs().stop(run.id, VP);
    expect(problemsOf(epic.id)).toEqual([]);
    // A run over the queue holds the tickets it took, not every ticket.
    const queue = store.runs().start({ actor: "bot", scope: "queue" });
    expect(problemsOf(epic.id)).toEqual([]);
    store.runs().recordTicketTaken(queue.id, child.id);
    expectRefused(epic.id, child, /belongs to the live run/);
  });

  it("a recorded branch", () => {
    setTicketBranch(store, child.id, { branch: "feature/x" }, "agent");
    expectRefused(epic.id, child, /has work on branch feature\/x/);
  });

  it("a linked pull request", () => {
    store.db
      .prepare(
        `INSERT INTO external_resources (id, provider_id, host, scope_id, container_id, remote_id, kind, display_key, url, created_at, updated_at)
         VALUES ('r', 'github', 'github.com', 's', 'c', '7', 'pull_request', 'acme/app#7', 'https://github.com/acme/app/pull/7', 'x', 'x')`,
      )
      .run();
    store.db.prepare("INSERT INTO external_links (id, issue_id, resource_id, created_by, created_at, updated_at) VALUES ('l', ?, 'r', 'a', 'x', 'x')").run(child.id);
    expectRefused(epic.id, child, /is linked to acme\/app#7/);
  });

  it("a typed dependency, which other work agreed on", () => {
    const other = task("Other");
    store.db.prepare("INSERT INTO relations (blocker_id, blocked_id, type, created_at) VALUES (?, ?, 'contract', 'x')").run(child.id, other.id);
    expectRefused(epic.id, child, /part of an agreement/);
  });

  it("a milestone, and a horizon", () => {
    const milestone = store.milestones().create({ title: "October" }, "agent") as { milestone: { id: string } };
    expect(refused(() => voided(milestone.milestone.id)).message).toMatch(/is a milestone/);
    expect(refused(() => voided(store.plan().view().horizons[0]!.id)).message).toMatch(/is a horizon/);
  });

  it("a source other work follows, or a checkpoint a milestone ties to it", () => {
    store.db.prepare("UPDATE issues SET source = '{}' WHERE id = ?").run(child.id);
    expectRefused(epic.id, child, /part of an agreement/);
    store.db.prepare("UPDATE issues SET source = NULL WHERE id = ?").run(child.id);
    const { milestone } = store.milestones().create({ title: "October", acceptanceCriteria: ["Works"] }, "agent") as { milestone: { id: string } };
    store.db
      .prepare("INSERT INTO milestone_checkpoint_links (milestone_id, criterion_id, position, criterion_text, repository_id, issue_id, identifier, added_by, added_at) VALUES (?, 'cp', 1, 'Works', 'here', ?, 'x', 'a', 'x')")
      .run(milestone.id, child.id);
    expectRefused(epic.id, child, /part of an agreement/);
  });

  it("a dependency of its own on another workspace's ticket", () => {
    store.db
      .prepare("INSERT INTO foreign_relations (id, local_issue_id, other_repository_id, other_issue_id, other_identifier, type, created_at) VALUES ('f', ?, 'there', 'i', 'LIB-1', 'contract', 'x')")
      .run(child.id);
    expectRefused(epic.id, child, /part of an agreement/);
  });

  it("a branch a comment recorded before the field existed", () => {
    store.addComment(child.id, "Branch pointer: branch feature/old, base 3f2a1bc.", "bot", "agent");
    expectRefused(epic.id, child, /has work on branch feature\/old/);
  });

  it("work under a record voided on its own before, and one somebody took while it was voided", () => {
    const taken = task("Taken under it", { parent: child.id });
    voided(child.id);
    // As sync leaves it: another device filed or took work under it before it heard of the void.
    store.db.prepare("UPDATE issues SET voided_at = NULL, voided_by = NULL, void_reason = NULL, void_root = NULL, void_prior = NULL, status = 'todo', cancelled_at = NULL WHERE id = ?").run(taken.id);
    store.checkoutIssue(taken.id, "bot");
    expectRefused(epic.id, taken, /is checked out by bot/);
    store.releaseIssue(taken.id, "bot");
    store.db.prepare("UPDATE issues SET started_at = NULL WHERE id = ?").run(taken.id);
    store.db.prepare("UPDATE issues SET status = 'in_progress', cancelled_at = NULL, checkout_agent = 'bot', checkout_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(child.id);
    expectRefused(epic.id, child, /is checked out by bot/);

    // Nobody at work there any more: it is voided around, and keeps its own void.
    store.db.prepare("UPDATE issues SET status = 'cancelled', checkout_agent = NULL, checkout_at = NULL WHERE id = ?").run(child.id);
    const { records } = voided(epic.id);
    expect(records.map((record) => record.id)).toEqual([epic.id]);
    expect(store.getIssue(child.id).voided!.root).toBe(child.id);
  });

  it("every reason at once, on every record that has one", () => {
    const second = task("Second", { parent: epic.id });
    store.checkoutIssue(child.id, "bot");
    setTicketBranch(store, child.id, { branch: "feature/x" }, "bot");
    store.updateIssue(second.id, { status: "done" }, "agent");
    const { blockers } = store.voids().preview(epic.id);
    expect(blockers.map((entry) => entry.identifier)).toEqual(expect.arrayContaining([child.identifier, second.identifier]));
    expect(blockers.find((entry) => entry.identifier === child.identifier)!.problems).toHaveLength(4);
    const message = refused(() => voided(epic.id)).message;
    for (const entry of blockers) for (const problem of entry.problems) expect(message).toContain(problem);
  });

  it("an agent, a blank reason, a stale preview, and the experiment being off", () => {
    expect(refused(() => store.voids().void(child.id, WHY, "agent")).detail).toMatchObject({ personOnly: true });
    expect(refused(() => store.voids().void(child.id, { reason: "  " }, VP, PERSON)).message).toMatch(/needs a reason/);
    const { fingerprint } = store.voids().preview(epic.id);
    task("Filed meanwhile", { parent: epic.id });
    refused(() => store.voids().void(epic.id, { ...WHY, expect: fingerprint }, VP, PERSON), "revision_conflict");
    // An empty one confirms nothing: it is not the same as none given.
    expect(refused(() => store.voids().void(epic.id, { ...WHY, expect: "" }, VP, PERSON)).message).toMatch(/fingerprint is empty/);
    store.voids().void(epic.id, { ...WHY, expect: store.voids().preview(epic.id).fingerprint }, VP, PERSON);

    store.setSetting("labs.retraction", false, VP, PERSON.person);
    const off = refused(() => store.voids().void(task("Another").id, WHY, VP, PERSON), "feature_off");
    expect(off.detail).toMatchObject({ flag: "retraction" });
    refused(() => restore(epic.id), "feature_off");
    // Off never un-voids: the record is still refused every write.
    expect(refused(() => store.addComment(epic.id, "hello", "agent", "agent")).message).toMatch(/was voided by/);
  });
});

describe("a child two devices disagree on", () => {
  it("is named, and holds its parent's void, instead of staying in sight under it", () => {
    const parent = task("Parent", { kind: "epic" });
    const child = task("Contested", { parent: parent.id, status: "todo" });
    // As a sync leaves it: one device's void beside the status another gave it.
    store.db.prepare("UPDATE issues SET voided_at = '2026-12-20T10:00:00.000Z', void_root = id WHERE id = ?").run(child.id);
    expect(store.voids().preview(parent.id).blockers).toEqual([{ identifier: child.identifier, title: "Contested", problems: ["was voided on one device and worked on on another (staple doctor says how to settle it)"] }]);
    expect(refused(() => voided(parent.id)).message).toContain(child.identifier);
    expect(store.getIssue(parent.id).voided).toBeFalsy();
    // Settled either way, it is in nobody's.
    restore(child.id);
    voided(parent.id);
    expect(store.getIssue(child.id).voided).toMatchObject({ root: parent.id });
  });
});

describe("a voided record", () => {
  it("refuses every write but a restore, naming who voided it, why, and what to restore", () => {
    const epic = task("Epic", { kind: "epic" });
    const { id, identifier } = task("Wrong", { parent: epic.id, status: "todo" });
    store.putDocument(id, "plan", "x", { author: "agent" });
    const run = store.runs().start({ actor: "bot", scope: "queue" }).id;
    const other = task("Other");
    const idea = store.plan().capture({ title: "Idea", plan: READY_PLAN }, "agent");
    const wrongIdea = store.plan().capture({ title: "Wrong idea" }, "agent");
    const file = store.attachFile(id, { filename: "a.txt", bytes: new TextEncoder().encode("a"), author: "agent" });
    const milestone = (store.milestones().create({ title: "October", acceptanceCriteria: ["Works"] }, "agent") as { milestone: { id: string } }).milestone.id;
    voided(epic.id);
    voided(wrongIdea.id);
    const before = everything();
    const overlap = { otherRepositoryId: readStoredRepositoryId(store.db) ?? "local:test", otherIdentifier: "TST-1", files: ["a.ts"], decision: "defer" as const, actor: VP, ...PERSON };
    const writes: Record<string, () => unknown> = {
      status: () => store.updateIssue(id, { status: "todo" }, "agent"),
      title: () => store.updateIssue(id, { title: "New" }, "agent"),
      parent: () => store.updateIssue(other.id, { parent: id }, "agent"),
      child: () => store.createIssue({ title: "Child", parent: id }),
      finding: () => store.createIssue({ title: "Finding", foundIn: id }),
      checkout: () => store.checkoutIssue(id, "bot"),
      estimate: () => store.setEstimate(id, 60, "agent"),
      comment: () => store.addComment(id, "hi", "agent", "agent"),
      document: () => store.putDocument(id, "plan", "x", { author: "agent" }),
      file: () => store.attachFile(id, { filename: "b.txt", bytes: new TextEncoder().encode("b"), author: "agent" }),
      removeFile: () => store.removeFile(file.id, "agent"),
      blockedBy: () => store.setBlockedBy(id, [other.id], "agent"),
      blocks: () => store.setBlockedBy(other.id, [id], "agent"),
      gate: () => store.gateIssue(epic.id, { owner: VP }, "agent"),
      attempt: () => store.openOrchestratorAttempt(epic.id, "lead", "orchestrator"),
      queue: () => store.queue().enqueue(id, {}, "agent"),
      member: () => store.milestones().addMember(milestone, id, {}, "agent"),
      link: () => new ExternalLinkStore(store).link(id, RESOURCE, "agent"),
      unlink: () => new ExternalLinkStore(store).unlink(id, "r", "agent"),
      branch: () => setTicketBranch(store, id, { branch: "feature/x" }, "agent"),
      adopt: () => store.plan().adopt(idea.id, id, "agent", { purpose: "exploration" }),
      ideaBlocker: () => store.plan().block(idea.id, wrongIdea.id, "agent"),
      brief: () => store.plan().update(wrongIdea.id, { brief: "x" }, "agent"),
      sparked: () => store.plan().capture({ title: "Sparked", sparkedBy: id }, "agent"),
      evidence: () => store.milestones().markCriterion(milestone, 1, { verdict: "met", evidence: [identifier] }, "agent"),
      evidenceDocument: () => store.milestones().markCriterion(milestone, 1, { verdict: "met", evidence: [`${identifier}:plan`] }, "agent"),
      evidenceFile: () => store.milestones().markCriterion(milestone, 1, { verdict: "met", evidence: [`attachment:${file.id}`] }, "agent"),
      runTake: () => store.runs().recordTicketTaken(run, id),
      again: () => voided(id),
      overlap: () => recordOverlapDecision(store, { ...overlap, issueId: id, otherIssueId: other.id }),
      overlapOther: () => recordOverlapDecision(store, { ...overlap, issueId: other.id, otherIssueId: id }),
    };
    for (const [name, write] of Object.entries(writes)) {
      const error = refused(write, "validation", name);
      expect(error.message, name).toMatch(/was voided by Ada Person on \d{4}-\d\d-\d\d/);
      expect(error.message, name).toContain(WHY.reason);
    }
    expect(refused(writes.comment!).message).toContain(`staple void restore ${epic.identifier} --person`);
    expect(everything()).toEqual(before);
  });

  it("can still be taken off a list it was put on while another device voided it", () => {
    const [first, wrong] = [task("First"), task("Wrong")];
    voided(wrong.id);
    store.db.prepare("INSERT INTO queue_entries (issue_id, rank, added_by, added_at) VALUES (?, 1, 'b', 'x'), (?, 2, 'b', 'x')").run(first.id, wrong.id);
    store.queue().reorder([wrong.id, first.id], {}, "agent");
    store.queue().prune({}, "agent");
    expect(queued()).toEqual([first.id]);
  });

  it("is no child of its parent: one whose only child it was is workable again", () => {
    const epic = task("Epic", { kind: "epic" });
    const wrong = task("Wrong", { parent: epic.id });
    store.updateIssue(wrong.id, { status: "blocked", unblockOwner: VP, unblockAction: "decide" }, "agent");
    expect(statusOf(epic.id)).toBe("blocked");
    voided(wrong.id);
    expect(statusOf(epic.id)).toBe("backlog");
    // And back, with what it waited for.
    restore(wrong.id);
    expect(statusOf(epic.id)).toBe("blocked");
    expect(store.getIssue(wrong.id)).toMatchObject({ status: "blocked", unblockOwner: VP, unblockAction: "decide", cancelledAt: null });
    expect(store.getIssue(wrong.id).blockedTransitionAt).not.toBeNull();
  });

  it("is not made again by scaffolding the rows added since, nor does the scaffold wait on it", () => {
    const plan = store.plan();
    const row = (key: string, dependsOn: string[]) => ({ key, title: `Row ${key}`, estimate: "1h", dependsOn, acceptance: "It works", owner: null, notes: null });
    const idea = plan.capture({ title: "Feature", plan: { ...READY_PLAN, breakdown: [row("1", []), row("2", ["1"])] } }, "agent");
    plan.update(idea.id, { maturity: "shaped" }, VP, PERSON);
    const scaffold = () => plan.scaffold(idea.id, plan.scaffoldPreview(idea.id).fingerprint, VP, PERSON);
    scaffold();
    const byTitle = (title: string) => [false, true].flatMap((voided) => store.listIssues({ parent: idea.id, includeResolved: true, voided })).find((issue) => issue.title.endsWith(title))!;
    voided(byTitle("Row 2").id);
    plan.update(idea.id, { plan: { breakdown: [row("1", []), row("2", ["1"]), row("3", ["2", "1"])] } }, "agent");
    scaffold();
    expect(blockers(byTitle("Row 3").id)).toEqual([byTitle("Row 1").id]);
    expect(byTitle("Row 2").voided).toBeDefined();
    expect(blockers(byTitle("Row 2").id)).toEqual([]);
  });

  it("is never moved by the work under it, even where a conflict left it open", () => {
    const epic = task("Epic", { kind: "epic" });
    voided(epic.id);
    // As sync leaves it: moved on one device while another voided it, and a ticket filed under it since.
    store.db.prepare("UPDATE issues SET status = 'todo', cancelled_at = NULL WHERE id = ?").run(epic.id);
    const child = task("Filed meanwhile");
    store.db.prepare("UPDATE issues SET parent_id = ? WHERE id = ?").run(epic.id, child.id);
    store.checkoutIssue(child.id, "bot");
    expect(statusOf(child.id)).toBe("in_progress");
    expect(statusOf(epic.id)).toBe("todo");
    // Nor is it something agents are run over.
    const error = refused(() => store.runs().start({ actor: "bot", scope: epic.identifier }));
    expect(error.message).toMatch(/was voided by Ada Person/);
  });

  it("does not hold a parent open, nor make it read as cancelled", () => {
    const epic = task("Epic", { kind: "epic" });
    const real = task("Real", { parent: epic.id });
    const wrong = task("Wrong", { parent: epic.id });
    store.checkoutIssue(real.id, "bot");
    store.updateIssue(real.id, { status: "done" }, "bot");
    expect(statusOf(epic.id)).not.toBe("done");
    voided(wrong.id);
    expect(statusOf(epic.id)).toBe("done");
    // Work is open under it again.
    restore(wrong.id);
    expect(statusOf(epic.id)).toBe("backlog");
  });

  it("leaves a parent it was the only child of an individual ticket: held, gated and converted as one", () => {
    const parent = task("Parent", { status: "todo" });
    const wrong = task("Wrong", { parent: parent.id });
    const hold = () => store.updateIssue(parent.id, { pickupHold: { owner: VP, action: "decide" } }, "agent");
    refused(hold);
    voided(wrong.id);
    // Nothing under it to review, so there is nothing to gate.
    expect(refused(() => store.gateIssue(parent.id, { owner: VP }, "agent")).message).toMatch(/has no children/);
    expect(hold().pickupHold).toMatchObject({ owner: VP });
    store.updateIssue(parent.id, { pickupHold: null, comment: "Decided" }, "agent");

    const { idea, converted } = store.plan().convertTicket(parent.id, "agent");
    expect(converted.map((row) => row.title)).toEqual(["Parent"]);
    expect(store.getIssue(wrong.id)).toMatchObject({ kind: "task", voided: { root: wrong.id } });
    // An idea holds no tickets: it comes back once there is an epic for it to sit under.
    expect(refused(() => restore(wrong.id)).message).toMatch(/is an idea and holds no tickets\. Promote the idea first/);
    store.plan().update(idea.id, { plan: READY_PLAN, maturity: "shaped" }, VP, PERSON);
    store.plan().promote(idea.id, VP, PERSON);
    restore(wrong.id);
    expect(store.getIssue(wrong.id)).toMatchObject({ status: "backlog", parentId: parent.id });
  });

  it("does not let live work under it slip into a conversion", () => {
    const parent = task("Parent", { status: "todo" });
    const wrong = task("Wrong", { parent: parent.id });
    voided(wrong.id);
    const late = task("Filed meanwhile");
    store.db.prepare("UPDATE issues SET parent_id = ? WHERE id = ?").run(wrong.id, late.id);
    expect(refused(() => store.plan().convertTicket(parent.id, "agent")).message).toContain(`${late.identifier} "Filed meanwhile" sits under a voided ticket`);
  });

  it("is no part of the milestone it was filed under", () => {
    const { milestone } = store.milestones().create({ title: "October" }, "agent") as { milestone: { id: string } };
    const wrong = task("Wrong", { parent: milestone.id });
    store.updateIssue(wrong.id, { status: "blocked", unblockOwner: VP, unblockAction: "decide" }, "agent");
    expect(statusOf(milestone.id)).toBe("blocked");
    voided(wrong.id);
    expect(statusOf(milestone.id)).toBe("backlog");
  });

  it("releases an epic that only waited on it as a finding", () => {
    const epic = task("Epic", { kind: "epic" });
    const only = task("Its work", { parent: epic.id });
    const finding = task("Not a finding after all", { foundIn: only.id, blocks: epic.id });
    store.checkoutIssue(only.id, "bot");
    store.updateIssue(only.id, { status: "done" }, "bot");
    expect(store.categoryOf(statusOf(epic.id))).not.toBe("done");
    voided(finding.id);
    expect(statusOf(epic.id)).toBe("done");
  });

  it("counts as moved, so a write that read it before is stale", () => {
    const { id } = task("Wrong", { status: "todo" });
    const version = () => (store.db.prepare("SELECT status_version AS v FROM issues WHERE id = ?").get(id) as { v: number }).v;
    const was = version();
    voided(id);
    expect(version()).toBe(was + 1);
    restore(id);
    expect(version()).toBe(was + 2);
  });

  it("leaves a parent's status a person set", () => {
    const epic = task("Epic", { kind: "epic" });
    store.updateIssue(epic.id, { status: "blocked", unblockOwner: VP, unblockAction: "think" }, VP);
    const wrong = task("Wrong", { parent: epic.id });
    voided(wrong.id);
    expect(statusOf(epic.id)).toBe("blocked");
  });

  it("keeps exact timing: the replay reads the void and the restore", () => {
    const wrong = task("Wrong", { status: "todo" }).id;
    voided(wrong);
    expect(store.timing(wrong)).toMatchObject({ approximate: false });
    restore(wrong);
    expect(store.timing(wrong)).toMatchObject({ approximate: false });
    // A comment's restore says nothing about the status, and does not stop the replay.
    store.journaled(() => store.db.prepare("INSERT INTO events (kind, issue_id, payload, created_at) VALUES ('retraction_restored', ?, '{\"commentId\":\"c\"}', '2999-01-01T00:00:00.000Z')").run(wrong));
    expect(store.timing(wrong)).toMatchObject({ approximate: false });
  });
});

describe("a voided idea counts as a dropped one", () => {
  /** A horizon with one umbrella on it: a sub-idea whose one task is done, and one nobody started. */
  function umbrella() {
    const plan = store.plan();
    const now = plan.createHorizon({ name: "Next release", date: "2027-01-31" }, VP, PERSON).id;
    const shaped = (title: string, extra: Record<string, unknown> = {}) => plan.capture({ title, maturity: "shaped", plan: READY_PLAN, ...extra }, VP, PERSON).id;
    const parent = shaped("Umbrella", { horizon: now });
    const built = plan.promote(shaped("Built", { parent, horizon: now }), VP, PERSON).identifier!;
    const wrong = shaped("Wrong", { parent });
    const only = task("Its task", { parent: built });
    store.checkoutIssue(only.id, "agent");
    store.updateIssue(only.id, { status: "done" }, "agent");
    const read = () => {
      const view = plan.view();
      const { progress, percent, units, state, stage, umbrella, unsized, linkCount, resolvedLinks } = view.ideas.find((idea) => idea.id === parent)!;
      const horizon = view.horizons.find((entry) => entry.id === now)!;
      const { memberCount, ideaCount, unsizedCount, records, complete, shipped } = horizon;
      return {
        status: store.categoryOf(statusOf(now)),
        umbrella: { progress, percent, units, state, stage, umbrella, unsized, linkCount, resolvedLinks },
        horizon: { progress: horizon.progress, percent: horizon.percent, units: horizon.units, memberCount, ideaCount, unsizedCount, records, complete, shipped },
      };
    };
    return { plan, parent, wrong, read };
  }

  it("for its umbrella's progress and its horizon's, and the status the horizon derives", () => {
    const dropped = umbrella();
    dropped.plan.update(dropped.wrong, { maturity: "dropped" }, VP, PERSON);
    const expected = dropped.read();
    store = open();
    const { wrong, read } = umbrella();
    const before = read();
    expect(before.umbrella.progress).toBeLessThan(1);
    voided(wrong);
    expect(read()).toEqual(expected);
    // It counts as one. It is not shown as one: nobody dropped it.
    expect(store.plan().view({ voided: true }).ideas.find((idea) => idea.id === wrong)).toMatchObject({ state: "shaped", stage: "shaped", maturity: "shaped", actions: [] });
    expect(expected).toMatchObject({ status: "done", umbrella: { progress: 1 }, horizon: { complete: true, shipped: true } });
    restore(wrong);
    expect(read()).toEqual(before);
  });

  it("when it was promoted: neither its ticket nor what is under it counts for the umbrella", () => {
    const { plan, wrong, read } = umbrella();
    const epic = plan.promote(wrong, VP, PERSON).identifier!;
    task("Never needed", { parent: epic });
    expect(read().umbrella.progress).toBe(0.5);
    voided(epic);
    expect(read()).toMatchObject({ status: "done", umbrella: { progress: 1, linkCount: 1, resolvedLinks: 1 }, horizon: { ideaCount: 2, complete: true } });
    expect(plan.view({ voided: true }).ideas.find((idea) => idea.id === wrong)).toMatchObject({ state: "started", actions: [] });
  });

  it("and a voided task leaves its epic work of its own, as if it had never been under it", () => {
    const { plan, wrong, read } = umbrella();
    const epic = plan.promote(wrong, VP, PERSON).identifier!;
    const before = read();
    const only = task("Never needed", { parent: epic });
    voided(only.id);
    expect(read()).toEqual(before);
    expect(before.umbrella.units).toMatchObject({ done: 1, open: 1 });
  });

  it("for the shaped gate, which one sub-idea passes and none that stands does not", () => {
    const plan = store.plan();
    const { breakdown: _rows, ...noRows } = READY_PLAN;
    const parent = plan.capture({ title: "Umbrella", plan: noRows }, "agent").id;
    const sub = plan.capture({ title: "Its only sub-idea", parent }, "agent").id;
    const offered = () => plan.view().ideas.find((idea) => idea.id === parent)!.actions.find((action) => action.id === "shape")!;
    expect(offered().disabledReason).toBeUndefined();
    voided(sub);
    // The plan reads it from the records it holds, and the write from the database: both say so.
    expect(offered().disabledReason).toMatch(/breakdown/i);
    expect(refused(() => plan.update(parent, { maturity: "shaped" }, VP, PERSON)).message).toMatch(/breakdown/i);
  });
});

describe("what names it is taken out, kept, and put back", () => {
  it("blocks edges, in both directions and with who made them", () => {
    const [before, wrong, after] = [task("Before"), task("Wrong"), task("After")];
    store.setBlockedBy(wrong.id, [before.id], "alice");
    store.setBlockedBy(after.id, [wrong.id, before.id], "bob");
    const edges = () => store.db.prepare("SELECT blocker_id, blocked_id, created_by, created_at FROM relations ORDER BY blocker_id, blocked_id").all();
    const was = edges();
    const { removes } = voided(wrong.id);
    expect(removes).toEqual([`${wrong.identifier} no longer waits on ${before.identifier}`, `${after.identifier} no longer waits on ${wrong.identifier}`]);
    expect(blockers(wrong.id)).toEqual([]);
    expect(blockers(after.id)).toEqual([before.id]);
    expect(restore(wrong.id).notes).toEqual([]);
    expect(edges()).toEqual(was);
  });

  it("wakes work that only waited on it", () => {
    const [wrong, after] = [task("Wrong"), task("After", { blockedBy: [] })];
    const done = task("Landed");
    store.setBlockedBy(after.id, [wrong.id, done.id], "agent");
    store.updateIssue(done.id, { status: "done" }, "agent");
    voided(wrong.id);
    expect(events("blockers_resolved").map((event) => event.issueId)).toContain(after.id);
    expect(store.checkoutIssue(after.id, "bot").status).toBe("in_progress");
  });

  it("queue entries, back beside the tickets they stood beside, in their order", () => {
    const epic = task("Epic", { kind: "epic" });
    const [a, b] = [task("A"), task("B")];
    const [w1, w2, w3, w4] = [1, 2, 3, 4].map((n) => task(`Wrong ${n}`, { parent: epic.id }));
    // Not the order they were made in: a restore follows the queue's, at its end too.
    const order = [w4!.id, a.id, b.id, w3!.id, w2!.id, w1!.id];
    for (const id of order) store.queue().enqueue(id, { note: `note ${id}` }, "alice");
    voided(epic.id);
    expect(queued()).toEqual([a.id, b.id]);
    restore(epic.id);
    expect(queued()).toEqual(order);
    expect(store.queue().entries({ all: true }).find((entry) => entry.issueId === w2!.id)).toMatchObject({ addedBy: "alice", note: `note ${w2!.id}` });
    voided(w1!.id);
    store.queue().prune({}, VP);
    for (const id of [w2!.id, b.id]) store.queue().dequeue(id, {}, VP);
    expect(restore(w1!.id).notes).toEqual([expect.stringMatching(/is at the end of the pickup queue/)]);
  });

  it("a queue entry that stood alone, without calling its place lost", () => {
    const [wrong, first, last] = [task("Wrong"), task("First"), task("Last")];
    store.queue().enqueue(wrong.id, {}, "agent");
    voided(wrong.id);
    expect(restore(wrong.id).notes).toEqual([]);
    voided(wrong.id);
    store.queue().enqueue(first.id, {}, "agent");
    expect(restore(wrong.id).notes).toEqual([]);
    expect(queued()).toEqual([first.id, wrong.id]);
    // It stood beside one ticket, which has left while another came: that place is lost.
    voided(wrong.id);
    store.queue().dequeue(first.id, {}, "agent");
    store.queue().enqueue(last.id, {}, "agent");
    expect(restore(wrong.id).notes).toEqual([expect.stringMatching(/is at the end of the pickup queue/)]);
  });

  it("milestone membership and evidence", () => {
    const [a, wrong, b] = [task("A"), task("Wrong"), task("B")];
    const milestones = store.milestones();
    const { milestone } = milestones.create({ title: "October", acceptanceCriteria: ["Documented", "Tested", "Shipped"] }, "agent") as { milestone: { id: string } };
    for (const issue of [a, wrong, b]) milestones.addMember(milestone.id, issue.id, { note: issue.title }, "alice");
    milestones.markCriterion(milestone.id, 1, { verdict: "met", evidence: [`${wrong.identifier}`] }, "bot");
    const file = store.attachFile(wrong.id, { filename: "proof.txt", bytes: new TextEncoder().encode("proof"), author: "bot" });
    milestones.markCriterion(milestone.id, 2, { verdict: "met", evidence: [a.identifier, wrong.identifier, `attachment:${file.id}`, "ran it"] }, "bot");
    milestones.markCriterion(milestone.id, 3, { verdict: "unmet", evidence: [wrong.identifier], note: "not yet" }, "bot");
    const marks = () => store.db.prepare("SELECT * FROM milestone_criterion_marks ORDER BY position").all();
    const members = () => milestones.get(milestone.id).members.map((member) => member.issueId);
    const was = marks();
    voided(wrong.id);
    expect(members()).toEqual([a.id, b.id]);
    // Nothing is left to show the first is met; the others keep what still stands.
    expect(marks().map((mark) => [(mark as { position: number }).position, JSON.parse((mark as { evidence: string }).evidence)])).toEqual([
      [2, [a.identifier, "ran it"]],
      [3, []],
    ]);
    expect(restore(wrong.id).notes).toEqual([]);
    expect(members()).toEqual([a.id, wrong.id, b.id]);
    expect(marks()).toEqual(was);
  });

  it("evidence on a ticket's criteria, and what a voided ticket's own criteria cite stays with it", () => {
    const [wrong, right] = [task("Wrong", { acceptanceCriteria: ["Written down"] }), task("Right", { acceptanceCriteria: ["Tested", "Documented"] })];
    store.putDocument(wrong.id, "plan", "x", { author: "agent" });
    markCriterion(store, wrong.id, 1, { verdict: "met", evidence: [`${wrong.identifier}:plan`] }, "bot");
    markCriterion(store, right.id, 1, { verdict: "met", evidence: [wrong.identifier] }, "bot");
    markCriterion(store, right.id, 2, { verdict: "met", evidence: [`${wrong.identifier}:plan`, "a note"] }, "bot");
    const marks = () => store.db.prepare("SELECT * FROM milestone_criterion_marks ORDER BY milestone_id, position").all();
    const own = () => marks().filter((mark) => mark.milestone_id === wrong.id);
    const [was, mine] = [marks(), own()];
    expect(voided(wrong.id).removes).toEqual([`${wrong.identifier} is no longer evidence for "Tested" on ${right.identifier}`, `${wrong.identifier} is no longer evidence for "Documented" on ${right.identifier}`]);
    expect(own()).toEqual(mine);
    expect(marks().filter((mark) => mark.milestone_id === right.id)).toMatchObject([{ position: 2, evidence: '["a note"]' }]);
    refused(() => markCriterion(store, right.id, 1, { verdict: "met", evidence: [wrong.identifier] }, "bot"));
    refused(() => markCriterion(store, wrong.id, 1, { verdict: "unmet" }, "bot"));
    expect(restore(wrong.id).notes).toEqual([]);
    expect(marks()).toEqual(was);
    // A ticket's marks have no milestone behind them.
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM milestone_meta WHERE issue_id = ?").get(right.id)).toEqual({ n: 0 });
  });

  it("evidence it is no longer the evidence for stays out, and says so", () => {
    const [wrong, right] = [task("Wrong"), task("Right")];
    const milestones = store.milestones();
    const { milestone } = milestones.create({ title: "October", acceptanceCriteria: ["Documented", "Tested"] }, "agent") as { milestone: { id: string } };
    milestones.markCriterion(milestone.id, 1, { verdict: "met", evidence: [wrong.identifier] }, "bot");
    milestones.markCriterion(milestone.id, 2, { verdict: "met", evidence: [wrong.identifier, right.identifier] }, "bot");
    voided(wrong.id);
    milestones.markCriterion(milestone.id, 1, { verdict: "met", evidence: [right.identifier] }, "bot");
    // A criterion that moved is followed: the mark is where its words are.
    milestones.update(milestone.id, { acceptanceCriteria: ["Tested", "Documented"] }, "agent");
    expect(restore(wrong.id).notes).toEqual([expect.stringMatching(/criterion "Documented" was marked again/)]);
    const evidence = store.db.prepare("SELECT criterion, evidence FROM milestone_criterion_marks ORDER BY position").all() as Array<{ criterion: string; evidence: string }>;
    expect(evidence.map((mark) => [mark.criterion, JSON.parse(mark.evidence)])).toEqual([
      ["Tested", [wrong.identifier, right.identifier]],
      ["Documented", [right.identifier]],
    ]);
  });

  it("evidence two voids took from one mark comes back in either order", () => {
    const [first, second] = [task("First"), task("Second")];
    const milestones = store.milestones();
    const { milestone } = milestones.create({ title: "October", acceptanceCriteria: ["Tested"] }, "agent") as { milestone: { id: string } };
    milestones.markCriterion(milestone.id, 1, { verdict: "met", evidence: [first.identifier, second.identifier] }, "bot");
    const evidence = () => (store.db.prepare("SELECT evidence FROM milestone_criterion_marks").all() as Array<{ evidence: string }>).map((mark) => JSON.parse(mark.evidence));
    voided(first.id);
    voided(second.id);
    expect(evidence()).toEqual([]);
    restore(first.id);
    expect(evidence()).toEqual([[first.identifier]]);
    restore(second.id);
    expect(evidence()).toEqual([[second.identifier, first.identifier]]);
  });

  it("the horizon, and plan links and idea blockers in both directions", () => {
    const plan = store.plan();
    const horizon = plan.view().horizons[0]!;
    const delivers = task("Delivers");
    const research = task("Research");
    const wrong = plan.capture({ title: "Wrong", plan: READY_PLAN }, "agent");
    const waits = plan.capture({ title: "Waits" }, "agent");
    const first = plan.capture({ title: "First" }, "agent");
    plan.update(wrong.id, { maturity: "shaped", horizon: horizon.id }, VP, PERSON);
    plan.block(wrong.id, first.id, "agent");
    plan.block(waits.id, wrong.id, "agent");
    plan.adopt(wrong.id, delivers.id, "alice");
    plan.adopt(wrong.id, research.id, "alice", { purpose: "exploration" });
    const facts = () => [
      store.db.prepare("SELECT * FROM plan_links ORDER BY issue_id").all(),
      store.db.prepare("SELECT * FROM plan_blockers ORDER BY idea_id").all(),
      store.db.prepare("SELECT * FROM plan_members ORDER BY issue_id").all(),
      store.db.prepare("SELECT plan_horizon_id, plan_rank, plan_maturity FROM issues WHERE id = ?").get(wrong.id),
    ];
    const was = facts();
    expect((was[2] as unknown[]).length).toBe(1);
    const { removes } = voided(wrong.id);
    expect(removes).toHaveLength(5);
    expect(facts().slice(0, 3)).toEqual([[], [], []]);
    expect(restore(wrong.id).notes).toEqual([]);
    expect(facts()).toEqual(was);

    // The other end: a voided ticket leaves the ideas that name it, and comes back to them.
    voided(delivers.id);
    voided(research.id);
    expect(facts()[0]).toEqual([]);
    restore(research.id);
    restore(delivers.id);
    expect(facts()).toEqual(was);
  });

  it("an edge between two records voided apart comes back with the second", () => {
    const [a, b] = [task("A"), task("B")];
    const [x, y] = [store.plan().capture({ title: "X" }, "agent"), store.plan().capture({ title: "Y" }, "agent")];
    store.setBlockedBy(b.id, [a.id], "alice");
    store.plan().block(y.id, x.id, "agent");
    for (const id of [a.id, b.id, x.id, y.id]) voided(id);
    expect(restore(a.id).notes).toEqual([expect.stringContaining(`comes back when ${b.identifier} is restored`)]);
    expect(restore(x.id).notes).toEqual([expect.stringMatching(/comes back when I-TST-2 is restored/)]);
    expect(blockers(b.id)).toEqual([]);
    expect(restore(b.id).notes).toEqual([]);
    expect(restore(y.id).notes).toEqual([]);
    expect(blockers(b.id)).toEqual([a.id]);
    expect(store.db.prepare("SELECT idea_id, blocker_id FROM plan_blockers").all()).toEqual([{ idea_id: y.id, blocker_id: x.id }]);
  });

  it("a plan link between two records voided apart comes back with the second, whichever that is", () => {
    const plan = store.plan();
    const idea = plan.capture({ title: "Idea", plan: READY_PLAN }, "agent");
    const work = task("Its work");
    plan.update(idea.id, { maturity: "shaped" }, VP, PERSON);
    plan.adopt(idea.id, work.id, "alice");
    const links = () => store.db.prepare("SELECT * FROM plan_links").all();
    const was = links();
    for (const [first, second] of [[idea.id, work.id], [work.id, idea.id]] as const) {
      for (const back of [[first, second], [second, first]] as const) {
        voided(first);
        voided(second);
        // The first one voided holds the link: only its own restore has something to say of the other.
        expect(restore(back[0]).notes).toEqual(back[0] === first ? [expect.stringMatching(/place in the plan beside .* comes back when/)] : []);
        expect(links()).toEqual([]);
        expect(restore(back[1]).notes).toEqual([]);
        expect(links()).toEqual(was);
      }
    }
  });

  it("an edge that would close a loop by now is not restored, and says so", () => {
    const [a, b] = [task("A"), task("B")];
    store.setBlockedBy(b.id, [a.id], "alice");
    voided(a.id);
    // Between them, over a third ticket, so the loop needs the lost edge.
    const c = task("C");
    store.setBlockedBy(c.id, [b.id], "alice");
    store.db.prepare("INSERT INTO relations (blocker_id, blocked_id, type, created_at) VALUES (?, ?, 'blocks', 'x')").run(c.id, a.id);
    expect(restore(a.id).notes).toEqual([expect.stringMatching(/was not restored: Blocking relations cannot contain cycles/)]);
    expect(blockers(b.id)).toEqual([]);
  });
});

describe("a restore", () => {
  it("puts an epic scaffolded under an idea back under it, with the idea and by itself", () => {
    const plan = store.plan();
    const root = plan.capture({ title: "Umbrella", maturity: "shaped", plan: READY_PLAN }, VP, PERSON).id;
    const sub = plan.capture({ title: "Half", maturity: "shaped", plan: READY_PLAN, parent: root }, VP, PERSON).id;
    plan.scaffold(sub, plan.scaffoldPreview(sub).fingerprint, VP, PERSON);
    const made = store.listIssues({ parent: sub }).map((issue) => issue.id);
    voided(sub);
    expect(restore(sub)).toMatchObject({ records: expect.arrayContaining([expect.objectContaining({ id: sub })]), notes: [] });
    expect(store.getIssue(sub)).toMatchObject({ kind: "epic", parentId: root });
    expect(store.listIssues({ parent: sub }).map((issue) => issue.id)).toEqual(made);
    voided(root);
    restore(root);
    expect(store.getIssue(sub)).toMatchObject({ kind: "epic", parentId: root });
  });

  it("returns every record to its status and leaves nothing of the void behind", () => {
    const epic = task("Epic", { kind: "epic" });
    const ready = task("Ready", { parent: epic.id, status: "todo" });
    const dropped = task("Dropped", { parent: epic.id });
    store.updateIssue(dropped.id, { status: "cancelled" }, "agent");
    const columns = "status, derived_status, cancelled_at, completed_at, started_at, voided_at, voided_by, void_reason, void_root, void_prior";
    const rows = () => store.db.prepare(`SELECT id, ${columns} FROM issues ORDER BY id`).all();
    const was = rows();
    voided(epic.id);
    const result = restore(epic.id);
    expect(rows()).toEqual(was);
    expect(result).toMatchObject({ root: { id: epic.id }, notes: [] });
    expect(result.records.map((row) => [row.id, row.from, row.to])).toEqual([
      [epic.id, "cancelled", "backlog"],
      [ready.id, "cancelled", "todo"],
      [dropped.id, "cancelled", "cancelled"],
    ]);
    expect(events("retraction_restored")).toHaveLength(3);
    // It may be voided again.
    voided(epic.id);
  });

  it("re-derives an epic instead of forcing what it read", () => {
    const epic = task("Epic", { kind: "epic" });
    const child = task("Child", { parent: epic.id });
    store.updateIssue(child.id, { status: "blocked", unblockOwner: VP, unblockAction: "x" }, "agent");
    expect(statusOf(epic.id)).toBe("blocked");
    voided(epic.id);
    restore(epic.id);
    expect(statusOf(epic.id)).toBe("blocked");
    // Derivation owns it still, and moves it when the child moves.
    store.updateIssue(child.id, { status: "todo" }, "agent");
    expect(statusOf(epic.id)).toBe("backlog");
  });

  it("is refused below a voided parent, for a record that is not voided, and for an agent", () => {
    const epic = task("Epic", { kind: "epic" });
    const child = task("Child", { parent: epic.id });
    expect(refused(() => restore(epic.id)).message).toMatch(/is not voided/);
    voided(epic.id);
    expect(refused(() => restore(child.id)).message).toContain(`Restore ${epic.identifier} instead`);
    expect(refused(() => store.voids().restore(epic.id, "agent")).detail).toMatchObject({ personOnly: true });
  });

  it("maps a status that was removed meanwhile", () => {
    store.applyStatusOps([{ op: "add", id: "triage", label: "Triage", category: "ready", after: "todo" }], VP);
    const wrong = task("Wrong", { status: "triage" });
    voided(wrong.id);
    store.applyStatusOps([{ op: "remove", id: "triage", migrateTo: "todo" }], VP);
    expect(restore(wrong.id).notes).toEqual([`${wrong.identifier} came back as todo: the status triage was removed from this workspace`]);
    expect(statusOf(wrong.id)).toBe("todo");
  });

  it("stays voided, and restorable, when the cancelled status it was put in goes away", () => {
    const wrong = task("Wrong", { status: "todo" });
    const dropped = task("Dropped, not voided");
    voided(wrong.id);
    store.updateIssue(dropped.id, { status: "cancelled" }, "agent");
    store.applyStatusOps([{ op: "add", id: "binned", label: "Binned", category: "cancelled" }], VP);
    store.applyStatusOps([{ op: "remove", id: "cancelled", migrateTo: "in_progress" }], VP);
    // What was cancelled goes where the person said; what was voided goes nowhere it would read as work.
    expect([statusOf(dropped.id), statusOf(wrong.id)]).toEqual(["in_progress", "binned"]);
    store.applyStatusOps([{ op: "add", id: "dropped", label: "Dropped", category: "cancelled" }], VP);
    store.applyStatusOps([{ op: "recategorize", id: "binned", category: "active" }], VP);
    expect(statusOf(wrong.id)).toBe("dropped");
    store.applyStatusOps([{ op: "add", id: "next", label: "Next", category: "ready" }, { op: "remove", id: "todo", migrateTo: "backlog" }], VP);
    const { notes } = restore(wrong.id);
    expect(notes).toEqual([`${wrong.identifier} came back as backlog: the status todo was removed from this workspace`]);
    expect(store.getIssue(wrong.id)).toMatchObject({ status: "backlog", cancelledAt: null });
  });

  it("refuses a task whose idea is an idea again, or whose scaffold was undone", () => {
    const plan = store.plan();
    const idea = plan.capture({ title: "Feature", plan: READY_PLAN }, "agent");
    plan.update(idea.id, { maturity: "shaped" }, VP, PERSON);
    plan.scaffold(idea.id, plan.scaffoldPreview(idea.id).fingerprint, VP, PERSON);
    const made = store.listIssues({ parent: idea.id })[0]!;
    voided(made.id);
    // As an undone scaffold leaves the record: counted, and once also an idea again.
    store.db.prepare("UPDATE issues SET scaffold_generation = 1 WHERE id = ?").run(idea.id);
    expect(refused(() => restore(made.id)).message).toMatch(/scaffold of "Feature" that has been undone since/);
    store.db.prepare("UPDATE issues SET origin_id = origin_id || '#g1' WHERE id = ?").run(made.id);
    store.db.prepare("UPDATE issues SET kind = 'idea' WHERE id = ?").run(idea.id);
    expect(refused(() => restore(made.id)).message).toMatch(/is an idea again and holds no tickets/);
    store.db.prepare("UPDATE issues SET kind = 'epic' WHERE id = ?").run(idea.id);
    restore(made.id);
    expect(statusOf(made.id)).toBe("backlog");
  });

  it("gives up an origin another ticket was filed for since, and says so", () => {
    const wrong = task("Imported", { originKind: "import", originId: "acme#7" });
    voided(wrong.id);
    const again = task("Imported again", { originKind: "import", originId: "acme#7" });
    expect(again.id).not.toBe(wrong.id);
    expect(restore(wrong.id).notes).toEqual([`${wrong.identifier} no longer names where it came from: ${again.identifier} was filed for that since`]);
    expect(statusOf(wrong.id)).toBe("backlog");
  });

  it("keeps work somebody started on another device before the void arrived", () => {
    const wrong = task("Wrong");
    voided(wrong.id);
    // As sync leaves it: this device's claim stands against the other's void.
    store.db.prepare("UPDATE issues SET status = 'in_progress', checkout_agent = 'bot', checkout_at = created_at, cancelled_at = NULL WHERE id = ?").run(wrong.id);
    expect(refused(() => store.addComment(wrong.id, "still at it", "bot", "agent")).message).toMatch(/Stop any work on it/);
    restore(wrong.id);
    expect(store.getIssue(wrong.id)).toMatchObject({ status: "in_progress", checkoutAgent: "bot" });
  });
});

describe("links to other workspaces, which live in the hub", () => {
  let home: string;
  const previous = process.env.STAPLE_HOME;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "staple-void-hub-"));
    process.env.STAPLE_HOME = home;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });

  it("are removed with the void and restored with it, and a hub that cannot does not stop either", () => {
    const [a, b] = ["alpha", "beta"].map((slug) => initWorkspace({ global: true, slug }).store);
    a!.setSetting("labs.retraction", true, VP, PERSON.person);
    const wrong = a!.createIssue({ title: "Wrong" });
    const [waits, first] = [b!.createIssue({ title: "Waits" }), b!.createIssue({ title: "First" })];
    const links = () => {
      const hub = Hub.open();
      try {
        return hub.listCrossLinks().map((link) => [link.blockerIdentifier, link.blockedIdentifier]).sort();
      } finally {
        hub.close();
      }
    };
    const hub = Hub.open();
    hub.addCrossLink(wrong.identifier, waits.identifier);
    hub.addCrossLink(first.identifier, wrong.identifier);
    hub.close();
    const was = links();
    expect(was).toHaveLength(2);

    const result = a!.voids().void(wrong.id, WHY, VP, PERSON);
    expect(result.warnings).toEqual([]);
    expect(result.removes).toEqual([`${waits.identifier} no longer waits on ${wrong.identifier}`, `${wrong.identifier} no longer waits on ${first.identifier}`]);
    expect(links()).toEqual([]);

    b!.setSetting("labs.retraction", true, VP, PERSON.person);
    b!.voids().void(first.id, WHY, VP, PERSON);
    const { notes } = a!.voids().restore(wrong.id, VP, PERSON);
    expect(links()).toEqual([[wrong.identifier, waits.identifier]]);
    expect(notes).toEqual([expect.stringMatching(new RegExp(`${first.identifier} → ${wrong.identifier} was not restored: .*was voided by`))]);
    for (const store of [a!, b!]) store.db.close();
  });

  it("refuse the void while another workspace depends on the record, and nothing new may depend on a voided one", () => {
    const [a, b] = ["alpha", "beta"].map((slug) => initWorkspace({ global: true, slug }).store);
    for (const made of [a!, b!]) {
      made.setSetting("labs.retraction", true, VP, PERSON.person);
      made.setSetting("labs.coordination", true, VP, PERSON.person);
    }
    const epic = a!.createIssue({ title: "Epic", kind: "epic" });
    const wrong = a!.createIssue({ title: "Wrong", parent: epic.id });
    const waits = b!.createIssue({ title: "Built on it" });
    const goal = (b!.milestones().create({ title: "October", acceptanceCriteria: ["Works"] }, "agent") as { milestone: { identifier: string } }).milestone.identifier;
    const voidIt = () => a!.voids().void(epic.id, WHY, VP, PERSON);
    for (const type of ["contract", "may-affect"] as const) {
      const pair = { producer: wrong.identifier, consumer: waits.id, type };
      b!.relation("set", pair, "agent");
      expect(refused(voidIt).message, type).toContain(`${wrong.identifier} "Wrong" is depended on by beta ${waits.identifier}`);
      b!.relation("remove", pair, "agent");
    }
    b!.milestones().editCheckpoint(goal, { action: "add", checkpoint: 1, ticket: wrong.identifier }, "agent");
    expect(refused(voidIt).message).toContain(`is depended on by beta ${goal}`);
    b!.milestones().editCheckpoint(goal, { action: "rm", checkpoint: 1, ticket: wrong.identifier }, "agent");
    voidIt();
    expect(refused(() => b!.relation("set", { producer: wrong.identifier, consumer: waits.id, type: "contract" }, "agent")).message).toMatch(/was voided in alpha/);
    expect(refused(() => b!.milestones().markCriterion(goal, 1, { verdict: "met", evidence: [wrong.identifier] }, "agent")).message).toMatch(/was voided in alpha/);
    for (const made of [a!, b!]) made.db.close();
  });
});
