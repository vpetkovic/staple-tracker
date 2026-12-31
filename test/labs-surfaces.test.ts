/**
 * The person's Labs surfaces: `staple labs`, `GET`/`POST /api/labs`, the bootstrap's `labs`
 * map and `show_about.labs`. One report on every surface (`core/labs-report.ts`), each write in
 * its flag's own store, and every write a person's.
 *
 * The flags are test-only fixtures (`fixtures/labs-surface-flags.ts`), registered in this
 * process for the in-process UI server and preloaded into the CLI and MCP children. The one
 * shipped experiment, the unified workflow, is listed beside them (`unified-workflow-flag.test.ts`).
 */
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MEMBERS_CACHE_VERSION, writeMembersCache } from "../src/core/cloud/members-cache.js";
import { configPath } from "../src/config/file.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { cleanEnv, cliEnvelope, runCliAsync, startMcpClient, type McpHarness } from "./fixtures/contract-support.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import {
  COMPUTER_DEPENDENT,
  ESCALATE_FLAG,
  FLOWS_FLAG,
  GRADUATED_FLAG,
  REGISTER_SURFACE_FLAGS_NODE_OPTIONS,
  RESTART_FLAG,
  WS_RESTART_FLAG,
} from "./fixtures/labs-surface-flags.js";

const WS = "orchard";
const PERSON = "Pat Example";

let home: string;
let emptyDir: string;
let ui: UiHandle;
let origin: string;
let mcp: McpHarness;
let store: WorkspaceStore;

function env(extra: Record<string, string> = {}): Record<string, string> {
  return { STAPLE_HOME: home, STAPLE_AGENT: "agent-x", NODE_OPTIONS: REGISTER_SURFACE_FLAGS_NODE_OPTIONS, ...extra };
}

const cli = (...args: string[]) => runCliAsync(args, env());

async function cliJson<T = any>(...args: string[]): Promise<T> {
  const result = await cli(...args, "--json");
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as T;
}

async function http(path: string, body?: object, headers: Record<string, string> = { "x-staple-token": ui.token, origin }) {
  const response = await fetch(`${origin}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: (await response.json()) as any };
}

const flagIn = (flags: Array<{ id: string }>, id: string): any => flags.find((flag) => flag.id === id);
const storedLab = (id: string) => (store.db.prepare("SELECT value FROM meta WHERE key = ?").get(`setting:labs.${id}`) as { value: string } | undefined)?.value;
const configLabs = () => (JSON.parse(readFileSync(configPath(home), "utf8")) as { labs?: Record<string, unknown> }).labs;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-labs-surfaces-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-labs-surfaces-cwd-"));
  process.env.STAPLE_HOME = home;
  expect((await cli("init", "--global", WS)).status).toBe(0);
  expect((await cli("config", "set", "humanName", PERSON)).status).toBe(0);
  store = resolveWorkspace({ ws: WS }).store;
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  const outer = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = REGISTER_SURFACE_FLAGS_NODE_OPTIONS;
  try {
    mcp = await startMcpClient({ home, cwd: emptyDir, agent: "agent-x" });
  } finally {
    if (outer === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = outer;
  }
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  store?.db.close();
  for (const path of [home, emptyDir]) if (path) rmSync(path, { recursive: true, force: true });
});

describe("staple labs", () => {
  it("lists both scopes with each experiment's words, and graduated ones apart", async () => {
    const report = await cliJson("labs", "--ws", WS);
    expect(report.computer.flags.map((flag: { id: string }) => flag.id)).toEqual(["unifiedWorkflow", "pages", RESTART_FLAG, COMPUTER_DEPENDENT]);
    expect(report.workspaces).toHaveLength(1);
    const ws = report.workspaces[0];
    expect(ws).toMatchObject({ slug: WS, members: { shared: false, names: [], count: 0, devices: null } });
    expect(ws.flags.map((flag: { id: string }) => flag.id)).toEqual(["coordination", "retraction", FLOWS_FLAG, ESCALATE_FLAG, WS_RESTART_FLAG]);
    expect(flagIn(ws.flags, FLOWS_FLAG)).toEqual({
      id: FLOWS_FLAG,
      scope: "workspace",
      stage: "experimental",
      stored: null,
      effective: false,
      source: "default",
      title: "Fixture flows",
      summary: "Exists only while this suite runs.",
      whenOn: "The fixture surface shows.",
      whenOff: "The fixture surface hides; nothing it made is deleted.",
      surfaces: ["ui", "cli"],
      takesEffect: "immediately",
      requires: [],
      since: "0.5.0",
      docsUrl: "https://example.com/flows",
      ws: WS,
      command: `staple labs on|off ${FLOWS_FLAG} --ws ${WS} --person`,
    });
    expect(flagIn(ws.flags, ESCALATE_FLAG)).toMatchObject({ stage: "beta", lockedBy: "requires", effective: false });
    expect(flagIn(report.computer.flags, RESTART_FLAG)).toMatchObject({ ideaRef: "I-APP-12", takesEffect: "next-start", command: `staple labs on|off ${RESTART_FLAG} --person` });
    // A short-lived CLI keeps no running value, so it never says "at next start".
    expect(flagIn(report.computer.flags, RESTART_FLAG).running).toBeUndefined();
    expect(report.noLongerExperiments).toEqual([{ id: GRADUATED_FLAG, scope: "workspace", title: "Fixture graduated", outcome: "graduated", in: "0.6.0" }]);
    expect(report.env).toEqual({ overrides: [], ignored: [] });
  });

  it("refuses a workspace write without --person, and records the person with it", async () => {
    const refused = await cli("labs", "on", FLOWS_FLAG, "--ws", WS, "--json");
    expect(refused.status).toBe(2);
    expect(cliEnvelope(refused)).toMatchObject({ code: "validation", message: expect.stringMatching(/^Turning an experiment on or off is the person's/) });
    expect(storedLab(FLOWS_FLAG)).toBeUndefined();

    const on = await cliJson("labs", "on", FLOWS_FLAG, "--ws", WS, "--person");
    expect(on).toMatchObject({ id: FLOWS_FLAG, stored: true, effective: true, source: "workspace", changedBy: PERSON, ws: WS });
    // An ordinary workspace setting: journaled for sync and read back by settings get.
    expect((await cliJson("settings", "get", `labs.${FLOWS_FLAG}`, "--ws", WS)).value).toBe(true);
    expect(
      store.db.prepare("SELECT actor, json_extract(payload, '$.to') AS \"to\" FROM events WHERE kind = 'setting_changed' AND json_extract(payload, '$.key') = ? ORDER BY seq DESC LIMIT 1").get(`labs.${FLOWS_FLAG}`),
    ).toEqual({ actor: PERSON, to: 1 });

    const reset = await cliJson("labs", "reset", FLOWS_FLAG, "--ws", WS, "--person");
    expect(reset).toMatchObject({ stored: null, effective: false, source: "default", changedBy: PERSON });
    expect(storedLab(FLOWS_FLAG)).toBeUndefined();
  });

  it("refuses a dependent while its requirement is off, and pauses it without a write when the requirement goes off", async () => {
    const refused = await cli("labs", "on", ESCALATE_FLAG, "--ws", WS, "--person", "--json");
    expect(refused.status).toBe(2);
    expect(cliEnvelope(refused).message).toContain("needs Fixture flows");
    await cliJson("labs", "on", FLOWS_FLAG, "--ws", WS, "--person");
    await cliJson("labs", "on", ESCALATE_FLAG, "--ws", WS, "--person");
    await cliJson("labs", "off", FLOWS_FLAG, "--ws", WS, "--person");
    const escalate = flagIn((await cliJson("labs", "--ws", WS)).workspaces[0].flags, ESCALATE_FLAG);
    expect(escalate).toMatchObject({ stored: true, effective: false, paused: true, lockedBy: "requires" });
    const text = (await cli("labs", "--ws", WS)).stdout;
    expect(text).toContain(`${ESCALATE_FLAG}  paused (workspace)  Fixture escalate`);
    expect(text).toContain(`paused: needs ${FLOWS_FLAG}`);
    for (const id of [ESCALATE_FLAG, FLOWS_FLAG]) await cliJson("labs", "reset", id, "--ws", WS, "--person");
  });

  it("writes a computer experiment to config.json only, keeps ids it does not know byte for byte, and takes no --ws", async () => {
    const before = JSON.parse(readFileSync(configPath(home), "utf8")) as Record<string, unknown>;
    const future = { zNewer: { shape: ["from", "a", "newer", "staple"] } };
    writeFileSync(configPath(home), `${JSON.stringify({ ...before, labs: future }, null, 2)}\n`);

    const scoped = await cli("labs", "on", RESTART_FLAG, "--ws", WS, "--person", "--json");
    expect(scoped.status).toBe(2);
    expect(cliEnvelope(scoped).message).toContain("is a computer experiment");
    // No terminal and no --person: an agent's shell.
    const agent = await cli("labs", "on", RESTART_FLAG, "--json");
    expect(agent.status).toBe(2);
    expect(cliEnvelope(agent).message).toMatch(/^Turning an experiment on or off is the person's/);
    const needs = await cli("labs", "on", COMPUTER_DEPENDENT, "--person", "--json");
    expect(needs.status).toBe(2);
    expect(cliEnvelope(needs).message).toBe("Fixture computer dependent needs Fixture restart on this computer: turn it on first.");
    expect(configLabs()).toEqual(future);

    const on = await cliJson("labs", "on", RESTART_FLAG, "--person");
    expect(on).toMatchObject({ id: RESTART_FLAG, scope: "computer", stored: true, effective: true, source: "config" });
    expect(on.changedBy).toBeUndefined();
    expect(JSON.stringify(configLabs())).toBe(JSON.stringify({ ...future, [RESTART_FLAG]: true }));
    expect(storedLab(RESTART_FLAG)).toBeUndefined();

    await cliJson("labs", "reset", RESTART_FLAG, "--person");
    expect(JSON.stringify(configLabs())).toBe(JSON.stringify(future));
  });

  it("refuses an unknown id and a graduated one by name", async () => {
    const unknown = await cli("labs", "on", "noSuchFlag", "--ws", WS, "--person", "--json");
    expect(unknown.status).toBe(3);
    expect(cliEnvelope(unknown)).toMatchObject({ code: "not_found", message: expect.stringContaining('Unknown experiment "noSuchFlag"') });
    const graduated = await cli("labs", "off", GRADUATED_FLAG, "--ws", WS, "--person", "--json");
    expect(graduated.status).toBe(2);
    expect(cliEnvelope(graduated).message).toBe(`"${GRADUATED_FLAG}" graduated in 0.6.0 and is on for everybody; there is nothing to switch.`);
  });

  it("lists this computer's experiments where no workspace resolves", async () => {
    const childEnv = cleanEnv(env());
    const result = await spawnAsync(process.execPath, cliNodeArgs(["labs"], childEnv.NODE_OPTIONS), { cwd: emptyDir, env: childEnv, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("This computer");
    expect(result.stdout).toContain(`${RESTART_FLAG}  off (default)  Fixture restart`);
    expect(result.stdout).toContain("No workspace here: pass --ws");
  });

  it("names what STAPLE_LABS forces and lists what it ignores", async () => {
    const result = await runCliAsync(["labs", "--ws", WS, "--json"], env({ STAPLE_LABS: `bogusId,${FLOWS_FLAG}=off` }));
    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.env.overrides).toEqual([{ id: FLOWS_FLAG, on: false }]);
    expect(report.env.ignored).toEqual([expect.objectContaining({ entry: "bogusId", id: "bogusId", reason: "unknown" })]);
    expect(flagIn(report.workspaces[0].flags, FLOWS_FLAG)).toMatchObject({ source: "env", lockedBy: "env", effective: false });
    const text = await runCliAsync(["labs", "--ws", WS], env({ STAPLE_LABS: "bogusId" }));
    expect(text.stdout).toContain("STAPLE_LABS ignores bogusId is not an experiment this staple knows");
  });

  it("documents itself in staple help and staple labs --help", async () => {
    expect((await cli("help")).stdout).toContain("labs on|off|reset <id> [--ws W] --person");
    const own = await cli("labs", "--help");
    expect(own.status).toBe(0);
    expect(own.stdout).toContain("staple labs on|off <id> [--ws W] --person");
  });
});

/** A report's workspaces without what only a long-lived server keeps. */
const withoutRunning = (workspaces: Array<{ flags: Array<Record<string, unknown>> }>) =>
  workspaces.map((ws) => ({ ...ws, flags: ws.flags.map(({ running: _running, restartPending: _pending, ...flag }) => flag) }));

describe("/api/labs", () => {
  it("keeps the value a workspace restart flag had when this server opened the workspace", async () => {
    // This server's first request opens the workspace; neither Labs nor the bootstrap has been read.
    expect((await http(`/api/settings?ws=${WS}`)).status).toBe(200);
    await cliJson("labs", "on", WS_RESTART_FLAG, "--ws", WS, "--person");
    try {
      const page = await http(`/api/labs?ws=${WS}`);
      expect(flagIn(page.body.workspaces[0].flags, WS_RESTART_FLAG)).toMatchObject({ stored: true, effective: true, running: false, restartPending: true });
      // The bootstrap gates on what this server runs with, not on what is stored since.
      expect((await http("/api/bootstrap")).body.labs.workspaces[WS][WS_RESTART_FLAG]).toBe(false);
    } finally {
      await cliJson("labs", "reset", WS_RESTART_FLAG, "--ws", WS, "--person");
    }
  });

  it("answers the report the CLI prints, for the workspace named", async () => {
    const page = await http(`/api/labs?ws=${WS}`);
    expect(page.status).toBe(200);
    const printed = await cliJson("labs", "--ws", WS);
    expect(withoutRunning(page.body.workspaces)).toEqual(printed.workspaces);
    expect(page.body.noLongerExperiments).toEqual(printed.noLongerExperiments);
    // What this computer is called, so a page served to a phone can say whose computer it is, and
    // the release the page counts "No longer experiments" back from. The same in both.
    expect(page.body.computer.name).toBe(hostname().trim() || "this computer");
    expect(printed.computer.name).toBe(page.body.computer.name);
    expect(page.body.release).toMatch(/^\d+\.\d+\.\d+/);
    expect(printed.release).toBe(page.body.release);
    // The server keeps the value it started with for a next-start flag.
    expect(flagIn(page.body.computer.flags, RESTART_FLAG)).toMatchObject({ running: false, effective: false });
    expect(flagIn(page.body.computer.flags, RESTART_FLAG).restartPending).toBeUndefined();
  });

  it("refuses a write from a page that is not this server's, and writes nothing", async () => {
    // Authenticated, as a page that holds no token header would be (a foreign page sends a bearer).
    const refused = await http("/api/labs", { op: "set", id: FLOWS_FLAG, value: true, ws: WS }, { authorization: `Bearer ${ui.token}`, origin: "https://evil.example" });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "forbidden", detail: { reason: "cross_origin" } });
    expect(storedLab(FLOWS_FLAG)).toBeUndefined();
    expect((await http("/api/labs", { op: "toggle", id: FLOWS_FLAG, ws: WS })).body).toMatchObject({ code: "validation" });
    expect((await http("/api/labs", { op: "set", id: FLOWS_FLAG, value: "yes", ws: WS })).body).toMatchObject({ code: "validation" });
    // A workspace that is not served is refused before anything is written, a computer flag's included.
    const before = readFileSync(configPath(home), "utf8");
    expect((await http("/api/labs", { op: "set", id: RESTART_FLAG, value: true, ws: "nosuch" })).status).toBe(404);
    expect(readFileSync(configPath(home), "utf8")).toBe(before);
  });

  it("records a page's write under this computer's person when the page names nobody", async () => {
    for (const actor of [undefined, "ui"]) {
      const written = await http("/api/labs", { op: "set", id: FLOWS_FLAG, value: true, ws: WS, ...(actor ? { actor } : {}) });
      expect(flagIn(written.body.workspaces[0].flags, FLOWS_FLAG).changedBy, String(actor)).toBe(PERSON);
      await http("/api/labs", { op: "reset", id: FLOWS_FLAG, ws: WS });
    }
  });

  it("names nobody for a row this build cannot read, and says a reset clears it", async () => {
    // The newest local event is a reset, which an absent row would be explained by; this row is unreadable instead.
    await http("/api/labs", { op: "set", id: FLOWS_FLAG, value: true, ws: WS, actor: PERSON });
    await http("/api/labs", { op: "reset", id: FLOWS_FLAG, ws: WS, actor: PERSON });
    store.db.prepare("INSERT INTO meta (key, value) VALUES (?, 'not json')").run(`setting:labs.${FLOWS_FLAG}`);
    store.db.prepare("UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'settings_revision'").run();
    try {
      const row = flagIn((await cliJson("labs", "--ws", WS)).workspaces[0].flags, FLOWS_FLAG);
      expect(row).toMatchObject({ effective: false, unreadable: expect.any(String) });
      expect(row.changedBy).toBeUndefined();
      expect((await cli("labs", "--ws", WS)).stdout).toContain(`\`staple labs reset ${FLOWS_FLAG} --ws ${WS} --person\` clears it`);
    } finally {
      await cliJson("labs", "reset", FLOWS_FLAG, "--ws", WS, "--person");
    }
    expect(storedLab(FLOWS_FLAG)).toBeUndefined();
  });

  it("writes a workspace experiment as the person and answers the whole report with its provenance", async () => {
    const written = await http("/api/labs", { op: "set", id: FLOWS_FLAG, value: true, ws: WS, actor: PERSON });
    expect(written.status).toBe(200);
    expect(flagIn(written.body.workspaces[0].flags, FLOWS_FLAG)).toMatchObject({ stored: true, effective: true, source: "workspace", changedBy: PERSON, changedAt: expect.any(String) });
    // The dependent is no longer locked by its requirement.
    expect(flagIn(written.body.workspaces[0].flags, ESCALATE_FLAG).lockedBy).toBeUndefined();
    expect(storedLab(FLOWS_FLAG)).toBe('{"v":1,"value":true}');
    expect((await http("/api/labs", { op: "reset", id: FLOWS_FLAG, ws: WS, actor: PERSON })).status).toBe(200);
  });

  it("says a restart flag waits for the next start, and stops saying so once it matches again", async () => {
    const on = await http("/api/labs", { op: "set", id: RESTART_FLAG, value: true, ws: WS });
    expect(flagIn(on.body.computer.flags, RESTART_FLAG)).toMatchObject({ stored: true, effective: true, running: false, restartPending: true });
    expect(configLabs()).toMatchObject({ [RESTART_FLAG]: true });
    expect((await http("/api/bootstrap")).body.labs.computer[RESTART_FLAG]).toBe(false);
    const back = await http("/api/labs", { op: "reset", id: RESTART_FLAG, ws: WS });
    expect(flagIn(back.body.computer.flags, RESTART_FLAG).restartPending).toBeUndefined();
  });

  it("counts members and devices from this computer's member list, never asking the service", async () => {
    const repositoryId = (store.db.prepare("SELECT repository_id FROM sync_state WHERE id = 1").get() as { repository_id: string }).repository_id;
    const device = (id: string, revoked = false) => ({ deviceId: id, label: id, lastSeenAt: 1, revoked });
    writeMembersCache(home, {
      version: MEMBERS_CACHE_VERSION,
      repositoryId,
      fetchedAt: "2026-12-01T12:00:00.000Z",
      self: { memberId: "m-pat", deviceId: "d-pat-1" },
      members: [
        { memberId: "m-mira", name: "mira", isOwner: false, removed: false, devices: [device("d-mira-1"), device("d-mira-2", true)] },
        { memberId: "m-pat", name: PERSON, isOwner: true, removed: false, devices: [device("d-pat-1"), device("d-pat-2")] },
        { memberId: "m-gone", name: "gone", isOwner: false, removed: true, devices: [device("d-gone")] },
      ],
    });
    try {
      const page = await http(`/api/labs?ws=${WS}`);
      expect(page.body.workspaces[0].members).toEqual({ shared: true, names: [PERSON, "mira"], count: 2, devices: 3 });
      const text = (await cli("labs", "--ws", WS)).stdout;
      expect(text).toContain(`Workspace ${WS} (shared with 2 members)`);
    } finally {
      rmSync(join(home, "cloud", "members"), { recursive: true, force: true });
    }
  });

  it("resolves a flag's sync conflict on its row, as the person", async () => {
    await http("/api/labs", { op: "set", id: FLOWS_FLAG, value: true, ws: WS, actor: PERSON });
    store.db
      .prepare(
        `INSERT INTO sync_conflicts (id, entity, entity_id, field, base_value, local_value, remote_value, detected_at, remote_at)
         VALUES ('labs-row', 'setting', ?, 'value', 'false', 'true', 'false', '2026-12-02T12:00:00.000Z', '2026-12-02T11:00:00.000Z')`,
      )
      .run(`labs.${FLOWS_FLAG}`);
    const open = await http(`/api/labs?ws=${WS}`);
    expect(flagIn(open.body.workspaces[0].flags, FLOWS_FLAG)).toMatchObject({
      effective: true,
      conflict: { id: "labs-row", local: true, remote: false, remoteAt: "2026-12-02T11:00:00.000Z", detectedAt: "2026-12-02T12:00:00.000Z" },
    });
    expect((await cli("labs", "--ws", WS)).stdout).toContain("changed on two devices while offline");

    const settled = await http("/api/labs", { op: "resolve", id: FLOWS_FLAG, take: "remote", ws: WS, actor: PERSON });
    expect(settled.status).toBe(200);
    const row = flagIn(settled.body.workspaces[0].flags, FLOWS_FLAG);
    expect(row).toMatchObject({ stored: false, effective: false });
    expect(row.conflict).toBeUndefined();
    expect(store.db.prepare("SELECT resolved_by, resolution FROM sync_conflicts WHERE id = 'labs-row'").get()).toEqual({ resolved_by: PERSON, resolution: "false" });

    const again = await http("/api/labs", { op: "resolve", id: FLOWS_FLAG, take: "remote", ws: WS });
    expect(again.status).toBe(404);
    expect((await http("/api/labs", { op: "resolve", id: RESTART_FLAG, take: "remote", ws: WS })).body).toMatchObject({ code: "validation" });
    await http("/api/labs", { op: "reset", id: FLOWS_FLAG, ws: WS, actor: PERSON });
  });

  it("lists every workspace a hub serves with all=1", async () => {
    const page = await http("/api/labs?all=1");
    expect(page.body.workspaces.map((ws: { slug: string }) => ws.slug)).toEqual([WS]);
  });
});

describe("the bootstrap and show_about", () => {
  it("/api/bootstrap carries each experiment's effective value, beside planning", async () => {
    await http("/api/labs", { op: "set", id: FLOWS_FLAG, value: true, ws: WS, actor: PERSON });
    try {
      const boot = await http("/api/bootstrap");
      expect(boot.body.features).toEqual({ [WS]: { planning: true } });
      expect(boot.body.labs).toEqual({
        computer: { unifiedWorkflow: false, pages: false, [RESTART_FLAG]: false, [COMPUTER_DEPENDENT]: false },
        workspaces: { [WS]: { coordination: false, retraction: false, [FLOWS_FLAG]: true, [ESCALATE_FLAG]: false, [WS_RESTART_FLAG]: false, [GRADUATED_FLAG]: true } },
      });
    } finally {
      await http("/api/labs", { op: "reset", id: FLOWS_FLAG, ws: WS, actor: PERSON });
    }
  });

  it("show_about.labs reads every experiment for an agent, and its text says only a person switches them", async () => {
    await cliJson("labs", "on", FLOWS_FLAG, "--ws", WS, "--person");
    try {
      const about = await mcp.call("show_about", { ws: WS });
      expect(about.isError).toBeFalsy();
      const payload = (about as unknown as { structuredContent: { labs: unknown[] } }).structuredContent;
      expect(payload.labs).toEqual([
        { id: "unifiedWorkflow", scope: "computer", stage: "experimental", title: "Unified workflow", effective: false, source: "default", stored: null },
        { id: "pages", scope: "computer", stage: "experimental", title: "Pages", effective: false, source: "default", stored: null },
        { id: RESTART_FLAG, scope: "computer", stage: "experimental", title: "Fixture restart", effective: false, source: "default", stored: null },
        { id: COMPUTER_DEPENDENT, scope: "computer", stage: "experimental", title: "Fixture computer dependent", effective: false, source: "default", stored: null, lockedBy: "requires" },
        { id: "coordination", scope: "workspace", stage: "experimental", title: "Cross-workspace coordination", effective: false, source: "default", stored: null, ws: WS },
        { id: "retraction", scope: "workspace", stage: "experimental", title: "Retract mistaken output", effective: false, source: "default", stored: null, ws: WS },
        { id: FLOWS_FLAG, scope: "workspace", stage: "experimental", title: "Fixture flows", effective: true, source: "workspace", stored: true, ws: WS },
        { id: ESCALATE_FLAG, scope: "workspace", stage: "beta", title: "Fixture escalate", effective: false, source: "default", stored: null, ws: WS },
        { id: WS_RESTART_FLAG, scope: "workspace", stage: "experimental", title: "Fixture workspace restart", effective: false, source: "default", stored: null, ws: WS },
      ]);
      const text = JSON.stringify(about.content);
      expect(text).toContain(`Labs: unifiedWorkflow off (this computer), pages off (this computer), ${RESTART_FLAG} off (this computer), ${COMPUTER_DEPENDENT} off (this computer), coordination off (${WS}), retraction off (${WS}), ${FLOWS_FLAG} on (${WS}), ${ESCALATE_FLAG} off (${WS}), ${WS_RESTART_FLAG} off (${WS}). Only a person turns these on or off.`);
      // An agent still cannot switch one.
      expect((await mcp.call("set_setting", { ws: WS, key: `labs.${FLOWS_FLAG}`, value: false })).isError).toBe(true);
    } finally {
      await cliJson("labs", "reset", FLOWS_FLAG, "--ws", WS, "--person");
    }
  });
});
