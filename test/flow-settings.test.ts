/**
 * The settings behind Settings → Flows: what the page may offer (`core/flow-settings.ts`), who a
 * change is recorded under, the two settings this section added on every surface, and the store's
 * refusals, which the page shows as they are.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { openDb } from "../src/core/db.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { readFlows, writeFlows } from "../src/core/flow-actions.js";
import { recordReview } from "../src/core/flow-evidence-store.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import { BUILT_IN_FLOW } from "../src/core/flow-resolution.js";
import { flowSettingChoices } from "../src/core/flow-settings.js";
import { parseFlow, serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import type { StapleError } from "../src/core/types.js";
import { openWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { buildAndReview } from "./flow-fixtures.js";

const PERSON = { via: "cli" } as const;
const SAM = { actor: "Sam", person: PERSON };

/** A flow of the workspace's own, published unless `draft`. */
function flow(store: WorkspaceStore, name: string, draft = false): string {
  const { id } = (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } }).flow;
  const revision = () => (readFlows(store, { action: "show", flow: id }) as { revision: string }).revision;
  writeFlows(store, { action: "draft", flow: id, stored: serializeFlow({ ...buildAndReview, name }), baseRevision: revision() }, SAM);
  if (!draft) writeFlows(store, { action: "publish", flow: id, note: "First", baseRevision: revision() }, SAM);
  return id;
}

describe("what Settings → Flows offers", () => {
  let store: WorkspaceStore;
  beforeEach(() => {
    const db = openDb(":memory:");
    migrateWorkspace(db);
    store = new WorkspaceStore(db, "orchard", "ORC");
  });

  it("offers Staple's own flow alone, with nothing changed, in a workspace nobody made a flow in", () => {
    const choices = flowSettingChoices(store);
    expect(choices.flows).toEqual([{ flowId: "staple-default", name: "Staple default", reason: null }]);
    expect(choices.changes).toEqual({});
  });

  it("offers each published flow, and none that has only a draft", () => {
    const published = flow(store, "Build and review");
    flow(store, "Half made", true);
    expect(flowSettingChoices(store).flows.map(({ flowId }) => flowId)).toEqual(["staple-default", published]);
  });

  it("keeps a flow a setting still names, and says why no ticket can follow it", () => {
    const gone = flow(store, "Bug fix");
    store.setSetting("flows.byKind", { bug: gone }, "Sam", PERSON);
    // What a device holds after another one removed the flow.
    store.db.prepare("UPDATE flows SET retired_at = ? WHERE id = ?").run(new Date().toISOString(), gone);
    expect(flowSettingChoices(store).flows).toContainEqual({ flowId: gone, name: "Bug fix", reason: "removed" });
    store.resetSetting("flows.byKind", "Sam", PERSON);
    expect(flowSettingChoices(store).flows).toHaveLength(1);
  });

  it("offers no flow set on a ticket that was voided, until the ticket is restored", () => {
    store.setSetting("labs.retraction", true, "Sam", PERSON);
    const { id } = store.createIssue({ title: "Export the report" });
    const own = flow(store, "For one ticket");
    const { revision } = readFlows(store, { action: "show", flow: own }) as { revision: string };
    writeFlows(store, { action: "scope", flow: own, scope: id, baseRevision: revision }, SAM);
    const offered = () => flowSettingChoices(store).flows.map(({ flowId }) => flowId);
    expect(offered()).toContain(own);
    store.voids().void(id, { reason: "made by mistake" }, "Sam", { person: PERSON });
    expect(offered()).not.toContain(own);
    store.voids().restore(id, "Sam", { person: PERSON });
    expect(offered()).toContain(own);
  });

  it("lists the gates each kind of stage takes, with the one no stage can be without marked", () => {
    const stages = Object.fromEntries(flowSettingChoices(store).stages.map(({ id, gates }) => [id, gates]));
    // A ticket passes through the start and stays at the end: neither has work to hold.
    expect(Object.keys(stages)).toEqual(["agent", "check", "review", "person"]);
    expect(stages.review!.filter(({ always }) => always).map(({ id }) => id)).toEqual(["worklog-current"]);
    expect(stages.review!.map(({ id }) => id)).toContain("independent-review");
    expect(stages.agent!.map(({ id }) => id)).not.toContain("independent-review");
    expect(stages.person!.some(({ always }) => always)).toBe(false);
  });

  it("says what a copy of Staple's own flow has where nothing is set", () => {
    const { id } = (writeFlows(store, { action: "duplicate", flow: "staple-default" }, { actor: "claude" }) as { flow: { id: string } }).flow;
    const { stored } = (readFlows(store, { action: "show", flow: id }) as { draft: { stored: string } }).draft;
    const starts = Object.fromEntries(flowSettingChoices(store).newFlow.map((field) => [field.key, field.default]));
    expect(starts).toEqual({ roundCap: 3, escalationOwner: "", merge: "person", independence: "session" });
    for (const [key, value] of Object.entries(starts)) expect(stored.replace(/\s/g, "")).toContain(`"${key}":${JSON.stringify(value)}`);
  });

  it("asks a new session to review in a copy of Staple's own flow, unless the workspace says otherwise", () => {
    const reviewers = () => {
      const { id } = (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } }).flow;
      const { stored } = (readFlows(store, { action: "show", flow: id }) as { draft: { stored: string } }).draft;
      return stored.match(/"independence":\s*"\w+"/g)!.map((each) => each.split(/[":\s]+/)[2]);
    };
    expect(store.getSetting("flows.defaultsForNew")).toEqual({ independence: "session" });
    expect(reviewers()).toEqual(["session"]);
    // A value that says nothing of it leaves it there.
    store.setSetting("flows.defaultsForNew", { roundCap: 5 }, "Sam", PERSON);
    expect(reviewers()).toEqual(["session"]);
    store.setSetting("flows.defaultsForNew", { independence: "none" }, "Sam", PERSON);
    expect(reviewers()).toEqual(["none"]);
    // Staple's own is what happens without a flow, where anyone may review.
    expect(BUILT_IN_FLOW.stored).toMatch(/"independence":\s*"none"/);
  });

  it("holds a copy to the independence its reviews ask for, with the gate that judges it", async () => {
    const copied = () => {
      const { id } = (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } }).flow;
      const flow = parseFlow((readFlows(store, { action: "show", flow: id }) as { draft: { stored: string } }).draft.stored);
      return { id, gates: Object.fromEntries(flow.stages.map((stage) => [stage.id, stage.gates.map(({ kind }) => kind)])) };
    };
    const { id, gates } = copied();
    expect(gates).toEqual({ start: [], work: ["worklog-current"], "in-review": ["worklog-current", "independent-review"], done: [], cancelled: [] });
    store.setSetting("flows.defaultsForNew", { independence: "provider" }, "Sam", PERSON);
    expect(copied().gates["in-review"]).toEqual(["worklog-current", "independent-review"]);
    // Anyone may review: there is nothing for the gate to judge.
    store.setSetting("flows.defaultsForNew", { independence: "none" }, "Sam", PERSON);
    expect(copied().gates["in-review"]).toEqual(["worklog-current"]);
    expect(BUILT_IN_FLOW.stored).not.toContain("independent-review");

    // Published as it was made, it takes no review that cannot be shown to come from another session.
    const { revision } = readFlows(store, { action: "show", flow: id }) as { revision: string };
    writeFlows(store, { action: "publish", flow: id, note: "First", baseRevision: revision, scope: "workspace" }, SAM);
    const ticket = store.createIssue({ title: "Export the report" }).id;
    store.checkoutIssue(ticket, "claude");
    writeCheckpoint(store, ticket, { done: "d", next: "n", filesTouched: "f" }, "claude");
    await recordOutcome(store, ticket, { outcome: "pass" }, { actor: "claude" });
    recordReview(store, ticket, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "claude");
    const refused = await recordOutcome(store, ticket, { outcome: "pass" }, { actor: "claude" }).then(() => null, (error: StapleError) => error);
    expect(refused?.message).toContain("1 gate is not met");
    expect(JSON.stringify(refused?.detail)).toContain('"independent-review"');
  });

  it("says who last changed a setting here, and nobody once a sync replaced the value", () => {
    store.setSetting("flows.rowCue", "every", "Kim", PERSON);
    store.setSetting("flows.rowCue", "never", "Sam", PERSON);
    store.setSetting("flows.floor", { review: ["review-recorded"] }, "Kim", PERSON);
    const { changes } = flowSettingChoices(store);
    expect(changes["flows.rowCue"]).toMatchObject({ by: "Sam", at: expect.stringMatching(/^\d{4}-/) });
    expect(changes["flows.floor"]?.by).toBe("Kim");
    // As a change from another device lands: the row, and no event of this device's.
    store.db.prepare("UPDATE meta SET value = ? WHERE key = 'setting:flows.floor'").run('{"v":1,"value":{"review":["independent-review"]}}');
    store.db.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'settings_revision'").run();
    expect(flowSettingChoices(store).changes["flows.floor"]).toBeUndefined();
    store.resetSetting("flows.rowCue", "Kim", PERSON);
    expect(flowSettingChoices(store).changes["flows.rowCue"]?.by).toBe("Kim");
    // Reset here, then set on another device: the reset is not who chose this.
    store.db.prepare("INSERT INTO meta (key, value) VALUES ('setting:flows.rowCue', ?)").run('{"v":1,"value":"every"}');
    store.db.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'settings_revision'").run();
    expect(flowSettingChoices(store).changes["flows.rowCue"]).toBeUndefined();
    // The settings of the prefix alone.
    store.setSetting("queue.policy", "strict", "Kim");
    expect(Object.keys(flowSettingChoices(store).changes)).toEqual([]);
    expect([...store.settingChanges("queue.").keys()]).toEqual(["queue.policy"]);
  });
});

describe("on every surface", () => {
  const WS = "orchard";
  let home: string;
  let ui: UiHandle;
  let origin: string;
  let mcp: McpHarness;
  const cli = (...args: string[]) => runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" });
  async function http(path: string, body?: object, from = origin) {
    const response = await fetch(`${origin}${path}`, {
      method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin: from, ...(from === origin ? { "x-staple-token": ui.token } : {}) }, body: body && JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  }
  const save = (key: string, value: unknown, from?: string) => http("/api/settings", { ws: WS, actor: "ui", target: "settings", ops: [{ op: "set", key, value }] }, from);
  const held = async (key: string) => (await http(`/api/settings?ws=${WS}`)).body.values[key].value;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "staple-flow-settings-"));
    process.env.STAPLE_HOME = home;
    const env = { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" };
    expect((await runCliAsync(["init", "--global", WS], env)).status).toBe(0);
    expect((await runCliAsync(["config", "set", "humanName", "Pat Example"], env)).status).toBe(0);
    ui = startUiServer({ port: 0, hub: true });
    await once(ui.server, "listening");
    origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
    mcp = await startMcpClient({ home, cwd: home, agent: "agent-x" });
  }, 60_000);
  afterAll(async () => {
    await mcp?.close();
    ui?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it.each([["flows.rowCue", "made", "every"], ["flows.offerBulkMove", true, false]] as const)("keeps %s for a person, and hands it to agents to read", async (key, fallback, value) => {
    const denied = { code: "validation", message: expect.stringContaining("Only a person") };
    const byAgent = await cli("settings", "set", key, String(value), "--json");
    expect(byAgent.status).toBe(2);
    expect(cliEnvelope(byAgent)).toMatchObject(denied);
    expect(mcpEnvelope(await mcp.call("set_setting", { ws: WS, key, value }))).toMatchObject(denied);
    // Over HTTP only the page writes: a caller that is not it is turned away before the store.
    expect(await save(key, value, "http://elsewhere.invalid")).toMatchObject({ status: 401 });
    expect(await held(key)).toBe(fallback);

    expect((await save(key, value)).status).toBe(200);
    expect(toolPayload(await mcp.call("get_setting", { ws: WS, key }))).toMatchObject({ key, value, source: "workspace" });
    expect((await http(`/api/flow-settings?ws=${WS}`)).body.changes[key].by).toBe("Pat Example");
    expect((await cli("settings", "set", key, String(fallback), "--person", "--json")).status).toBe(0);
    expect(await held(key)).toBe(fallback);
  });

  it("records who the page names, else this computer's person, else the page", async () => {
    const by = async () => (await http(`/api/flow-settings?ws=${WS}`)).body.changes["flows.rowCue"].by;
    const change = (actor: string, value: string) => http("/api/settings", { ws: WS, actor, target: "settings", ops: [{ op: "set", key: "flows.rowCue", value }] });
    await change("Kim", "never");
    expect(await by()).toBe("Kim");
    await change("ui", "every");
    expect(await by()).toBe("Pat Example");
    // The cost model is settings of the workspace too.
    expect((await http("/api/analytics/cost-model", { actor: "ui", home: WS, scenario: { mode: "solo", currency: "USD" } })).status).toBe(200);
    const { store } = openWorkspace(join(home, "workspaces", `${WS}.db`));
    expect(store.settingChanges("analytics.").get("analytics.scenario")?.by).toBe("Pat Example");
    store.db.close();
    updateConfig(home, { humanName: "" });
    await change("ui", "never");
    expect(await by()).toBe("ui");
    updateConfig(home, { humanName: "Pat Example" });
  });

  it("refuses a flow with nothing published, a gate the stage cannot have, and the locked gate where it does not belong", async () => {
    const draft = JSON.parse((await cli("flow", "duplicate", "staple-default", "--name", "Half made", "--json")).stdout).flow.id;
    for (const [key, value] of [["flows.default", draft], ["flows.byKind", { bug: draft }]] as const) {
      const refused = await save(key, value);
      expect(refused).toMatchObject({ status: 409, body: { message: "Half made has no published version for a ticket to follow. Publish it first, and say where it applies as you do." } });
    }
    expect((await save("flows.floor", { agent: ["independent-review"] })).body.message).toBe("Independent review is not a gate a stage of the kind Agent work can have.");
    expect((await save("flows.floor", { person: ["worklog-current"] })).body.message).toBe("Worklog current is not a gate a stage of the kind Person can have.");
    expect(await held("flows.floor")).toEqual({});
  });
});
