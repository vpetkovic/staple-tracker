import { describe, expect, it } from "vitest";
import { effective, entry, queue } from "./fixtures";
import { queuePageParts, queuePageState } from "./queue-page-state";

const failure = new Error("database is locked");

describe("queuePageState: what a workspace's queue page shows", () => {
  it("is loading before the plan is read, and an error only when nothing was", () => {
    expect(queuePageState(null, undefined)).toBe("loading");
    expect(queuePageState(null, failure)).toBe("error");
  });

  it("is empty with no plan and no open work, resolved work included", () => {
    expect(queuePageState(queue(), undefined)).toBe("empty");
    expect(queuePageState(queue({ effective: [effective({ identifier: "APP-1", eligibility: "resolved" })] }), undefined)).toBe("empty");
  });

  it("is no-plan with open work and no plan", () => {
    expect(queuePageState(queue({ effective: [effective({ identifier: "APP-1", unqueued: true })] }), undefined)).toBe("no-plan");
  });

  it("is content with a plan, finished entries included", () => {
    expect(queuePageState(queue({ entries: [entry({ identifier: "APP-1", resolved: true })] }), undefined)).toBe("content");
  });
});

describe("queuePageParts: one Add to queue, and nothing said twice", () => {
  it("puts the one Add in the empty plan's block when there is no plan", () => {
    for (const state of ["empty", "no-plan"] as const) {
      const parts = queuePageParts(state);
      expect(parts.emptyPlan).toBe(true);
      expect(parts.headerAdd).toBe(false);
      expect(parts.standing).toBe(false);
    }
  });

  it("puts it in the header with a plan, and draws none while loading", () => {
    expect(queuePageParts("content")).toEqual({ headerAdd: true, emptyPlan: false, bodyAction: null, standing: true, next: true });
    expect(queuePageParts("loading").headerAdd).toBe(false);
  });

  it("offers Add to queue with open work to add, and New task with nothing to add", () => {
    expect(queuePageParts("no-plan").bodyAction).toBe("add");
    expect(queuePageParts("empty").bodyAction).toBe("new-task");
  });

  it("drops the Next row only on an empty page, where it has nothing to say", () => {
    expect(queuePageParts("empty").next).toBe(false);
    expect(queuePageParts("no-plan").next).toBe(true);
  });
});
