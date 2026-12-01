import { describe, expect, it } from "vitest";
import { graphState } from "./graph-state";

const none: ReadonlySet<string> = new Set();

describe("graphState: why the graph is empty", () => {
  it("is content when anything is drawn", () => {
    expect(graphState({ drawn: 2, candidates: ["APP-1", "APP-2"], hiddenByFilter: none, hiddenAsDone: none })).toBe("content");
  });

  it("is empty when there is nothing to draw", () => {
    expect(graphState({ drawn: 0, candidates: [], hiddenByFilter: none, hiddenAsDone: none })).toBe("empty");
  });

  it("is filtered when the filters took the nodes off", () => {
    expect(graphState({ drawn: 0, candidates: ["APP-1", "APP-2"], hiddenByFilter: new Set(["APP-1"]), hiddenAsDone: new Set(["APP-2"]) })).toBe("filtered");
  });

  it("is done, not filtered, when only hidden finished work was left", () => {
    expect(graphState({ drawn: 0, candidates: ["APP-1", "APP-2"], hiddenByFilter: none, hiddenAsDone: new Set(["APP-1", "APP-2"]) })).toBe("done");
  });

  it("ignores what a filter hides off this canvas", () => {
    expect(graphState({ drawn: 0, candidates: [], hiddenByFilter: new Set(["APP-9"]), hiddenAsDone: none })).toBe("empty");
  });
});
