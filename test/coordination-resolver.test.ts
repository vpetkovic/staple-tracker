import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as hubReads from "../src/core/hub-read.js";
import * as workspaceOpens from "../src/core/open.js";
import { ticketCoordination } from "../src/core/coordination/resolver.js";
import { tx } from "../src/core/db.js";
import { insertEvent } from "../src/core/event-log.js";
import { dismissAttention, workspaceAttention } from "../src/core/attention.js";
import { Hub } from "../src/core/hub.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import { editSource } from "../src/core/sources.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { runCliAsync, startMcpClient } from "./fixtures/contract-support.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-gates-"));
  process.env.STAPLE_HOME = home;
});
afterEach(() => {
  delete process.env.STAPLE_HOME;
  rmSync(home, { recursive: true, force: true });
});

function setup(producerKind: "task" | "epic" = "task") {
  const app = initWorkspace({ global: true, slug: "app" });
  const store = app.store;
  const { store: lib, dbPath: libPath } = initWorkspace({ global: true, slug: "lib" });
  const hub = Hub.open();
  for (const ws of [store, lib]) ws.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const task = store.createIssue({ title: "Consume the SDK" });
  const api = lib.createIssue({ title: "Ship SDK", kind: producerKind });
  const link = (type: "blocks" | "contract" | "may-affect", producer = api.identifier) =>
    store.relation("set", { producer, consumer: task.id, type });
  const row = () => store.queue().effectiveQueue().rows.find(r => r.issueId === task.id)!;
  const close = () => { hub.close(); lib.db.close(); if (store.db.isOpen) store.db.close(); };
  return { store, lib, hub, task, api, link, row, close, libPath, db: app.dbPath };
}

it.each(["CLI", "MCP"])("reports Ready again once after a portable blocker closes through %s", async surface => {
  const { store, lib, hub, task, api, link, row, close } = setup();
  try {
    link("blocks");
    const ready = () => workspaceAttention(store).filter(item => item.kind === "unblocked");
    expect(row().eligibility).toBe("blocked");
    expect(ready()).toEqual([]);
    if (surface === "CLI") {
      const result = await runCliAsync(["done", api.identifier, "--ws", lib.slug, "--json"], { STAPLE_HOME: home, STAPLE_AGENT: "sam" });
      expect(result.status, result.stderr).toBe(0);
    } else {
      const mcp = await startMcpClient({ home, cwd: home, agent: "sam" });
      try {
        const result = await mcp.call("update_task", { ws: lib.slug, ref: api.identifier, status: "cancelled" });
        expect(result.isError).not.toBe(true);
      } finally { await mcp.close(); }
    }
    expect(row().eligibility).toBe("eligible");
    expect(ready()).toMatchObject([{ ref: task.identifier }]);
    expect(hub.listCrossLinks()).toEqual([]);
    hub.notifyResolved(lib.slug, api.identifier);
    // A synced relation can later overlap an existing hub link.
    hub.db.prepare(`INSERT INTO cross_links (blocker_ws, blocker_identifier, blocked_ws, blocked_identifier, type, created_at)
      VALUES ('lib', ?, 'app', ?, 'blocks', ?)`).run(api.identifier, task.identifier, new Date().toISOString());
    hub.notifyResolved(lib.slug, api.identifier);
    expect(ready()).toMatchObject([{ ref: task.identifier }]);
    expect(store.listEvents(0).filter(event => event.kind === "cross_blockers_resolved")).toMatchObject([
      { issueId: task.id, payload: { crossBlockers: [{ identifier: api.identifier, workspace: lib.slug }] } },
    ]);
    expect(hub.listHubEvents().filter(event => event.kind === "cross_blockers_resolved")).toHaveLength(1);
  } finally { close(); }
});

it.each(["producer", "consumer"])("keeps a dismissed close through a %s renumber but reports a new close", endpoint => {
  const { store, lib, hub, task, api, link, close } = setup();
  try {
    link("blocks");
    const ready = () => workspaceAttention(store).filter(item => item.kind === "unblocked");
    const notify = () => hub.notifyResolved(lib.slug, lib.getIssue(api.id).identifier);
    const counts = () => [
      store.listEvents(0).filter(event => event.kind === "cross_blockers_resolved").length,
      hub.listHubEvents().filter(event => event.kind === "cross_blockers_resolved").length,
    ];
    lib.updateIssue(api.id, { status: "done" });
    notify();
    const key = ready()[0]!.key;
    dismissAttention(store, key, "sam");
    if (endpoint === "producer") moveIdentifier(lib.db, api.id, "LIB-71");
    else moveIdentifier(store.db, task.id, "APP-82");
    expect(ready()).toEqual([]);
    notify();
    expect(counts()).toEqual([1, 1]);
    expect(ready()).toEqual([]);

    lib.updateIssue(api.id, { status: "todo" });
    lib.updateIssue(api.id, { status: "done" });
    notify();
    expect(counts()).toEqual([2, 2]);
    expect(ready()).toMatchObject([{ ref: store.getIssue(task.id).identifier }]);
    expect(ready()[0]!.key).not.toBe(key);
  } finally { close(); }
});

it.each(["unchanged", "renumbered"])("does not replay a dismissed pre-upgrade closure on %s tickets", mode => {
  const { store, lib, hub, task, api, close } = setup();
  try {
    hub.addCrossLink(api.identifier, task.identifier);
    const done = lib.updateIssue(api.id, { status: "done" });
    const digest = createHash("sha256").update(`${api.identifier}@${done.completedAt}`).digest("hex").slice(0, 32);
    store.recordCrossBlockersResolved(task.id, [{ identifier: api.identifier, workspace: lib.slug }],
      `cross_blockers_resolved:${task.identifier}:${digest}`);
    const event = store.listEvents(0).find(item => item.kind === "cross_blockers_resolved")!;
    store.journaled(() => insertEvent(store.db, {
      kind: "attention_dismissed", issueId: task.id, payload: { key: `unblocked/${task.identifier}@${event.seq}` },
    }));
    if (mode === "renumbered") {
      hub.followIdentifierMoves(lib.slug, [moveIdentifier(lib.db, api.id, "LIB-70")!]);
      hub.followIdentifierMoves(store.slug, [moveIdentifier(store.db, task.id, "APP-83")!]);
    }
    const notify = () => hub.notifyResolved(lib.slug, lib.getIssue(api.id).identifier);
    const ready = () => workspaceAttention(store).filter(item => item.kind === "unblocked");
    const events = () => store.listEvents(0).filter(item => item.kind === "cross_blockers_resolved");
    notify();
    expect(events()).toHaveLength(1);
    expect(ready()).toEqual([]);
    lib.updateIssue(api.id, { status: "todo" });
    lib.updateIssue(api.id, { status: "done" });
    notify();
    expect(events()).toHaveLength(2);
    expect(ready()).toHaveLength(1);
  } finally { close(); }
});

it("honors a dismissal saved with the old ticket number after renumbering", () => {
  const { store, lib, hub, task, api, link, close } = setup();
  try {
    link("blocks");
    lib.updateIssue(api.id, { status: "done" });
    hub.notifyResolved(lib.slug, api.identifier);
    const event = store.listEvents(0).find(item => item.kind === "cross_blockers_resolved")!;
    store.journaled(() => insertEvent(store.db, {
      kind: "attention_dismissed", issueId: task.id, payload: { key: `unblocked/${task.identifier}@${event.seq}` },
    }));
    moveIdentifier(store.db, task.id, "APP-54");
    expect(workspaceAttention(store).filter(item => item.kind === "unblocked")).toEqual([]);
  } finally { close(); }
});

it("holds Ready again behind an ancestor gate until the child is released", () => {
  const { store, lib, hub, api, close } = setup();
  try {
    const parent = store.createIssue({ title: "Ship app", kind: "epic" });
    const child = store.createIssue({ title: "Upgrade SDK", parent: parent.id });
    store.relation("set", { producer: api.identifier, consumer: child.id, type: "blocks" });
    store.gateIssue(parent.id, { owner: "sam" }, "builder");
    lib.updateIssue(api.id, { status: "done" });
    hub.notifyResolved(lib.slug, api.identifier);
    const eligibility = () => store.queue().effectiveQueue().rows.find(row => row.issueId === child.id)?.eligibility;
    const ready = () => workspaceAttention(store).filter(item => item.kind === "unblocked");
    expect(eligibility()).toBe("gated");
    expect(ready()).toEqual([]);
    store.approveGate(parent.id, {}, "sam");
    expect(eligibility()).toBe("eligible");
    expect(ready()).toMatchObject([{ ref: child.identifier }]);
  } finally { close(); }
});

it("notifies consumers of both nested epics when CLI done lands their last child", async () => {
  const { store, lib, hub, task, api, link, row, close } = setup("epic");
  try {
    const group = lib.createIssue({ title: "Packages", kind: "epic", parent: api.id });
    const leaf = lib.createIssue({ title: "Publish", parent: group.id });
    const second = store.createIssue({ title: "Check packages" });
    link("blocks");
    store.relation("set", { producer: group.identifier, consumer: second.id, type: "blocks" });
    expect(row().eligibility).toBe("blocked");
    const result = await runCliAsync(["done", leaf.identifier, "--ws", lib.slug, "--json"], { STAPLE_HOME: home, STAPLE_AGENT: "sam" });
    expect(result.status, result.stderr).toBe(0);
    expect(row().eligibility).toBe("eligible");
    expect(workspaceAttention(store).filter(item => item.kind === "unblocked").map(item => item.ref).sort())
      .toEqual([task.identifier, second.identifier]);
    expect(hub.listHubEvents().filter(event => event.kind === "cross_blockers_resolved")).toHaveLength(2);
  } finally { close(); }
});

it("only fans out derived cancellation after commit and discards rolled-back savepoints", () => {
  const { store, lib, hub, api, link, db, close } = setup("epic");
  const other = initWorkspace({ global: true, slug: "other" }).store;
  const opens = vi.spyOn(workspaceOpens, "openWorkspace");
  const notify = vi.spyOn(Hub.prototype, "notifyResolved");
  try {
    const leaf = lib.createIssue({ title: "Publish", parent: api.id });
    link("blocks");
    const cancel = () => lib.updateIssue(leaf.id, { status: "cancelled" });
    const abort = () => { cancel(); throw new Error("abort"); };
    expect(() => tx(lib.db, abort)).toThrow("abort");
    tx(lib.db, () => expect(() => tx(lib.db, abort)).toThrow("abort"));
    expect(notify).not.toHaveBeenCalled();
    opens.mockClear();
    tx(lib.db, () => {
      cancel();
      expect(notify).not.toHaveBeenCalled();
    });
    expect(opens.mock.calls).toEqual([[db]]);
    expect(workspaceAttention(store).filter(item => item.kind === "unblocked")).toHaveLength(1);
    expect(hub.listHubEvents()).toHaveLength(1);
  } finally { notify.mockRestore(); opens.mockRestore(); other.db.close(); close(); }
});

it("notifies when approval completes a producer whose children have landed", () => {
  const { store, lib, api, link, row, close } = setup("epic");
  try {
    const leaf = lib.createIssue({ title: "Publish", parent: api.id });
    link("blocks");
    lib.gateIssue(api.id, { owner: "sam" }, "builder");
    lib.updateIssue(leaf.id, { status: "done" });
    expect(row().eligibility).toBe("blocked");
    lib.approveGate(api.id, {}, "sam");
    expect(row().eligibility).toBe("eligible");
    expect(workspaceAttention(store).filter(item => item.kind === "unblocked")).toHaveLength(1);
  } finally { close(); }
});

it("matches the producer repository and current issue UUID and opens only its hard dependents for writes", () => {
  const { store, lib, hub, task, api, link, db, close } = setup();
  const other = initWorkspace({ global: true, slug: "other" }).store;
  const opens = vi.spyOn(workspaceOpens, "openWorkspace");
  try {
    link("blocks");
    const twin = other.createIssue({ title: "Same ID elsewhere", status: "done" }, { id: api.id });
    const unrelated = store.createIssue({ title: "Already clear" });
    store.relation("set", { producer: twin.identifier, consumer: unrelated.id, type: "blocks" });
    store.relation("set", { producer: api.identifier, consumer: unrelated.id, type: "may-affect" });
    moveIdentifier(lib.db, api.id, "LIB-51");
    moveIdentifier(lib.db, lib.createIssue({ title: "Number reused", status: "done" }).id, api.identifier);
    lib.updateIssue(api.id, { status: "done" });
    opens.mockClear();
    hub.notifyResolved(lib.slug, api.identifier);
    expect(opens).not.toHaveBeenCalled();
    // A stale handle under the consumer slug must not receive the event.
    hub.notifyResolved(lib.slug, "LIB-51", new Map([[store.slug, other]]));
    expect(opens.mock.calls).toEqual([[db]]);
    expect(workspaceAttention(store).filter(item => item.kind === "unblocked")).toMatchObject([{ ref: task.identifier }]);
    expect(hub.listCrossLinks()).toEqual([]);
  } finally { opens.mockRestore(); other.db.close(); close(); }
});

it("waits for the last portable blocker, local blocker and contract before showing Ready again", () => {
  const { store, lib, hub, task, api, link, close } = setup();
  try {
    const second = lib.createIssue({ title: "Publish packages" });
    const local = store.createIssue({ title: "Build app" });
    const source = lib.createIssue({ title: "Schema" });
    link("blocks");
    link("blocks", second.identifier);
    link("contract", source.identifier);
    const ready = () => workspaceAttention(store).filter(item => item.kind === "unblocked");
    const stores = new Map([[store.slug, store], [lib.slug, lib]]);
    lib.updateIssue(api.id, { status: "done" });
    hub.notifyResolved(lib.slug, api.identifier, stores);
    expect(store.listEvents(0).filter(event => event.kind === "cross_blockers_resolved")).toEqual([]);
    lib.addStatus({ id: "shipped", category: "done" });
    lib.updateIssue(second.id, { status: "shipped" });
    hub.notifyResolved(lib.slug, second.identifier, stores);
    expect(ready()).toEqual([]);
    store.setBlockedBy(task.id, [local.id]);
    editSource(lib, source.id, { action: "agree", definition: { kind: "manual", name: "SDK" } }, "sam");
    expect(ready()).toEqual([]);
    store.updateIssue(local.id, { status: "done" });
    expect(ready()).toMatchObject([{ ref: task.identifier }]);
  } finally { close(); }
});

it("enforces a portable hard gate by UUID and resolves by the producer's categories", () => {
  const { store, lib, hub, task, api, link, row, close } = setup();
  try {
    link("blocks");
    moveIdentifier(lib.db, api.id, "LIB-51");
    moveIdentifier(lib.db, lib.createIssue({ title: "Unrelated", status: "done" }).id, api.identifier);
    store.setSetting("labs.coordination", false, "sam", { via: "settings" });
    expect(row()).toMatchObject({ eligibility: "blocked", reason: expect.stringContaining("LIB-51 in lib") });
    expect(ticketCoordination(store, task).coordination).toMatchObject({ dependencies: "Waiting", waitingOn: ["LIB-51"] });
    expect(store.inbox().blocked).toMatchObject([{ unresolvedBlockers: ["LIB-51"] }]);
    expect(hub.crossBlockersWithTitles(task.identifier)).toMatchObject([{ identifier: "LIB-51", title: api.title, resolved: false }]);
    expect(() => store.checkoutIssue(task.id, "bot")).toThrow(/LIB-51/);
    expect(() => store.updateIssue(task.id, { status: "in_progress", assignee: "bot" })).toThrow(expect.objectContaining({
      message: expect.stringContaining("LIB-51"),
      detail: { blockers: [], crossBlockers: [{ identifier: "LIB-51", workspace: "lib", status: api.status, unresolvable: false }] },
    }));
    lib.addStatus({ id: "shipped", category: "done" });
    lib.updateIssue(api.id, { status: "shipped" });
    expect(row().eligibility).toBe("eligible");
    expect(hub.crossBlockersOf(task.identifier)).toMatchObject([{ identifier: "LIB-51", resolved: true }]);
    expect(store.checkoutIssue(task.id, "bot").checkoutAgent).toBe("bot");
  } finally { close(); }
});

it("does not gate advisory links, even when offline, or list contracts as hard blockers", () => {
  const { store, lib, hub, task, link, row, close } = setup();
  try {
    const goal = store.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Works"] });
    store.milestones().editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: task.identifier }, "sam");
    link("may-affect");
    link("may-affect", store.createIssue({ title: "Local advisory" }).id);
    const source = lib.createIssue({ title: "Contract" });
    link("contract", source.identifier);
    expect(row().reason).toContain("Contract " + source.identifier);
    expect(hub.crossBlockersOf(task.identifier)).toEqual([]);
    expect(store.inbox().blocked).toMatchObject([{ unresolvedBlockers: [] }]);
    editSource(lib, source.id, { action: "agree", definition: { kind: "manual", name: "SDK" } }, "sam");
    expect(row().eligibility).toBe("eligible");
    store.relation("remove", { producer: source.identifier, consumer: task.id, type: "contract" });
    hub.unregister("lib");
    expect(store.crossBlockers().get(task.identifier)).toBeUndefined();
    expect(row().eligibility).toBe("eligible");
    expect(store.checkoutIssue(task.id, "bot").checkoutAgent).toBe("bot");
  } finally { close(); }
});

it("holds missing workspaces, even after the prefix and number are reused", () => {
  const { store, hub, task, api, link, row, close } = setup();
  try {
    link("blocks");
    hub.unregister("lib");
    const other = initWorkspace({ global: true, slug: "library" }).store;
    try {
      expect(other.createIssue({ title: "Different", status: "done" }).identifier).toBe(api.identifier);
      expect(hub.crossBlockersWithTitles(task.identifier)).toMatchObject([{ missing: "workspace", resolved: false }]);
      expect(row().eligibility).toBe("blocked");
      expect(ticketCoordination(store, task).coordination).toMatchObject({ dependencies: "Waiting", waitingOn: [api.identifier] });
      expect(() => store.checkoutIssue(task.id, "bot")).toThrow(/cannot be resolved/);
      store.checkoutIssue(task.id, "sam", undefined, { overrideReason: "Verified offline" });
      expect(store.listEvents(0).filter(e => e.kind === "cross_blocker_overridden")).toHaveLength(1);
    } finally { other.db.close(); }
  } finally { close(); }
});

it("retains legacy blockers when the consumer database is unreadable", () => {
  const { store, hub, task, api, db, close } = setup();
  try {
    hub.addCrossLink(api.identifier, task.identifier);
    store.db.close();
    writeFileSync(db, "not a sqlite database");
    expect(hub.crossBlockersOf(task.identifier)).toMatchObject([{ identifier: api.identifier, resolved: false }]);
  } finally { close(); }
});

it("skips unrelated legacy producers when checking a claim for withdrawn agreements", () => {
  const { store, hub, task, api, libPath, close } = setup();
  const reads = vi.spyOn(hubReads, "openReadOnly");
  try {
    store.checkoutIssue(task.id, "bot");
    hub.addCrossLink(api.identifier, store.createIssue({ title: "Another consumer" }).identifier);
    reads.mockClear();
    expect(workspaceAttention(store).filter(item => item.kind === "agreement_revoked")).toEqual([]);
    expect(reads).not.toHaveBeenCalledWith(libPath);
  } finally { reads.mockRestore(); close(); }
});

it("omits coordination on an untyped ticket when Labs is off", () => {
  const { store, task, close } = setup();
  try {
    store.setSetting("labs.coordination", false, "sam", { via: "settings" });
    expect(ticketCoordination(store, task)).toStrictEqual({ crossBlockers: [] });
  } finally { close(); }
});

it("counts a hard gate only once when a legacy link and a synced link overlap", () => {
  const { store, lib, hub, task, api, link, close } = setup();
  try {
    link("blocks");
    hub.db.prepare(`INSERT INTO cross_links (blocker_ws, blocker_identifier, blocked_ws, blocked_identifier, type, created_at)
      VALUES ('lib', ?, 'app', ?, 'blocks', ?)`).run(api.identifier, task.identifier, new Date().toISOString());
    expect(store.inbox().blocked).toMatchObject([{ unresolvedBlockers: [api.identifier] }]);
    expect(hub.crossBlockersOf(task.identifier)).toHaveLength(1);
    const source = lib.createIssue({ title: "Contract" });
    link("contract", source.identifier);
    lib.updateIssue(api.id, { status: "cancelled" });
    hub.notifyResolved(lib.slug, api.identifier);
    const ready = () => workspaceAttention(store).filter(item => item.kind === "unblocked");
    expect(ready()).toEqual([]);
    editSource(lib, source.id, { action: "agree", definition: { kind: "manual", name: "SDK" } }, "sam");
    expect(ready()).toMatchObject([{ ref: task.identifier }]);
  } finally { close(); }
});

it("keeps a portable hold visible without a hub and leaves the consumer database untouched", () => {
  const { store, task, link, close } = setup();
  try {
    link("blocks");
    const before = store.db.prepare("SELECT total_changes() AS n").get();
    const missing = join(home, "no-hub");
    const view = ticketCoordination(store, task, { home: missing });
    expect(view.coordination?.dependencies).toBe("Waiting");
    expect(view.crossBlockers).toMatchObject([{ missing: "workspace", resolved: false }]);
    expect(store.db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
  } finally { close(); }
});

it("locks coordination writes per owner while stored contracts still control pickup", () => {
  const { store, lib, task, api, link, row, close } = setup();
  try {
    const goal = store.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Ship"] });
    const ms = store.milestones();
    link("contract");
    store.resetSetting("labs.coordination", "sam", { via: "settings" });
    const off = (ws: string) => expect.objectContaining({
      code: "feature_off", detail: expect.objectContaining({ ws, flag: "coordination" }),
    });
    const before = ms.get(goal.id);
    for (const write of [
      () => ms.addReferences(goal.id, [{ ref: api.identifier, issueId: api.id }], before.revision, "sam"),
      () => ms.addMember(goal.id, task.id, { reference: true }, "sam"),
      () => ms.editCheckpoint(goal.id, { action: "add", ticket: api.identifier, checkpoint: 1 }, "sam"),
      () => ms.editStream(goal.id, { action: "add", workspace: "app", name: "Client" }, "sam"),
      () => ms.markCriterion(goal.id, 1, { verdict: "met", criterionId: "stale", evidence: ["Checked"] }, "sam"),
      () => store.relation("remove", { producer: api.identifier, consumer: task.id, type: "contract" }),
      () => link("may-affect"),
    ]) expect(write).toThrow(off("app"));
    expect(ms.get(goal.id)).toEqual(before);
    expect(ms.addMember(goal.id, task.id, {}, "sam").members).toMatchObject([{ issueId: task.id }]);
    expect(row().eligibility).toBe("blocked");
    expect(ticketCoordination(store, task).coordination).toMatchObject({
      dependencies: "Waiting", waitingOn: [], contracts: [expect.stringContaining(api.identifier)],
    });
    expect(() => store.checkoutIssue(task.id, "bot")).toThrow(/contract/i);
    expect(() => store.updateIssue(task.id, { status: "in_progress", assignee: "bot" })).toThrow(/contract/i);
    editSource(lib, api.id, { action: "agree", definition: { kind: "manual", name: "SDK" } }, "sam");
    lib.resetSetting("labs.coordination", "sam", { via: "settings" });
    expect(() => editSource(lib, api.id, { action: "revoke", reason: "Changed" }, "sam")).toThrow(off("lib"));
    expect(row().eligibility).toBe("eligible");
    expect(store.checkoutIssue(task.id, "bot").checkoutAgent).toBe("bot");
  } finally { close(); }
});

it("keeps held and finished work clear when agreement is withdrawn, but holds a restart", () => {
  const { store, lib, task, api, link, close } = setup();
  try {
    link("contract");
    const coordination = () => ticketCoordination(store, store.getIssue(task.id)).coordination;
    editSource(lib, api.id, { action: "agree", definition: { kind: "manual", name: "SDK" } }, "sam");
    store.checkoutIssue(task.id, "bot");
    editSource(lib, api.id, { action: "revoke", reason: "Schema changed" }, "sam");
    expect(coordination()).toMatchObject({ execution: "Running", dependencies: "Clear", waitingOn: [],
      contracts: [expect.stringContaining("Schema changed")] });
    store.updateIssue(task.id, { status: "in_review" });
    expect(coordination()).toMatchObject({ execution: "Running", dependencies: "Waiting" });
    store.updateIssue(task.id, { status: "done" });
    expect(coordination()).toMatchObject({ execution: "Done", dependencies: "Clear" });
    store.updateIssue(task.id, { status: "cancelled" });
    expect(coordination()).toMatchObject({ execution: "Stopped", dependencies: "Clear" });
  } finally { close(); }
});

it("distinguishes a human block from a parent awaiting approval", () => {
  const { store, task, close } = setup();
  try {
    const blocked = store.updateIssue(task.id, { status: "blocked", unblockOwner: "Sam", unblockAction: "Approve" });
    expect(ticketCoordination(store, blocked).coordination).toMatchObject({ dependencies: "Blocked", waitingOn: [] });
    const parent = store.createIssue({ title: "Rollout" });
    store.createIssue({ title: "Child", parent: parent.id });
    const gated = store.gateIssue(parent.id, { owner: "Sam" });
    expect(ticketCoordination(store, gated).coordination).toMatchObject({ execution: "Running", dependencies: "Clear" });
  } finally { close(); }
});

it.each([true, false])("keeps CLI, get_task, the agent pane and ticket detail in agreement on mixed gates (coordination %s)", async enabled => {
  const { store, lib, hub, task, api, link, close } = setup();
  const ui = startUiServer({ hub: true, port: 0 });
  const listening = once(ui.server, "listening");
  const mcp = await startMcpClient({ home, cwd: home, agent: "sam" });
  try {
    await listening;
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const get = async (route: string) => (await fetch("http://127.0.0.1:" + address.port + "/api/" + route +
      "?ws=app&ref=" + task.identifier, { headers: { "x-staple-token": ui.token } })).json();
    const local = store.createIssue({ title: "Build app" });
    store.setBlockedBy(task.id, [local.id]);
    const legacy = lib.createIssue({ title: "Legacy gate" });
    hub.addCrossLink(legacy.identifier, task.identifier);
    link("blocks");
    const contract = lib.createIssue({ title: "Interface" });
    link("contract", contract.identifier);
    link("may-affect", lib.createIssue({ title: "Docs" }).identifier);
    if (!enabled) store.resetSetting("labs.coordination", "sam", { via: "settings" });
    const getTask = (await mcp.client.listTools()).tools.find(tool => tool.name === "get_task");
    expect(getTask?.description).toContain("waitingOn");
    expect(getTask?.description).toContain("contracts");
    const result = await mcp.call("get_task", { ws: "app", ref: task.identifier });
    const agent = await get("agent-context");
    expect(agent).toEqual(result.structuredContent);
    const expected = {
      coordination: { execution: "Not started", dependencies: "Waiting",
        waitingOn: [local.identifier, legacy.identifier, api.identifier], contracts: [expect.stringContaining(contract.identifier)] },
      crossBlockers: [{ identifier: legacy.identifier }, { identifier: api.identifier }],
    };
    expect(agent).toMatchObject(expected);
    expect(await get("issue")).toMatchObject(expected);
    const show = await runCliAsync(["show", task.identifier, "--ws", "app", "--json"], { STAPLE_HOME: home });
    expect(JSON.parse(show.stdout)).toMatchObject(expected);
    lib.updateIssue(legacy.id, { status: "cancelled" });
    lib.updateIssue(api.id, { status: "done" });
    store.updateIssue(local.id, { status: "done" });
    expect(await get("issue")).toMatchObject({ coordination: { waitingOn: [], dependencies: "Waiting" } });
    editSource(lib, contract.id, { action: "agree", definition: { kind: "manual", name: "SDK" } }, "sam");
    store.checkoutIssue(task.id, "bot");
    expect(await get("issue")).toMatchObject({ coordination: { execution: "Running", dependencies: "Clear", contracts: [] } });
    store.updateIssue(task.id, { status: "done" });
    expect(await get("issue")).toMatchObject({ coordination: { execution: "Done" } });
  } finally { await mcp.close(); ui.close(); close(); }
}, 30_000);

it.each([true, false])("refreshes an idle poll for hub-only link changes (hub mode %s)", async hubMode => {
  const { hub, task, api, db, close } = setup();
  const ui = startUiServer({ hub: hubMode, db, port: 0, discoverPullRequests: false });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const poll = async () => (await fetch("http://127.0.0.1:" + address.port + "/api/poll",
      { headers: { "x-staple-token": ui.token } })).json() as Promise<{ fingerprint: string; registryVersion?: string }>;
    const before = await poll();
    expect(await poll()).toEqual(before);
    hub.addCrossLink(api.identifier, task.identifier);
    const linked = await poll();
    expect(linked.registryVersion).toBe(before.registryVersion);
    expect(linked.fingerprint).not.toBe(before.fingerprint);
    expect(await poll()).toEqual(linked);
    hub.removeCrossLink(api.identifier, task.identifier);
    const removed = await poll();
    expect(removed.fingerprint).not.toBe(linked.fingerprint);
    if (!hubMode) {
      process.env.STAPLE_HOME = join(home, "other-home");
      try {
        expect((await poll()).fingerprint).not.toBe(removed.fingerprint);
      } finally { process.env.STAPLE_HOME = home; }
    }
  } finally { ui.close(); close(); }
});

it.each(["blocks", "contract", "legacy"] as const)("refreshes a single workspace for a %s producer commit only while linked", async type => {
  const { lib, store, api, task, hub, link, db, close } = setup();
  const ui = startUiServer({ hub: false, db, port: 0, discoverPullRequests: false });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const poll = async () => {
      const res = await fetch("http://127.0.0.1:" + address.port + "/api/poll", { headers: { "x-staple-token": ui.token } });
      expect(res.status).toBe(200);
      return ((await res.json()) as { fingerprint: string }).fingerprint;
    };
    const idle = await poll();
    lib.updateIssue(api.id, { title: "No dependency yet" });
    expect(await poll()).toBe(idle);
    if (type === "legacy") {
      hub.addCrossLink(api.identifier, task.identifier);
      // A read-only server can encounter a hub that predates repository IDs.
      hub.db.exec("ALTER TABLE workspaces RENAME COLUMN repository_id TO old_id");
    } else link(type);
    const waiting = await poll();
    expect(await poll()).toBe(waiting);
    if (type === "contract") editSource(lib, api.id, { action: "agree", definition: { kind: "manual", name: "SDK" } }, "sam");
    else lib.updateIssue(api.id, { status: "done" });
    const cleared = await poll();
    expect(cleared).not.toBe(waiting);
    expect(await poll()).toBe(cleared);
    if (type === "legacy") {
      hub.db.exec("ALTER TABLE workspaces RENAME COLUMN old_id TO repository_id");
      hub.removeCrossLink(api.identifier, task.identifier);
    } else store.relation("remove", { producer: api.identifier, consumer: task.id, type });
    const removed = await poll();
    lib.updateIssue(api.id, { title: "No longer a dependency" });
    expect(await poll()).toBe(removed);
  } finally { ui.close(); close(); }
});

it("wakes wait on a portable producer commit alone", async () => {
  const { lib, task, api, link, close } = setup();
  try {
    link("blocks");
    const wait = () => runCliAsync(["wait", task.identifier, "--ws", "app", "--timeout", "6", "--interval", "50", "--json"], { STAPLE_HOME: home });
    const [answer] = await Promise.all([wait(), delay(1000).then(() => lib.updateIssue(api.id, { status: "done" }))]);
    expect(answer.status, answer.stderr).toBe(0);
    expect(JSON.parse(answer.stdout).waitedMs).toBeGreaterThan(100);
  } finally { close(); }
}, 15_000);
