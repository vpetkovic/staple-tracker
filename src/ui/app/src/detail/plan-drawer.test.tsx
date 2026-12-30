/**
 * Ideas and horizons in the shared drawer: the tab strip by kind and state, a header with no
 * ticket number, and actions that are exactly what the record's state offers (the payload's
 * `actions`, from the core lifecycle table).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HorizonData, IdeaData, IdeaDetailData, OfferedAction } from "@/lib/plan-types";
import { SessionContext } from "@/lib/session";
import type { IssueDetail } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { detail, issue } from "./detail-fixture";
import type { DetailPresentation } from "./drawer";
import { DetailContent } from "./IssueDetailPanel";
import { useIssueActions } from "./IssueActions";
import { horizonActionItems, moveOffered, planActionItems, planPrimary } from "./plain-actions";
import { visibleTabs } from "./tabs/registry";
import { DocumentsTab } from "./tabs/DocumentsTab";
import { FilesTab } from "./tabs/FilesTab";
import { PlanTab } from "./tabs/PlanTab";
import { IdeaConnectionsTab } from "./tabs/IdeaConnectionsTab";
import { PlanTimeTab } from "./tabs/PlanTimeTab";
import { describeEvent } from "./timeline";
import { addressDrafts } from "@/lib/api";

const noop = () => {};
const ID = "1d4e7a52-0c6e-4b8e-9a51-3f1f3c0b9d21";

/** The rows of the core table the fixtures need, as the server sends them. */
const OFFERED: Record<string, OfferedAction[]> = {
  raw: [
    { id: "edit", label: "Edit title and brief", who: "anyone" },
    { id: "explore", label: "Start exploring", who: "person" },
    { id: "shape", label: "Mark shaped", who: "person" },
    { id: "drop", label: "Drop", who: "person" },
  ],
  shaped: [
    { id: "edit", label: "Edit title and brief", who: "anyone" },
    { id: "unshape", label: "Back to exploring", who: "person" },
    { id: "drop", label: "Drop", who: "person" },
    { id: "schedule", label: "Schedule on a horizon", who: "person" },
    { id: "promote", label: "Promote to epic", who: "anyone" },
    { id: "adopt", label: "Adopt existing work", who: "anyone" },
  ],
  started: [
    { id: "edit", label: "Edit title and brief", who: "anyone" },
    { id: "adopt", label: "Adopt existing work", who: "anyone" },
    { id: "unlink", label: "Unlink work", who: "anyone" },
    { id: "reset_baseline", label: "Reset baseline to the plan", who: "person" },
  ],
  shipped: [],
  dropped: [{ id: "restore", label: "Restore", who: "person" }],
};

function idea(state: keyof typeof OFFERED, patch: Partial<IdeaData> = {}): IdeaData {
  return {
    underway: false, activeWork: null, moving: false, lastActivityAt: "2026-01-01T00:00:00.000Z",
    id: ID,
    identifier: null,
    number: null,
    promoted: false,
    kind: "idea",
    title: "Coach shares a program",
    description: null,
    briefLine: null,
    maturity: state === "raw" || state === "dropped" ? state : "shaped",
    stage: state as IdeaData["stage"],
    parentId: null,
    horizonId: null,
    planned: { start: null, target: null },
    baseline: null,
    rank: 1024,
    links: [],
    explorations: [],
    shapeProposal: null,
    missingLinks: [],
    linkCount: 0,
    resolvedLinks: 0,
    units: { done: 0, open: 0, planned: 0, total: 0 },
    unsized: false,
    own: { done: 0, open: 0, planned: 0, total: 0 },
    umbrella: false,
    // Carried where it is scheduled, unless a fixture says otherwise.
    carriedBy: patch.horizonId ?? null,
    nextStep: null,
    progress: null,
    percent: null,
    actual: { start: null, end: null, forecastEnd: null },
    late: false,
    notStarted: false,
    delivered: null,
    childIds: [],
    openQuestions: 0,
    planIncomplete: [],
    completeness: { starred: 0, starredTotal: 3, filled: 0, total: 10 },
    dependsOn: [], blockedBy: [], heldBy: null,
    state: state as IdeaData["state"],
    actions: OFFERED[state]!,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...patch,
  };
}

function record(view: IdeaData): IdeaDetailData {
  return {
    idea: view,
    parent: null,
    children: [],
    horizon: null,
    brief: "Read-only link.",
    questions: [],
    decisions: [],
    linked: [],
    exploration: [],
    plan: { goal: null, context: null, breakdown: [], acceptance: [], dependencies: [], outOfScope: null, risks: null, sources: [] },
    completeness: { starred: 0, starredTotal: 3, filled: 0, total: 10 },
    missingForShaped: ["a goal"],
    planWarnings: [],
    breakdownRevision: "r0",
    scaffold: null,
    today: "2026-11-08",
  };
}

/** An idea's detail as the page holds it: `draft: true`, addressed by its id (`getIssue`). */
function ideaDetail(view: IdeaData): IssueDetail {
  return detail({ issue: issue({ id: ID, identifier: view.identifier ?? ID, draft: view.identifier === null, kind: view.kind, title: view.title }), planRecord: record(view) });
}

function Content({ d, presentation }: { d: IssueDetail; presentation: DetailPresentation }) {
  const controller = useIssueActions(noop);
  return (
    <DetailContent
      detail={d}
      presentation={presentation}
      expanded={presentation === "full"}
      mode="workspace"
      controller={controller}
      refresh={noop}
      onAuthError={noop}
      requestOpen={false}
      onRequestApproval={noop}
      onCloseRequest={noop}
      onReview={noop}
    />
  );
}

function render(d: IssueDetail, presentation: DetailPresentation = "drawer"): string {
  return renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession()}>
      <Content d={d} presentation={presentation} />
    </SessionContext.Provider>,
  );
}

describe("an idea in the shared drawer", () => {
  it("has the idea's tab strip: Plan, Activity, Documents, Files, Connections, Time, For agents", () => {
    const tabs = visibleTabs(ideaDetail(idea("raw")));
    expect(tabs.map((tab) => tab.id)).toEqual(["plan", "activity", "documents", "files", "idea-connections", "plan-time", "idea-agent"]);
    expect(tabs.map((tab) => tab.label)).toEqual(["Plan", "Activity", "Documents", "Files", "Connections", "Time", "For agents"]);
  });

  it("is the epic's strip once promoted, with the Plan tab kept for its plan actions", () => {
    const promoted = idea("started", { promoted: true, identifier: "LAR-90", kind: "epic" });
    expect(visibleTabs(ideaDetail(promoted)).map((tab) => tab.id)).toEqual(["overview", "plan", "activity", "documents", "files", "relations", "analytics", "agent"]);
  });

  it("never shows a ticket number or the record's id, in any presentation", () => {
    for (const presentation of ["drawer", "full", "sheet"] as const) {
      // What a person reads: the markup's text, and the titles a pointer shows. Data attributes
      // are keys for code and tests, not text.
      const html = render(ideaDetail(idea("shaped")), presentation);
      const read = html.replace(/<[^>]*?(title="([^"]*)")?[^>]*>/g, " $2 ");
      // The state chip is one line now: the glyph and the state's words.
      expect(read).toContain("Shaped · not scheduled");
      expect(read).not.toContain(ID);
      expect(read).not.toMatch(/\b[A-Z]{2,}-\d+\b/);
      expect(read).not.toContain("~");
    }
  });

  it("offers the step its state offers as the one primary action, and nothing its state does not", () => {
    // Raw's step forward is exploring; shaping it at once is in ⋯.
    expect(render(ideaDetail(idea("raw")))).toMatch(/data-plan-action="explore" data-plan-primary=""|data-plan-primary="" [^>]*data-plan-action="explore"/);
    const shaped = render(ideaDetail(idea("shaped")));
    expect(shaped).toContain('data-plan-action="promote"');
    expect(shaped).toContain("Promote to epic");
    const started = render(ideaDetail(idea("started", { linkCount: 1 })));
    expect(started).not.toContain('data-plan-action="promote"');
    expect(started).not.toContain("Promote to epic");
    const shipped = render(ideaDetail(idea("shipped")));
    expect(shipped).not.toContain("data-plan-action");
  });

  it("builds items from the offered actions alone: a disabled one says why, and a move needs its action", () => {
    const held = idea("shaped", { actions: [{ id: "promote", label: "Promote to epic", who: "anyone", disabledReason: "Held back for now." }] });
    const [promote] = planActionItems("ws", held);
    expect(promote).toMatchObject({ id: "promote", disabledReason: "Held back for now." });
    expect(promote!.call).toBeUndefined();
    expect(planPrimary(planActionItems("ws", idea("shipped")))).toBeNull();
    expect(moveOffered(idea("raw"), { maturity: "exploring" })).toBe(true);
    expect(moveOffered(idea("raw"), { maturity: "shaped" })).toBe(true);
    expect(moveOffered(idea("raw"), { horizon: "h1" })).toBe(false);
    expect(moveOffered(idea("shaped"), { horizon: "h1" })).toBe(true);
    expect(moveOffered(idea("started"), { maturity: "dropped" })).toBe(false);
  });
});

describe("an idea as the server sends it", () => {
  it("is addressed by its id, with its ancestors and children, so no request ever names null", () => {
    const sent = detail({
      issue: { ...issue({ id: ID, kind: "idea" }), identifier: null as unknown as string, draft: true },
      ancestors: [{ ...issue({ id: "parent-idea" }), identifier: null as unknown as string, draft: true }],
      children: [issue({ id: "child", identifier: "LAR-7" })],
    });
    const held = addressDrafts(sent);
    expect(held.issue).toMatchObject({ id: ID, identifier: ID, draft: true });
    expect(held.ancestors[0]).toMatchObject({ id: "parent-idea", identifier: "parent-idea" });
    expect(held.children[0]!.identifier).toBe("LAR-7");
  });
});

describe("a horizon in the shared drawer", () => {
  const horizon = (state: HorizonData["state"], actions: OfferedAction[]): HorizonData => ({
    openWork: 0, held: 0, queued: false, archived: false, effectivelyArchived: false, reopened: false, shippedAt: null,
    id: "h1",
    identifier: "LAR-3",
    name: "Now · Beta",
    date: "2026-12-31",
    rank: 1024,
    status: "backlog",
    shipped: state === "shipped",
    memberCount: state === "planned" ? 0 : 2,
    ideaCount: 1,
    lateCount: 0,
    notStartedCount: 0,
    shippedCount: 0,
    units: { done: 0, open: 0, planned: 0, total: 0 },
    unsizedCount: 0,
    records: { leaves: 0, shipped: 0, started: 0, shaped: 0, exploring: 0, raw: 0, parentCount: 0 },
    progress: null,
    percent: null,
    complete: false,
    runMode: null,
    goal: [],
    awaitingApproval: false,
    late: false,
    state,
    actions,
    planSteps: [],
    needsYou: 0,
  });

  it("shows its state, the actions it offers and its ideas, on the milestone it is", () => {
    const active = horizon("active", [{ id: "queue", label: "Queue the horizon", who: "anyone" }]);
    const d = detail({ issue: issue({ id: "h1", identifier: "LAR-3", kind: "milestone", title: "Now · Beta" }), horizonPlan: { horizon: active, ideas: [idea("shaped", { horizonId: "h1" })], horizons: [] } });
    const html = render(d);
    expect(html).toContain('data-horizon-state="active"');
    expect(html).toContain('data-horizon-action="queue"');
    expect(html).not.toContain('data-horizon-action="remove"');
    expect(html).toContain("Coach shares a program");
    expect(horizonActionItems("ws", horizon("shipped", []))).toEqual([]);
  });

  it("says why an offered action is held back, in words on the page", () => {
    const queued = horizon("planned", [{ id: "remove", label: "Remove", who: "person", disabledReason: "It is in the queue; take it off first." }]);
    const d = detail({ issue: issue({ id: "h1", identifier: "LAR-3", kind: "milestone", title: "Now · Beta" }), horizonPlan: { horizon: queued, ideas: [], horizons: [] } });
    const read = render(d).replace(/<[^>]*>/g, " ");
    expect(read).toContain("It is in the queue; take it off first.");
  });
});

describe("the idea's tabs speak of an idea", () => {
  const tabProps = (d: IssueDetail) => ({ detail: d, workspace: "ws", onAuthError: noop, refresh: noop });
  it("says an idea was captured, and has no plan, notes or files 'on this ticket'", () => {
    const d = ideaDetail(idea("raw"));
    expect(describeEvent({ seq: 1, kind: "issue_created", actor: "vp", createdAt: "2026-11-01T00:00:00.000Z", payload: {} } as never, "idea")?.summary).toBe("captured this idea");
    expect(describeEvent({ seq: 1, kind: "issue_created", actor: "vp", createdAt: "2026-11-01T00:00:00.000Z", payload: {} } as never)?.summary).toBe("created this task");
    const docs = renderToStaticMarkup(<SessionContext.Provider value={fakeSession()}><DocumentsTab {...tabProps(d)} /></SessionContext.Provider>);
    expect(docs).toContain(">No documents yet<");
    expect(docs).not.toContain("ticket");
    const files = renderToStaticMarkup(<SessionContext.Provider value={fakeSession()}><FilesTab {...tabProps(d)} /></SessionContext.Provider>);
    expect(files).toContain(">No files yet<");
    expect(files).toContain("attached to this idea appear here");
    expect(files).not.toContain("ticket");
  });
});

describe("the idea's header follows its state", () => {
  it("makes the title editable only where the state offers editing", () => {
    expect(render(ideaDetail(idea("raw")))).toContain("data-edit-title");
    expect(render(ideaDetail(idea("shaped")))).toContain("data-edit-title");
    for (const state of ["shipped", "dropped"] as const) {
      const html = render(ideaDetail(idea(state)));
      expect(html, state).not.toContain("data-edit-title");
      expect(html, state).toContain("Coach shares a program");
    }
  });
});

describe("the Plan tab", () => {
  const planned = (state: "raw" | "shaped" | "started", patch: Partial<IdeaData> = {}) => {
    const view = idea(state, patch);
    const rec = record(view);
    rec.plan = {
      goal: "Ship the checkout API.",
      context: null,
      breakdown: [
        { key: "7.1", title: "Spike", estimate: "3h", dependsOn: [], acceptance: "Findings written", owner: null, notes: null },
        { key: "7.2", title: "Build", estimate: "5h", dependsOn: ["7.1"], acceptance: null, owner: null, notes: null },
      ],
      acceptance: ["Works"],
      dependencies: [],
      outOfScope: null,
      risks: null,
      sources: [],
    };
    rec.completeness = { starred: 3, starredTotal: 3, filled: 3, total: 10 };
    rec.missingForShaped = ["1 open question answered or deferred"];
    return rec;
  };
  const renderTab = (rec: IdeaDetailData) =>
    renderToStaticMarkup(
      <SessionContext.Provider value={fakeSession()}>
        <PlanTab detail={detail({ issue: issue({ id: ID, identifier: ID, draft: true, kind: "idea" }), planRecord: rec })} workspace="ws" onAuthError={noop} refresh={noop} />
      </SessionContext.Provider>,
    );

  it("shows a mark delivered outside the tracker with its day, its note and the person's clear, and the form where the state offers the mark", () => {
    const marked = planned("raw", {
      state: "shipped",
      stage: "shipped",
      delivered: { on: "2026-10-12", note: "Shipped by the **platform** team." },
      actual: { start: null, end: "2026-10-12", forecastEnd: null },
      actions: [
        { id: "adopt", label: "Adopt existing work", who: "anyone" },
        { id: "edit", label: "Edit title and brief", who: "anyone" },
        { id: "clear_delivered", label: "Clear the delivered mark", who: "person" },
      ],
    });
    const html = renderTab(marked);
    expect(html).toContain('data-delivered-mark="2026-10-12"');
    expect(html.replace(/<[^>]*>/g, "")).toContain("Delivered outside the tracker · Oct 12, 2026");
    expect(html).toContain("<strong>platform</strong>");
    expect(html).toContain('data-plan-action="clear_delivered"');
    expect(html).not.toContain("data-plan-delivered-on");
    // The status line says it too, in the header, not only the tab.
    const sentence = /data-status-sentence="">(.*?)<\/p>/.exec(render(ideaDetail(marked.idea)))?.[1] ?? "";
    expect(sentence.replace(/<[^>]*>/g, "")).toContain("Delivered outside the tracker · Oct 12, 2026");
    // Not offered the clear: the mark is shown, the button is not.
    expect(renderTab(planned("raw", { ...marked.idea, actions: [] }))).not.toContain('data-plan-action="clear_delivered"');
    // Where the state offers the mark, its form waits behind a quiet button at the end of the tab.
    const offered = renderTab(planned("shaped", { actions: [...OFFERED.shaped!, { id: "mark_delivered", label: "Mark delivered outside the tracker", who: "person" }] }));
    expect(offered).toContain("data-plan-delivered-open");
    expect(renderTab(planned("shaped"))).not.toContain('data-plan-section="delivered"');
  });

  it("says on the Time tab that a marked record was delivered outside the tracker, and reads its work once some is linked", () => {
    const time = (view: IdeaData) =>
      renderToStaticMarkup(<PlanTimeTab detail={ideaDetail(view)} workspace="ws" onAuthError={noop} refresh={noop} />)
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ");
    const marked = { state: "shipped" as const, stage: "shipped" as const, linkCount: 0, delivered: { on: "2026-10-12", note: null }, actual: { start: null, end: "2026-10-12", forecastEnd: null } };
    expect(time(idea("shipped", { ...marked, planned: { start: "2026-09-01", target: "2026-10-15" } }))).toContain("Delivered outside the tracker Oct 12, 2026.");
    expect(time(idea("shipped", { ...marked, planned: { start: null, target: null } }))).toContain("Delivered outside the tracker Oct 12, 2026.");
    expect(time(idea("shipped", { ...marked, late: true, planned: { start: null, target: "2026-10-01" } }))).toContain("Delivered outside the tracker Oct 12, 2026, later than planned.");
    // Work linked since: the ordinary sentences, from the work's window.
    const reopened = idea("started", { ...marked, state: "started", stage: "started", linkCount: 1, progress: 0, actual: { start: "2026-11-13", end: null, forecastEnd: null } });
    expect(time(reopened)).toContain("Underway since Nov 13, 2026");
    expect(time(reopened)).not.toContain("not started");
  });

  it("shows the lifecycle as phases, so a scheduled idea still reads as thinking, with its maturity", () => {
    const html = renderTab(planned("raw", { stage: "scheduled", maturity: "exploring", horizonId: "h1" }));
    expect(html).toContain('data-plan-phases="thinking"');
    expect(html).toContain("Thinking · exploring");
    expect(html).not.toContain(">scheduled<");
  });

  it("shows every plan section, the starred ones marked, the breakdown as rows, and what shaping still needs", () => {
    const html = renderTab(planned("raw", { state: "exploring", maturity: "exploring", stage: "exploring" }));
    expect(html).toContain('data-plan-completeness="3/3"');
    expect(html).toMatch(/data-plan-missing-item="">(<span[^>]*><\/span>)?1 open question answered or deferred<\/li>/);
    for (const section of ["goal", "breakdown", "acceptance"]) expect(html).toContain(`data-plan-section="${section}"`);
    // The sections not written yet wait on one line, each a chip that opens its editor.
    for (const section of ["context", "dependencies", "out-of-scope", "risks", "sources"]) expect(html).toContain(`data-plan-section-empty="${section}"`);
    expect((html.match(/aria-label="required to shape"/g) ?? []).length).toBe(3);
    expect(html).toContain('data-plan-row="7.1"');
    expect(html).toContain('data-plan-row="7.2"');
    // 7.2 has no "done when" of its own: it inherits the plan's acceptance, and says so.
    expect(html).toMatch(/data-plan-row="7\.2" data-plan-row-inherits=""/);
    expect(html).not.toMatch(/data-plan-row="7\.1" data-plan-row-inherits/);
  });

  it("says what shaping still needs wherever Mark shaped is offered: a record started while exploring, not a shaped one", () => {
    const shape: OfferedAction = { id: "shape", label: "Mark shaped", who: "person" };
    const exploring = planned("started", { maturity: "exploring", actions: [...OFFERED.started!, shape] });
    expect(renderTab(exploring)).toMatch(/data-plan-missing-item="">(<span[^>]*><\/span>)?1 open question answered or deferred<\/li>/);
    expect(renderTab(planned("started"))).not.toContain("To shape it");
  });

  it("shows Scaffold's preview section only when the state offers it", () => {
    const rec = planned("shaped");
    expect(renderTab(rec)).not.toContain("data-plan-scaffold");
    rec.scaffold = {
      idea: { id: ID, title: "Coach shares a program" },
      epic: { identifier: null, kind: "epic", planDocument: "# x", acceptance: ["Works"], promoted: false },
      tasks: [{ rowId: "r1", key: "7.1", title: "7.1 Spike", estimate: "3h", estimatedSeconds: 10800, estimateWarning: null, blockedBy: [], waitsOutside: [], acceptance: ["Findings written"], acceptanceInherited: false, context: "", existing: null }],
      children: [],
      problems: [],
      warnings: [],
      fingerprint: "f0",
    };
    const html = renderTab(rec);
    expect(html).toContain("data-plan-scaffold");
    expect(html).toContain("1 new task of 1");
    expect(html).not.toContain("data-plan-scaffold-held");
  });

  it("holds Scaffold back on a shaped plan edited since, saying what it lacks, on the tab and the status line", () => {
    const rec = planned("shaped");
    rec.idea.planIncomplete = ["a goal"];
    rec.scaffold = {
      idea: { id: ID, title: "Coach shares a program" },
      epic: { identifier: null, kind: "epic", planDocument: "# x", acceptance: ["Works"], promoted: false },
      tasks: [],
      children: [],
      problems: ["a goal"],
      warnings: [],
      fingerprint: "f0",
    };
    const html = renderTab(rec);
    expect(html).toContain("Shaped · plan incomplete: a goal.");
    expect(html).toContain("data-plan-scaffold-held");
    expect(html).toContain("Held back, the plan is incomplete: a goal.");
  });

  it("reads shaped · waiting on parent while an idea above is not shaped, on the tab, the status line and the held scaffold", () => {
    const rec = planned("shaped", { heldBy: { parents: [{ id: "p1", title: "SSO", maturity: "exploring" }], blockers: [] } });
    rec.scaffold = {
      idea: { id: ID, title: "Coach shares a program" },
      epic: { identifier: null, kind: "epic", planDocument: "# x", acceptance: ["Works"], promoted: false },
      tasks: [],
      children: [],
      problems: ['waiting on parent: parent "SSO" (exploring)'],
      warnings: [],
      fingerprint: "f0",
    };
    const html = renderTab(rec);
    expect(html).toContain('data-plan-held="parent"');
    expect(html).toContain("Shaped · waiting on parent");
    expect(html).not.toContain("Ready to scaffold");
    expect(html).toContain("Shaped · waiting on parent &quot;SSO&quot; (exploring). It can be scheduled; Scaffold waits until every idea above it is shaped and what it is blocked by has shipped.");
    expect(html).toContain("Held back: waiting on parent: parent &quot;SSO&quot; (exploring).");
    expect(html).not.toContain("Held back, the plan is incomplete");
    const drawer = render(ideaDetail(rec.idea));
    expect(drawer).toContain('data-idea-held="waiting on parent"');
    expect(drawer).toContain('title="SSO (exploring)"');
  });

  it("flags a promoted record whose parent went back to exploring, and keeps its tickets", () => {
    const rec = planned("started", { promoted: true, heldBy: { parents: [{ id: "p1", title: "SSO", maturity: "exploring" }], blockers: [] } });
    const html = renderTab(rec);
    expect(html).toContain('data-plan-held="flagged"');
    expect(html).toContain("Flagged: the idea above it, &quot;SSO&quot; (exploring), is not shaped any more. Its tickets stay; nothing was cancelled.");
  });

  it("lists what it is blocked by, removable and added to where it can be edited, and what it blocks", () => {
    const rec = planned("shaped");
    rec.blockedBy = [
      { id: "b1", number: "I-STA-3", identifier: null, title: "Audit log", state: "exploring", missing: false },
      { id: "gone", number: null, identifier: null, title: "Missing: this record is no longer on this device", state: null, missing: true },
    ];
    rec.blocks = [{ id: "b2", number: "I-STA-9", identifier: "STA-40", title: "Reports", state: "started", missing: false }];
    const html = renderTab(rec);
    expect(html).toContain('data-plan-section="blockers"');
    expect(html).toContain('data-plan-blockers="blocked-by"');
    expect(html).toContain('data-plan-blocker="I-STA-3"');
    expect(html).toContain("Audit log");
    expect(html).toContain('data-plan-unblock="I-STA-3"');
    expect(html).toContain('data-plan-unblock="gone"');
    expect(html).toContain('data-plan-add="add-blocker"');
    expect(html).toContain('data-plan-blockers="blocks"');
    expect(html).toContain("STA-40");
    expect(html).not.toContain('data-plan-unblock="I-STA-9"');
    // Nothing to edit and nothing to list: no section.
    expect(renderTab(planned("started", { actions: [] }))).not.toContain('data-plan-section="blockers"');
  });

  it("reads the brief and the sections as formatted Markdown, with Edit only where the state offers edits", () => {
    const rec = planned("raw", { state: "exploring", maturity: "exploring", stage: "exploring", actions: [{ id: "edit", label: "Edit title and brief", who: "anyone" }] });
    rec.brief = "**Window**: soon\n\n> Merchants integrate through the SDKs.";
    rec.plan.context = "1. Generated, never edited\n2. Pinned per version";
    const html = renderTab(rec);
    expect(html).toContain("<strong>Window</strong>");
    expect(html).toContain("<blockquote");
    expect(html).not.toContain("**Window**");
    // The context section's numbered lines read as a numbered list (the phase strip is a list too).
    expect(html).toMatch(/data-plan-section-read="context">(<div[^>]*>)+<ol[^>]*><li[^>]*><span>Generated, never edited<\/span>/);
    expect(html).not.toContain("data-plan-detail-brief");
    expect(html).not.toContain('data-plan-section-input="goal"');
    for (const section of ["brief", "goal", "context", "acceptance"]) expect(html).toContain(`data-plan-section-edit="${section}"`);
    // An empty section offers to write it; one that cannot be edited says so.
    expect(html).toContain('data-plan-section-empty="risks"');
    const shipped = planned("started", { state: "shipped", stage: "shipped", actions: [] });
    shipped.brief = "**Window**: soon";
    const read = renderTab(shipped);
    expect(read).toContain("<strong>Window</strong>");
    expect(read).not.toContain("data-plan-section-edit");
    expect(read).not.toContain("data-plan-section-empty");
  });
});

it("uses the same sub-ideas in Connections and the three-lane timeline", () => {
  const d = ideaDetail(idea("started", { planned: { start: "2026-11-02", target: "2026-11-11" } }));
  d.planRecord!.children = [idea("started", { id: "child", title: "Second phase", number: "I-STA-2",
    actual: { start: "2026-11-03", end: null, forecastEnd: "2026-11-10" } })];
  const props = { detail: d, workspace: "ws", onAuthError: noop, refresh: noop };
  const links = renderToStaticMarkup(<SessionContext.Provider value={fakeSession()}><IdeaConnectionsTab {...props} /></SessionContext.Provider>);
  expect(links).toContain('data-detail-rows=""');
  expect(links).toContain("I-STA-2");
  expect(links).toContain("Second phase");
  const time = renderToStaticMarkup(<PlanTimeTab {...props} />);
  expect(time.match(/data-plan-time-bar=/g)).toHaveLength(3);
  expect(time).toContain(">Second phase<");
  expect(time).toContain(">about Nov 10<");
});
