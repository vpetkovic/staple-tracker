import { expect, it } from "vitest";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

it("syncs a recall beneath a released subtree without re-gating its sibling", async () => {
  const repo = "5eed0000-0000-4000-8000-000000000389";
  const fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  try {
    const a = fleet.machine("a");
    const { id: root } = a.store.createIssue({ title: "Parent" });
    const group = a.store.createChild(root, { title: "Group" }).id;
    const child = a.store.createChild(group, { title: "First" }).id;
    const sibling = a.store.createChild(group, { title: "Second" }).id;
    a.store.gateIssue(root, { owner: "Reviewer" });
    a.store.approveGate(root, { children: [group] });
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();
    expect(b.store.queuedBy(child)).toBeNull();
    a.use();
    a.store.recallGate(root, [child], "Reviewer");
    await a.sync();
    await b.sync();
    expect(b.store.queuedBy(child)?.owner).toBe("Reviewer");
    expect(b.store.queuedBy(sibling)).toBeNull();
    b.store.approveGate(root, { children: [child] });
    await b.sync();
    await a.sync();
    expect(a.store.queuedBy(child)).toBeNull();
  } finally {
    fleet.close();
  }
});
