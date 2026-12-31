/**
 * A horizon says when; a milestone says what ships together. With the unified workflow on, a task
 * under an epic on horizon H that a person puts in milestone M reports both: `/api/issues` gives
 * it horizon H and milestones [M], H's progress still counts it, and `/api/milestones` lists both
 * M and H. With the experiment off every route answers what it answered before.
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
const ref = { H: "", next: "", E: "", T: "", U: "", M: "", N: "", betaH: "", betaNext: "", betaM: "" };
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
  plan.capture({ title: "Post-MVP", maturity: "shaped", plan: READY_PLAN, horizon: next.id }, "Mira", person);
  plan.createHorizon({ name: "Untouched" }, "Mira", person);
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
    Object.assign(ref, { betaH: beta.horizon, betaNext: beta.next, betaM: m.milestone.identifier });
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

  it("lists dated and undated roadmap work beside plain milestones, with metadata only when unified", async () => {
    const off = await get(single, `/api/milestones?ws=${ACME}`);
    expect(off.every((r: any) => !("roadmap" in r))).toBe(true);
    for (const suffix of ["", "&all=1"]) {
      const on = await withUnified(true, () => get(single, `/api/milestones?ws=${ACME}${suffix}`));
      expect(on.map((r: any) => r.milestone.identifier)).toEqual([ref.H, ref.M, ref.next, ref.N]);
      expect(on[0].roadmap).toEqual({ rank: expect.any(Number), archived: false, reopened: false, ideaCount: 1, featureCount: 1 });
      expect(on[2].roadmap).toMatchObject({ ideaCount: 1, featureCount: 1, queueDisabledReason: "No open work to queue." });
      expect(on[1].roadmap).toBeNull();
      expect(on[3].roadmap).toBeNull();
    }
  });

  it("applies the same visibility and ordering across all workspaces", async () => {
    const off = await get(hub, "/api/milestones");
    expect(listed(off)).toEqual([`${ACME}:${ref.H}`, `${ACME}:${ref.M}`, `${ACME}:${ref.N}`, `${BETA}:${ref.betaH}`, `${BETA}:${ref.betaM}`].sort());
    const on = await withUnified(true, () => get(hub, "/api/milestones"));
    expect(listed(on)).toEqual([...listed(off), `${ACME}:${ref.next}`, `${BETA}:${ref.betaNext}`].sort());
    expect(on.map((r: any) => r.milestone.targetDate)).toEqual(["2027-02-26", "2027-02-26", "2027-03-01", null, null, null, null]);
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

async function post(path: string, body: Record<string, unknown>, status = 200) {
  const origin = `http://127.0.0.1:${(hub.server.address() as AddressInfo).port}`;
  const response = await fetch(origin + path, {
    method: "POST", headers: { "x-staple-token": hub.token, origin, "content-type": "application/json" },
    body: JSON.stringify({ actor: "Mira", ...body }),
  });
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(status);
  return answer;
}

describe("unified delivery", () => {
  it("selects the same snapshot owners as the list, ordered by queue, date, rank and number", async () => {
    const ws = "order";
    const { store } = initWorkspace({ global: true, slug: ws });
    try {
      const plan = store.plan();
      const ms = store.milestones();
      const horizon = (name: string) => plan.createHorizon({ name }, "Mira", person).id;
      const goal = horizon("Goal");
      const manual = horizon("Manual");
      const dated = horizon("Dated");
      const queued = horizon("Queued");
      const derived = horizon("Epic");
      const dropped = horizon("Dropped");
      const idea = plan.capture({ title: "Discard", maturity: "shaped", plan: READY_PLAN, horizon: dropped }, "Mira", person);
      plan.update(idea.id, { maturity: "dropped" }, "Mira", person);
      const options = { horizons: "unified" } as const;
      expect(ms.listedIds(options)).toEqual([]);
      const first = store.createIssue({ title: "First", kind: "milestone" });
      const last = store.createIssue({ title: "Last", kind: "milestone" });
      const early = store.createIssue({ title: "Early", kind: "milestone" });
      ms.update(early.id, { targetDate: "2027-01-01" }, "Mira");
      plan.setHorizonRun(goal, { goal: ["Pass"] }, "Mira", person);
      ms.addMember(manual, store.createIssue({ title: "Task" }).id, {}, "Mira");
      plan.updateHorizon(manual, { before: goal }, "Mira", person);
      plan.updateHorizon(dated, { date: "2027-03-01" }, "Mira", person);
      // A queue entry from another device can arrive before its work.
      store.db.prepare("INSERT INTO queue_entries (issue_id, rank, added_by, added_at) VALUES (?, 1024, 'Mira', '2026-11-07T00:00:00.000Z')").run(queued);
      plan.scheduleEpic(store.createIssue({ title: "Feature", kind: "epic" }).id, derived, "Mira", person);
      const expected = [queued, early.id, dated, manual, goal, derived, first.id, last.id];
      expect(ms.listedIds(options).sort()).toEqual([...expected].sort());
      expect(ms.list({ horizons: false }).map(r => r.milestone.id)).toEqual([early.id, first.id, last.id]);
      const rows = await withUnified(true, () => get(hub, `/api/milestones?ws=${ws}`));
      expect(rows.map((r: any) => r.milestone.id)).toEqual(expected);
      expect(rows[5].roadmap).toMatchObject({ ideaCount: 0, featureCount: 1 });
    } finally {
      store.db.close();
    }
  });

  it("counts carried ideas and scheduled plain epics even when a different milestone owns their tickets", async () => {
    const ws = "features";
    const { store } = initWorkspace({ global: true, slug: ws });
    try {
      const plan = store.plan();
      const [now, next] = plan.view().horizons;
      const parent = plan.capture({ title: "Parent", maturity: "shaped", plan: READY_PLAN, horizon: now!.id }, "Mira", person);
      plan.capture({ title: "Child", maturity: "exploring", parent: parent.id }, "Mira", person);
      const epic = store.createIssue({ title: "Feature", kind: "epic" });
      plan.scheduleEpic(epic.id, next!.id, "Mira", person);
      const plain = store.createIssue({ title: "Other", kind: "milestone" });
      store.milestones().addMember(plain.id, epic.id, {}, "Mira");
      const rows = await withUnified(true, () => get(hub, `/api/milestones?ws=${ws}`));
      expect(rows[1].roadmap.queueDisabledReason).toBeUndefined(); // The open epic is placed elsewhere by hand.
      expect(rows).toMatchObject([
        { milestone: { id: now!.id }, roadmap: { ideaCount: 1, featureCount: 2 } },
        { milestone: { id: next!.id }, roadmap: { ideaCount: 0, featureCount: 1 }, memberCount: 0 },
        { milestone: { id: plain.id }, roadmap: null, memberCount: 1 },
      ]);
    } finally {
      store.db.close();
    }
  });

  it("counts direct work outside feature rows only on the milestone where it is visible", async () => {
    const ws = "other-work";
    const { store } = initWorkspace({ global: true, slug: ws });
    try {
      const plan = store.plan();
      const [now, next] = plan.view().horizons;
      const capture = (title: string) => plan.capture({ title, maturity: "shaped", plan: READY_PLAN, horizon: now!.id }, "Mira", person);
      const idea = capture("Checkout");
      const linked = store.createIssue({ title: "Card form" });
      plan.adopt(idea.id, linked.id, "agent");
      plan.promote(capture("Settings").id, "Mira", person);
      const epic = store.createIssue({ title: "Support", kind: "epic" });
      plan.scheduleEpic(epic.id, now!.id, "Mira", person);
      const ms = store.milestones();
      ms.addMember(now!.id, linked.id, {}, "Mira");
      const read = (on: boolean) => withUnified(on, () => get(hub, `/api/plan?ws=${ws}`));
      expect((await read(false)).horizons[0]).not.toHaveProperty("otherWorkCount");
      expect((await read(true)).horizons[0]).toMatchObject({ memberCount: 3, otherWorkCount: 0, openOtherWorkCount: 0 });
      const task = store.createIssue({ title: "Update release notes" });
      ms.addMember(now!.id, task.id, {}, "Mira");
      ms.addMember(now!.id, store.createIssue({ title: "Fix checkout", kind: "bug" }).id, {}, "Mira");
      store.updateIssue(task.id, { status: "done" }, "Mira");
      expect((await read(true)).horizons[0]).toMatchObject({ memberCount: 5, otherWorkCount: 2, openOtherWorkCount: 1 });
      // The hand-placed link stays behind after the feature moves.
      plan.update(idea.id, { horizon: next!.id }, "Mira", person);
      expect((await read(true)).horizons.slice(0, 2)).toMatchObject([
        { otherWorkCount: 3, openOtherWorkCount: 2 }, { memberCount: 0, otherWorkCount: 0 },
      ]);
    } finally {
      store.db.close();
    }
  });

  it("counts pinned children of linked and plain epics inside their features, including nested work", () => {
    const { store } = initWorkspace({ global: true, slug: "represented" });
    try {
      const plan = store.plan();
      const [from] = plan.view().horizons;
      const idea = plan.capture({ title: "Checkout", maturity: "shaped", plan: READY_PLAN, horizon: from!.id }, "Mira", person);
      const linked = store.createIssue({ title: "Cart", kind: "epic" });
      const plain = store.createIssue({ title: "Support", kind: "epic" });
      plan.adopt(idea.id, linked.id, "agent");
      plan.scheduleEpic(plain.id, from!.id, "Mira", person);
      for (const root of [linked, plain]) {
        const child = store.createIssue({ title: "Child", parent: root.id });
        const nested = store.createIssue({ title: "Nested", parent: child.id });
        for (const task of [child, nested]) store.milestones().addMember(from!.id, task.id, {}, "Mira");
      }
      expect(plan.view({ unified: true }).horizons[0]).toMatchObject({ memberCount: 6, otherWorkCount: 0, openOtherWorkCount: 0 });
    } finally {
      store.db.close();
    }
  });

  it("reports pinned work of carried ideas but skips sub-ideas with their own schedule", async () => {
    const ws = "carried-move";
    const { store } = initWorkspace({ global: true, slug: ws });
    try {
      const plan = store.plan();
      const [from, to] = plan.view().horizons;
      const shaped = { maturity: "shaped", plan: READY_PLAN } as const;
      const parent = plan.capture({ ...shaped, title: "Parent", horizon: from!.id }, "Mira", person);
      const child = plan.capture({ ...shaped, title: "Child", parent: parent.id }, "Mira", person);
      const independent = plan.capture({ ...shaped, title: "Independent", parent: parent.id, horizon: from!.id }, "Mira", person);
      const pin = (id: string, title: string) => {
        const ticket = store.createIssue({ title });
        plan.adopt(id, ticket.id, "agent");
        store.milestones().addMember(from!.id, ticket.id, {}, "Mira");
        return ticket;
      };
      const pinned = pin(child.id, "Carried work");
      pin(independent.id, "Separate work");
      const answer = await withUnified(true, () => post("/api/plan/update", { ws, ref: parent.id, horizon: to!.id }));
      expect(answer.stayedOnMilestone).toEqual([{ identifier: pinned.identifier, title: pinned.title, milestoneIdentifier: from!.identifier, milestoneTitle: from!.name }]);
    } finally {
      store.db.close();
    }
  });

  it("reports pinned tasks beneath plain, promoted and linked epics on individual and bulk moves", async () => {
    const ws = "epic-move";
    const { store } = initWorkspace({ global: true, slug: ws });
    try {
      const plan = store.plan();
      const [from, to] = plan.view().horizons;
      const capture = (title: string) => plan.capture({ title, maturity: "shaped", plan: READY_PLAN, horizon: from!.id }, "Mira", person);
      const idea = capture("Cart");
      const linked = store.createIssue({ title: "Checkout", kind: "epic" });
      plan.adopt(idea.id, linked.id, "agent");
      const promoted = plan.promote(capture("Settings").id, "Mira", person);
      const plain = store.createIssue({ title: "Support", kind: "epic" });
      plan.scheduleEpic(plain.id, from!.id, "Mira", person);
      const [a, b, c] = [plain, promoted, linked].map(root => {
        const child = store.createIssue({ title: "Pinned child", parent: root.id });
        store.milestones().addMember(from!.id, child.id, {}, "Mira");
        return { identifier: child.identifier, title: child.title, milestoneIdentifier: from!.identifier, milestoneTitle: from!.name };
      });
      const epic = await withUnified(true, () => post("/api/plan/epic-horizon", { ws, ref: plain.id, horizon: to!.id }));
      expect(epic.stayedOnMilestone).toEqual([a]);
      const bulk = await withUnified(true, () => post("/api/plan/bulk-schedule", { ws, refs: [promoted.id, idea.id], horizonId: null }));
      expect(bulk.stayedOnMilestone).toEqual([b, c]);
    } finally {
      store.db.close();
    }
  });

  it("keeps unused archives in History, includes shipped archives in all and restores reopened ones to Open", async () => {
    const ws = "history";
    const { store } = initWorkspace({ global: true, slug: ws });
    try {
      const plan = store.plan();
      const unused = plan.createHorizon({ name: "Unused", date: "2027-02-01" }, "Mira", person);
      plan.archiveHorizon(unused.id, "Mira", person);
      const shipped = plan.createHorizon({ name: "Released" }, "Mira", person);
      const ticket = store.createIssue({ title: "Release" });
      store.milestones().addMember(shipped.id, ticket.id, {}, "Mira");
      store.updateIssue(ticket.id, { status: "done" }, "Mira");
      const list = (all = false) => withUnified(true, () => get(hub, `/api/milestones?ws=${ws}&all=${Number(all)}`));
      expect(listed(await list(true))).toEqual([shipped.identifier]);
      plan.archiveHorizon(shipped.id, "Mira", person);
      expect(await list()).toEqual([]);
      expect(await list(true)).toMatchObject([{ milestone: { id: shipped.id, status: "done" }, roadmap: { archived: true, reopened: false } }]);
      store.updateIssue(ticket.id, { status: "todo" }, "Mira");
      expect(await list()).toMatchObject([{ milestone: { id: shipped.id }, roadmap: { archived: true, reopened: true } }]);
    } finally {
      store.db.close();
    }
  });

  it("uses membership provenance even for an actor named plan, and only reorders manual rows", async () => {
    const ws = "mixed";
    const { store } = initWorkspace({ global: true, slug: ws });
    try {
      const plan = store.plan();
      const ms = store.milestones({ memberOrigins: true });
      const h = plan.createHorizon({ name: "Mixed" }, "Mira", person);
      const manual = ["A", "B"].map(title => store.createIssue({ title }).id);
      for (const id of manual) ms.addMember(h.id, id, {}, "plan");
      for (const title of ["C", "D"]) plan.scheduleEpic(store.createIssue({ title, kind: "epic" }).id, h.id, "Mira", person);
      const path = `/api/milestone?ws=${ws}&ref=${h.id}`;
      const off = await get(hub, path);
      expect(off.members.every((m: any) => !("origin" in m))).toBe(true);
      const on = await withUnified(true, () => get(hub, path));
      expect(on.members.map((m: any) => m.origin)).toEqual(["manual", "manual", "plan", "plan"]);
      const order = [...manual].reverse();
      const result = await withUnified(true, () => post("/api/milestone/reorder", { ws, milestone: h.id, order, baseRevision: on.revision }));
      const derived = on.members.slice(2).map((m: any) => m.issueId);
      expect(result.members.map((m: any) => m.issueId)).toEqual([...order, ...derived]);
      expect(result.members.map((m: any) => m.origin)).toEqual(["manual", "manual", "plan", "plan"]);
      expect(() => store.milestones().removeMember(h.id, derived[0], {}, "Mira")).toThrow(/is not a member/);
      expect(() => ms.reorderMembers(h.id, [...order, ...derived], {}, "Mira")).toThrow(/from the plan/);
      expect(() => ms.removeMember(h.id, derived[0], {}, "Mira")).toThrow(/from the plan/);
    } finally {
      store.db.close();
    }
  });

  it("creates a roadmap milestone through the dialog's action in one write", async () => {
    const ws = "creation";
    const { store } = initWorkspace({ global: true, slug: ws });
    try {
      const payload = { ws, type: "create", kind: "milestone", onRoadmap: true, title: "Delivery", description: "What ships",
        targetDate: "2027-04-01", acceptanceCriteria: ["Verified"], priority: "high", labels: ["launch"] };
      const created = await withUnified(true, () => post("/api/action", payload));
      expect(created).toMatchObject({ title: payload.title, description: payload.description, priority: "high", labels: ["launch"], acceptanceCriteria: ["Verified"] });
      expect(store.plan().view().horizons).toContainEqual(expect.objectContaining({ id: created.id, date: payload.targetDate, goal: ["Verified"] }));
      await withUnified(true, () => post("/api/action", { ...payload, title: "Broken", targetDate: "bad" }, 409));
      expect(store.milestones().list({ all: true }).map(r => r.milestone.id)).toEqual([created.id]);
    } finally {
      store.db.close();
    }
  });

  it("reports manual delivery work left on the old milestone for moves and unscheduling, once per successful move", async () => {
    const ws = "moves";
    const { store } = initWorkspace({ global: true, slug: ws });
    try {
      const plan = store.plan();
      const [from, to] = plan.view().horizons;
      const capture = (title: string) => plan.capture({ title, maturity: "shaped", plan: READY_PLAN, horizon: from!.id }, "Mira", person);
      const idea = capture("Payments");
      const pinned = store.createIssue({ title: "Stay" });
      const moving = store.createIssue({ title: "Move" });
      plan.adopt(idea.id, pinned.id, "agent");
      plan.adopt(idea.id, moving.id, "agent");
      const promoted = plan.promote(capture("Promoted").id, "Mira", person);
      const plain = store.createIssue({ title: "Plain", kind: "epic" });
      plan.scheduleEpic(plain.id, from!.id, "Mira", person);
      const ms = store.milestones();
      for (const issue of [pinned, promoted, plain]) ms.addMember(from!.id, issue.id, {}, "Mira");
      const stay = (issue: { identifier: string | null; title: string }) => ({
        identifier: issue.identifier, title: issue.title, milestoneIdentifier: from!.identifier, milestoneTitle: from!.name,
      });
      const bulk = () => withUnified(true, () => post("/api/plan/bulk-schedule", { ws, refs: [idea.id, idea.id, promoted.id, moving.id], horizonId: to!.id }));
      const answer = await bulk();
      expect(answer.stayedOnMilestone).toEqual([stay(pinned), stay(promoted)]);
      expect(answer.refused).toHaveLength(1);
      expect(ms.get(to!.id).members.map(m => m.issueId)).toEqual([moving.id]);
      expect((await bulk()).stayedOnMilestone).toBeUndefined();
      const epic = await withUnified(true, () => post("/api/plan/epic-horizon", { ws, ref: plain.id, horizon: null }));
      expect(epic.stayedOnMilestone).toEqual([stay(plain)]);
      await post("/api/plan/update", { ws, ref: idea.id, horizon: from!.id });
      const off = await post("/api/plan/update", { ws, ref: idea.id, horizon: to!.id });
      expect(off).not.toHaveProperty("stayedOnMilestone");
      const back = await withUnified(true, () => post("/api/plan/update", { ws, ref: idea.id, horizon: from!.id }));
      expect(back).not.toHaveProperty("stayedOnMilestone");
      const unscheduled = await withUnified(true, () => post("/api/plan/update", { ws, ref: idea.id, horizon: null }));
      expect(unscheduled.stayedOnMilestone).toEqual([stay(pinned)]);
      expect(ms.get(from!.id).members.map(m => m.issueId)).toEqual([pinned.id, promoted.id, plain.id]);
    } finally {
      store.db.close();
    }
  });
});
