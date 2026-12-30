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

type RowProps = Parameters<typeof RailAutopilotRow>[0];
/** The row and its list over these runs, closed unless told. */
const rows = ({ live = [], groups = [], ...over }: Partial<RowProps> & { live?: readonly RunEntry[]; groups?: readonly MilestoneRunGroup[] } = {}) => {
  const scopes = liveScopes(live, groups);
  return renderToStaticMarkup(
    <RailAutopilotRow
      entry={AUTOPILOT}
      status={autopilotStatus(scopes)}
      view="tree"
      run={null}
      scopes={scopes}
      open={false}
      onOpenChange={noop}
      showWorkspace={false}
      hrefFor={(target) => `/?view=autopilot${target === null ? "" : `&run=${target}`}`}
      onSelect={noop}
      onOpenRun={noop}
      {...over}
    />,
  );
};

/** `n` runs, each on an epic of its own: "a", "b", … newest first. */
const several = (n: number) => Array.from({ length: n }, (_, i) => run(String.fromCharCode(97 + i)));
/** `n` agents on one milestone. */
const team = (n: number) => several(n).map((entry) => ({ ...entry, title: "Spring release", run: { ...entry.run, scope: { kind: "milestone" as const, issueId: "release", identifier: "APP-7" } } }) as RunEntry);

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
  const row = (markup: string) => tag(markup, 'data-nav-item="view:autopilot"');
  const toggle = (markup: string) => tag(markup, "data-nav-list-toggle");
  const lines = (markup: string) => [...markup.matchAll(/<a [^>]*data-nav-scope="([^"]*)"[^>]*>/g)].map((match) => match[0]);
  const second = (markup: string) => /data-nav-status="true"[^>]*>([^<]*)</.exec(markup)?.[1] ?? null;

  it("is a plain row while nothing is live", () => {
    const markup = rows({ open: true });
    expect(row(markup)).toMatch(/^<button /);
    expect(second(markup)).toBeNull();
    for (const hook of ["data-nav-autopilot-live", "data-nav-list-toggle", "data-nav-list="]) expect(markup).not.toContain(hook);
    expect(row(markup)).toContain('aria-label="Autopilot"');
  });

  it("is the run itself while exactly one is live: a real link that says what it is doing, with no list to open", () => {
    for (const open of [false, true]) {
      const markup = rows({ live: [run("a", { ticket: "APP-9" })], open });
      expect(row(markup)).toMatch(/^<a href="\/\?view=autopilot&amp;run=a"/);
      expect(row(markup)).toMatch(/aria-label="Autopilot, 1 live\. [^"]*APP-9[^"]*Run a"/);
      expect(second(markup)).toMatch(/APP-9.*Run a/);
      expect(toggle(markup)).toBe("");
      expect(lines(markup)).toEqual([]);
    }
  });

  it("leads to the page while several agents work the one scope, which lists them", () => {
    const markup = rows({ live: team(3), open: true });
    expect(row(markup)).toMatch(/^<button /);
    expect(markup).toContain("1 live");
    expect(second(markup)).toMatch(/^3 at work .*Spring release$/);
    expect(toggle(markup)).toBe("");
  });

  it("says its state on a second line while its list is closed, and in the lines alone while it is open", () => {
    const live = [run("a", { ticket: "APP-9" }), run("b", { state: "paused" })];
    const closed = rows({ live });
    expect(second(closed)).toContain("1 paused, 1 working");
    expect(row(closed)).toContain("h-11");
    expect(row(closed)).toContain("pointer-coarse:h-13");
    expect(toggle(closed)).toContain('aria-expanded="false"');
    expect(toggle(closed)).toContain('title="Show live runs"');
    expect(lines(closed)).toEqual([]);
    const open = rows({ live, open: true });
    expect(second(open)).toBeNull();
    expect(row(open)).toContain('aria-label="Autopilot, 2 live"');
    expect(row(open)).toContain("h-7");
    expect(toggle(open)).toContain('aria-expanded="true"');
    expect(toggle(open)).toContain('title="Hide live runs"');
    // The chevron is always drawn, names the list and its count, and points at it.
    expect(toggle(open)).toContain('aria-label="Live runs, 2"');
    expect(toggle(open)).not.toContain("opacity-0");
    expect(open).toContain(`id="${/aria-controls="([^"]+)"/.exec(toggle(open))![1]}"`);
    // Either way the page is one press away: the row is not the run.
    for (const markup of [closed, open]) expect(row(markup)).toMatch(/^<button /);
  });

  it("draws at most five lines: up to five scopes all of them, from six four and the count of the rest", () => {
    const drawn = (n: number) => {
      const markup = rows({ live: several(n), open: true });
      return { lines: lines(markup).length, more: /data-nav-list-more="[^"]*"[^>]*>[\s\S]*?>(\d+ more)</.exec(markup)?.[1] ?? null };
    };
    expect(drawn(2)).toEqual({ lines: 2, more: null });
    expect(drawn(5)).toEqual({ lines: 5, more: null });
    expect(drawn(6)).toEqual({ lines: 4, more: "2 more" });
    expect(drawn(12)).toEqual({ lines: 4, more: "8 more" });
  });

  it("lists one line per scope, what needs a person first: its dot, its title and a word, linked to its run", () => {
    const markup = rows({ live: [run("a", { ticket: "APP-9" }), run("b", { state: "paused" })], open: true });
    const [first, last] = lines(markup);
    expect(first).toContain('data-nav-run="b"');
    expect(last).toContain('href="/?view=autopilot&amp;run=a"');
    expect(markup).toMatch(/data-nav-run="b"[\s\S]*?>Run b<\/span>[\s\S]*?>Paused<\/span>[\s\S]*?data-nav-run="a"[\s\S]*?>Run a<\/span>[\s\S]*?>APP-9<\/span>/);
    // The dot is the state's tone, and only a working run's breathes.
    expect(tag(markup.slice(markup.indexOf('data-nav-run="a"')), "data-run-dot")).toMatch(/motion-safe:animate-[^"]*" style="background-color:var\(--plain-ok-fg\)"/);
    const paused = tag(markup.slice(markup.indexOf('data-nav-run="b"')), "data-run-dot");
    expect(paused).toContain("var(--plain-tight-fg)");
    expect(paused).not.toContain("animate");
    // Every run paused or waiting: the mark's dot is tight.
    expect(rows({ live: [run("b", { state: "paused" })] })).toMatch(/data-nav-autopilot-live="true"[^>]*><span[^>]*data-run-dot="tight"/);
  });

  it("gives a scope several agents work one line, which counts them and leads to the page", () => {
    const markup = rows({ live: [...team(3), run("z")], open: true });
    expect(lines(markup)).toHaveLength(2);
    const shared = lines(markup).find((line) => line.includes("Spring release"))!;
    expect(shared).toContain('href="/?view=autopilot"');
    expect(shared).not.toContain("data-nav-run=");
    expect(markup).toMatch(/>Spring release<\/span>[\s\S]*?>3 at work<\/span>/);
  });

  it("keep every state dot in its own colour under forced colours", () => {
    const markup = rows({ live: [run("a"), run("b", { state: "paused" })], open: true });
    const dots = [...markup.matchAll(/<span[^>]*data-run-dot="[^"]*"[^>]*>/g)].map((match) => match[0]);
    // Two run lines and the "n live" mark.
    expect(dots).toHaveLength(3);
    for (const dot of dots) expect(dot).toContain("forced-color-adjust-none");
  });

  it("names a line for its scope and what it is doing, led by its workspace on All workspaces only", () => {
    const live = [run("a", { ticket: "EXE-1", workspace: "exercises-api" }), run("b")];
    const line = (showWorkspace: boolean) => tag(rows({ live, open: true, showWorkspace }), 'data-nav-run="a"');
    expect(line(true)).toMatch(/aria-label="exercises-api, Run a, [^"]*EXE-1/);
    expect(line(true)).toMatch(/title="exercises-api · Run a · [^"]*EXE-1/);
    expect(line(false)).toMatch(/aria-label="Run a, [^"]*EXE-1/);
    // The one run whose line is the row says where it is too.
    expect(row(rows({ live: live.slice(0, 1), showWorkspace: true }))).toMatch(/title="exercises-api · /);
  });

  it("is the page on the run list and on a run not listed under it, and on no other view", () => {
    const current = (view: ViewName, at: string | null) => /data-nav-item="view:autopilot" aria-current="page"/.test(rows({ view, run: at, live: several(2) }));
    expect(current("autopilot", null)).toBe(true);
    expect(current("autopilot", "ended")).toBe(true);
    expect(current("queue", null)).toBe(false);
    expect(current("attention", null)).toBe(false);
  });

  describe("while a live run is open", () => {
    const at = (over: Parameters<typeof rows>[0]) => rows({ view: "autopilot", run: "b", live: several(12), ...over });

    it("fills its line while that is in view, the row keeping only its tone", () => {
      const open = at({ open: true });
      expect(tag(open, 'data-nav-run="b"')).toContain('aria-current="true"');
      expect(open.match(/aria-current="true"/g)).toHaveLength(1);
      expect(row(open)).toContain('aria-current="page"');
      expect(row(open)).toContain('data-child-current=""');
      expect(tag(open, "data-nav-list-more")).not.toContain("aria-label");
    });

    it("fills the row while the list is closed", () => {
      const closed = at({});
      expect(row(closed)).toContain('aria-current="page"');
      expect(closed).not.toContain('data-child-current=""');
    });

    it('fills the row while the line is behind "more", which says so', () => {
      const behind = at({ open: true, run: "k" });
      expect(row(behind)).toContain('aria-current="page"');
      expect(behind).not.toContain('data-child-current=""');
      expect(behind).not.toContain('aria-current="true"');
      const more = tag(behind, "data-nav-list-more");
      expect(more).toContain('aria-label="8 more, with the run that is open"');
      expect(more).toMatch(/class="[^"]*font-medium[^"]*text-foreground/);
    });

    it("fills no line on another view, on the run list or on an ended run", () => {
      for (const over of [{ view: "attention" as const }, { run: null }, { run: "ended" }]) {
        const markup = at({ open: true, ...over });
        expect(markup).not.toContain('data-child-current=""');
        expect(markup).not.toContain('aria-current="true"');
      }
    });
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
    expect(listed(markup)).toEqual(["graph", "pages", "autopilot", "queue", "flows"]);
    expect(markup).not.toContain("<h3");
    expect(markup).toMatch(/data-more-view="queue" aria-current="page"/);
    expect(markup.match(/ aria-current="/g)).toHaveLength(1);
  });

  it("leads with the features in progress under their own label while Features is a tab, at most three", () => {
    const markup = sheet({ unified: { allWorkspaces: false }, features });
    expect(markup).toContain(">Features in progress</h3>");
    expect(listed(markup)).toEqual(["one", "two", "three", "pages", "autopilot", "queue", "flows"]);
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
    const workers = team(3);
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
