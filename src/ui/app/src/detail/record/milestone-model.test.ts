/**
 * What a milestone's page shows, and when (DESIGN-SPEC §7.2): a simple milestone shows none of
 * the coordinated parts; work in two workspaces, two named streams, a tracked source or a
 * "verified with" edge each bring their part, and nothing is invented without them.
 */
import { describe, expect, it } from "vitest";
import type { IssueRow, MilestoneCoordination, StatusCategory } from "@/lib/types";
import { criterion, goal, member, view } from "@/views/milestones/fixtures";
import {
  behindNotice,
  checkpointLines,
  isSimpleMilestone,
  lookupIn,
  memberCue,
  memberFacts,
  milestoneBandExtras,
  milestoneDisclosure,
  milestoneReadiness,
  reverifyCheckpoints,
  streamCards,
  waitingMembers,
} from "./milestone-model";

const categoryOf = (status: string): StatusCategory =>
  (({ done: "done", in_progress: "active", in_review: "review", blocked: "blocked", cancelled: "cancelled" }) as Record<string, StatusCategory>)[status] ?? "ready";

const day = (iso: string) => iso.slice(0, 10);

function row(workspace: string, identifier: string, over: { status?: string; assignee?: string; estimatedSeconds?: number; blockedBy?: string[] } = {}): IssueRow {
  return {
    workspace,
    issue: { identifier, title: `${identifier} title`, status: over.status ?? "todo", assignee: over.assignee ?? null, estimatedSeconds: over.estimatedSeconds ?? null } as IssueRow["issue"],
    claim: null,
    deps: { blockedBy: over.blockedBy ?? [], blocks: [] },
  };
}

const simple = view({
  members: [member({ identifier: "APP-1", status: "done" }), member({ identifier: "APP-2" }), member({ identifier: "APP-3" })],
  goal: goal({ criteria: [criterion({ position: 1, text: "Locked-out users get back in", verdict: "met", marked: "met", markedBy: "ana", markedAt: "2026-12-07T10:00:00Z", evidence: [{ kind: "ticket", value: "APP-1", ref: "APP-1", document: null, status: "done", holds: true, problem: null, lapsed: false }] }), criterion({ position: 2, text: "Attempts are rate limited" })] }),
});

const coordination: MilestoneCoordination = {
  streams: [
    { id: "s-fds", name: "FDS", workspace: "fds", from: "workspace fds", members: ["FDS-41", "FDS-44"] },
    { id: "s-api", name: "Exercise API", workspace: "acme-api", from: "workspace acme-api", members: ["APP-418", "APP-523"] },
  ],
  sources: [
    {
      id: "vocab",
      name: "Equipment vocabulary",
      producer: { ref: "FDS-41", workspace: "fds", title: "Equipment vocabulary" },
      revision: "r2",
      revisedAt: "2026-12-08T00:00:00Z",
      consumers: [
        { ref: "APP-418", workspace: "acme-api", title: "Conformance suite", status: "done", verifiedAt: "r1" },
        { ref: "APP-523", workspace: "acme-api", title: "OpenAPI fields", status: "todo", verifiedAt: "r2" },
      ],
    },
  ],
  checkpointEdges: [{ from: "APP-418", checkpoint: 2 }, { from: "APP-523", checkpoint: 9 }],
};

const coordinated = view({
  members: [member({ identifier: "FDS-41", workspace: "fds", status: "done" }), member({ identifier: "FDS-44", workspace: "fds" }), member({ identifier: "APP-418", status: "done" }), member({ identifier: "APP-523" })],
  goal: goal({ criteria: [criterion({ position: 1, text: "Tagged", verdict: "met", marked: "met" }), criterion({ position: 2, text: "Conformance green" })] }),
  coordination,
});

const rows = [row("fds", "FDS-41", { status: "done" }), row("fds", "FDS-44", { blockedBy: ["FDS-42"] }), row("acme-api", "APP-418", { status: "done" }), row("acme-api", "APP-523", { status: "in_progress", assignee: "codex", estimatedSeconds: 7200 })];

describe("what a milestone's page shows", () => {
  it("shows nothing coordinated for a simple milestone: one workspace, no streams, no source, no checkpoint edge", () => {
    const disclosure = milestoneDisclosure(simple, "acme-api");
    expect(isSimpleMilestone(disclosure)).toBe(true);
    expect(disclosure.streams).toEqual([]);
    expect(disclosure.shows).toEqual({ workspacesLine: false, streams: false, sources: false, readiness: false, checkpointsColumn: false, behind: false });
    expect(behindNotice(disclosure)).toBeNull();
    expect(milestoneBandExtras(disclosure, [])).toEqual([]);
  });

  it("names one stream per workspace once its work is in two workspaces", () => {
    const twoWorkspaces = view({ members: [member({ identifier: "APP-1" }), member({ identifier: "WEB-1", workspace: "acme-web" })] });
    const disclosure = milestoneDisclosure(twoWorkspaces, "acme-api");
    expect(disclosure.workspaces).toEqual(["acme-api", "acme-web"]);
    expect(disclosure.streams.map((stream) => [stream.name, stream.members])).toEqual([["acme-api", ["APP-1"]], ["acme-web", ["WEB-1"]]]);
    expect(disclosure.shows).toMatchObject({ workspacesLine: true, streams: true, readiness: true, sources: false, checkpointsColumn: false });
  });

  it("gives members no named stream lists a lane of their own, after the named ones", () => {
    const loose = view({ members: [...coordinated.members, member({ identifier: "APP-9" })], coordination });
    const disclosure = milestoneDisclosure(loose, "acme-api");
    expect(disclosure.streams.map((stream) => [stream.name, stream.members])).toEqual([
      ["FDS", ["FDS-41", "FDS-44"]],
      ["Exercise API", ["APP-418", "APP-523"]],
      ["Other work", ["APP-9"]],
    ]);
    expect(milestoneDisclosure(coordinated, "acme-api").streams).toHaveLength(2);
  });

  it("does not call one named stream, or a stream per workspace in one workspace, streams", () => {
    const one = view({ members: [member({ identifier: "APP-1" })], coordination: { streams: [{ id: "s", name: "Only", workspace: "acme-api", from: "workspace acme-api", members: ["APP-1"] }] } });
    expect(milestoneDisclosure(one, "acme-api").streams).toEqual([]);
    expect(milestoneDisclosure(one, "acme-api").shows.streams).toBe(false);
    expect(milestoneDisclosure(one, "acme-api").shows.readiness).toBe(false);
  });

  it("brings Readiness for a tracked source alone, and the Checkpoints column for a verified-with edge alone", () => {
    const sourced = view({ members: [member({ identifier: "APP-1" })], coordination: { sources: [{ ...coordination.sources![0]!, consumers: [] }] } });
    expect(milestoneDisclosure(sourced, "acme-api").shows).toMatchObject({ streams: false, sources: true, readiness: true, checkpointsColumn: false, behind: false });
    const edged = view({ members: [member({ identifier: "APP-1" })], goal: goal({ criteria: [criterion({ position: 1 })] }), coordination: { checkpointEdges: [{ from: "APP-1", checkpoint: 1 }] } });
    expect(milestoneDisclosure(edged, "acme-api").shows).toMatchObject({ readiness: true, checkpointsColumn: true, streams: false });
    // An edge to a checkpoint the milestone does not have brings nothing.
    const stray = view({ members: [member({ identifier: "APP-1" })], coordination: { checkpointEdges: [{ from: "APP-1", checkpoint: 4 }] } });
    expect(milestoneDisclosure(stray, "acme-api").shows.readiness).toBe(false);
  });

  it("finds every ticket verified at a revision its source has moved past, and says so once", () => {
    const disclosure = milestoneDisclosure(coordinated, "acme-api");
    expect(disclosure.shows).toMatchObject({ workspacesLine: true, streams: true, sources: true, readiness: true, checkpointsColumn: true, behind: true });
    expect(disclosure.checkpointEdges).toEqual([{ from: "APP-418", checkpoint: 2 }]);
    expect(disclosure.behind.map((pin) => [pin.ref, pin.at])).toEqual([["APP-418", "r1"]]);
    expect(behindNotice(disclosure)).toBe("Equipment vocabulary moved to r2. 1 ticket is behind it.");
    expect([...reverifyCheckpoints(disclosure)]).toEqual([2]);
    expect([...reverifyCheckpoints(milestoneDisclosure(simple, "acme-api"))]).toEqual([]);
  });
});

describe("the members, the band and the cards", () => {
  const disclosure = milestoneDisclosure(coordinated, "acme-api");
  const members = memberFacts(coordinated, "acme-api", lookupIn(rows), categoryOf);

  it("reads each member from the task list in its own workspace: status, who, estimate, what it waits on", () => {
    expect(members.map((facts) => [facts.identifier, facts.workspace, facts.category])).toEqual([
      ["FDS-41", "fds", "done"],
      ["FDS-44", "fds", "ready"],
      ["APP-418", "acme-api", "done"],
      ["APP-523", "acme-api", "active"],
    ]);
    expect(members[3]).toMatchObject({ assignee: "codex", estimatedSeconds: 7200 });
    expect(waitingMembers(members).map((facts) => facts.identifier)).toEqual(["FDS-44"]);
  });

  it("adds Waiting and Behind source to the band only while there is something to say", () => {
    expect(milestoneBandExtras(disclosure, waitingMembers(members))).toEqual([
      { id: "waiting", figure: "1", label: "Waiting", line: "on FDS-42" },
      { id: "behind-source", figure: "1", label: "Behind source", line: "APP-418 at r1", tone: "warn" },
    ]);
  });

  it("draws a card per stream with its rows' one cue and what is next", () => {
    const cards = streamCards(disclosure, members, null);
    expect(cards.map((card) => [card.stream.name, card.done, card.total, card.next])).toEqual([
      ["FDS", 1, 2, null],
      ["Exercise API", 1, 2, "APP-523"],
    ]);
    expect(cards[0]!.members.map((facts) => facts.cue)).toEqual(["source r2", "waits on FDS-42"]);
    expect(memberCue(members[2]!, disclosure)).toBe("behind r1");
  });

  it("writes one evidence line per checkpoint", () => {
    const lines = checkpointLines(simple, milestoneDisclosure(simple, "acme-api"), memberFacts(simple, "acme-api", lookupIn([]), categoryOf), day);
    expect(lines).toEqual([
      { position: 1, text: "Locked-out users get back in", status: "met", evidence: "Met · APP-1 · ana, 2026-12-07" },
      { position: 2, text: "Attempts are rate limited", status: "unmet", evidence: "Not marked yet" },
    ]);
    const edged = checkpointLines(coordinated, disclosure, members, day);
    // APP-418 is verified with it and behind its source: the checkpoint is to verify again.
    expect(edged[1]).toMatchObject({ status: "reverify", evidence: "Verified at r1. Source is at r2" });
  });
});

describe("readiness (§7.3)", () => {
  const disclosure = milestoneDisclosure(coordinated, "acme-api");
  const members = memberFacts(coordinated, "acme-api", lookupIn(rows), categoryOf);
  const readiness = milestoneReadiness(coordinated, "acme-api", disclosure, members);

  it("answers five questions per stream, each ticket unfolding with the same five", () => {
    const api = readiness.streams[1]!;
    expect(api.label).toBe("Exercise API");
    expect(Object.fromEntries(Object.entries(api.cells).map(([dimension, verdict]) => [dimension, verdict.word]))).toEqual({
      execution: "Running",
      dependencies: "Clear",
      compatibility: "Behind",
      integration: "Open",
      verification: "Re-verify",
    });
    expect(api.tickets.map((ticket) => [ticket.id, ticket.cells.compatibility.word, ticket.cells.verification.word, ticket.cells.integration.word])).toEqual([
      ["APP-418", "Behind", "Re-verify", "Open"],
      ["APP-523", "Current", "Verified", "None"],
    ]);
    const fds = readiness.streams[0]!;
    expect(fds.cells.compatibility.word).toBe("Source");
    expect(fds.cells.dependencies).toMatchObject({ word: "Waiting", figure: "1, on FDS-42" });
    expect(fds.cells.verification.word).toBe("Not needed");
  });

  it("totals every stream, with Integration read from the goal", () => {
    expect(readiness.total.sub).toBe("4 tickets");
    expect(readiness.total.cells.integration).toMatchObject({ word: "Open", figure: "1 of 2 met" });
    expect(readiness.total.cells.compatibility.tone).toBe("warn");
    expect(readiness.total.cells.execution.figure).toBe("2 of 4 done, 1 in flight");
  });

  it("is one row under the workspace's name without named streams", () => {
    const sourced = view({ members: [member({ identifier: "APP-1" })], coordination: { sources: [{ ...coordination.sources![0]!, producer: { ref: "APP-1", workspace: "acme-api", title: "x" }, consumers: [] }] } });
    const one = milestoneReadiness(sourced, "acme-api", milestoneDisclosure(sourced, "acme-api"), memberFacts(sourced, "acme-api", lookupIn([]), categoryOf));
    expect(one.streams.map((stream) => [stream.label, stream.tickets.length, stream.cells.compatibility.word])).toEqual([["acme-api", 1, "Source"]]);
  });
});

it.each(["Not on this computer", "Ticket not found"])("reports unavailable checkpoint work as %s rather than an open ticket", unavailable => {
  const checkpoint = criterion({ position: 1, criterionId: "checkpoint" });
  const linked = {
    ...view({ goal: goal({ criteria: [checkpoint] }), coordination: { checkpointEdges: [{ from: "APP-1", checkpoint: 1 }] } }),
    checkpointLinks: [{
      criterionId: "checkpoint", criterionText: checkpoint.text, position: 1, checkpoint: 1,
      repositoryId: "foreign", issueId: "id", identifier: "APP-1", workspace: null,
      title: null, status: null, done: false, problem: null, unavailable, addedBy: "sam", addedAt: "2026-12-01",
    }],
  };
  // A local member with the same display number is unrelated.
  const facts = memberFacts(simple, "acme-api", lookupIn(rows), categoryOf);
  const [line] = checkpointLines(linked, milestoneDisclosure(linked, "acme-api"), facts, day);
  expect(line?.evidence).toBe(`APP-1 · ${unavailable}`);
});

it("ignores stale agreement cues for completed and cancelled work", () => {
  const disclosure = milestoneDisclosure(simple, "acme-api");
  const [ticket] = memberFacts(simple, "acme-api", lookupIn([]), categoryOf);
  for (const category of ["done", "cancelled"] as const) {
    expect(memberCue({ ...ticket!, category, needsAgreement: true }, disclosure)).toBeNull();
  }
});

it("preserves unknown readiness for an offline stream without inventing verification requirements", () => {
  const two = view({ members: [member({ identifier: "APP-1" }), member({ identifier: "WEB-1", workspace: "web" })] });
  const disclosure = milestoneDisclosure(two, "acme-api");
  const members = memberFacts(two, "acme-api", lookupIn([]), categoryOf);
  members[1]!.unavailable = "Not on this computer";
  const readiness = milestoneReadiness(two, "acme-api", disclosure, members);
  expect(readiness.total.cells.verification).toMatchObject({ word: "Unknown", figure: null });
  const offline = readiness.streams.find(row => row.workspace === "web")!;
  for (const cell of Object.values(offline.cells)) expect(cell.word).toBe("Unknown");
  expect(readiness.streams[0]!.cells.verification.word).toBe("Not needed");
});
