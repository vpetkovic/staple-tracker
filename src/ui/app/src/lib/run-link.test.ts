import { describe, expect, it } from "vitest";
import { groupKeyFromRunTarget, groupKeyOfRun, groupRunTarget, viewRunTarget } from "./run-link";

describe("run links", () => {
  it("round-trips a milestone group through the run parameter", () => {
    const target = groupRunTarget("repo-1:issue-9");
    expect(target).toBe("group:repo-1:issue-9");
    expect(groupKeyFromRunTarget(target)).toBe("repo-1:issue-9");
  });

  it("reads a plain run id, an empty group and no run as no group", () => {
    expect(groupKeyFromRunTarget("e6b5ebbb-0000-4000-8000-000000000001")).toBeNull();
    expect(groupKeyFromRunTarget("group:")).toBeNull();
    expect(groupKeyFromRunTarget(null)).toBeNull();
  });

  it("opens the group when the run is in one, else the run", () => {
    expect(viewRunTarget({ runId: "r1", groupKey: "repo:m" })).toBe("group:repo:m");
    expect(viewRunTarget({ runId: "r1", groupKey: null })).toBe("r1");
    expect(viewRunTarget({})).toBeNull();
  });
});

describe("groupKeyOfRun", () => {
  it("finds the group a live run works, else null", () => {
    const groups = [{ groupKey: "repo:m", runs: [{ runId: "r1" }, { runId: "r2" }] }];
    expect(groupKeyOfRun(groups, "r2")).toBe("repo:m");
    expect(groupKeyOfRun(groups, "r9")).toBeNull();
  });
});
