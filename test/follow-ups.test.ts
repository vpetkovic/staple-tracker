import { expect, it } from "vitest";
import { compareFollowUps, isFollowUpsScope, planDrain, type FollowUpKey } from "../src/core/follow-ups.js";

it("orders by urgency then proximity, age and stable UUID", () => {
  const row: FollowUpKey = { priority: "high", proximity: "open_work", createdAt: "2026-01-01", id: "b" };
  const rows: FollowUpKey[] = [row, { ...row, id: "a" }, { ...row, id: "c", createdAt: "2025" },
    { ...row, id: "d", proximity: "active_commitment" }, { ...row, id: "e", priority: "critical", proximity: "shipped" }];
  expect(rows.sort(compareFollowUps).map(x => x.id)).toEqual(["e", "d", "c", "a", "b"]);
  expect(isFollowUpsScope(" FOLLOW-UPS ")).toBe(true);
  expect(isFollowUpsScope(null)).toBe(false);
});

it("charges only new eligible tickets and preserves retries and held work", () => {
  const rows = ["held", "retry", "blocked", "low", "high", "cap"].map(issueId => ({
    issueId, held: issueId === "held", eligible: !["held", "blocked"].includes(issueId),
    priority: issueId === "low" ? "low" as const : "high" as const,
  }));
  const result = planDrain(rows, "drain_high", 2, new Set(["retry"]));
  expect(result.take.map(x => x.issueId)).toEqual(["held", "retry", "high"]);
  expect(result.parked.map(x => x.why)).toEqual(["not_eligible", "policy", "cap"]);
  expect(planDrain(rows, "park", 0, new Set(["retry"])).take).toEqual(rows.slice(0, 2));
});
