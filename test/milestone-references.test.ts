import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { moveIdentifier, withRenumberAcknowledged } from "../src/core/identifier-moves.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { milestoneReferences } from "../src/core/cloud/coordination.js";
import { readStoredRepositoryId, repositoryManifestPath, workspaceIdentityDir, writeStoredRepositoryId } from "../src/core/repo-identity.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { referenceCandidate } from "../src/core/workspace-tickets.js";
import { Hub } from "../src/core/hub.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

const repo = randomUUID();
const person = { via: "settings" } as const;
let fleet: Fleet;
let other: WorkspaceStore;
afterEach(() => {
  other?.db.close();
  fleet.close();
});

function release(store: WorkspaceStore, title: string) {
  const result = store.milestones().create({ title }, "sam");
  if (result.preview) throw new Error("Expected a persisted milestone");
  return result.milestone.id;
}

function setup() {
  const server = new FakeSyncServer({ repositoryId: repo });
  fleet = new Fleet(server, repo);
  const a = fleet.machine("a");
  const goal = release(a.store, "Release");
  const workspace = initWorkspace({ global: true, slug: "fds" });
  other = workspace.store;
  const epic = other.createIssue({ title: "Schema", kind: "epic" });
  const item = other.createChild(epic.id, { title: "Publish" });
  const home = release(other, "SDK");
  other.milestones().addMember(home, item.id, {}, "lee");
  other.checkoutIssue(item.id, "lee");
  return { a, server, goal, item, home, path: workspace.dbPath, ms: a.store.milestones() };
}

it("uses the owning workspace's gate and never changes the source ticket or its home", () => {
  const { a, goal, item, ms } = setup();
  const before = other.getIssue(item.id);
  const home = other.milestones().milestoneOf(item.id);
  expect(() => ms.addMember(goal, item.identifier, {}, "sam")).toThrow(expect.objectContaining({ code: "feature_off" }));
  a.store.setSetting("labs.coordination", true, "sam", person);
  const added = ms.addMember(goal, item.identifier.toLowerCase(), { note: "Check" }, "sam");
  expect(added.members).toEqual([]);
  expect(added.references).toMatchObject([{
    repositoryId: readStoredRepositoryId(other.db), issueId: item.id, identifier: item.identifier,
    workspace: "fds", title: "Publish", status: before.status, note: "Check", addedBy: "sam",
  }]);
  expect(other.getIssue(item.id)).toEqual(before);
  expect(other.milestones().milestoneOf(item.id)).toBe(home);
  expect(ms.addMember(goal, item.identifier, {}, "again").replayed).toBe(true);
  expect(ms.get(goal).references).toEqual(added.references);
  expect(() => a.store.updateIssue(goal, { kind: "task" }, "sam")).toThrow(/references/);
  a.store.resetSetting("labs.coordination", "sam", person);
  expect(ms.get(goal).references).toEqual(added.references);
  expect(() => ms.removeMember(goal, item.identifier, {}, "sam")).toThrow(expect.objectContaining({ code: "feature_off" }));
});

it("resolves by repository and issue UUID after number reuse and never substitutes a different workspace", () => {
  const { a, goal, item, ms } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  ms.addMember(goal, item.identifier, {}, "sam");
  moveIdentifier(other.db, item.id, "FDS-41");
  const replacement = other.createIssue({ title: "Reused" });
  moveIdentifier(other.db, replacement.id, item.identifier);
  expect(ms.get(goal).references).toMatchObject([{ identifier: "FDS-41", title: "Publish" }]);
  expect(() => ms.removeMember(goal, item.identifier, {}, "sam")).toThrow();
  expect(() => ms.addMember(goal, item.identifier, {}, "sam")).toThrow(/ack-renumber/);
  const both = withRenumberAcknowledged(true, () => ms.addMember(goal, item.identifier, {}, "sam"));
  expect(both.references?.map((row) => row.issueId)).toEqual([item.id, replacement.id]);
  ms.removeMember(goal, replacement.id, { reference: true }, "sam");
  other.db.prepare("DELETE FROM issues WHERE id = ?").run(item.id);
  expect(ms.get(goal).references).toMatchObject([{ unavailable: "Ticket not found", title: null }]);
  const hub = Hub.open();
  try {
    hub.recordRepositoryId("fds", randomUUID());
    expect(ms.get(goal).references).toMatchObject([{ unavailable: "Not on this computer", title: null }]);
    expect(() => ms.addMember(goal, "FDS-41", {}, "sam")).toThrow();
  } finally {
    hub.close();
  }
  expect(ms.removeMember(goal, `  ${item.id}  `, { reference: true }, "sam").references).toBeUndefined();
});

it("lets a local ticket keep its home and be referenced by multiple milestones", () => {
  const { a, goal, ms } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  const hub = Hub.open();
  try {
    hub.unregister(a.store.slug);
  } finally {
    hub.close();
  }
  const item = a.store.createIssue({ title: "Local" });
  const home = release(a.store, "Home");
  ms.addMember(home, item.id, {}, "sam");
  for (const id of [goal, release(a.store, "Another")]) {
    const view = ms.addMember(id, item.identifier, { reference: true }, "sam");
    expect(view.references).toMatchObject([{ repositoryId: repo, issueId: item.id, title: "Local" }]);
    expect(view.members).toEqual([]);
    expect(view.progress.total).toBe(0);
  }
  expect(() => ms.addMember(goal, goal, { reference: true }, "sam")).toThrow();
  expect(() => ms.addMember(home, item.id, { reference: true }, "sam")).toThrow();
  expect(() => ms.moveMember(item.id, { to: goal }, "sam")).toThrow(/already referenced/);
  expect(ms.removeMember(goal, item.id, { reference: true }, "sam").references).toBeUndefined();
  expect(ms.get(home).members).toMatchObject([{ issueId: item.id }]);
});

it("syncs only portable facts and explicit removal to a device without the other workspace", async () => {
  const { a, server, goal, item, ms } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  await a.sync();
  const base = ms.get(goal).revision;
  expect(() => ms.addMember(goal, item.identifier, { baseRevision: base + 1 }, "sam")).toThrow(expect.objectContaining({ code: "revision_conflict" }));
  expect(() => ms.addMember(goal, item.identifier, { at: 1 }, "sam")).toThrow();
  ms.addMember(goal, item.identifier, { baseRevision: base }, "sam");
  ms.addMember(goal, item.identifier, {}, "sam");
  await a.sync();
  const writes = server.ops.filter((op) => op.entityId === goal && !!op.payload && typeof op.payload === "object" && "refs" in op.payload);
  expect(writes).toHaveLength(1);
  expect(writes[0]!.payload).not.toHaveProperty("members");
  expect(JSON.stringify(writes[0]!.payload)).not.toContain("Publish");
  const b = fleet.machine("b");
  await b.sync();
  expect(b.store.milestones().get(goal).references).toMatchObject([{
    identifier: item.identifier, issueId: item.id, unavailable: "Not on this computer", title: null,
  }]);
  const staleBase = b.store.milestones().get(goal).revision;
  a.use();
  ms.removeMember(goal, item.identifier, {}, "sam");
  await a.sync();
  await b.sync();
  expect(b.store.milestones().get(goal).references).toBeUndefined();
  expect(b.store.milestones().get(goal).revision).toBeGreaterThan(staleBase);
});

it("invalidates an open editor when the first reference arrives on a milestone without dates or members", async () => {
  const { a, item, ms } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  const goal = a.store.createIssue({ title: "Bare", kind: "milestone" }).id;
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  const base = b.store.milestones().get(goal).revision;
  a.use();
  ms.addMember(goal, item.identifier, {}, "sam");
  await a.sync();
  await b.sync();
  expect(b.store.milestones().get(goal).revision).toBeGreaterThan(base);
});

for (const action of ["add", "remove"] as const) {
  it(`preserves both versions of concurrent reference edits (${action} against add) until resolved`, async () => {
    const { a, ms, goal } = setup();
    a.store.setSetting("labs.coordination", true, "sam", person);
    const x = a.store.createIssue({ title: "X" });
    const y = a.store.createIssue({ title: "Y" });
    if (action === "remove") ms.addMember(goal, x.id, { reference: true }, "sam");
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();
    a.use();
    if (action === "add") ms.addMember(goal, x.id, { reference: true }, "sam");
    else ms.removeMember(goal, x.id, { reference: true }, "sam");
    b.use();
    b.store.milestones().addMember(goal, y.id, { reference: true, note: "second" }, "lee");
    const left = milestoneReferences(a.db, goal);
    const right = milestoneReferences(b.db, goal);
    await a.sync();
    await b.sync();
    await a.sync();
    const conflicts = listConflicts(a.db);
    expect(conflicts).toMatchObject([{ entity: "milestone", entityId: goal, field: "refs", localValue: left, remoteValue: right }]);
    expect(milestoneReferences(a.db, goal)).toEqual(left);
    expect(milestoneReferences(b.db, goal)).toEqual(right);
    const id = conflicts[0]!.id;
    expect(() => resolveConflict(a.db, { id, choice: "custom", value: [null] })).toThrow(/reference/i);
    expect(listConflicts(a.db)).toHaveLength(1);
    resolveConflict(a.db, { id, choice: action === "add" ? "remote" : "local", actor: "sam" });
    await a.sync();
    await b.sync();
    await a.sync();
    const fresh = fleet.machine("fresh");
    await fresh.sync();
    for (const device of [a, b, fresh]) {
      expect(milestoneReferences(device.db, goal)).toEqual(action === "add" ? right : left);
      expect(listConflicts(device.db)).toEqual([]);
    }
  });
}

it("releases a reused foreign number after the guard expires and the old ticket is released", () => {
  const { a, goal, item, ms } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  moveIdentifier(other.db, item.id, "FDS-41", new Date(Date.now() - 3 * 86400_000).toISOString());
  const replacement = other.createIssue({ title: "Current ticket" });
  moveIdentifier(other.db, replacement.id, item.identifier);
  expect(() => ms.addMember(goal, item.identifier, {}, "sam")).toThrow(/ack-renumber/);
  other.releaseIssue(item.id, "lee");
  expect(ms.addMember(goal, item.identifier, {}, "sam").references).toMatchObject([{ issueId: replacement.id }]);
});

it.each(["database", "manifest"])("refuses a foreign workspace when only its %s identity differs", (part) => {
  const { a, goal, item, ms, path } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  ms.addMember(goal, item.identifier, {}, "sam");
  if (part === "database") writeStoredRepositoryId(other.db, randomUUID());
  else writeFileSync(repositoryManifestPath(workspaceIdentityDir(path)), JSON.stringify({ format: 1, repositoryId: randomUUID() }));
  expect(ms.get(goal).references).toMatchObject([{ unavailable: "Not on this computer", title: null }]);
  expect(() => ms.removeMember(goal, item.identifier, {}, "sam")).toThrow(/issueId.*--reference/);
  expect(ms.removeMember(goal, item.id, { reference: true }, "sam").references).toBeUndefined();
});

it("never removes an ambiguous UUID or journals a removal for a missing reference", () => {
  const { a, ms, goal, item } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  const revision = ms.get(goal).revision;
  expect(() => ms.removeMember(goal, item.identifier, {}, "sam")).toThrow(expect.objectContaining({ code: "not_found" }));
  expect(ms.get(goal).revision).toBe(revision);
  ms.addMember(goal, item.identifier, {}, "sam");
  a.db.prepare(`INSERT INTO milestone_refs (milestone_id, repository_id, issue_id, identifier, rank, added_by, added_at)
    VALUES (?, ?, ?, 'EXT-8', 2, 'sam', ?)`).run(goal, randomUUID(), item.id, new Date().toISOString());
  expect(() => ms.removeMember(goal, item.id, { reference: true }, "sam")).toThrow(expect.objectContaining({ code: "conflict" }));
  expect(ms.get(goal).references).toHaveLength(2);
});

it("keeps a concurrent home membership edit separate from a reference edit", async () => {
  const { a, goal, ms } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  const first = a.store.createIssue({ title: "First" });
  const second = a.store.createIssue({ title: "Second" });
  const link = a.store.createIssue({ title: "Link" });
  ms.addMember(goal, first.id, {}, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  ms.addMember(goal, link.id, { reference: true }, "sam");
  b.use();
  b.store.milestones().addMember(goal, second.id, {}, "lee");
  await a.sync();
  await b.sync();
  await a.sync();
  for (const device of [a, b]) {
    expect(listConflicts(device.db)).toEqual([]);
    const view = device.store.milestones().get(goal);
    expect(view.members.map((row) => row.issueId)).toEqual([first.id, second.id]);
    expect(view.references?.map((row) => row.issueId)).toEqual([link.id]);
  }
});

it.each(["missing", "mismatched", "unreadable"])("finds a valid clone after a registration is %s", (state) => {
  const { a, goal, ms, path } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  const live = initWorkspace({ global: true, slug: "lib" }).store;
  const hub = Hub.open();
  try {
    const issue = live.createIssue({ title: "Live clone" });
    hub.recordRepositoryId("fds", readStoredRepositoryId(live.db));
    hub.db.prepare("UPDATE workspaces SET last_seen_at = '2999-01-01', path = ? WHERE slug = 'fds'")
      .run(state === "missing" ? path + ".missing" : path);
    if (state === "unreadable") {
      writeStoredRepositoryId(other.db, readStoredRepositoryId(live.db)!);
      writeFileSync(repositoryManifestPath(workspaceIdentityDir(path)), "invalid JSON");
    }
    const result = ms.addMember(goal, issue.identifier, {}, "sam");
    expect(result.references).toMatchObject([{ workspace: "lib", title: "Live clone", unavailable: null }]);
    expect(ms.get(goal).references).toEqual(result.references);
  } finally {
    hub.close();
    live.db.close();
  }
});

it("refuses local ideas and milestones in other workspaces as references", () => {
  const { a, goal, ms, home } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  const idea = a.store.plan().capture({ title: "Proposal" }, "sam");
  expect(() => ms.addMember(goal, idea.id, { reference: true }, "sam")).toThrow(/task or epic/);
  expect(() => ms.addMember(goal, other.getIssue(home).identifier, {}, "sam")).toThrow(/task or epic/);
  expect(ms.get(goal).references).toBeUndefined();
});

it("routes provisional foreign tickets to their workspace for both reference operations", () => {
  const { a, goal, item, ms } = setup();
  const ref = item.identifier + "+1";
  other.db.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run(ref, item.id);
  const off = expect.objectContaining({ code: "feature_off" });
  expect(() => ms.addMember(goal, ref, {}, "sam")).toThrow(off);
  a.store.setSetting("labs.coordination", true, "sam", person);
  expect(ms.addMember(goal, ref, {}, "sam").references).toMatchObject([{ issueId: item.id, identifier: ref }]);
  a.store.resetSetting("labs.coordination", "sam", person);
  expect(() => ms.removeMember(goal, ref, {}, "sam")).toThrow(off);
  a.store.setSetting("labs.coordination", true, "sam", person);
  expect(ms.removeMember(goal, ref, {}, "sam").references).toBeUndefined();
});

it("inherits instructions only from the home milestone even when another milestone references the ticket", () => {
  const { a, goal, ms } = setup();
  const home = release(a.store, "Home");
  const ticket = a.store.createIssue({ title: "Publish artifacts" });
  ms.addMember(home, ticket.id, {}, "sam");
  a.store.putDocument(home, "rules", "Home policy", { instructions: true });
  a.store.putDocument(goal, "other", "Other policy", { instructions: true });
  a.store.setSetting("labs.coordination", true, "sam", person);
  ms.addMember(goal, ticket.id, { reference: true }, "sam");
  expect(a.store.instructions(ticket.id).map(rule => rule.body)).toEqual(["Home policy"]);
});

it("drops a ticket its own workspace voided, and refuses to tie anything new to it", () => {
  const { a, goal, item, ms } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
  const kept = other.createIssue({ title: "Kept" });
  for (const ref of [item.identifier, kept.identifier]) ms.addMember(goal, ref, {}, "sam");
  const checkpoint = () => ms.criteriaCheck(goal).criteria[0]!;
  a.store.updateIssue(goal, { acceptanceCriteria: ["Published"] }, "sam");
  ms.markCriterion(goal, 1, { verdict: "met", evidence: [item.identifier] }, "sam");
  expect(checkpoint().evidence).toMatchObject([{ status: "in_progress" }]);
  expect(referenceCandidate(a.store, item.identifier)?.issue.id).toBe(item.id);
  const waits = a.store.createIssue({ title: "Waits" });
  a.store.db.prepare(`INSERT INTO foreign_relations (id, local_issue_id, other_repository_id, other_issue_id, other_identifier, type, created_by, created_at)
    VALUES ('edge', ?, ?, ?, ?, 'blocks', 'sam', '2026-11-01T00:00:00.000Z')`).run(waits.id, readStoredRepositoryId(other.db), item.id, item.identifier);
  const blocking = () => (a.store.crossBlockers().get(waits.identifier) ?? []).map((row) => row.identifier);
  expect(blocking()).toEqual([item.identifier]);
  // As its own workspace leaves it. That void could not reach the reference here.
  other.db.prepare("UPDATE issues SET status = 'cancelled', checkout_agent = NULL, voided_at = '2026-12-01T00:00:00.000Z', void_root = id WHERE id = ?").run(item.id);

  const view = ms.get(goal);
  expect(view.references?.map((row) => row.identifier)).toEqual([kept.identifier]);
  expect(view.streams?.flatMap((stream) => stream.members)).toEqual([kept.identifier]);
  expect(checkpoint().evidence).toMatchObject([{ status: null, holds: false }]);
  expect(milestoneReferences(a.store.db, goal)).toHaveLength(2);
  expect(referenceCandidate(a.store, item.identifier)).toBeNull();
  expect(blocking()).toEqual([]);
  const second = release(a.store, "Second");
  expect(() => ms.addMember(second, item.identifier, {}, "sam")).toThrow(/was voided in fds/);
  // The leftover is still there to take away.
  ms.removeMember(goal, item.id, { reference: true }, "sam");
  expect(milestoneReferences(a.store.db, goal)).toHaveLength(1);
});
