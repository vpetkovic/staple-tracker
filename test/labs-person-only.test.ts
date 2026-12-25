/**
 * Only a person turns an experiment on or off. A `labs.<id>` setting is `personOnly`, and the
 * store refuses a set or reset that carries no `PersonDecision`. The web UI's settings route and
 * `staple settings set --person` supply one; MCP never does, and `set_setting` and
 * `conflict_resolve` refuse every `labs.*` key. Turning a dependent on while its requirement is
 * off is refused by the store too.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { openWorkspace } from "../src/core/open.js";
import { migrateWorkspace } from "../src/core/schema.js";
import {
  SETTING_CATEGORIES,
  SETTING_DEFINITIONS,
  assertSettingRegistryConsistent,
  labSettingDefinition,
  type SettingDefinition,
} from "../src/core/settings-registry.js";
import { labFlag } from "../src/core/labs-registry.js";
import { resolveConflict } from "../src/core/cloud/conflicts.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError, errorEnvelope } from "../src/core/types.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import {
  BASE_FLAG,
  DEPENDENT_FLAG,
  MIDDLE_FLAG,
  ON_GRADUATED_FLAG,
  PERSON_FLAG,
  ROOT_FLAG,
  TOP_FLAG,
  REGISTER_LAB_FLAGS_NODE_OPTIONS,
} from "./fixtures/labs-person-flags.js";

const KEY = `labs.${PERSON_FLAG}`;
const BASE = `labs.${BASE_FLAG}`;
const DEPENDENT = `labs.${DEPENDENT_FLAG}`;
const PERSON = { via: "settings" } as const;

/** The refusal a call throws, as the store threw it. */
function refusal(call: () => unknown): StapleError {
  try {
    call();
  } catch (error) {
    if (error instanceof StapleError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("the registry", () => {
  it("reserves every generated Labs setting, the follow-up settings and the flow settings for people", () => {
    const labs = SETTING_DEFINITIONS.filter((definition) => definition.key.startsWith("labs."));
    expect(labs.map((definition) => definition.key)).toEqual(expect.arrayContaining([KEY, BASE, DEPENDENT]));
    for (const definition of labs) expect(definition.personOnly, definition.key).toBe(true);
    expect(SETTING_DEFINITIONS.filter((definition) => definition.personOnly && !definition.key.startsWith("labs.")).map((d) => d.key)).toEqual([
      "queue.followUps", "queue.followUpRuns", "queue.followUpRunCap", "queue.followUpUrgentAttention", "queue.followUpStaleDays",
      "flows.default", "flows.byKind", "flows.floor", "flows.unverifiedSessions", "flows.defaultsForNew", "flows.rowCue", "flows.publishers", "flows.agentProposals", "flows.offerBulkMove",
    ]);
  });

  it("refuses a labs setting that is not person-only, and personOnly on a global setting", () => {
    const { personOnly: _drop, ...open } = labSettingDefinition(labFlag(PERSON_FLAG)!);
    expect(() => assertSettingRegistryConsistent(SETTING_CATEGORIES, [open as SettingDefinition])).toThrow(/must be personOnly/);
    const global = SETTING_DEFINITIONS.find((definition) => definition.scope === "global")!;
    expect(() => assertSettingRegistryConsistent(SETTING_CATEGORIES, [{ ...global, personOnly: true }])).toThrow(/personOnly is for workspace settings/);
  });
});

describe("the store", () => {
  let store: WorkspaceStore;
  beforeEach(() => {
    const db = openDb(":memory:");
    migrateWorkspace(db);
    store = new WorkspaceStore(db, "lab", "LAB");
  });
  const row = (key: string) => (store.db.prepare("SELECT value FROM meta WHERE key = ?").get(`setting:${key}`) as { value: string } | undefined)?.value;
  const count = (sql: string) => (store.db.prepare(sql).get() as { n: number }).n;
  const writes = () => ({
    events: count("SELECT COUNT(*) AS n FROM events WHERE kind = 'setting_changed'"),
    journal: count("SELECT COUNT(*) AS n FROM sync_outbox"),
    revision: store.db.prepare("SELECT value FROM meta WHERE key = 'settings_revision'").get(),
  });

  it("refuses a set or reset with no person, naming Settings → Labs and staple labs, and writes nothing", () => {
    const before = writes();
    for (const person of [undefined, null]) {
      const set = refusal(() => store.setSetting(KEY, true, "agent-x", person));
      expect(set.code).toBe("validation");
      expect(set.message).toBe(
        "Turning an experiment on or off is the person's: in Settings → Labs, or `staple labs on|off personFlag --ws lab --person`. An agent can read which experiments are on.",
      );
      expect(set.detail).toEqual({ key: KEY, flag: PERSON_FLAG, ws: "lab", enable: "staple labs on|off personFlag --ws lab --person" });
      expect(errorEnvelope(set).retryable).toBe(false);
      expect(refusal(() => store.resetSetting(KEY, "agent-x", person)).message).toBe(set.message);
    }
    expect(row(KEY)).toBeUndefined();
    expect(writes()).toEqual(before);
  });

  it("refuses before validating, so an agent learns who decides rather than what to send", () => {
    expect(refusal(() => store.setSetting(KEY, "on", "agent-x")).message).toMatch(/^Turning an experiment on or off is the person's/);
  });

  it("writes with a person's decision and records the actor", () => {
    expect(store.setSetting(KEY, true, "Pat", PERSON)).toMatchObject({ key: KEY, value: true, source: "workspace" });
    expect(row(KEY)).toBe('{"v":1,"value":true}');
    expect(store.labFlagState(PERSON_FLAG, { detail: true })).toMatchObject({ effective: true, changedBy: "Pat" });
    store.resetSetting(KEY, "Pat", { via: "cli" });
    expect(row(KEY)).toBeUndefined();
    const events = store.db
      .prepare("SELECT actor, json_extract(payload, '$.action') AS action FROM events WHERE kind = 'setting_changed' ORDER BY seq")
      .all();
    expect(events).toEqual([{ actor: "Pat", action: "set" }, { actor: "Pat", action: "reset" }]);
  });

  it("refuses a whole batch that touches a labs key with no person, keeping its other ops out too", () => {
    expect(() =>
      store.applySettingOps([
        { op: "set", key: "queue.policy", value: "strict" },
        { op: "set", key: KEY, value: true },
      ], "agent-x"),
    ).toThrow(/the person's/);
    expect(row("queue.policy")).toBeUndefined();
    expect(row(KEY)).toBeUndefined();
    expect(() => store.applySettingOps([{ op: "reset", key: KEY }], "agent-x", null)).toThrow(/the person's/);

    store.applySettingOps([
      { op: "set", key: "queue.policy", value: "strict" },
      { op: "set", key: KEY, value: true },
    ], "Pat", PERSON);
    expect(row("queue.policy")).toBe('{"v":1,"value":"strict"}');
    expect(row(KEY)).toBe('{"v":1,"value":true}');
  });

  it("leaves every setting that is not person-only writable without a person", () => {
    expect(store.setSetting("queue.policy", "strict", "agent-x").value).toBe("strict");
    expect(store.resetSetting("queue.policy", "agent-x").source).toBe("default");
  });

  it("refuses turning a dependent on while its requirement is off, and lets it go off", () => {
    const needs = "Fixture dependent needs Fixture base: turn it on in this workspace first.";
    // Nothing stored for the requirement, then stored off.
    expect(refusal(() => store.setSetting(DEPENDENT, true, "Pat", PERSON)).message).toBe(needs);
    store.setSetting(BASE, false, "Pat", PERSON);
    const refused = refusal(() => store.setSetting(DEPENDENT, true, "Pat", PERSON));
    expect(refused.message).toBe(needs);
    expect(refused.detail).toEqual({ key: DEPENDENT, flag: DEPENDENT_FLAG, ws: "lab", requires: [BASE_FLAG] });
    expect(row(DEPENDENT)).toBeUndefined();
    // Off is always allowed: it changes nothing a requirement guards.
    expect(store.setSetting(DEPENDENT, false, "Pat", PERSON).value).toBe(false);

    store.setSetting(BASE, true, "Pat", PERSON);
    expect(store.setSetting(DEPENDENT, true, "Pat", PERSON).value).toBe(true);
    // Turning the requirement off again pauses the dependent and writes nothing to it.
    store.setSetting(BASE, false, "Pat", PERSON);
    expect(row(DEPENDENT)).toBe('{"v":1,"value":true}');
    expect(store.labFlagState(DEPENDENT_FLAG)).toMatchObject({ effective: false, paused: true });
    // Writing the paused dependent's stored true again changes nothing a requirement guards.
    expect(store.setSetting(DEPENDENT, true, "Pat", PERSON).value).toBe(true);
    expect(store.labFlagState(DEPENDENT_FLAG)).toMatchObject({ effective: false, paused: true });
  });

  it("names the requirement that is off when the one in between is paused", () => {
    const top = `labs.${TOP_FLAG}`;
    expect(refusal(() => store.setSetting(top, true, "Pat", PERSON)).message).toBe("Fixture top needs Fixture middle: turn it on in this workspace first.");
    store.setSetting(`labs.${ROOT_FLAG}`, true, "Pat", PERSON);
    store.setSetting(`labs.${MIDDLE_FLAG}`, true, "Pat", PERSON);
    store.setSetting(`labs.${ROOT_FLAG}`, false, "Pat", PERSON);
    const refused = refusal(() => store.setSetting(top, true, "Pat", PERSON));
    expect(refused.message).toBe("Fixture top needs Fixture middle, which is paused while Fixture root is off: turn Fixture root on in this workspace first.");
    expect(refused.detail).toMatchObject({ requires: [ROOT_FLAG] });
    store.setSetting(`labs.${ROOT_FLAG}`, true, "Pat", PERSON);
    expect(store.setSetting(top, true, "Pat", PERSON).value).toBe(true);
  });

  it("settles a conflict on a labs key only with a person's decision, and only to a value it can hold", () => {
    store.setSetting(KEY, false, "Pat", PERSON);
    const conflict = (id: string) =>
      store.db
        .prepare(
          `INSERT INTO sync_conflicts (id, entity, entity_id, field, base_value, local_value, remote_value, detected_at, remote_at)
           VALUES (?, 'setting', ?, 'value', 'false', 'false', 'true', '2026-12-02T12:00:00.000Z', '2026-12-02T11:00:00.000Z')`,
        )
        .run(id, KEY);
    conflict("c-person");
    for (const person of [undefined, null]) {
      expect(() => resolveConflict(store.db, { id: "c-person", choice: "remote", actor: "agent-x", person })).toThrow(/^Turning an experiment on or off is the person's/);
    }
    expect(() => resolveConflict(store.db, { id: "c-person", choice: "custom", value: "banana", actor: "Pat", person: PERSON })).toThrow(/must be true or false/);
    expect(store.labFlagState(PERSON_FLAG).stored).toBe(false);
    expect(resolveConflict(store.db, { id: "c-person", choice: "remote", actor: "Pat", person: PERSON }).changed).toBe(true);
    expect(store.labFlagState(PERSON_FLAG).stored).toBe(true);
    // A conflict on an ordinary setting is still an agent's to settle.
    store.db
      .prepare(
        `INSERT INTO sync_conflicts (id, entity, entity_id, field, base_value, local_value, remote_value, detected_at, remote_at)
         VALUES ('c-policy', 'setting', 'queue.policy', 'value', '"advisory"', '"advisory"', '"strict"', '2026-12-02T12:00:00.000Z', '2026-12-02T11:00:00.000Z')`,
      )
      .run();
    expect(resolveConflict(store.db, { id: "c-policy", choice: "remote", actor: "agent-x" }).changed).toBe(true);
  });

  it("judges a batch op by op: the requirement turned on first lets the dependent on", () => {
    store.applySettingOps([
      { op: "set", key: BASE, value: true },
      { op: "set", key: DEPENDENT, value: true },
    ], "Pat", PERSON);
    expect(store.labFlagState(DEPENDENT_FLAG).effective).toBe(true);

    expect(() =>
      store.applySettingOps([
        { op: "reset", key: DEPENDENT },
        { op: "set", key: BASE, value: false },
        { op: "set", key: DEPENDENT, value: true },
      ], "Pat", PERSON),
    ).toThrow(/needs Fixture base/);
    // All or nothing: the requirement is still on and the dependent still stored on.
    expect(row(BASE)).toBe('{"v":1,"value":true}');
    expect(row(DEPENDENT)).toBe('{"v":1,"value":true}');
  });

  it("fails closed on a requirement it cannot read, and counts a graduated one as on", () => {
    store.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(`setting:${BASE}`, '{"v":2,"value":true}');
    expect(() => store.setSetting(DEPENDENT, true, "Pat", PERSON)).toThrow(/needs Fixture base/);
    expect(store.setSetting(`labs.${ON_GRADUATED_FLAG}`, true, "Pat", PERSON).value).toBe(true);
  });
});

describe("the surfaces", () => {
  const WS = "labsperson";
  let home: string;
  let ui: UiHandle;
  let origin: string;
  let token: string;
  let store: WorkspaceStore;
  let mcp: McpHarness;

  const cli = async (...args: string[]) =>
    await runCliAsync(args, { STAPLE_HOME: home, STAPLE_AGENT: "agent-x", NODE_OPTIONS: REGISTER_LAB_FLAGS_NODE_OPTIONS });
  const stored = (key: string) => store.settingValue(key).value;
  const lastActor = (key: string) =>
    (store.db
      .prepare("SELECT actor FROM events WHERE kind = 'setting_changed' AND json_extract(payload, '$.key') = ? ORDER BY seq DESC LIMIT 1")
      .get(key) as { actor: string } | undefined)?.actor;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "staple-labs-person-"));
    process.env.STAPLE_HOME = home;
    process.env.NODE_NO_WARNINGS = "1";
    expect((await cli("init", "--global", WS)).status).toBe(0);
    expect((await cli("config", "set", "humanName", "Pat Example")).status).toBe(0);
    store = openWorkspace(join(home, "workspaces", `${WS}.db`)).store;
    ui = startUiServer({ port: 0, hub: true });
    await once(ui.server, "listening");
    token = ui.token;
    origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
    const outer = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = REGISTER_LAB_FLAGS_NODE_OPTIONS;
    try {
      mcp = await startMcpClient({ home, cwd: home, agent: "agent-x" });
    } finally {
      if (outer === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = outer;
    }
  }, 60_000);

  afterAll(async () => {
    await mcp?.close();
    ui?.close();
    store?.db.close();
    rmSync(home, { recursive: true, force: true });
  });

  it("the web UI's settings route writes a labs key as the person", async () => {
    const res = await fetch(`${origin}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-staple-token": token, origin },
      body: JSON.stringify({ ws: WS, actor: "Pat Example", target: "settings", ops: [{ op: "set", key: KEY, value: true }] }),
    });
    expect(res.status).toBe(200);
    expect(stored(KEY)).toBe(true);
    expect(lastActor(KEY)).toBe("Pat Example");

    const reset = await fetch(`${origin}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-staple-token": token, origin },
      body: JSON.stringify({ ws: WS, target: "settings", ops: [{ op: "reset", key: KEY }] }),
    });
    expect(reset.status).toBe(200);
    expect(stored(KEY)).toBe(false);
  });

  it("the web UI's route still refuses turning a dependent on while its requirement is off", async () => {
    const res = await fetch(`${origin}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-staple-token": token, origin },
      body: JSON.stringify({ ws: WS, target: "settings", ops: [{ op: "set", key: DEPENDENT, value: true }] }),
    });
    // The server answers every staple refusal but not_found with 409, the store's sentence intact.
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toBe("Fixture dependent needs Fixture base: turn it on in this workspace first.");
  });

  it("staple settings set refuses an agent, and writes with --person as the person", async () => {
    const refused = await cli("settings", "set", KEY, "true", "--ws", WS, "--json");
    expect(refused.status).not.toBe(0);
    expect(cliEnvelope(refused)).toMatchObject({
      code: "validation",
      retryable: false,
      message: `Turning an experiment on or off is the person's: in Settings → Labs, or \`staple labs on|off personFlag --ws ${WS} --person\`. An agent can read which experiments are on.`,
    });
    expect(stored(KEY)).toBe(false);

    const written = await cli("settings", "set", KEY, "true", "--ws", WS, "--person", "--json");
    expect(written.status, written.stderr).toBe(0);
    expect(JSON.parse(written.stdout)).toMatchObject({ key: KEY, value: true, source: "workspace" });
    expect(stored(KEY)).toBe(true);
    expect(lastActor(KEY)).toBe("Pat Example");
  });

  it("MCP set_setting refuses every labs key, a key this build does not know included, and get_setting reads it", async () => {
    const before = stored(KEY);
    for (const key of [KEY, "labs.fromANewerBuild"]) {
      const result = await mcp.call("set_setting", { key, value: !before, ws: WS });
      expect(result.isError, key).toBe(true);
      expect(mcpEnvelope(result).message, key).toMatch(/^Turning an experiment on or off is the person's: in Settings → Labs, or `staple labs on\|off /);
    }
    expect(stored(KEY)).toBe(before);
    expect(toolPayload(await mcp.call("get_setting", { key: KEY, ws: WS }))).toMatchObject({ key: KEY, value: before });
    // An ordinary setting is still an agent's to write.
    expect(toolPayload(await mcp.call("set_setting", { key: "queue.policy", value: "advisory", ws: WS }))).toMatchObject({ value: "advisory" });
  });

  it("staple cloud resolve refuses an agent on a labs conflict, and settles it with --person", async () => {
    store.db
      .prepare(
        `INSERT INTO sync_conflicts (id, entity, entity_id, field, base_value, local_value, remote_value, detected_at, remote_at)
         VALUES ('labs-cli', 'setting', ?, 'value', 'true', 'true', 'false', '2026-12-02T12:00:00.000Z', '2026-12-02T11:00:00.000Z')`,
      )
      .run(KEY);
    const before = stored(KEY);
    const refused = await cli("cloud", "resolve", "labs-cli", "--take", "remote", "--ws", WS, "--json");
    expect(refused.status).not.toBe(0);
    expect(cliEnvelope(refused)).toMatchObject({ code: "validation", retryable: false, message: expect.stringMatching(/^Turning an experiment on or off is the person's: in Settings → Labs/) });
    expect(stored(KEY)).toBe(before);
    const settled = await cli("cloud", "resolve", "labs-cli", "--take", "remote", "--ws", WS, "--person", "--json");
    expect(settled.status, settled.stderr).toBe(0);
    expect(JSON.parse(settled.stdout)).toMatchObject({ changed: true, conflict: { resolvedBy: "Pat Example", resolvedChoice: "remote" } });
    expect(stored(KEY)).toBe(false);
  });

  it("the web UI's conflict route settles a labs conflict as the person", async () => {
    store.db
      .prepare(
        `INSERT INTO sync_conflicts (id, entity, entity_id, field, base_value, local_value, remote_value, detected_at, remote_at)
         VALUES ('labs-ui', 'setting', ?, 'value', 'false', 'false', 'true', '2026-12-02T12:00:00.000Z', '2026-12-02T11:00:00.000Z')`,
      )
      .run(KEY);
    const res = await fetch(`${origin}/api/cloud/conflicts/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-staple-token": token, origin },
      body: JSON.stringify({ ws: WS, id: "labs-ui", take: "remote", actor: "Pat Example" }),
    });
    expect(res.status).toBe(200);
    expect(stored(KEY)).toBe(true);
  });

  it("MCP conflict_resolve refuses a conflict on a labs key, and leaves it open", async () => {
    store.db
      .prepare(
        `INSERT INTO sync_conflicts (id, entity, entity_id, field, base_value, local_value, remote_value, detected_at, remote_at)
         VALUES ('labs-c1', 'setting', ?, 'value', 'false', 'true', 'false', '2026-12-02T12:00:00.000Z', '2026-12-02T11:00:00.000Z')`,
      )
      .run(KEY);
    for (const args of [{ take: "remote" }, { take: "local" }, { value: false }]) {
      const result = await mcp.call("conflict_resolve", { id: "labs-c1", ...args, ws: WS });
      expect(result.isError).toBe(true);
      expect(mcpEnvelope(result).message).toMatch(/^Turning an experiment on or off is the person's/);
    }
    expect(store.db.prepare("SELECT resolved_at FROM sync_conflicts WHERE id = 'labs-c1'").get()).toEqual({ resolved_at: null });
  });
});
