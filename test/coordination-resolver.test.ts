import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ticketCoordination } from "../src/core/coordination/resolver.js";
import { workspaceAttention } from "../src/core/attention.js";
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

function setup() {
  const app = initWorkspace({ global: true, slug: "app" });
  const store = app.store;
  const lib = initWorkspace({ global: true, slug: "lib" }).store;
  const hub = Hub.open();
  for (const ws of [store, lib]) ws.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const task = store.createIssue({ title: "Consume the SDK" });
  const api = lib.createIssue({ title: "Ship SDK" });
  const link = (type: "blocks" | "contract" | "may-affect", producer = api.identifier) =>
    store.relation("set", { producer, consumer: task.id, type });
  const row = () => store.queue().effectiveQueue().rows.find(r => r.issueId === task.id)!;
  const close = () => { hub.close(); lib.db.close(); store.db.close(); };
  return { store, lib, hub, task, api, link, row, close, db: app.dbPath };
}

it("enforces a portable hard gate by UUID and resolves by the producer's categories", () => {
  const { store, lib, hub, task, api, link, row, close } = setup();
  try {
    link("blocks");
    moveIdentifier(lib.db, api.id, "LIB-51");
    moveIdentifier(lib.db, lib.createIssue({ title: "Unrelated", status: "done" }).id, api.identifier);
    store.setSetting("labs.coordination", false, "sam", { via: "settings" });
    expect(row()).toMatchObject({ eligibility: "blocked", reason: expect.stringContaining("LIB-51 in lib") });
    expect(store.inbox().blocked).toMatchObject([{ unresolvedBlockers: ["LIB-51"] }]);
    expect(hub.crossBlockersWithTitles(task.identifier)).toMatchObject([{ identifier: "LIB-51", title: api.title, resolved: false }]);
    expect(() => store.checkoutIssue(task.id, "bot")).toThrow(/LIB-51/);
    expect(() => store.updateIssue(task.id, { status: "in_progress", assignee: "bot" })).toThrow(/LIB-51/);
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

it("keeps CLI, get_task, the agent pane and ticket detail in agreement on mixed gates", async () => {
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
    expect((await poll()).fingerprint).not.toBe(linked.fingerprint);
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
