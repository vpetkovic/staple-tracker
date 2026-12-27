/**
 * Grouped milestone runs (DESIGN-SPEC §4.12, board 9-07): the group page, its Overlap panel in
 * warn and hold, the list's and the rail's one item per group, and `run=group:<key>`.
 *
 * Rendered to markup (no DOM, as everywhere here). The writes are pinned as the exact requests
 * they send, with the API mocked: a click cannot be simulated without a DOM, and what a click
 * sends is the part that is ours.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MilestoneRunGroup, RunDecision, RunEntry } from "@/lib/types";
import { buildRunsState, liveRunItems, RunsContext } from "@/lib/runs";
import { groupRunTarget } from "@/lib/run-link";
import { RailAutopilotRow } from "@/components/nav/NavRail";
import { navGroup } from "@/components/nav/nav-model";
import { autopilotStatus, liveScopes } from "@/lib/nav-status";
import { AutopilotLayout, shownItem, type AutopilotPageProps } from "./AutopilotPage";
import { entry, NOW, run, workingEntry } from "./fixtures";
import { GroupUpNext, RunGroup, stopAllCopy } from "./RunGroup";
import * as resources from "@/lib/useStaple";
import { RunDetail } from "./RunDetail";
import { OverlapPanel } from "./OverlapPanel";
import {
  deferPayload,
  groupListLine,
  groupPill,
  groupTiles,
  overlapProvenanceLine,
  proceedPayload,
  takeAnywayPayload,
  takenInOrder,
} from "./run-group-text";

const api = vi.hoisted(() => ({
  decideOverlap: vi.fn(async () => ({ decision: {} })),
  pauseRunGroup: vi.fn(async () => ({ groupKey: "", runIds: [], groups: [] })),
  stopRunGroup: vi.fn(async () => ({ groupKey: "", runIds: [], groups: [] })),
}));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), ...api }));
vi.mock("@/detail/parts/person", async (original) => ({ ...(await original<typeof import("@/detail/parts/person")>()), personActor: () => "Vlad" }));

const { decideAndRefresh, pauseGroupAndRefresh, stopGroupAndRefresh } = await import("./group-actions");

const API_REPO = "repo-api";
const FDS_REPO = "repo-fds";
const RUN_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const RUN_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const RUN_C = "cccccccc-0000-4000-8000-00000000000c";

function group(over: Partial<MilestoneRunGroup> = {}): MilestoneRunGroup {
  return {
    groupKey: `${API_REPO}:m-1`,
    milestone: { repositoryId: API_REPO, issueId: "m-1", identifier: "EXE-520", title: "Public FDS release", ownerWorkspace: "exercises-api" },
    workspaces: [
      { slug: "exercises-api", repositoryId: API_REPO, overlapPolicy: "warn", runCount: 2 },
      { slug: "fds", repositoryId: FDS_REPO, overlapPolicy: "warn", runCount: 1 },
    ],
    absentWorkspaces: [],
    startedBy: "Vlad",
    startedAt: "2026-11-26T09:12:00.000Z",
    state: "active",
    scopeSummary: "3 runs · 2 on the milestone, 1 on epic EXE-530",
    overlapPoliciesDiffer: false,
    runs: [
      {
        runId: RUN_C, workspace: "exercises-api", actor: "codex", startedBy: "Vlad", state: "active",
        scope: { kind: "issue", issueId: "e-530", identifier: "EXE-530" }, via: "epic", stream: null, currentTicket: null,
      },
      {
        runId: RUN_A, workspace: "exercises-api", actor: "opus", startedBy: "Vlad", state: "active",
        scope: { kind: "milestone", issueId: "m-1", identifier: "EXE-520" }, via: "milestone",
        stream: { key: "api", name: "API", workspace: "exercises-api" },
        currentTicket: {
          issueId: "i-532", identifier: "EXE-532", title: "Export endpoint", takenAt: "2026-11-26T09:13:00.000Z", heldSeconds: 10740,
          speculative: [{ producerIssueId: "f-42", producerRepositoryId: FDS_REPO, producerWorkspace: "fds", producerIdentifier: "FDS-42", sourceName: "FDS schema", revisionLabel: "r1", commitSha: null, producerStatus: "in_progress" }],
          overlaps: [{ pairKey: "p-1", otherRef: "FDS-44", otherWorkspace: "fds", otherAgent: "sonnet", files: ["schema/export.json"] }],
        },
      },
      {
        runId: RUN_B, workspace: "fds", actor: "sonnet", startedBy: "Vlad", state: "active",
        scope: { kind: "milestone-ref", repositoryId: API_REPO, issueId: "m-1", identifier: "EXE-520", ownerWorkspace: "exercises-api" }, via: "milestone-ref",
        stream: { key: "fds", name: "Schema", workspace: "fds" },
        currentTicket: { issueId: "f-44", identifier: "FDS-44", title: "Schema export", takenAt: "2026-11-26T10:00:00.000Z", heldSeconds: 600, speculative: null, overlaps: [] },
      },
    ],
    overlaps: [],
    uncheckedBranches: [],
    heldBeforeTake: [],
    tiles: { done: 4, total: 12, openTotal: 8, atWork: 2, ready: 3, heldByGraph: 2, inReview: 1, inReviewRefs: ["EXE-528"], elapsedSeconds: 10800, budgetSeconds: 28800 },
    ticketsTaken: [
      { runId: RUN_B, workspace: "fds", actor: "sonnet", issueId: "f-44", identifier: "FDS-44", title: "Schema export", outcome: null, takenAt: "2026-11-26T10:00:00.000Z", recordedAt: null, speculative: null },
      {
        runId: RUN_A, workspace: "exercises-api", actor: "opus", issueId: "i-528", identifier: "EXE-528", title: "Validate payloads", outcome: "done",
        takenAt: "2026-11-26T09:12:30.000Z", recordedAt: "2026-11-26T09:12:59.000Z",
        // The producer is done now; the take keeps the cue it was taken with.
        speculative: [{ producerIssueId: "f-40", producerRepositoryId: FDS_REPO, producerWorkspace: "fds", producerIdentifier: "FDS-40", sourceName: "FDS schema", revisionLabel: "r1", commitSha: null, producerStatus: "done" }],
      },
    ],
    upNext: [
      { workspace: "exercises-api", issueId: "i-533", identifier: "EXE-533", title: "Import endpoint", speculative: null, overlap: { files: ["schema/export.json"], others: ["FDS-44"] } },
    ],
    heldByGraph: [
      { workspace: "fds", issueId: "f-45", identifier: "FDS-45", title: "Docs", kind: "blocked", reason: "Waiting on FDS-42, FDS-43" },
      { workspace: "exercises-api", issueId: "i-534", identifier: "EXE-534", title: "Cleanup", kind: "overlap", reason: "Held · overlaps EXE-532" },
    ],
    ...over,
  };
}

const WARN_OVERLAP: MilestoneRunGroup["overlaps"][number] = {
  pairKey: "p-1",
  policy: "warn",
  files: ["schema/export.json"],
  tickets: [
    { repositoryId: API_REPO, workspace: "exercises-api", issueId: "i-532", identifier: "EXE-532", title: "Export endpoint", agent: "opus", runId: RUN_A },
    { repositoryId: FDS_REPO, workspace: "fds", issueId: "f-44", identifier: "FDS-44", title: "Schema export", agent: "sonnet", runId: RUN_B },
  ],
  provenance: [{
    path: "schema/export.json",
    issue: { path: "schema/export.json", source: "worklog", branchName: null, at: "2026-11-26T10:42:00.000Z" },
    other: { path: "schema/export.json", source: "branch", branchName: "vp/fds-44", at: null },
  }],
};

const HELD: MilestoneRunGroup["heldBeforeTake"][number] = {
  pairKey: "p-2",
  files: ["src/export.ts"],
  candidate: { issueId: "i-533", identifier: "EXE-533", workspace: "exercises-api", branch: null, releasedBy: "codex", releasedAt: "2026-11-26T10:00:00.000Z" },
  liveClaim: { issueId: "f-44", identifier: "FDS-44", workspace: "fds", agent: "sonnet", branch: "vp/fds-44" },
};

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");

function renderGroup(g: MilestoneRunGroup): string {
  return renderToStaticMarkup(
    <RunsContext.Provider value={buildRunsState([], () => {}, null, undefined, [g])}>
      <RunGroup group={g} onOpenTicket={() => {}} onOpenRun={() => {}} onBack={() => {}} now={NOW} />
    </RunsContext.Provider>,
  );
}

beforeEach(() => {
  api.decideOverlap.mockClear();
  api.pauseRunGroup.mockClear();
  api.stopRunGroup.mockClear();
});
afterEach(() => vi.clearAllMocks());

describe("the group's head", () => {
  it("names the milestone, its controls, state, workspaces, scope, who started it and the overlap policy", () => {
    const html = renderGroup(group());
    const words = text(html);
    expect(html).toContain('data-run-group="repo-api:m-1"');
    expect(words).toContain("Public FDS release");
    expect(html).toContain("data-group-pause");
    expect(words).toContain("Pause all");
    expect(html).toContain("data-group-stop");
    expect(words).toContain("Stop all");
    expect(words).toContain("Working · 2 at work");
    expect(html).toMatch(/data-group-milestone[^>]*>.*data-ticket-chip="EXE-520"/);
    expect(html).toContain('data-ws-tile="exercises-api"');
    expect(html).toContain('data-ws-tile="fds"');
    expect(words).toContain("3 runs · 2 on the milestone, 1 on epic EXE-530");
    expect(words).toMatch(/started by Vlad at /);
    expect(html.match(/data-overlaps-tag=/g)).toHaveLength(1);
    expect(words).toContain("Overlaps: warn");
  });

  it("shows each workspace's policy when they differ", () => {
    const g = group({
      overlapPoliciesDiffer: true,
      workspaces: [
        { slug: "exercises-api", repositoryId: API_REPO, overlapPolicy: "warn", runCount: 2 },
        { slug: "fds", repositoryId: FDS_REPO, overlapPolicy: "hold", runCount: 1 },
      ],
    });
    const html = renderGroup(g);
    expect(html.match(/data-overlaps-tag=/g)).toHaveLength(2);
    expect(text(html)).toMatch(/exercises-api Overlaps: warn.*fds Overlaps: hold/);
  });

  it("says Paused and disables Pause all once every run is paused", () => {
    const html = renderGroup(group({ state: "paused" }));
    expect(groupPill(group({ state: "paused" }), [])).toEqual({ text: "Paused", tone: "tight" });
    expect(html).toMatch(/<button[^>]*data-group-pause[^>]*disabled/);
  });

  it("asks before Stop all, naming every run", () => {
    expect(stopAllCopy(group())).toEqual({
      title: "Stop every run on Public FDS release?",
      description: expect.stringContaining("All 3 runs take no more tickets"),
    });
  });

  it("sends Pause all and Stop all for the milestone, as the page's person, then refreshes", async () => {
    const refresh = vi.fn();
    await pauseGroupAndRefresh(group(), refresh);
    expect(api.pauseRunGroup).toHaveBeenCalledWith(API_REPO, "m-1", { actor: "Vlad" });
    await stopGroupAndRefresh(group(), refresh, "  wrong order ");
    expect(api.stopRunGroup).toHaveBeenCalledWith(API_REPO, "m-1", { actor: "Vlad", note: "wrong order" });
    await stopGroupAndRefresh(group(), refresh, " ");
    expect(api.stopRunGroup).toHaveBeenLastCalledWith(API_REPO, "m-1", { actor: "Vlad" });
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});

describe("a workspace not on this computer", () => {
  it("is named in a calm note, and nothing is said when every workspace is here", () => {
    expect(renderGroup(group())).not.toContain("data-group-absent");
    const html = renderGroup(group({ absentWorkspaces: [{ repositoryId: "repo-lib", slug: "lib", status: "not_here", memberCount: 2 }] }));
    expect(html).toContain('data-absent-workspace="lib"');
    expect(text(html)).toContain("lib is not on this computer — its work is not shown here and this run waits on it");
  });
});

describe("Working now", () => {
  it("lists one row per run in stream order, with its stream, agent, ticket, cues and held time", () => {
    const html = renderGroup(group());
    expect(text(html)).toContain("Working now · 3 runs");
    const order = [...html.matchAll(/data-group-run="([^"]+)"/g)].map((m) => m[1]);
    expect(order).toEqual([RUN_A, RUN_B, RUN_C]);
    const rowA = html.slice(html.indexOf(`data-group-run="${RUN_A}"`), html.indexOf(`data-group-run="${RUN_B}"`));
    expect(rowA).toContain('data-group-stream="api"');
    expect(text(rowA)).toContain("API");
    expect(rowA).toContain('data-agent="opus"');
    expect(rowA).toContain('data-ticket-chip="EXE-532"');
    expect(rowA).toContain('data-cue="speculative"');
    expect(rowA).toContain("Speculative, against FDS-42 r1");
    expect(rowA).toContain('data-cue="overlap"');
    expect(text(rowA)).toContain("Overlaps FDS-44");
    expect(text(rowA)).toContain("2h 59m");
    const rowC = html.slice(html.indexOf(`data-group-run="${RUN_C}"`));
    expect(text(rowC)).toContain("Picking the next ticket");
  });
});

describe("the Overlap panel", () => {
  it("is absent when nothing overlaps", () => {
    expect(renderGroup(group())).not.toContain("data-overlap-panel");
  });

  it("warn: says two runs change the file, where each claim comes from, and offers Defer each and Proceed anyway", () => {
    const html = renderToStaticMarkup(<OverlapPanel group={group({ overlaps: [WARN_OVERLAP] })} onDecide={async () => {}} />);
    const words = text(html);
    expect(html).toContain('data-overlap-card="warn"');
    expect(words).toContain("Two runs are changing the same file");
    expect(html).toContain('data-overlap-file="schema/export.json"');
    expect(overlapProvenanceLine(WARN_OVERLAP)).toMatch(/^Found at \d\d:\d\d from opus's worklog and sonnet's branch\. The policy is warn, so both keep working\.$/);
    expect(words).toContain("The policy is warn, so both keep working.");
    expect(words).toMatch(/worklog, \d\d:\d\d/);
    expect(words).toContain("branch vp/fds-44");
    expect(html).toContain('data-overlap-defer="EXE-532"');
    expect(html).toContain('data-overlap-defer="FDS-44"');
    expect(words).toContain("Proceed anyway");
    expect(words).toContain("Deferring asks the agent to release the ticket at its next handoff, and holds it until the other is done.");
    expect(words).not.toMatch(/conflict|checkpoint/i);
    expect(text(renderToStaticMarkup(<OverlapPanel group={group({ overlaps: [{ ...WARN_OVERLAP, files: ["a", "b", "c"] }] })} onDecide={async () => {}} />))).toContain("Two runs are changing 3 files");
  });

  it("warn: Defer is recorded in the deferred side's workspace against the other side; Proceed from the first side", async () => {
    expect(deferPayload(WARN_OVERLAP, 1)).toEqual({
      ws: "fds", issueId: "f-44", otherRepositoryId: API_REPO, otherIssueId: "i-532", otherIdentifier: "EXE-532", files: ["schema/export.json"], decision: "defer",
    });
    expect(deferPayload(WARN_OVERLAP, 0)).toMatchObject({ ws: "exercises-api", issueId: "i-532", otherRepositoryId: FDS_REPO, otherIssueId: "f-44" });
    expect(proceedPayload(WARN_OVERLAP)).toMatchObject({ ws: "exercises-api", issueId: "i-532", otherIdentifier: "FDS-44", decision: "proceed" });
    const refresh = vi.fn();
    await decideAndRefresh(deferPayload(WARN_OVERLAP, 1), refresh);
    expect(api.decideOverlap).toHaveBeenCalledWith(expect.objectContaining({ ws: "fds", issueId: "f-44", decision: "defer", actor: "Vlad" }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("hold: Held before the take, which ticket and why, and Take it anyway", () => {
    const g = group({ heldBeforeTake: [HELD] });
    const html = renderToStaticMarkup(<OverlapPanel group={g} onDecide={async () => {}} />);
    const words = text(html);
    expect(html).toContain('data-overlap-card="hold"');
    expect(words).toContain("Held before the take");
    expect(html).toContain('data-overlaps-tag="hold"');
    expect(words).toContain("EXE-533 would change a file that FDS-44 is changing, so no run took it.");
    expect(html).toContain('data-overlap-file="src/export.ts"');
    expect(words).toContain("released by codex");
    expect(words).toContain("branch vp/fds-44");
    expect(html).toMatch(/<button[^>]*data-overlap-take=""(?![^>]*disabled)/);
    expect(words).toContain("Take it anyway");
    expect(words).toContain("It is handed out when FDS-44 is done or released.");
  });

  it("hold: Take it anyway records Proceed for the candidate against the live claim's repository", () => {
    expect(takeAnywayPayload(group(), HELD)).toEqual({
      ws: "exercises-api", issueId: "i-533", otherRepositoryId: FDS_REPO, otherIssueId: "f-44", otherIdentifier: "FDS-44", files: ["src/export.ts"], decision: "proceed",
    });
    const unknown = { ...HELD, liveClaim: { ...HELD.liveClaim, workspace: "elsewhere" } };
    expect(takeAnywayPayload(group(), unknown)).toBeNull();
    expect(renderToStaticMarkup(<OverlapPanel group={group({ heldBeforeTake: [unknown] })} onDecide={async () => {}} />)).toMatch(/<button[^>]*data-overlap-take=""[^>]*disabled/);
  });

  it("sits directly under Working now on the group page", () => {
    const html = renderGroup(group({ overlaps: [WARN_OVERLAP] }));
    expect(html.indexOf("data-overlap-panel")).toBeGreaterThan(html.indexOf("data-group-working"));
    expect(html.indexOf("data-overlap-panel")).toBeLessThan(html.indexOf("data-group-tiles"));
  });
});

describe("tiles, tickets taken and up next", () => {
  it("sums the group in six tiles", () => {
    expect(groupTiles(group().tiles).map((tile) => [tile.label, `${tile.value}${tile.of ?? ""}`, tile.note ?? null])).toEqual([
      ["Done", "4 of 12", null],
      ["At work", "2", null],
      ["Ready", "3", null],
      ["Held by the graph", "2", null],
      ["In review", "1", "EXE-528"],
      ["Time", "3h of 8h", null],
    ]);
    expect(renderGroup(group()).match(/data-group-tile=/g)).toHaveLength(6);
  });

  it("lists every take oldest first, keeping Speculative on a ticket whose producer is done", () => {
    expect(takenInOrder(group().ticketsTaken).map((t) => [t.seq, t.identifier])).toEqual([[1, "EXE-528"], [2, "FDS-44"]]);
    const html = renderGroup(group());
    const taken = html.slice(html.indexOf("data-group-taken"), html.indexOf("data-group-next"));
    const done = taken.slice(taken.indexOf('data-group-ticket="EXE-528"'), taken.indexOf('data-group-ticket="FDS-44"'));
    expect(done).toContain('data-outcome="done"');
    expect(done).toContain('data-cue="speculative"');
    expect(done).toContain("Speculative, against FDS-40 r1");
    expect(text(done)).toContain("Done");
    expect(text(taken.slice(taken.indexOf('data-group-ticket="FDS-44"')))).toContain("In progress");
  });

  it("shows up next with its cues, and folds what the graph holds under Held by the graph · N", () => {
    const html = renderGroup(group());
    expect(html).toContain('data-group-next-row="EXE-533"');
    expect(text(html)).toContain("Overlaps FDS-44");
    expect(text(html)).toContain("Held by the graph · 2");
    expect(html).toMatch(/data-group-held-toggle=""[^>]*aria-expanded="false"/);
    expect(html).not.toContain("data-group-held-row");
    const open = renderToStaticMarkup(<GroupUpNext group={group()} heldOpen />);
    expect(open).toMatch(/aria-expanded="true"/);
    expect(text(open)).toContain("FDS-45");
    expect(text(open)).toContain("Waiting on FDS-42, FDS-43");
    expect(text(open)).toContain("Held · overlaps EXE-532");
  });
});

describe("one item per group in the run list and the rail", () => {
  const grouped = [RUN_A, RUN_B].map((id, index) =>
    entry({ title: "Public FDS release", run: run({ id, actor: index ? "sonnet" : "opus", scope: { kind: "milestone", issueId: "m-1", identifier: "EXE-520" } }) }));
  const standalone = workingEntry();
  const g = group({ runs: group().runs.filter((r) => r.runId !== RUN_C) });

  it("live items: each group once, then every run no group holds", () => {
    const items = liveRunItems([...grouped, standalone], [g]);
    expect(items.map((item) => item.kind)).toEqual(["group", "runs"]);
    expect(items[1]!.kind === "runs" && items[1]!.workers.map((w) => w.run.id)).toEqual([standalone.run.id]);
    expect(groupListLine(g)).toBe("Milestone EXE-520 · exercises-api and fds · 2 runs");
  });

  function layout(over: Partial<AutopilotPageProps> & { wide?: boolean | null } = {}): string {
    const { wide = true, ...props } = over;
    return renderToStaticMarkup(
      <RunsContext.Provider value={buildRunsState([...grouped, standalone], () => {}, null, undefined, [g])}>
        <AutopilotLayout entries={[...grouped, standalone]} groups={[g]} selectedRunId={null} onSelectRun={() => {}} hrefFor={(target) => `/?run=${target}`} onOpenTicket={() => {}} showWorkspace={false} loading={false} error={null} now={NOW} wide={wide} {...props} />
      </RunsContext.Provider>,
    );
  }

  describe("its state, in the list and in the header", () => {
    const waiting: RunDecision = { stop: false, wait: { reason: "waiting_on_others", detail: { rows: [{ identifier: "FDS-9" }] }, message: "" } };
    const on = (over: { decision?: RunDecision; state?: "active" | "paused" } = {}, id = RUN_A) => entry({ decision: over.decision ?? { stop: false }, run: run({ id, state: over.state ?? "active", scope: { kind: "milestone", issueId: "m-1", identifier: "EXE-520" } }) });
    /** Every state pill of the group as the page draws it, and whether its dots pulse. */
    const drawn = (live: RunEntry[], shown = g) => {
      const html = renderToStaticMarkup(
        <RunsContext.Provider value={buildRunsState(live, () => {}, null, undefined, [shown])}>
          <AutopilotLayout entries={live} groups={[shown]} selectedRunId={groupRunTarget(shown.groupKey)} onSelectRun={() => {}} hrefFor={(target) => `/?run=${target}`} onOpenTicket={() => {}} showWorkspace={false} loading={false} error={null} now={NOW} wide />
        </RunsContext.Provider>,
      );
      return { pills: [...html.matchAll(/data-run-state="(\w+)" title="([^"]*)"/g)].map(([, tone, words]) => `${tone}: ${words}`), pulses: html.includes("autopilot-pulse") };
    };

    it("is what its runs do while the page holds every one of them, as the rail says it", () => {
      const stuck = { ...g, runs: g.runs.slice(0, 1) };
      expect(drawn([on({ decision: waiting })], stuck)).toEqual({ pills: ["tight: Waiting on FDS-9", "tight: Waiting on FDS-9"], pulses: false });
      expect(liveScopes([on({ decision: waiting })], [stuck])[0]).toMatchObject({ state: "waiting", sentence: "Waiting on FDS-9" });
      // One waits and the other works: it is worked, by one.
      expect(drawn([on({ decision: waiting }), on({}, RUN_B)])).toEqual({ pills: ["ok: Working · 1 at work", "ok: Working · 1 at work"], pulses: true });
      expect(drawn([on({ state: "paused" }), on({ decision: { stop: true, reason: "budget", state: "stopped", detail: {}, message: "" } }, RUN_B)]).pills).toEqual(["tight: Paused", "tight: Paused"]);
    });

    it("is what the milestone reports while one of its runs is not on the page", () => {
      expect(drawn([on({ decision: waiting })])).toEqual({ pills: ["ok: Working · 2 at work", "ok: Working · 2 at work"], pulses: true });
      expect(drawn([on({ decision: waiting })], { ...g, state: "paused" }).pills).toEqual(["tight: Paused", "tight: Paused"]);
    });
  });

  describe("its panel, under the header", () => {
    const waiting: RunDecision = { stop: false, wait: { reason: "waiting_on_others", detail: { rows: [{ identifier: "FDS-9" }] }, message: "" } };
    const stopping: RunDecision = { stop: true, reason: "budget", state: "stopped", detail: {}, message: "" };
    // Neither run holds a ticket.
    const idle = { ...g, runs: g.runs.map((r) => ({ ...r, currentTicket: null })) };
    const panel = (shown: MilestoneRunGroup, ...live: RunEntry[]) => {
      const html = renderToStaticMarkup(
        <RunsContext.Provider value={buildRunsState(live, () => {}, null, undefined, [shown])}>
          <RunGroup group={shown} onBack={() => {}} now={NOW} />
        </RunsContext.Provider>,
      );
      const section = /<section[^>]*data-group-working[\s\S]*?<\/section>/.exec(html)![0];
      return { title: /<p[^>]*>[\s\S]*?<span>([^<]*)<\/span><\/p>/.exec(section)![1], label: /aria-label="([^"]*)"/.exec(section)![1], rows: [...section.matchAll(/data-group-idle="[^"]*">([^<]*)</g)].map((match) => match[1]) };
    };
    const on = (id: string, decision: RunDecision = { stop: false }, state: "active" | "paused" = "active") => entry({ decision, run: run({ id, state, scope: { kind: "milestone", issueId: "m-1", identifier: "EXE-520" } }) });

    it("is titled with the header's state, and a run with no ticket says its own", () => {
      expect(panel(idle, on(RUN_A, waiting), on(RUN_B, stopping))).toEqual({ title: "Waiting · 2 runs", label: "Waiting", rows: ["Waiting on FDS-9", "Stopping"] });
      expect(panel(idle, on(RUN_A, { stop: false }, "paused"), on(RUN_B, { stop: false }, "paused"))).toEqual({ title: "Paused · 2 runs", label: "Paused", rows: ["Paused", "Paused"] });
      expect(panel(idle, on(RUN_A, stopping), on(RUN_B, stopping)).title).toBe("Stopping · 2 runs");
      expect(panel({ ...idle, runs: idle.runs.slice(0, 1) }, on(RUN_A, waiting))).toMatchObject({ title: "Waiting · 1 run", rows: ["Waiting on FDS-9"] });
    });

    it("is working while any run works, one between tickets picking the next", () => {
      expect(panel(idle, on(RUN_A, waiting), on(RUN_B))).toEqual({ title: "Working now · 2 runs", label: "Working now", rows: ["Waiting on FDS-9", "Picking the next ticket"] });
    });

    it("says of a run that is not on the page only what the milestone does", () => {
      expect(panel(idle, on(RUN_A, waiting))).toEqual({ title: "Working now · 2 runs", label: "Working now", rows: ["Waiting on FDS-9", "Picking the next ticket"] });
      const paused = { ...idle, state: "paused" as const, runs: idle.runs.map((r) => ({ ...r, state: "paused" as const })) };
      expect(panel(paused)).toEqual({ title: "Paused · 2 runs", label: "Paused", rows: ["Paused", "Paused"] });
    });
  });

  it("the list's Running now holds the group once and never its runs on their own", () => {
    const html = layout({ selectedRunId: standalone.run.id });
    const list = html.slice(html.indexOf("data-run-list"), html.indexOf("data-run-detail"));
    expect(list.match(/data-run-group-item=/g)).toHaveLength(1);
    expect(list).toContain(`data-run-item="${groupRunTarget(g.groupKey)}"`);
    expect(text(list)).toContain("Milestone EXE-520 · exercises-api and fds · 2 runs");
    expect(text(list)).toContain("Working · 2 at work");
    expect(list).not.toContain(`data-run-item="${RUN_A}"`);
    expect(list).not.toContain(`data-run-item="${RUN_B}"`);
    expect(list).toContain(`data-run-item="${standalone.run.id}"`);
    expect(text(list)).toMatch(/Running now 2/);
  });

  it("run=group:<key> opens the group; a run id still opens the run; an unknown group is not found", () => {
    const opened = layout({ selectedRunId: groupRunTarget(g.groupKey) });
    expect(opened).toContain(`data-run-group="${g.groupKey}"`);
    expect(opened).not.toContain("data-run-detail");
    expect(opened).toMatch(new RegExp(`data-run-item="group:${g.groupKey}"[^>]*aria-current="true"`));
    const plain = layout({ selectedRunId: RUN_A });
    expect(plain).toContain(`data-run-detail="${RUN_A}"`);
    expect(layout({ selectedRunId: "group:repo-x:gone" })).toContain("data-run-unknown");
  });

  it("a wide page with no selection shows the newest live run's group when it is in one", () => {
    expect(shownItem([...grouped, standalone], [g], null, true).group?.groupKey).toBe(g.groupKey);
    expect(shownItem([standalone], [g], null, true).run?.run.id).toBe(standalone.run.id);
    expect(shownItem([...grouped], [g], null, false)).toEqual({ run: null, group: null });
  });

  it("the rail lists the group once, linked to the group, and counts it as one live item", () => {
    const rail = (milestone: MilestoneRunGroup, live: readonly RunEntry[] = [...grouped, standalone]) => {
      const scopes = liveScopes(live, [milestone]);
      return renderToStaticMarkup(
        <RailAutopilotRow entry={navGroup("agents").items.find((entry) => entry.view === "autopilot")!} status={autopilotStatus(scopes)} view="autopilot" run={groupRunTarget(g.groupKey)} scopes={scopes} open onOpenChange={() => {}}
          showWorkspace={false} hrefFor={(target) => `/?view=autopilot&run=${encodeURIComponent(target ?? "")}`} onSelect={() => {}} onOpenRun={() => {}} />,
      );
    };
    const html = rail(g);
    expect(html.match(/data-nav-run="group:/g)).toHaveLength(1);
    expect(text(html)).toContain("Public FDS release");
    expect(text(html)).toContain("2 at work");
    expect(text(html)).toContain("2 live");
    expect(html).not.toContain(`data-nav-run="${RUN_A}"`);
    expect(html).not.toContain(`data-nav-run="${RUN_B}"`);
    expect(html).toContain(`data-nav-run="${standalone.run.id}"`);
    expect(html).toContain("run=group%3Arepo-api%3Am-1");
    expect(html).toMatch(/data-nav-run="group:repo-api:m-1"[^>]*aria-current="true"/);
    // With its runs in workspaces the page does not read, it says what the milestone reports.
    expect(text(rail({ ...g, state: "paused" }, [standalone]))).toMatch(/Public FDS release\s*Paused/);
  });
});

describe("overlaps on the run itself", () => {
  const branch = { workspace: "exercises-api", identifier: "EXE-366", branch: "work/export", reason: "branch_not_on_this_computer" } as const;

  it("shows an unchecked branch even without any shared files or holds", () => {
    const html = renderGroup(group({ uncheckedBranches: [branch] }));
    expect(html).toContain("data-overlap-panel");
    expect(text(html)).toContain("Not checked on this computer · EXE-366 (work/export)");
    expect(html).not.toContain("data-overlap-card");
    expect(html).not.toContain(branch.reason);
  });

  it.each(["issue", "other"])("offers both decisions for the open %s side and omits unrelated work", async (side) => {
    const issue = { repositoryId: FDS_REPO, workspace: "fds", issueId: "f-44", identifier: "FDS-44", title: "Schema", checkoutAgent: "sonnet" };
    const other = { repositoryId: API_REPO, workspace: "exercises-api", issueId: "i-366", identifier: "EXE-366", title: "Rewrite", checkoutAgent: "opus" };
    const pair = {
      pairKey: "live", policy: "warn", issue, other, files: ["schema.json"],
      matches: [{ issue: { path: "schema.json", source: "branch", branchName: "work/schema", at: null }, other: { path: "schema.json", source: "worklog", at: null } }],
    };
    const data = {
      overlaps: [side === "other" ? pair : { ...pair, issue: other, other: issue }, { ...pair, pairKey: "done", other: { ...other, issueId: "i-298", identifier: "EXE-298" } }],
      uncheckedBranches: [branch, { ...branch, workspace: "elsewhere", branch: "other/skip" }],
    };
    const read = vi.spyOn(resources, "useResource").mockReturnValue({ data, loading: false, error: undefined, reload: vi.fn() });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(data));
    try {
      const html = renderToStaticMarkup(<RunDetail entry={workingEntry()} showWorkspace onOpenTicket={() => {}} onBack={() => {}} now={NOW} />);
      expect(html).toContain('data-pair="live"');
      expect(html).not.toContain('data-pair="done"');
      expect(html).toContain('data-overlap-defer="EXE-366"');
      expect(html).toContain('data-overlap-defer="FDS-44"');
      expect(html).toContain("data-overlap-proceed");
      expect(text(html)).toContain("branch work/schema");
      expect(text(html)).toContain("Not checked on this computer · EXE-366 (work/export)");
      expect(html).not.toContain("other/skip");
      await read.mock.calls[0]![0]();
      expect(fetch.mock.calls[0]![0]).toBe("/api/overlaps?ws=exercises-api");
    } finally {
      read.mockRestore();
      fetch.mockRestore();
    }
  });
});
