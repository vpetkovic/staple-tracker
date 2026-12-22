/**
 * Phase 3 coordination as the web UI draws it (I-STA-13): the drawer's Speculative, Overlap and
 * revoked-agreement cards and what Defer and Proceed record, the For agents tab's coordination
 * lines, the Paths row, Files touched with what else changes a file, the Inbox's Overlap rows
 * (View run, and dismissing as Proceed anyway), a milestone's speculative and waits-on-agreement
 * cues, its live overlaps under Worth knowing, and the Map's speculative glyph.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SessionContext } from "@/lib/session";
import type { AttentionRow, CoordinationNotice, MilestoneCoordination, MilestoneOverlap, OverlapNotice } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { member, view } from "@/views/milestones/fixtures";
import { detail, issue } from "@/detail/detail-fixture";
import { CoordinationNotices, DEFER_CAPTION, overlapDecisionInput, overlapProvenance, provenanceWords } from "@/detail/CoordinationNotices";
import { alsoChangedBy, filesTouched } from "@/detail/overlap-files";
import { CoordinationGuidance } from "@/detail/tabs/AgentViewTab";
import { action } from "@/lib/api";
import { parsePaths } from "@/lib/paths";
import { BreakdownSection } from "@/detail/tabs/PlanSections";
import { Properties } from "@/detail/IssueDetailPanel";
import { memberFacts, milestoneDisclosure, lookupIn, speculativeTitles, streamCards } from "@/detail/record/milestone-model";
import { MilestoneOverviewTab, MilestoneReadinessTab, overlapWorth } from "@/detail/record/milestone/MilestoneTabs";
import { attentionGo } from "@/views/attention/attention-model";
import { actionWord } from "@/views/attention/inbox-model";
import { InboxRow, InboxSection } from "@/views/attention/InboxParts";
import { dismissBody, type AttentionHandlers } from "@/views/attention/use-attention";
import { MilestoneMap, MapSpeculative } from "@/views/graph/MilestoneMap";

const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const noop = () => {};
const draw = (node: React.ReactNode, ws = "exercises-api") =>
  renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ ws })}>{node}</SessionContext.Provider>);

const SPECULATIVE: CoordinationNotice = {
  kind: "speculative", tone: "neutral", heading: "Speculative",
  body: "Built against FDS equipment vocabulary r1, which EXE-524 has agreed and not finished. If r1 changes, this ticket is asked to check again.",
  note: null, actions: [{ verb: "open", label: "Open EXE-524" }], link: null,
  source: { key: "repo/exe-524", ref: "EXE-524", workspace: "exercises-api", name: "FDS equipment vocabulary" },
  revision: { from: "r1", to: null },
};

const REVOKED: CoordinationNotice = {
  kind: "agreement_revoked", tone: "warn", heading: "Its contract is no longer agreed",
  body: "VP revoked the agreement on FDS equipment vocabulary on Dec 12. agent-a keeps the claim.",
  note: null, actions: [{ verb: "open", label: "Open EXE-524" }], link: null,
  source: { key: "repo/exe-524", ref: "EXE-524", workspace: "exercises-api", name: "FDS equipment vocabulary" },
  revision: null,
};

function overlapNotice(over: Partial<OverlapNotice> = {}): OverlapNotice {
  return {
    kind: "overlap", tone: "warn", heading: "Overlap",
    body: "EXE-532 (agent-b) in exercises-api is changing src/api/routes.ts too.",
    note: null, actions: [{ verb: "open", label: "Open EXE-532" }], link: null, revision: null, source: null,
    overlap: { ref: "EXE-532", workspace: "exercises-api", agent: "agent-b", files: ["src/api/routes.ts"] },
    pairKey: "pair-1", policy: "warn",
    otherRepositoryId: "repo-api", otherIssueId: "id-532", otherIdentifier: "EXE-532", otherWorkspace: "exercises-api", otherAgent: "agent-b",
    files: ["src/api/routes.ts"],
    provenance: [{
      issue: { path: "src/api/routes.ts", source: "worklog", branchName: null, at: "2026-12-20T10:42:00.000Z" },
      other: { path: "src/api/routes.ts", source: "branch", branchName: "vp/exe-532", at: null },
    }],
    runId: "run-1", groupKey: "repo-api:id-512",
    ...over,
  };
}

const ticket = (patch: Parameters<typeof detail>[0] = {}) =>
  detail({ workspace: "exercises-api", issue: issue({ id: "id-531", identifier: "EXE-531" }), ...patch });

describe("the drawer's Phase 3 cards", () => {
  it("draws Speculative neutral, with the fast-forward glyph and the producer as a link", () => {
    const html = draw(<CoordinationNotices detail={ticket({ coordination: { notices: [SPECULATIVE] } })} refresh={noop} />);
    expect(html).toContain('data-notice="speculative" data-tone="neutral"');
    expect(html).toContain("lucide-fast-forward");
    expect(html).toContain('data-notice-producer="EXE-524"');
    expect(html).not.toContain("--warn-ground");
  });

  it("draws an Overlap in warn with its files, where each claim comes from, View run, Defer and Proceed", () => {
    const html = draw(<CoordinationNotices detail={ticket({ coordination: { notices: [overlapNotice()] } })} refresh={noop} />);
    const text = words(html);
    expect(html).toContain('data-notice="overlap" data-tone="warn"');
    expect(html).toContain("bg-[var(--warn-ground)]");
    expect(html).toContain("lucide-triangle-alert");
    expect(text).toContain("Overlaps EXE-532 on 1 file");
    expect(html).toContain('data-notice-view-run="group:repo-api:id-512"');
    expect(html).toContain('data-overlap-decide="defer"');
    expect(html).toContain('data-overlap-decide="proceed"');
    expect(text).toContain("Defer this ticket");
    expect(text).toContain("Proceed anyway");
    expect(text).toContain("src/api/routes.ts");
    expect(text).toContain(DEFER_CAPTION);
    expect(text).toContain("EXE-531's worklog and EXE-532's branch vp/exe-532");
    expect(text).toContain("The policy is warn, so both keep working.");
  });

  it("offers no View run when no run works the other ticket, and opens the run itself outside a group", () => {
    expect(draw(<CoordinationNotices detail={ticket({ coordination: { notices: [overlapNotice({ runId: null, groupKey: null })] } })} refresh={noop} />))
      .not.toContain("data-notice-view-run");
    expect(draw(<CoordinationNotices detail={ticket({ coordination: { notices: [overlapNotice({ groupKey: null })] } })} refresh={noop} />))
      .toContain('data-notice-view-run="run-1"');
  });

  it("records Defer and Proceed on this ticket, in its workspace, against the other one and the shared files", () => {
    const d = ticket();
    expect(overlapDecisionInput(d, overlapNotice(), "defer", "VP")).toEqual({
      ws: "exercises-api", issueId: "id-531", otherRepositoryId: "repo-api", otherIssueId: "id-532",
      otherIdentifier: "EXE-532", files: ["src/api/routes.ts"], decision: "defer", actor: "VP",
    });
    expect(overlapDecisionInput(d, overlapNotice(), "proceed")).not.toHaveProperty("actor");
  });

  it("words provenance and the hold policy", () => {
    expect(provenanceWords({ source: "declared", branchName: null })).toBe("declared paths");
    expect(provenanceWords({ source: "branch", branchName: null })).toBe("branch");
    expect(overlapProvenance("EXE-531", { ...overlapNotice({ policy: "hold" }), provenance: [] }))
      .toBe("The policy is hold, so new overlapping work waits until the other ticket is done.");
  });

  it("draws a revoked contract in warn with Open, and keeps the cards in the server's order", () => {
    const html = draw(<CoordinationNotices detail={ticket({ coordination: { notices: [REVOKED, overlapNotice(), SPECULATIVE] } })} refresh={noop} />);
    expect(html).toContain('data-notice="agreement_revoked" data-tone="warn"');
    expect(html).toContain("lucide-file-x");
    expect(words(html)).toContain("Open EXE-524");
    const order = [...html.matchAll(/data-notice="([a-z_]+)"/g)].map((match) => match[1]);
    expect(order).toEqual(["agreement_revoked", "overlap", "speculative"]);
  });

  it("never calls an overlap a conflict", () => {
    const html = draw(<CoordinationNotices detail={ticket({ coordination: { notices: [overlapNotice()] } })} refresh={noop} />);
    expect(words(html).toLowerCase()).not.toContain("conflict");
    expect(words(html).toLowerCase()).not.toContain("checkpoint");
  });
});

describe("For agents", () => {
  it("shows the coordination lines the agent receives, word for word", () => {
    const lines = [
      "You are working speculatively.\nEXE-531 is built against FDS equipment vocabulary r1, which EXE-524 has agreed and not finished.",
      "Overlap.\nEXE-532 (agent-b) is changing src/api/routes.ts too. Keep your change to that file small and say so in your worklog.",
    ];
    const html = renderToStaticMarkup(<CoordinationGuidance lines={lines} />);
    expect(html).toContain('data-agent-guidance=""');
    expect(html.match(/data-guidance-line=""/g)).toHaveLength(2);
    expect(words(html)).toContain("You are working speculatively.");
    expect(words(html)).toContain("Keep your change to that file small");
  });
});

describe("Paths and Files touched", () => {
  it("offers to add paths or edit the declared paths in place", () => {
    const html = draw(<Properties detail={ticket({ issue: issue({ id: "id-531", identifier: "EXE-531", paths: ["src/api/**", "docs/api.md"] }) })} layout="grid" mode="workspace" refresh={noop} />);
    expect(html).toContain('data-paths=""');
    expect(html).toContain('data-path="src/api/**"');
    expect(words(html)).toContain("Paths");
    expect(html).toContain('aria-label="Edit paths"');
    const empty = draw(<Properties detail={ticket()} layout="grid" mode="workspace" refresh={noop} />);
    expect(empty).not.toContain("data-paths");
    expect(words(empty)).toContain("Add paths");
  });

  it("preserves globs, directories and spaces in ticket writes and clears with an empty list", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
    try {
      const paths = parsePaths(" src/api/**, docs/a file.md\nlib/ , ,src/api/** ");
      expect(paths).toEqual(["src/api/**", "docs/a file.md", "lib/"]);
      await action({ ws: "exe" }, { type: "create", title: "API", paths });
      await action({ ws: "exe", ref: "EXE-531" }, { type: "update", paths });
      await action({ ws: "exe", ref: "EXE-531" }, { type: "update", paths: parsePaths(" , \n") });
      expect(fetch.mock.calls.map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body))])).toEqual([
        ["/api/action", "POST", expect.objectContaining({ ws: "exe", type: "create", title: "API", paths })],
        ["/api/action", "POST", expect.objectContaining({ ws: "exe", ref: "EXE-531", type: "update", paths })],
        ["/api/action", "POST", expect.objectContaining({ ws: "exe", ref: "EXE-531", type: "update", paths: [] })],
      ]);
    } finally {
      fetch.mockRestore();
    }
  });

  it("shows a breakdown task's paths and offers an optional paths editor for a new task", () => {
    const row = { key: "1", title: "API", estimate: null, dependsOn: [], acceptance: null, owner: null, notes: null, paths: ["src/api/**", "docs/api.md"] };
    const read = draw(<BreakdownSection rows={[row]} revision="r1" editable={false} onSave={noop} inherits warnings={[]} />);
    expect(words(read)).toContain("src/api/**, docs/api.md");
    const edit = draw(<BreakdownSection rows={[]} revision="r1" editable opened onSave={noop} inherits warnings={[]} />);
    expect(edit).toContain('aria-label="Paths for 1"');
  });

  it("reads only the Files touched section of a worklog", () => {
    const body = "## Done\n- changed src/not-this.ts\n## Files touched\n- `src/api/routes.ts`, src/api/model.ts — the handler\n- none\n## Next\n- src/later.ts";
    expect(filesTouched(body)).toEqual(["src/api/routes.ts", "src/api/model.ts"]);
  });

  it("names the ticket also changing an overlapped file, and wears the cue unnamed past the notice limit", () => {
    const map = alsoChangedBy(["src/api/routes.ts", "src/extra.ts"], [SPECULATIVE, overlapNotice()]);
    expect(map.get("src/api/routes.ts")).toEqual(["EXE-532"]);
    expect(map.get("src/extra.ts")).toEqual([]);
    expect(alsoChangedBy(undefined, [overlapNotice()]).size).toBe(0);
  });
});

describe("the Inbox's Overlap rows", () => {
  const overlapRow = (over: Partial<AttentionRow> = {}): AttentionRow => ({
    key: "exercises-api/overlap/pair-1", workspace: "exercises-api", kind: "overlap", label: "Overlap", ref: "EXE-532",
    runId: "run-1", conflictId: null, conflict: null, title: "EXE-531 and EXE-532 change the same file", detail: "src/api/routes.ts",
    since: "2026-12-20T10:00:00.000Z", ageSeconds: 600, dismissible: true,
    action: { verb: "view_run", label: "View run", command: "staple run status run-1 --ws exercises-api" },
    meta: { pairKey: "pair-1", issueId: "id-532", otherRepositoryId: "repo-api", otherIssueId: "id-531", otherIdentifier: "EXE-531", files: ["src/api/routes.ts"], runId: "run-1" },
    ...over,
  });
  const handlers: AttentionHandlers = { act: noop, resolve: noop, dismiss: noop };

  it("heads its section with the files glyph, never the sync-conflict one", () => {
    const row = overlapRow();
    const html = renderToStaticMarkup(<InboxSection section={{ kind: "overlap", label: "Overlap", rows: [row] }} folded onToggle={noop}>{null}</InboxSection>);
    expect(html).toContain("lucide-files");
    expect(html).not.toContain("lucide-arrow-left-right");
  });

  it("acts with View run on the run, and opens the ticket when no run works it", () => {
    expect(actionWord("view_run")).toBe("View run");
    expect(attentionGo(overlapRow())).toEqual({ to: "run", workspace: "exercises-api", runId: "run-1" });
    expect(attentionGo(overlapRow({ runId: null, action: { verb: "open", label: "Open", command: "" }, meta: { ...overlapRow().meta!, runId: undefined } })))
      .toEqual({ to: "issue", workspace: "exercises-api", ref: "EXE-532" });
  });

  it("dismisses as Proceed anyway: the pair and its files go with the dismissal", () => {
    const row = overlapRow();
    expect(dismissBody(row, "VP")).toEqual({ ws: "exercises-api", target: row.key, kind: "overlap", overlap: row.meta, actor: "VP" });
    const html = renderToStaticMarkup(
      <InboxRow row={row} allWorkspaces={false} isNew={false} selected={false} busy={false} expanded={false} active handlers={handlers} onExpand={noop} />,
    );
    expect(html).toContain('aria-label="Proceed anyway EXE-532 EXE-531 and EXE-532 change the same file"');
    expect(html).toContain('aria-label="View run EXE-532 EXE-531 and EXE-532 change the same file"');
  });

  it("keeps every other row's dismissal as it was", () => {
    const stopped = overlapRow({ kind: "run_stopped", key: "exercises-api/run_stopped/run-9", runId: "run-9", meta: undefined });
    expect(dismissBody(stopped)).toEqual({ ws: "exercises-api", target: "exercises-api/run_stopped/run-9" });
  });
});

describe("a milestone's Phase 3 facts", () => {
  const coordination: MilestoneCoordination = {
    workspaces: ["exercises-api"],
    shows: { workspacesLine: false, streams: true, sources: false, readiness: true, checkpointsColumn: false, behind: false },
    streams: [{ id: "s-api", name: "Exercise API", workspace: "exercises-api", from: "workspace exercises-api", members: ["EXE-531", "EXE-533"] }],
    tickets: [
      { workspace: "exercises-api", identifier: "EXE-531", category: "active", waitsOn: [], needsAgreement: false,
        cue: { text: "speculative · r1", tone: "neutral", kind: "speculative", producer: { ref: "EXE-524", workspace: "exercises-api", source: "FDS equipment vocabulary" } } as never },
      { workspace: "exercises-api", identifier: "EXE-533", category: "ready", waitsOn: [], needsAgreement: true,
        cue: { text: "waits on agreement", tone: "neutral", kind: "waits_on_agreement" } as never },
    ],
  };
  const plan = view({
    milestone: { identifier: "EXE-512", title: "Rollout" },
    members: [member({ identifier: "EXE-531", status: "in_progress" }), member({ identifier: "EXE-533" })],
    coordination,
  });
  const overlaps: MilestoneOverlap[] = [{
    pairKey: "pair-1", policy: "warn", files: ["src/api/routes.ts"],
    tickets: [
      { repositoryId: "repo-api", workspace: "exercises-api", issueId: "id-531", identifier: "EXE-531", title: "A", agent: "agent-a", member: true, runId: null, groupKey: null },
      { repositoryId: "repo-api", workspace: "exercises-api", issueId: "id-532", identifier: "EXE-532", title: "B", agent: "agent-b", member: true, runId: "run-1", groupKey: "repo-api:id-512" },
    ],
  }];
  const page = (withOverlaps: boolean) => detail({
    workspace: "exercises-api", issue: issue({ identifier: "EXE-512", kind: "milestone", title: "Rollout" }),
    milestonePlan: withOverlaps ? { ...plan, overlaps } : plan,
  });

  it("gives stream rows their speculative and waits-on-agreement cues", () => {
    const disclosure = milestoneDisclosure(plan, "exercises-api");
    const members = memberFacts(plan, "exercises-api", lookupIn([]), () => "ready");
    const rows = streamCards(disclosure, members, null).flatMap((card) => card.members);
    expect(rows.find((row) => row.identifier === "EXE-531")).toMatchObject({ cue: "speculative · r1", cueKind: "speculative", producer: { ref: "EXE-524" } });
    expect(rows.find((row) => row.identifier === "EXE-533")).toMatchObject({ cue: "waits on agreement", cueKind: "waits_on_agreement" });
    const html = draw(<MilestoneOverviewTab detail={page(false)} workspace="exercises-api" onAuthError={noop} refresh={noop} />);
    expect(html).toContain('data-stream-cue-kind="speculative"');
    expect(html).toContain("lucide-fast-forward");
    expect(html).toContain('data-stream-cue-kind="waits_on_agreement"');
  });

  it("lists live overlaps under Worth knowing with View run to the group", () => {
    expect(overlapWorth(overlaps)).toEqual([{ key: "pair-1", refs: ["EXE-531", "EXE-532"], files: ["src/api/routes.ts"], run: "group:repo-api:id-512" }]);
    const html = draw(<MilestoneReadinessTab detail={page(true)} workspace="exercises-api" onAuthError={noop} refresh={noop} />);
    expect(html).toContain('data-worth-knowing-overlap="pair-1"');
    expect(words(html)).toContain("EXE-531 and EXE-532 both change src/api/routes.ts .");
    expect(html).toContain('data-worth-view-run="group:repo-api:id-512"');
    expect(html).toContain("lucide-triangle-alert");
  });

  it("draws no overlap item when the milestone has none", () => {
    const html = draw(<MilestoneReadinessTab detail={page(false)} workspace="exercises-api" onAuthError={noop} refresh={noop} />);
    expect(html).not.toContain("data-worth-knowing-overlap");
  });

  it("marks a speculative node on the Map with its tooltip", () => {
    const titles = speculativeTitles(coordination.tickets);
    expect(titles.get("exercises-api/EXE-531")).toContain("built against FDS equipment vocabulary, which EXE-524 has agreed and not finished");
    expect(titles.has("exercises-api/EXE-533")).toBe(false);
    const map = { checkpoint: () => null, usedBy: () => null, speculative: (ws: string, id: string) => titles.get(`${ws}/${id}`) ?? null };
    const on = renderToStaticMarkup(<MilestoneMap.Provider value={map}><MapSpeculative node={{ workspace: "exercises-api", id: "EXE-531" }} /></MilestoneMap.Provider>);
    expect(on).toContain('data-map-speculative="EXE-531"');
    expect(on).toContain("lucide-fast-forward");
    expect(renderToStaticMarkup(<MapSpeculative node={{ workspace: "exercises-api", id: "EXE-531" }} />)).toBe("");
  });
});
