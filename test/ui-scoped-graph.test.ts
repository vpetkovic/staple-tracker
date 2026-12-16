/**
 * `/api/graph?root=<ref>` under the unified workflow: a feature's or a milestone's Map. The
 * scope's work, the planned rows of its plans that are not tickets yet, and what is one edge
 * outside it, marked outside. On one workspace and on All workspaces, where boxes need parents
 * and an outside node can be another workspace's. With the experiment off the route answers the
 * whole graph exactly as before, whatever the request adds.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Hub } from "../src/core/hub.js";
import { overrideLabsEnvForTests } from "../src/core/labs-registry.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { CONTRACT_AGENT, runCliAsync } from "./fixtures/contract-support.js";

let home: string;
let hub: UiHandle;
let single: UiHandle;
let hubOrigin: string;
let singleOrigin: string;
type Ref = "dropped" | "feature" | "form" | "receipt" | "sub" | "wallet" | "upstream" | "downstream" | "unrelated" | "idea" | "milestone" | "betaWait" | "betaEpic" | "betaChild";
const refs = {} as Record<Ref, string>;
const PERSON = { person: { via: "plan_view" as const } };

async function cli(...args: string[]) {
  const result = await runCliAsync(args, { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
  expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
  return result;
}

async function http(server: UiHandle, origin: string, path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${origin}${path}`, { headers: { "x-staple-token": server.token, origin } });
  return { status: response.status, body: await response.json() };
}
const onHub = (path: string) => http(hub, hubOrigin, path);
const onSingle = (path: string) => http(single, singleOrigin, path);

interface Node {
  id: string;
  workspace: string;
  parent: string | null;
  outside?: true;
  planned?: true;
  estimate?: string | null;
  title: string;
}
interface Edge {
  from: string;
  to: string;
  cross: boolean;
  kind?: string;
  planned?: true;
}
const byId = (nodes: Node[]) => new Map(nodes.map((node) => [node.id, node]));
const pairs = (edges: Edge[]) => edges.map((edge) => `${edge.from}->${edge.to}`).sort();

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-scoped-graph-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  await cli("init", "--global", "acme");
  await cli("init", "--global", "beta");
  const acme = resolveWorkspace({ ws: "acme" }).store;
  const beta = resolveWorkspace({ ws: "beta" }).store;
  try {
    // A feature scaffolded from its plan: two tickets in a chain. Under it a sub-epic, a
    // sub-feature that is still an idea, and work outside on both sides of it.
    const plan = acme.plan();
    const checkout = plan.capture(
      {
        title: "Checkout redesign",
        maturity: "shaped",
        brief: "b",
        plan: {
          goal: "A faster checkout.",
          breakdown: [
            { key: "F1", title: "Card form", estimate: "1d", dependsOn: [], acceptance: "Typed", owner: null, notes: null },
            { key: "F2", title: "Receipt email", estimate: "1d", dependsOn: ["F1"], acceptance: "Sent", owner: null, notes: null },
          ],
          acceptance: ["It checks out"],
        },
      },
      "vp",
      PERSON,
    ).id;
    plan.scaffold(checkout, plan.scaffoldPreview(checkout).fingerprint, "vp", PERSON);
    refs.feature = acme.getIssue(checkout).identifier;
    const tickets = acme.listIssues({ includeResolved: true });
    refs.form = tickets.find((issue) => issue.title === "Card form")!.identifier;
    refs.receipt = tickets.find((issue) => issue.title === "Receipt email")!.identifier;
    refs.sub = acme.createIssue({ title: "Wallets", kind: "epic", parent: refs.feature }).identifier;
    refs.wallet = acme.createIssue({ title: "Wallet button", parent: refs.sub }).identifier;
    refs.upstream = acme.createIssue({ title: "Payments SDK upgrade" }).identifier;
    acme.setBlockedBy(refs.receipt, [refs.form, refs.upstream], "vp");
    refs.downstream = acme.createIssue({ title: "Launch post", blockedBy: [refs.receipt] }).identifier;
    refs.unrelated = acme.createIssue({ title: "Unrelated chore" }).identifier;
    acme.createIssue({ title: "Unrelated follow-up", blockedBy: [refs.unrelated] });

    // A sub-feature that is still an idea, with a breakdown: its rows are planned, not tickets.
    const idea = plan.capture(
      {
        title: "Saved cards",
        parent: refs.feature,
        maturity: "exploring",
        brief: "b",
        plan: {
          goal: "Keep a card on file.",
          breakdown: [
            { key: "S1", title: "Vault the card", estimate: "1d", dependsOn: [], acceptance: "Stored", owner: null, notes: null },
            { key: "S2", title: "Pick a saved card", estimate: "2d", dependsOn: ["S1"], acceptance: "Picked", owner: null, notes: null },
          ],
          acceptance: ["A card is kept"],
        },
      },
      "vp",
      PERSON,
    );
    refs.idea = acme.getIssue(idea.id).identifier;
    // A sub-feature that was dropped is off the boards: never drawn.
    const dropped = plan.capture({ title: "Gift cards", parent: refs.feature, brief: "b" }, "vp", PERSON);
    plan.update(dropped.id, { maturity: "dropped" }, "vp", PERSON);
    refs.dropped = acme.getIssue(dropped.id).identifier;

    const milestone = acme.milestones().create({ title: "Spring launch", targetDate: "2027-03-01" }, "vp") as { milestone: { identifier: string } };
    refs.milestone = milestone.milestone.identifier;
    acme.milestones().addMember(refs.milestone, refs.sub, {}, "vp");
    acme.milestones().addMember(refs.milestone, refs.downstream, {}, "vp");

    // Another workspace's ticket waits on the feature's: on All workspaces it is an outside node.
    refs.betaWait = beta.createIssue({ title: "Partner checkout" }).identifier;
    refs.betaEpic = beta.createIssue({ title: "Partner portal", kind: "epic" }).identifier;
    refs.betaChild = beta.createIssue({ title: "Portal login", parent: refs.betaEpic }).identifier;
    beta.createIssue({ title: "Portal invite", parent: refs.betaEpic, blockedBy: [refs.betaChild] });
    const h = Hub.open();
    try {
      h.addCrossLink(refs.form, refs.betaWait);
    } finally {
      h.close();
    }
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
  it("answers the whole graph as before, whatever root or ws the request adds", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=off");
    const plain = await onSingle("/api/graph");
    expect(plain.status).toBe(200);
    expect(Object.keys(plain.body).sort()).toEqual(["edges", "nodes"]);
    expect((await onSingle(`/api/graph?root=${refs.feature}`)).body).toEqual(plain.body);
    expect((await onSingle(`/api/graph?root=${refs.milestone}&ws=acme`)).body).toEqual(plain.body);
    expect((await onSingle("/api/graph?root=NOPE-1")).body).toEqual(plain.body);
    const hubPlain = await onHub("/api/graph");
    expect((await onHub(`/api/graph?root=${refs.feature}&ws=acme`)).body).toEqual(hubPlain.body);
    // No planned or outside marks, and no edge kinds, on the whole graph.
    for (const node of plain.body.nodes as Node[]) expect(Object.keys(node).sort()).toEqual(["id", "kind", "parent", "status", "title", "workspace"]);
    for (const edge of plain.body.edges as Edge[]) expect(Object.keys(edge).sort()).toEqual(["cross", "from", "to"]);
  });
});

describe("with the unified workflow on", () => {
  it("leaves the whole graph without a root as it was", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=off");
    const off = await onSingle("/api/graph");
    overrideLabsEnvForTests("unifiedWorkflow=on");
    expect((await onSingle("/api/graph")).body).toEqual(off.body);
  });

  it("scopes a feature to its subtree, with its sub-feature's planned rows and the outside one edge away", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const { status, body } = await onSingle(`/api/graph?root=${refs.feature}`);
    expect(status).toBe(200);
    expect(body.scope).toEqual({ root: refs.feature, workspace: "acme", kind: "feature", title: "Checkout redesign" });
    const nodes = byId(body.nodes);
    // In scope: the feature, its tickets, its sub-epic's, and its sub-feature idea, each boxed by its parent.
    expect(nodes.get(refs.feature)).toMatchObject({ parent: null });
    expect(nodes.get(refs.form)).toMatchObject({ parent: refs.feature });
    expect(nodes.get(refs.wallet)).toMatchObject({ parent: refs.sub });
    expect(nodes.get(refs.idea)).toMatchObject({ parent: refs.feature, kind: "idea" });
    for (const id of [refs.feature, refs.form, refs.sub, refs.wallet, refs.receipt, refs.idea]) {
      expect(nodes.get(id)!.outside).toBeUndefined();
      expect(nodes.get(id)!.planned).toBeUndefined();
    }
    // The planned rows of the unscaffolded sub-feature, inside its box, with their estimate and order.
    expect(nodes.get(`${refs.idea}/S1`)).toMatchObject({ planned: true, parent: refs.idea, title: "Vault the card", estimate: "1d", status: "backlog" });
    expect(nodes.get(`${refs.idea}/S2`)).toMatchObject({ planned: true, parent: refs.idea, estimate: "2d" });
    // Outside, one edge away on both sides: what blocks the feature and what waits on it, no box.
    expect(nodes.get(refs.upstream)).toMatchObject({ outside: true, parent: null });
    expect(nodes.get(refs.downstream)).toMatchObject({ outside: true, parent: null });
    // Nothing further out, and no dropped sub-feature.
    expect(nodes.has(refs.unrelated)).toBe(false);
    expect(nodes.has(refs.dropped)).toBe(false);
    expect(nodes.has(refs.milestone)).toBe(false);
    expect(pairs(body.edges)).toEqual(
      [`${refs.form}->${refs.receipt}`, `${refs.upstream}->${refs.receipt}`, `${refs.receipt}->${refs.downstream}`, `${refs.idea}/S1->${refs.idea}/S2`].sort(),
    );
    for (const edge of body.edges as Edge[]) expect(edge.kind).toBe("blocks");
    expect((body.edges as Edge[]).find((edge) => edge.from === `${refs.idea}/S1`)).toMatchObject({ planned: true, cross: false });
  });

  it("draws an idea before work starts as its planned breakdown", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const { body } = await onSingle(`/api/graph?root=${refs.idea}`);
    expect(body.scope).toMatchObject({ root: refs.idea, kind: "feature" });
    expect((body.nodes as Node[]).map((node) => node.id).sort()).toEqual([refs.idea, `${refs.idea}/S1`, `${refs.idea}/S2`].sort());
    expect(pairs(body.edges)).toEqual([`${refs.idea}/S1->${refs.idea}/S2`]);
  });

  it("scopes a milestone to its members and their work, leaving the milestone itself out", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const { body } = await onSingle(`/api/graph?root=${refs.milestone}`);
    expect(body.scope).toMatchObject({ root: refs.milestone, kind: "milestone", title: "Spring launch" });
    const nodes = byId(body.nodes);
    expect(nodes.has(refs.milestone)).toBe(false);
    // A member epic is a box round its work; a member whose parent is not in the milestone stands alone.
    expect(nodes.get(refs.sub)).toMatchObject({ parent: null });
    expect(nodes.get(refs.wallet)).toMatchObject({ parent: refs.sub });
    expect(nodes.get(refs.downstream)).toMatchObject({ parent: null });
    expect(nodes.get(refs.downstream)!.outside).toBeUndefined();
    // What the member waits on is outside the milestone.
    expect(nodes.get(refs.receipt)).toMatchObject({ outside: true });
    expect(nodes.has(refs.feature)).toBe(false);
  });

  it("works on All workspaces: boxes from parents, and another workspace's waiting ticket as an outside node", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const { status, body } = await onHub(`/api/graph?root=${refs.feature}&ws=acme`);
    expect(status).toBe(200);
    expect(body.scope).toMatchObject({ root: refs.feature, workspace: "acme" });
    const nodes = byId(body.nodes);
    expect(nodes.get(refs.wallet)).toMatchObject({ parent: refs.sub, workspace: "acme" });
    expect(nodes.get(refs.betaWait)).toMatchObject({ outside: true, workspace: "beta", parent: null });
    expect((body.edges as Edge[]).find((edge) => edge.to === refs.betaWait)).toMatchObject({ from: refs.form, cross: true, kind: "blocks" });
    // The scoped read answers the same as on the one-workspace page for what is the workspace's own.
    const local = await onSingle(`/api/graph?root=${refs.feature}`);
    expect((body.nodes as Node[]).filter((node) => node.workspace === "acme")).toEqual(local.body.nodes);
  });

  it("carries parents on the All-workspaces graph, so each workspace's epics are boxes there", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const { body } = await onHub("/api/graph");
    const nodes = byId(body.nodes);
    expect(nodes.get(refs.betaChild)).toMatchObject({ workspace: "beta", parent: refs.betaEpic });
    expect(nodes.get(refs.wallet)).toMatchObject({ workspace: "acme", parent: refs.sub });
  });

  it("asks a hub to name the root's workspace, and answers not found for a root that is not there", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    const unnamed = await onHub(`/api/graph?root=${refs.feature}`);
    expect(unnamed.status).toBe(409);
    expect(unnamed.body.code).toBe("validation");
    const missing = await onSingle("/api/graph?root=ACME-999");
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("not_found");
  });
});
