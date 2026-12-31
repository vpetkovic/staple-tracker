/**
 * `/api/plan` under the unified workflow: plain epics as features, every workspace's plan a
 * section each, and the rail's started features. With the experiment off the route and the plan
 * writes answer exactly as they did before it existed, whatever the request adds.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { overrideLabsEnvForTests } from "../src/core/labs-registry.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { CONTRACT_AGENT, runCliAsync } from "./fixtures/contract-support.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

let home: string;
let hub: UiHandle;
let single: UiHandle;
let hubOrigin: string;
let singleOrigin: string;
const refs: Record<string, string> = {};

async function cli(...args: string[]) {
  return await runCliAsync(args, { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
}

async function http(server: UiHandle, origin: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${origin}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-staple-token": server.token, origin, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
const onHub = (path: string, body?: unknown) => http(hub, hubOrigin, path, body);
const onSingle = (path: string, body?: unknown) => http(single, singleOrigin, path, body);

/** A plan answer without its day, which every read stamps. */
const sameDay = (value: unknown) => JSON.parse(JSON.stringify(value));

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-plan-features-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  expect((await cli("init", "--global", "acme")).status).toBe(0);
  expect((await cli("init", "--global", "beta")).status).toBe(0);
  const acme = resolveWorkspace({ ws: "acme" }).store;
  const beta = resolveWorkspace({ ws: "beta" }).store;
  try {
    const checkout = acme.createIssue({ title: "Checkout redesign", kind: "epic" }).identifier;
    const form = acme.createIssue({ title: "Card form", parent: checkout }).identifier;
    acme.createIssue({ title: "Receipt email", parent: checkout });
    acme.updateIssue(form, { status: "done" }, "agent");
    refs.checkout = checkout;
    const shipped = acme.createIssue({ title: "Old onboarding", kind: "epic" }).identifier;
    acme.updateIssue(shipped, { status: "done" }, "agent");
    refs.shipped = shipped;
    const plan = acme.plan();
    const idea = plan.capture({ title: "Audit log", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", { person: { via: "plan_view" } }).id;
    refs.auditEpic = plan.promote(idea, "vp", { person: { via: "plan_view" } }).identifier!;
    refs.raw = plan.capture({ title: "Dark mode" }, "vp", { person: { via: "plan_view" } }).id;
    refs.shaped = plan.capture({ title: "Billing", maturity: "shaped", brief: "b", plan: READY_PLAN }, "vp", { person: { via: "plan_view" } }).id;
    refs.exportEpic = beta.createIssue({ title: "Data export", kind: "epic" }).identifier;
    // Work under way: the epic is started, and its work is moving, so the rail lists it.
    beta.updateIssue(beta.createIssue({ title: "CSV writer", parent: refs.exportEpic }).identifier, { status: "in_progress", assignee: "agent" }, "agent");
    beta.createIssue({ title: "JSON writer", parent: refs.exportEpic });
  } finally {
    acme.db.close();
    beta.db.close();
  }
  hub = startUiServer({ port: 0, hub: true });
  await once(hub.server, "listening");
  hubOrigin = `http://127.0.0.1:${(hub.server.address() as AddressInfo).port}`;
  single = startUiServer({ port: 0, hub: false, ws: "acme" });
  await once(single.server, "listening");
  singleOrigin = `http://127.0.0.1:${(single.server.address() as AddressInfo).port}`;
}, 60_000);

afterEach(() => {
  overrideLabsEnvForTests(null);
});

afterAll(async () => {
  overrideLabsEnvForTests(null);
  for (const server of [hub, single]) await new Promise<void>((resolve) => (server ? server.server.close(() => resolve()) : resolve()));
  if (home) rmSync(home, { recursive: true, force: true });
});

describe("with the unified workflow off", () => {
  it("answers one workspace's plan as before, with no features, whatever scope or summary asks", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=off");
    const plain = await onHub("/api/plan?ws=acme");
    expect(plain.status).toBe(200);
    expect(Object.keys(plain.body).sort()).toEqual(["enabled", "horizons", "ideas", "today"]);
    expect(sameDay((await onHub("/api/plan?ws=acme&summary=started")).body)).toEqual(sameDay(plain.body));
    expect(sameDay((await onHub("/api/plan?ws=acme&scope=all")).body)).toEqual(sameDay(plain.body));
    expect(sameDay((await onHub("/api/plan?ws=acme&scope=bogus&summary=bogus")).body)).toEqual(sameDay(plain.body));
    expect(sameDay((await onSingle("/api/plan?scope=all&summary=started")).body)).toEqual(sameDay((await onSingle("/api/plan")).body));
  });

  it("still asks a hub to name a workspace, with or without scope=all", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=off");
    const bare = await onHub("/api/plan");
    const all = await onHub("/api/plan?scope=all");
    const rail = await onHub("/api/plan?scope=all&summary=started");
    expect(bare.status).toBe(409);
    expect(bare.body.code).toBe("validation");
    expect(all).toEqual(bare);
    expect(rail).toEqual(bare);
  });

  it("answers a plan write with the plan as before, no features", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=off");
    const write = await onHub("/api/plan/update", { ws: "acme", ref: refs.raw, title: "Dark mode" });
    expect(write.status).toBe(200);
    expect(Object.keys(write.body.plan).sort()).toEqual(["enabled", "horizons", "ideas", "today"]);
  });
});

describe("with the unified workflow on", () => {
  it("adds plain epics and direct work counts to one workspace, leaving the rest unchanged", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=off");
    const before = (await onHub("/api/plan?ws=acme")).body;
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const { status, body } = await onHub("/api/plan?ws=acme");
    expect(status).toBe(200);
    const { features, ...rest } = body;
    expect(sameDay(rest)).toEqual({
      ...sameDay(before),
      horizons: before.horizons.map((horizon: object) => ({ ...horizon, otherWorkCount: 0, openOtherWorkCount: 0 })),
    });
    expect(features.map((feature: { identifier: string; state: string; plan: null; percent: number }) => [feature.identifier, feature.state, feature.plan, feature.percent])).toEqual([
      [refs.checkout, "started", null, 50],
      [refs.shipped, "shipped", null, 100],
    ]);
    // The promoted epic is a plan record, listed with the ideas, never twice.
    expect(features.map((feature: { identifier: string }) => feature.identifier)).not.toContain(refs.auditEpic);
  });

  it("answers every workspace's plan, a section each, with no workspace named", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const { status, body } = await onHub("/api/plan?scope=all");
    expect(status).toBe(200);
    expect(body.scope).toBe("all");
    expect(body.workspaces.map((section: { workspace: string; prefix: string }) => section.workspace)).toEqual(["acme", "beta"]);
    const [acme, beta] = body.workspaces;
    expect(acme.prefix).toBeTruthy();
    expect(acme.plan.enabled).toBe(true);
    expect(acme.plan.ideas.map((idea: { title: string }) => idea.title).sort()).toEqual(["Audit log", "Billing", "Dark mode"]);
    expect(acme.plan.features.map((feature: { identifier: string }) => feature.identifier)).toEqual([refs.checkout, refs.shipped]);
    expect(beta.plan.features.map((feature: { identifier: string }) => feature.identifier)).toEqual([refs.exportEpic]);
    // Each section is the workspace's own answer.
    expect(sameDay(acme.plan)).toEqual(sameDay((await onHub("/api/plan?ws=acme")).body));
  });

  it("answers scope=all on a one-workspace server as one section", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const { status, body } = await onSingle("/api/plan?scope=all");
    expect(status).toBe(200);
    expect(body.workspaces.map((section: { workspace: string }) => section.workspace)).toEqual(["acme"]);
  });

  it("answers the rail's started features for one workspace and for every workspace", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const one = await onHub("/api/plan?ws=acme&summary=started");
    expect(one.status).toBe(200);
    expect(Object.keys(one.body).sort()).toEqual(["features", "more"]);
    expect(one.body.features.map((feature: { identifier: string }) => feature.identifier).sort()).toEqual([refs.auditEpic, refs.checkout].sort());
    expect(one.body.features.find((feature: { identifier: string }) => feature.identifier === refs.checkout)).toMatchObject({ number: null, percent: 50 });
    expect(one.body.more).toBe(0);
    const all = await onHub("/api/plan?scope=all&summary=started");
    expect(all.status).toBe(200);
    expect(all.body.features.map((feature: { identifier: string; workspace: string }) => `${feature.workspace}:${feature.identifier}`).sort()).toEqual(
      [`acme:${refs.auditEpic}`, `acme:${refs.checkout}`, `beta:${refs.exportEpic}`].sort(),
    );
    const stamps = all.body.features.map((feature: { lastActivityAt: string }) => feature.lastActivityAt);
    expect([...stamps].sort().reverse()).toEqual(stamps);
  });

  it("answers a plan write with the features too, so the page keeps them", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const write = await onHub("/api/plan/update", { ws: "acme", ref: refs.raw, title: "Dark mode" });
    expect(write.status).toBe(200);
    expect(write.body.plan.features.map((feature: { identifier: string }) => feature.identifier)).toEqual([refs.checkout, refs.shipped]);
  });

  it("answers the scaffold writes with the features too, preview and build", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const keys = (answer: { body: { plan: Record<string, unknown> } }) => Object.keys(answer.body.plan).sort();
    const preview = await onHub("/api/plan/scaffold", { ws: "acme", ref: refs.shaped, preview: true });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(keys(preview)).toContain("features");
    overrideLabsEnvForTests("unifiedWorkflow=off");
    expect(keys(await onHub("/api/plan/scaffold", { ws: "acme", ref: refs.shaped, preview: true }))).toEqual(["enabled", "horizons", "ideas", "today"]);
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const built = await onHub("/api/plan/scaffold", { ws: "acme", ref: refs.shaped, fingerprint: preview.body.scaffold.fingerprint });
    expect(built.status, JSON.stringify(built.body)).toBe(200);
    expect(keys(built)).toContain("features");
  });

  it("reads an empty scope or summary as one left out", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const plain = await onHub("/api/plan?ws=acme");
    expect(sameDay((await onHub("/api/plan?ws=acme&scope=&summary=")).body)).toEqual(sameDay(plain.body));
  });

  it("refuses a scope or summary it does not know, and a workspace named beside scope=all", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    for (const path of ["/api/plan?scope=hub", "/api/plan?ws=acme&summary=all", "/api/plan?ws=acme&scope=all"]) {
      const { status, body } = await onHub(path);
      expect(status, path).toBe(409);
      expect(body.code, path).toBe("validation");
    }
  });
});

describe("voided=1", () => {
  const titles = (entries: Array<{ title: string }>) => entries.map((entry) => entry.title);
  /** An answer's plan, by what it lists. */
  const listed = (plan: { ideas: Array<{ title: string }>; features?: Array<{ title: string }>; voidedEpics?: Array<{ title: string }> }) => ({
    ideas: titles(plan.ideas),
    ...(plan.features ? { features: titles(plan.features) } : {}),
    ...(plan.voidedEpics ? { voidedEpics: titles(plan.voidedEpics) } : {}),
  });

  it("lists the voided ideas and plain epics instead of the rest, in one workspace and in each of them", async () => {
    const person = { person: { via: "plan_view" } };
    for (const ws of ["acme", "beta"]) {
      const { store } = resolveWorkspace({ ws });
      try {
        store.setSetting("labs.retraction", true, "vp", person.person);
        const idea = store.plan().capture({ title: `Wrong idea in ${ws}` }, "vp", person).id;
        const epic = store.createIssue({ title: `Wrong epic in ${ws}`, kind: "epic" }).id;
        for (const id of [idea, epic]) store.voids().void(id, { reason: "made twice" }, "vp", person);
      } finally {
        store.db.close();
      }
    }
    const only = (ws: string) => ({ ideas: [`Wrong idea in ${ws}`], features: [], voidedEpics: [`Wrong epic in ${ws}`] });

    overrideLabsEnvForTests("unifiedWorkflow=on");
    const one = (await onHub("/api/plan?ws=acme&voided=1")).body;
    expect(listed(one)).toEqual(only("acme"));
    for (const entry of [one.ideas[0], one.voidedEpics[0]]) expect(entry.voided).toMatchObject({ by: "vp", reason: "made twice" });
    const every = (await onHub("/api/plan?scope=all&voided=1")).body;
    expect(every.scope).toBe("all");
    expect(every.workspaces.map((section: { workspace: string; plan: never }) => [section.workspace, listed(section.plan)])).toEqual([["acme", only("acme")], ["beta", only("beta")]]);
    // Without it neither read names one.
    for (const path of ["/api/plan?ws=acme", "/api/plan?scope=all", "/api/plan?scope=all&summary=started&voided=1"]) expect(JSON.stringify((await onHub(path)).body), path).not.toContain("Wrong");

    // Off, the plan has no plain epics, voided or not.
    overrideLabsEnvForTests("unifiedWorkflow=off");
    expect(listed((await onHub("/api/plan?ws=acme&voided=1")).body)).toEqual({ ideas: ["Wrong idea in acme"] });
  });
});
