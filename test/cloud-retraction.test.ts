/**
 * What a retraction records reaches every device, whichever way that device learns of it
 * (migration 039, `design/sync.md`): in the ordered tail, in a snapshot, from a seed, and back
 * out of a restore. Contested, it is one decision: who and why never part from the mark they
 * describe. Its events are re-emitted, and only where what they narrate landed.
 *
 * No command writes these columns yet, so the writes below are made the way a command will make
 * them: rows and events inside one journaled mutation.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { insertEvent } from "../src/core/event-log.js";
import { REEMITTED_EVENT_KINDS, RETRACTION_EVENT_KINDS, journalFor } from "../src/core/journal.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";

const REPO = "5eed0000-0000-4000-8000-000000000390";

let fleet: Fleet | null = null;
afterEach(() => {
  fleet?.close();
  fleet = null;
});

function start(options: { maxSnapshotFoldOps?: number } = {}): { server: FakeSyncServer; machines: Fleet } {
  const server = new FakeSyncServer({ repositoryId: REPO, ...options });
  fleet = new Fleet(server, REPO);
  return { server, machines: fleet };
}

async function sync(...machines: Machine[]): Promise<void> {
  for (const machine of machines) {
    machine.use();
    await machine.sync();
  }
}

/** One journaled mutation on a machine, at an instant no other shares. */
function mutate<T>(machine: Machine, write: (at: string) => T): T {
  machine.use();
  const until = Date.now() + 2;
  while (Date.now() < until) {
    /* a millisecond or two */
  }
  return machine.store.journaled(() => write(journalFor(machine.db).mutationAt()));
}

const PRIOR = { status: "todo", blocks: ["x"], queue: { rank: 2, note: null } };

function voidIssue(machine: Machine, id: string, by: string, reason: string): void {
  mutate(machine, (at) => {
    machine.db
      .prepare(
        `UPDATE issues SET status = 'cancelled', status_version = status_version + 1, cancelled_at = ?, updated_at = ?,
           voided_at = ?, voided_by = ?, void_reason = ?, void_root = ?, void_prior = ? WHERE id = ?`,
      )
      .run(at, at, at, by, reason, id, JSON.stringify({ ...PRIOR, by }), id);
    insertEvent(machine.db, { kind: "issue_voided", issueId: id, actor: by, payload: { reason, from: "todo", to: "cancelled" } });
  });
}

function restoreIssue(machine: Machine, id: string, by: string): void {
  mutate(machine, (at) => {
    machine.db
      .prepare(
        `UPDATE issues SET status = 'todo', status_version = status_version + 1, cancelled_at = NULL, updated_at = ?,
           voided_at = NULL, voided_by = NULL, void_reason = NULL, void_root = NULL, void_prior = NULL WHERE id = ?`,
      )
      .run(at, id);
    insertEvent(machine.db, { kind: "retraction_restored", issueId: id, actor: by, payload: { from: "cancelled", to: "todo" } });
  });
}

function retractComment(machine: Machine, issueId: string, commentId: string, by: string, reason: string): void {
  mutate(machine, (at) => {
    machine.db.prepare("UPDATE comments SET deleted_at = ?, retracted_by = ?, retraction_reason = ? WHERE id = ?").run(at, by, reason, commentId);
    insertEvent(machine.db, { kind: "comment_retracted", issueId, actor: by, payload: { commentId, reason } });
  });
}

function restoreComment(machine: Machine, issueId: string, commentId: string, by: string): void {
  mutate(machine, () => {
    machine.db.prepare("UPDATE comments SET deleted_at = NULL, retracted_by = NULL, retraction_reason = NULL WHERE id = ?").run(commentId);
    insertEvent(machine.db, { kind: "retraction_restored", issueId, actor: by, payload: { commentId } });
  });
}

function retractDocument(machine: Machine, issueId: string, key: string, by: string, reason: string): void {
  mutate(machine, (at) => {
    const head = machine.db.prepare("SELECT current_revision AS n FROM documents WHERE issue_id = ? AND key = ?").get(issueId, key) as { n: number };
    const revision = head.n + 1;
    machine.db
      .prepare(
        `INSERT INTO document_revisions (issue_id, key, revision, body, author, change_summary, created_at, instructions, retracted)
         VALUES (?, ?, ?, '', ?, ?, ?, 0, 1)`,
      )
      .run(issueId, key, revision, by, reason, at);
    machine.db.prepare("UPDATE documents SET current_revision = ?, updated_at = ? WHERE issue_id = ? AND key = ?").run(revision, at, issueId, key);
    insertEvent(machine.db, { kind: "document_retracted", issueId, actor: by, payload: { key, revision, reason } });
    journalFor(machine.db).record({
      entity: "documentRevision",
      entityId: `${issueId}/${key}/${revision}`,
      verb: "create",
      payload: { issueId, key, revision, body: "", title: null, changeSummary: reason, author: by, createdAt: at, instructions: false, retracted: true },
      actor: by,
    });
  });
}

function scaffolded(machine: Machine, id: string, generation: number, promoted: boolean): void {
  mutate(machine, (at) => {
    machine.db.prepare("UPDATE issues SET scaffold_generation = ?, scaffold_promoted = ?, updated_at = ? WHERE id = ?").run(generation, promoted ? 1 : 0, at, id);
  });
}

const VOID = "voided_at, voided_by, void_reason, void_root, void_prior";
const voidOf = (machine: Machine, id: string) => machine.db.prepare(`SELECT status, ${VOID} FROM issues WHERE id = ?`).get(id) as Record<string, unknown>;
const commentOf = (machine: Machine, id: string) =>
  machine.db.prepare("SELECT deleted_at, retracted_by, retraction_reason FROM comments WHERE id = ?").get(id) as Record<string, unknown>;
const flagsOf = (machine: Machine, issueId: string, key: string) =>
  machine.db.prepare("SELECT revision, body, instructions, retracted FROM document_revisions WHERE issue_id = ? AND key = ? ORDER BY revision").all(issueId, key);
const eventsOf = (machine: Machine, kind: string) =>
  machine.store
    .listEvents(0, 1000)
    .filter((event) => event.kind === kind)
    .map((event) => ({ issueId: event.issueId, actor: event.actor, at: event.createdAt, payload: event.payload as Record<string, unknown> }));

function expectSame(writer: Machine, ...others: Machine[]): void {
  for (const other of others) expect(differences(other.label, stateOf(writer.db), stateOf(other.db))).toEqual([]);
}

/** A record of everything migration 039 adds, made on one machine. */
function retractEverything(machine: Machine) {
  machine.use();
  const store = machine.store;
  const wrong = store.createIssue({ title: "Should not exist" }).id;
  const kept = store.createIssue({ title: "Kept" }).id;
  const comment = store.addComment(kept, "a misleading note", "agent", "agent").id;
  store.putDocument(kept, "rules", "wrong rules", { instructions: true, author: "agent" });
  voidIssue(machine, wrong, "vp", "filed by mistake");
  retractComment(machine, kept, comment, "vp", "misleading");
  retractDocument(machine, kept, "rules", "vp", "wrong plan");
  scaffolded(machine, kept, 2, true);
  return { wrong, kept, comment };
}

function expectRetracted(machine: Machine, made: ReturnType<typeof retractEverything>): void {
  const iso = expect.stringMatching(/^\d{4}-\d\d-\d\dT/);
  expect(voidOf(machine, made.wrong), machine.label).toEqual({
    status: "cancelled",
    voided_at: iso,
    voided_by: "vp",
    void_reason: "filed by mistake",
    void_root: made.wrong,
    void_prior: JSON.stringify({ ...PRIOR, by: "vp" }),
  });
  expect(commentOf(machine, made.comment), machine.label).toEqual({ deleted_at: iso, retracted_by: "vp", retraction_reason: "misleading" });
  expect(flagsOf(machine, made.kept, "rules"), machine.label).toEqual([
    { revision: 1, body: "wrong rules", instructions: 1, retracted: 0 },
    { revision: 2, body: "", instructions: 0, retracted: 1 },
  ]);
  expect(machine.db.prepare("SELECT scaffold_generation, scaffold_promoted FROM issues WHERE id = ?").get(made.kept), machine.label).toEqual({
    scaffold_generation: 2,
    scaffold_promoted: 1,
  });
}

describe("a retraction reaches every device", () => {
  for (const fold of ["service", "tail"] as const) {
    it(`in the ordered tail and in a snapshot, and so does taking it back (${fold} fold)`, async () => {
      const { machines } = start(fold === "tail" ? { maxSnapshotFoldOps: 3 } : {});
      const a = machines.machine("a");
      const b = machines.machine("b");
      await sync(a, b);
      const made = retractEverything(a);
      await sync(a, b);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      for (const machine of [a, b, fresh]) expectRetracted(machine, made);
      expectSame(a, b, fresh);

      restoreIssue(a, made.wrong, "vp");
      restoreComment(a, made.kept, made.comment, "vp");
      await sync(a, b, fresh);
      const later = machines.machine("later");
      await sync(later);
      for (const machine of [a, b, fresh, later]) {
        expect(voidOf(machine, made.wrong), machine.label).toEqual({ status: "todo", voided_at: null, voided_by: null, void_reason: null, void_root: null, void_prior: null });
        expect(commentOf(machine, made.comment), machine.label).toEqual({ deleted_at: null, retracted_by: null, retraction_reason: null });
      }
      expectSame(a, b, fresh, later);
    }, 60_000);
  }

  it("from the seed of a workspace that retracted before it ever synced", async () => {
    const { server, machines } = start();
    const a = machines.machine("a");
    const made = retractEverything(a);
    await sync(a);
    expect(server.ops.filter((op) => op.entity === "comment").map((op) => op.verb)).toEqual(["create"]);
    const b = machines.machine("b");
    await sync(b);
    expectRetracted(b, made);
    expectSame(a, b);
  }, 60_000);

  it("leaves an ordinary ticket, comment and document exactly as they travelled before", async () => {
    const { server, machines } = start();
    const a = machines.machine("a");
    await sync(a);
    a.use();
    const id = a.store.createIssue({ title: "Ordinary" }).id;
    a.store.addComment(id, "a note", "agent");
    a.store.putDocument(id, "plan", "a plan", { author: "agent" });
    await sync(a);
    const keys = (entity: string): string[] => Object.keys(server.ops.filter((op) => op.entity === entity && op.verb === "create").at(-1)!.payload as object).sort();
    expect(keys("comment")).toEqual(["author", "authorType", "body", "createdAt", "deletedAt", "idempotencyKey", "issueId"]);
    expect(keys("documentRevision")).toEqual(["author", "body", "changeSummary", "createdAt", "instructions", "issueId", "key", "revision", "title"]);
    expect(keys("issue").filter((key) => /void|scaffold/i.test(key))).toEqual([]);
  }, 60_000);

  it("keeps the flag on a revision another device's earlier one renumbers", async () => {
    const { server, machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Contended document" }).id;
    a.store.putDocument(id, "plan", "one", { author: "agent" });
    await sync(a, b);
    a.use();
    a.store.putDocument(id, "plan", "two, from a", { author: "alice" });
    retractDocument(b, id, "plan", "bob", "wrong");
    await sync(a, b, a);
    const fresh = machines.machine("fresh");
    await sync(fresh);
    for (const machine of [a, b, fresh]) {
      expect(flagsOf(machine, id, "plan").map((row) => [row.revision, row.body, row.retracted]), machine.label).toEqual([
        [1, "one", 0],
        [2, "two, from a", 0],
        [3, "", 1],
      ]);
    }
    // Sent again under the number it moved to, for a device on an older build: still a retraction.
    const resent = server.ops.filter((op) => op.entity === "documentRevision" && op.entityId === `${id}/plan/3`);
    expect(resent.map((op) => (op.payload as Record<string, unknown>).retracted)).toEqual([true]);
    expectSame(a, b, fresh);
  }, 60_000);
});

describe("a restore of a backup rewinds a retraction", () => {
  it("made after it, and keeps one this device has not sent", async () => {
    const { server, machines } = start();
    const a = machines.machine("a");
    a.use();
    const pushed = a.store.createIssue({ title: "Voided after the backup" }).id;
    const unsent = a.store.createIssue({ title: "Voided and never sent" }).id;
    const retracted = a.store.addComment(pushed, "retracted after the backup", "agent").id;
    const held = a.store.addComment(pushed, "retracted and never sent", "agent").id;
    a.store.putDocument(pushed, "plan", "the plan", { author: "agent" });
    const b = machines.machine("b");
    await sync(a, b);
    a.use();
    await setBackupConsent(a.home, REPO, true, { fetchImpl: server.fetch });
    const backup = await createBackup(a.home, REPO, null, { fetchImpl: server.fetch });

    voidIssue(a, pushed, "vp", "mistake");
    scaffolded(a, pushed, 1, false);
    retractComment(a, pushed, retracted, "vp", "wrong");
    retractDocument(a, pushed, "plan", "vp", "wrong");
    await sync(a, b);
    voidIssue(b, unsent, "bob", "not sent yet");
    retractComment(b, pushed, held, "bob", "not sent yet");

    a.use();
    await restoreFromBackup(a.db, a.home, REPO, backup.backupId, { fetchImpl: server.fetch });
    await sync(a, b, a, b);
    const fresh = machines.machine("fresh");
    await sync(fresh);
    for (const machine of [a, b, fresh]) {
      expect(voidOf(machine, pushed), machine.label).toEqual({ status: "backlog", voided_at: null, voided_by: null, void_reason: null, void_root: null, void_prior: null });
      expect(machine.db.prepare("SELECT scaffold_generation, scaffold_promoted FROM issues WHERE id = ?").get(pushed), machine.label).toEqual({
        scaffold_generation: null,
        scaffold_promoted: null,
      });
      expect(commentOf(machine, retracted), machine.label).toEqual({ deleted_at: null, retracted_by: null, retraction_reason: null });
      expect(flagsOf(machine, pushed, "plan"), machine.label).toEqual([{ revision: 1, body: "the plan", instructions: 0, retracted: 0 }]);
      expect(voidOf(machine, unsent), machine.label).toMatchObject({ voided_by: "bob", void_reason: "not sent yet", void_root: unsent });
      expect(commentOf(machine, held), machine.label).toMatchObject({ retracted_by: "bob", retraction_reason: "not sent yet" });
    }
    expectSame(a, b, fresh);
  }, 60_000);
});

describe("two devices that retract one thing offline", () => {
  const openFields = (machine: Machine) => listConflicts(machine.db).map((conflict) => conflict.field);

  for (const choice of ["local", "remote"] as const) {
    it(`disagree about the void once, and settle who and why with it (${choice} side)`, async () => {
      const { machines } = start();
      const a = machines.machine("a");
      const b = machines.machine("b");
      a.use();
      const id = a.store.createIssue({ title: "Voided twice", status: "todo" }).id;
      await sync(a, b);
      voidIssue(a, id, "alice", "alice's reason");
      voidIssue(b, id, "bob", "bob's reason");
      await sync(a, b, a);

      // One question, not five; and until it is answered each device shows its own void, whole.
      expect([a, b].map((machine) => openFields(machine).filter((field) => /void/.test(field)))).toEqual([["voided_at"], ["voided_at"]]);
      expect(voidOf(a, id)).toMatchObject({ voided_by: "alice", void_reason: "alice's reason", void_prior: JSON.stringify({ ...PRIOR, by: "alice" }) });
      expect(voidOf(b, id)).toMatchObject({ voided_by: "bob", void_reason: "bob's reason", void_prior: JSON.stringify({ ...PRIOR, by: "bob" }) });
      // Neither says the other's void happened here.
      expect([a, b].map((machine) => eventsOf(machine, "issue_voided").map((event) => event.actor))).toEqual([["alice"], ["bob"]]);

      a.use();
      for (const conflict of listConflicts(a.db)) resolveConflict(a.db, { id: conflict.id, choice, actor: "vp" });
      await sync(a, b, a);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      const winner = choice === "local" ? "alice" : "bob";
      for (const machine of [a, b, fresh]) {
        expect(openFields(machine), machine.label).toEqual([]);
        expect(voidOf(machine, id), machine.label).toMatchObject({
          voided_by: winner,
          void_reason: `${winner}'s reason`,
          void_root: id,
          void_prior: JSON.stringify({ ...PRIOR, by: winner }),
        });
        expect(machine.db.prepare("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'conflict_companions:%'").get(), machine.label).toEqual({ n: 0 });
      }
      expectSame(a, b, fresh);
    }, 60_000);

    it(`disagree about a comment once, and settle who and why with it (${choice} side)`, async () => {
      const { machines } = start();
      const a = machines.machine("a");
      const b = machines.machine("b");
      a.use();
      const issue = a.store.createIssue({ title: "Commented" }).id;
      const comment = a.store.addComment(issue, "misleading", "agent").id;
      await sync(a, b);
      retractComment(a, issue, comment, "alice", "alice's reason");
      retractComment(b, issue, comment, "bob", "bob's reason");
      await sync(a, b, a);
      expect([a, b].map(openFields)).toEqual([["deleted_at"], ["deleted_at"]]);
      expect(commentOf(a, comment)).toMatchObject({ retracted_by: "alice", retraction_reason: "alice's reason" });
      expect(commentOf(b, comment)).toMatchObject({ retracted_by: "bob", retraction_reason: "bob's reason" });
      expect([a, b].map((machine) => eventsOf(machine, "comment_retracted").map((event) => event.actor))).toEqual([["alice"], ["bob"]]);

      a.use();
      for (const conflict of listConflicts(a.db)) resolveConflict(a.db, { id: conflict.id, choice, actor: "vp" });
      await sync(a, b, a);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      const winner = choice === "local" ? "alice" : "bob";
      for (const machine of [a, b, fresh]) expect(commentOf(machine, comment), machine.label).toMatchObject({ retracted_by: winner, retraction_reason: `${winner}'s reason` });
      expectSame(a, b, fresh);
    }, 60_000);
  }

  it("clears who and why when the decision is that it is not voided", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Voided twice", status: "todo" }).id;
    await sync(a, b);
    voidIssue(a, id, "alice", "alice's reason");
    voidIssue(b, id, "bob", "bob's reason");
    await sync(a, b, a);
    a.use();
    const contested = listConflicts(a.db).find((conflict) => conflict.field === "voided_at")!;
    resolveConflict(a.db, { id: contested.id, choice: "custom", value: null, actor: "vp" });
    await sync(a, b);
    for (const machine of [a, b]) expect(voidOf(machine, id), machine.label).toMatchObject({ voided_at: null, voided_by: null, void_reason: null, void_root: null, void_prior: null });
  }, 60_000);

  it("take a decision whole on a device that voided again before it heard of it", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Voided three times", status: "todo" }).id;
    await sync(a, b);
    voidIssue(a, id, "alice", "alice's reason");
    voidIssue(b, id, "bob", "bob's reason");
    await sync(a, b, a);
    // B's newer void is in the log before the decision and withholds the decision's own write,
    // so the decision has to bring all of it.
    voidIssue(b, id, "bob again", "a third reason");
    await sync(b);
    a.use();
    resolveConflict(a.db, { id: listConflicts(a.db).find((conflict) => conflict.field === "voided_at")!.id, choice: "local", actor: "vp" });
    await sync(a, b);
    const fresh = machines.machine("fresh");
    await sync(fresh);
    expect(voidOf(fresh, id)).toEqual(voidOf(a, id));
    expect(voidOf(b, id)).toEqual(voidOf(a, id));
    expect(voidOf(b, id)).toMatchObject({ voided_by: "alice", void_reason: "alice's reason" });
  }, 60_000);

  it("disagree about a scaffold's history on its own: each of its fields is a fact, not a companion", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Scaffolded", kind: "epic" }).id;
    await sync(a, b);
    scaffolded(a, id, 1, true);
    scaffolded(b, id, 2, false);
    await sync(a, b);
    expect(openFields(b).sort()).toEqual(["scaffold_generation", "scaffold_promoted"]);
  }, 60_000);
});

describe("retraction events", () => {
  it("are all re-emitted kinds", () => {
    expect([...RETRACTION_EVENT_KINDS].sort()).toEqual([
      "comment_retracted",
      "document_retracted",
      "document_reverted",
      "idea_unscaffolded",
      "issue_voided",
      "retraction_restored",
    ]);
    for (const kind of RETRACTION_EVENT_KINDS) expect(REEMITTED_EVENT_KINDS.has(kind), kind).toBe(true);
  });

  it("travel on the operation of what they name, and are written on the device that applies it, once, dated at the origin", async () => {
    const { server, machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    await sync(a, b);
    const made = retractEverything(a);
    restoreComment(a, made.kept, made.comment, "vp");
    await sync(a, b);
    await sync(a, b);

    const carried = server.ops.flatMap((op) => {
      const events = (op.payload as { originEvents?: Array<{ kind: string }> }).originEvents ?? [];
      return events.filter((event) => (RETRACTION_EVENT_KINDS as readonly string[]).includes(event.kind)).map((event) => [op.entity, op.entityId, event.kind]);
    });
    expect(carried).toEqual([
      ["issue", made.wrong, "issue_voided"],
      ["comment", made.comment, "comment_retracted"],
      ["documentRevision", `${made.kept}/rules/2`, "document_retracted"],
      ["comment", made.comment, "retraction_restored"],
    ]);

    for (const kind of ["issue_voided", "comment_retracted", "document_retracted", "retraction_restored"]) {
      const written = eventsOf(a, kind);
      expect(written, kind).toHaveLength(1);
      expect(eventsOf(b, kind), kind).toEqual(written.map((event) => ({ ...event, payload: { ...event.payload, deviceId: "device-a" } })));
    }
    // The head stopped being instructions, so a run on B hears that too.
    expect(eventsOf(b, "instructions_changed").at(-1)?.payload).toMatchObject({ key: "rules", revision: 2, instructions: false, was: true });
    // A snapshot carries no history, and the retraction reads the same without it.
    const fresh = machines.machine("fresh");
    await sync(fresh);
    expect(eventsOf(fresh, "comment_retracted")).toEqual([]);
    expectSame(a, b, fresh);
  }, 60_000);

  it("each go to their own comment or revision when one mutation retracts several things on one ticket", async () => {
    const { server, machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const issue = a.store.createIssue({ title: "Busy" }).id;
    const comments = ["one", "two"].map((body) => a.store.addComment(issue, body, "agent").id);
    a.store.putDocument(issue, "plan", "wrong", { author: "agent" });
    await sync(a, b);
    mutate(a, () => {
      for (const id of comments) retractComment(a, issue, id, "vp", "batch");
      retractDocument(a, issue, "plan", "vp", "batch");
      a.store.updateIssue(issue, { priority: "low" }, "vp");
    });
    await sync(a, b);
    const last = server.ops.slice(-4).map((op) => [op.entity, ((op.payload as { originEvents?: Array<{ kind: string; payload: Record<string, unknown> }> }).originEvents ?? []).map((event) => event.payload.commentId ?? event.payload.key)]);
    expect(last.sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)))).toEqual(
      [["comment", [comments[0]]], ["comment", [comments[1]]], ["documentRevision", ["plan"]], ["issue", []]].sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
    );
    expect(eventsOf(b, "comment_retracted").map((event) => event.payload.commentId)).toEqual(comments);
  }, 60_000);

  it("of a void or its restore say nothing where a conflict withheld the status they moved", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const claimed = a.store.createIssue({ title: "Voided here, moved there", status: "todo" }).id;
    const restored = a.store.createIssue({ title: "Restored here, moved there", status: "todo" }).id;
    voidIssue(a, restored, "vp", "mistake");
    await sync(a, b);

    voidIssue(a, claimed, "vp", "mistake");
    restoreIssue(a, restored, "vp");
    b.use();
    b.store.updateIssue(claimed, { status: "in_review" }, "bob");
    // The store refuses a write to a voided record; a build from before voids does not.
    mutate(b, (at) => {
      b.db.prepare("UPDATE issues SET status = 'in_review', status_version = status_version + 1, updated_at = ? WHERE id = ?").run(at, restored);
      insertEvent(b.db, { kind: "status_changed", issueId: restored, actor: "bob", payload: { from: "cancelled", to: "in_review" } });
    });
    await sync(a, b);

    expect(listConflicts(b.db).filter((conflict) => conflict.field === "status").map((conflict) => conflict.entityId).sort()).toEqual([claimed, restored].sort());
    // The mark itself was not contested, so it stands beside the status B holds.
    expect(voidOf(b, claimed)).toMatchObject({ status: "in_review", voided_by: "vp" });
    expect(eventsOf(b, "issue_voided").map((event) => event.issueId)).not.toContain(claimed);
    expect(eventsOf(b, "retraction_restored")).toEqual([]);
  }, 60_000);
});
