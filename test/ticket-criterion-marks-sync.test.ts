/**
 * Marks on a ticket's criteria replicate as a milestone's do (design/sync.md, "What
 * synchronizes"): the field `criterion<n>` of the `milestone` entity under the ticket's id, so
 * the client apply, the service's fold and a snapshot already carry them. Every device is real
 * (`fixtures/sync-machines.ts`), against the fake service that folds the log as the Worker does.
 */
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { workspaceAttention } from "../src/core/attention.js";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { snapshotToInput } from "../src/core/cloud/apply.js";
import { localInventory, workspaceHoldings } from "../src/core/cloud/seed.js";
import type { SnapshotEntity } from "../src/core/cloud/wire.js";
import { markCriterion } from "../src/core/criterion-marks.js";
import { openWorkspace } from "../src/core/workspace.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";

const REPO = "5eed0000-0000-4000-8000-000000000878";
const CRITERIA = ["Tests pass", "Docs written", "Released"];
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 3));

let fleet: Fleet | null = null;
let joined = 0;
afterEach(() => {
  fleet?.close();
  fleet = null;
});

async function world(): Promise<{ a: Machine; b: Machine; ticket: string }> {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
  const a = fleet.machine("a");
  a.use();
  const ticket = a.store.createIssue({ title: "Receipts", acceptanceCriteria: CRITERIA }).id;
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  return { a, b, ticket };
}

async function sync(...machines: Machine[]): Promise<void> {
  for (const machine of machines) {
    machine.use();
    await machine.sync();
  }
}

const mark = (machine: Machine, ticket: string, position: number, verdict: "met" | "unmet", actor: string) => {
  machine.use();
  return markCriterion(machine.store, ticket, position, { verdict, evidence: [`${actor} looked`] }, actor);
};

/** What each device, one that joins now from the snapshot included, shows on the ticket. */
async function everywhere(ticket: string, ...machines: Machine[]): Promise<Array<string | null>> {
  const fresh = fleet!.machine(`fresh-${(joined += 1)}`);
  await sync(fresh);
  const shown = [...machines, fresh].map((machine) => {
    machine.use();
    return JSON.stringify(machine.store.context(ticket).criteriaMarks ?? null);
  });
  expect(new Set(shown).size, shown.join("\n")).toBe(1);
  const writer = stateOf(machines[0]!.db);
  expect([...machines.slice(1), fresh].flatMap((machine) => differences(machine.label, writer, stateOf(machine.db)))).toEqual([]);
  const read = JSON.parse(shown[0]!) as { criteria: Array<{ verdict: string }> } | null;
  return read?.criteria.map((criterion) => criterion.verdict) ?? [];
}

/** Milestone dates and members a device keeps for the ticket: marking one writes none. */
const milestoneRows = (machine: Machine, ticket: string) =>
  machine.db.prepare("SELECT issue_id FROM milestone_meta WHERE issue_id = ? UNION ALL SELECT issue_id FROM milestone_members WHERE milestone_id = ?").all(ticket, ticket);

describe("marks on a ticket's criteria replicate", () => {
  for (const first of ["a", "b"] as const) {
    it(`two devices judging different criteria at once both land, whichever syncs first (${first})`, async () => {
      const { a, b, ticket } = await world();
      await tick();
      mark(a, ticket, 1, "met", "alice");
      await tick();
      mark(b, ticket, 2, "unmet", "bob");
      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      expect([...listConflicts(a.db), ...listConflicts(b.db)]).toEqual([]);
      expect(await everywhere(ticket, a, b)).toEqual(["met", "unmet", "unknown"]);
      // Syncing again brings nothing new.
      await sync(a, b);
      expect(await everywhere(ticket, a, b)).toEqual(["met", "unmet", "unknown"]);
    });
  }

  it("two devices judging the same criterion at once keep a conflict, and the decision reaches every device", async () => {
    const { a, b, ticket } = await world();
    await tick();
    mark(a, ticket, 1, "met", "alice");
    await tick();
    mark(b, ticket, 1, "unmet", "bob");
    await sync(a, b, a);
    const open = listConflicts(a.db);
    expect(open.map(({ entity, entityId, field }) => ({ entity, entityId, field }))).toEqual([{ entity: "milestone", entityId: ticket, field: "criterion1" }]);
    a.use();
    // What waits on a person names the ticket, not the entity the mark travels as.
    expect(workspaceAttention(a.store).filter((row) => row.kind === "cloud_conflict")).toMatchObject([
      { ref: a.store.getIssue(ticket).identifier, title: "Receipts" },
    ]);
    resolveConflict(a.db, { id: open[0]!.id, choice: "remote", actor: "vp" });
    await sync(a, b, a);
    expect(await everywhere(ticket, a, b)).toEqual(["unmet", "unknown", "unknown"]);
    for (const machine of [a, b]) expect(milestoneRows(machine, ticket), machine.label).toEqual([]);
    // And the next mark, which says no time for the entity, leaves a later joiner with the same rows.
    await tick();
    mark(b, ticket, 2, "met", "bob");
    await sync(b, a);
    expect(await everywhere(ticket, a, b)).toEqual(["unmet", "met", "unknown"]);
  });

  it("a ticket that was a milestone for a while keeps one history on every device", async () => {
    const { a, b, ticket } = await world();
    await tick();
    a.use();
    a.store.updateIssue(ticket, { kind: "milestone" }, "alice");
    a.store.milestones().markCriterion(ticket, 1, { verdict: "met", evidence: ["seen"] }, "alice");
    a.store.updateIssue(ticket, { kind: "task" }, "alice");
    await sync(a, b);
    await tick();
    mark(b, ticket, 2, "unmet", "bob");
    await sync(b, a);
    expect(await everywhere(ticket, a, b)).toEqual(["met", "unmet", "unknown"]);
  });

  it("a mark on a criterion another device removed is reported cleared on every device", async () => {
    const { a, b, ticket } = await world();
    await tick();
    mark(b, ticket, 3, "met", "bob");
    await tick();
    a.use();
    a.store.updateIssue(ticket, { removeCriteria: [3] }, "alice");
    await sync(a, b, a);
    expect(await everywhere(ticket, a, b)).toEqual(["unknown", "unknown"]);
    a.use();
    expect(a.store.context(ticket).criteriaMarks!.cleared).toEqual([
      { criterion: "Released", verdict: "met", markedBy: "bob", markedAt: expect.any(String), reason: "removed" },
    ]);
  });

  it("a mark judged while another device edits the criteria lands on its own words", async () => {
    const { a, b, ticket } = await world();
    await tick();
    mark(b, ticket, 3, "met", "bob");
    await tick();
    a.use();
    a.store.updateIssue(ticket, { removeCriteria: [1] }, "alice");
    await sync(a, b, a);
    expect(await everywhere(ticket, a, b)).toEqual(["unknown", "met"]);
  });

  it("a criteria edit moves the marks on every device", async () => {
    const { a, b, ticket } = await world();
    mark(a, ticket, 1, "met", "alice");
    mark(a, ticket, 3, "unmet", "alice");
    await sync(a, b);
    b.use();
    b.store.updateIssue(ticket, { removeCriteria: [1] }, "bob");
    await sync(b, a);
    expect(await everywhere(ticket, a, b)).toEqual(["unknown", "unmet"]);
    for (const machine of [a, b]) expect(milestoneRows(machine, ticket), machine.label).toEqual([]);
  });

  it("marks made before the workspace connected are seeded as marks and nothing more", async () => {
    fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
    const prepared = fleet.prepare("a");
    process.env.STAPLE_HOME = prepared.home;
    const before = openWorkspace(join(prepared.dir, ".staple", "staple.db"));
    const ticket = before.store.createIssue({ title: "Offline", acceptanceCriteria: CRITERIA }).id;
    const markedAt = markCriterion(before.store, ticket, 2, { verdict: "met", evidence: ["seen"] }, "alice").criteria[1]!.markedAt;
    // The seed sends it as the marker's, at the time it was made.
    expect(localInventory(before.store.db, "2030-01-01T00:00:00.000Z").find((entity) => entity.entityId === ticket && entity.entity === "milestone"))
      .toMatchObject({ actor: "alice", at: markedAt, payload: { criterion2: { verdict: "met" } } });
    // And what connecting says it will upload counts it.
    const held = workspaceHoldings(before.store.db);
    before.store.db.close();
    const a = fleet.connect("a", prepared);
    const { seed } = await a.sync();
    expect(held.summary).toBe("3 issues, 1 milestone");
    expect(seed!.uploadedByEntity).toMatchObject({ issue: 3, milestone: 1 });
    expect(held.total).toBe(seed!.uploadedByEntity.issue! + seed!.uploadedByEntity.milestone!);
    const b = fleet.machine("b");
    await b.sync();
    expect(milestoneRows(b, ticket)).toEqual([]);
    expect(await everywhere(ticket, a, b)).toEqual(["unknown", "met", "unknown"]);
  });

  it("a restore to a backup from before a mark removes it on every device", async () => {
    const { a, b, ticket } = await world();
    a.use();
    await setBackupConsent(a.home, REPO, true, { fetchImpl: fleet!.server.fetch });
    const backupId = (await createBackup(a.home, REPO, null, { fetchImpl: fleet!.server.fetch })).backupId;
    await tick();
    mark(a, ticket, 1, "met", "alice");
    await sync(a, b);
    a.use();
    await restoreFromBackup(a.db, a.home, REPO, backupId, { fetchImpl: fleet!.server.fetch });
    await sync(a, b, a, b);
    expect(await everywhere(ticket, a, b)).toEqual([]);
  });
});

/** What a joining device takes from the fold for when a milestone last changed. */
describe("a milestone's time beside marks that carry none", () => {
  const at = (day: number) => `2026-10-0${day}T00:00:00.000Z`;
  const joined = (writes: Record<string, [seq: number, day: number]>) =>
    snapshotToInput(
      {
        entity: "milestone", entityId: "m", version: 3, deletedAt: null, lastSeq: 9, verb: "update",
        state: Object.fromEntries(Object.keys(writes).map((field) => [field, field === "updatedAt" ? at(1) : null])),
        fieldWrites: Object.fromEntries(Object.entries(writes).map(([field, [seq, day]]) => [field, { baseVersion: 1, opId: field, at: at(day), seq }])),
      } as SnapshotEntity,
      at(9),
    );

  it("stands through a later mark, and gives way to a later date of an older build by that write's time", () => {
    expect(joined({ updatedAt: [1, 1], criterion1: [3, 3] }).payload).toHaveProperty("updatedAt", at(1));
    const dated = joined({ updatedAt: [1, 1], targetDate: [2, 2], criterion1: [3, 3] });
    expect(dated.payload).not.toHaveProperty("updatedAt");
    expect(dated.lastWriteAt).toBe(at(2));
  });
});
