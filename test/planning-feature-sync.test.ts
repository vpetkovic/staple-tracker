import { expect, it } from "vitest";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";
import { asEarlierBuild } from "./fixtures/planning-hidden.js";
import { defaultHorizonId } from "../src/core/plan.js";
import { settingsMoved } from "../src/core/cloud/apply.js";
import type { Machine } from "./fixtures/sync-machines.js";

const horizons = (machine: Machine) => {
  machine.use();
  return machine.store.plan().view().horizons.map((horizon) => ({ id: horizon.id, name: horizon.name }));
};

it("a repository an earlier build never set up gets planning on every device, from the first one that opens it", async () => {
  const repo = "5eed0000-0000-4000-8000-000000000462";
  const fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  try {
    const a = fleet.machine("a");
    // An earlier build's device: its records go up, and no plan with them.
    a.store.db.prepare("DELETE FROM issues").run();
    a.store.db.prepare("DELETE FROM workspace_kinds WHERE id IN ('idea', 'milestone')").run();
    a.store.db.prepare("DELETE FROM sync_outbox").run();
    settingsMoved(a.store.db, true);
    a.store.createIssue({ title: "Larkspur seed" });
    await asEarlierBuild(() => a.sync());
    // This build on B: set up as it opens, and the setup travels.
    const b = fleet.machine("b");
    await b.sync();
    expect(b.store.planningOn()).toBe(true);
    const idea = b.store.plan().capture({ title: "Larkspur launch" }, "worker");
    await b.sync();
    a.use(); await a.sync();
    expect(a.store.plan().view().ideas.map((row) => row.id)).toContain(idea.id);
    expect(horizons(a)).toEqual(horizons(b));
  } finally { fleet.close(); }
});

for (const legacyFold of [false, true]) it(`two devices that set up before hearing of each other converge to Now and Next in fold mode ${legacyFold}`, async () => {
  const repo = "5eed0000-0000-4000-8000-000000000031";
  const server = new FakeSyncServer({ repositoryId: repo }); server.legacyFold = legacyFold;
  const fleet = new Fleet(server, repo);
  try {
    const a = fleet.machine("a"); a.store.createIssue({ title: "Larkspur seed" }); await a.sync();
    const b = fleet.machine("b"); await b.sync();
    a.use(); a.store.createIssue({ title: "Larkspur offline task" });
    await a.sync(); await b.sync(); await a.sync();
    for (const machine of [a, b]) expect(horizons(machine).map((horizon) => horizon.name)).toEqual(["Now", "Next"]);
    expect(horizons(b)).toEqual(horizons(a));
    const c = fleet.machine("c"); await c.sync(); expect(horizons(c)).toEqual(horizons(a));
  } finally { fleet.close(); }
});

it("a device joining a repository whose horizons predate stable ids gives up its untouched defaults, whatever their ids, and keeps one it used under its own name", async () => {
  const repo = "5eed0000-0000-4000-8000-000000000463";
  const fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  try {
    const a = fleet.machine("a");
    // A repository set up before default horizons had stable ids: the same names, other ids.
    const older = { Now: "0ld00000-0000-4000-8000-00000000000a", Next: "0ld00000-0000-4000-8000-00000000000b" };
    a.db.exec("PRAGMA foreign_keys = OFF");
    for (const [name, id] of Object.entries(older)) {
      const stable = defaultHorizonId(repo, name);
      for (const [table, column] of [["issues", "id"], ["milestone_meta", "issue_id"], ["plan_members", "milestone_id"], ["events", "issue_id"]] as const) {
        a.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(id, stable);
      }
    }
    a.db.exec("PRAGMA foreign_keys = ON");
    await a.sync();
    expect(horizons(a)).toEqual([{ id: older.Now, name: "Now" }, { id: older.Next, name: "Next" }]);

    // B set itself up before joining, and scheduled an idea on its own Now.
    const prepared = fleet.prepare("b");
    const b = fleet.connect("b", prepared);
    const mine = b.store.plan().capture({ title: "Passkeys", maturity: "exploring", horizon: defaultHorizonId(repo, "Now") }, "vp", { person: { via: "test" } });
    // Its Next took a random id, as one set up before the workspace had an identity does.
    const randomNext = "0ld00000-0000-4000-8000-0000000000bb";
    b.db.exec("PRAGMA foreign_keys = OFF");
    for (const [table, column] of [["issues", "id"], ["milestone_meta", "issue_id"], ["plan_members", "milestone_id"], ["events", "issue_id"]] as const) {
      b.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(randomNext, defaultHorizonId(repo, "Next"));
    }
    b.db.exec("PRAGMA foreign_keys = ON");
    await b.sync();
    // Its Next was untouched and is gone; its Now carries the person's idea, so it stays and is
    // sent, under a name of its own: a name names one horizon.
    expect(horizons(b).map((horizon) => horizon.id).sort()).toEqual([older.Now, older.Next, defaultHorizonId(repo, "Now")].sort());
    expect(horizons(b).find((horizon) => horizon.id === defaultHorizonId(repo, "Now"))?.name).toBe("Now (before joining)");
    expect(new Set(horizons(b).map((horizon) => horizon.name.toLowerCase())).size).toBe(3);
    a.use(); await a.sync();
    expect(horizons(a).map((horizon) => horizon.id).sort()).toEqual(horizons(b).map((horizon) => horizon.id).sort());
    expect(a.store.plan().view().ideas.map((row) => row.id)).toContain(mine.id);
    // A device that joins with nothing of its own ends with exactly the repository's.
    const c = fleet.machine("c"); await c.sync();
    expect(horizons(c).map((horizon) => horizon.id).sort()).toEqual(horizons(a).map((horizon) => horizon.id).sort());
  } finally { fleet.close(); }
});

it("a device joining a repository whose issues use an idea kind of their own sends no horizons, and planning stays unavailable everywhere", async () => {
  const repo = "5eed0000-0000-4000-8000-000000000464";
  const fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  try {
    const a = fleet.machine("a");
    // An earlier build's workspace that had its own "idea" kind, used for a ticket: no plan.
    a.store.db.prepare("DELETE FROM issues").run();
    a.store.db.prepare("DELETE FROM workspace_kinds WHERE id = 'milestone'").run();
    a.store.db.prepare("DELETE FROM sync_outbox").run();
    settingsMoved(a.store.db, true);
    const legacy = a.store.createIssue({ title: "An old idea ticket" });
    a.db.prepare("UPDATE issues SET kind = 'idea' WHERE id = ?").run(legacy.id);
    await a.sync();
    a.store.plan().upgradeRecords();
    expect(a.store.planningOn()).toBe(false);

    // B set itself up before joining, as every fresh device does.
    const b = fleet.machine("b");
    expect(b.store.planningOn()).toBe(true);
    await b.sync();
    expect(b.store.planningOn()).toBe(false);
    expect(b.db.prepare("SELECT COUNT(*) AS n FROM issues WHERE kind = 'milestone'").get()).toEqual({ n: 0 });
    a.use(); await a.sync();
    a.store.plan().upgradeRecords();
    expect(a.store.planningOn()).toBe(false);
    expect(a.db.prepare("SELECT title, kind FROM issues").all()).toEqual([{ title: "An old idea ticket", kind: "idea" }]);
  } finally { fleet.close(); }
});
