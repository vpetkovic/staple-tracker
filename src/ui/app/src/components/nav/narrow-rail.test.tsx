/**
 * The narrow rail, rendered to a string: icons only, each a named button, the Inbox count and
 * the live dot on the icons, no sub-rows.
 *
 * This browser has seen one Inbox row ("seen/1"): the seen-list is read once per module from
 * localStorage, so it is stubbed before anything renders, and the Inbox badge can be drawn
 * both quiet (every waiting row seen) and fresh (one new row) from the real store.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("localStorage", {
  getItem: (key: string) => (key === "staple:inbox-seen:v1" ? JSON.stringify({ started: true, seen: ["seen/1"] }) : null),
  setItem: () => {},
  removeItem: () => {},
});

const { buildFilterContext } = await import("@/lib/filter-dimensions");
const { emptyFilters } = await import("@/lib/filters");
const { AttentionContext } = await import("@/lib/attention");
const { buildRunsState, RunsContext } = await import("@/lib/runs");
const { SessionContext } = await import("@/lib/session");
const { DEFAULT_SORT } = await import("@/lib/sort-modes");
const { QueueStatusContext } = await import("@/lib/queue-status");
const { NO_QUEUE_STATUS } = await import("@/lib/nav-status");
const { NavRail } = await import("./NavRail");
import type { QueueStatus } from "@/lib/nav-status";
import type { StapleSession, ViewName } from "@/lib/session";
import type { AttentionRow, MilestoneRunGroup, ProjectRow, RunEntry } from "@/lib/types";

const noop = () => {};

function session(over: Partial<StapleSession> = {}): StapleSession {
  return {
    planningEnabled: true,
    mode: "hub",
    workspaces: [{ slug: "staple", prefix: "STA" }],
    view: "tree",
    setView: noop,
    milestoneFocus: null,
    focusMilestone: noop,
    run: null,
    openRun: noop,
    projects: { data: [], error: undefined, loading: false, reload: noop },
    focusProject: noop,
    showAllTasks: noop,
    ws: "",
    setWs: noop,
    issues: { data: [], error: undefined, loading: false, reload: noop },
    filters: emptyFilters(),
    setFilters: noop,
    filterContext: buildFilterContext([]),
    assignee: "",
    setAssignee: noop,
    groupBy: "none",
    setGroupBy: noop,
    sort: DEFAULT_SORT,
    setSort: noop,
    visibleOrder: [],
    publishVisibleOrder: noop,
    selection: null,
    open: noop,
    pin: noop,
    close: noop,
    version: 1,
    refresh: noop,
    ...over,
  } as StapleSession;
}

function liveRun(id: string, state: "active" | "paused" = "active"): RunEntry {
  return {
    workspace: "staple",
    title: `Run ${id}`,
    issues: [],
    run: { id, actor: "opus", state, scope: { kind: "issue", issueId: `epic-${id}`, identifier: null }, startedAt: "2026-11-26T12:00:00.000Z", tickets: [], counts: { tickets: 0, taken: 0, done: 0, failed: 0, open: 0 }, stop: null },
    decision: { stop: false },
  } as unknown as RunEntry;
}

/** The Inbox read: `keys` waiting in "staple", `others` in "pinecone". */
function inbox(keys: readonly string[], others: readonly string[] = []) {
  const inWorkspace = (workspace: string) => (key: string) => ({ key, workspace }) as unknown as AttentionRow;
  const rows = [...keys.map(inWorkspace("staple")), ...others.map(inWorkspace("pinecone"))];
  return { data: { rows, workspaces: ["staple", "pinecone"], failed: [], now: "2026-11-26T12:00:00.000Z" }, error: undefined, loading: false, reload: noop };
}

function narrow(over: Partial<StapleSession> = {}, keys: readonly string[] = [], runs: RunEntry[] = [], others: readonly string[] = [], queue: QueueStatus = NO_QUEUE_STATUS, groups: readonly MilestoneRunGroup[] = []) {
  return renderToStaticMarkup(
    <SessionContext.Provider value={session(over)}>
      <AttentionContext value={inbox(keys, others)}>
        <RunsContext value={buildRunsState(runs, undefined, null, undefined, groups)}>
          <QueueStatusContext value={queue}>
            <NavRail mode="narrow" />
          </QueueStatusContext>
        </RunsContext>
      </AttentionContext>
    </SessionContext.Provider>,
  );
}

/** The opening tag of the first element carrying `hook`. */
const tag = (markup: string, hook: string) => new RegExp(`<[a-z]+[^>]*${hook}[^>]*>`).exec(markup)?.[0] ?? "";
const button = (markup: string, item: string) => tag(markup, `data-nav-item="view:${item}"`);

describe("the narrow rail", () => {
  it("draws every row as a named 36px icon button, in the full rail's order, with no words beside them", () => {
    const markup = narrow();
    const order = [...markup.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((match) => match[1]);
    expect(order).toEqual([
      "Workspace: All workspaces. Switch workspace",
      "Inbox",
      "Tasks",
      "Plan",
      "Milestones",
      "Graph",
      "Autopilot",
      "Queue",
      "Flows",
      "Workspaces",
      "Usage",
      "Integrations",
      "Analytics",
      "Settings",
      "Dark mode",
    ]);
    // 12px between what a person does and what agents do.
    expect(tag(markup, 'data-nav-group="agents"')).toContain("mt-3");
    expect(button(markup, "tree")).toContain("size-9");
    expect(markup).not.toContain(">Tasks</span>");
  });

  it("marks the page with aria-current and fills it, one row only", () => {
    for (const view of ["tree", "graph", "budget", "autopilot"] as ViewName[]) {
      const markup = narrow({ view });
      expect(markup.match(/aria-current="page"/g)).toHaveLength(1);
      expect(button(markup, view)).toContain('aria-current="page"');
    }
  });

  it("badges the Inbox with what waits, quiet while it has all been seen, 99+ past 99", () => {
    expect(narrow()).not.toContain("data-nav-inbox-count");
    const seen = narrow({}, ["seen/1"]);
    const badge = tag(seen, "data-nav-inbox-count");
    expect(seen).toMatch(/data-nav-inbox-count="true"[^>]*>1</);
    expect(badge).toContain("from-surface-selected");
    expect(badge).not.toContain("--badge-fresh");
    expect(button(seen, "attention")).toContain('aria-label="Inbox, 1 waiting"');
    const many = narrow({}, Array.from({ length: 120 }, (_, i) => (i === 0 ? "seen/1" : `seen/1-${i}`)));
    expect(many).toMatch(/data-nav-inbox-count="true"[^>]*>99\+</);
  });

  it("puts the badge in the accent while something waiting is new to this browser, and says so", () => {
    const fresh = narrow({}, ["seen/1", "new/1"]);
    expect(tag(fresh, "data-nav-inbox-count")).toContain("bg-[var(--badge-fresh)]");
    expect(button(fresh, "attention")).toContain('aria-label="Inbox, 2 waiting, 1 new"');
  });

  it("counts the chosen workspace's Inbox alone, and every workspace's on All workspaces", () => {
    const others = Array.from({ length: 120 }, (_, i) => `other/${i}`);
    const chosen = narrow({ ws: "staple" }, ["seen/1", "new/1"], [], others);
    expect(chosen).toMatch(/data-nav-inbox-count="true"[^>]*>2</);
    expect(button(chosen, "attention")).toContain('aria-label="Inbox, 2 waiting, 1 new"');
    const every = narrow({ ws: "" }, ["seen/1", "new/1"], [], others);
    expect(every).toMatch(/data-nav-inbox-count="true"[^>]*>99\+</);
    expect(button(every, "attention")).toContain('aria-label="Inbox, 122 waiting, 121 new"');
  });

  it("wears no badge when nothing waits in the chosen workspace, whatever waits in another", () => {
    const markup = narrow({ ws: "staple" }, [], [], ["other/1", "other/2"]);
    expect(markup).not.toContain("data-nav-inbox-count");
    expect(button(markup, "attention")).toContain('aria-label="Inbox"');
  });

  it("stays quiet when only another workspace has something new", () => {
    const markup = narrow({ ws: "staple" }, ["seen/1"], [], ["other/1"]);
    expect(tag(markup, "data-nav-inbox-count")).not.toContain("--badge-fresh");
    expect(button(markup, "attention")).toContain('aria-label="Inbox, 1 waiting"');
  });

  it("dots Autopilot only while a run is live, in the runs' tone, and lists no runs under it", () => {
    // Nothing live: no dot at all on the icon, not merely no hook.
    const idle = /<button[^>]*data-nav-item="view:autopilot"[\s\S]*?<\/button>/.exec(narrow())?.[0] ?? "";
    expect(idle).not.toContain("data-nav-autopilot-live");
    expect(idle).not.toContain("rounded-full");
    const working = narrow({}, [], [liveRun("a"), liveRun("b", "paused")]);
    expect(tag(working, "data-nav-autopilot-live")).toContain("var(--plain-ok-fg)");
    expect(button(working, "autopilot")).toContain('aria-label="Autopilot, 2 live · 1 paused, 1 working · Run b"');
    expect(tag(narrow({}, [], [liveRun("b", "paused")]), "data-nav-autopilot-live")).toContain("var(--plain-tight-fg)");
    expect(working).not.toContain("data-nav-run=");
  });

  it("says Queue's count and next pick in its name, and draws no mark on the icon", () => {
    const row = (queue: QueueStatus) => /<button[^>]*data-nav-item="view:queue"[\s\S]*?<\/button>/.exec(narrow({}, [], [], [], queue))![0];
    const ready = row({ mark: "8 ready", warn: false, next: { ref: "APP-12", title: "Draw the form", lead: "Next", why: "First in the order" } });
    expect(ready).toContain('aria-label="Queue, 8 ready · next: APP-12 Draw the form"');
    expect(ready).not.toContain("data-nav-mark");
    expect(row(NO_QUEUE_STATUS)).toContain('aria-label="Queue"');
  });

  it("counts what agents work, not the agents: three on one epic are 1 live", () => {
    const three = ["a", "b", "c"].map((id) => liveRun(id));
    for (const entry of three) entry.run.scope = { kind: "issue", issueId: "epic", identifier: "APP-7" };
    expect(button(narrow({}, [], three), "autopilot")).toMatch(/aria-label="Autopilot, 1 live/);
    // Nor the runs of a milestone shared across workspaces.
    const apart = ["x", "y"].map((id) => liveRun(id));
    const shared = { groupKey: "repo:m-1", state: "active", startedAt: "2026-11-26T12:00:00.000Z", milestone: { title: "Spring release" }, workspaces: [], tiles: { atWork: 2 }, runs: apart.map((entry) => ({ runId: entry.run.id, currentTicket: null })) } as unknown as MilestoneRunGroup;
    expect(button(narrow({}, [], apart, [], NO_QUEUE_STATUS, [shared]), "autopilot")).toMatch(/aria-label="Autopilot, 1 live · 2 at work · Spring release"/);
  });

  it("names a queue with its workspace on All workspaces, and plainly in one", () => {
    const queue = liveRun("q");
    queue.run.scope = { kind: "queue" };
    expect(button(narrow({ ws: "" }, [], [queue]), "autopilot")).toContain("Working · staple queue");
    expect(button(narrow({ ws: "staple" }, [], [queue]), "autopilot")).toContain("Working · Queue");
  });

  it("draws no sub-rows and no row actions: no projects, no New project", () => {
    const rows: ProjectRow[] = [{ workspace: "staple", project: { id: "p-1", slug: "docs", name: "Docs" } as ProjectRow["project"] }];
    const markup = narrow({ projects: { data: rows, error: undefined, loading: false, reload: noop } });
    expect(markup).not.toContain("data-nav-projects");
    expect(markup).not.toContain("data-nav-action");
  });

  it("keeps each button 36px under a finger, its 44px an invisible hit area, never a bigger box", () => {
    const tasks = button(narrow(), "tree");
    expect(tasks).not.toContain("pointer-coarse:size-11");
    expect(tasks).toContain("pointer-coarse:min-h-0");
    expect(tasks).toContain("pointer-coarse:before:-inset-1");
  });
});
