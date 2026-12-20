/**
 * STA-168 — the pickup queue across the four surfaces.
 *
 * `store-queue.test.ts` pins the plan and `store-queue-resolver.test.ts` pins
 * what the order MEANS. This suite pins that the CLI (`--json`), the MCP tools,
 * the UI server's routes and the agent inbox are four projections of ONE shape
 * and ONE refusal table: the same `{revision, entries, effective}` after
 * normalization, the same revision and the same order on every surface, the
 * same `{code, retryable, detail}` triple for a stale base and for an
 * out-of-order checkout, and READY printed in effective order with its
 * positions. Every test name is the one design/queue.md says pins the paragraph.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import {
  CONTRACT_AGENT,
  cliEnvelope,
  mcpEnvelope,
  normalize,
  checkpointArgs,
  runCliAsync,
  startMcpClient,
  toolPayload,
  type CliResult,
  type McpHarness,
} from "./fixtures/contract-support.js";
import { CLI_EXIT_CODES, ERROR_CONTRACT, httpStatusFor, tripleOf } from "./fixtures/error-contract.js";

const WS = "queue";

let home: string;
let emptyDir: string;
let mcp: McpHarness;
let ui: UiHandle;
let origin: string;
let token: string;

async function cli(...args: string[]): Promise<CliResult> {
  return await runCliAsync(args, { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
}

async function cliJson(...args: string[]): Promise<Record<string, unknown>> {
  const result = await cli(...args, "--json");
  expect(result.stderr, result.stderr).toBe("");
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

async function mcpJson(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await mcp.call(name, { ws: WS, ...args });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return toolPayload(result) as Record<string, unknown>;
}

async function http(path: string, body?: Record<string, unknown>) {
  const response = await fetch(`${origin}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-staple-token": token, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify({ ws: WS, actor: CONTRACT_AGENT, ...body }) : undefined,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function httpJson(path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { status, body: payload } = await http(path, body);
  expect(status, JSON.stringify(payload)).toBe(200);
  return payload;
}

/** The one comparable projection: identifiers in order, with the revision. */
function shape(view: Record<string, unknown>): {
  revision: unknown;
  entries: string[];
  effective: string[];
} {
  return {
    revision: view.revision,
    entries: (view.entries as Array<{ identifier: string }>).map((e) => e.identifier),
    effective: (view.effective as Array<{ identifier: string; eligibility: string }>).map(
      (row) => `${row.identifier}:${row.eligibility}`,
    ),
  };
}

async function everySurface(): Promise<Array<ReturnType<typeof shape>>> {
  return [
    shape(await cliJson("queue", "--ws", WS)),
    shape(await mcpJson("list_queue", {})),
    shape(await httpJson(`/api/queue?ws=${WS}`)),
  ];
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-queue-home-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-queue-cwd-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";

  expect((await cli("init", "--global", WS)).status).toBe(0);
  // QUE-3 epic > QUE-4, QUE-5; QUE-6 a standalone task; QUE-7 blocks QUE-5.
  expect((await cli("new", "S: continuity", "--kind", "epic", "--ws", WS)).status).toBe(0);
  expect((await cli("new", "S1", "--parent", "QUE-3", "--ws", WS)).status).toBe(0);
  expect((await cli("new", "S2", "--parent", "QUE-3", "--ws", WS)).status).toBe(0);
  expect((await cli("new", "Flake under load", "--ws", WS)).status).toBe(0);
  expect((await cli("new", "Upstream fix", "--ws", WS)).status).toBe(0);
  expect((await cli("blocked-by", "QUE-5", "QUE-7", "--ws", WS)).status).toBe(0);

  mcp = await startMcpClient({ home, cwd: emptyDir, agent: CONTRACT_AGENT });
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  token = ui.token;
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(emptyDir, { recursive: true, force: true });
});

describe("every mutation has the same shape and refusal on every surface", () => {
  it("CLI, MCP, HTTP and inbox return the same revision and the same order", async () => {
    // One enqueue, read three ways. Nothing is normalised away here except the
    // shape reduction itself: the revision is compared as a number.
    expect((await cli("queue", "add", "QUE-3", "--ws", WS)).status).toBe(0);
    const [fromCli, fromMcp, fromHttp] = await everySurface();
    expect(fromCli).toEqual({
      revision: 1,
      entries: ["QUE-3"],
      // The epic is expanded, never emitted; QUE-5 waits on QUE-7, which is
      // itself real unqueued work; QUE-6 follows in presentation sort.
      effective: ["QUE-4:eligible", "QUE-5:blocked", "QUE-6:eligible", "QUE-7:eligible"],
    });
    expect(fromMcp).toEqual(fromCli);
    expect(fromHttp).toEqual(fromCli);

    // The inbox is the fourth surface and reads the same resolver.
    const inbox = (await mcpJson("inbox", {})) as {
      ready: Array<{ identifier: string; position: number | null }>;
    };
    expect(inbox.ready.map((row) => row.identifier)).toEqual(["QUE-3", "QUE-4", "QUE-6", "QUE-7"]);
    expect((await cli("queue", "rm", "QUE-3", "--ws", WS)).status).toBe(0);
  });

  it("enqueue, move, reorder, dequeue and prune agree on all three", async () => {
    // Each surface performs ONE verb and the next surface reads the result, so
    // a projection that quietly did something else would break the next step.
    expect((await cliJson("queue", "add", "QUE-6", "--ws", WS)).revision).toBe(3);
    expect((await mcpJson("enqueue_task", { ref: "QUE-3" })).revision).toBe(4);
    expect((await httpJson("/api/queue/enqueue", { ref: "QUE-7" })).revision).toBe(5);
    expect((await everySurface())[0]!.entries).toEqual(["QUE-6", "QUE-3", "QUE-7"]);

    // move on CLI, reorder on MCP, prune on HTTP.
    expect((await cliJson("queue", "mv", "QUE-7", "--at", "1", "--ws", WS)).revision).toBe(6);
    expect((await everySurface())[0]!.entries).toEqual(["QUE-7", "QUE-6", "QUE-3"]);
    await mcpJson("reorder_queue", { order: ["QUE-3", "QUE-6", "QUE-7"], base_revision: 6 });
    expect((await everySurface())[0]!.entries).toEqual(["QUE-3", "QUE-6", "QUE-7"]);

    expect((await cli("done", "QUE-6", "--ws", WS)).status).toBe(0);
    const pruned = await httpJson("/api/queue/prune", {});
    expect(shape(pruned).entries).toEqual(["QUE-3", "QUE-7"]);

    // Dequeue the rest, on the third surface again, and land back at empty.
    await mcpJson("dequeue_task", { ref: "QUE-3" });
    expect((await cliJson("queue", "rm", "QUE-7", "--ws", WS)).entries).toEqual([]);
    for (const view of await everySurface()) expect(view.entries).toEqual([]);
    expect((await cli("status", "QUE-6", "todo", "--ws", WS)).status).toBe(0);
  });

  it("reports plan position and effective position separately", async () => {
    expect((await cli("queue", "add", "QUE-3", "--ws", WS)).status).toBe(0);
    expect((await cli("queue", "add", "QUE-6", "--ws", WS)).status).toBe(0);
    const view = await httpJson(`/api/queue?ws=${WS}`);
    const rows = view.effective as Array<Record<string, unknown>>;
    // QUE-6 is PLAN row 2 and EFFECTIVE row 3, because the epic above it
    // expanded into two. Both numbers are on the row, side by side.
    expect(rows.find((row) => row.identifier === "QUE-6")).toMatchObject({
      planPosition: 2,
      position: 3,
      via: null,
      unqueued: false,
    });
    expect(rows.find((row) => row.identifier === "QUE-4")).toMatchObject({
      planPosition: 1,
      position: 1,
      via: "QUE-3",
    });
    // And the unqueued band carries no plan position at all.
    expect(rows.find((row) => row.identifier === "QUE-7")).toMatchObject({
      planPosition: null,
      unqueued: true,
    });
  });

  it("next is one shape on CLI, MCP and HTTP", async () => {
    const fromCli = normalize(await cliJson("queue", "next", "--actor", "agent-1", "--ws", WS), [home]);
    const fromMcp = normalize(await mcpJson("next_task", { actor: "agent-1" }), [home]);
    const fromHttp = normalize(await httpJson(`/api/queue/next?ws=${WS}&actor=agent-1`), [home]);
    expect((fromCli as { next: { identifier: string } }).next.identifier).toBe("QUE-4");
    expect(fromMcp).toEqual(fromCli);
    expect(fromHttp).toEqual(fromCli);
  });

  it("scoped next is one shape on CLI, MCP and HTTP, limited to the scope", async () => {
    // QUE-3 and QUE-6 are queued; QUE-7 is unqueued and outside the epic. The
    // scope keeps only QUE-3's rows, with their unscoped positions.
    const fromCli = normalize(await cliJson("queue", "next", "--scope", "QUE-3", "--actor", "agent-1", "--ws", WS), [home]);
    const fromMcp = normalize(await mcpJson("next_task", { actor: "agent-1", scope: "QUE-3" }), [home]);
    const fromHttp = normalize(await httpJson(`/api/queue/next?ws=${WS}&actor=agent-1&scope=QUE-3`), [home]);
    expect(fromCli).toMatchObject({
      scope: { identifier: "QUE-3", kind: "epic" },
      next: { identifier: "QUE-4", position: 1 },
      skipped: [],
    });
    expect(fromMcp).toEqual(fromCli);
    expect(fromHttp).toEqual(fromCli);
  });

  it("an unknown or leaf scope is refused the same way on every surface", async () => {
    const unknown = await cli("queue", "next", "--scope", "QUE-99", "--ws", WS, "--json");
    expect(unknown.status).toBe(CLI_EXIT_CODES.not_found);
    expect(tripleOf(cliEnvelope(unknown))).toEqual(ERROR_CONTRACT.notFound());
    expect(tripleOf(mcpEnvelope(await mcp.call("next_task", { ws: WS, scope: "QUE-99" })))).toEqual(
      ERROR_CONTRACT.notFound(),
    );
    const unknownHttp = await fetch(`${origin}/api/queue/next?ws=${WS}&scope=QUE-99`, { headers: { "x-staple-token": token } });
    expect(unknownHttp.status).toBe(httpStatusFor("not_found"));

    const expected = { code: "validation", retryable: false, detail: { identifier: "QUE-6", kind: "task" } };
    const leaf = await cli("queue", "next", "--scope", "QUE-6", "--ws", WS, "--json");
    expect(leaf.status).toBe(CLI_EXIT_CODES.validation);
    expect(tripleOf(cliEnvelope(leaf))).toEqual(expected);
    expect(tripleOf(mcpEnvelope(await mcp.call("next_task", { ws: WS, scope: "QUE-6" })))).toEqual(expected);
    const leafHttp = await fetch(`${origin}/api/queue/next?ws=${WS}&scope=QUE-6`, { headers: { "x-staple-token": token } });
    expect(leafHttp.status).toBe(httpStatusFor("validation"));
    expect(tripleOf((await leafHttp.json()) as Record<string, unknown>)).toEqual(expected);

    // Only the pickup answer is scoped: a listing that ignored it would lie.
    expect((await cli("queue", "ls", "--scope", "QUE-3", "--ws", WS)).status).toBe(CLI_EXIT_CODES.validation);
  });

  it("a stale base is the same revision_conflict triple on every surface", async () => {
    // Read the base rather than counting the mutations above: what is pinned is
    // that all three surfaces answer the SAME triple, not which number it holds.
    const current = Number((await cliJson("queue", "--ws", WS)).revision);
    const expected = ERROR_CONTRACT.revisionConflict(current);
    const fromCli = await cli("queue", "rm", "QUE-6", "--base", "0", "--ws", WS, "--json");
    expect(fromCli.status).toBe(CLI_EXIT_CODES.revision_conflict);
    expect(tripleOf(cliEnvelope(fromCli))).toEqual(expected);
    expect(tripleOf(mcpEnvelope(await mcp.call("dequeue_task", { ws: WS, ref: "QUE-6", base_revision: 0 })))).toEqual(
      expected,
    );
    const { status, body } = await http("/api/queue/remove", { ref: "QUE-6", baseRevision: 0 });
    expect(status).toBe(httpStatusFor("revision_conflict"));
    expect(tripleOf(body)).toEqual(expected);
    // A refused mutation changed nothing: the server order stands.
    expect((await everySurface())[0]!.entries).toEqual(["QUE-3", "QUE-6"]);
  });

  it("the reads are not writable and the verbs are not readable", async () => {
    // `/api/queue` and `/api/queue/next` share a prefix with five POST routes and
    // are still GET-only, which is the whole reason the method gate names the
    // verbs instead of the family.
    expect((await http("/api/queue", {})).status).toBe(405);
    expect((await http("/api/queue/next", {})).status).toBe(405);
    const read = await fetch(`${origin}/api/queue/prune?ws=${WS}`, { headers: { "x-staple-token": token } });
    expect(read.status).toBe(405);
  });
});

describe("strict refuses the same way on every surface", () => {
  beforeAll(async () => {
    expect((await cli("settings", "set", "queue.policy", "strict", "--ws", WS)).status).toBe(0);
  });

  it("exits 10 with the out_of_order triple", async () => {
    // QUE-6 is plan row 2; QUE-4 is the head of the effective order.
    const expected = ERROR_CONTRACT.checkoutOutOfOrder(["QUE-4"], 3, 1);
    const result = await cli("checkout", "QUE-6", "--agent", "agent-1", "--ws", WS, "--json");
    expect(result.status).toBe(CLI_EXIT_CODES.out_of_order);
    expect(result.status).toBe(10);
    expect(tripleOf(cliEnvelope(result))).toEqual(expected);
    expect(cliEnvelope(result).message).toContain("Take QUE-4");
  });

  it("refuses the same way on MCP and HTTP", async () => {
    const expected = ERROR_CONTRACT.checkoutOutOfOrder(["QUE-4"], 3, 1);
    expect(
      tripleOf(mcpEnvelope(await mcp.call("checkout_task", { ws: WS, ref: "QUE-6", actor: "agent-1" }))),
    ).toEqual(expected);
    const { status, body } = await http("/api/action", { type: "checkout", ref: "QUE-6", actor: "agent-1" });
    // Not a not_found, so 409 — the same mapping every other refusal gets.
    expect(status).toBe(httpStatusFor("out_of_order"));
    expect(tripleOf(body)).toEqual(expected);
    expect(body.retryable).toBe(false);
  });

  it("--override without -m is refused", async () => {
    const result = await cli("checkout", "QUE-6", "--override", "--ws", WS, "--json");
    expect(result.status).toBe(CLI_EXIT_CODES.validation);
    expect(tripleOf(cliEnvelope(result))).toEqual(ERROR_CONTRACT.missingActor());
    expect(cliEnvelope(result).message).toContain("An override needs a reason");
  });

  it("an override with a reason succeeds on every surface and is recorded", async () => {
    // The override runs as the CLI's own identity, which is also what releases
    // it between the three attempts — `release` is the holder's command.
    expect((await cli("checkout", "QUE-6", "--override", "-m", "CI is red for everyone", "--ws", WS)).status).toBe(0);
    // `events --json` is NDJSON, one event per line, as it has always been.
    const log = await cli("events", "--ws", WS, "--json");
    expect(log.status).toBe(0);
    const events = log.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { kind: string; actor: string | null; payload: Record<string, unknown> });
    const overridden = events.filter((event) => event.kind === "queue_overridden");
    expect(overridden).toHaveLength(1);
    expect(overridden[0]).toMatchObject({
      actor: CONTRACT_AGENT,
      payload: { identifier: "QUE-6", reason: "CI is red for everyone", policy: "strict", expected: ["QUE-4"] },
    });
    // The plan is unchanged and QUE-4 is still the head row for the next agent.
    expect((await everySurface())[0]!.entries).toEqual(["QUE-3", "QUE-6"]);
    expect(((await mcpJson("next_task", { actor: "agent-1" })).next as { identifier: string }).identifier).toBe(
      "QUE-4",
    );

    // The MCP twin: override_reason on checkout_task, on a different row.
    expect((await cli(...checkpointArgs("QUE-6"), "--ws", WS)).status).toBe(0);
    expect((await cli("release", "QUE-6", "--ws", WS)).status).toBe(0);
    const viaMcp = await mcp.call("checkout_task", {
      ws: WS,
      ref: "QUE-6",
      actor: CONTRACT_AGENT,
      override_reason: "same call, other surface",
    });
    expect(viaMcp.isError).toBeFalsy();
    // …and the HTTP twin, which is the UI's confirm dialog.
    expect((await cli(...checkpointArgs("QUE-6"), "--ws", WS)).status).toBe(0);
    expect((await cli("release", "QUE-6", "--ws", WS)).status).toBe(0);
    const { status } = await http("/api/action", {
      type: "checkout",
      ref: "QUE-6",
      actor: CONTRACT_AGENT,
      overrideReason: "third surface",
    });
    expect(status).toBe(200);
    expect((await cli(...checkpointArgs("QUE-6"), "--ws", WS)).status).toBe(0);
    expect((await cli("release", "QUE-6", "--ws", WS)).status).toBe(0);
  });
});

describe("the inbox is derived from the shared resolver", () => {
  it("READY is in effective order and carries positions", async () => {
    // The plan is QUE-3 (the epic) then QUE-6. QUE-6's priority and created_at
    // would put it elsewhere under presentation sort; the plan wins.
    expect((await cli("queue", "mv", "QUE-6", "--at", "1", "--ws", WS)).status).toBe(0);
    const inbox = (await mcpJson("inbox", {})) as {
      ready: Array<{ identifier: string; position: number | null; planPosition: number | null }>;
    };
    expect(inbox.ready.map((row) => row.identifier)).toEqual(["QUE-6", "QUE-3", "QUE-4", "QUE-7"]);
    expect(inbox.ready.map((row) => [row.identifier, row.position, row.planPosition])).toEqual([
      ["QUE-6", 1, 1],
      // A container is in the inbox but is NOT an effective row, so it has no
      // position of its own; it ranks where its earliest descendant does.
      ["QUE-3", null, 2],
      ["QUE-4", 2, 2],
      // Unqueued work keeps presentation sort, after the plan.
      ["QUE-7", 4, null],
    ]);
    expect((await cli("queue", "mv", "QUE-6", "--at", "2", "--ws", WS)).status).toBe(0);
  });

  it("a queued-but-gated row stays in QUEUED with its plan position", async () => {
    expect((await cli("gate", "QUE-3", "--owner", "vp", "--ws", WS)).status).toBe(0);
    const inbox = (await mcpJson("inbox", {})) as {
      ready: Array<{ identifier: string }>;
      queued: Array<{ identifier: string; planPosition: number | null; queuedBy: unknown }>;
    };
    // Membership is unchanged by the queue: the gate still decides the bucket.
    expect(inbox.queued.map((row) => row.identifier)).toEqual(["QUE-3", "QUE-4", "QUE-5"]);
    expect(inbox.queued.find((row) => row.identifier === "QUE-4")).toMatchObject({ planPosition: 1 });
    expect(inbox.ready.map((row) => row.identifier)).toEqual(["QUE-6", "QUE-7"]);
    expect((await cli("approve", "QUE-3", "--ws", WS)).status).toBe(0);
  });
});

/**
 * STA-174 (R3d) — the two path fields, last on purpose: this suite adds a
 * milestone to the fixture, and every describe above it pins an exact issue list.
 * QUE-1 and QUE-2 are the workspace's default Now and Next horizons.
 */
describe("the milestone and epic path ride on every effective row", () => {
  it("reports the milestone and epic path for every effective row on every surface", async () => {
    // QUE-3 is the epic over QUE-4/QUE-5; a milestone holds it, so both leaves
    // inherit the milestone and name the epic they came through. (R3d, STA-174.)
    expect((await cli("milestone", "new", "October cut", "--ws", WS)).status).toBe(0);
    expect((await cli("milestone", "add", "QUE-8", "QUE-3", "--ws", WS)).status).toBe(0);

    const paths = (view: Record<string, unknown>): Array<[string, string[], string[]]> =>
      (view.effective as Array<{ identifier: string; milestonePath: string[]; epicPath: string[] }>).map((row) => [
        row.identifier,
        row.milestonePath,
        row.epicPath,
      ]);
    const fromCli = paths(await cliJson("queue", "--ws", WS));
    expect(fromCli).toEqual([
      ["QUE-4", ["QUE-8"], ["QUE-3"]],
      ["QUE-5", ["QUE-8"], ["QUE-3"]],
      // Work outside every epic and every milestone carries two empty paths
      // rather than nulls: the fields are always there to read.
      ["QUE-6", [], []],
      ["QUE-7", [], []],
    ]);
    expect(paths(await mcpJson("list_queue", {}))).toEqual(fromCli);
    expect(paths(await httpJson(`/api/queue?ws=${WS}`))).toEqual(fromCli);
    // `next` is the same row on the same shape, path fields included.
    expect(((await mcpJson("next_task", {})).next as { milestonePath: string[] }).milestonePath).toEqual(["QUE-8"]);
    // The milestone is a container: it is never itself an effective row.
    expect(fromCli.map(([identifier]) => identifier)).not.toContain("QUE-8");
  });
});

describe("fresh pickup contract", () => {
  it("CLI and MCP exclude review and held rows, expose claim context, and return a checkoutable leaf", async () => {
    // The existing queue has QUE-4 before QUE-6, with QUE-5 blocked. A review
    // status and a same-actor claim must both be skipped under strict policy.
    expect((await cli("status", "QUE-4", "in_review", "--ws", WS)).status).toBe(0);
    expect((await cli("checkout", "QUE-6", "--agent", "agent-1", "--override", "-m", "fixture", "--ws", WS)).status).toBe(0);

    const cliView = await cliJson("queue", "--actor", "agent-1", "--ws", WS);
    const mcpView = await mcpJson("list_queue", { actor: "agent-1" });
    expect(normalize(mcpView, [home])).toEqual(normalize(cliView, [home]));
    const actionable = (cliView.effective as Array<{ identifier: string; eligibility: string }>)
      .filter((row) => row.eligibility === "eligible")
      .map((row) => row.identifier);
    expect(actionable).toEqual(["QUE-7"]);

    const fromCli = await cliJson("queue", "next", "--actor", "agent-1", "--ws", WS);
    const fromMcp = await mcpJson("next_task", { actor: "agent-1" });
    expect(normalize(fromMcp, [home])).toEqual(normalize(fromCli, [home]));
    const skipped = fromCli.skipped as Array<Record<string, unknown>>;
    expect(skipped.find((row) => row.identifier === "QUE-4")).toMatchObject({
      eligibility: "unavailable",
      claim: null,
    });
    expect(skipped.find((row) => row.identifier === "QUE-5")).toMatchObject({ eligibility: "blocked" });
    expect(skipped.find((row) => row.identifier === "QUE-6")).toMatchObject({
      eligibility: "claimed",
      claim: { heldBy: "agent-1", scope: "local", lease: null },
    });
    const next = fromCli.next as { identifier: string; kind: string; eligibility: string; claim: unknown };
    expect(next).toMatchObject({ identifier: "QUE-7", kind: "task", eligibility: "eligible", claim: null });
    const viaMcp = await mcp.call("checkout_task", { ws: WS, ref: next.identifier, actor: "agent-1" });
    expect(viaMcp.isError, JSON.stringify(viaMcp.content)).toBeFalsy();
    expect((await cli(...checkpointArgs(next.identifier), "--agent", "agent-1", "--ws", WS)).status).toBe(0);
    expect((await cli("release", next.identifier, "--agent", "agent-1", "--ws", WS)).status).toBe(0);
    expect((await cli("checkout", next.identifier, "--agent", "agent-1", "--ws", WS)).status).toBe(0);
    // Checkout keeps its separate crash-recovery contract.
    expect((await cli("checkout", "QUE-6", "--agent", "agent-1", "--ws", WS)).status).toBe(0);
  });
});

describe("queue.requireEstimate refuses and overrides the same way on every surface", () => {
  let unestimated: string[] = [];
  beforeAll(async () => {
    for (const title of ["Unsized one", "Unsized two", "Unsized three", "Unsized four"]) {
      const created = await cliJson("new", title, "--ws", WS);
      unestimated.push((created.issue as { identifier: string } | undefined)?.identifier ?? String(created.identifier));
    }
    expect((await cli("settings", "set", "queue.requireEstimate", "true", "--ws", WS)).status).toBe(0);
  });
  afterAll(async () => {
    expect((await cli("settings", "set", "queue.requireEstimate", "false", "--ws", WS)).status).toBe(0);
    unestimated = [];
  });

  it("refuses an unestimated ticket with one validation triple naming it", async () => {
    const [ref] = unestimated;
    const expected = { code: "validation", retryable: false, detail: { identifier: ref, unestimated: [ref] } };
    const fromCli = await cli("queue", "add", ref!, "--ws", WS, "--json");
    expect(fromCli.status).toBe(CLI_EXIT_CODES.validation);
    expect(tripleOf(cliEnvelope(fromCli))).toEqual(expected);
    expect(cliEnvelope(fromCli).message).toContain(`${ref} has no estimate`);
    expect(tripleOf(mcpEnvelope(await mcp.call("enqueue_task", { ws: WS, ref })))).toEqual(expected);
    const { status, body } = await http("/api/queue/enqueue", { ref });
    expect(status).toBe(httpStatusFor("validation"));
    expect(tripleOf(body)).toEqual(expected);
    // A null reason is no override, and a non-string one is never coerced into a reason.
    const nullReason = await http("/api/queue/enqueue", { ref, overrideReason: null });
    expect(tripleOf(nullReason.body)).toEqual(expected);
    const numberReason = await http("/api/queue/enqueue", { ref, overrideReason: 42 });
    expect(numberReason.status).toBe(httpStatusFor("validation"));
    expect(String(numberReason.body.message)).toContain("overrideReason must be a string");
    expect((await everySurface())[0]!.entries).not.toContain(ref);
  });

  it("queue add --override without -m is refused", async () => {
    const result = await cli("queue", "add", unestimated[0]!, "--override", "--ws", WS, "--json");
    expect(result.status).toBe(CLI_EXIT_CODES.validation);
    expect(cliEnvelope(result).message).toContain("An override needs a reason");
    expect((await cli("queue", "rm", unestimated[0]!, "--override", "--ws", WS)).status).toBe(CLI_EXIT_CODES.validation);
  });

  it("an override queues it on every surface and records who and why", async () => {
    const [, viaCli, viaMcp, viaHttp] = unestimated;
    expect((await cli("queue", "add", viaCli!, "--override", "-m", "size after the spike", "--ws", WS)).status).toBe(0);
    const fromMcp = await mcp.call("enqueue_task", { ws: WS, ref: viaMcp, override_reason: "mcp reason" });
    expect(fromMcp.isError, JSON.stringify(fromMcp.content)).toBeFalsy();
    expect((await http("/api/queue/enqueue", { ref: viaHttp, overrideReason: "http reason" })).status).toBe(200);

    const entries = (await cliJson("queue", "--ws", WS)).entries as Array<{ identifier: string; note: string | null }>;
    expect(entries.filter((entry) => [viaCli, viaMcp, viaHttp].includes(entry.identifier))).toEqual([
      expect.objectContaining({ identifier: viaCli, note: "size after the spike" }),
      expect.objectContaining({ identifier: viaMcp, note: "mcp reason" }),
      expect.objectContaining({ identifier: viaHttp, note: "http reason" }),
    ]);
    const log = await cli("events", "--ws", WS, "--json");
    const overridden = log.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { kind: string; actor: string | null; payload: Record<string, unknown> })
      .filter((event) => event.kind === "queue_estimate_overridden");
    expect(overridden.map((event) => [event.actor, event.payload.identifier, event.payload.reason])).toEqual([
      [CONTRACT_AGENT, viaCli, "size after the spike"],
      [CONTRACT_AGENT, viaMcp, "mcp reason"],
      [CONTRACT_AGENT, viaHttp, "http reason"],
    ]);
  });
});

it("orders detached findings on all pickup surfaces without leaking horizon steps", async () => {
  const src = await cliJson("new", "Detached origin", "--ws", WS);
  const finding = await cliJson("new", "Urgent follow-up", "--found-in", String(src.identifier), "-p", "high", "--ws", WS);
  const answers = [
    await cliJson("queue", "next", "--scope", "follow-ups", "--ws", WS),
    await mcpJson("next_task", { scope: "follow-ups" }),
    await httpJson(`/api/queue/next?ws=${WS}&scope=follow-ups`),
  ];
  for (const answer of answers) {
    expect(answer).toMatchObject({ scope: { issueId: null, virtual: "follow_ups" }, next: {
      identifier: finding.identifier, followUp: { foundIn: src.identifier, priority: "high" },
    } });
    expect(answer).not.toHaveProperty("planSteps");
  }
  const blocker = await cliJson("new", "Direct blocker", "--found-in", String(src.identifier), "--blocks", "--ws", WS);
  await cliJson("queue", "add", String(src.identifier), "--ws", WS);
  const text = (await cli("queue", "ls", "--ws", WS)).stdout;
  expect(text).toContain(`blocks ${src.identifier}`);
  expect(text.indexOf(String(blocker.identifier))).toBeLessThan(text.indexOf("Detached origin"));
  expect(text).toContain(`from ${src.identifier}`);
  await httpJson("/api/settings", { target: "settings", ops: [{ op: "set", key: "queue.followUps", value: "band" }] });
  const hub = await httpJson(`/api/queues?ws=${WS}`);
  const views = [await mcpJson("list_queue", {}), await httpJson(`/api/queue?ws=${WS}`), ...(hub.workspaces as Array<Record<string, unknown>>)];
  expect(views).toHaveLength(3);
  for (const view of views) {
    expect(view.effective).toEqual(expect.arrayContaining([
      expect.objectContaining({ identifier: finding.identifier, band: "follow_up", unqueued: true }),
      expect.objectContaining({ identifier: blocker.identifier, band: "plan", via: null, ridesWith: src.identifier }),
    ]));
  }
  const listing = (await cli("queue", "ls", "--effective", "--ws", WS)).stdout;
  expect(listing).toContain("— follow-ups —");
  expect(listing.indexOf("— after the plan —")).toBeGreaterThan(listing.indexOf("— follow-ups —"));
});
