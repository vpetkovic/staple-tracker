import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Hub } from "../src/core/hub.js";
import { moveIdentifier, withRenumberAcknowledged } from "../src/core/identifier-moves.js";
import { ticketConnections } from "../src/core/coordination/connections.js";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, toolPayload } from "./fixtures/contract-support.js";

let home: string;
beforeEach(() => { home = process.env.STAPLE_HOME = mkdtempSync(join(tmpdir(), "relate-")); });
afterEach(() => { delete process.env.STAPLE_HOME; rmSync(home, { recursive: true, force: true }); });

function setup() {
  const appWorkspace = initWorkspace({ global: true, slug: "app" });
  const sdkWorkspace = initWorkspace({ global: true, slug: "sdk" });
  const app = appWorkspace.store;
  const sdk = sdkWorkspace.store;
  for (const store of [app, sdk]) store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const ticket = app.createIssue({ title: "Ship app" });
  const api = sdk.createIssue({ title: "Publish SDK" });
  const goal = sdk.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Works offline", "Ships"] });
  sdk.milestones().addMember(goal.id, ticket.identifier, {}, "sam");
  return { app, sdk, peers: [appWorkspace, sdkWorkspace], sdkPath: sdkWorkspace.dbPath, ticket, api, goal,
    close: () => { app.db.close(); sdk.db.close(); } };
}

it("offers four behaviour questions and routes verified-with to the milestone workspace", async () => {
  const { ticket, goal, sdk, app, close } = setup();
  const cli = (...args: string[]) => runCliAsync(["link", ...args, "--json"], { STAPLE_HOME: home, STAPLE_AGENT: "sam" });
  try {
    const guide = await cli("--questions");
    expect(guide.status, guide.stderr).toBe(0);
    expect(JSON.parse(guide.stdout).map((q: { type: string }) => q.type)).toEqual(["blocks", "contract", "verified-with", "may-affect"]);
    expect((await cli("--questions", "--type", "contract")).status).toBe(2);
    expect((await cli(ticket.identifier, goal.identifier, "--checkpoint", "1")).status).toBe(2);
    const args = [ticket.identifier, goal.identifier, "--type", "verified-with", "--checkpoint", "1"];
    expect(JSON.parse((await cli(...args, "--check")).stdout)).toMatchObject({ existing: null, changed: false });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toBeUndefined();
    expect(JSON.parse((await cli(...args)).stdout)).toMatchObject({ changed: true, type: "verified-with" });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toMatchObject([{ issueId: ticket.id, checkpoint: 1 }]);
    expect(app.checkoutIssue(ticket.id, "bot").checkoutAgent).toBe("bot");
    expect(JSON.parse((await cli(...args, "--remove")).stdout)).toMatchObject({ changed: true });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toBeUndefined();
  } finally { close(); }
}, 30_000);

it("documents and writes each behaviour via link_tasks, refusing invalid checkpoint combinations", async () => {
  const { ticket, goal, api, sdk, app, close } = setup();
  const client = await startMcpClient({ home, cwd: home, agent: "sam" });
  try {
    const tool = (await client.client.listTools()).tools.find(t => t.name === "link_tasks");
    expect(tool?.description).toContain("How does it depend");
    for (const text of ["cannot start", "interface is agreed", "verified together", "may need a re-check"]) expect(tool?.description).toContain(text);
    const call = (type: string, extra = {}) => client.call("link_tasks", { ws: "app", producer: api.identifier, consumer: ticket.identifier, type, ...extra });
    expect((await call("blocks", { checkpoint: 1 })).isError).toBe(true);
    expect((await call("verified-with")).isError).toBe(true);
    expect((await call("related")).isError).toBe(true);
    expect(toolPayload(await call("blocks"))).toMatchObject({ changed: true });
    expect(toolPayload(await call("contract", { replace: "blocks" }))).toMatchObject({ existing: "blocks", changed: true });
    expect(toolPayload(await call("may-affect", { replace: "contract" }))).toMatchObject({ changed: true });
    const target = { ws: "sdk", producer: ticket.identifier, consumer: goal.identifier, checkpoint: 2 };
    expect(toolPayload(await call("verified-with", target))).toMatchObject({ changed: true });
    expect(toolPayload(await call("verified-with", target))).toMatchObject({ changed: false });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toMatchObject([{ checkpoint: 2, issueId: ticket.id }]);
    app.setSetting("labs.coordination", false, "sam", { via: "settings" });
    expect((await call("may-affect", { action: "remove" })).isError).toBe(true);
  } finally { await client.close(); close(); }
}, 20_000);

it("reads both directions and stable checkpoint choices in Connections", async () => {
  const { app, sdk, goal, ticket, api, close } = setup();
  const ui = startUiServer({ hub: true, port: 0 });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const get = async (ws: string, ref: string) => {
      const res = await fetch("http://127.0.0.1:" + address.port + "/api/connections?ws=" + ws + "&ref=" + ref,
        { headers: { "x-staple-token": ui.token } });
      expect(res.status).toBe(200);
      return res.json();
    };
    const pair = { producer: api.identifier, consumer: ticket.id, type: "may-affect" };
    app.relation("set", pair);
    const first = await get("app", ticket.id);
    expect(first).toMatchObject({ incoming: [{ type: "may-affect", workspace: "sdk", identifier: api.identifier, title: api.title, issueId: api.id }], checkpoints: [
      { text: "Works offline", linked: false, workspace: "sdk" }, { text: "Ships", linked: false },
    ] });
    expect(await get("sdk", api.id)).toMatchObject({ outgoing: [{ type: "may-affect", identifier: ticket.identifier }] });
    const cp = first.checkpoints[0].criterionId;
    sdk.updateIssue(goal.id, { acceptanceCriteria: ["Ships", "Works offline"] });
    sdk.relation("set", { producer: ticket.identifier, consumer: goal.id, type: "verified-with", checkpoint: cp });
    expect((await get("app", ticket.id)).checkpoints[1]).toMatchObject({ linked: true, criterionId: cp, text: "Works offline" });
    sdk.milestones().removeMember(goal.id, ticket.identifier, {}, "sam");
    expect((await get("app", ticket.id)).checkpoints).toMatchObject([
      { linked: true, selectable: false, criterionId: cp, text: "Works offline" },
    ]);
    expect(() => app.relation("set", { ...pair, type: "blocks", checkpoint: 1 })).toThrow(/checkpoint/i);
    moveIdentifier(sdk.db, api.id, "SDK-91");
    const replacement = sdk.createIssue({ title: "Different ticket" });
    moveIdentifier(sdk.db, replacement.id, api.identifier);
    expect((await get("app", ticket.id)).incoming).toMatchObject([{ identifier: "SDK-91", title: api.title }]);
    const hub = Hub.open();
    try { hub.unregister("sdk"); } finally { hub.close(); }
    expect((await get("app", ticket.id)).incoming).toMatchObject([{
      workspace: null, title: null, status: null, issueId: api.id, identifier: api.identifier,
    }]);
  } finally { ui.close(); close(); }
});

it("refuses stale producer identities and checkpoint IDs without changing either collection", () => {
  const { ticket, api, goal, app, sdk, close } = setup();
  try {
    const pair = { producer: api.identifier, consumer: ticket.id, type: "contract" };
    const checkpoint = { producer: ticket.identifier, consumer: goal.id, checkpoint: 1, type: "verified-with" };
    for (const action of ["check", "set"] as const) {
      expect(() => app.relation(action, { ...pair, expectedProducerId: ticket.id })).toThrow(/producer changed/);
      expect(() => sdk.relation(action, { ...checkpoint, expectedProducerId: api.id })).toThrow(/producer changed/);
    }
    const checked = sdk.relation("check", checkpoint);
    if (!("checkpoint" in checked)) throw new Error("Missing checkpoint ID");
    sdk.updateIssue(goal.id, { acceptanceCriteria: ["Offline mode"] });
    expect(() => sdk.relation("set", { ...checkpoint, checkpoint: checked.checkpoint })).toThrow(/changed, relink/);
    expect(() => sdk.relation("set", { ...checkpoint, replace: "blocks" })).toThrow(/cannot replace/);
    expect(sdk.milestones().get(goal.id).checkpointLinks).toBeUndefined();
    expect(app.relation("check", pair).existing).toBeNull();
    sdk.setSetting("labs.coordination", false, "sam", { via: "settings" });
    expect(() => sdk.relation("set", checkpoint)).toThrow(/coordination/i);
  } finally { close(); }
});

it("previews a link over MCP without triggering a post-write sync and syncs actual edits", async () => {
  const { ticket, api, app, close } = setup();
  const loader = new URL("../node_modules/tsx/dist/loader.mjs", import.meta.url);
  const spy = new URL("./fixtures/relate-post-write.ts", import.meta.url);
  const client = await startMcpClient({ home, cwd: home, agent: "sam", env: {
    NODE_OPTIONS: `--import ${loader.href} --import ${spy.href}`,
  } });
  try {
    const link = { producer: api.identifier, consumer: ticket.id, type: "contract" };
    const call = async (action: string) => toolPayload(await client.call("link_tasks", { ws: "app", ...link, action }));
    const writes = join(home, "post-writes");
    expect(await call("check")).toMatchObject({ changed: false, existing: null });
    expect(existsSync(writes)).toBe(false);
    expect(app.relation("check", link).existing).toBeNull();
    expect(await call("set")).toMatchObject({ changed: true });
    expect(await call("check")).toMatchObject({ changed: false, existing: "contract" });
    expect(await call("remove")).toMatchObject({ changed: true });
    expect(readFileSync(writes, "utf8")).toBe("app\napp\n");
    expect(app.relation("check", link).existing).toBeNull();
  } finally { await client.close(); close(); }
}, 30_000);

it("removes a link to a reworded checkpoint by saved ID from the CLI without touching a new link", async () => {
  const { ticket, goal, sdk, close } = setup();
  try {
    const link = { producer: ticket.identifier, consumer: goal.id, type: "verified-with", checkpoint: 1 };
    const old = sdk.relation("set", link);
    if (!("checkpoint" in old)) throw new Error("No checkpoint");
    sdk.updateIssue(goal.id, { acceptanceCriteria: ["New wording"] });
    sdk.relation("set", link);
    const result = await runCliAsync(["link", ticket.identifier, goal.identifier, "--type", "verified-with",
      "--checkpoint", old.checkpoint, "--remove", "--json"], { STAPLE_HOME: home, STAPLE_AGENT: "sam" });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ changed: true, existing: "verified-with", checkpoint: old.checkpoint });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toMatchObject([{ criterionText: "New wording" }]);
  } finally { close(); }
});

it("removes a checkpoint link over MCP when only the offline producer UUID is available", async () => {
  const { ticket, goal, sdk, close } = setup();
  const client = await startMcpClient({ home, cwd: home, agent: "sam" });
  try {
    const link = { producer: ticket.identifier, consumer: goal.id, type: "verified-with", checkpoint: 2 };
    sdk.relation("set", link);
    const hub = Hub.open();
    try { hub.unregister("app"); } finally { hub.close(); }
    const result = await client.call("link_tasks", { ws: "sdk", ...link, producer: ticket.id, action: "remove" });
    expect(toolPayload(result)).toMatchObject({ changed: true, issueId: ticket.id, existing: "verified-with" });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toBeUndefined();
  } finally { await client.close(); close(); }
}, 20_000);

it("identifies malformed checkpoint arguments on both command surfaces", async () => {
  const { ticket, goal, close } = setup();
  const client = await startMcpClient({ home, cwd: home, agent: "sam" });
  try {
    const result = await runCliAsync(["link", ticket.identifier, goal.identifier, "--type", "verified-with",
      "--checkpoint", "0", "--json"], { STAPLE_HOME: home, STAPLE_AGENT: "sam" });
    expect.soft(cliEnvelope(result).message).toMatch(/checkpoint/i);
    const invalid = await client.call("link_tasks", { ws: "sdk", producer: ticket.identifier,
      consumer: goal.id, type: "verified-with", checkpoint: "1" });
    expect(mcpEnvelope(invalid).message).toMatch(/checkpoint/i);
  } finally { await client.close(); close(); }
}, 20_000);

it("keeps local checkpoint numbers usable and checks the saved identity before removing", () => {
  const { sdk, api, ticket, goal, close } = setup();
  try {
    const link = { producer: api.identifier.split("-")[1], consumer: goal.id, type: "verified-with", checkpoint: 1 };
    sdk.relation("set", link);
    expect(() => sdk.relation("remove", { ...link, expectedProducerId: ticket.id })).toThrow(/producer changed/);
    expect(() => sdk.relation("remove", { ...link, checkpoint: 3 })).toThrow(/current checkpoint/);
    expect(sdk.relation("remove", link)).toMatchObject({ changed: true, issueId: api.id });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toBeUndefined();
  } finally { close(); }
});

it("refuses an ambiguous saved checkpoint ticket across repositories", () => {
  const { sdk, ticket, api, goal, close } = setup();
  try {
    const link = { consumer: goal.id, type: "verified-with", checkpoint: 1 };
    sdk.relation("set", { ...link, producer: ticket.identifier });
    sdk.relation("set", { ...link, producer: api.identifier });
    // Simulate a second repository that has synced a link using the same issue UUID.
    sdk.db.prepare("UPDATE milestone_checkpoint_links SET issue_id = ? WHERE issue_id = ?").run(ticket.id, api.id);
    expect(() => sdk.relation("remove", { ...link, producer: ticket.id })).toThrow(/several workspaces/i);
    expect(sdk.milestones().get(goal.id).checkpointLinks).toHaveLength(2);
    sdk.relation("remove", { ...link, producer: ticket.identifier });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toMatchObject([{ identifier: api.identifier }]);
  } finally { close(); }
});

it("reports only one change if another connection adds the checkpoint just before the write", () => {
  const { sdk, sdkPath, ticket, goal, close } = setup();
  const other = openWorkspace(sdkPath).store;
  try {
    const link = { consumer: goal.id, producer: ticket.identifier, type: "verified-with", checkpoint: 1 };
    const transact = sdk.journaled.bind(sdk);
    // Let a second connection win the write lock, deterministically, without timers.
    vi.spyOn(sdk, "journaled").mockImplementationOnce(fn => {
      expect(other.relation("set", link)).toMatchObject({ existing: null, changed: true });
      return transact(fn);
    });
    expect(sdk.relation("set", link)).toMatchObject({ existing: "verified-with", changed: false });
    expect(sdk.milestones().get(goal.id).checkpointLinks).toHaveLength(1);
  } finally { other.db.close(); close(); }
});

it("recognizes a legacy link after the checkpoint moves to a different position", () => {
  const { sdk, ticket, goal, close } = setup();
  try {
    const pair = { consumer: goal.id, producer: ticket.identifier, type: "verified-with" };
    sdk.relation("set", { ...pair, checkpoint: 1 });
    sdk.db.prepare("UPDATE milestone_checkpoint_links SET criterion_id = 'legacy'").run();
    sdk.updateIssue(goal.id, { acceptanceCriteria: ["Ships", "Works offline"] });
    for (const action of ["check", "set"] as const) {
      expect(sdk.relation(action, { ...pair, checkpoint: 2 })).toMatchObject({ existing: "verified-with", changed: false });
    }
    expect(sdk.milestones().get(goal.id).checkpointLinks).toMatchObject([{ criterionId: "legacy", checkpoint: 2 }]);
  } finally { close(); }
});

it("refuses a different foreign ticket taking the same number between lookup and checkpoint write", () => {
  const { app, sdk, ticket, goal, close } = setup();
  try {
    const replacement = app.createIssue({ title: "Replacement" });
    const ms = sdk.milestones();
    const edit = ms.editCheckpoint.bind(ms);
    vi.spyOn(ms, "editCheckpoint").mockImplementationOnce((...args) => {
      moveIdentifier(app.db, ticket.id, "APP-90");
      moveIdentifier(app.db, replacement.id, ticket.identifier);
      return withRenumberAcknowledged(true, () => edit(...args));
    });
    expect(() => sdk.relation("set", { consumer: goal.id, producer: ticket.identifier,
      expectedProducerId: ticket.id, type: "verified-with", checkpoint: 1 })).toThrow(/ticket changed/i);
    expect(ms.get(goal.id).checkpointLinks).toBeUndefined();
  } finally { close(); }
});

it("offers local milestone checkpoints and honors the foreign milestone's Labs setting", () => {
  const { app, sdk, peers, ticket, goal, close } = setup();
  try {
    const local = app.createIssue({ title: "Launch", kind: "milestone", acceptanceCriteria: ["Installs"] });
    app.milestones().addMember(local.id, ticket.id, {}, "sam");
    sdk.relation("set", { producer: ticket.identifier, consumer: goal.id, type: "verified-with", checkpoint: 1 });
    const choices = () => ticketConnections(app, ticket.id, peers).checkpoints;
    expect(choices()).toMatchObject([
      { workspace: "app", text: "Installs", selectable: true },
      { workspace: "sdk", text: "Works offline", selectable: true, linked: true },
      { workspace: "sdk", text: "Ships", selectable: true },
    ]);
    sdk.setSetting("labs.coordination", false, "sam", { via: "settings" });
    expect(choices()).toMatchObject([
      { workspace: "app", text: "Installs", selectable: true },
      { workspace: "sdk", text: "Works offline", selectable: false, linked: true },
    ]);
  } finally { close(); }
});

it("keeps both directions scoped to the repository when a third workspace has the same issue ID", () => {
  const { app, sdk, peers, api, ticket, close } = setup();
  const mirror = initWorkspace({ global: true, slug: "mirror" });
  try {
    const copy = mirror.store.createIssue({ title: "Unrelated copy" });
    mirror.store.db.prepare("UPDATE issues SET id = ? WHERE id = ?").run(api.id, copy.id);
    app.relation("set", { producer: api.identifier, consumer: ticket.id, type: "may-affect" });
    const all = [...peers, mirror];
    expect(ticketConnections(app, ticket.id, all).incoming).toMatchObject([{ workspace: "sdk", title: api.title }]);
    expect(ticketConnections(sdk, api.id, all).outgoing).toMatchObject([{ workspace: "app", issueId: ticket.id }]);
    expect(ticketConnections(mirror.store, api.id, all).outgoing).toEqual([]);
  } finally { mirror.store.db.close(); close(); }
});
