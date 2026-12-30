import { describe, expect, it } from "vitest";
import { row } from "@/components/task-list/fixtures";
import type { IssueRow, RunEntry } from "@/lib/types";
import { reconcileIssueRows } from "./reconcile-issues";
import {
  autopilotAncestors,
  buildRunsState,
  EMPTY_AUTOPILOT_TREE,
  EMPTY_CLAIMED,
  EMPTY_RUNS_MARKS,
  EMPTY_SCOPES,
  reconcileRunsMarks,
} from "./runs";

function cloneRows(rows: IssueRow[]): IssueRow[] {
  return JSON.parse(JSON.stringify(rows)) as IssueRow[];
}

function makeLiveRun(runId: string, issueId: string, identifier: string): RunEntry {
  return {
    workspace: "staple",
    run: {
      id: runId,
      actor: "agent-1",
      state: "active",
      scope: { kind: "queue" },
      startedAt: "2026-12-29T10:00:00.000Z",
      endedAt: null,
      stopReason: null,
      stoppedBy: null,
      stopNote: null,
      tickets: [{ issueId, identifier, startedAt: "2026-12-29T10:00:00.000Z", endedAt: null, outcome: null }],
    },
    issues: [{ issueId, identifier, title: "Live ticket", status: "in_progress" }],
  } as unknown as RunEntry;
}

describe("reconcileIssueRows", () => {
  it("returns the previous array identity when all rows are unchanged across fresh JSON parses", () => {
    const first = cloneRows([
      row({ identifier: "STA-1", title: "First" }),
      row({ identifier: "STA-2", title: "Second" }),
      row({ identifier: "STA-3", title: "Third" }),
    ]);
    const parsed = cloneRows(first);
    expect(parsed).not.toBe(first);
    expect(parsed[0]).not.toBe(first[0]);

    const reconciled = reconcileIssueRows(first, parsed);
    expect(reconciled).toBe(first);
  });

  it("reuses unchanged row references when one row changes or rows reorder", () => {
    const first = cloneRows([
      row({ identifier: "STA-1", title: "First" }),
      row({ identifier: "STA-2", title: "Second" }),
      row({ identifier: "STA-3", title: "Third" }),
    ]);
    const next = cloneRows(first);
    next[1]!.issue.title = "Second (edited)";

    const reconciled = reconcileIssueRows(first, next);
    expect(reconciled).not.toBe(first);
    expect(reconciled[0]).toBe(first[0]);
    expect(reconciled[1]).toBe(next[1]);
    expect(reconciled[2]).toBe(first[2]);

    // Reordering preserves individual references while returning a new array.
    const reordered = cloneRows([first[2]!, first[0]!]);
    const reconciledReorder = reconcileIssueRows(first, reordered);
    expect(reconciledReorder).not.toBe(first);
    expect(reconciledReorder[0]).toBe(first[2]);
    expect(reconciledReorder[1]).toBe(first[0]);
  });

  it("detects nested sibling changes even when updatedAt is unchanged", () => {
    const first = [row({ identifier: "STA-1", title: "First" })];
    const next = cloneRows(first);
    next[0]!.deps = { blockedBy: ["STA-9"], blocks: [] };

    const reconciled = reconcileIssueRows(first, next);
    expect(reconciled).not.toBe(first);
    expect(reconciled[0]).toBe(next[0]);
  });
});

describe("RunsMarks stability and empty singletons", () => {
  it("uses module-level empty singletons when no runs are live", () => {
    const state1 = buildRunsState([], () => {}, "2026-12-29T10:00:00.000Z");
    const state2 = buildRunsState([], () => {}, "2026-12-29T10:00:02.000Z");

    expect(state1.claimed).toBe(EMPTY_CLAIMED);
    expect(state1.scopes).toBe(EMPTY_SCOPES);
    expect(state2.claimed).toBe(EMPTY_CLAIMED);
    expect(state2.scopes).toBe(EMPTY_SCOPES);
    expect(reconcileRunsMarks(EMPTY_RUNS_MARKS, state1)).toBe(EMPTY_RUNS_MARKS);
    expect(reconcileRunsMarks(EMPTY_RUNS_MARKS, state2)).toBe(EMPTY_RUNS_MARKS);

    const rows = [row({ identifier: "STA-1" })];
    expect(autopilotAncestors(rows, state1.claimed)).toBe(EMPTY_AUTOPILOT_TREE);
    expect(autopilotAncestors(rows, state2.claimed)).toBe(EMPTY_AUTOPILOT_TREE);
  });

  it("preserves RunsMarks identity across poll `now` ticks when live runs are unchanged", () => {
    const entry1 = makeLiveRun("run-1", "id-1", "STA-1");
    const entry2 = JSON.parse(JSON.stringify(entry1)) as RunEntry;
    const state1 = buildRunsState([entry1], () => {}, "2026-12-29T10:00:00.000Z");
    const state2 = buildRunsState([entry2], () => {}, "2026-12-29T10:00:02.000Z");

    const marks1 = reconcileRunsMarks(EMPTY_RUNS_MARKS, state1);
    const marks2 = reconcileRunsMarks(marks1, state2);
    expect(marks2).toBe(marks1);

    // Changing the claimed issue returns a new marks object.
    const entry3 = makeLiveRun("run-1", "id-2", "STA-2");
    const state3 = buildRunsState([entry3], () => {}, "2026-12-29T10:00:04.000Z");
    const marks3 = reconcileRunsMarks(marks2, state3);
    expect(marks3).not.toBe(marks2);
    expect(marks3.claimed.has("staple/id-2")).toBe(true);
  });
});
