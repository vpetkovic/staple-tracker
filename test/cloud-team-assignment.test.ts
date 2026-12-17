import { expect, it } from "vitest";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

it.each([false, true])("an offline claim cannot overwrite explicit reassignment (takeover %s)", async takeover => {
  const repo = "5eed0000-0000-4000-8000-000000000388";
  const fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  try {
    const a = fleet.machine("a");
    const { id } = a.store.createIssue({ title: "Team assignment", assignee: "Team A" });
    a.store.setSetting("queue.preserveAssignee", true);
    if (takeover) a.store.checkoutIssue(id, "Initial");
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();
    expect(b.store.getSetting("queue.preserveAssignee")).toBe(true);
    a.use();
    a.store.checkoutIssue(id, "Worker", undefined, takeover ? { stealIfIdleSeconds: 0 } : {});
    b.use();
    b.store.updateIssue(id, { assignee: "Team C" });
    await b.sync();
    await a.sync();
    a.store.releaseIssue(id, "Worker");
    await a.sync();
    await b.sync();
    for (const machine of [a, b]) {
      expect(machine.store.getIssue(id)).toMatchObject({ assignee: "Team C", checkoutAgent: null });
    }
  } finally {
    fleet.close();
  }
});
