import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { moveIdentifier, withRenumberAcknowledged } from "../src/core/identifier-moves.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import type { WorkspaceStore } from "../src/core/store.js";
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
  other = initWorkspace({ global: true, slug: "fds" }).store;
  const epic = other.createIssue({ title: "Schema", kind: "epic" });
  const item = other.createChild(epic.id, { title: "Publish" });
  const home = release(other, "SDK");
  other.milestones().addMember(home, item.id, {}, "lee");
  other.checkoutIssue(item.id, "lee");
  return { a, server, goal, item, home, ms: a.store.milestones() };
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
  expect(ms.removeMember(goal, item.id, { reference: true }, "sam").references).toBeUndefined();
});

it("lets a local ticket keep its home and be referenced by multiple milestones", () => {
  const { a, goal, ms } = setup();
  a.store.setSetting("labs.coordination", true, "sam", person);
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
