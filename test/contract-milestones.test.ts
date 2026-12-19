/**
 * STA-172 — milestones across the three machine surfaces.
 *
 * `store-milestones.test.ts` pins what the service does. This suite pins that
 * the CLI (`--json`), the MCP tools and the UI server's routes are three
 * projections of ONE shape and ONE refusal table: the same milestone view
 * byte-for-byte after normalization, the same {code, retryable, detail} triple
 * for a non-milestone, an unknown reference and a stale base revision, the
 * milestone kind present in every workspace, and a create-from-epic preview that names the
 * same changes on every surface as the commit does. Every test name is the one
 * design/milestones.md says pins the paragraph.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import {
  CONTRACT_AGENT,
  cliEnvelope,
  mcpEnvelope,
  normalize,
  runCliAsync,
  startMcpClient,
  toolPayload,
  type CliResult,
  type McpHarness,
} from "./fixtures/contract-support.js";
import { CLI_EXIT_CODES, ERROR_CONTRACT, httpStatusFor, tripleOf, type ErrorTriple } from "./fixtures/error-contract.js";

const WS = "contract";
/** A second workspace that never ran `kinds add milestone` (init adds the kind). */
const BARE = "bare";

let home: string;
let emptyDir: string;
let mcp: McpHarness;
let ui: UiHandle;
let origin: string;
let token: string;

async function cli(...args: string[]): Promise<CliResult> {
  return await runCliAsync(args, { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
}

async function cliJson(...args: string[]): Promise<unknown> {
  const result = await cli(...args, "--json");
  expect(result.stderr, result.stderr).toBe("");
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout);
}

async function mcpJson(name: string, args: Record<string, unknown>): Promise<unknown> {
  const result = await mcp.call(name, { ws: WS, ...args });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return toolPayload(result);
}

async function http(path: string, body?: Record<string, unknown>) {
  const response = await fetch(`${origin}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-staple-token": token, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify({ ws: WS, actor: CONTRACT_AGENT, ...body }) : undefined,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function httpJson(path: string, body?: Record<string, unknown>): Promise<unknown> {
  const { status, body: payload } = await http(path, body);
  expect(status, JSON.stringify(payload)).toBe(200);
  return payload;
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-contract-ms-home-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-contract-ms-cwd-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";

  expect((await cli("init", "--global", WS)).status).toBe(0);
  expect((await cli("init", "--global", BARE)).status).toBe(0);
  // CON-3 programme > CON-4 epic > CON-5 task; CON-6 a standalone task.
  expect((await cli("new", "R programme", "--kind", "epic", "--ws", WS)).status).toBe(0);
  expect((await cli("new", "S: opt-in cloud continuity", "--kind", "epic", "--parent", "CON-3", "--ws", WS)).status).toBe(0);
  expect((await cli("new", "S2", "--parent", "CON-4", "--ws", WS)).status).toBe(0);
  expect((await cli("new", "Flake", "--ws", WS)).status).toBe(0);
  // CON-7 is the milestone the shape tests read; it has one member (CON-6).
  expect((await cli("milestone", "new", "October cut", "--target", "2026-10-31", "--ws", WS)).status).toBe(0);
  expect((await cli("milestone", "add", "CON-7", "CON-6", "--ws", WS)).status).toBe(0);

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

describe("every operation has the same shape and refusal on every surface", () => {
  it("show is one shape on CLI, MCP and HTTP", async () => {
    const fromCli = normalize(await cliJson("milestone", "show", "CON-7", "--ws", WS), [home]);
    const fromMcp = normalize(await mcpJson("get_milestone", { ref: "CON-7" }), [home]);
    const fromHttp = normalize(await httpJson(`/api/milestone?ref=CON-7&ws=${WS}`), [home]);
    expect(fromCli).toEqual({
      milestone: {
        // What a write names it by, whatever number it holds (`lib/write-ref.ts`).
        id: "<uuid>",
        identifier: "CON-7",
        title: "October cut",
        status: "backlog",
        kind: "milestone",
        assignee: null,
        description: null,
        acceptanceCriteria: [],
        targetDate: "2026-10-31",
        startDate: null,
        state: new Date().toISOString().slice(0, 10) > "2026-10-31" ? "overdue" : "planned",
        planPosition: null,
        closedAt: null,
      },
      progress: {
        total: 1,
        countable: 1,
        counts: { unstarted: 1, ready: 0, active: 0, review: 0, gated: 0, blocked: 0, done: 0, cancelled: 0 },
        percent: 0,
        complete: false,
      },
      revision: 1,
      members: [
        {
          issueId: "<uuid>",
          identifier: "CON-6",
          title: "Flake",
          kind: "task",
          status: "backlog",
          position: 1,
          rank: 1024,
          parent: null,
          nestedUnder: null,
          addedBy: CONTRACT_AGENT,
          addedAt: "<iso>",
          note: null,
        },
      ],
      // CON-7 is not in the plan, so it has no `planPosition`; its one member is
      // still real work in the unqueued band, so `next` names it and the
      // position an agent would see it at (R3d).
      next: { identifier: "CON-6", position: 2 },
      // No criteria, so nothing is left to show; the pace reads the one unestimated member.
      goal: {
        criteria: [],
        counts: { met: 0, unmet: 0, unknown: 0, total: 0 },
        met: true,
        pace: {
          targetDate: "2026-10-31",
          daysToTarget: expect.any(Number),
          leaves: { done: 0, countable: 1, percent: 0 },
          laborSeconds: null,
          remainingSeconds: null,
          partial: true,
          unplannedRefs: ["CON-6"],
          verdict: expect.stringMatching(/^(no_estimate|overdue)$/),
          message: expect.any(String),
        },
      },
      // The work left from estimates: its one open task has none, so neither sum exists.
      remaining: { estimated: 0, unestimated: 1, unknown: 1, estimateSeconds: null, forecastSeconds: null },
    });
    expect(fromMcp).toEqual(fromCli);
    expect(fromHttp).toEqual(fromCli);
  });

  it("list is one shape on CLI, MCP and HTTP", async () => {
    const fromCli = normalize(await cliJson("milestone", "ls", "--ws", WS), [home]);
    const fromMcp = normalize(await mcpJson("list_milestones", {}), [home]);
    const fromHttp = normalize(await httpJson(`/api/milestones?ws=${WS}`), [home]);
    expect(fromCli).toEqual([
      expect.objectContaining({
        milestone: expect.objectContaining({ identifier: "CON-7" }),
        revision: 1,
        memberCount: 1,
        next: { identifier: "CON-6", position: 2 },
      }),
    ]);
    // The MCP text block is the bare array (structuredContent wraps it as {items}).
    expect(fromMcp).toEqual(fromCli);
    expect(fromHttp).toEqual(fromCli);
  });

  interface CrossCase {
    label: string;
    expected: ErrorTriple;
    mcp: () => Promise<Record<string, unknown>>;
    cli: () => Promise<CliResult>;
    cliExit: number;
    http: () => Promise<{ status: number; body: Record<string, unknown> }>;
  }

  const cases: CrossCase[] = [
    {
      label: "a non-milestone is refused naming its kind",
      expected: { code: "validation", retryable: false, detail: { identifier: "CON-4", kind: "epic" } },
      mcp: async () => mcpEnvelope(await mcp.call("get_milestone", { ref: "CON-4", ws: WS })),
      cli: async () => await cli("milestone", "show", "CON-4", "--ws", WS, "--json"),
      cliExit: CLI_EXIT_CODES.validation!,
      http: () => http(`/api/milestone?ref=CON-4&ws=${WS}`),
    },
    {
      label: "an unknown reference is not_found",
      expected: ERROR_CONTRACT.notFound(),
      mcp: async () => mcpEnvelope(await mcp.call("get_milestone", { ref: "CON-999", ws: WS })),
      cli: async () => await cli("milestone", "show", "CON-999", "--ws", WS, "--json"),
      cliExit: CLI_EXIT_CODES.not_found!,
      http: () => http(`/api/milestone?ref=CON-999&ws=${WS}`),
    },
    {
      label: "removing a non-member is not_found",
      expected: { code: "not_found", retryable: false, detail: { identifier: "CON-5", milestone: "CON-7" } },
      mcp: async () => mcpEnvelope(await mcp.call("remove_milestone_member", { milestone: "CON-7", ref: "CON-5", ws: WS })),
      cli: async () => await cli("milestone", "rm", "CON-7", "CON-5", "--ws", WS, "--json"),
      cliExit: CLI_EXIT_CODES.not_found!,
      http: () => http("/api/milestone/remove", { milestone: "CON-7", ref: "CON-5" }),
    },
    {
      label: "a stale base revision is revision_conflict",
      expected: ERROR_CONTRACT.revisionConflict(1),
      mcp: async () =>
        mcpEnvelope(await mcp.call("add_milestone_member", { milestone: "CON-7", ref: "CON-5", base_revision: 99, ws: WS })),
      cli: async () => await cli("milestone", "add", "CON-7", "CON-5", "--base", "99", "--ws", WS, "--json"),
      cliExit: CLI_EXIT_CODES.revision_conflict!,
      http: () => http("/api/milestone/add", { milestone: "CON-7", ref: "CON-5", baseRevision: 99 }),
    },
  ];

  it.each(cases)("$label", async (testCase) => {
    const mcpTriple = tripleOf(await testCase.mcp());
    const cliResult = await testCase.cli();
    const cliTriple = tripleOf(cliEnvelope(cliResult));
    const { status, body } = await testCase.http();

    expect(mcpTriple, "MCP").toEqual(testCase.expected);
    expect(cliTriple, "CLI").toEqual(testCase.expected);
    expect(cliResult.status, "CLI exit code").toBe(testCase.cliExit);
    expect(status, "HTTP status").toBe(httpStatusFor(testCase.expected.code));
    expect(tripleOf(body), "HTTP").toEqual(testCase.expected);
    expect(body.error).toBe(body.message);
    // Nothing moved: the stale add and the bad remove left the order standing.
    expect((await mcpJson("get_milestone", { ref: "CON-7" }) as { revision: number }).revision).toBe(1);
  });
});

/**
 * STA-174 (R3d) — the two fields the QUEUE owns on the milestone view. Every
 * surface reads one resolver, so a milestone queued over one of them reports the
 * same plan position and the same next work on all three.
 */
describe("the queue fills planPosition and next on every surface", () => {
  it("a queued milestone reports its plan position and its next eligible row everywhere", async () => {
    expect((await cli("queue", "add", "CON-7", "--ws", WS)).status).toBe(0);
    const fromCli = normalize(await cliJson("milestone", "show", "CON-7", "--ws", WS), [home]) as {
      milestone: { planPosition: number | null };
      next: { identifier: string; position: number } | null;
    };
    // The milestone is plan row 1 and expands to its one member, which is then
    // the head of the effective order and the milestone's next work.
    expect(fromCli.milestone.planPosition).toBe(1);
    expect(fromCli.next).toEqual({ identifier: "CON-6", position: 1 });
    expect(normalize(await mcpJson("get_milestone", { ref: "CON-7" }), [home])).toEqual(fromCli);
    expect(normalize(await httpJson(`/api/milestone?ref=CON-7&ws=${WS}`), [home])).toEqual(fromCli);
    // `ls` answers the same two numbers, and so does a WRITE's result.
    const listed = (await mcpJson("list_milestones", {})) as Array<{
      milestone: { identifier: string; planPosition: number | null };
      next: unknown;
    }>;
    expect(listed.find((row) => row.milestone.identifier === "CON-7")).toMatchObject({
      milestone: { planPosition: 1 },
      next: { identifier: "CON-6", position: 1 },
    });
    // The effective rows the queue itself answers carry the milestone in their path.
    const queue = (await httpJson(`/api/queue?ws=${WS}`)) as {
      effective: Array<{ identifier: string; milestonePath: string[]; epicPath: string[] }>;
    };
    expect(queue.effective[0]).toMatchObject({ identifier: "CON-6", milestonePath: ["CON-7"], epicPath: [] });
    expect((await cli("queue", "rm", "CON-7", "--ws", WS)).status).toBe(0);
    expect(
      ((await mcpJson("get_milestone", { ref: "CON-7" })) as { milestone: { planPosition: number | null } }).milestone
        .planPosition,
    ).toBeNull();
  });
});

/**
 * Every workspace is set up for planning when it is made or opened, and the `milestone` kind
 * comes with it: a workspace that never ran `kinds add milestone` reads and writes milestones
 * on every surface, and asking for the kind again is a duplicate. (The kind-missing refusal
 * remains only for a workspace planning cannot be set up in, which no surface can make.)
 */
describe("every workspace has the milestone kind from the start", () => {
  it("lists and creates milestones on every surface without kinds add, which refuses as a duplicate", async () => {
    const fromMcp = normalize(await mcpJson("list_milestones", { ws: BARE }), [home]);
    expect(normalize(await cliJson("milestone", "ls", "--ws", BARE), [home])).toEqual(fromMcp);
    expect(normalize(await httpJson(`/api/milestones?ws=${BARE}`), [home])).toEqual(fromMcp);

    // The writes too: each surface creates a milestone of the kind init already added.
    expect(await mcpJson("create_milestone", { title: "From MCP", ws: BARE })).toMatchObject({ milestone: { kind: "milestone", title: "From MCP" } });
    expect(await httpJson("/api/milestone/create", { title: "From HTTP", ws: BARE })).toMatchObject({ milestone: { kind: "milestone", title: "From HTTP" } });
    expect(await cliJson("milestone", "new", "From CLI", "--ws", BARE)).toMatchObject({ milestone: { kind: "milestone", title: "From CLI" } });

    const again = await cli("kinds", "add", "milestone", "--label", "Milestone", "--ws", BARE, "--json");
    expect(again.status).toBe(CLI_EXIT_CODES.duplicate);
    expect(cliEnvelope(again).code).toBe("duplicate");
  });
});

describe("the preview and the commit name the same changes on every surface", () => {
  it("previews one membership and no hierarchy change, then commits exactly that", async () => {
    const expected = {
      preview: true,
      milestone: { title: "S: opt-in cloud continuity", targetDate: "2026-12-31", startDate: null },
      members: [{ identifier: "CON-4", position: 1 }],
      hierarchyChanges: [],
    };
    const before = (await mcpJson("list_milestones", { all: true }) as unknown[]).length;
    expect(await cliJson("milestone", "new", "--from-epic", "CON-4", "--target", "2026-12-31", "--preview", "--ws", WS)).toEqual(expected);
    expect(await mcpJson("create_milestone", { from_epic: "CON-4", target_date: "2026-12-31", preview: true })).toEqual(expected);
    expect(await httpJson("/api/milestone/create", { fromEpic: "CON-4", targetDate: "2026-12-31", preview: true })).toEqual(expected);
    // Three previews wrote nothing.
    expect(await mcpJson("list_milestones", { all: true })).toHaveLength(before);
    expect((await mcpJson("get_task", { ref: "CON-4" }) as { issue: { parentId: string } }).issue.parentId).toBeTruthy();

    const committed = (await httpJson("/api/milestone/create", { fromEpic: "CON-4", targetDate: "2026-12-31" })) as {
      preview: boolean;
      milestone: { identifier: string; title: string; targetDate: string };
      members: Array<{ identifier: string; position: number; parent: string; nestedUnder: string | null }>;
      hierarchyChanges: unknown[];
      progress: { total: number };
    };
    expect(committed.preview).toBe(false);
    expect(committed.milestone).toMatchObject({ identifier: "CON-8", title: expected.milestone.title, targetDate: "2026-12-31" });
    expect(committed.members.map(({ identifier, position }) => ({ identifier, position }))).toEqual(expected.members);
    expect(committed.hierarchyChanges).toEqual(expected.hierarchyChanges);
    // The epic is still the programme's child, its task came along by descent and was not copied in.
    expect(committed.members[0]!.parent).toBe("CON-3");
    expect(committed.members).toHaveLength(1);
    expect(committed.progress.total).toBe(1);
    const epic = (await mcpJson("get_task", { ref: "CON-4" }) as { issue: { parentId: string }; children: unknown[] });
    expect(epic.children).toHaveLength(1);
    // And the commit is what every surface now reads.
    expect(normalize(await cliJson("milestone", "show", "CON-8", "--ws", WS), [home])).toEqual(
      normalize(await mcpJson("get_milestone", { ref: "CON-8" }), [home]),
    );
  });
});

describe("round-trips dates, order and removal", () => {
  it("a date set on one surface is read on the others, and `none` clears it", async () => {
    await httpJson("/api/milestone/update", { ref: "CON-7", startDate: "2026-10-01", targetDate: "2026-11-30" });
    expect((await mcpJson("get_milestone", { ref: "CON-7" }) as { milestone: Record<string, unknown> }).milestone).toMatchObject({
      startDate: "2026-10-01",
      targetDate: "2026-11-30",
    });
    const cleared = await cliJson("milestone", "set", "CON-7", "--start", "none", "--ws", WS) as { milestone: Record<string, unknown> };
    expect(cleared.milestone).toMatchObject({ startDate: null, targetDate: "2026-11-30" });
    expect(((await httpJson(`/api/milestone?ref=CON-7&ws=${WS}`)) as { milestone: Record<string, unknown> }).milestone).toMatchObject({
      startDate: null,
      targetDate: "2026-11-30",
    });
    const bad = await mcp.call("update_milestone", { ref: "CON-7", start_date: "2026-12-01", ws: WS });
    expect(mcpEnvelope(bad)).toMatchObject({ code: "validation", detail: { startDate: "2026-12-01", targetDate: "2026-11-30" } });
  });

  it("order written on one surface is the order every surface reads, with the revision as the base", async () => {
    // CON-7 holds [CON-6]. Add CON-5 first over MCP, move it after CON-6 over the
    // CLI, reorder over HTTP with the revision the CLI printed, read everywhere.
    const added = (await mcpJson("add_milestone_member", { milestone: "CON-7", ref: "CON-5", at: 1 })) as {
      replayed: boolean;
      revision: number;
      members: Array<{ identifier: string }>;
    };
    expect(added.replayed).toBe(false);
    expect(added.members.map((m) => m.identifier)).toEqual(["CON-5", "CON-6"]);
    const moved = await cliJson("milestone", "mv", "CON-5", "--after", "CON-6", "--base", String(added.revision), "--ws", WS) as {
      revision: number;
      members: Array<{ identifier: string }>;
    };
    expect(moved.members.map((m) => m.identifier)).toEqual(["CON-6", "CON-5"]);
    const reordered = (await httpJson("/api/milestone/reorder", {
      milestone: "CON-7",
      order: ["CON-5", "CON-6"],
      baseRevision: moved.revision,
    })) as { revision: number; members: Array<{ identifier: string; rank: number }> };
    expect(reordered.revision).toBe(moved.revision + 1);
    expect(reordered.members.map((m) => [m.identifier, m.rank])).toEqual([
      ["CON-5", 1024],
      ["CON-6", 2048],
    ]);
    const fromCli = normalize(await cliJson("milestone", "show", "CON-7", "--ws", WS), [home]);
    expect(fromCli).toEqual(normalize(await mcpJson("get_milestone", { ref: "CON-7" }), [home]));
    expect(fromCli).toEqual(normalize(await httpJson(`/api/milestone?ref=CON-7&ws=${WS}`), [home]));
    // A replayed add is the same shape plus the flag, and bumps nothing.
    const replay = (await mcpJson("add_milestone_member", { milestone: "CON-7", ref: "CON-5" })) as { replayed: boolean; revision: number };
    expect(replay).toMatchObject({ replayed: true, revision: reordered.revision });
  });

  it("a member removed on one surface is gone on the others, and the member itself is untouched", async () => {
    const before = (await mcpJson("get_task", { ref: "CON-5" }) as { issue: Record<string, unknown> }).issue;
    const removed = await cliJson("milestone", "rm", "CON-7", "CON-5", "--ws", WS) as { members: Array<{ identifier: string }> };
    expect(removed.members.map((m) => m.identifier)).toEqual(["CON-6"]);
    expect(((await httpJson(`/api/milestone?ref=CON-7&ws=${WS}`)) as { members: unknown[] }).members).toHaveLength(1);
    expect((await mcpJson("get_milestone", { ref: "CON-7" }) as { members: unknown[] }).members).toHaveLength(1);
    const after = (await mcpJson("get_task", { ref: "CON-5" }) as { issue: Record<string, unknown> }).issue;
    expect(after).toEqual(before);
  });
});

it("adds foreign and local references across surfaces without moving home membership", async () => {
  await cliJson("init", "--global", "fds");
  await cliJson("new", "Remote task", "--ws", "fds");
  await cliJson("config", "set", "humanName", "Reviewer");
  await cliJson("labs", "on", "coordination", "--ws", WS, "--person");
  const goal = await cliJson("milestone", "new", "Coordinated delivery", "--ws", WS) as { milestone: { identifier: string } };
  const milestone = goal.milestone.identifier;
  for (const invalid of [{ note: 3 }, { actor: 12 }, { reference: "false" }, { ref: null }]) {
    const response = await http("/api/milestone/add", { milestone, ref: "FDS-3", ...invalid });
    expect(response.body).toMatchObject({ code: "validation" });
  }
  const invalidFlag = await cli("milestone", "show", milestone, "--reference", "--ws", WS, "--json");
  expect(cliEnvelope(invalidFlag).code).toBe("validation");
  const remote = await cliJson("milestone", "add", milestone, "FDS-3", "-m", "Check API", "--ws", WS);
  expect(remote).toMatchObject({ references: [{ identifier: "FDS-3", title: "Remote task", note: "Check API" }], members: [] });
  const both = await mcpJson("add_milestone_member", { milestone, ref: "CON-6", reference: true });
  expect(both).toMatchObject({ references: [{ identifier: "FDS-3" }, { identifier: "CON-6" }], members: [] });
  const grouped = await cliJson("milestone", "stream", "add", milestone, "--workspace", "fds", "--name", "Delivery", "--ws", WS);
  expect(grouped).toMatchObject({ streams: [{ members: ["CON-6"] }, { name: "Delivery", members: ["FDS-3"] }] });
  const shown = await httpJson(`/api/milestone?ref=${milestone}&ws=${WS}`);
  expect(shown).toEqual(grouped);
  expect(shown).toEqual(await mcpJson("get_milestone", { ref: milestone }));
  expect(shown).toEqual(await cliJson("milestone", "show", milestone, "--ws", WS));
  expect((await cli("milestone", "show", milestone, "--ws", WS)).stdout).toContain("Remote task");
  expect(await httpJson("/api/milestone/remove", { milestone, ref: "CON-6", reference: true }))
    .toMatchObject({ references: [{ identifier: "FDS-3" }] });
  expect(await mcpJson("remove_milestone_member", { milestone, ref: "FDS-3" })).not.toHaveProperty("references");
  expect(await cliJson("milestone", "show", "CON-7", "--ws", WS)).toMatchObject({ members: [{ identifier: "CON-6" }] });
  const { store } = resolveWorkspace({ ws: "fds" });
  try {
    moveIdentifier(store.db, store.getIssue("FDS-3").id, "FDS-41");
    moveIdentifier(store.db, store.createIssue({ title: "New owner" }).id, "FDS-3");
  } finally {
    store.db.close();
  }
  const request = { milestone, ref: "FDS-3" };
  expect((await http("/api/milestone/add", request)).body.code).toBe("conflict");
  expect(await httpJson("/api/milestone/add", { ...request, acknowledgeRenumber: true }))
    .toMatchObject({ references: [{ identifier: "FDS-3", title: "New owner" }] });
  expect((await http("/api/milestone/remove", request)).body.code).toBe("conflict");
  expect(await httpJson("/api/milestone/remove", { ...request, acknowledgeRenumber: true })).not.toHaveProperty("references");
  const args = ["milestone", "add", milestone, "FDS-3", "--ws", WS];
  expect(cliEnvelope(await cli(...args, "--json")).code).toBe("conflict");
  expect(await cliJson(...args, "--ack-renumber")).toMatchObject({ references: [{ title: "New owner" }] });
  expect(await mcpJson("remove_milestone_member", { ...request, acknowledgeRenumber: true })).not.toHaveProperty("references");
}, 60_000);

it("round-trips a checkpoint link and a foreign citation through HTTP, MCP and CLI", async () => {
  await cliJson("init", "--global", "bindings");
  const ticket = await cliJson("new", "Check SDK", "--ws", "bindings") as { identifier: string };
  await cliJson("config", "set", "humanName", "Reviewer");
  await cliJson("labs", "on", "coordination", "--ws", WS, "--person");
  const goal = await cliJson("milestone", "new", "Checkpoint test", "--criteria", "SDK", "--ws", WS) as { milestone: { identifier: string } };
  const ref = goal.milestone.identifier;
  const answer = await httpJson("/api/milestone/checkpoint", { action: "add", ref, checkpoint: 1, ticket: ticket.identifier });
  expect(answer).toMatchObject({ checkpointLinks: [{ identifier: ticket.identifier, checkpoint: 1, done: false }] });
  expect(await mcpJson("get_milestone", { ref })).toEqual(answer);
  const mark = await mcpJson("mark_milestone_criterion", { ref, position: 1, verdict: "met", evidence: [ticket.identifier], actor: CONTRACT_AGENT });
  expect(mark).toMatchObject({ goal: { criteria: [{ verdict: "unknown", evidence: [{ ref: ticket.identifier, holds: false }] }] } });
  expect(await cliJson("milestone", "show", ref, "--ws", WS)).toEqual(mark);
  const old = (answer as { checkpointLinks: { criterionId: string }[] }).checkpointLinks[0]!.criterionId;
  const show = async () => (await cli("milestone", "show", ref, "--ws", WS)).stdout;
  expect(await show()).toContain(`Checkpoint 1 · Verified with ${ticket.identifier} · Waits on ${ticket.identifier}`);
  await httpJson("/api/milestone/update", { ref, acceptanceCriteria: ["SDK released"] });
  const stale = await http("/api/milestone/criterion", { ref, position: 1, criterionId: old, verdict: "met", evidence: ["Approved"] });
  expect(stale.body.code).toBe("revision_conflict");
  expect(await show()).toContain(`Checkpoint changed, relink (${old})`);
  const fixed = await cliJson("milestone", "checkpoint", "relink", ref, "1", ticket.identifier, "--from", old, "--ws", WS);
  expect(fixed).toMatchObject({ checkpointLinks: [{ checkpoint: 1, criterionText: "SDK released", problem: null }] });
  expect(await show()).not.toContain("Checkpoint changed");
}, 30_000);

it("gates foreign evidence in the milestone workspace without disabling ordinary marks", async () => {
  await cliJson("config", "set", "humanName", "Reviewer");
  await cliJson("labs", "on", "coordination", "--ws", WS, "--person");
  const goal = await cliJson("milestone", "new", "Partner release", "--criteria", "Ship", "--ws", BARE) as { milestone: { identifier: string } };
  const ref = goal.milestone.identifier;
  const local = await cliJson("new", "Local test", "--ws", BARE) as { identifier: string };
  const mark = { ws: BARE, ref, position: 1, verdict: "met", evidence: ["CON-5"] };
  const before = await httpJson("/api/milestone/criterion", { ...mark, evidence: [local.identifier] });
  const expected = ERROR_CONTRACT.featureOff("coordination", "workspace", "experimental", "staple labs on coordination --ws bare --person", BARE);
  const result = await cli("milestone", "criterion", ref, "1", "--met", "--evidence", "CON-5", "--ws", BARE, "--json");
  const response = await http("/api/milestone/criterion", mark);
  const tool = await mcp.call("mark_milestone_criterion", { ...mark, actor: CONTRACT_AGENT });
  expect.soft(result.status).toBe(CLI_EXIT_CODES.feature_off);
  expect.soft(tripleOf(cliEnvelope(result))).toEqual(expected);
  expect.soft(tripleOf(mcpEnvelope(tool))).toEqual(expected);
  expect.soft(response.status).toBe(httpStatusFor("feature_off"));
  expect.soft(tripleOf(response.body)).toEqual(expected);
  expect((await http("/api/milestone/criterion", { ...mark, evidence: ["CON-5:plan"] })).body.code).toBe("validation");
  expect(await mcpJson("get_milestone", { ws: BARE, ref })).toEqual(before);
}, 30_000);
