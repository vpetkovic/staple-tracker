import { describe, expect, it } from "vitest";
import { autopilotHint, autopilotStatus, liveScopes, queueHint, queueStatus, scopeTone, type LiveScope } from "./nav-status";
import { liveScopeWords } from "@/components/nav/top-nav-model";
import type { MilestoneRunGroup, RunEntry, RunScope, WorkspaceQueueSummary } from "./types";

type Doing = "working" | "checking" | "waiting" | "paused" | "stopping";
interface Agent {
  doing?: Doing;
  ticket?: string;
  scope?: RunScope;
  workspace?: string;
  title?: string;
  /** Hours into the day: a later start is newer. */
  at?: number;
  waitsOn?: string[];
  /** The page does not hold the ticket: its title is not known. */
  unknown?: boolean;
}

const epic = (ref: string): RunScope => ({ kind: "issue", issueId: `i-${ref}`, identifier: ref });

/** A live run as `/api/runs` answers it, with only what the words read. */
function run(id: string, { doing = "working", ticket, scope = epic(id), workspace = "acme", title = `Epic ${id}`, at = 1, waitsOn = [], unknown = false }: Agent = {}): RunEntry {
  const decision =
    doing === "stopping"
      ? { stop: true, reason: "budget", state: "stopped", detail: {}, message: "" }
      : doing === "waiting"
        ? { stop: false, wait: { reason: "waiting_on_others", detail: { rows: waitsOn.map((identifier) => ({ identifier })) }, message: "" } }
        : doing === "checking"
          ? { stop: false, goalCheck: { counts: {}, message: "" } }
          : { stop: false };
  return {
    workspace,
    title,
    issues: ticket && !unknown ? [{ issueId: `t-${ticket}`, identifier: ticket, title: `Do ${ticket}` }] : [],
    run: {
      id,
      state: doing === "paused" ? "paused" : "active",
      scope,
      startedAt: `2026-12-27T${String(at).padStart(2, "0")}:00:00.000Z`,
      tickets: ticket ? [{ issueId: `t-${ticket}`, identifier: ticket, outcome: null }] : [],
    },
    decision,
  } as unknown as RunEntry;
}

/** A milestone shared across two workspaces: `tickets` is what each of its runs holds, null between tickets. */
function shared(tickets: (string | null)[], over: { state?: "active" | "paused"; atWork?: number; at?: number } = {}): MilestoneRunGroup {
  return {
    groupKey: "repo:m-1",
    milestone: { title: "Spring release", identifier: "APP-90" },
    workspaces: [{ slug: "acme" }, { slug: "globex" }],
    state: over.state ?? "active",
    startedAt: `2026-12-27T${String(over.at ?? 1).padStart(2, "0")}:00:00.000Z`,
    tiles: { atWork: over.atWork ?? 0 },
    runs: tickets.map((ticket, i) => ({ runId: `g${i}`, currentTicket: ticket && { identifier: ticket, title: `Do ${ticket}` } })),
  } as unknown as MilestoneRunGroup;
}

const only = (...live: RunEntry[]): LiveScope => {
  const scopes = liveScopes(live, []);
  expect(scopes).toHaveLength(1);
  return scopes[0]!;
};

describe("one agent on a scope", () => {
  it("is named by its ticket, and opens its run", () => {
    expect(only(run("a", { ticket: "APP-12", title: "Checkout" }))).toEqual({
      key: "acme/i-a",
      title: "Checkout",
      workspaces: ["acme"],
      agents: 1,
      state: "working",
      sentence: "Working on APP-12 · Do APP-12",
      aside: "APP-12",
      target: "a",
      startedAt: "2026-12-27T01:00:00.000Z",
    });
    // A ticket the page does not hold has no title to say.
    expect(only(run("a", { ticket: "APP-12", unknown: true })).sentence).toBe("Working on APP-12");
  });

  it("is at work between tickets and while it checks its goal", () => {
    expect(only(run("a"))).toMatchObject({ state: "working", aside: "Working", sentence: "Working" });
    expect(only(run("a", { doing: "checking" }))).toMatchObject({ state: "working", aside: "Working", sentence: "Checking its goal" });
  });

  it("says what it waits on in full, and one word where the line is narrow", () => {
    const waiting = only(run("a", { doing: "waiting", waitsOn: ["APP-3", "APP-4", "APP-7"] }));
    expect(waiting).toMatchObject({ state: "waiting", aside: "Waiting", sentence: "Waiting on APP-3, APP-4 and APP-7" });
  });

  it("says it is paused, or what it stops after", () => {
    expect(only(run("a", { doing: "paused", ticket: "APP-12" }))).toMatchObject({ state: "paused", aside: "Paused", sentence: "Paused" });
    expect(only(run("a", { doing: "stopping", ticket: "APP-12" }))).toMatchObject({ state: "stopping", aside: "Stopping", sentence: "Stopping after APP-12" });
    expect(only(run("a", { doing: "stopping" })).sentence).toBe("Stopping");
  });
});

describe("several agents on a scope", () => {
  const scope = epic("APP-1");

  it("are one scope, counted by the ones at work, and open the page that lists them", () => {
    const three = only(run("a", { scope, ticket: "APP-2", at: 3 }), run("b", { scope, ticket: "APP-3", at: 2 }), run("c", { scope, ticket: "APP-4", at: 5 }));
    expect(three).toMatchObject({ agents: 3, state: "working", aside: "3 at work", sentence: "3 at work · APP-2, APP-3 and APP-4", target: null });
    // The scope is as old as its first agent.
    expect(three.startedAt).toBe("2026-12-27T02:00:00.000Z");
  });

  it("work when any of them does; otherwise they wait, then are paused, then stop", () => {
    const states = (...doing: Doing[]) => only(...doing.map((each, i) => run(`r${i}`, { scope, doing: each, ticket: `APP-${i + 2}`, waitsOn: ["APP-9"] })));
    expect(states("waiting", "working", "paused")).toMatchObject({ state: "working", agents: 3, aside: "1 at work", sentence: "1 at work · APP-3" });
    expect(states("paused", "stopping", "checking").state).toBe("working");
    expect(states("paused", "waiting", "stopping")).toMatchObject({ state: "waiting", aside: "Waiting", sentence: "Waiting on APP-9" });
    expect(states("stopping", "paused")).toMatchObject({ state: "paused", aside: "Paused", sentence: "Paused" });
    expect(states("stopping", "stopping")).toMatchObject({ state: "stopping", aside: "Stopping", sentence: "Stopping after APP-2 and APP-3" });
  });

  it("on one workspace's queue are one scope, named for the queue; each workspace's queue is its own", () => {
    const queue = (id: string, over: Agent = {}) => run(id, { scope: { kind: "queue" }, title: `Queue: work of ${id}`, ticket: `APP-${id}`, ...over });
    expect(only(queue("1"))).toMatchObject({ title: "Queue", sentence: "Working on APP-1 · Do APP-1", target: "1" });
    expect(only(queue("1"), queue("2"))).toMatchObject({ title: "Queue", agents: 2, aside: "2 at work", target: null });
    expect(liveScopes([queue("1"), queue("2", { workspace: "globex" })], [])).toHaveLength(2);
    expect(liveScopes([queue("1"), queue("2", { scope: { kind: "follow_ups" } })], [])).toHaveLength(2);
  });

  it("names a queue with its workspace on All workspaces", () => {
    const live = [run("1", { scope: { kind: "queue" }, at: 3 }), run("2", { scope: { kind: "queue" }, workspace: "globex", at: 2 }), run("3", { scope: { kind: "follow_ups" }, at: 1 }), run("4", { title: "Checkout", at: 0 })];
    expect(liveScopes(live, [], { allWorkspaces: true }).map((scope) => scope.title)).toEqual(["acme queue", "globex queue", "acme follow-ups", "Checkout"]);
    // The title says the workspace, so what is written beside it does not say it again.
    expect(liveScopes(live, [], { allWorkspaces: true }).map((scope) => liveScopeWords(scope, true).join(" · "))).toEqual([
      "acme queue · Working",
      "globex queue · Working",
      "acme follow-ups · Working",
      "acme · Checkout · Working",
    ]);
    expect(liveScopes(live.filter((entry) => entry.workspace === "acme"), []).map((scope) => scope.title)).toEqual(["Queue", "Follow-ups", "Checkout"]);
  });
});

describe("a milestone shared across workspaces", () => {
  it("does what its runs do while the page holds every one of them", () => {
    const at = (...agents: Agent[]) => liveScopes(agents.map((agent, i) => run(`g${i}`, { ...agent, workspace: i ? "globex" : "acme" })), [shared(agents.map((agent) => agent.ticket ?? null), { atWork: 5 })]);
    // The one run on it waits: amber, and what it waits on, though the milestone reports active.
    const stuck = at({ doing: "waiting", waitsOn: ["GLX-8"] });
    expect(stuck).toHaveLength(1);
    expect(stuck[0]).toMatchObject({ title: "Spring release", agents: 1, state: "waiting", aside: "Waiting", sentence: "Waiting on GLX-8", target: "group:repo:m-1" });
    expect(autopilotStatus(stuck)).toMatchObject({ tone: "tight", line: "Waiting on GLX-8 · Spring release" });
    expect(at({ doing: "waiting", waitsOn: ["GLX-8"] }, { doing: "paused" })[0]).toMatchObject({ state: "waiting", agents: 2 });
    expect(at({ doing: "paused" }, { doing: "stopping", ticket: "GLX-5" })[0]).toMatchObject({ state: "paused", sentence: "Paused" });
    expect(at({ doing: "stopping", ticket: "APP-2" }, { doing: "stopping" })[0]).toMatchObject({ state: "stopping", sentence: "Stopping after APP-2" });
    // Its agents are the ones counted, not whoever else holds a ticket of the milestone.
    expect(at({ doing: "waiting" }, { ticket: "GLX-5" })[0]).toMatchObject({ state: "working", aside: "1 at work", sentence: "1 at work · GLX-5" });
  });

  it("says what the milestone reports, worked or paused, while some of its runs are not on the page", () => {
    expect(liveScopes([], [shared(["APP-2", "GLX-5", null], { atWork: 2 })])).toEqual([{
      key: "group/repo:m-1",
      title: "Spring release",
      workspaces: ["acme", "globex"],
      agents: 3,
      state: "working",
      sentence: "2 at work · APP-2 and GLX-5",
      aside: "2 at work",
      target: "group:repo:m-1",
      startedAt: "2026-12-27T01:00:00.000Z",
    }]);
    expect(liveScopes([], [shared(["APP-2", null], { state: "paused" })])[0]).toMatchObject({ state: "paused", aside: "Paused", sentence: "Paused" });
    // One of its two is, and waits: the other may be at work, so it is not said to wait. It is not listed again.
    const partly = liveScopes([run("g0", { doing: "waiting" })], [shared(["APP-2", null])]);
    expect(partly).toHaveLength(1);
    expect(partly[0]!.state).toBe("working");
  });

  it("has no number to say between tickets, and with one agent is named by its ticket", () => {
    expect(liveScopes([], [shared([null, null])])[0]).toMatchObject({ aside: "Working", sentence: "Working" });
    expect(liveScopes([], [shared(["APP-2"], { atWork: 1 })])[0]).toMatchObject({ agents: 1, aside: "APP-2", sentence: "Working on APP-2 · Do APP-2" });
  });
});

describe("the order", () => {
  it("is what needs a person first, newest first inside a state, a shared milestone among them", () => {
    const live = [
      run("w1", { at: 1 }), run("w9", { at: 9 }), run("s", { doing: "stopping", at: 20 }),
      run("p", { doing: "paused", at: 2 }), run("wait1", { doing: "waiting", at: 1 }), run("wait3", { doing: "waiting", at: 3 }),
    ];
    expect(liveScopes(live, [shared(["APP-2", null], { at: 5 })]).map((scope) => scope.target)).toEqual(["wait3", "wait1", "p", "w9", "group:repo:m-1", "w1", "s"]);
  });
});

describe("Autopilot's row", () => {
  const status = (...live: RunEntry[]) => autopilotStatus(liveScopes(live, []));

  it("says nothing while nothing is live", () => {
    expect(status()).toEqual({ count: 0, countText: null, tone: null, line: null, soleRun: null });
    expect(autopilotHint(status())).toBeNull();
  });

  it("says what the only scope does, and opens its run when one agent works it", () => {
    const one = status(run("a", { ticket: "APP-12", title: "Checkout" }));
    expect(one).toEqual({ count: 1, countText: "1 live", tone: "ok", line: "Working on APP-12 · Do APP-12 · Checkout", soleRun: "a" });
    expect(autopilotHint(one)).toBe("1 live · Working on APP-12 · Do APP-12 · Checkout");
    const scope = epic("APP-1");
    expect(status(run("a", { scope, title: "Checkout" }), run("b", { scope, title: "Checkout" }))).toMatchObject({ count: 1, line: "2 at work · Checkout", soleRun: null });
    expect(autopilotStatus(liveScopes([], [shared(["APP-2", "GLX-5"])])).soleRun).toBeNull();
  });

  it("counts every state there is, then says the first that waits, else the first that is paused", () => {
    const many = status(
      run("s", { doing: "stopping" }), run("w1"), run("w2"), run("p", { doing: "paused" }),
      run("wait", { doing: "waiting", waitsOn: ["APP-3"] }),
    );
    expect(many).toMatchObject({ count: 5, countText: "5 live", line: "1 waiting, 1 paused, 2 working, 1 stopping · Waiting on APP-3", soleRun: null });
    // With none waiting, the paused one by name: the count has said that it is paused.
    expect(status(run("p", { doing: "paused", title: "Checkout: faster first load" }), run("w")).line).toBe("1 paused, 1 working · Checkout: faster first load");
    expect(status(run("s", { doing: "stopping" }), run("w")).line).toBe("1 working, 1 stopping");
  });

  it("is green while any scope works or stops, amber while every one is held", () => {
    expect(status(run("p", { doing: "paused" }), run("w")).tone).toBe("ok");
    expect(status(run("s", { doing: "stopping" }), run("p", { doing: "paused" })).tone).toBe("ok");
    expect(status(run("p", { doing: "paused" }), run("wait", { doing: "waiting" })).tone).toBe("tight");
    expect((["working", "stopping", "waiting", "paused"] as const).map(scopeTone)).toEqual(["ok", "ok", "tight", "tight"]);
  });
});

describe("Queue's row", () => {
  const plan = (slug: string, over: Partial<WorkspaceQueueSummary> = {}): WorkspaceQueueSummary => ({ slug, prefix: "APP", planned: 0, ready: 0, active: 0, waiting: 0, next: null, ...over });
  const pick = (over: Partial<NonNullable<WorkspaceQueueSummary["next"]>> = {}) => ({ ref: "APP-12", title: "Draw the form", fromPlan: true, position: 1, ahead: 0, ...over });
  const read = (workspaces: WorkspaceQueueSummary[], ...failed: string[]) => ({ workspaces, failed: failed.map((workspace) => ({ workspace, message: "database is locked" })) });

  it("says how much of the plan is ready", () => {
    expect(queueStatus(read([plan("acme", { planned: 12, ready: 8, active: 1, waiting: 2 })]), "acme")).toEqual({ mark: "8 ready", warn: false, next: null });
  });

  it("says none is ready while the plan holds open work, amber", () => {
    for (const over of [{ planned: 3, waiting: 3 }, { planned: 1, active: 1 }]) expect(queueStatus(read([plan("acme", over)]), "acme")).toMatchObject({ mark: "none ready", warn: true });
  });

  it("says nothing without a plan, with a finished one, or with none answered", () => {
    expect(queueStatus(read([plan("acme", { next: pick({ fromPlan: false, position: null }) })]), "acme")).toMatchObject({ mark: null, warn: false });
    expect(queueStatus(read([plan("acme", { planned: 4 })]), "acme")).toMatchObject({ mark: null, warn: false });
    expect(queueStatus(read([]), "acme")).toEqual({ mark: null, warn: false, next: null });
    expect(queueStatus(read([plan("globex", { ready: 3 })]), "acme").mark).toBeNull();
  });

  it("names the next pick, where it stands, and when it is not in the plan", () => {
    const next = (over = {}) => queueStatus(read([plan("acme", { next: pick(over) })]), "acme").next;
    expect(next()).toEqual({ ref: "APP-12", title: "Draw the form", lead: "Next", why: "First in the order" });
    expect(next({ position: 5, ahead: 2 })).toMatchObject({ lead: "Next", why: "#5 in the order" });
    // Four finished rows stand above it: nothing left to do is ahead.
    expect(next({ position: 5 })).toMatchObject({ why: "First in the order" });
    expect(next({ fromPlan: false, position: null })).toMatchObject({ lead: "Next, not in the plan", why: "Agents take open work when the plan has nothing ready" });
  });

  it("adds every plan up on All workspaces, and names no next pick there", () => {
    const all = (...plans: WorkspaceQueueSummary[]) => queueStatus(read(plans), null);
    expect(all(plan("acme", { ready: 8, next: pick() }), plan("globex", { ready: 17 }), plan("initech", { waiting: 2 }), plan("hooli"))).toEqual({ mark: "25 ready", warn: false, next: null });
    expect(all(plan("acme", { waiting: 2 }), plan("hooli"))).toMatchObject({ mark: "none ready", warn: true });
    expect(all(plan("hooli", { next: pick({ fromPlan: false }) }), plan("acme", { planned: 2 }))).toEqual({ mark: null, warn: false, next: null });
  });

  it("has no total while a workspace's read failed, and the others' own marks stay", () => {
    const rest = [plan("acme", { waiting: 2 }), plan("globex", { ready: 3 })];
    // Neither a low sum nor an untrue "none ready".
    expect(queueStatus(read(rest, "api"), null)).toEqual({ mark: null, warn: false, next: null });
    expect(queueStatus(read(rest.slice(0, 1), "api"), null)).toEqual({ mark: null, warn: false, next: null });
    expect(queueStatus(read(rest, "api"), "globex").mark).toBe("3 ready");
    expect(queueStatus(read(rest, "api"), "api").mark).toBeNull();
  });

  it("puts the parts there are in one string", () => {
    const at = (over: Partial<WorkspaceQueueSummary>) => queueHint(queueStatus(read([plan("acme", over)]), "acme"));
    expect(at({ ready: 8, next: pick() })).toBe("8 ready · next: APP-12 Draw the form");
    expect(at({ waiting: 1 })).toBe("none ready");
    expect(at({ next: pick({ fromPlan: false }) })).toBe("next, not in the plan: APP-12 Draw the form");
    expect(at({})).toBeNull();
  });
});
