import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { countQuarantined } from "../src/core/cloud/quarantine.js";
import { countOpenConflicts } from "../src/core/cloud/conflicts.js";
import { localInventory, workspaceHoldings } from "../src/core/cloud/seed.js";
import { recordReview } from "../src/core/flow-evidence-store.js";
import { flowReviewRecords } from "../src/core/flow-evidence.js";
import { journalFor } from "../src/core/journal.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { openWorkspace } from "../src/core/open.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { OlderBuildDevice } from "./fixtures/older-build.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

const repo = "5eed0000-0000-4000-8000-000000000034";
const at = "2026-10-02T12:00:00.000Z";
const remote = { repositoryId: randomUUID(), issueId: randomUUID(), identifier: "LIB-7" };
const added = { addedBy: "sam", addedAt: at };
const created = { createdBy: "lee", createdAt: at };
const milestone = {
  refs: [{ ...remote, ...added, streamKey: "lib", rank: 4, note: "Review" }],
  streams: [{ key: "lib", name: "Library", kind: "workspace", repositoryId: remote.repositoryId, epicIssueId: null, epicIdentifier: null, rank: 2 }],
  checkpointLinks: [{ ...remote, ...added, criterionId: randomUUID(), position: 1, criterionText: "Integrated" }],
};
const foreign = { ...remote, ...created, id: randomUUID(), type: "may-affect", scope: ["lib/**"] };
const source = { kind: "manual", revision: 1 };
let fleet: Fleet;
afterEach(() => fleet.close());

function setup() {
  const server = new FakeSyncServer({ repositoryId: repo });
  fleet = new Fleet(server, repo);
  return { server, writer: new OlderBuildDevice(server, repo, "device-writer", 34) };
}

function release(store: WorkspaceStore) {
  const result = store.milestones().create({ title: "Release", targetDate: "2027-01-01" }, "sam");
  if (result.preview) throw new Error("Expected a persisted milestone");
  return result.milestone.id;
}

function addOfflineRows(store: WorkspaceStore, id: string, goal: string) {
  store.db.prepare("INSERT INTO foreign_relations (id,local_issue_id,other_repository_id,other_issue_id,other_identifier,type,scope,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(foreign.id, id, remote.repositoryId, remote.issueId, remote.identifier, foreign.type, JSON.stringify(foreign.scope), created.createdBy, at);
  store.db.prepare("INSERT INTO milestone_refs (milestone_id,repository_id,issue_id,identifier,rank,added_by,added_at) VALUES (?,?,?,?,?,?,?)")
    .run(goal, remote.repositoryId, remote.issueId, remote.identifier, 1, added.addedBy, at);
}

function inventory(machine: Machine, entity: string, id: string) {
  return localInventory(machine.db, at).find((row) => row.entity === entity && row.entityId === id)?.payload;
}

it("preserves coordination fields through legacy replacements, claim settlement and fresh hydration", async () => {
  const { server, writer } = setup();
  const a = fleet.machine("a");
  const consumer = a.store.createIssue({ title: "Consumer" }).id;
  const producer = a.store.createIssue({ title: "Producer" }).id;
  const blocker = a.store.createIssue({ title: "Blocker" }).id;
  const goal = release(a.store);
  await a.sync();
  const local = { issueId: producer, type: "contract", ...created };
  await writer.push([
    { entity: "milestone", entityId: goal, verb: "update", payload: milestone },
    { entity: "issue", entityId: producer, verb: "update", payload: { source } },
    { entity: "relation", entityId: consumer, verb: "update", payload: { typed: [local, foreign] } },
  ]);
  await a.sync();
  const legacy = new OlderBuildDevice(server, repo, "device-legacy", 33);
  await legacy.push([
    { entity: "milestone", entityId: goal, verb: "replace", payload: { members: [blocker] } },
    { entity: "relation", entityId: consumer, verb: "update", payload: { blockedBy: [blocker] } },
    { entity: "issue", entityId: producer, verb: "update", payload: { description: "revised" } },
  ]);
  await a.sync();
  await a.sync();
  const b = fleet.machine("fresh");
  await b.sync();
  for (const device of [a, b]) {
    expect(inventory(device, "milestone", goal)).toMatchObject({ ...milestone, members: [blocker] });
    expect(inventory(device, "relation", consumer)).toMatchObject({ blockedBy: [blocker], typed: [local, foreign] });
    expect(inventory(device, "issue", producer)).toMatchObject({ source, description: "revised" });
    expect(inventory(device, "issue", consumer)).not.toHaveProperty("source");
  }
  // This clear follows the observed edits. The fixture otherwise sends every update at version zero.
  const baseVersion = server.ops.filter((op) => op.entity === "milestone" && op.entityId === goal).length;
  const relationVersion = server.ops.filter((op) => op.entity === "relation" && op.entityId === consumer).length;
  await writer.push([
    { entity: "milestone", entityId: goal, verb: "update", baseVersion, payload: { refs: [] } },
    { entity: "relation", entityId: consumer, verb: "update", baseVersion: relationVersion, payload: { typed: [] } },
  ]);
  await a.sync();
  expect(inventory(a, "milestone", goal)).not.toHaveProperty("refs");
  expect(countOpenConflicts(a.db)).toBe(0);
  expect(inventory(a, "milestone", goal)).toMatchObject({ streams: milestone.streams });
  expect(inventory(a, "relation", consumer)).toMatchObject({ blockedBy: [blocker] });
  expect(inventory(a, "relation", consumer)).not.toHaveProperty("typed");
});

it("seeds a typed-only relation and a reference without home membership", async () => {
  setup();
  const clone = fleet.prepare("offline");
  const { store } = openWorkspace(clone.dir + "/.staple/staple.db");
  const id = store.createIssue({ title: "Offline" }).id;
  const goal = release(store);
  addOfflineRows(store, id, goal);
  store.db.close();
  await fleet.connect("offline", clone).sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  expect(inventory(fresh, "relation", id)).toMatchObject({ typed: [foreign] });
  expect(inventory(fresh, "milestone", goal)).toMatchObject({ refs: [remote], members: [] });
});

it("defers a missing local producer without removing a foreign edge, then retries", async () => {
  const { writer } = setup();
  const a = fleet.machine("a");
  const id = a.store.createIssue({ title: "Consumer" }).id;
  await a.sync();
  const local = { issueId: randomUUID(), ...created, type: "contract" };
  await writer.push([{ entity: "relation", entityId: id, verb: "update", payload: { typed: [foreign] } }]);
  await a.sync();
  await writer.push([{ entity: "relation", entityId: id, verb: "update", baseVersion: 1, payload: { typed: [local] } }]);
  await a.sync();
  expect(countQuarantined(a.db)).toBe(1);
  expect(inventory(a, "relation", id)).toMatchObject({ typed: [foreign] });
  await writer.push([{ entity: "issue", entityId: local.issueId, verb: "create", payload: {
    identifier: "LIB-8", title: "Later", normalizedTitle: "later", status: "backlog", kind: "task", priority: "medium", createdAt: at, updatedAt: at,
  } }]);
  await a.sync();
  expect(countQuarantined(a.db)).toBe(0);
  expect(inventory(a, "relation", id)).toMatchObject({ typed: [local] });
});

it("restores the backed-up typed set and checkpoint links after later removals", async () => {
  const { writer, server } = setup();
  const a = fleet.machine("a");
  const id = a.store.createIssue({ title: "Consumer" }).id;
  const goal = release(a.store);
  await a.sync();
  await writer.push([
    { entity: "relation", entityId: id, verb: "update", payload: { typed: [foreign] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: milestone },
  ]);
  await a.sync();
  await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
  const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
  await writer.push([
    { entity: "relation", entityId: id, verb: "update", baseVersion: 1, payload: { typed: [] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: { checkpointLinks: [] } },
  ]);
  await a.sync();
  expect(inventory(a, "relation", id)).toBeUndefined();
  expect(inventory(a, "milestone", goal)).not.toHaveProperty("checkpointLinks");
  await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
  await a.sync();
  expect(inventory(a, "relation", id)).toMatchObject({ typed: [foreign] });
  expect(inventory(a, "milestone", goal)).toMatchObject(milestone);
});

it("rewinds later additions on existing entities to the same state as a fresh device", async () => {
  const { writer, server } = setup();
  const a = fleet.machine("a");
  const consumer = a.store.createIssue({ title: "Consumer" }).id;
  const blocker = a.store.createIssue({ title: "Original blocker" }).id;
  a.store.setBlockedBy(consumer, [blocker], "sam");
  const goal = release(a.store);
  await a.sync();
  await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
  const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
  await writer.push([
    { entity: "relation", entityId: consumer, verb: "update", payload: { typed: [foreign] } },
    { entity: "issue", entityId: blocker, verb: "update", payload: { source } },
    { entity: "milestone", entityId: goal, verb: "update", payload: milestone },
  ]);
  await a.sync();
  expect(inventory(a, "relation", consumer)).toMatchObject({ typed: [foreign], blockedBy: [blocker] });
  await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
  await a.sync();
  const b = fleet.machine("fresh");
  await b.sync();
  for (const device of [a, b]) {
    expect(inventory(device, "relation", consumer)).toMatchObject({ blockedBy: [blocker] });
    expect(inventory(device, "relation", consumer)).not.toHaveProperty("typed");
    expect(inventory(device, "issue", blocker)).not.toHaveProperty("source");
    for (const field of Object.keys(milestone)) expect(inventory(device, "milestone", goal)).not.toHaveProperty(field);
  }
});

it.each(["service", "tail"] as const)("keeps the last valid collections on existing and fresh devices (%s)", async (fold) => {
  const { writer, server } = setup();
  const a = fleet.machine("a");
  const consumer = a.store.createIssue({ title: "Consumer" }).id;
  const goal = release(a.store);
  await a.sync();
  await writer.push([
    { entity: "relation", entityId: consumer, verb: "update", payload: { typed: [foreign] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: milestone },
  ]);
  await a.sync();
  await writer.push([
    { entity: "relation", entityId: consumer, verb: "update", payload: { blockedBy: [goal], typed: [{ ...foreign, identifier: null }] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: { refs: [...milestone.refs, ...milestone.refs], streams: [{}], checkpointLinks: [null] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: { streams: [{ ...milestone.streams[0], kind: "epic" }] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: { streams: [{ ...milestone.streams[0], name: "Broken", matches: [] }] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: { streams: [{ ...milestone.streams[0], epicIssueId: consumer, epicIdentifier: "BAD-1" }] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: { streams: [...milestone.streams, { ...milestone.streams[0], key: "duplicate" }] } },
  ]);
  await a.sync();
  if (fold === "tail") server.limitFold(1);
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [fresh, a]) {
    expect(countQuarantined(device.db)).toBe(0);
    expect(inventory(device, "relation", consumer)).toMatchObject({ typed: [foreign], blockedBy: [] });
    expect(inventory(device, "milestone", goal)).toMatchObject(milestone);
  }
});

async function sharedOwners() {
  const { writer } = setup();
  const legacy = fleet.prepare("legacy");
  const offline = fleet.prepare("offline");
  const { store } = openWorkspace(legacy.dir + "/.staple/staple.db");
  const consumer = store.createIssue({ title: "Consumer" }).id;
  const producer = store.createIssue({ title: "Producer" }).id;
  store.setBlockedBy(consumer, [producer], "sam");
  const goal = release(store);
  store.milestones().addMember(goal, producer, {}, "sam");
  const path = offline.dir + "/.staple/staple.db";
  // The two installations start from the same disconnected workspace.
  unlinkSync(path);
  store.db.prepare("VACUUM INTO ?").run(path);
  store.db.close();
  const first = fleet.connect("legacy", legacy);
  await first.sync();
  const clone = openWorkspace(path).store;
  clone.db.prepare("UPDATE issues SET source = ? WHERE id = ?").run(JSON.stringify(source), producer);
  addOfflineRows(clone, consumer, goal);
  return { first, writer, offline, clone, consumer, producer, goal };
}

it("joins coordination and new local members or blockers as one write per owner", async () => {
  const { first, offline, clone, consumer, producer, goal } = await sharedOwners();
  const next = clone.createIssue({ title: "New member" }).id;
  clone.milestones().addMember(goal, next, {}, "sam");
  clone.setBlockedBy(consumer, [producer, next], "sam");
  clone.db.close();
  const second = fleet.connect("offline", offline);
  await second.sync();
  await first.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const owner of [consumer, goal]) {
    const writes = fleet.server.ops.filter((op) => op.entityId === owner && (op.entity === "relation" || op.entity === "milestone"));
    expect(writes.map((op) => op.deviceId)).toEqual([first.deviceId, second.deviceId]);
  }
  const versions = (device: Machine) => device.db.prepare(
    "SELECT entity, version FROM sync_entity_versions WHERE (entity = 'milestone' AND entity_id = ?) OR (entity = 'relation' AND entity_id = ?) ORDER BY entity",
  ).all(goal, consumer);
  for (const device of [first, second, fresh]) {
    expect(countOpenConflicts(device.db)).toBe(0);
    expect(versions(device)).toEqual(versions(fresh));
    expect(inventory(device, "relation", consumer)).toMatchObject({ typed: [foreign] });
    expect(inventory(device, "relation", consumer)?.blockedBy).toEqual(expect.arrayContaining([producer, next]));
    expect(inventory(device, "milestone", goal)).toMatchObject({ refs: [remote], members: [producer, next] });
    expect(inventory(device, "issue", producer)).toMatchObject({ source });
  }
});

it("reports replaced coordination values and respects explicit repository clears on join", async () => {
  const { writer, offline, clone, consumer, producer, goal } = await sharedOwners();
  clone.db.close();
  await writer.push([
    { entity: "relation", entityId: consumer, verb: "update", payload: { typed: [] } },
    { entity: "issue", entityId: producer, verb: "update", payload: { source: null } },
    { entity: "milestone", entityId: goal, verb: "update", payload: { refs: [] } },
  ]);
  const joined = fleet.connect("offline", offline);
  const report = await joined.sync();
  expect(report.seed?.replaced.map((r) => r.field)).toEqual(expect.arrayContaining(["typed", "refs", "source"]));
  expect(report.seed?.merged).toEqual([]);
  expect(inventory(joined, "relation", consumer)).not.toHaveProperty("typed");
  expect(inventory(joined, "milestone", goal)).not.toHaveProperty("refs");
  expect(inventory(joined, "issue", producer)).not.toHaveProperty("source");
});

it.each([true, false])("keeps unsent typed edges and their local producers across a restore (existing set: %s)", async (existing) => {
  const { server } = setup();
  const a = fleet.machine("a");
  const consumer = a.store.createIssue({ title: "Consumer" }).id;
  const blocker = a.store.createIssue({ title: "Already blocking" }).id;
  if (existing) a.store.setBlockedBy(consumer, [blocker], "sam");
  await a.sync();
  await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
  const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
  const producer = a.store.createIssue({ title: "New producer" }).id;
  await a.sync();
  const journal = journalFor(a.db);
  const local = { issueId: producer, type: "contract", ...created };
  journal.run(() => {
    a.db.prepare("INSERT INTO relations (blocker_id, blocked_id, type, created_by, created_at) VALUES (?, ?, 'contract', ?, ?)")
      .run(producer, consumer, created.createdBy, at);
    journal.record({ entity: "relation", entityId: consumer, verb: "update", payload: { typed: [local] }, actor: created.createdBy });
  });
  await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
  // Stop before the server can echo this device's pending write back to it.
  // The restored workspace must still have the offline edit while disconnected.
  server.failNext = { route: "POST /v1/repos/:id/ops", times: 1, status: 503, code: "unavailable" };
  await expect(a.sync({ attempts: 1 })).rejects.toMatchObject({ code: "unavailable" });
  expect(inventory(a, "relation", consumer)).toMatchObject({ typed: [local] });
  await a.sync();
  await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, fresh]) {
    expect(countQuarantined(device.db)).toBe(0);
    expect(inventory(device, "issue", producer)).toMatchObject({ title: "New producer" });
    expect(inventory(device, "relation", consumer)).toMatchObject({ typed: [local], blockedBy: existing ? [blocker] : [] });
  }
});

it("scopes foreign edge ids to their consumer even when a blocker travels with the edge", async () => {
  const { writer } = setup();
  const a = fleet.machine("a");
  const [second, first] = ["One", "Two"].map((title) => a.store.createIssue({ title }).id).sort() as [string, string];
  const blocker = a.store.createIssue({ title: "Blocker" }).id;
  await a.sync();
  await writer.push([
    { entity: "relation", entityId: first, verb: "update", payload: { typed: [foreign] } },
    { entity: "relation", entityId: second, verb: "update", payload: { typed: [foreign], blockedBy: [blocker] } },
  ]);
  await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, fresh]) {
    expect(inventory(device, "relation", first)).toMatchObject({ typed: [foreign] });
    expect(inventory(device, "relation", second)).toMatchObject({ typed: [foreign], blockedBy: [blocker] });
  }
});

it("screens malformed data before looking for missing owners and producers", async () => {
  const { writer } = setup();
  const a = fleet.machine("a");
  const owner = a.store.createIssue({ title: "Consumer" }).id;
  const local = a.store.createIssue({ title: "Same UUID" }).id;
  await a.sync();
  const { repositoryId, ...partial } = foreign;
  const edge = { ...created, type: "contract" };
  await writer.push([
    { entity: "relation", entityId: owner, verb: "update", payload: { typed: [{ ...partial, issueId: local }] } },
    { entity: "relation", entityId: local, verb: "update", payload: { typed: [{ ...edge, issueId: local }] } },
    { entity: "relation", entityId: owner, verb: "update", payload: {
      typed: [foreign, { ...foreign, issueId: randomUUID() }, { ...edge, issueId: randomUUID() }],
    } },
    { entity: "milestone", entityId: randomUUID(), verb: "update", payload: { refs: [{}] } },
    { entity: "issue", entityId: owner, verb: "update", payload: { source: "invalid" } },
  ]);
  await a.sync();
  expect(countQuarantined(a.db)).toBe(0);
  expect(inventory(a, "relation", owner)).toBeUndefined();
  expect(inventory(a, "relation", local)).toBeUndefined();
  expect(inventory(a, "issue", owner)).not.toHaveProperty("source");
});

it("restores a typed-only relation using the original issue and child blockers", async () => {
  const { writer, server } = setup();
  const a = fleet.machine("a");
  await a.sync();
  const original = a.store.createIssue({ title: "Original" }).id;
  const later = a.store.createIssue({ title: "Later" }).id;
  const owner = a.store.createIssue({ title: "Consumer", blockedBy: [original] }).id;
  const child = a.store.createIssue({ title: "Child", parent: owner, blockParentUntilDone: true }).id;
  await a.sync();
  await writer.push([{ entity: "relation", entityId: owner, verb: "update", payload: { typed: [foreign] } }]);
  await a.sync();
  await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
  const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
  a.store.setBlockedBy(owner, [later], "sam");
  await a.sync();
  await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
  await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, fresh]) {
    const relation = inventory(device, "relation", owner);
    expect(relation?.typed).toEqual([foreign]);
    expect(new Set(relation?.blockedBy as string[])).toEqual(new Set([original, child]));
  }
});

it("does not republish post-backup coordination just because an offline blocker keeps its owner", async () => {
  const { writer, server } = setup();
  const a = fleet.machine("a");
  const consumer = a.store.createIssue({ title: "Consumer" }).id;
  const blocker = a.store.createIssue({ title: "Offline blocker" }).id;
  const goal = a.store.createIssue({ title: "No milestone metadata" }).id;
  await a.sync();
  await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
  const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
  const producer = a.store.createIssue({ title: "Later" }).id;
  await a.sync();
  const before = workspaceHoldings(a.db).total;
  await writer.push([
    { entity: "relation", entityId: consumer, verb: "update", payload: { typed: [foreign, { issueId: producer, type: "contract", ...created }] } },
    { entity: "relation", entityId: blocker, verb: "update", payload: { typed: [{ ...foreign, id: randomUUID() }] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: milestone },
  ]);
  await a.sync();
  expect(workspaceHoldings(a.db).total).toBe(before + 3);
  expect(inventory(a, "milestone", goal)).toMatchObject(milestone);
  a.store.setBlockedBy(consumer, [blocker], "sam");
  await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
  await a.sync();
  await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, fresh]) {
    expect(inventory(device, "relation", consumer)).toMatchObject({ blockedBy: [blocker] });
    expect(inventory(device, "relation", consumer)).not.toHaveProperty("typed");
    expect(inventory(device, "relation", blocker)).toBeUndefined();
    expect(inventory(device, "milestone", goal)).toBeUndefined();
    expect(inventory(device, "issue", producer)).toBeUndefined();
  }
});

it("retains default horizons used only by a reference or a foreign edge when joining", async () => {
  setup();
  await fleet.machine("first").sync();
  const offline = fleet.prepare("offline");
  const { store } = openWorkspace(offline.dir + "/.staple/staple.db");
  const horizon = (name: string) => String(store.db.prepare("SELECT id FROM issues WHERE plan_rank IS NOT NULL AND title = ?").get(name)!.id);
  const now = horizon("Now");
  const next = horizon("Next");
  addOfflineRows(store, now, next);
  store.db.close();
  await fleet.connect("offline", offline).sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  expect(inventory(fresh, "relation", now)).toMatchObject({ typed: [foreign] });
  expect(inventory(fresh, "milestone", next)).toMatchObject({ refs: [remote] });
});

it("keeps a local page pin on a default horizon when joining without syncing the page", async () => {
  setup();
  await fleet.machine("first").sync();
  const offline = fleet.prepare("offline");
  const { store } = openWorkspace(offline.dir + "/.staple/staple.db");
  const now = String(store.db.prepare("SELECT id FROM issues WHERE plan_rank IS NOT NULL AND title = 'Now'").get()!.id);
  const page = store.pages().putPage("guide", "Original");
  const pin = store.pages().linkPage(page.id, now, { mode: "pinned" });
  store.pages().putPage("guide", "Revised", { baseRevision: 1 });
  store.db.close();

  const joined = fleet.connect("offline", offline);
  await joined.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  expect(joined.store.pages().listPageLinks(page.id)).toMatchObject([{
    id: pin.id, issueId: now, pinnedRevisionId: page.revisionId, body: "Original", behind: 1,
  }]);
  expect(fresh.store.pages().listPages({ state: "all" }).pages).toEqual([]);
  expect(fresh.store.pages().listIssuePages(now)).toEqual([]);
});

it("keeps a review recorded on a default horizon when joining", async () => {
  setup();
  await fleet.machine("first").sync();
  const offline = fleet.prepare("offline");
  const { store } = openWorkspace(offline.dir + "/.staple/staple.db");
  const now = String(store.db.prepare("SELECT id FROM issues WHERE plan_rank IS NOT NULL AND title = 'Now'").get()!.id);
  const { id } = recordReview(store, now, { verdict: "pass", reviewer: "sam", findings: 0 }, "sam", { env: {}, process: null });
  store.db.close();
  const joined = fleet.connect("offline", offline);
  await joined.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [joined, fresh]) {
    expect(flowReviewRecords(device.db, now).reviews).toMatchObject([{ id, reviewer: "sam" }]);
  }
});

it("republishes a producer named by the backup when its create came later", async () => {
  const { server, writer } = setup();
  const a = fleet.machine("a");
  const owner = a.store.createIssue({ title: "Consumer" }).id;
  await a.sync();
  const local = { issueId: randomUUID(), type: "contract", ...created };
  await writer.push([{ entity: "relation", entityId: owner, verb: "update", payload: { typed: [local] } }]);
  await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
  const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
  await writer.push([{ entity: "issue", entityId: local.issueId, verb: "create", payload: {
    identifier: "LIB-8", title: "Later", normalizedTitle: "later", status: "backlog", kind: "task", priority: "medium", createdAt: at, updatedAt: at,
  } }]);
  await a.sync();
  await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
  await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, fresh]) {
    expect(countQuarantined(device.db)).toBe(0);
    expect(inventory(device, "issue", local.issueId)).toMatchObject({ title: "Later" });
    expect(inventory(device, "relation", owner)).toMatchObject({ typed: [local] });
  }
});

it("does not report a replacement for equivalent rows with omitted optional fields", async () => {
  const { writer, offline, clone, consumer, goal } = await sharedOwners();
  clone.db.close();
  await writer.push([
    { entity: "relation", entityId: consumer, verb: "update", payload: { typed: [foreign] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: { refs: [{ ...remote, ...added, rank: 1 }] } },
  ]);
  const report = await fleet.connect("offline", offline).sync();
  expect(report.seed?.replaced.filter((row) => ["typed", "refs"].includes(row.field))).toEqual([]);
});

it("treats reordered reference fields and omitted nulls as the same concurrent edit", async () => {
  const { writer, server } = setup();
  const a = fleet.machine("a");
  const goal = release(a.store);
  await a.sync();
  const second = new OlderBuildDevice(server, repo, "device-second", 34);
  const edit = { entity: "milestone", entityId: goal, verb: "update" as const };
  await writer.push([{ ...edit, payload: { refs: [{ ...remote, ...added, rank: 4 }] } }]);
  await a.sync();
  await second.push([{ ...edit, payload: { refs: [{ rank: 4, ...added, ...remote, note: null }] } }]);
  await a.sync();
  expect(countOpenConflicts(a.db)).toBe(0);
  expect(inventory(a, "milestone", goal)).toMatchObject({ refs: [{ ...remote, ...added, rank: 4 }] });
});

it("retains independent references when a combined update contests the home member list", async () => {
  const { writer } = setup();
  const a = fleet.machine("a");
  const mine = a.store.createIssue({ title: "My member" });
  const theirs = a.store.createIssue({ title: "Their member" });
  const goal = release(a.store);
  await a.sync();
  a.store.milestones().addMember(goal, mine.id, {}, "sam");
  await writer.push([{
    entity: "milestone", entityId: goal, verb: "replace", payload: { members: [theirs.id], refs: milestone.refs },
  }]);
  await a.sync();
  expect(countOpenConflicts(a.db)).toBe(1);
  expect(inventory(a, "milestone", goal)).toMatchObject({ members: [mine.id], refs: milestone.refs });
  a.db.prepare("DELETE FROM milestone_refs WHERE milestone_id = ?").run(goal);
  a.db.prepare("DELETE FROM meta WHERE key = 'sync_applier_version'").run();
  expect((await a.sync()).caughtUp).not.toBeNull();
  expect(inventory(a, "milestone", goal)).toMatchObject({ members: [mine.id], refs: milestone.refs });
});

it("recognizes the same concurrent stream definitions in a different array order", async () => {
  const { writer, server } = setup();
  const a = fleet.machine("a");
  const goal = release(a.store);
  await a.sync();
  const second = new OlderBuildDevice(server, repo, "device-second", 34);
  const edit = { entity: "milestone", entityId: goal, verb: "update" as const, baseVersion: 0 };
  const lib = milestone.streams[0]!;
  const api = { key: "api", name: "Api", kind: "workspace", repositoryId: randomUUID(), rank: 1 };
  await writer.push([{ ...edit, payload: { streams: [lib, api] } }]);
  await a.sync();
  await second.push([{ ...edit, payload: { streams: [{ ...lib, epicIssueId: undefined }, api] } }]);
  await a.sync();
  expect(countOpenConflicts(a.db)).toBe(0);
  expect(inventory(a, "milestone", goal)).toMatchObject({ streams: [api, lib] });
});

it("does not count a reference from a different repository with the same ticket UUID as a match", async () => {
  const { writer } = setup();
  const a = fleet.machine("a");
  const goal = release(a.store);
  await a.sync();
  const first = milestone.refs[0]!;
  const second = { ...first, repositoryId: randomUUID(), identifier: "API-7", streamKey: "api", rank: 5 };
  const matches = { members: [], refs: [first.issueId] };
  const lib = { ...milestone.streams[0]!, matches };
  const api = { ...lib, key: "api", name: "Api", repositoryId: second.repositoryId, rank: 3 };
  const edit = { entity: "milestone", entityId: goal, verb: "update" as const };
  await writer.push([{ ...edit, payload: { refs: [first, second], streams: [lib, api] } }]);
  await a.sync();
  await writer.push([{ ...edit, payload: { refs: [second] } }]);
  await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, fresh]) {
    expect(inventory(device, "milestone", goal)).toMatchObject({ refs: [second], streams: [api] });
  }
});

it("invalidates an open checkpoint edit on apply and treats reordered concurrent links as equivalent", async () => {
  const { writer, server } = setup();
  const a = fleet.machine("a");
  const goal = release(a.store);
  await a.sync();
  const second = new OlderBuildDevice(server, repo, "device-second", 34);
  const edit = { entity: "milestone", entityId: goal, verb: "update" as const, baseVersion: 0 };
  const link = milestone.checkpointLinks[0]!;
  const first = { ...link, criterionId: "first" };
  const last = { ...link, criterionId: "last" };
  const revision = a.store.milestones().get(goal).revision;
  await writer.push([{ ...edit, payload: { checkpointLinks: [first, last] } }]);
  await a.sync();
  expect(a.store.milestones().get(goal).revision).toBeGreaterThan(revision);
  await second.push([{ ...edit, payload: { checkpointLinks: [last, first] } }]);
  await a.sync();
  expect(countOpenConflicts(a.db)).toBe(0);
  expect(inventory(a, "milestone", goal)).toMatchObject({ checkpointLinks: [first, last] });
});
