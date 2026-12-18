import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { countQuarantined } from "../src/core/cloud/quarantine.js";
import { localInventory } from "../src/core/cloud/seed.js";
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
  await writer.push([
    { entity: "milestone", entityId: goal, verb: "update", payload: { refs: [] } },
    { entity: "relation", entityId: consumer, verb: "update", payload: { typed: [] } },
  ]);
  await a.sync();
  expect(inventory(a, "milestone", goal)).not.toHaveProperty("refs");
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
  await writer.push([{ entity: "relation", entityId: id, verb: "update", payload: { typed: [local] } }]);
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
    { entity: "relation", entityId: id, verb: "update", payload: { typed: [] } },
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

it("rejects malformed collections without partially replacing valid rows", async () => {
  const { writer } = setup();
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
    { entity: "relation", entityId: consumer, verb: "update", payload: { typed: [{ ...foreign, identifier: null }] } },
    { entity: "milestone", entityId: goal, verb: "update", payload: { refs: [...milestone.refs, ...milestone.refs], streams: [{}] } },
  ]);
  await a.sync();
  expect(countQuarantined(a.db)).toBe(0);
  expect(inventory(a, "relation", consumer)).toMatchObject({ typed: [foreign] });
  expect(inventory(a, "milestone", goal)).toMatchObject(milestone);
});

it("publishes offline coordination when a legacy device seeded the same owners first", async () => {
  setup();
  const legacy = fleet.prepare("legacy");
  const offline = fleet.prepare("offline");
  const { store } = openWorkspace(legacy.dir + "/.staple/staple.db");
  const consumer = store.createIssue({ title: "Consumer" }).id;
  const producer = store.createIssue({ title: "Producer" }).id;
  store.setBlockedBy(consumer, [producer], "sam");
  const goal = release(store);
  const path = offline.dir + "/.staple/staple.db";
  // The two installations start from the same disconnected workspace.
  unlinkSync(path);
  store.db.prepare("VACUUM INTO ?").run(path);
  store.db.close();
  await fleet.connect("legacy", legacy).sync();
  const clone = openWorkspace(path).store;
  clone.db.prepare("UPDATE issues SET source = ? WHERE id = ?").run(JSON.stringify(source), producer);
  addOfflineRows(clone, consumer, goal);
  clone.db.close();
  await fleet.connect("offline", offline).sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  expect(inventory(fresh, "relation", consumer)).toMatchObject({ typed: [foreign], blockedBy: [producer] });
  expect(inventory(fresh, "milestone", goal)).toMatchObject({ refs: [remote] });
  expect(inventory(fresh, "issue", producer)).toMatchObject({ source });
});

it("keeps unsent typed edges and republishes their local producers across a restore", async () => {
  const { server } = setup();
  const a = fleet.machine("a");
  const consumer = a.store.createIssue({ title: "Consumer" }).id;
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
  await a.sync();
  await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, fresh]) {
    expect(countQuarantined(device.db)).toBe(0);
    expect(inventory(device, "issue", producer)).toMatchObject({ title: "New producer" });
    expect(inventory(device, "relation", consumer)).toMatchObject({ typed: [local] });
  }
});
