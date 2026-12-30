/**
 * The Features outline (`featureEntries`, `featureKey`, and `PlanTree` with `track`): phase
 * headings only when a section has several phases' worth, no shipped row among live ones, a
 * section's shipped features behind one line that never moves and opens its rows below it, a live
 * parent's shipped parts behind their own line, one tab stop per section and arrows that cross
 * the phase headings.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { feature, horizon, idea, planOf, shippedFeature } from "./fixtures";
import { featureEntries, featureKey, shippedLineKey, type FeatureEntry, type FeatureGroup } from "./plan-outline";
import { PlanTree } from "./PlanTree";
import { horizonPhases } from "./roadmap-model";

const plan = planOf({
  horizons: [horizon("now")],
  ideas: [idea("p", { title: "Platform", state: "started", percent: 20 }), idea("k", { title: "Loader", parentId: "p", state: "shipped", actual: { start: null, end: "2026-12-05", forecastEnd: null } }), idea("g", { title: "Gallery", parentId: "p" })],
  features: [feature("api", { title: "Public API" }), shippedFeature("old", "2026-11-02T00:00:00.000Z", { title: "Old export" }), shippedFeature("new", "2026-12-12T00:00:00.000Z", { title: "New export" })],
});
const phases = horizonPhases(plan, "now");
const groups: FeatureGroup[] = [
  { key: "inProgress", label: "In progress", rows: phases.inProgress },
  { key: "upNext", label: "Up next", rows: phases.upNext },
];
const closed = { isOpen: () => true, shippedOpen: () => false, unfold: false };
const keys = (entries: FeatureEntry[]) => entries.map((entry) => entry.key);

describe("the outline's lines", () => {
  it("draws live rows by phase, a live parent's shipped part behind its own line, and the section's shipped line last", () => {
    expect(keys(featureEntries(groups, phases.shipped, closed))).toEqual([
      "group:inProgress",
      "idea:p",
      "idea:g",
      shippedLineKey("idea:p"),
      "epic:api",
      shippedLineKey(null),
    ]);
  });

  it("never moves a shipped line: opened, its rows follow it, newest first, drawn as shipped", () => {
    const entries = featureEntries(groups, phases.shipped, { ...closed, shippedOpen: (key) => key === shippedLineKey(null) });
    const line = entries.findIndex((entry) => entry.key === shippedLineKey(null));
    expect(line).toBe(keys(featureEntries(groups, phases.shipped, closed)).indexOf(shippedLineKey(null)));
    expect(entries.slice(line + 1).map((entry) => entry.kind === "row" && [entry.row.title, entry.shipped, entry.depth])).toEqual([
      // Top rows, at the depth of the live top rows above: never indented under the line.
      ["New export", true, 0],
      ["Old export", true, 0],
    ]);
    // A live parent's shipped part sits at its parts' depth.
    const parts = featureEntries(groups, [], { ...closed, shippedOpen: () => true });
    expect(parts.find((entry) => entry.key === "idea:k")).toMatchObject({ depth: 1, shipped: true, parent: shippedLineKey("idea:p") });
  });

  it("opens every line while filtering, and lists a settled group's shipped parts in place", () => {
    const all = featureEntries(groups, phases.shipped, { ...closed, unfold: true });
    expect(all.filter((entry) => entry.kind === "shipped").every((entry) => entry.kind === "shipped" && entry.open)).toBe(true);
    const settled = featureEntries([{ key: "h", label: null, rows: phases.inProgress.filter((row) => row.key === "idea:p"), settled: true }], [], closed);
    expect(keys(settled)).toEqual(["idea:p", "idea:k", "idea:g"]);
  });

  it("says a shipped part under a live parent, and shipped features for the section", () => {
    const html = renderToStaticMarkup(<PlanTree track groups={groups} shipped={phases.shipped} label="Now" onOpen={() => {}} onOpenFeature={() => {}} context={{ today: plan.today }} />);
    expect(html).toContain("1 shipped part");
    expect(html).toContain("2 shipped features");
    expect(html).not.toContain("Old export");
  });
});

describe("the outline's keys", () => {
  const entries = featureEntries(groups, phases.shipped, closed);
  it("walks across the phase headings, never onto them", () => {
    expect(featureKey(entries, "idea:p", "ArrowUp")).toBeNull();
    expect(featureKey(entries, shippedLineKey("idea:p"), "ArrowDown")).toEqual({ focus: "epic:api" });
    expect(featureKey(entries, "epic:api", "End")).toEqual({ focus: shippedLineKey(null) });
  });

  it("folds and steps with Left and Right, opens a shipped line with Right or Enter, and a row with Enter", () => {
    expect(featureKey(entries, "idea:p", "ArrowLeft")).toEqual({ toggle: "idea:p" });
    expect(featureKey(entries, "idea:p", "ArrowRight")).toEqual({ focus: "idea:g" });
    expect(featureKey(entries, "idea:g", "ArrowLeft")).toEqual({ focus: "idea:p" });
    expect(featureKey(entries, shippedLineKey(null), "ArrowRight")).toEqual({ toggle: shippedLineKey(null) });
    expect(featureKey(entries, shippedLineKey(null), "Enter")).toEqual({ toggle: shippedLineKey(null) });
    expect(featureKey(entries, "epic:api", "Enter")).toEqual({ activate: "epic:api" });
    // While filtering nothing folds.
    expect(featureKey(entries, shippedLineKey(null), "Enter", false)).toBeNull();
  });

  it("keeps one tab stop per section", () => {
    const html = renderToStaticMarkup(<PlanTree track groups={groups} shipped={phases.shipped} label="Now" onOpen={() => {}} onOpenFeature={() => {}} context={{ today: plan.today }} />);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).toContain('role="treegrid" aria-label="Now"');
  });
});

describe("a Features row", () => {
  it("leads with the ring, then the title, one number, at most one cue and one chip; a plain epic shows no No plan tag", () => {
    const html = renderToStaticMarkup(<PlanTree track groups={[{ key: "g", label: null, rows: phases.inProgress.filter((row) => row.key === "epic:api") }]} label="Now" onOpen={() => {}} onOpenFeature={() => {}} context={{ today: plan.today }} />);
    expect(html).toContain('data-plan-feature="ACM-API"');
    expect(html).toContain('data-plan-ring="filled"');
    expect(html).toContain('data-plan-row-number="">ACM-API');
    expect(html).not.toContain("No plan");
    expect(html).toContain('aria-label="Started, no plan"');
    expect(html).toContain("data-plan-meter");
  });

  it("keeps the chevron's slot on a compact page once any row folds, and drops it when none does", () => {
    const folding = renderToStaticMarkup(<PlanTree track groups={groups} label="Now" onOpen={() => {}} onOpenFeature={() => {}} context={{ today: plan.today }} />);
    expect(folding).toContain("--c:1");
    expect(folding).not.toContain("size-[18px] shrink-0 @max-[740px]/plan:hidden");
    const flat = renderToStaticMarkup(<PlanTree track groups={[{ key: "g", label: null, rows: phases.inProgress.filter((row) => row.key === "epic:api") }]} label="Now" onOpen={() => {}} onOpenFeature={() => {}} context={{ today: plan.today }} />);
    expect(flat).toContain("size-[18px] shrink-0 @max-[740px]/plan:hidden");
  });

  it("never draws a grip or a shipped row's move on a shipped row", () => {
    const html = renderToStaticMarkup(
      <PlanTree track groups={[]} shipped={phases.shipped} label="Now" onOpen={() => {}} onOpenFeature={() => {}} context={{ today: plan.today }} unfold drag={{ movable: () => true, onDrag: () => {} }} />,
    );
    expect(html).toContain("data-plan-feature-shipped");
    expect(html).not.toContain("data-plan-grip");
  });
});
