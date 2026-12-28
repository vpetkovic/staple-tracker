/**
 * The rail's Inbox mark and Autopilot row, the phone's five tabs and the More sheet's views,
 * rendered to markup from given reads: the parts are presentational, so what a test hands them is
 * all they show.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext, type ViewName } from "@/lib/session";
import { fakeSession } from "@/views/fake-session";
import { NO_QUEUE_STATUS, autopilotStatus, liveScopes, type QueueStatus } from "@/lib/nav-status";
import { QueueStatusContext } from "@/lib/queue-status";
import { registerViewGate } from "@/lib/labs";
import type { MilestoneRunGroup, RunEntry } from "@/lib/types";
import { RunsContext, buildRunsState } from "@/lib/runs";
import type { RailFeature } from "@/lib/started-features";
import { InboxRowMark, RailAutopilotRow } from "./NavRail";
import { MoreSheetRows, ViewTabs } from "./ViewTabBar";
import { navGroup } from "./nav-model";

const noop = () => {};

function run(id: string, over: { state?: "active" | "paused"; ticket?: string; workspace?: string } = {}): RunEntry {
  const tickets = over.ticket
    ? [{ seq: 1, issueId: `i-${id}`, identifier: over.ticket, takenAt: "2026-11-26T12:00:00.000Z", outcome: null, reason: null, attemptId: null, recordedAt: null }]
    : [];
  return {
    workspace: over.workspace ?? "staple",
    title: `Run ${id}`,
    issues: [],
    run: {
      id,
      actor: "opus",
      state: over.state ?? "active",
      scope: { kind: "issue", issueId: `epic-${id}`, identifier: `APP-${id}` },
      startedAt: "2026-11-26T12:00:00.000Z",
      budget: { maxTickets: null, until: null, ceilingPercent: null, ceilingAccount: null },
      goal: null,
      tickets,
      counts: { tickets: tickets.length, taken: tickets.length, done: 0, failed: 0, open: tickets.length },
      stop: null,
    },
    decision: { stop: false },
    facts: null,
    driver: null,
    goal: null,
    instructionsChanged: [],
  } as unknown as RunEntry;
}

const AUTOPILOT = navGroup("agents").items.find((entry) => entry.view === "autopilot")!;

const rows = (over: Partial<Parameters<typeof RailAutopilotRow>[0]> = {}) =>
  renderToStaticMarkup(
    <RailAutopilotRow
      entry={AUTOPILOT}
      status={autopilotStatus(liveScopes(over.live ?? [], over.groups ?? []))}
      view="tree"
      run={null}
      live={[]}
      showWorkspace={false}
      hrefFor={(id) => `/?view=autopilot&run=${id}`}
      onSelect={noop}
      onOpenRun={noop}
      {...over}
    />,
  );

/** The opening tag of the element carrying `hook`. */
const tag = (markup: string, hook: string) => new RegExp(`<[a-z]+[^>]*${hook}[^>]*>`).exec(markup)?.[0] ?? "";

describe("the rail's Inbox mark", () => {
  it("is the count and a new dot from the badge, in words for a screen reader", () => {
    const mark = (waiting: number, unseen: number) => renderToStaticMarkup(<InboxRowMark badge={{ waiting, unseen }} />);
    const markup = mark(28, 2);
    expect(markup).toMatch(/data-nav-inbox-count="true">28</);
    expect(markup).toContain("data-nav-inbox-new");
    expect(markup).toContain('<span class="sr-only">, 28 waiting, 2 new</span>');
    expect(mark(28, 0)).not.toContain("data-nav-inbox-new");
    expect(mark(0, 0)).toBe("");
  });
});

describe("the rail's Autopilot row", () => {
  it("keeps both worker links under one milestone, even across the rail cutoff", () => {
    const a = run("a", { ticket: "APP-8" });
    const b = run("b", { state: "paused" });
    a.title = b.title = "Spring release";
    a.run.actor = "builder";
    b.run.actor = "writer";
    a.run.scope = b.run.scope = { kind: "milestone", issueId: "release", identifier: "APP-7" };
    const html = rows({ live: [a, run("c"), run("d"), run("e"), b], view: "autopilot", run: "b" });
    expect(html.match(/>Spring release</g)).toHaveLength(1);
    expect(html).toContain("4 live");
    expect(html).not.toContain("data-nav-run-more");
    expect(html).toMatch(/>builder<.*>APP-8<.*>writer<.*>Paused</);
    expect(tag(html, 'data-nav-run="b"')).toContain('aria-current="true"');
    expect(tag(html, 'data-nav-run="b"')).toContain("run=b");
  });

  it("say how many runs are live and list each, folding a fifth and later into 'n more'", () => {
    expect(rows()).not.toContain("data-nav-autopilot-live");
    expect(rows()).not.toContain("data-nav-run=");
    const two = rows({ live: [run("a", { ticket: "STA-9" }), run("b", { state: "paused" })] });
    // The live mark is the state dot, then "n live": ok while any run works.
    expect(two).toMatch(/data-nav-autopilot-live="true"[^>]*><span[^>]*data-run-dot="ok"[^>]*><\/span>2 live</);
    expect(two.match(/data-nav-run="/g)).toHaveLength(2);
    expect(two).toMatch(/data-nav-run="a"[\s\S]*?>Run a<\/span>[\s\S]*?>STA-9<\/span>/);
    expect(two).toMatch(/data-nav-run="b"[\s\S]*?>Run b<\/span>[\s\S]*?>Paused<\/span>/);
    expect(two).not.toContain("data-nav-run-more");
    // The dot is the state's tone, and only a working run's breathes.
    expect(tag(two.slice(two.indexOf('data-nav-run="a"')), "data-run-dot")).toMatch(/motion-safe:animate-[^"]*" style="background-color:var\(--plain-ok-fg\)"/);
    const paused = tag(two.slice(two.indexOf('data-nav-run="b"')), "data-run-dot");
    expect(paused).toContain("var(--plain-tight-fg)");
    expect(paused).not.toContain("animate");
    // Every run paused or waiting: the mark's dot is tight.
    expect(rows({ live: [run("b", { state: "paused" })] })).toMatch(/data-nav-autopilot-live="true"[^>]*><span[^>]*data-run-dot="tight"/);
    const six = rows({ live: ["a", "b", "c", "d", "e", "f"].map((id) => run(id)) });
    expect(six).toMatch(/data-nav-autopilot-live="true"[^>]*>(<span[^>]*><\/span>)?6 live</);
    expect(six.match(/data-nav-run="/g)).toHaveLength(4);
    expect(six).toMatch(/data-nav-run-more="true"[^>]*>[\s\S]*?>2 more</);
  });

  it("keep every state dot in its own colour under forced colours", () => {
    const markup = rows({ live: [run("a"), run("b", { state: "paused" })] });
    const dots = [...markup.matchAll(/<span[^>]*data-run-dot="[^"]*"[^>]*>/g)].map((match) => match[0]);
    // Two run lines and the "n live" mark.
    expect(dots).toHaveLength(3);
    for (const dot of dots) expect(dot).toContain("forced-color-adjust-none");
  });

  it("make each run a real link to its own address, titled with the run's line", () => {
    const markup = rows({ live: [run("a")] });
    const link = tag(markup, 'data-nav-run="a"');
    expect(link).toMatch(/^<a /);
    expect(link).toContain('href="/?view=autopilot&amp;run=a"');
    expect(link).toMatch(/title="Autopilot · APP-a · [^"]*"/);
  });

  it("name a run's workspace on All workspaces, and only there", () => {
    const one = [run("a", { ticket: "EXE-1", workspace: "exercises-api" })];
    expect(tag(rows({ live: one, showWorkspace: true }), 'data-nav-run="a"')).toContain('aria-label="Run a, Working, EXE-1, exercises-api"');
    expect(tag(rows({ live: one }), 'data-nav-run="a"')).toContain('aria-label="Run a, Working, EXE-1"');
  });

  it("is the page on the run list and on a run not listed under it, and on no other view", () => {
    const live = [run("a"), run("b")];
    const current = (view: ViewName, at: string | null) => /data-nav-item="view:autopilot" aria-current="page"/.test(rows({ view, run: at, live }));
    expect(current("autopilot", null)).toBe(true);
    expect(current("autopilot", "ended")).toBe(true);
    expect(current("queue", null)).toBe(false);
    expect(current("attention", null)).toBe(false);
  });

  it("give the one highlight to a live run open on the Autopilot page, Autopilot keeping only its tone", () => {
    const live = [run("a"), run("b")];
    const open = rows({ view: "autopilot", run: "b", live });
    // The run is the place: the only `aria-current="true"`, a filled sub-row.
    expect(tag(open, 'data-nav-run="b"')).toContain('aria-current="true"');
    expect(open.match(/aria-current="true"/g)).toHaveLength(1);
    // The page is still Autopilot, drawn without the fill.
    const autopilot = tag(open, 'data-nav-item="view:autopilot"');
    expect(autopilot).toContain('aria-current="page"');
    expect(autopilot).toContain('data-child-current=""');
    // Otherwise no child is the place and no row carries the marker.
    for (const markup of [rows({ view: "autopilot", run: null, live }), rows({ view: "autopilot", run: "ended", live }), rows({ view: "attention", live })]) {
      expect(markup).not.toContain('data-child-current=""');
      expect(markup).not.toContain('aria-current="true"');
    }
  });
});

const tabs = (over: Partial<Parameters<typeof ViewTabs>[0]> = {}) =>
  renderToStaticMarkup(<ViewTabs view="tree" waiting={0} live={0} liveTone={null} moreOpen={false} onSelect={noop} onMore={noop} {...over} />);

describe("the phone's tab bar", () => {
  /** Each tab's id and the name under its icon, in order. */
  const named = (markup: string) => [...markup.matchAll(/data-view-tab="([^"]+)"[\s\S]*?<span class="max-w-full[^"]*">([^<]+)</g)].map((match) => `${match[1]}:${match[2]}`);

  it("has five tabs: Inbox, Tasks, Plan, Milestones, More", () => {
    expect(named(tabs())).toEqual(["attention:Inbox", "tree:Tasks", "plan:Plan", "milestones:Milestones", "more:More"]);
  });

  it("keeps every tab in its place while the unified workflow is on, Plan named Features", () => {
    expect(named(tabs({ unified: true }))).toEqual(["attention:Inbox", "tree:Tasks", "plan:Features", "milestones:Milestones", "more:More"]);
  });

  it("outlines the current tab in Highlight under forced colours, and keeps its marks coloured", () => {
    const markup = tabs({ view: "plan", waiting: 3 });
    const pill = /<button[^>]*data-view-tab="plan"[^>]*><span[^>]*>/.exec(markup)?.[0] ?? "";
    expect(pill).toContain("forced-colors:outline-[Highlight]");
    expect(/<button[^>]*data-view-tab="tree"[^>]*><span[^>]*>/.exec(markup)?.[0]).not.toContain("forced-colors:outline");
    expect(tag(markup, "data-view-tab-badge")).toContain("forced-color-adjust-none");
  });

  it("draws the Inbox badge quiet, and in the accent only while something waiting is new", () => {
    const quiet = tag(tabs({ waiting: 28 }), "data-view-tab-badge");
    expect(quiet).toContain("from-surface-selected");
    expect(quiet).not.toContain("--badge-fresh");
    const fresh = tag(tabs({ waiting: 28, fresh: true }), "data-view-tab-badge");
    expect(fresh).toContain("bg-[var(--badge-fresh)]");
    expect(fresh).not.toContain("from-surface-selected");
  });

  it("badges the Inbox with what waits, 99+ past 99, and names it in words", () => {
    expect(tabs()).not.toContain("data-view-tab-badge");
    const some = tabs({ waiting: 28 });
    expect(some).toMatch(/data-view-tab-badge="true"[^>]*>28</);
    expect(tag(some, 'data-view-tab="attention"')).toContain('aria-label="Inbox, 28 waiting"');
    expect(tabs({ waiting: 140 })).toMatch(/data-view-tab-badge="true"[^>]*>99\+</);
  });

  it("draws on a tab the mark its view has: Autopilot's live dot with the rail's count, Flows' waiting dot", () => {
    // An order that leaves only what agents do: nothing in the first group is offered here.
    const agents = { hidden: new Set<ViewName>(["tree", "plan", "milestones", "graph"]) };
    expect(named(tabs(agents)).slice(0, 4)).toEqual(["attention:Inbox", "autopilot:Autopilot", "queue:Queue", "flows:Flows"]);
    const quiet = tabs(agents);
    expect(quiet).not.toContain("data-view-tab-live");
    expect(quiet).not.toContain("data-view-tab-flows");
    const ok = tabs({ ...agents, live: 2, liveTone: "ok", flows: "1 needs you" });
    expect(tag(ok, "data-view-tab-live")).toContain("--plain-ok-fg");
    expect(tag(ok, "data-view-tab-live")).toContain("forced-color-adjust-none");
    expect(tag(ok, 'data-view-tab="autopilot"')).toContain('aria-label="Autopilot, 2 live"');
    expect(tag(ok, "data-view-tab-flows")).toContain("--status-task-in_review");
    expect(tag(ok, 'data-view-tab="flows"')).toContain('aria-label="Flows, 1 needs you"');
    expect(tag(tabs({ ...agents, live: 1, liveTone: "tight" }), "data-view-tab-live")).toContain("--plain-tight-fg");
  });

  it("marks More as the page on a view outside the bar, and says it opens a dialog", () => {
    const graph = tabs({ view: "graph" });
    expect(graph.match(/aria-current="page"/g)).toHaveLength(1);
    const more = tag(graph, 'data-view-tab="more"');
    expect(more).toContain('aria-current="page"');
    expect(more).toContain('aria-haspopup="dialog"');
    expect(more).toContain('aria-expanded="false"');
    expect(tag(tabs({ moreOpen: true }), 'data-view-tab="more"')).toContain('aria-expanded="true"');
    expect(tag(tabs({ view: "queue" }), 'data-view-tab="more"')).toContain('aria-current="page"');
    expect(tag(tabs({ view: "plan" }), 'data-view-tab="plan"')).toContain('aria-current="page"');
    expect(tag(tabs({ view: "plan" }), 'data-view-tab="more"')).not.toContain("aria-current");
  });
});

describe("the More sheet's views", () => {
  const sheet = (over: Partial<Parameters<typeof MoreSheetRows>[0]> = {}, live: readonly RunEntry[] = [], groups: readonly MilestoneRunGroup[] = [], queue: QueueStatus = NO_QUEUE_STATUS) =>
    renderToStaticMarkup(
      <SessionContext value={fakeSession()}>
        <RunsContext value={buildRunsState([...live], undefined, null, undefined, groups)}>
          <QueueStatusContext value={queue}>
            <MoreSheetRows view="tree" onChoose={noop} {...over} />
          </QueueStatusContext>
        </RunsContext>
      </SessionContext>,
    );
  const listed = (markup: string) => [...markup.matchAll(/data-more-(?:view|feature)="([^"]+)"/g)].map((match) => match[1]);
  const features: RailFeature[] = ["one", "two", "three", "four"].map((ref) => ({ workspace: "acme", ref, title: `Feature ${ref}`, percent: 25 }) as RailFeature);

  it("lists the workspace's pages that are not tabs in the rail's order, with no label, the current one marked", () => {
    const markup = sheet({ view: "queue" });
    expect(listed(markup)).toEqual(["graph", "autopilot", "queue", "flows"]);
    expect(markup).not.toContain("<h3");
    expect(markup).toMatch(/data-more-view="queue" aria-current="page"/);
    expect(markup.match(/ aria-current="/g)).toHaveLength(1);
  });

  it("leads with the features in progress under their own label while Features is a tab, at most three", () => {
    const markup = sheet({ unified: { allWorkspaces: false }, features });
    expect(markup).toContain(">Features in progress</h3>");
    expect(listed(markup)).toEqual(["one", "two", "three", "autopilot", "queue", "flows"]);
    // None in progress: no label over nothing.
    expect(sheet({ unified: { allWorkspaces: false } })).not.toContain("<h3");
    // Features offered nowhere in scope: it is no tab, and nothing of it is listed.
    expect(sheet({ unified: { allWorkspaces: false }, features, hidden: new Set<ViewName>(["plan"]) })).not.toMatch(/<h3|data-more-feature/);
  });

  it("marks Tasks on its Graph lens where Tasks is not a tab", () => {
    const remove = registerViewGate("tree", "fixture");
    try {
      const markup = sheet({ view: "graph", unified: { allWorkspaces: false } });
      expect(markup).toMatch(/data-more-view="tree" aria-current="page"/);
      expect(markup.match(/ aria-current="/g)).toHaveLength(1);
    } finally {
      remove();
    }
  });

  it("says on Autopilot's row what the rail says: one scope worked by three agents is 1 live", () => {
    const workers = ["a", "b", "c"].map((id) => run(id));
    for (const entry of workers) entry.run.scope = { kind: "milestone", issueId: "release", identifier: "APP-7" };
    const mark = /data-nav-autopilot-live="true"[^>]*><span[^>]*data-run-dot="ok"[^>]*><\/span>1 live</;
    expect(/data-more-view="autopilot"[\s\S]*?<\/button>/.exec(sheet({}, workers))?.[0]).toMatch(mark);
    expect(rows({ live: workers })).toMatch(mark);
    // A milestone shared across workspaces is one too, and its runs are not counted again.
    const apart = ["x", "y"].map((id) => run(id));
    const shared = { groupKey: "repo:m-1", state: "active", startedAt: "2026-11-26T12:00:00.000Z", milestone: { title: "Spring release", identifier: "APP-7" }, workspaces: [], tiles: { atWork: 3 }, runs: apart.map((entry) => ({ runId: entry.run.id, currentTicket: null })) } as unknown as MilestoneRunGroup;
    expect(/data-more-view="autopilot"[\s\S]*?<\/button>/.exec(sheet({}, [...apart, run("d")], [shared]))?.[0]).toMatch(/>2 live</);
    expect(sheet()).not.toContain("data-nav-autopilot-live");
  });

  it("says on Queue's row how much is ready, and nothing without a plan", () => {
    const row = (queue: QueueStatus) => /data-more-view="queue"[\s\S]*?<\/button>/.exec(sheet({}, [], [], queue))![0];
    expect(row({ mark: "8 ready", warn: false, next: null })).toMatch(/data-nav-queue-ready="true" data-nav-mark="true"[^>]*>8 ready</);
    expect(row(NO_QUEUE_STATUS)).not.toContain("data-nav-mark");
  });
});
