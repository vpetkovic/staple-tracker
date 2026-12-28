/** The one rule behind the Queue page's counts and the navigation's (`core/queue-summary.ts`). */
import { describe, expect, it } from "vitest";
import { QUEUE_ELIGIBILITIES } from "@/lib/types";
import { BUCKET_OF, queueSummary, unfinishedAhead } from "../../../../../core/queue-summary";
import { effective } from "./fixtures";

describe("what is still ahead of a pick", () => {
  it("is the order's unfinished rows: not finished ones, the work after the plan, or another workspace's member", () => {
    const rows = [
      effective({ identifier: "A", eligibility: "resolved" }),
      effective({ identifier: "B", eligibility: "claimed" }),
      effective({ identifier: "C", foreign: true }),
      effective({ identifier: "D", eligibility: "gated" }),
      effective({ identifier: "E", unqueued: true, eligibility: "blocked" }),
    ];
    expect(unfinishedAhead(rows).map((row) => row.identifier)).toEqual(["B", "D"]);
  });
});

describe("queue summary counts", () => {
  it("files every eligibility the resolver can send in exactly one bucket", () => {
    for (const eligibility of QUEUE_ELIGIBILITIES) expect(BUCKET_OF[eligibility]).toBeDefined();
    expect(BUCKET_OF.claimed).toBe("active");
    expect(BUCKET_OF.eligible).toBe("ready");
    expect(BUCKET_OF.resolved).toBe("done");
  });

  it("counts the plan by bucket and leaves the open work after it out", () => {
    const summary = queueSummary([
      effective({ identifier: "A" }),
      effective({ identifier: "B", eligibility: "claimed" }),
      effective({ identifier: "C", eligibility: "gated" }),
      effective({ identifier: "D", eligibility: "resolved" }),
      effective({ identifier: "E", unqueued: true }),
    ]);
    expect(summary).toEqual({ planned: 4, counts: { ready: 1, active: 1, waiting: 1, done: 1 } });
  });
});
