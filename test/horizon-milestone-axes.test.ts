/**
 * A horizon says when; a milestone says what ships together. With the unified workflow on, a task
 * under an epic on horizon H that a person puts in milestone M reports both: `/api/issues` gives
 * it horizon H and milestones [M], H's progress still counts it, and `/api/milestones` lists M
 * without H. With the experiment off every route answers what it answered before.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { overrideLabsEnvForTests } from "../src/core/labs-registry.js";
import { openWorkspace } from "../src/core/open.js";
import { unifiedWorkflowOn } from "../src/core/unified-workflow.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const ACME = "acme";
const BETA = "beta";
const person = { person: { via: "plan_view" } } as const;

let home: string;
let acmeDb: string;
let hub: UiHandle;
let single: UiHandle;
/** Identifiers in acme: the horizon H, the epic E on it, T (in M) and U under E, the milestones M and N. */
const ref = { H: "", next: "", E: "", T: "", U: "", M: "", N: "", betaH: "", betaM: "" };
const ids = { H: "", E: "", T: "", U: "", M: "", N: "" };

function seed(slug: string): { dbPath: string; horizon: string; horizonId: string; epic: string; epicId: string; next: string } {
  const ws = initWorkspace({ global: true, slug });
  const plan = ws.store.plan();
  plan.upgradeRecords();
  const [now, next] = plan.view().horizons;
  if (!now || !next) throw new Error("an enabled plan has its default horizons");
  // Dated, so the milestones list carries it while the experiment is off.
  plan.updateHorizon(now.id, { name: "MVP", date: "2027-02-26" }, "Mira", person);
  const idea = plan.capture({ title: "Checkout", maturity: "shaped", plan: READY_PLAN, horizon: now.id }, "Mira", person);
  const epic = ws.store.createIssue({ title: "Checkout redesign", kind: "epic" });
  plan.adopt(idea.id, epic.identifier, "agent");
  ws.store.db.close();
  return { dbPath: ws.dbPath, horizon: now.identifier, horizonId: now.id, epic: epic.identifier, epicId: epic.id, next: next.identifier };
}

async function get(ui: UiHandle, path: string): Promise<any> {
  const response = await fetch(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}${path}`, { headers: { "x-staple-token": ui.token } });
  expect(response.status, path).toBe(200);
  return response.json();
}

function withUnified<T>(on: boolean, read: () => Promise<T>): Promise<T> {
  overrideLabsEnvForTests(on ? "unifiedWorkflow=on" : null);
  return read().finally(() => overrideLabsEnvForTests(null));
}

const row = (rows: any[], identifier: string, workspace = ACME) => rows.find((r) => r.issue.identifier === identifier && r.workspace === workspace);
const listed = (rows: any[]) => rows.map((r) => (r.workspace ? `${r.workspace}:${r.milestone.identifier}` : r.milestone.identifier)).sort();

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-horizon-axes-"));
  process.env.STAPLE_HOME = home;
  const acme = seed(ACME);
  acmeDb = acme.dbPath;
  Object.assign(ref, { H: acme.horizon, next: acme.next, E: acme.epic });
  Object.assign(ids, { H: acme.horizonId, E: acme.epicId });
  const { store } = openWorkspace(acme.dbPath);
  try {
    const t = store.createIssue({ title: "Card form", parent: acme.epic });
    const u = store.createIssue({ title: "Receipt email", parent: acme.epic });
    const m = store.milestones().create({ title: "Spring launch", targetDate: "2027-03-01" }, "Mira") as { milestone: { id: string; identifier: string } };
    const n = store.milestones().create({ title: "Payments partner demo" }, "Mira") as { milestone: { id: string; identifier: string } };
    store.milestones().addMember(m.milestone.identifier, t.identifier, {}, "Mira");
    Object.assign(ref, { T: t.identifier, U: u.identifier, M: m.milestone.identifier, N: n.milestone.identifier });
    Object.assign(ids, { T: t.id, U: u.id, M: m.milestone.id, N: n.milestone.id });
  } finally {
    store.db.close();
  }
  const beta = seed(BETA);
  const { store: betaStore } = openWorkspace(beta.dbPath);
  try {
    const m = betaStore.milestones().create({ title: "Beta cut" }, "Mira") as { milestone: { identifier: string } };
    Object.assign(ref, { betaH: beta.horizon, betaM: m.milestone.identifier });
  } finally {
    betaStore.db.close();
  }
  hub = startUiServer({ port: 0, hub: true });
  single = startUiServer({ port: 0, hub: false, db: acme.dbPath });
  await Promise.all([once(hub.server, "listening"), once(single.server, "listening")]);
}, 60_000);

afterAll(() => {
  overrideLabsEnvForTests(null);
  hub?.close();
  single?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

describe("the two axes in the store", () => {
  it("walks past a plain milestone to the epic's horizon only when asked to read the horizon on its own axis", () => {
    const { store } = openWorkspace(acmeDb);
    try {
      const plan = store.plan();
      // The shipped walk stops at T's own membership in M: no horizon, as before.
      expect(plan.horizonsOf([ids.T]).get(ids.T)).toBeUndefined();
      expect(plan.horizonsOf([ids.U]).get(ids.U)?.identifier).toBe(ref.H);
      const decoupled = plan.horizonsOf([ids.T, ids.U, ids.E, ids.M], { decoupled: true });
      expect(decoupled.get(ids.T)?.identifier).toBe(ref.H);
      expect(decoupled.get(ids.U)?.identifier).toBe(ref.H);
      expect(decoupled.get(ids.E)?.identifier).toBe(ref.H);
      // A plain milestone is no horizon's work.
      expect(decoupled.get(ids.M)).toBeUndefined();
    } finally {
      store.db.close();
    }
  });

  it("names a row's plain milestones nearest first and never a horizon", () => {
    const { store } = openWorkspace(acmeDb);
    try {
      const milestones = store.milestones().milestonesOf([ids.T, ids.U, ids.E], store.plan().horizonIds());
      expect(milestones.get(ids.T)).toEqual([{ id: ids.M, identifier: ref.M, title: "Spring launch", via: null }]);
      // E is the horizon's member through the plan, which is the other axis.
      expect(milestones.get(ids.E)).toBeUndefined();
      expect(milestones.get(ids.U)).toBeUndefined();
      // With nothing called a horizon, the plan's membership is a milestone like any other.
      expect(store.milestones().milestonesOf([ids.U], new Set()).get(ids.U)).toEqual([{ id: ids.H, identifier: ref.H, title: "MVP", via: ref.E }]);
    } finally {
      store.db.close();
    }
  });

  it("counts T in H's progress and in M's, both before and after it lands", () => {
    const { store } = openWorkspace(acmeDb);
    try {
      const horizonBefore = store.milestones().get(ref.H).progress;
      const leaves = store.milestones().get(ref.H).members.map((m) => m.identifier);
      expect(leaves).toEqual([ref.E]);
      expect(horizonBefore.total).toBe(2);
      expect(store.milestones().get(ref.M).progress.total).toBe(1);
      const planHorizon = () => store.plan().view().horizons.find((h) => h.identifier === ref.H)!;
      const doneBefore = planHorizon().units.done;
      store.updateIssue(ref.T, { status: "done" }, "Mira");
      expect(store.milestones().get(ref.H).progress.counts.done).toBe(horizonBefore.counts.done + 1);
      expect(store.milestones().get(ref.M).progress.counts.done).toBe(1);
      expect(planHorizon().units.done).toBe(doneBefore + 1);
      store.updateIssue(ref.T, { status: "todo" }, "Mira");
    } finally {
      store.db.close();
    }
  });
});

describe("/api/issues", () => {
  it("with the experiment off, T reports no horizon and rows carry no milestones field, as before", async () => {
    expect(unifiedWorkflowOn()).toBe(false);
    const rows = await get(single, `/api/issues?ws=${ACME}`);
    const t = row(rows, ref.T);
    expect(t.horizon).toBeNull();
    expect(t.milestoneId).toBe(ids.M);
    expect(row(rows, ref.U).horizon.identifier).toBe(ref.H);
    expect(rows.some((r: Record<string, unknown>) => "milestones" in r)).toBe(false);
  });

  it("with it on, T reports horizon H and milestone M, and a row never names a horizon as a milestone", async () => {
    const rows = await withUnified(true, () => get(single, `/api/issues?ws=${ACME}`));
    const t = row(rows, ref.T);
    expect(t.horizon).toMatchObject({ identifier: ref.H, name: "MVP", date: "2027-02-26" });
    expect(t.milestones).toEqual([{ id: ids.M, identifier: ref.M, title: "Spring launch", via: null }]);
    expect(row(rows, ref.U)).toMatchObject({ horizon: { identifier: ref.H }, milestones: [] });
    expect(row(rows, ref.E)).toMatchObject({ horizon: { identifier: ref.H }, milestones: [] });
    // Every other field is what the experiment off answers.
    const off = await get(single, `/api/issues?ws=${ACME}`);
    const strip = (r: any) => {
      const { milestones: _milestones, horizon: _horizon, ...rest } = r;
      return rest;
    };
    expect(rows.map(strip)).toEqual(off.map(strip));
    expect(rows.length).toBe(off.length);
  });

  it("answers both axes on All workspaces too", async () => {
    const rows = await withUnified(true, () => get(hub, "/api/issues"));
    expect(row(rows, ref.T)).toMatchObject({ horizon: { identifier: ref.H }, milestones: [{ identifier: ref.M }] });
    const betaEpic = rows.find((r: any) => r.workspace === BETA && r.issue.kind === "epic");
    expect(betaEpic).toMatchObject({ horizon: { identifier: ref.betaH }, milestones: [] });
    const off = await get(hub, "/api/issues");
    expect(row(off, ref.T).horizon).toBeNull();
    expect(off.some((r: Record<string, unknown>) => "milestones" in r)).toBe(false);
  });
});

describe("/api/milestones", () => {
  it("with the experiment off, lists the dated horizon beside the milestones, as before", async () => {
    expect(listed(await get(single, `/api/milestones?ws=${ACME}`))).toEqual([ref.H, ref.M, ref.N].sort());
    expect(listed(await get(single, `/api/milestones?ws=${ACME}&all=1`))).toEqual([ref.H, ref.M, ref.N].sort());
  });

  it("with it on, leaves out every horizon, open or all, and keeps each milestone's row as it was", async () => {
    const off = await get(single, `/api/milestones?ws=${ACME}`);
    const on = await withUnified(true, () => get(single, `/api/milestones?ws=${ACME}`));
    expect(listed(on)).toEqual([ref.M, ref.N].sort());
    expect(on).toEqual(off.filter((r: any) => r.milestone.identifier !== ref.H));
    const all = await withUnified(true, () => get(single, `/api/milestones?ws=${ACME}&all=1`));
    expect(listed(all)).toEqual([ref.M, ref.N].sort());
  });

  it("leaves horizons out on All workspaces, each row still tagged with its workspace", async () => {
    const off = await get(hub, "/api/milestones");
    expect(listed(off)).toEqual([`${ACME}:${ref.H}`, `${ACME}:${ref.M}`, `${ACME}:${ref.N}`, `${BETA}:${ref.betaH}`, `${BETA}:${ref.betaM}`].sort());
    const on = await withUnified(true, () => get(hub, "/api/milestones"));
    expect(listed(on)).toEqual([`${ACME}:${ref.M}`, `${ACME}:${ref.N}`, `${BETA}:${ref.betaM}`].sort());
  });

  it("still answers a horizon by its ref on /api/milestone, which the Roadmap reads", async () => {
    const view = await withUnified(true, () => get(single, `/api/milestone?ws=${ACME}&ref=${ref.H}`));
    expect(view.milestone.identifier).toBe(ref.H);
    expect(view.progress.total).toBe(2);
  });
});

describe("work the plan puts on a horizon directly, then a person puts in a milestone", () => {
  it("keeps its horizon with the experiment on, and reports what it always did with it off", async () => {
    // Its own workspace, so the lists pinned above keep their exact answers.
    const ws = initWorkspace({ global: true, slug: "gamma" });
    const plan = ws.store.plan();
    plan.upgradeRecords();
    const [now] = plan.view().horizons;
    const idea = plan.capture({ title: "Refunds", maturity: "shaped", plan: READY_PLAN, horizon: now!.id }, "Mira", person);
    // A task the idea delivers directly, and an epic it delivers with a child under it.
    const direct = ws.store.createIssue({ title: "Refund button" });
    const epic = ws.store.createIssue({ title: "Refund ledger", kind: "epic" });
    const child = ws.store.createIssue({ title: "Ledger export", parent: epic.identifier });
    plan.adopt(idea.id, direct.identifier, "agent");
    plan.adopt(idea.id, epic.identifier, "agent");
    const m = ws.store.milestones().create({ title: "Support week" }, "Mira") as { milestone: { identifier: string } };
    ws.store.milestones().addMember(m.milestone.identifier, direct.identifier, {}, "Mira");
    ws.store.milestones().addMember(m.milestone.identifier, epic.identifier, {}, "Mira");
    const ids = [direct.id, epic.id, child.id];
    const shipped = ws.store.plan().horizonsOf(ids);
    const decoupled = ws.store.plan().horizonsOf(ids, { decoupled: true });
    ws.store.db.close();
    // The shipped walk: a person's milestone ends it, so none of the three reports the horizon.
    expect(ids.map((id) => shipped.get(id)?.identifier ?? null)).toEqual([null, null, null]);
    expect(ids.map((id) => decoupled.get(id)?.identifier)).toEqual([now!.identifier, now!.identifier, now!.identifier]);
    const server = startUiServer({ port: 0, hub: false, db: ws.dbPath });
    await once(server.server, "listening");
    try {
      const on = await withUnified(true, () => get(server, "/api/issues?ws=gamma"));
      for (const identifier of [direct.identifier, epic.identifier, child.identifier]) {
        expect(row(on, identifier, "gamma")).toMatchObject({ horizon: { identifier: now!.identifier }, milestones: [{ identifier: m.milestone.identifier }] });
      }
      expect(row(on, child.identifier, "gamma").milestones).toEqual([expect.objectContaining({ identifier: m.milestone.identifier, via: epic.identifier })]);
      const off = await get(server, "/api/issues?ws=gamma");
      expect([direct, epic, child].map((issue) => row(off, issue.identifier, "gamma").horizon)).toEqual([null, null, null]);
    } finally {
      server.close();
    }
  });
});
