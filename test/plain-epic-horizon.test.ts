/**
 * A person schedules a plain epic (one created directly, with no idea behind it) on a horizon.
 * Its work then belongs to that horizon as a promoted record's does: the epic is the horizon's
 * member, its tasks carry the horizon's ◇ and count toward its progress. The write is the
 * person's on every surface, so an agent is refused; and with the unified workflow off, the CLI,
 * MCP and HTTP answer what they answered before.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { overrideLabsEnvForTests } from "../src/core/labs-registry.js";
import { openWorkspace } from "../src/core/open.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { bundledCli, runBundledCli } from "./fixtures/cli-bundle.js";
import { CONTRACT_AGENT, startMcpClient, type McpHarness } from "./fixtures/contract-support.js";

const WS = "acme";
const person = { person: { via: "cli" } } as const;
const ON = { STAPLE_LABS: "unifiedWorkflow=on" };

let home: string;
let cwd: string;
let dbPath: string;
let ui: UiHandle;
let origin: string;
let mcpOff: McpHarness;
let mcpOn: McpHarness;
/** Horizons Now (H) and Next; a plain epic E with tasks T and U; an epic L linked to an idea; S under a promoted epic; D done; K a task. */
const ref = { H: "", next: "", E: "", T: "", U: "", L: "", S: "", D: "", K: "", F: "" };
const ids = { H: "", next: "", E: "", T: "", U: "" };

function withStore<T>(read: (store: ReturnType<typeof openWorkspace>["store"]) => T): T {
  const { store } = openWorkspace(dbPath);
  try {
    return read(store);
  } finally {
    store.db.close();
  }
}

/** A fresh plain epic with one task, for a test that writes. */
function freshEpic(title: string): { epic: string; epicId: string; task: string; taskId: string } {
  return withStore((store) => {
    const epic = store.createIssue({ title, kind: "epic" });
    const task = store.createIssue({ title: `${title} task`, parent: epic.identifier });
    return { epic: epic.identifier, epicId: epic.id, task: task.identifier, taskId: task.id };
  });
}

async function cli(env: Record<string, string>, ...args: string[]) {
  return await runBundledCli([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT, ...env });
}

async function http(path: string, body?: Record<string, unknown>) {
  const response = await fetch(`${origin}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-staple-token": ui.token, ...(body ? { "content-type": "application/json", origin } : {}) },
    body: body ? JSON.stringify({ ws: WS, actor: "ui", ...body }) : undefined,
  });
  return { status: response.status, body: (await response.json()) as any };
}

function withUnified<T>(on: boolean, read: () => Promise<T>): Promise<T> {
  overrideLabsEnvForTests(on ? "unifiedWorkflow=on" : null);
  return read().finally(() => overrideLabsEnvForTests(null));
}

const errorText = (result: { isError?: boolean; content?: unknown }) => ((result.content as Array<{ text?: string }> | undefined) ?? []).map((part) => part.text ?? "").join(" ");

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-epic-horizon-"));
  cwd = mkdtempSync(join(tmpdir(), "staple-epic-horizon-cwd-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  await bundledCli();
  const ws = initWorkspace({ global: true, slug: WS });
  dbPath = ws.dbPath;
  const plan = ws.store.plan();
  plan.upgradeRecords();
  const [now, next] = plan.view().horizons;
  if (!now || !next) throw new Error("an enabled plan has its default horizons");
  Object.assign(ref, { H: now.identifier, next: next.identifier });
  Object.assign(ids, { H: now.id, next: next.id });
  const epic = ws.store.createIssue({ title: "Checkout redesign", kind: "epic" });
  const t = ws.store.createIssue({ title: "Card form", parent: epic.identifier });
  const u = ws.store.createIssue({ title: "Receipt email", parent: epic.identifier });
  Object.assign(ref, { E: epic.identifier, T: t.identifier, U: u.identifier });
  Object.assign(ids, { E: epic.id, T: t.id, U: u.id });
  // An epic an idea links for delivery, and one beneath a promoted epic: both are a plan record's work.
  const idea = plan.capture({ title: "Payments", maturity: "shaped", plan: READY_PLAN }, "VP", { person: { via: "plan_view" } });
  const linked = ws.store.createIssue({ title: "Payments rails", kind: "epic" });
  plan.adopt(idea.id, linked.identifier, "agent");
  const promotedIdea = plan.capture({ title: "Search", maturity: "shaped", plan: READY_PLAN }, "VP", { person: { via: "plan_view" } });
  const promoted = plan.promote(promotedIdea.id, "agent");
  const sub = ws.store.createIssue({ title: "Search ranking", kind: "epic", parent: promoted.identifier });
  const done = ws.store.createIssue({ title: "Old checkout", kind: "epic" });
  ws.store.updateIssue(done.id, { status: "done" }, "agent");
  const task = ws.store.createIssue({ title: "Loose task" });
  const fresh = ws.store.createIssue({ title: "Onboarding", kind: "epic" });
  Object.assign(ref, { L: linked.identifier, S: sub.identifier, D: done.identifier, K: task.identifier, F: fresh.identifier });
  ws.store.db.close();
  expect((await runBundledCli(["config", "set", "humanName", "VP"], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT })).status).toBe(0);
  [mcpOff, mcpOn] = await Promise.all([
    startMcpClient({ home, cwd, agent: CONTRACT_AGENT }),
    startMcpClient({ home, cwd, agent: CONTRACT_AGENT, env: ON }),
  ]);
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  overrideLabsEnvForTests(null);
  await Promise.all([mcpOff?.close(), mcpOn?.close()]);
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
  if (cwd) rmSync(cwd, { recursive: true, force: true });
});

describe("a plain epic on a horizon, in the store", () => {
  it("makes the epic the horizon's member, gives its tasks the horizon and counts them in its progress", () => {
    const { epic, epicId, task, taskId } = freshEpic("Store epic");
    withStore((store) => {
      const plan = store.plan();
      const before = plan.view().horizons.find((h) => h.id === ids.next)!;
      const answer = plan.scheduleEpic(epic, ref.next, "VP", person);
      expect(answer).toEqual({ id: epicId, identifier: epic, title: "Store epic", horizon: { id: ids.next, identifier: ref.next, name: "Next", date: null } });
      expect(store.milestones().get(ref.next).members.map((m) => m.identifier)).toContain(epic);
      // Both readings of the axis: the shipped walk and the unified workflow's.
      expect(plan.horizonsOf([taskId]).get(taskId)?.identifier).toBe(ref.next);
      expect(plan.horizonsOf([taskId], { decoupled: true }).get(taskId)?.identifier).toBe(ref.next);
      const after = plan.view().horizons.find((h) => h.id === ids.next)!;
      expect(after.memberCount).toBe(before.memberCount + 1);
      expect(after.units.total).toBe(before.units.total + 1);
      // Taking it off takes its work with it.
      expect(plan.scheduleEpic(epic, null, "VP", person).horizon).toBeNull();
      expect(plan.horizonsOf([taskId]).get(taskId)).toBeUndefined();
      expect(store.milestones().get(ref.next).members.map((m) => m.identifier)).not.toContain(epic);
      void task;
    });
  });

  it("refuses an agent, naming the write as the person's, and writes nothing", () => {
    const { epic, epicId } = freshEpic("Agent epic");
    withStore((store) => {
      expect(() => store.plan().scheduleEpic(epic, ref.H, "agent")).toThrow(/horizon of .* is the person's call, not an agent's/);
      const row = store.db.prepare("SELECT plan_horizon_id FROM issues WHERE id = ?").get(epicId) as { plan_horizon_id: string | null };
      expect(row.plan_horizon_id).toBeNull();
    });
  });

  it("refuses what is not an open plain epic, whoever asks", () => {
    withStore((store) => {
      const plan = store.plan();
      expect(() => plan.scheduleEpic(ref.K, ref.H, "VP", person)).toThrow(/is a task: only an epic is scheduled on a horizon/);
      expect(() => plan.scheduleEpic(ref.L, ref.H, "VP", person)).toThrow(/is the work of the idea "Payments"/);
      expect(() => plan.scheduleEpic(ref.S, ref.H, "VP", person)).toThrow(/is the work of ACM-\d+: its horizon is that record's/);
      expect(() => plan.scheduleEpic(ref.D, ref.H, "VP", person)).toThrow(/is done: a finished epic keeps the horizon/);
      expect(() => plan.scheduleEpic(ref.F, ref.E, "VP", person)).toThrow(/is not a horizon/);
      expect(plan.epicScheduleRefusal(ref.F)).toBeNull();
      expect(plan.epicScheduleRefusal(ref.D)).toMatch(/is done/);
    });
  });

  it("holds the horizon's removal back while the epic holds open work, and keeps a finished epic on the horizon it finished on", () => {
    const { epic, epicId, task } = freshEpic("Removal epic");
    withStore((store) => {
      const plan = store.plan();
      const horizon = plan.createHorizon({ name: "Spring", date: null }, "VP", { person: { via: "plan_view" } });
      plan.scheduleEpic(epic, horizon.identifier, "VP", person);
      expect(() => plan.removeHorizon(horizon.identifier, "VP", person)).toThrow(new RegExp(`${epic}: move it to another horizon or unschedule it`));
      store.updateIssue(task, { status: "done" }, "agent");
      store.updateIssue(epic, { status: "done" }, "agent");
      plan.removeHorizon(horizon.identifier, "VP", person);
      // A finished epic cannot be scheduled again, so removing the horizon keeps where it shipped; the plan reads it as on none.
      const row = store.db.prepare("SELECT plan_horizon_id FROM issues WHERE id = ?").get(epicId) as { plan_horizon_id: string | null };
      expect(row.plan_horizon_id).toBe(horizon.id);
      expect(plan.epicHorizon(epic).horizon).toBeNull();
      expect(plan.plainEpics().find((feature) => feature.id === epicId)?.horizonId).toBeNull();
    });
  });
});

describe("a plain epic that becomes a plan record's work", () => {
  it("places nothing once linked to an idea, and lets the person take the horizon it kept off", () => {
    withStore((store) => {
      const plan = store.plan();
      const autumn = plan.createHorizon({ name: "Autumn", date: null }, "VP", { person: { via: "plan_view" } });
      const adopted = freshEpic("Adopted epic");
      plan.scheduleEpic(adopted.epic, autumn.identifier, "VP", person);
      const idea = plan.view().ideas.find((i) => i.title === "Payments")!;
      plan.adopt(idea.id, adopted.epic, "agent");
      // The idea's horizon is its work's: the epic is not Autumn's member any more, and Autumn holds nothing open.
      expect(store.milestones().get(autumn.identifier).members.map((m) => m.identifier)).toEqual([]);
      expect(plan.horizonsOf([adopted.taskId]).get(adopted.taskId)?.identifier).not.toBe(autumn.identifier);
      // So Autumn may go with the value still kept, and the value goes with it.
      plan.removeHorizon(autumn.identifier, "VP", person);
      expect(plan.epicHorizon(adopted.epic).horizon).toBeNull();
      expect((store.db.prepare("SELECT plan_horizon_id FROM issues WHERE id = ?").get(adopted.epicId) as { plan_horizon_id: string | null }).plan_horizon_id).toBeNull();
      // Another, kept on Next: a new horizon is the record's call; taking off the one it kept is the person's.
      const kept = freshEpic("Kept epic");
      plan.scheduleEpic(kept.epic, ref.next, "VP", person);
      plan.adopt(idea.id, kept.epic, "agent");
      expect(() => plan.scheduleEpic(kept.epic, ref.H, "VP", person)).toThrow(/is the work of the idea "Payments"/);
      expect(() => plan.scheduleEpic(kept.epic, null, "agent")).toThrow(/is the person's call, not an agent's/);
      expect(plan.scheduleEpic(kept.epic, null, "VP", person).horizon).toBeNull();
    });
  });

  it("keeps a person's horizon on an epic moved beneath a promoted one, which the person may take off", () => {
    withStore((store) => {
      const plan = store.plan();
      const winter = plan.createHorizon({ name: "Winter", date: null }, "VP", { person: { via: "plan_view" } });
      const moved = freshEpic("Moved epic");
      plan.scheduleEpic(moved.epic, winter.identifier, "VP", person);
      const promoted = plan.view().ideas.find((i) => i.title === "Search")!;
      store.updateIssue(moved.epic, { parent: promoted.id }, "agent");
      // Placed by a person, as a hand placement is: it stays, and holds the horizon's removal back.
      expect(store.milestones().get(winter.identifier).members.map((m) => m.identifier)).toEqual([moved.epic]);
      expect(() => plan.removeHorizon(winter.identifier, "VP", person)).toThrow(new RegExp(`${moved.epic}: move it to another horizon or unschedule it`));
      expect(() => plan.scheduleEpic(moved.epic, ref.H, "VP", person)).toThrow(/is the work of [A-Z]+-\d+: its horizon is that record's/);
      plan.scheduleEpic(moved.epic, null, "VP", person);
      expect(store.milestones().get(winter.identifier).members).toEqual([]);
      plan.removeHorizon(winter.identifier, "VP", person);
    });
  });

  it("refuses to convert a scheduled plain epic into an idea until the person takes it off", () => {
    const { epic } = freshEpic("Convertible epic");
    withStore((store) => {
      const plan = store.plan();
      const bare = store.createIssue({ title: "Bare epic", kind: "epic" });
      plan.scheduleEpic(bare.identifier, ref.next, "VP", person);
      expect(() => plan.convertTicket(bare.identifier, "agent")).toThrow(new RegExp(`is scheduled on horizon ${ref.next} \\(the person takes it off first\\)`));
      plan.scheduleEpic(bare.identifier, null, "VP", person);
      expect(plan.convertTicket(bare.identifier, "agent").idea.horizonId).toBeNull();
      void epic;
    });
  });
});

describe("the CLI", () => {
  it("lets the person schedule a plain epic with the experiment on, and refuses an agent", async () => {
    const agent = await cli(ON, "idea", "set", ref.E, "--horizon", ref.H);
    expect(agent.status).not.toBe(0);
    expect(agent.stderr).toMatch(/is the person's call, not an agent's/);
    const set = await cli(ON, "idea", "set", ref.E, "--horizon", ref.H, "--person", "--json");
    expect(set.status, set.stderr).toBe(0);
    expect(JSON.parse(set.stdout)).toMatchObject({ identifier: ref.E, horizon: { identifier: ref.H, name: "Now" } });
    const text = await cli(ON, "idea", "set", ref.E, "--horizon", ref.H, "--person");
    expect(text.stdout.trim()).toBe(`${ref.E} Checkout redesign: on ◇ Now`);
    const other = await cli(ON, "idea", "set", ref.E, "--title", "Renamed", "--person");
    expect(other.status).not.toBe(0);
    expect(other.stderr).toMatch(/is a plain epic \(no idea behind it\): staple idea set takes only --horizon H\|none --person for it, not --title/);
    expect(withStore((store) => store.plan().horizonsOf([ids.T]).get(ids.T)?.identifier)).toBe(ref.H);
  });

  it("answers as before with the experiment off", async () => {
    const off = await cli({}, "idea", "set", ref.F, "--horizon", ref.H, "--person");
    expect(off.status).not.toBe(0);
    expect(off.stderr).toMatch(new RegExp(`${ref.F} is not part of the plan \\(it is an epic\\)\\. Adopt it onto an idea to link it\\.`));
  });
});

describe("MCP", () => {
  it("refuses an agent's horizon on a plain epic with the experiment on, and any other field too", async () => {
    const horizon = await mcpOn.call("update_idea", { ws: WS, ref: ref.F, horizon: ref.H });
    expect(horizon.isError).toBe(true);
    expect(errorText(horizon)).toMatch(/horizon of .* is the person's call, not an agent's/);
    const title = await mcpOn.call("update_idea", { ws: WS, ref: ref.F, title: "Renamed" });
    expect(title.isError).toBe(true);
    expect(errorText(title)).toMatch(/update_idea sets only its horizon, which is the person's, not title\. Edit the epic itself with update_task/);
    expect(withStore((store) => store.plan().epicHorizon(ref.F).horizon)).toBeNull();
  });

  it("answers as before with the experiment off", async () => {
    const off = await mcpOff.call("update_idea", { ws: WS, ref: ref.F, horizon: ref.H });
    expect(off.isError).toBe(true);
    expect(errorText(off)).toMatch(/is not part of the plan \(it is an epic\)\. Adopt it onto an idea to link it\./);
  });
});

describe("HTTP", () => {
  it("schedules a plain epic from the page, carries it on the detail and gives its tasks the ◇", async () => {
    const { epic, epicId, task } = freshEpic("Page epic");
    await withUnified(true, async () => {
      const detail = await http(`/api/issue?ws=${WS}&ref=${epic}`);
      expect(detail.status).toBe(200);
      expect(detail.body.epicHorizon).toEqual({ horizon: null, effective: null, horizons: [{ id: ids.H, identifier: ref.H, name: "Now", date: null }, { id: ids.next, identifier: ref.next, name: "Next", date: null }], refusal: null });
      // Its state as the Roadmap lists it: nothing under it has begun.
      expect(detail.body.epicState).toBe("not_started");
      const write = await http("/api/plan/epic-horizon", { ref: epicId, horizon: ids.next });
      expect(write.status, JSON.stringify(write.body)).toBe(200);
      expect(write.body.epic).toMatchObject({ identifier: epic, horizon: { identifier: ref.next } });
      // The answer's plan keeps its plain epics, so the Roadmap does not drop them until a reload.
      expect((write.body.plan.features as Array<{ identifier: string; horizonId: string | null }>).find((f) => f.identifier === epic)).toMatchObject({ horizonId: ids.next });
      expect((await http(`/api/issue?ws=${WS}&ref=${epic}`)).body.epicHorizon.horizon).toMatchObject({ identifier: ref.next });
      const rows = (await http(`/api/issues?ws=${WS}`)).body as any[];
      expect(rows.find((r) => r.issue.identifier === task)?.horizon?.identifier).toBe(ref.next);
      // The Features read lists it as a plain epic on that horizon, where the Roadmap draws it.
      const features = (await http(`/api/plan?ws=${WS}`)).body.features as Array<{ identifier: string; horizonId: string | null; plan: null }>;
      expect(features.find((f) => f.identifier === epic)).toMatchObject({ horizonId: ids.next, plan: null });
      // The rest of the horizon's tasks and those of All workspaces read it the same.
      const all = (await http("/api/issues")).body as any[];
      expect(all.find((r) => r.issue.identifier === task && r.workspace === WS)?.horizon?.identifier).toBe(ref.next);
      // A finished epic or a plan record's work reads its reason, and the route refuses it.
      expect((await http(`/api/issue?ws=${WS}&ref=${ref.L}`)).body.epicHorizon.refusal).toMatch(/is the work of the idea "Payments"/);
      expect((await http("/api/plan/epic-horizon", { ref: ref.D, horizon: ids.H })).status).toBe(409);
      expect((await http("/api/plan/epic-horizon", { ref: epicId })).status).toBe(409);
    });
  });

  it("has no such route and no such detail field with the experiment off", async () => {
    await withUnified(false, async () => {
      const write = await http("/api/plan/epic-horizon", { ref: ref.F, horizon: ids.H });
      expect(write.status).toBe(404);
      const off = (await http(`/api/issue?ws=${WS}&ref=${ref.F}`)).body;
      expect(off).not.toHaveProperty("epicHorizon");
      expect(off).not.toHaveProperty("epicState");
      expect(withStore((store) => store.plan().epicHorizon(ref.F).horizon)).toBeNull();
    });
  });
});
