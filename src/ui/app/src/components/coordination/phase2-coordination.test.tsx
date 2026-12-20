/**
 * Where work stands against its sources, as the web UI draws it (I-STA-9 STA-799): the revision
 * pill and its words, the drawer's readiness strip and notice cards, Reopen leaving the status
 * line on a done ticket that is behind, the close-behind question, a grouped Inbox row that
 * unfolds in place, the Map's behind and may-be-behind pills, and a milestone page read from the
 * server's standing (notice line, band, cues, Worth knowing, the matrix and Contracts).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext } from "@/lib/session";
import type { AttentionRow, CoordinationNotice, MilestoneCoordination, StatusCategory, TicketReadiness } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { criterion, goal, member, view } from "@/views/milestones/fixtures";
import { detail, issue } from "@/detail/detail-fixture";
import { actionContextOf, behindRefusal, behindSources } from "@/detail/IssueActions";
import { doneAndBehind, overflowItems, primaryItem, statusItems, type ActionContext } from "@/detail/plain-actions";
import { CoordinationNotices } from "@/detail/CoordinationNotices";
import { ReadinessStrip, cellName, leadingDimension } from "@/detail/ReadinessStrip";
import { nextManual } from "@/detail/SourceCard";
import { behindNotice, memberFacts, milestoneBandExtras, milestoneDisclosure, milestoneReadiness, streamCards, lookupIn, checkpointLines, waitingMembers } from "@/detail/record/milestone-model";
import { MilestoneOverviewTab, MilestoneReadinessTab, worthKnowing } from "@/detail/record/milestone/MilestoneTabs";
import { attentionGo } from "@/views/attention/attention-model";
import { inboxKey, subRows, unfolds } from "@/views/attention/inbox-model";
import { InboxRow, InboxSection } from "@/views/attention/InboxParts";
import type { AttentionHandlers } from "@/views/attention/use-attention";
import { collapseGraph, edgeStanding } from "@/views/graph/graph-clusters";
import { canvasFlowEdges, edgePill, type CanvasLink } from "@/views/graph/graph-canvas";
import { EdgeLegend, legendFacts } from "@/views/graph/EdgeLegend";
import { evidenceOf, evidenceReady, portableRef } from "./SourceAnswerForm";
import { pillLabel, Rev } from "./standing";

const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const noop = () => {};
const verdict = (word: string, tone: TicketReadiness["execution"]["tone"], detail: string | null = null) =>
  ({ verdict: word, detail, tone, text: detail ? `${word} · ${detail}` : word });

const BEHIND_READINESS: TicketReadiness = {
  execution: verdict("Done", "good", "Nov 30"),
  dependencies: verdict("Clear", "good"),
  compatibility: verdict("Behind", "warn", "at r1, source r2"),
  integration: verdict("Open", "neutral", "checkpoint 2"),
  verification: verdict("Re-verify", "warn", "verified at r1"),
};

const BEHIND_NOTICE: CoordinationNotice = {
  kind: "behind", tone: "warn", heading: "Behind its source",
  body: "FDS equipment vocabulary moved to r2 on Dec 8. This ticket was verified at r1 on Nov 30. Nothing was reopened.",
  note: null,
  actions: [{ verb: "verify", label: "Verify at r2" }, { verb: "follow_up", label: "File follow-up" }, { verb: "not_affected", label: "Not affected" }],
  link: { label: "See what changed", verb: "see_changes" },
  source: { key: "repo/fds-41", ref: "FDS-41", workspace: "fds", name: "FDS equipment vocabulary" },
  revision: { from: "r1", to: "r2" },
};

const CATEGORY: Record<string, StatusCategory> = { todo: "ready", in_progress: "active", done: "done", cancelled: "cancelled" };
const ctxOf = (d: ReturnType<typeof detail>): ActionContext => ({
  ...actionContextOf(d, { worker: null, person: null }), order: ["todo", "in_progress", "done", "cancelled"],
  categoryOf: (s) => CATEGORY[s] ?? "unstarted", labelOf: (s) => s,
});

const draw = (node: React.ReactNode, ws = "exercises-api") =>
  renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ ws })}>{node}</SessionContext.Provider>);

describe("the revision pill", () => {
  it("draws each state with its words, and spells the state for a screen reader", () => {
    expect(renderToStaticMarkup(<Rev pill={{ state: "behind", text: "r1 → r2" }} />)).toContain('data-state="behind"');
    expect(renderToStaticMarkup(<Rev pill={{ state: "may_be_behind", text: "v1.20 → v1.21 draft" }} />)).toContain('data-state="may_be_behind"');
    expect(pillLabel({ state: "behind", text: "r1 → r2" })).toBe("behind, r1, source is at r2");
    expect(pillLabel({ state: "may_be_behind", text: "v1.20 → v1.21 draft" })).toBe("may be behind, v1.20, v1.21 draft is not released");
    expect(pillLabel({ state: "not_tracked_here", text: "not tracked here" })).toBe("not tracked here");
  });

  it("sends evidence as the store reads it", () => {
    expect(evidenceOf("CI run", "#4611")).toBe("CI run #4611");
    expect(evidenceOf("CI run", "https://ci.example.org/runs/1")).toBe("https://ci.example.org/runs/1");
    expect(evidenceOf("Ticket", "exe-533")).toBe("EXE-533");
    expect(evidenceReady("Ticket", "not a ticket")).toBe(false);
    expect(evidenceReady("Note", "  ")).toBe(false);
    expect(portableRef("FDS-41", "fds")).toBe("fds:FDS-41");
    expect(portableRef("FDS-41", null)).toBe("FDS-41");
  });
});

describe("the drawer of a ticket behind its source", () => {
  const done = detail({ issue: issue({ status: "done", identifier: "EXE-418" }), readiness: BEHIND_READINESS, coordination: { notices: [BEHIND_NOTICE] } });

  it("draws the five cells in order on a desk, and one line led by Behind on a phone", () => {
    const html = renderToStaticMarkup(<ReadinessStrip readiness={BEHIND_READINESS} />);
    const order = ["execution", "dependencies", "compatibility", "integration", "verification"].map((d) => html.indexOf(`data-readiness-cell="${d}"`));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]!))).toBe(true);
    expect(html).toContain("h-[52px]");
    expect(html).toContain("data-readiness-strip-phone");
    expect(leadingDimension(BEHIND_READINESS)).toBe("compatibility");
    expect(words(html)).toContain("Behind · at r1, source r2");
    expect(cellName("compatibility", BEHIND_READINESS.compatibility)).toBe("Compatibility: Behind, at r1, source r2");
  });

  it("shows the Behind card with its three answers, and nothing reopens", () => {
    const html = draw(<CoordinationNotices detail={done} refresh={noop} />);
    expect(html).toContain('data-notice="behind"');
    expect(html).toContain('data-tone="warn"');
    expect(words(html)).toContain("Nothing was reopened.");
    for (const verb of ["verify", "follow_up", "not_affected"]) expect(html).toContain(`data-notice-action="${verb}"`);
    expect(words(html)).toContain("Verify at r2");
  });

  it("has no filled button on the status line: Reopen is the first item of the menu", () => {
    const ctx = ctxOf(done);
    expect(behindSources(done)).toEqual(["FDS equipment vocabulary"]);
    expect(doneAndBehind(ctx)).toBe(true);
    expect(primaryItem(ctx)).toBeNull();
    expect(overflowItems(ctx)[0]).toMatchObject({ id: "reopen", label: "Reopen" });
    // A done ticket that is current keeps Reopen as its primary.
    const current = ctxOf(detail({ issue: issue({ status: "done" }) }));
    expect(primaryItem(current)?.id).toBe("reopen");
    expect(overflowItems(current).some((item) => item.id === "reopen")).toBe(false);
  });

  it("asks for a reason before marking an open ticket done while it is behind", () => {
    const open = detail({ issue: issue({ status: "in_progress", checkoutAgent: "claude", assignee: "claude" }), coordination: { notices: [{ ...BEHIND_NOTICE, kind: "behind_in_progress" }] } });
    const ctx = ctxOf(open);
    const markDone = primaryItem(ctx);
    expect(markDone?.id).toBe("done");
    expect(markDone?.call).toMatchObject({ route: "action", payload: { type: "status", status: "done" }, confirmBehind: ["FDS equipment vocabulary"] });
    expect(statusItems(ctx).find((item) => item.status === "done")?.call).toMatchObject({ confirmBehind: ["FDS equipment vocabulary"] });
    // Any other status write is untouched.
    expect(statusItems(ctx).find((item) => item.status === "todo")?.call).not.toHaveProperty("confirmBehind");
    // The store's own refusal names the sources it found behind.
    expect(behindRefusal({ message: "Behind FDS release, Manual notes. Supply a reason to mark done (--behind-reason).", code: "conflict" }))
      .toEqual(["FDS release", "Manual notes"]);
  });

  it("raises a manual source to the next revision", () => {
    expect(nextManual(null)).toBe("r1");
    expect(nextManual("r2")).toBe("r3");
  });
});

describe("the Inbox row for a source revision", () => {
  const children = Array.from({ length: 10 }, (_, i) => ({
    workspace: "exercises-api", issueId: `id-${i}`, identifier: `EXE-${418 + i}`, title: `Ticket ${i}`, status: "done", category: "done",
    fromRevision: "r1", toRevision: "r2", pillState: "behind" as const, verifiedAt: "r1", isDone: true, claimedBy: null,
  }));
  const behindRow: AttentionRow = {
    key: "exercises-api/behind_source/repo/fds-41@r2", workspace: "exercises-api", kind: "behind_source", label: "Behind its source",
    ref: "FDS-41", runId: null, conflictId: null, conflict: null, title: "FDS equipment vocabulary moved to r2",
    detail: "10 tickets are behind it. Nothing was reopened", since: "2026-12-08T00:00:00Z", ageSeconds: 7200,
    action: { verb: "assess", label: "Review", command: "staple source show FDS-41 --ws fds" }, dismissible: false,
    group: "behind:repo/fds-41@r2", children,
  };
  const handlers: AttentionHandlers = { act: noop, resolve: noop, dismiss: noop };
  const drawRow = (expanded: boolean) =>
    renderToStaticMarkup(<InboxRow row={behindRow} allWorkspaces isNew={false} selected={false} busy={false} expanded={expanded} active handlers={handlers} onExpand={noop} />);

  it("unfolds in place with Right and Left, and opens the first ticket on it", () => {
    expect(unfolds(behindRow)).toBe(true);
    expect(inboxKey([behindRow.key], behindRow.key, "ArrowRight", { dismissible: false, resolve: true, expanded: false })).toEqual({ expand: behindRow.key });
    expect(inboxKey([behindRow.key], behindRow.key, "ArrowLeft", { dismissible: false, resolve: true, expanded: true })).toEqual({ collapse: behindRow.key });
    expect(attentionGo(behindRow)).toEqual({ to: "issue", workspace: "exercises-api", ref: "EXE-418" });
  });

  it("draws eight sub-rows at most, each with its pill and both answers, then and N more", () => {
    expect(drawRow(false)).toContain('aria-expanded="false"');
    expect(drawRow(false)).not.toContain("data-attention-children");
    const html = drawRow(true);
    expect(html).toContain('aria-expanded="true"');
    expect((html.match(/data-attention-child=/g) ?? []).length).toBe(8);
    expect(subRows(children).more).toBe(2);
    expect(words(html)).toContain("and 2 more");
    expect(html).toContain('data-answer="verify"');
    expect(html).toContain('data-answer="not_affected"');
    expect(words(html)).toContain("r1 → r2");
    expect(words(html)).toContain("Verify at r2");
  });

  it("wears its own glyph in its section", () => {
    const html = renderToStaticMarkup(<InboxSection section={{ kind: "behind_source", label: "Behind its source", rows: [behindRow] }} folded={false} onToggle={noop}>{null}</InboxSection>);
    expect(html).toContain("lucide-git-compare-arrows");
  });
});

describe("the Map's lines", () => {
  it("reads behind as amber, a draft as a dashed neutral pill, and a current contract as its revision", () => {
    expect(edgeStanding({ from: "A", to: "B", cross: false, kind: "contract", state: "behind", revisionAt: "r1", sourceRevision: "r2", pill: "r1 → r2" }))
      .toEqual({ behind: { at: "r1", source: "r2" } });
    expect(edgeStanding({ from: "A", to: "B", cross: false, kind: "contract", state: "may_be_behind", pill: "v1.20 → v1.21 draft" })).toEqual({ draft: "v1.20 → v1.21 draft" });
    expect(edgeStanding({ from: "A", to: "B", cross: false, kind: "contract", state: "current", pill: "r2" })).toEqual({ revision: "r2" });
    const { edges } = collapseGraph([], [{ from: "A", to: "B", cross: false, kind: "contract", state: "may_be_behind", pill: "v1.20 → v1.21 draft" }], [], new Set());
    expect(edges[0]).toMatchObject({ draft: "v1.20 → v1.21 draft" });
    const draft: CanvasLink = { from: "A", to: "B", derived: false, cross: false, count: 1, kind: "contract", draft: "v1.20 → v1.21 draft" };
    expect(edgePill(draft)).toBe("v1.20 → v1.21 draft");
    const [line] = canvasFlowEdges([draft], null, "unified");
    expect(String(line!.className)).toContain("may-be-behind");
    expect(String(line!.className)).not.toContain("behind may");
    expect(line!.labelBgStyle).toMatchObject({ strokeDasharray: "3 2" });
    const html = renderToStaticMarkup(<EdgeLegend facts={legendFacts([], [draft])} outsideOf="this milestone" />);
    expect(html).toContain('data-legend-kind="may-be-behind"');
    expect(words(html)).toContain("May be behind");
  });
});

describe("a milestone read from the server's standing", () => {
  const coordination: MilestoneCoordination = {
    workspaces: ["exercises-api", "fds"],
    shows: { workspacesLine: true, streams: true, sources: true, readiness: true, checkpointsColumn: true, behind: true },
    streams: [
      { id: "s-fds", name: "FDS", workspace: "fds", from: "workspace fds", members: ["FDS-41", "FDS-33"] },
      { id: "s-api", name: "Exercise API", workspace: "exercises-api", from: "workspace exercises-api", members: ["EXE-418"] },
    ],
    tickets: [
      { workspace: "exercises-api", identifier: "EXE-418", category: "done", waitsOn: [], needsAgreement: false, cue: { text: "behind · r1", tone: "warn" } },
      { workspace: "fds", identifier: "FDS-41", category: "done", waitsOn: [], needsAgreement: false, cue: { text: "source · r2 · 1 behind", tone: "warn" } },
      { workspace: "fds", identifier: "FDS-33", category: "done", waitsOn: [], needsAgreement: false, cue: { text: "may be behind · v1.20", tone: "hollow" } },
    ],
    sources: [
      {
        id: "fds/FDS-41", name: "FDS equipment vocabulary", producer: { issueId: "i41", ref: "FDS-41", workspace: "fds", title: "RFC" },
        revision: "r2", revisedAt: "2026-12-08T00:00:00Z", agreement: "agreed", usedBy: 1, kind: "paths", behindCount: 1,
        tracks: { kind: "paths", name: "FDS equipment vocabulary", repository: "github.com/team/fds", paths: ["schemas/**", "fixtures/equipment/**", "docs/**"] },
        consumers: [{ ref: "EXE-418", workspace: "exercises-api", title: "Conformance", status: "done", verifiedAt: "r1", pin: "r1", state: "behind", pill: { state: "behind", text: "r1 → r2" }, compatibility: "Behind · at r1, source r2" }],
      },
      {
        id: "fds/FDS-44", name: "FDS release", producer: { issueId: "i44", ref: "FDS-44", workspace: "fds", title: "Tag" },
        revision: "v1.20", revisedAt: "2026-10-28T00:00:00Z", agreement: "agreed", usedBy: 1, kind: "tags", mayBeBehindCount: 1,
        draft: { count: 14, label: "v1.21 draft", newestAt: null }, draftCount: 14,
        consumers: [{ ref: "FDS-33", workspace: "fds", title: "Models", status: "done", verifiedAt: "v1.20", pin: "v1.20", state: "may_be_behind", pill: { state: "may_be_behind", text: "v1.20 → v1.21 draft" }, compatibility: "May be behind · v1.21 draft" }],
      },
    ],
    checkpointEdges: [{ from: "EXE-418", checkpoint: 1 }],
    behind: [{
      id: "repo/fds-41@r2", source: { key: "repo/fds-41", name: "FDS equipment vocabulary", ref: "FDS-41", workspace: "fds" },
      revision: "r2", revisedAt: "2026-12-08T00:00:00Z", behindCount: 1, outsideBehind: 0, mayBeBehindCount: 0,
      tickets: [{ ref: "EXE-418", workspace: "exercises-api", title: "Conformance", status: "done", at: "r1", verifiedAt: "r1", isDone: true }],
    }],
    behindLine: "EXE-418 at r1 · 1 may be behind",
    criteria: [{ position: 1, revisions: [], toReverify: true, verdict: "unknown", why: "source moved r1→r2 after this was met" }],
    readiness: {
      rows: [{ id: "s-api", name: "Exercise API", workspace: "exercises-api", from: "workspace exercises-api", count: 1,
        cells: { ...BEHIND_READINESS, compatibility: verdict("Behind", "warn", "EXE-418 at r1") },
        tickets: [{ identifier: "EXE-418", workspace: "exercises-api", title: "Conformance", cells: BEHIND_READINESS }] },
      { id: "s-fds", name: "FDS", workspace: "fds", from: "workspace fds", count: 2,
        cells: { ...BEHIND_READINESS, compatibility: verdict("May be behind", "hollow", "FDS-33 at v1.20") }, tickets: [] }],
      all: { count: 3, cells: { ...BEHIND_READINESS, compatibility: verdict("1 behind", "warn", "1 may be behind") } },
    },
  };
  const plan = view({
    milestone: { identifier: "EXE-512", title: "FDS v1.21 rollout" },
    members: [member({ identifier: "EXE-418", status: "done" }), member({ identifier: "FDS-41", workspace: "fds", status: "done" }), member({ identifier: "FDS-33", workspace: "fds", status: "done" })],
    goal: goal({ criteria: [criterion({ position: 1, text: "Conformance green", verdict: "unknown", marked: "met" })] }),
    coordination,
  });
  const disclosure = milestoneDisclosure(plan, "exercises-api");
  const members = memberFacts(plan, "exercises-api", lookupIn([]), (s) => CATEGORY[s] ?? "ready");

  it("says what moved above the tabs and in the band, in the server's words", () => {
    expect(behindNotice(disclosure)).toBe("FDS equipment vocabulary moved to r2. 1 ticket is behind it.");
    expect(milestoneBandExtras(disclosure, waitingMembers(members))).toContainEqual({ id: "behind-source", figure: "1", label: "Behind source", line: "EXE-418 at r1 · 1 may be behind", tone: "warn" });
  });

  it("gives each row its server cue, and reads a checkpoint judged against r1 as To re-verify", () => {
    const cards = streamCards(disclosure, members, null);
    const row = (ref: string) => cards.flatMap((card) => card.members).find((m) => m.identifier === ref)!;
    expect(row("EXE-418")).toMatchObject({ cue: "behind · r1", tone: "warn" });
    expect(row("FDS-33")).toMatchObject({ cue: "may be behind · v1.20", tone: "hollow" });
    const [line] = checkpointLines(plan, disclosure, members, (iso) => iso.slice(0, 10));
    expect(line).toMatchObject({ status: "reverify", evidence: "Verified at r1. Source is at r2", from: "r1", to: "r2" });
  });

  it("reads the matrix as the server computed it, May be behind on a hollow ring", () => {
    const readiness = milestoneReadiness(plan, "exercises-api", disclosure, members);
    expect(readiness.streams.map((row) => row.label)).toEqual(["Exercise API", "FDS"]);
    expect(readiness.streams[1]!.cells.compatibility).toEqual({ word: "May be behind", figure: "FDS-33 at v1.20", tone: "hollow" });
    expect(readiness.total.cells.compatibility).toMatchObject({ word: "1 behind", tone: "warn" });
  });

  const page = detail({ workspace: "exercises-api", issue: issue({ identifier: "EXE-512", kind: "milestone", title: "FDS v1.21 rollout" }), milestonePlan: plan });

  it("draws Readiness: one behind card, Worth knowing, the matrix and Contracts that unfold", () => {
    const html = draw(<MilestoneReadinessTab detail={page} workspace="exercises-api" onAuthError={noop} refresh={noop} />);
    expect(html).toContain('data-behind-source="fds/FDS-41"');
    expect(html).toContain('data-pin-action="verify"');
    expect(html).toContain('data-milestone-worth-knowing=""');
    expect(worthKnowing(disclosure).map((item) => item.sentence)).toEqual(["FDS release has unreleased changes past v1.20. FDS-33 may be behind when v1.21 is tagged."]);
    const text = words(html);
    expect(text.indexOf("Worth knowing")).toBeLessThan(text.indexOf("Readiness by stream"));
    expect(html).toContain('data-tone="hollow"');
    expect(html).toContain('data-contract="fds/FDS-41"');
    expect(text).toContain("1 · 1 behind");
  });

  it("draws the Sources strip with each source's kind, revision, users and Review", () => {
    const html = draw(<MilestoneOverviewTab detail={page} workspace="exercises-api" onAuthError={noop} refresh={noop} />);
    expect(html).toContain('data-milestone-source="fds/FDS-41"');
    expect(html).toContain('data-source-review="fds/FDS-41"');
    expect(html).toContain('data-source-user="EXE-418" data-state="behind"');
    expect(html).toContain('data-source-user="FDS-33" data-state="may_be_behind"');
    expect(html).toContain("lucide-folder-git-2");
    expect(html).toContain("lucide-tag");
    expect(words(html)).toContain("draft ahead");
    expect(html).toContain('data-stream-cue="hollow"');
    expect(html).toContain('data-checkpoint-reverify=""');
  });

  it("never says the words the UI does not use", () => {
    const html = words(draw(<MilestoneReadinessTab detail={page} workspace="exercises-api" onAuthError={noop} refresh={noop} />)
      + draw(<MilestoneOverviewTab detail={page} workspace="exercises-api" onAuthError={noop} refresh={noop} />)
      + draw(<CoordinationNotices detail={detail({ coordination: { notices: [BEHIND_NOTICE] } })} refresh={noop} />));
    for (const banned of [/\binitiative\b/i, /\bbaseline\b/i, /\bdrift\b/i, /\bpin\b/i, /\bconsumer\b/i, /\bproducer\b/i, /\boutdated\b/i, /\bstale\b/i]) {
      expect(html).not.toMatch(banned);
    }
  });
});
