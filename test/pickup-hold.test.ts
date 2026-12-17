import { afterAll, expect, it } from "vitest";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

const repo = "5eed0000-0000-4000-8000-000000000387";
const hold = { owner: "Reviewer", action: "Confirm cost" };
const resolve = { pickupHold: null, comment: "Cost approved" };
const fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
const a = fleet.machine("author");
const store = a.store;
afterAll(() => fleet.close());

it("respects a binding hold on an approved child and keeps the original approval", () => {
  const root = store.createIssue({ title: "Review", kind: "epic" });
  const { id } = store.createIssue({ title: "Cost", parent: root.id, status: "todo", assignee: "Team" });
  store.queue().enqueue(id, {}, "Reviewer");
  store.gateIssue(root.id, { owner: "Reviewer" });
  store.approveGate(root.id, { children: [id] });
  store.updateIssue(id, { pickupHold: hold }, "Reviewer");
  expect(store.queue().effectiveQueue().rows[0]).toMatchObject({ eligibility: "blocked", detail: { pickupHold: hold } });
  expect(() => store.createIssue({ title: "Unexpected child", parent: id })).toThrow(/hold/);
  const other = store.createIssue({ title: "Other" });
  expect(() => store.updateIssue(other.id, { parent: id })).toThrow(/hold/);
  expect(store.inbox().blocked.some(i => i.id === id)).toBe(true);
  expect(() => store.checkoutIssue(id, "Team", ["todo"], { overrideReason: "order only", stealIfIdleSeconds: 0 })).toThrow(/Confirm cost/);
  expect(() => store.updateIssue(id, { status: "in_progress" })).toThrow(/hold/);
  expect(() => store.updateIssue(id, { pickupHold: null })).toThrow(/resolution/);
  expect(() => store.updateIssue(id, { pickupHold: hold })).toThrow(/hold/);
  expect(store.getIssue(id)).toMatchObject({ status: "todo", pickupHold: hold, checkoutAgent: null });
  store.updateIssue(id, resolve, "Reviewer");
  expect(store.listComments(id).at(-1)?.body).toBe("Cost approved");
  expect(store.listEvents(0, 200).filter(e => e.issueId === id && e.kind.startsWith("pickup_hold")).map(e => e.kind))
    .toEqual(["pickup_hold_set", "pickup_hold_resolved"]);
  expect(store.checkoutIssue(id, "Team").checkoutAgent).toBe("Team");
  expect(() => store.updateIssue(id, { pickupHold: hold })).toThrow(/claim/);
});

it("keeps ordinary blocks nonbinding and dependencies independent of a hold", () => {
  const normal = store.createIssue({ title: "Normal", status: "blocked", unblockOwner: "Team", unblockAction: "Review" });
  expect(store.checkoutIssue(normal.id, "Team").unblockOwner).toBeNull();
  const leaf = store.createIssue({ title: "Dependency" });
  store.setBlockedBy(leaf.id, [normal.id]);
  store.updateIssue(leaf.id, { pickupHold: hold });
  store.updateIssue(leaf.id, resolve);
  expect(() => store.checkoutIssue(leaf.id, "Team")).toThrow(/block/i);
});

it("replicates both decisions to a second client", async () => {
  const { id } = store.createIssue({ title: "Remote client" });
  store.updateIssue(id, { pickupHold: hold });
  await a.sync();
  const b = fleet.machine("reader");
  await b.sync();
  expect(b.store.getIssue(id).pickupHold).toEqual(hold);
  expect(() => b.store.checkoutIssue(id, "Remote")).toThrow(/Reviewer/);
  store.updateIssue(id, resolve);
  await a.sync();
  await b.sync();
  expect(b.store.getIssue(id).pickupHold).toBeUndefined();
  expect(b.store.checkoutIssue(id, "Remote").checkoutAgent).toBe("Remote");
});
