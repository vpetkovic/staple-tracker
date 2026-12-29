import { afterEach, beforeEach, expect, it } from "vitest";
import { join } from "node:path";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { reemitEvents } from "../src/core/cloud/reemit.js";
import { bindJournal, journalFor } from "../src/core/journal.js";
import { openWorkspace } from "../src/core/open.js";
import { localEvents, type EventRow } from "../src/core/plugins/local-origin.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

const repositoryId = "5eed0000-0000-4000-8000-0000000713e0";
let fleet: Fleet;
beforeEach(() => { fleet = new Fleet(new FakeSyncServer({ repositoryId }), repositoryId); });
afterEach(() => fleet.close());

async function sync(...machines: Machine[]) {
  for (const machine of machines) await machine.sync();
}
function rows(store: WorkspaceStore, after = 0) {
  return store.db.prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq").all(after) as unknown as EventRow[];
}
function names(store: WorkspaceStore, after = 0) {
  return rows(store, after).flatMap(row => localEvents(store, row).map(event => event.name));
}

it.each([false, true])("publishes every catalog event in local order (connected %s)", async connected => {
  const prepared = fleet.prepare("local");
  const machine = connected ? fleet.connect("local", prepared) : undefined;
  await machine?.sync();
  const store = machine?.store ?? openWorkspace(join(prepared.dir, ".staple", "staple.db")).store;
  if (!connected) bindJournal(store.db, null);
  try {
    const start = rows(store).at(-1)?.seq;
    const x = store.createIssue({ title: "Dependency" });
    store.createIssue({ title: "Dependent", blockedBy: [x.id], assignee: "owner" });
    store.checkoutIssue(x.id, "owner");
    store.releaseIssue(x.id, "owner");
    store.addComment(x.id, "Private");
    store.putDocument(x.id, "notes", "Details");
    store.updateIssue(x.id, { status: "done" });
    expect(rows(store, start).filter(row => !row.kind.startsWith("attempt_")).every(row => row.origin_device === (machine?.deviceId ?? null) && row.origin_seq === null)).toBe(true);
    expect(names(store, start)).toEqual(["task.created", "task.created", "task.claimed", "task.released",
      "comment.added", "document.updated", "task.statusChanged", "task.completed", "task.blockersResolved"]);
    const head = rows(store).at(-1)!.seq;
    for (const actor of ["plugin:demo.tools", "plugin:demo.other"]) store.addComment(x.id, "Loop", actor);
    store.setSetting("labs.retraction", true, "owner", { via: "settings" });
    const hidden = store.createIssue({ title: "Hidden" });
    store.voids().void(hidden.id, { reason: "Duplicate" }, "owner", { person: { via: "test" } });
    expect(names(store, head)).toEqual([]);
  } finally { if (!machine) store.db.close(); }
});

it("rejects re-emitted changes both with and without an origin sequence", async () => {
  const a = fleet.machine("a"), b = fleet.machine("b");
  await sync(a, b);
  a.use();
  const x = a.store.createIssue({ title: "Origin" });
  await sync(a, b);
  const birth = rows(b.store).find(row => row.issue_id === x.id && row.kind === "issue_created")!;
  expect(birth.origin_seq).toBeGreaterThan(0);
  expect(localEvents(b.store, birth)).toEqual([]);
  expect(localEvents(b.store, birth, a.deviceId)).toEqual([]);
  const op = { opId: "old-operation", seq: 444, epoch: 1, protocol: 1, schema: 1, entity: "issue", entityId: x.id,
    verb: "update", baseVersion: 1, deviceId: a.deviceId, actor: "alice", clientSeq: 444, createdAt: x.createdAt, serverTs: 444,
    payload: { originEvents: [{ kind: "status_changed", actor: "alice", at: x.createdAt, payload: { from: "todo", to: "done" } }] } };
  journalFor(b.db).applyRemote(op, () => reemitEvents(b.db, op, { status: "todo", exists: true }, b.deviceId));
  const old = rows(b.store).at(-1)!;
  expect(old).toMatchObject({ kind: "status_changed", origin_device: a.deviceId, origin_seq: null });
  expect(localEvents(b.store, old)).toEqual([]);
});

it("excludes apply's parent loop repair and synced instructions change", async () => {
  const a = fleet.machine("a"), b = fleet.machine("b");
  await sync(a, b);
  a.use();
  const x = a.store.createIssue({ title: "X", kind: "epic" });
  const y = a.store.createIssue({ title: "Y", kind: "epic" });
  await sync(a, b);
  a.use();
  a.store.updateIssue(x.id, { parent: y.id }, "alice");
  a.store.putDocument(x.id, "rules", "Read", { instructions: true });
  b.use();
  b.store.updateIssue(y.id, { parent: x.id }, "bob");
  const head = rows(b.store).at(-1)!.seq;
  await sync(a, b, a, b);
  expect(rows(b.store, head).map(row => row.kind)).toEqual(expect.arrayContaining(["parent_loop_broken", "instructions_changed"]));
  expect(names(b.store, head)).toEqual([]);
});

it("rejects null-origin rewinds on both connected devices", async () => {
  const a = fleet.machine("a"), b = fleet.machine("b");
  await sync(a, b);
  a.use();
  const x = a.store.createIssue({ title: "Dependent" });
  const y = a.store.createIssue({ title: "First" });
  await sync(a, b);
  a.use();
  const options = { fetchImpl: fleet.server.fetch };
  await setBackupConsent(a.home, repositoryId, true, options);
  const backup = await createBackup(a.home, repositoryId, null, options);
  a.store.setBlockedBy(x.id, [y.id], "owner");
  await sync(a, b);
  a.use();
  await restoreFromBackup(a.db, a.home, repositoryId, backup.backupId, options);
  await sync(a, b, a, b);
  for (const machine of [a, b]) {
    const row = rows(machine.store).find(row => row.dedup_key?.startsWith("blockers_rewound:"))!;
    expect(row).toMatchObject({ kind: "blockers_changed", origin_device: null });
    expect(localEvents(machine.store, row)).toEqual([]);
  }
});

it("marks a local status resolution and excludes its remote copy", async () => {
  const a = fleet.machine("a"), b = fleet.machine("b");
  await sync(a, b);
  a.use();
  const x = a.store.createIssue({ title: "Disputed" });
  a.store.checkoutIssue(x.id, "alice");
  await sync(a, b);
  a.use();
  a.store.updateIssue(x.id, { status: "in_review" }, "alice");
  b.use();
  b.store.updateIssue(x.id, { status: "done" }, "bob");
  await sync(a, b, a);
  a.use();
  const record = listConflicts(a.db).find(c => c.entity === "issue" && c.field === "status")!;
  resolveConflict(a.db, { id: record.id, choice: "remote", actor: "owner" });
  await sync(a, b);
  for (const machine of [a, b]) {
    const decision = rows(machine.store).find(row => row.kind === "status_changed" && JSON.parse(row.payload).resolvesConflict)!;
    expect(localEvents(machine.store, decision).map(e => [e.name, e.resolvesConflict]))
      .toEqual(machine === a ? [["task.statusChanged", true], ["task.completed", true]] : []);
  }
});

it("keeps seeded planning horizons and captured ideas out of replay", () => {
  const prepared = fleet.prepare("planning");
  const { store } = openWorkspace(join(prepared.dir, ".staple", "staple.db"));
  try {
    bindJournal(store.db, null);
    store.plan().capture({ title: "Proposed" }, "owner", { person: { via: "plan_view" } });
    expect(rows(store).filter(row => row.kind === "issue_created").length).toBeGreaterThanOrEqual(2);
    expect(names(store)).toEqual([]);
  } finally { store.db.close(); }
});
