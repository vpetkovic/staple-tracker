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

/** The same person voids it again: a new time and reason, and nothing else about it moves. */
function voidAgain(machine: Machine, id: string, reason: string): void {
  mutate(machine, (at) => machine.db.prepare("UPDATE issues SET voided_at = ?, void_reason = ?, updated_at = ? WHERE id = ?").run(at, reason, at, id));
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

function retractComment(machine: Machine, issueId: string, commentId: string, by: string, reason: string | null): void {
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

/** A revision that takes a document back to an earlier text, or gives it back after a retraction. */
function rewriteDocument(machine: Machine, kind: "document_reverted" | "retraction_restored", issueId: string, key: string, body: string, by: string): void {
  mutate(machine, () => {
    const { revision } = machine.store.putDocument(issueId, key, body, { author: by, instructions: false });
    insertEvent(machine.db, { kind, issueId, actor: by, payload: { key, revision } });
  });
}

function scaffolded(machine: Machine, id: string, generation: number | null, promoted: boolean | null): void {
  mutate(machine, (at) => {
    machine.db.prepare("UPDATE issues SET scaffold_generation = ?, scaffold_promoted = ?, updated_at = ? WHERE id = ?").run(generation, promoted === null ? null : Number(promoted), at, id);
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

/** Every event of a kind about a document, as the revision it names. */
const revisionsNamed = (machine: Machine, kind: string) => eventsOf(machine, kind).map((event) => event.payload.revision);
const openFields = (machine: Machine) => listConflicts(machine.db).map((conflict) => conflict.field);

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
      // How often a scaffold was undone is not taken back: it only goes up.
      scaffolded(a, made.kept, 2, null);
      await sync(a, b, fresh);
      const later = machines.machine("later");
      await sync(later);
      for (const machine of [a, b, fresh, later]) {
        expect(voidOf(machine, made.wrong), machine.label).toEqual({ status: "todo", voided_at: null, voided_by: null, void_reason: null, void_root: null, void_prior: null });
        expect(commentOf(machine, made.comment), machine.label).toEqual({ deleted_at: null, retracted_by: null, retraction_reason: null });
        expect(machine.db.prepare("SELECT scaffold_generation, scaffold_promoted FROM issues WHERE id = ?").get(made.kept), machine.label).toEqual({
          scaffold_generation: 2,
          scaffold_promoted: null,
        });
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
    // Revision 2 is Alice's live text. The event names the retraction where it is, once, and says who made it.
    for (const machine of [a, b]) {
      expect(eventsOf(machine, "document_retracted").map((event) => [event.actor, event.payload.key, event.payload.revision]), machine.label).toEqual([["bob", "plan", 3]]);
    }
    expectSame(a, b, fresh);
  }, 60_000);

  for (const restoredToo of [false, true]) {
    it(`names the retraction where the log put it on a device that learns that from a snapshot${restoredToo ? ", and what restored it" : ""}`, async () => {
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
      if (restoredToo) rewriteDocument(b, "retraction_restored", id, "plan", "one", "bob");
      await sync(a);
      // B's push lands and its pull does not. By its next sync the repository was put back from a
      // backup that has both, so what B learns of Alice's revision it learns from a snapshot.
      b.use();
      await b
        .sync({ fetchImpl: (input, init) => (init?.method !== "POST" && /\/ops\b/.test(String(input)) ? Promise.reject(new TypeError("fetch failed")) : server.fetch(input, init)) })
        .catch(() => undefined);
      expect(server.ops.at(-1)).toMatchObject({ entityId: `${id}/plan/${restoredToo ? 3 : 2}`, deviceId: "device-b" });
      const named = (machine: Machine) => ["document_retracted", "retraction_restored"].map((kind) => revisionsNamed(machine, kind));
      expect(named(b)).toEqual([[2], restoredToo ? [3] : []]);
      await sync(a);
      await setBackupConsent(a.home, REPO, true, { fetchImpl: server.fetch });
      const backup = await createBackup(a.home, REPO, null, { fetchImpl: server.fetch });
      await restoreFromBackup(a.db, a.home, REPO, backup.backupId, { fetchImpl: server.fetch });
      await sync(a, b, a);
      for (const machine of [a, b]) expect(named(machine), machine.label).toEqual([[3], restoredToo ? [4] : []]);
      expectSame(a, b);
    }, 60_000);
  }

  for (const first of ["the empty text", "the retraction"] as const) {
    it(`says a document was retracted only where it is, when one author's empty text and retraction are one revision (${first} first)`, async () => {
      const { machines } = start();
      const a = machines.machine("a");
      const b = machines.machine("b");
      a.use();
      const id = a.store.createIssue({ title: "Emptied and retracted" }).id;
      a.store.putDocument(id, "plan", "one", { author: "agent" });
      await sync(a, b);
      a.use();
      a.store.putDocument(id, "plan", "", { author: "vp" });
      retractDocument(b, id, "plan", "vp", "wrong");
      await sync(...(first === "the empty text" ? [a, b, a] : [b, a, b]));
      const fresh = machines.machine("fresh");
      await sync(fresh);
      const retracted = first === "the retraction" ? 1 : 0;
      for (const machine of [a, b, fresh]) {
        expect(flagsOf(machine, id, "plan"), machine.label).toMatchObject([{ revision: 1 }, { revision: 2, body: "", retracted }]);
      }
      expect(revisionsNamed(a, "document_retracted")).toEqual(retracted ? [2] : []);
    }, 60_000);
  }

  for (const [here, there] of [[0, 1], [1, 0]] as const) {
    it(`takes the log's word on the flag when it reads the same revision again (${here} here, ${there} in the log)`, async () => {
      const { machines } = start();
      const a = machines.machine("a");
      const b = machines.machine("b");
      a.use();
      const id = a.store.createIssue({ title: "Read twice" }).id;
      a.store.putDocument(id, "plan", "one", { author: "agent" });
      if (there) retractDocument(a, id, "plan", "vp", "wrong");
      else a.store.putDocument(id, "plan", "", { author: "vp" });
      await sync(a, b);
      // As a build that mishandled the flag left it, and the one-time re-read an upgrade makes.
      b.db.prepare("UPDATE document_revisions SET retracted = ? WHERE issue_id = ? AND revision = 2").run(here, id);
      b.db.prepare("DELETE FROM meta WHERE key = 'sync_applier_version'").run();
      await sync(b);
      expect(flagsOf(b, id, "plan")).toMatchObject([{ revision: 1, retracted: 0 }, { revision: 2, retracted: there }]);
      expectSame(a, b);
    }, 60_000);
  }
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
    // One the backup already counts once: it goes back to that, though a count otherwise only goes up.
    const undone = a.store.createIssue({ title: "Undone before the backup, and after" }).id;
    scaffolded(a, undone, 1, null);
    const b = machines.machine("b");
    await sync(a, b);
    a.use();
    await setBackupConsent(a.home, REPO, true, { fetchImpl: server.fetch });
    const backup = await createBackup(a.home, REPO, null, { fetchImpl: server.fetch });

    voidIssue(a, pushed, "vp", "mistake");
    scaffolded(a, pushed, 1, false);
    scaffolded(a, undone, 2, null);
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
      expect(machine.db.prepare("SELECT scaffold_generation AS n FROM issues WHERE id = ?").get(undone), machine.label).toEqual({ n: 1 });
      expect(commentOf(machine, retracted), machine.label).toEqual({ deleted_at: null, retracted_by: null, retraction_reason: null });
      expect(flagsOf(machine, pushed, "plan"), machine.label).toEqual([{ revision: 1, body: "the plan", instructions: 0, retracted: 0 }]);
      expect(voidOf(machine, unsent), machine.label).toMatchObject({ voided_by: "bob", void_reason: "not sent yet", void_root: unsent });
      expect(commentOf(machine, held), machine.label).toMatchObject({ retracted_by: "bob", retraction_reason: "not sent yet" });
    }
    expectSame(a, b, fresh);
  }, 60_000);

  it("keeps a void whole that was voided again by the same person and not sent", async () => {
    const { server, machines } = start();
    const a = machines.machine("a");
    a.use();
    const id = a.store.createIssue({ title: "Voided twice", status: "todo" }).id;
    const b = machines.machine("b");
    await sync(a, b);
    a.use();
    await setBackupConsent(a.home, REPO, true, { fetchImpl: server.fetch });
    const backup = await createBackup(a.home, REPO, null, { fetchImpl: server.fetch });
    voidIssue(b, id, "vp", "first reason");
    await sync(b, a);
    voidIssue(b, id, "vp", "better reason");
    a.use();
    await restoreFromBackup(a.db, a.home, REPO, backup.backupId, { fetchImpl: server.fetch });
    await sync(a);

    // B reads the restored epoch and loses the network before it can send what it still owes.
    const whole = { voided_by: "vp", void_reason: "better reason", void_root: id, void_prior: JSON.stringify({ ...PRIOR, by: "vp" }) };
    let refused = 0;
    const offline: typeof fetch = (input, init) => {
      const { epoch } = b.db.prepare("SELECT epoch FROM sync_state").get() as { epoch: number };
      if (epoch === 2 && init?.method === "POST" && String(input).endsWith("/ops")) {
        refused += 1;
        return Promise.reject(new TypeError("fetch failed"));
      }
      return server.fetch(input, init);
    };
    b.use();
    await b.sync({ fetchImpl: offline }).catch(() => undefined);
    expect(refused).toBeGreaterThan(0);
    expect(b.db.prepare("SELECT epoch FROM sync_state").get()).toEqual(a.db.prepare("SELECT epoch FROM sync_state").get());
    expect(voidOf(b, id)).toMatchObject(whole);

    await sync(b, a);
    const fresh = machines.machine("fresh");
    await sync(fresh);
    for (const machine of [a, b, fresh]) expect(voidOf(machine, id), machine.label).toMatchObject(whole);
    expectSame(a, b, fresh);
  }, 60_000);
});

describe("two devices that retract one thing offline", () => {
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

      // One question, whatever else the void wrote; and until it is answered each device shows its own, whole.
      expect([a, b].map(openFields)).toEqual([["voided_at"], ["voided_at"]]);
      expect(voidOf(a, id)).toMatchObject({ voided_by: "alice", void_reason: "alice's reason", void_prior: JSON.stringify({ ...PRIOR, by: "alice" }) });
      expect(voidOf(b, id)).toMatchObject({ voided_by: "bob", void_reason: "bob's reason", void_prior: JSON.stringify({ ...PRIOR, by: "bob" }) });
      // Neither says the other's void happened here.
      expect([a, b].map((machine) => eventsOf(machine, "issue_voided").map((event) => event.actor))).toEqual([["alice"], ["bob"]]);

      const cancelled = (machine: Machine) => machine.db.prepare("SELECT voided_at, cancelled_at FROM issues WHERE id = ?").get(id) as Record<string, unknown>;
      const chosen = cancelled(choice === "local" ? a : b);
      a.use();
      for (const conflict of listConflicts(a.db)) resolveConflict(a.db, { id: conflict.id, choice, actor: "vp" });
      await sync(a, b, a);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      const winner = choice === "local" ? "alice" : "bob";
      // The void that was chosen is one this device can now say happened.
      expect(eventsOf(choice === "local" ? b : a, "issue_voided").map((event) => event.actor)).toContain(winner);
      expect(eventsOf(choice === "local" ? a : b, "issue_voided").map((event) => event.actor)).toEqual([winner]);
      for (const machine of [a, b, fresh]) {
        // Voided and cancelled by the same person: never one's void with the other's time.
        expect(cancelled(machine), machine.label).toEqual(chosen);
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

  for (const second of ["bob", "bob again"]) {
    it(`take a decision whole on a device that voided again before it heard of it (${second})`, async () => {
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
      voidIssue(b, id, second, "a third reason");
      await sync(b);
      a.use();
      resolveConflict(a.db, { id: listConflicts(a.db).find((conflict) => conflict.field === "voided_at")!.id, choice: "local", actor: "vp" });
      await sync(a, b);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      for (const machine of [a, b, fresh]) {
        expect(voidOf(machine, id), machine.label).toMatchObject({ voided_by: "alice", void_reason: "alice's reason", void_prior: JSON.stringify({ ...PRIOR, by: "alice" }) });
      }
      expect(voidOf(b, id)).toEqual(voidOf(a, id));
      expect(voidOf(fresh, id)).toEqual(voidOf(a, id));

      // And B's own second void, chosen instead, is whole on the device that only ever heard of it.
      a.use();
      const again = listConflicts(a.db).find((conflict) => conflict.field === "voided_at");
      expect(again).toBeDefined();
      resolveConflict(a.db, { id: again!.id, choice: "remote", actor: "vp" });
      await sync(a, b, fresh);
      for (const machine of [a, b, fresh]) {
        expect(voidOf(machine, id), machine.label).toMatchObject({ voided_by: second, void_reason: "a third reason", void_root: id, void_prior: JSON.stringify({ ...PRIOR, by: second }) });
      }
    }, 60_000);
  }

  it("keep what a restore needs when the side chosen voided again without changing it", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Voided, and voided again", status: "todo" }).id;
    voidIssue(a, id, "vp", "first reason");
    await sync(a, b);
    voidIssue(a, id, "vp", "better reason");
    voidIssue(b, id, "bob", "bob's reason");
    await sync(a, b, a);
    expect([a, b].map(openFields)).toEqual([["voided_at"], ["voided_at"]]);
    // Decided on B, whose record holds A's void as the operation carried it.
    b.use();
    resolveConflict(b.db, { id: listConflicts(b.db)[0]!.id, choice: "remote", actor: "vp" });
    await sync(b, a);
    const fresh = machines.machine("fresh");
    await sync(fresh);
    for (const machine of [a, b, fresh]) {
      expect(voidOf(machine, id), machine.label).toMatchObject({ voided_by: "vp", void_reason: "better reason", void_root: id, void_prior: JSON.stringify({ ...PRIOR, by: "vp" }) });
    }
    expectSame(a, b, fresh);
  }, 60_000);

  it("leave no reason behind when a retraction made without one is restored over another's", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const issue = a.store.createIssue({ title: "Commented" }).id;
    const comment = a.store.addComment(issue, "misleading", "agent").id;
    await sync(a, b);
    retractComment(a, issue, comment, "alice", "alice's reason");
    retractComment(b, issue, comment, "bob", null);
    await sync(a, b);
    restoreComment(b, issue, comment, "bob");
    await sync(b, a);
    // B restored knowing of A's retraction, so it lands; B's own reason never changed, and says so.
    expect(commentOf(a, comment)).toEqual({ deleted_at: null, retracted_by: null, retraction_reason: null });
    const fresh = machines.machine("fresh");
    await sync(fresh);
    expectSame(a, b, fresh);
  }, 60_000);

  it("hold a void with the time it cancelled the ticket at, however often that person voided it", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Voided, and voided again", status: "todo" }).id;
    await sync(a, b);
    voidIssue(a, id, "alice", "alice's reason");
    voidIssue(b, id, "bob", "bob's reason");
    voidAgain(b, id, "bob's better reason");
    await sync(a, b, a);
    // A withheld the first of B's voids, not the second, which B wrote after it. So the second
    // brings the time B's void cancelled the ticket at, though it did not change that.
    const fresh = machines.machine("fresh");
    await sync(fresh);
    const times = (machine: Machine) => machine.db.prepare("SELECT voided_at, void_reason, cancelled_at FROM issues WHERE id = ?").get(id);
    expect(times(b)).toMatchObject({ void_reason: "bob's better reason" });
    for (const machine of [a, fresh]) expect(times(machine), machine.label).toEqual(times(b));
  }, 60_000);

  it("leave no question open about a cancellation the decision settled", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Voided there, cancelled then voided here", status: "todo" }).id;
    await sync(a, b);
    voidIssue(a, id, "alice", "alice's reason");
    mutate(b, () => b.store.updateIssue(id, { status: "cancelled" }, "bob"));
    mutate(b, (at) => b.db.prepare("UPDATE issues SET voided_at = ?, voided_by = 'bob', void_root = id WHERE id = ?").run(at, id));
    await sync(a, b, a);
    // A met B's cancellation before it met B's void, so there it was a question of its own.
    expect(openFields(a)).toEqual(["cancelled_at"]);
    expect(openFields(b)).toEqual(["voided_at"]);
    b.use();
    resolveConflict(b.db, { id: listConflicts(b.db)[0]!.id, choice: "local", actor: "bob" });
    await sync(b, a);
    expect([a, b].map(openFields)).toEqual([[], []]);
    expectSame(a, b);
  }, 60_000);

  it("leave none open on the device that decides, either", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Cancelled there, voided twice here", status: "todo" }).id;
    await sync(a, b);
    voidIssue(a, id, "alice", "alice's reason");
    mutate(b, () => b.store.updateIssue(id, { status: "cancelled" }, "bob"));
    await sync(b, a);
    mutate(b, (at) => b.db.prepare("UPDATE issues SET voided_at = ?, voided_by = 'bob', void_root = id WHERE id = ?").run(at, id));
    voidAgain(a, id, "alice's better reason");
    await sync(b, a);
    expect(openFields(a).sort()).toEqual(["cancelled_at", "voided_at"]);
    a.use();
    resolveConflict(a.db, { id: listConflicts(a.db).find((conflict) => conflict.field === "voided_at")!.id, choice: "local", actor: "vp" });
    expect(openFields(a)).toEqual([]);
    await sync(a, b);
    expect([a, b].map(openFields)).toEqual([[], []]);
    expectSame(a, b);
  }, 60_000);

  it("ask about a cancellation on its own when the void is not what is contested", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Cancelled long before", status: "todo" }).id;
    a.store.updateIssue(id, { status: "cancelled" }, "vp");
    await sync(a, b);
    // The void changes neither the status nor when it was cancelled, so a reopening is no quarrel with it.
    mutate(a, (at) => a.db.prepare("UPDATE issues SET voided_at = ?, voided_by = 'vp', void_root = id WHERE id = ?").run(at, id));
    mutate(b, (at) => b.db.prepare("UPDATE issues SET status = 'todo', status_version = status_version + 1, cancelled_at = NULL, updated_at = ? WHERE id = ?").run(at, id));
    await sync(a, b, a);
    expect([a, b].map(openFields)).toEqual([[], []]);
    expectSame(a, b);
  }, 60_000);

  it("disagree about who promoted an epic on its own, and never about how often its scaffold was undone", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Scaffolded", kind: "epic" }).id;
    await sync(a, b);
    scaffolded(a, id, 1, true);
    scaffolded(b, id, 2, false);
    await sync(a, b);
    expect(openFields(b)).toEqual(["scaffold_promoted"]);
    await sync(a);
    for (const machine of [a, b]) expect(machine.db.prepare("SELECT scaffold_generation AS n FROM issues WHERE id = ?").get(id), machine.label).toEqual({ n: 2 });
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

    // Decided for the void and against the restore: the one that happened after all is written, as it was.
    const decide = (id: string, choice: "local" | "remote") => {
      a.use();
      const conflict = listConflicts(a.db).find((entry) => entry.entityId === id && entry.field === "status")!;
      resolveConflict(a.db, { id: conflict.id, choice, actor: "vp" });
    };
    await sync(a);
    decide(claimed, "local");
    decide(restored, "remote");
    await sync(a, b);
    await sync(a, b);
    const voided = (machine: Machine) => eventsOf(machine, "issue_voided").filter((event) => event.issueId === claimed);
    expect(voided(a)).toHaveLength(1);
    expect(voided(b)).toEqual(voided(a).map((event) => ({ ...event, payload: { ...event.payload, deviceId: "device-a" } })));
    expect(eventsOf(b, "retraction_restored")).toEqual([]);
  }, 60_000);

  it("of a void are written on the device that decides for it", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Voided there, moved here", status: "todo" }).id;
    await sync(a, b);
    voidIssue(a, id, "vp", "mistake");
    b.use();
    b.store.updateIssue(id, { status: "in_review" }, "bob");
    await sync(a, b);
    expect(eventsOf(b, "issue_voided")).toEqual([]);
    b.use();
    resolveConflict(b.db, { id: listConflicts(b.db).find((entry) => entry.field === "status")!.id, choice: "remote", actor: "bob" });
    expect(eventsOf(b, "issue_voided")).toMatchObject([{ issueId: id, actor: "vp", payload: { reason: "mistake", deviceId: "device-a" } }]);
    expect(b.db.prepare("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'withheld_event:%'").get()).toEqual({ n: 0 });
    // Told once: the decision going round does not carry it back.
    await sync(b, a, b);
    expect([a, b].map((machine) => eventsOf(machine, "issue_voided").length)).toEqual([1, 1]);
  }, 60_000);

  it("of a revert, a restored document and an undone scaffold travel too", async () => {
    const { machines } = start();
    const a = machines.machine("a");
    const b = machines.machine("b");
    a.use();
    const id = a.store.createIssue({ title: "Undone", kind: "epic" }).id;
    a.store.putDocument(id, "plan", "good", { author: "vp" });
    a.store.putDocument(id, "plan", "bad", { author: "agent" });
    await sync(a, b);
    rewriteDocument(a, "document_reverted", id, "plan", "good", "vp");
    retractDocument(a, id, "plan", "vp", "wrong after all");
    rewriteDocument(a, "retraction_restored", id, "plan", "good", "vp");
    mutate(a, (at) => {
      a.db.prepare("UPDATE issues SET scaffold_generation = 1, updated_at = ? WHERE id = ?").run(at, id);
      insertEvent(a.db, { kind: "idea_unscaffolded", issueId: id, actor: "vp", payload: { generation: 1 } });
    });
    await sync(a, b);
    expect(["document_reverted", "document_retracted", "retraction_restored"].map((kind) => revisionsNamed(b, kind))).toEqual([[3], [4], [5]]);
    expect(eventsOf(b, "idea_unscaffolded")).toEqual(eventsOf(a, "idea_unscaffolded").map((event) => ({ ...event, payload: { ...event.payload, deviceId: "device-a" } })));
    expect(eventsOf(b, "idea_unscaffolded")).toHaveLength(1);
  }, 60_000);
});
