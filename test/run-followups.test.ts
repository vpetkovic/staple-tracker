import { beforeEach, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";

let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "TST");
  store.addKind({ id: "milestone", label: "Milestone" }, "vp");
});

function scopeFixture() {
  const epic = store.createIssue({ title: "Epic", kind: "epic" });
  const child = store.createIssue({ title: "Origin", parent: epic.id });
  const finding = store.createIssue({ title: "Urgent", foundIn: child.id, priority: "high" });
  const runs = store.runs();
  return { epic, child, finding, runs, start: { actor: "bot", scope: epic.id } };
}

it("persists a virtual run, skips unrelated person blocks, never reports planning and refuses overrides", () => {
  const { runs, child, finding } = scopeFixture();
  store.updateIssue(child.id, { status: "blocked", unblockOwner: "person", unblockAction: "decide" });
  for (const scope of ["queue", "follow-ups"]) {
    expect(() => runs.start({ actor: "bot", scope, followUpCap: 0 })).toThrow(/scope/);
  }
  const run = runs.start({ actor: "bot", scope: " FOLLOW-UPS " });
  expect(runs.get(run.id).scope).toEqual({ kind: "follow_ups" });
  expect(runs.status(run.id).facts?.personBlocks).toEqual([]);
  const take = runs.continue({ run: run.id });
  expect(take).toMatchObject({ action: "take", ref: finding.identifier });
  expect(take).not.toHaveProperty("planSteps");
  store.updateIssue(finding.id, { status: "done" }, "bot");
  expect(runs.continue({ run: run.id })).toMatchObject({ reason: "scope_empty" });
});

it("parks by default and reports the parked UUID at completion", () => {
  const { runs, start, child, finding } = scopeFixture();
  const run = runs.start(start);
  store.updateIssue(child.id, { status: "done" });
  expect(runs.continue({ run: run.id })).toMatchObject({ reason: "scope_empty", detail: {
    followUps: { policy: "park", cap: 3, drained: [], parked: [{ issueId: finding.id, why: "policy" }] },
  } });
});

it("charges new drains against ticket budget and retries once at both caps", () => {
  const { runs, start, child, finding } = scopeFixture();
  const run = runs.start({ ...start, maxTickets: 1, followUps: "drain_high", followUpCap: 1 });
  store.checkoutIssue(child.id, "other");
  const next = () => runs.continue({ run: run.id });
  expect(next()).toMatchObject({ action: "take", ref: finding.identifier });
  expect(next()).toMatchObject({ action: "take", ref: finding.identifier, resumed: true });
  expect(runs.continue({ run: run.id, outcome: "failed", reason: "retry" })).toMatchObject({ action: "take", ref: finding.identifier });
  expect(runs.get(run.id).followUps?.drained).toEqual([finding.id]);
  expect(runs.continue({ run: run.id, outcome: "failed", reason: "again" })).toMatchObject({ reason: "failure_streak" });
});

it("cannot spend the last primary ticket twice by selecting a drain", () => {
  const { runs, start, child } = scopeFixture();
  const run = runs.start({ ...start, maxTickets: 1, followUps: "drain_all" });
  expect(runs.continue({ run: run.id })).toMatchObject({ ref: child.identifier });
  store.updateIssue(child.id, { status: "done" }, "bot");
  expect(runs.continue({ run: run.id })).toMatchObject({ reason: "budget", detail: { budget: "tickets" } });
});

it("parks a strict refusal without claiming and still waits on mandatory blockers", () => {
  const { runs, start, child, finding } = scopeFixture();
  const second = store.createIssue({ title: "Second", foundIn: child.id, priority: "medium" });
  store.setSetting("queue.policy", "strict");
  store.queue().enqueue(store.createIssue({ title: "Other" }).id);
  const b = store.createIssue({ title: "Must fix", foundIn: child.id, blocks: true });
  const run = runs.start({ ...start, followUps: "drain_all" });
  expect(runs.continue({ run: run.id })).toMatchObject({ action: "wait", reason: "out_of_order" });
  store.updateIssue(b.id, { status: "done" });
  store.updateIssue(child.id, { status: "done" });
  expect(runs.continue({ run: run.id })).toMatchObject({ reason: "scope_empty", detail: {
    followUps: {
      drained: [],
      parked: [
        { issueId: finding.id, why: "out_of_order" },
        { issueId: second.id, why: "out_of_order" },
      ],
    },
  } });
});

it("uses live defaults for missing metadata and independent overrides, and fails closed on bad versions", () => {
  const { runs, start } = scopeFixture();
  const run = runs.start({ ...start, followUpCap: 0 });
  const key = `run_follow_ups:${run.id}`;
  const meta = () => JSON.parse((store.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string }).value);
  expect(meta()).toEqual({ v: 1, policy: null, cap: 0, drained: [] });
  store.setSetting("queue.followUpRuns", "drain_high", "person", { via: "cli" });
  expect(runs.get(run.id).followUps).toEqual({ policy: "drain_high", cap: 0, drained: [] });
  const set = store.db.prepare("UPDATE meta SET value = ? WHERE key = ?");
  for (const bad of ["bad JSON", JSON.stringify({ ...meta(), v: 2 }), JSON.stringify({ ...meta(), cap: 51 })]) {
    set.run(bad, key);
    expect(runs.get(run.id).followUps).toMatchObject({ invalid: true });
    expect(runs.list({ all: true }).find(r => r.id === run.id)?.followUps).toMatchObject({ invalid: true });
    expect(runs.status(run.id).run.followUps).toMatchObject({ invalid: true });
    expect(() => runs.continue({ run: run.id })).toThrow(/metadata/);
  }
  // Stopping a run with malformed metadata still works cleanly without corrupting the stored row.
  const badRow = JSON.stringify({ ...meta(), v: 2 });
  set.run(badRow, key);
  const stopped = runs.stop(run.id, "vp", "cleanup");
  expect(stopped.state).toBe("stopped");
  expect((store.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string }).value).toBe(badRow);
  store.db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  expect(runs.get(run.id).followUps).toEqual({ policy: "drain_high", cap: 3, drained: [] });
});

it("does not let an unrelated pre-held finding bypass park or zero cap", () => {
  const { runs, start, child, finding } = scopeFixture();
  store.checkoutIssue(finding.id, "bot");
  const run = runs.start({ ...start, followUps: "park", followUpCap: 0 });
  store.updateIssue(child.id, { status: "done" });
  expect(runs.continue({ run: run.id })).toMatchObject({
    reason: "scope_empty",
    detail: { followUps: { drained: [], parked: [{ issueId: finding.id, why: "not_eligible" }] } },
  });
});

it("virtual follow-ups run pulls blocker findings of its own rows instead of waiting forever", () => {
  const { runs, finding } = scopeFixture();
  const blocker = store.createIssue({ title: "Blocker of finding", foundIn: finding.id, blocks: true });
  const run = runs.start({ actor: "bot", scope: "follow-ups" });
  expect(runs.continue({ run: run.id })).toMatchObject({ action: "take", ref: blocker.identifier });
  store.updateIssue(blocker.id, { status: "done" }, "bot");
  expect(runs.continue({ run: run.id })).toMatchObject({ action: "take", ref: finding.identifier });
});

it("resumes a held drain after its origin moves and live policy changes", () => {
  const { runs, start, child, finding } = scopeFixture();
  store.setSetting("queue.followUpRuns", "drain_all", "person", { via: "cli" });
  store.checkoutIssue(child.id, "peer");
  const run = runs.start(start);
  expect(runs.continue({ run: run.id })).toMatchObject({ action: "take", ref: finding.identifier });
  store.db.prepare("UPDATE issues SET parent_id = NULL WHERE id = ?").run(child.id);
  store.setSetting("queue.followUpRuns", "park", "person", { via: "cli" });
  expect(runs.previewAction(runs.get(run.id)).pick?.issueId).toBe(finding.id);
  expect(runs.continue({ run: run.id })).toMatchObject({ action: "take", ref: finding.identifier, resumed: true });
  store.updateIssue(finding.id, { status: "done" }, "bot");
  expect(runs.continue({ run: run.id })).toMatchObject({ reason: "scope_empty", detail: { followUps: { drained: [finding.id] } } });
});

it("keeps a virtual run's instruction changes local to its findings", () => {
  const { runs, child, finding } = scopeFixture();
  const run = runs.start({ actor: "bot", scope: "follow-ups" });
  store.putDocument(child.id, "outside", "unrelated", { instructions: true });
  store.putDocument(finding.id, "inside", "relevant", { instructions: true });
  expect(runs.status(run.id).instructionsChanged.map(change => change.key)).toEqual(["inside"]);
  expect(runs.continue({ run: run.id })).toMatchObject({ instructionsChanged: [{ key: "inside" }] });
});

it("takes pulled blockers even at zero cap, and never counts them as drains", () => {
  const { child, runs, start } = scopeFixture();
  const b = store.createIssue({ title: "Blocker", foundIn: child.id, blocks: true });
  const run = runs.start({ ...start, followUpCap: 0 });
  expect(runs.continue({ run: run.id })).toMatchObject({ action: "take", ref: b.identifier, run: { followUps: { drained: [] } } });
  expect(runs.continue({ run: run.id })).toMatchObject({ action: "take", ref: b.identifier, resumed: true });
});

it("drains before stopping for a child that now needs a person", () => {
  const { runs, start, child, finding } = scopeFixture();
  const run = runs.start({ ...start, followUps: "drain_all" });
  expect(runs.continue({ run: run.id })).toMatchObject({ ref: child.identifier });
  store.updateIssue(child.id, { status: "blocked", unblockOwner: "VP", unblockAction: "decide" }, "bot");
  expect(runs.continue({ run: run.id })).toMatchObject({ ref: finding.identifier });
  store.updateIssue(finding.id, { status: "done" }, "bot");
  expect(runs.continue({ run: run.id })).toMatchObject({ reason: "vp_blocked" });
});

it("rolls back the ticket, claim and cap together if the drain ledger write fails", () => {
  const { runs, start, child, finding } = scopeFixture();
  const run = runs.start({ ...start, followUps: "drain_all" });
  store.updateIssue(child.id, { status: "done" });
  store.db.exec(`CREATE TRIGGER reject_drain BEFORE UPDATE ON meta WHEN NEW.key LIKE 'run_follow_ups:%'
    BEGIN SELECT RAISE(ABORT, 'forced ledger failure'); END`);
  expect(() => runs.continue({ run: run.id })).toThrow(/forced ledger failure/);
  expect(runs.get(run.id)).toMatchObject({ tickets: [], followUps: { drained: [] } });
  expect(store.getIssue(finding.id).checkoutAgent).toBeNull();
});

it("keeps a root gate ahead of optional work", () => {
  const { epic, runs, start, finding } = scopeFixture();
  store.gateIssue(epic.id, { owner: "VP" }, "vp");
  const first = runs.start({ ...start, followUps: "drain_all" });
  expect(runs.continue({ run: first.id })).toMatchObject({ action: "stop", reason: "gate_pending" });
  expect(store.getIssue(finding.id).checkoutAgent).toBeNull();
});

it("parks ineligible findings without waiting", () => {
  const { runs, start, child, finding } = scopeFixture();
  const run = runs.start({ ...start, followUps: "drain_all" });
  store.checkoutIssue(finding.id, "peer");
  store.updateIssue(child.id, { status: "done" });
  expect(runs.continue({ run: run.id })).toMatchObject({ reason: "scope_empty", detail: {
    followUps: { parked: [{ issueId: finding.id, why: "not_eligible" }] },
  } });
});
