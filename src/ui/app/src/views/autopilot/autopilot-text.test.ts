import { describe, expect, it } from "vitest";
import {
  autopilotState,
  findRun,
  followUpsLine,
  headerPill,
  instructionsLine,
  isRetry,
  listTime,
  noTicketsText,
  nowEyebrow,
  runPaneState,
  runPill,
  runTitle,
  scopeLine,
  sentence,
  shownRun,
  statTiles,
  tally,
  takenLine,
} from "./autopilot-text";
import { entry, failedEntry, issue, NOW, run, workingEntry } from "./fixtures";

const keys = (tiles: ReturnType<typeof statTiles>) => tiles.map((tile) => tile.key);

describe("run title and scope", () => {
  it("prints the payload's title, and the scope in words without one", () => {
    expect(runTitle(entry({ title: "Queue: Adopt staple" }))).toBe("Queue: Adopt staple");
    expect(runTitle({ ...entry(), title: undefined } as never)).toBe("Whole queue");
  });

  it("names an epic or milestone scope by its identifier as it is now", () => {
    const epic = entry({ run: run({ scope: { kind: "issue", issueId: "i-1", identifier: "STA-1" } }), issues: [issue({ issueId: "i-1", identifier: "STA-369" })] });
    expect(scopeLine(epic)).toBe("Epic STA-369");
    const milestone = entry({ run: run({ scope: { kind: "milestone", issueId: "gone", identifier: "STA-533" } }) });
    expect(scopeLine(milestone)).toBe("Milestone STA-533");
    expect(scopeLine(entry())).toBe("Whole queue");
  });
});

describe("state pills", () => {
  it("a working run names the ticket it holds, by its identifier now", () => {
    const working = workingEntry();
    working.issues = working.issues.map((row) => (row.issueId === "i-366" ? { ...row, identifier: "EXE-400" } : row));
    expect(runPill(working)).toEqual({ text: "Working on EXE-400", tone: "ok" });
  });

  it("a paused run says so, and an ended run says why", () => {
    expect(runPill(workingEntry({ run: run({ state: "paused", tickets: workingEntry().run.tickets }) })).text).toBe("Paused");
    expect(runPill(failedEntry()).text).toBe("AII-37 failed twice in a row");
  });

  it("the header calls an ended run Finished or Stopped, in the tone it ended in", () => {
    expect(headerPill(failedEntry())).toEqual({ text: "Stopped", tone: "risk" });
  });
});

describe("list lines", () => {
  it("times a live run from its start and an ended one from its end", () => {
    expect(listTime(workingEntry().run, NOW)).toBe("6m");
    expect(listTime(failedEntry().run, NOW)).toBe("4m ago");
  });

  it("places an ended run with one unit", () => {
    const ended = { ...failedEntry().run, endedAt: new Date(NOW.getTime() - (12 * 60 + 50) * 60_000).toISOString() };
    expect(listTime(ended, NOW)).toBe("12h ago");
  });

  it("tallies done and failed, else what is in progress or that it took nothing", () => {
    expect(tally(workingEntry().run)).toEqual([
      { text: "2 done", tone: "ok" },
      { text: "1 failed", tone: "risk" },
    ]);
    expect(tally(run({ counts: { tickets: 1, taken: 1, done: 0, failed: 0, open: 1 } }))).toEqual([{ text: "1 in progress", tone: "quiet" }]);
    expect(tally(run())).toEqual([{ text: "no tickets", tone: "quiet" }]);
  });
});

describe("the Now panel's words", () => {
  it("says when the open ticket was taken and for how long", () => {
    expect(takenLine({ takenAt: "2026-11-26T12:03:00.000Z" }, NOW)).toMatch(/^taken \d\d:\d\d · 5m so far$/);
  });

  it("names what a live run is doing", () => {
    expect(nowEyebrow(workingEntry(), NOW)).toEqual({ label: "Working on", detail: null });
    expect(nowEyebrow(workingEntry({ run: run({ state: "paused" }) }), NOW).label).toBe("Paused on");
    const waiting = workingEntry({ decision: { stop: false, wait: { reason: "waiting_on_others", detail: { rows: [{ identifier: "EXE-1" }] }, message: "" } } });
    expect(nowEyebrow(waiting, NOW)).toEqual({ label: "Waiting", detail: "Waiting on EXE-1" });
    const stopping = workingEntry({ decision: { stop: true, reason: "scope_empty", state: "completed", detail: {}, message: "" } });
    expect(nowEyebrow(stopping, NOW)).toEqual({ label: "Stopping", detail: "will stop: finished: nothing left to do" });
  });
});

describe("stat tiles by budget", () => {
  const withBudget = (budget: Partial<ReturnType<typeof run>["budget"]>, over: Parameters<typeof run>[0] = {}) =>
    entry({ run: run({ ...over, budget: { maxTickets: null, until: null, ceilingPercent: null, ceilingAccount: null, ...budget } }) });

  it("a run with no limit says so, and what stops it", () => {
    const tiles = statTiles(withBudget({}), NOW);
    expect(keys(tiles)).toEqual(["done", "left", "limit", "took"]);
    expect(tiles.find((tile) => tile.key === "limit")?.note).toBe("stops when nothing is left");
  });

  it("shows each limit that is set, and only those", () => {
    expect(keys(statTiles(withBudget({ maxTickets: 8 }), NOW))).toEqual(["done", "left", "tickets", "took"]);
    expect(keys(statTiles(withBudget({ until: "2026-11-26T14:00:00.000Z" }), NOW))).toEqual(["done", "left", "time", "took"]);
    expect(keys(statTiles(withBudget({ ceilingPercent: 80 }), NOW))).toEqual(["done", "left", "usage", "took"]);
  });

  it("an ended run has no 'Left in scope' and says how long it took", () => {
    const tiles = statTiles(failedEntry(), NOW);
    expect(keys(tiles)).toEqual(["done", "tickets", "took"]);
    expect(tiles.at(-1)).toMatchObject({ label: "Took", value: "2s" });
  });

  it("counts what is left, ready and waiting", () => {
    const left = statTiles(workingEntry(), NOW).find((tile) => tile.key === "left");
    expect(left).toMatchObject({ value: "3", note: "1 ready, 1 waiting on others" });
  });

  it("the ticket limit reads 3 of 8 with its meter", () => {
    expect(statTiles(workingEntry(), NOW).find((tile) => tile.key === "tickets")).toMatchObject({ value: "3", of: " of 8", meter: 3 / 8 });
  });

  it("usage prints the used share only when the facts carry it", () => {
    const known = withBudget({ ceilingPercent: 80 });
    known.facts = { ...known.facts!, ceiling: { usedPercent: 41, accountRef: null, limitKey: null, missing: null } };
    expect(statTiles(known, NOW).find((tile) => tile.key === "usage")).toMatchObject({ value: "41%", of: " of 80%" });
    expect(statTiles(withBudget({ ceilingPercent: 80 }), NOW).find((tile) => tile.key === "usage")).toEqual({ key: "usage", label: "Usage limit", value: "80%" });
  });
});

describe("tickets", () => {
  it("marks a take as a retry when an earlier take had the same issue", () => {
    const all = workingEntry().run.tickets;
    expect(all.map((_, i) => isRetry(all, i))).toEqual([false, false, true, false]);
  });

  it("makes a failure reason a sentence", () => {
    expect(sentence("the agent session ran out of time")).toBe("The agent session ran out of time.");
    expect(sentence("Already one.")).toBe("Already one.");
  });

  it("says a live run has taken nothing yet, and a goal run that its goal was checked", () => {
    expect(noTicketsText(entry())).toBe("It has taken no tickets yet.");
    const goal = { gateOwner: "VP", childCap: 3, children: [], gatedAt: null };
    expect(noTicketsText(entry({ run: run({ state: "completed", goal }) }))).toBe("It took no tickets. The goal was checked against work already done.");
    expect(noTicketsText(failedEntry())).toBe("It took no tickets.");
  });

  it("lists changed instruction documents, and nothing when none changed", () => {
    expect(instructionsLine(entry())).toBeNull();
    const change = { seq: 1, ref: "STA-1", issueId: "i", key: "rules", revision: 2, instructions: true, actor: null, at: NOW.toISOString() };
    expect(instructionsLine(entry({ instructionsChanged: [change, { ...change, seq: 2, key: "stacking" }] }))).toBe(
      "2 instruction documents changed since its last take: rules, stacking",
    );
  });
});

describe("which run the page shows", () => {
  const ended = failedEntry();
  const live = workingEntry();

  it("with nothing selected on a wide page, the newest live run, else the newest", () => {
    expect(shownRun([ended, live], null, true)).toBe(live);
    expect(shownRun([ended], null, true)).toBe(ended);
  });

  it("with nothing selected on a narrow page, no run: the list", () => {
    expect(shownRun([ended, live], null, false)).toBeNull();
  });

  it("finds a run by its whole id, and by nothing shorter", () => {
    expect(findRun([ended, live], ended.run.id)).toBe(ended);
    expect(findRun([ended, live], ended.run.id.slice(0, 8))).toBeNull();
    expect(shownRun([ended, live], "nope-nope", true)).toBeNull();
  });
});

describe("autopilotState: what the page shows before its panes", () => {
  const base = { count: 0, loading: false, error: null, selectedRunId: null, selectedLoading: false };
  const runId = "0123456789abcdef";

  it("is loading before the list answers, and while a linked run is read on its own", () => {
    expect(autopilotState({ ...base, loading: true })).toBe("loading");
    expect(autopilotState({ ...base, selectedRunId: runId, selectedLoading: true })).toBe("loading");
  });

  it("is empty with no runs and no run named", () => {
    expect(autopilotState(base)).toBe("empty");
  });

  it("is missing, not empty, when the run named was not found", () => {
    expect(autopilotState({ ...base, selectedRunId: runId })).toBe("missing");
  });

  it("is content once runs are listed, and an error when it is given one", () => {
    expect(autopilotState({ ...base, count: 2, selectedRunId: runId })).toBe("content");
    expect(autopilotState({ ...base, error: new Error("The runs could not be read") })).toBe("error");
  });

  it("is missing only when the linked run's read says there is no such run, and an error for any other failure", () => {
    const notFound = Object.assign(new Error(`No autopilot run ${runId} in any workspace.`), { status: 404 });
    const locked = Object.assign(new Error("database is locked"), { status: 409 });
    expect(autopilotState({ ...base, selectedRunId: runId, selectedError: notFound })).toBe("missing");
    expect(autopilotState({ ...base, selectedRunId: runId, selectedError: locked })).toBe("error");
    expect(autopilotState({ ...base, selectedRunId: runId, selectedError: new Error("Failed to fetch") })).toBe("error");
  });
});

describe("runPaneState: the run pane beside a listed page", () => {
  const base = { shown: false, selectedRunId: "0123456789abcdef", selectedLoading: false, selectedError: null };

  it("shows a run when there is one, and nothing when none is selected", () => {
    expect(runPaneState({ ...base, shown: true })).toBe("run");
    expect(runPaneState({ ...base, selectedRunId: null })).toBe("none");
  });

  it("is loading while the linked run is read on its own", () => {
    expect(runPaneState({ ...base, selectedLoading: true })).toBe("loading");
  });

  it("says not found only for a not-found answer, and an error for any other failure", () => {
    expect(runPaneState(base)).toBe("missing");
    expect(runPaneState({ ...base, selectedError: Object.assign(new Error("No autopilot run"), { status: 404 }) })).toBe("missing");
    expect(runPaneState({ ...base, selectedError: Object.assign(new Error("database is locked"), { status: 409 }) })).toBe("error");
  });
});

describe("the follow-up fact line", () => {
  const scope = { kind: "issue", issueId: "epic", identifier: "APP-50" } as const;
  const parkedRow = (identifier: string, why: string, priority?: string) => ({ issueId: `id-${identifier}`, identifier, why, ...(priority ? { priority } : {}) });
  const ended = (followUps: NonNullable<ReturnType<typeof run>["followUps"]>, parked: Array<{ issueId?: string; identifier: string; why: string; priority?: string }>) =>
    entry({ run: run({ scope, state: "completed", followUps, stop: { reason: "scope_empty", detail: { followUps: { ...followUps, parked } }, by: null, note: null, at: NOW.toISOString() }, endedAt: NOW.toISOString() }) });

  it("is null for a run without follow-up settings", () => {
    expect(followUpsLine(entry())).toBeNull();
    expect(followUpsLine(entry({ run: run({ scope: { kind: "follow_ups" } }) }))).toBeNull();
  });

  it("names each reason a follow-up was left, five words at most, and counts what it does not name", () => {
    const line = followUpsLine(
      ended({ policy: "drain_all", cap: 1, drained: ["a"] }, [parkedRow("APP-1", "cap"), parkedRow("APP-2", "not_eligible"), parkedRow("APP-3", "out_of_order"), parkedRow("APP-4", "cap")]),
    );
    expect(line?.text).toBe("Takes all follow-ups · 1 of 1 taken · left: APP-1 (limit reached), APP-2 (not ready), APP-3 (out of order) and 1 more");
    expect(line?.warning).toBeNull();
    expect(line?.parked.map((p) => p.issueId)).toEqual(["id-APP-1", "id-APP-2", "id-APP-3"]);
    expect(line?.more).toBe(1);
  });

  it("never mislabels an urgent finding parked by goal precedence as not urgent", () => {
    const line = followUpsLine(
      ended({ policy: "drain_high", cap: 3, drained: [] }, [parkedRow("APP-9", "policy", "high"), parkedRow("APP-8", "policy", "medium")]),
    );
    expect(line?.text).toBe("Takes urgent follow-ups · 0 of 3 taken · left: APP-9 (parked), APP-8 (not urgent)");
  });

  it("leaves the count out under park while nothing was taken, and says 0 of 0 under a zero limit", () => {
    expect(followUpsLine(ended({ policy: "park", cap: 3, drained: [] }, []))!.text).toBe("Leaves follow-ups for you");
    expect(followUpsLine(ended({ policy: "drain_high", cap: 0, drained: [] }, [parkedRow("APP-9", "cap")]))!.text).toBe(
      "Takes urgent follow-ups · 0 of 0 taken · left: APP-9 (limit reached)",
    );
  });

  it("suppresses the policy claim and warns when the run's own settings could not be read", () => {
    const line = followUpsLine(ended({ policy: "drain_all", cap: 3, drained: [], invalid: true }, []))!;
    expect(line.summary).toBeNull();
    expect(line.text).toBe("");
    expect(line.warning).toBe("Follow-up settings could not be read, so this run refuses to continue until they are repaired.");
  });
});
