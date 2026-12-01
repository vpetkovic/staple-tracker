import { describe, expect, it } from "vitest";
import { emptyFilters, withShowDone, type FilterState } from "@/lib/filters";
import { tasksState } from "./tasks-state";

const none = emptyFilters();
const narrowed: FilterState = { ...none, text: "release" };

describe("tasksState: why the Tasks list is empty", () => {
  it("is empty when the workspace has no tasks", () => {
    expect(tasksState({ loaded: 0, filtered: 0, shown: 0, filters: none })).toEqual({ kind: "empty" });
    expect(tasksState({ loaded: 0, filtered: 0, shown: 0, filters: narrowed })).toEqual({ kind: "empty" });
  });

  it("is content when there are rows to draw", () => {
    expect(tasksState({ loaded: 3, filtered: 2, shown: 2, filters: narrowed })).toEqual({ kind: "content" });
  });

  it("is done, not filtered, when every task is finished and no filter is on", () => {
    expect(tasksState({ loaded: 4, filtered: 0, shown: 0, filters: none })).toEqual({ kind: "done", hidden: 4 });
  });

  it("is filtered when a filter narrowed it to nothing", () => {
    expect(tasksState({ loaded: 4, filtered: 0, shown: 0, filters: narrowed })).toEqual({ kind: "filtered", by: "filters", hidden: 4 });
    expect(tasksState({ loaded: 4, filtered: 0, shown: 0, filters: withShowDone(narrowed, true) })).toEqual({ kind: "filtered", by: "filters", hidden: 4 });
  });

  it("is filtered by Mine when the filters leave rows and Mine leaves out every one", () => {
    expect(tasksState({ loaded: 4, filtered: 3, shown: 0, filters: none })).toEqual({ kind: "filtered", by: "mine", hidden: 3 });
  });
});
