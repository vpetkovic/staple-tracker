import { describe, expect, it, vi } from "vitest";
import { registerViewGate } from "@/lib/labs";
import type { ViewName } from "@/lib/session";
import type { RunEntry, RunTicket } from "@/lib/types";
import {
  autopilotLiveText,
  autopilotTabLabel,
  currentRunRow,
  inboxRowMark,
  inboxTabLabel,
  liveDotTone,
  moreIsCurrent,
  moreSheetViews,
  openRunOnPlainClick,
  phoneTabs,
  runSubRowAside,
  runSubRowLabel,
  runSubRows,
  tabBadgeText,
} from "./top-nav-model";

const ticket = (over: Partial<RunTicket>): RunTicket => ({
  seq: 1,
  issueId: "i-1",
  identifier: "STA-1",
  takenAt: "2026-11-26T12:00:00.000Z",
  outcome: null,
  reason: null,
  attemptId: null,
  recordedAt: null,
  workspace: null,
  speculative: null,
  ...over,
});

/** A live run as the payload carries it, with only what the rail reads. */
function run(id: string, over: { state?: "active" | "paused"; tickets?: RunTicket[]; wait?: boolean; stop?: boolean; issues?: RunEntry["issues"]; workspace?: string } = {}): RunEntry {
  const decision = over.stop
    ? { stop: true, reason: "budget", state: "stopped", detail: {}, message: "" }
    : over.wait
      ? { stop: false, wait: { reason: "waiting_on_others", detail: {}, message: "" } }
      : { stop: false };
  return {
    workspace: over.workspace ?? "staple",
    title: `Run ${id}`,
    issues: over.issues ?? [],
    run: { id, state: over.state ?? "active", tickets: over.tickets ?? [], scope: { kind: "queue" } },
    decision,
    facts: null,
    driver: null,
    goal: null,
    instructionsChanged: [],
  } as unknown as RunEntry;
}

describe("the Inbox row's mark", () => {
  it("shows what waits and a dot for what is new, and says both to a screen reader", () => {
    expect(inboxRowMark({ waiting: 28, unseen: 2 })).toEqual({ count: "28", fresh: true, spoken: ", 28 waiting, 2 new" });
    expect(inboxRowMark({ waiting: 28, unseen: 0 })).toEqual({ count: "28", fresh: false, spoken: ", 28 waiting" });
  });

  it("is nothing at all when nothing waits", () => {
    expect(inboxRowMark({ waiting: 0, unseen: 0 })).toEqual({ count: null, fresh: false, spoken: "" });
  });
});

describe("the Autopilot row and its live runs", () => {
  it("says how many runs are live, and nothing when none is", () => {
    expect(autopilotLiveText(2)).toBe("2 live");
    expect(autopilotLiveText(0)).toBeNull();
  });

  it("lists up to four live runs, and folds a fifth and later into one 'n more'", () => {
    const four = ["a", "b", "c", "d"].map((id) => run(id));
    expect(runSubRows(four)).toEqual({ shown: four, more: 0 });
    const six = ["a", "b", "c", "d", "e", "f"].map((id) => run(id));
    const folded = runSubRows(six);
    expect(folded.shown.map((entry) => entry.run.id)).toEqual(["a", "b", "c", "d"]);
    expect(folded.more).toBe(2);
    expect(runSubRows(six.slice(0, 5)).more).toBe(1);
  });

  it("names the open ticket of a working run by its identifier now, else the one it was taken as", () => {
    const renamed = run("a", {
      tickets: [ticket({ seq: 1, issueId: "i-1", identifier: "STA-1", outcome: "done" }), ticket({ seq: 2, issueId: "i-2", identifier: "STA-2" })],
      issues: [{ issueId: "i-2", identifier: "EXE-366", title: "t", status: "in_progress", category: "active", kind: "task" }],
    });
    expect(runSubRowAside(renamed)).toBe("EXE-366");
    const plain = run("b", { tickets: [ticket({ issueId: "i-9", identifier: "STA-9" })] });
    expect(runSubRowAside(plain)).toBe("STA-9");
  });

  it("says the state instead when the run is not working a ticket: paused, waiting, or nothing taken", () => {
    expect(runSubRowAside(run("a", { state: "paused", tickets: [ticket({})] }))).toBe("Paused");
    expect(runSubRowAside(run("b", { wait: true }))).toBe("Waiting on work others hold");
    expect(runSubRowAside(run("c"))).toBe("Working");
  });

  it("is named for its title and state, its ticket when it has one, and its workspace on All workspaces", () => {
    const working = run("a", { tickets: [ticket({ identifier: "STA-9" })], workspace: "exercises-api" });
    expect(runSubRowLabel(working, false)).toBe("Run a, Working, STA-9");
    expect(runSubRowLabel(working, true)).toBe("Run a, Working, STA-9, exercises-api");
    expect(runSubRowLabel(run("b", { state: "paused" }), true)).toBe("Run b, Paused, staple");
  });
});

describe("which run line is the page", () => {
  const shown = ["live-1", "live-2"];

  it("is the live run's own on that run", () => {
    expect(currentRunRow("autopilot", "live-2", shown)).toBe("live-2");
  });

  it("is none on the run list, on a run not listed under Autopilot, and on another view", () => {
    expect(currentRunRow("autopilot", null, shown)).toBeNull();
    // An ended run, or a live one folded into "n more".
    expect(currentRunRow("autopilot", "ended-1", shown)).toBeNull();
    // A stale run on another view marks nothing.
    expect(currentRunRow("tree", "live-1", shown)).toBeNull();
  });
});

describe("a run sub-row's click", () => {
  const click = (over: Partial<{ button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: vi.fn(),
    ...over,
  });

  it("opens the run in the page on a plain click, instead of loading the link", () => {
    const open = vi.fn();
    const event = click();
    openRunOnPlainClick(event, open);
    expect(open).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("leaves a modified or middle click to the browser: a new tab, a new window", () => {
    for (const over of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      const open = vi.fn();
      const event = click(over);
      openRunOnPlainClick(event, open);
      expect(open, JSON.stringify(over)).not.toHaveBeenCalled();
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
  });
});

describe("the phone's tab bar", () => {
  it("badges the Inbox with what waits, capped at 99+, and names it in words", () => {
    expect(tabBadgeText(0)).toBeNull();
    expect(tabBadgeText(28)).toBe("28");
    expect(tabBadgeText(99)).toBe("99");
    expect(tabBadgeText(100)).toBe("99+");
    expect(inboxTabLabel(28)).toBe("Inbox, 28 waiting");
    expect(inboxTabLabel(0)).toBe("Inbox");
  });

  it("dots Autopilot green while any live run is working, amber when every one waits or is paused", () => {
    expect(liveDotTone([])).toBeNull();
    expect(liveDotTone([run("a", { state: "paused" }), run("b")])).toBe("ok");
    expect(liveDotTone([run("a", { state: "paused" }), run("b", { wait: true })])).toBe("tight");
    expect(autopilotTabLabel(2)).toBe("Autopilot, 2 live");
    expect(autopilotTabLabel(0)).toBe("Autopilot");
  });

  it("holds Inbox, Tasks, Plan and Milestones, the same places while the unified workflow is on", () => {
    expect(phoneTabs()).toEqual(["attention", "tree", "plan", "milestones"]);
    expect(phoneTabs(undefined, true)).toEqual(phoneTabs());
  });

  it("never gives a tab to a page behind a Labs experiment, on or off, and lists it in More while it is on", () => {
    const remove = registerViewGate("plan", "fixture");
    try {
      expect(phoneTabs()).toEqual(["attention", "tree", "milestones", "graph"]);
      expect(moreSheetViews().views).toEqual(["plan", "autopilot", "queue", "flows"]);
      expect(moreSheetViews(new Set<ViewName>(["plan"])).views).toEqual(["autopilot", "queue", "flows"]);
      // Graph is a lens of Tasks while the unified workflow is on, so the next page takes the place.
      expect(phoneTabs(undefined, true)).toEqual(["attention", "tree", "milestones", "autopilot"]);
    } finally {
      remove();
    }
  });

  it("marks More as the page when the view is not one of the tabs", () => {
    for (const view of ["graph", "autopilot", "queue", "flows", "budget"] as const) expect(moreIsCurrent(view, phoneTabs()), view).toBe(true);
    for (const view of ["attention", "tree", "plan", "milestones"] as const) expect(moreIsCurrent(view, phoneTabs()), view).toBe(false);
    // The Graph lens of Tasks is the Tasks tab.
    expect(moreIsCurrent("graph", phoneTabs(undefined, true), true)).toBe(false);
  });

  it("puts every other view in the More sheet in the rail's order, the machine's apart", () => {
    expect(moreSheetViews()).toEqual({ views: ["graph", "autopilot", "queue", "flows"], machine: ["workspaces", "budget"], foot: ["analytics"] });
    expect(moreSheetViews(undefined, true)).toEqual({ views: ["autopilot", "queue", "flows"], machine: ["workspaces", "budget"], foot: ["analytics"] });
    // A page for one workspace leaves Workspaces out (lib/labs.ts `hiddenViews` says so).
    expect(moreSheetViews(new Set<ViewName>(["workspaces"])).machine).toEqual(["budget"]);
  });
});
