/** The sample years agree with themselves: every chapter reads one report, so its parts have to add up. */
import { describe, expect, it } from "vitest";
import { TEASERS } from "@/lib/wrapped-promo";
import { apportion, SAMPLE_WORKSPACES, SAMPLE_YEARS, wrappedSample } from "./fixtures";
import type { WrappedAsk } from "./types";

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const asks: WrappedAsk[] = SAMPLE_YEARS.flatMap((year) => [
  { edition: "overall" as const, year, workspace: "" },
  { edition: "ai" as const, year, workspace: "" },
  ...SAMPLE_WORKSPACES.map(({ slug }) => ({ edition: "workspace" as const, year, workspace: slug })),
]);

describe("apportion", () => {
  it("hands out exactly the total, the last ones to the largest remainders", () => {
    expect(apportion(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(sum(apportion(97, [0.3, 5, 2.2, 0, 1]))).toBe(97);
    expect(apportion(5, [0, 0])).toEqual([0, 0]);
  });
});

describe.each(asks)("the sample for $edition $year $workspace", (ask) => {
  const report = wrappedSample(ask);

  it("counts the same tickets by month, by day, by hour, by kind and by priority", () => {
    const { done } = report.now;
    expect(sum(report.months.map((month) => month.done))).toBe(done);
    expect(sum(report.days)).toBe(done);
    expect(sum(report.rhythm.flat())).toBe(done);
    expect(sum(report.byKind.map((kind) => kind.count))).toBe(done);
    expect(sum(report.byPriority.map((row) => row.count))).toBe(done);
    expect(report.days).toHaveLength(report.period.days);
  });

  it("keeps the streak, the best day and the bursts to days that shipped", () => {
    const from = Date.parse(report.period.from);
    const day = (date: string): number => (Date.parse(date) - from) / 86_400_000;
    expect(report.days[day(report.bestDay!.date)]).toBe(report.bestDay!.done);
    const run = report.days.slice(day(report.streak!.from), day(report.streak!.to) + 1);
    expect(run).toHaveLength(report.streak!.days);
    expect(Math.min(...run)).toBeGreaterThan(0);
    for (const burst of report.bursts) expect(sum(report.days.slice(day(burst.from), day(burst.to) + 1))).toBe(burst.done);
  });

  it("splits the agent hours without losing any", () => {
    if (!report.fleet) return;
    const { fleet, now } = report;
    expect(fleet.workerHours + fleet.orchestratorHours).toBe(now.agentHours);
    expect(sum(fleet.models.map((model) => model.agentHours)) + fleet.unloggedHours).toBe(now.agentHours);
    expect(sum(fleet.harnesses.map((row) => row.agentHours))).toBe(now.agentHours);
    expect(sum(Object.values(fleet.outcomes))).toBe(fleet.attempts);
  });
});

it("gives exercises-api 54% of the 2026 agent hours, and the first year nothing to compare with", () => {
  expect(Math.round(wrappedSample({ edition: "workspace", year: 2026, workspace: "exercises-api" }).share!.hours * 100)).toBe(54);
  expect(wrappedSample({ edition: "overall", year: 2025, workspace: "" }).before).toBeNull();
  // The current year is compared with as many days of the last one, not with all of it.
  const { before } = wrappedSample({ edition: "overall", year: 2026, workspace: "" });
  expect(before!.done).toBeLessThanOrEqual(wrappedSample({ edition: "overall", year: 2025, workspace: "" }).now.done);
});

it("holds the discovery cue's figures to the year it opens", () => {
  for (const teaser of TEASERS) {
    const report = wrappedSample({ edition: "overall", year: teaser.year, workspace: "" });
    expect(teaser).toEqual({ year: report.year, complete: report.period.complete, done: report.now.done, streak: report.streak!.days, months: report.months.map((month) => month.done) });
  }
});
