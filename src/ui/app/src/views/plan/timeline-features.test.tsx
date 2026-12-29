/**
 * The Timeline on Features (unified workflow) and on Plan: an archived horizon, and what it
 * carries, is never drawn and never widens the range; Features also leaves out finished horizons
 * and what shipped with no horizon (History's), says "Start overdue" and "N features without
 * dates", fills horizons' bars green, and lists plain epics with real dates, ring and title first.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { feature, horizon, idea, planOf, shippedFeature } from "./fixtures";
import { Timeline, timelineScope } from "./PlanTimeline";
import { dayIndex, timelineRange } from "./plan-model";

const plan = planOf({
  horizons: [
    horizon("now", { name: "Now", date: "2027-01-09", percent: 40, notStartedCount: 1, units: { done: 2, open: 3, planned: 0, total: 5 } }),
    horizon("done", { name: "Done", date: "2025-03-01", shipped: true, state: "shipped" }),
    horizon("gone", { name: "Gone", date: "2024-06-01", archived: true, effectivelyArchived: true, shipped: true, state: "shipped" }),
  ],
  ideas: [
    idea("a", { title: "Late start", notStarted: true, planned: { start: "2026-12-01", target: "2027-01-05" } }),
    idea("u", { title: "No dates" }),
    idea("d", { title: "On Done", horizonId: "done", carriedBy: "done", state: "shipped", actual: { start: "2025-01-01", end: "2025-02-01", forecastEnd: null } }),
    idea("g", { title: "On Gone", horizonId: "gone", carriedBy: "gone", state: "shipped", actual: { start: "2024-01-01", end: "2024-05-01", forecastEnd: null } }),
    idea("s", { title: "Shipped alone", horizonId: null, carriedBy: null, state: "shipped", actual: { start: "2026-10-01", end: "2026-11-01", forecastEnd: null } }),
  ],
  features: [feature("api", { title: "Public API" }), shippedFeature("old", "2026-11-02T00:00:00.000Z", { title: "Old export", horizonId: null })],
});
const ids = (p: ReturnType<typeof timelineScope>) => ({ horizons: p.horizons.map((h) => h.id), ideas: p.ideas.map((i) => i.id), features: (p.features ?? []).map((f) => f.id) });

describe("what the Timeline draws", () => {
  it("on Features leaves out finished and archived horizons, what they carry, and what shipped with no horizon", () => {
    expect(ids(timelineScope(plan, true))).toEqual({ horizons: ["now"], ideas: ["a", "u"], features: ["api"] });
  });

  it("on Plan with the flag off leaves out only the archived horizon and what it carries", () => {
    expect(ids(timelineScope(plan, false))).toEqual({ horizons: ["now", "done"], ideas: ["a", "u", "d", "s"], features: ["api", "old"] });
    // Nothing archived: the plan as it is.
    const plain = { ...plan, horizons: plan.horizons.slice(0, 2) };
    expect(timelineScope(plain, false)).toBe(plain);
  });
});

describe("the Timeline on Features", () => {
  const draw = (roadmap: boolean) => renderToStaticMarkup(<Timeline plan={plan} write={async () => true} onOpen={() => {}} selected={null} roadmap={roadmap} width={1280} />);

  it("never draws a finished or archived horizon's line", () => {
    const html = draw(true);
    expect(html).toContain('data-plan-horizon-line="ACM-now"');
    expect(html).not.toContain('data-plan-horizon-line="ACM-done"');
    expect(html).not.toContain('data-plan-horizon-line="ACM-gone"');
    expect(draw(false)).not.toContain('data-plan-horizon-line="ACM-gone"');
  });

  it("says Start overdue and features without dates, and fills the horizon's bar green", () => {
    const html = draw(true);
    expect(html).toContain("1 start overdue");
    expect(html).toContain(">Start overdue<");
    expect(html).toContain("1 feature without dates");
    expect(html).toContain("data-plan-meter");
  });

  it("lists a plain epic that ran, its ring and title first and its number after", () => {
    const html = draw(true);
    expect(html).toMatch(/data-plan-timeline-epic="ACM-API"[\s\S]*?data-plan-glyph="started"[\s\S]*?data-plan-timeline-epic-name="ACM-API"><span class="truncate">Public API<\/span><span[^>]*>ACM-API<\/span>/);
  });

  it("keeps Plan's words and bar with the flag off", () => {
    const html = draw(false);
    expect(html).toContain("1 not started");
    expect(html).toContain("1 idea without dates");
    expect(html).not.toContain("data-plan-meter");
    expect(html).not.toContain("data-plan-timeline-epic");
  });
});

describe("plain epics on the Features Timeline", () => {
  const epicsOnly = planOf({
    today: "2026-12-15",
    horizons: [horizon("now", { name: "Now", date: null, memberCount: 0, ideaCount: 0 })],
    features: [feature("old", { title: "Old migration", horizonId: null, actual: { start: "2025-02-10T00:00:00.000Z", end: null } })],
  });
  const draw = () => renderToStaticMarkup(<Timeline plan={epicsOnly} write={async () => true} onOpen={() => {}} selected={null} roadmap width={1280} />);

  it("draws a Not scheduled section holding only plain epics, so a workspace of epics is never empty", () => {
    const html = draw();
    expect(html).not.toContain("data-plan-timeline-empty");
    expect(html).toContain('data-plan-timeline-group="none"');
    expect(html).toContain('data-plan-timeline-epic="ACM-OLD"');
  });

  it("reaches back to an epic's real start, never clamping it onto the axis's edge", () => {
    expect(timelineRange(epicsOnly).from).toBeGreaterThan(dayIndex("2025-02-10"));
    expect(timelineRange(epicsOnly, ["2025-02-10T00:00:00.000Z"]).from).toBe(dayIndex("2025-02-01"));
    // Its bar starts past the axis's first day: clamped, it would sit at 0.
    const left = Number(/style="left:([\d.]+)px[^"]*" data-plan-timeline-epic-bar/.exec(draw())?.[1]);
    expect(left).toBeGreaterThan(0);
  });
});
