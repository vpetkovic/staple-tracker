import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { feature, horizon, idea, kitOf, planOf } from "./fixtures";
import { focusPlan } from "./plan-focus";
import {
  ancestorsOf,
  columnEntries,
  dayLabel,
  dependencyEdges,
  descendantsOf,
  horizonsColumns,
  ideasColumns,
  timelineGroups,
} from "./plan-model";
import { planTree } from "./plan-tree";
import { PlanLens } from "./PlanView";
import { horizonPhases, plainEpicTree, sectionHolds } from "./roadmap-model";
import { BarTip } from "./TimelineBars";

describe("indexed plan models preserve exact semantics on deep chains, cycles, and cross-horizon trees", () => {
  it("handles deep ancestor/descendant chains past the Set transition (> 8 levels) and terminates on cycles", () => {
    const deep = Array.from({ length: 14 }, (_, i) =>
      idea(`n-${i}`, {
        title: `Node ${i}`,
        parentId: i === 0 ? null : `n-${i - 1}`,
        horizonId: "now",
        carriedBy: "now",
      }),
    );
    const p = planOf({ horizons: [horizon("now")], ideas: deep });
    const leaf = deep[13]!;
    expect(ancestorsOf(p, leaf).map((x) => x.id)).toEqual(
      Array.from({ length: 13 }, (_, i) => `n-${12 - i}`),
    );
    expect(descendantsOf(p, deep[0]!).map((x) => x.id)).toEqual(
      Array.from({ length: 13 }, (_, i) => `n-${i + 1}`),
    );

    // focusPlan keeps the leaf and every ancestor up to n-0 in plan order.
    const focused = focusPlan(p, "all", "Node 13");
    expect(focused.ideas.map((x) => x.id)).toEqual(deep.map((x) => x.id));

    // Cyclic parent references terminate without infinite recursion.
    const cycA = idea("ca", { parentId: "cb", horizonId: "now", carriedBy: "now" });
    const cycB = idea("cb", { parentId: "ca", horizonId: "now", carriedBy: "now" });
    const cyclic = planOf({ horizons: [horizon("now")], ideas: [cycA, cycB] });
    expect(ancestorsOf(cyclic, cycA).map((x) => x.id)).toEqual(["cb", "ca"]);
    expect(descendantsOf(cyclic, cycA).map((x) => x.id)).toEqual(["cb", "ca"]);
    expect(dependencyEdges(cyclic, new Set(["ca", "cb"]))).toEqual([]);
  });

  it("matches planTree, plainEpicTree, columnEntries, horizonsColumns, timelineGroups, and sectionHolds accurately", () => {
    const hNow = horizon("now", { name: "Now" });
    const hNext = horizon("next", { name: "Next" });
    const hEmpty = horizon("empty", { name: "Empty", memberCount: 0, ideaCount: 0 });
    const items = [
      idea("root", { title: "Root", state: "started", horizonId: "now", carriedBy: "now", planned: { start: "2026-10-01", target: "2026-11-01" } }),
      idea("c1", { title: "Child 1", parentId: "root", state: "shaped", horizonId: "now", carriedBy: "now", planned: { start: "2026-10-05", target: "2026-10-20" } }),
      idea("c2", { title: "Away Child", parentId: "root", state: "shaped", horizonId: "next", carriedBy: "next", planned: { start: "2026-11-05", target: "2026-11-20" } }),
      idea("drop", { title: "Dropped", parentId: "root", state: "dropped", maturity: "dropped", horizonId: "now", carriedBy: "now" }),
      idea("raw1", { title: "Raw Idea", state: "raw", maturity: "raw", stage: "raw", horizonId: null, carriedBy: null }),
      idea("exp1", { title: "Exploring Idea", state: "exploring", maturity: "exploring", stage: "exploring", horizonId: null, carriedBy: null }),
      idea("unsched", { title: "Unscheduled Shaped", state: "shaped", horizonId: null, carriedBy: null }),
    ];
    const epics = [
      feature("e1", { title: "Parent Epic", horizonId: "now" }),
      feature("e2", { title: "Child Epic", parentId: "e1", horizonId: "now" }),
      feature("e3", { title: "Dropped Epic", state: "dropped", horizonId: "empty" }),
    ];
    const p = planOf({ horizons: [hNow, hNext, hEmpty], ideas: items, features: epics });

    expect(sectionHolds(p, "now")).toBe(true);
    expect(sectionHolds(p, "next")).toBe(true);
    expect(sectionHolds(p, "empty")).toBe(false);
    expect(sectionHolds(p, null)).toBe(true);

    const nowTree = planTree({ horizonId: "now", ideas: p.ideas, horizons: p.horizons });
    expect(nowTree).toHaveLength(1);
    expect(nowTree[0]!.children.map((c) => [c.idea.id, c.where])).toEqual([
      ["c1", null],
      ["c2", "on Next"],
    ]);

    const epicRows = plainEpicTree(epics, "now");
    expect(epicRows).toHaveLength(1);
    expect(epicRows[0]!.children.map((c) => c.feature.id)).toEqual(["e2"]);

    const phases = horizonPhases(p, "now");
    expect(phases.inProgress.map((r) => r.key)).toEqual(["idea:root", "epic:e1"]);

    const hCols = horizonsColumns(p);
    expect(hCols.map((c) => [c.key, c.ideas.map((x) => x.id)])).toEqual([
      ["h:", ["unsched"]],
      ["h:now", ["root", "c1"]],
      ["h:next", ["c2"]],
      ["h:empty", []],
    ]);
    const nowEntries = columnEntries(p, hCols[1]!);
    expect(nowEntries).toHaveLength(1);
    expect(nowEntries[0]!.nested.map((x) => x.id)).toEqual(["c1"]);
    expect(nowEntries[0]!.descendants.map((x) => x.id)).toEqual(["c1", "c2", "drop"]);

    const iCols = ideasColumns(p);
    expect(iCols.map((c) => [c.key, c.ideas.map((x) => x.id)])).toEqual([
      ["m:raw", ["raw1"]],
      ["m:exploring", ["exp1"]],
    ]);

    const tl = timelineGroups(p);
    expect(tl.map((g) => g.key)).toEqual(["now", "next", ""]);
    expect(tl[0]!.rows.map((r) => [r.idea.id, r.depth])).toEqual([["root", 0], ["c1", 1]]);
  });

  it("caches dayLabel formatting identically with and without year", () => {
    expect(dayLabel("2026-12-31", true)).toBe("Dec 31, 2026");
    expect(dayLabel("2026-12-31", false)).toBe("Dec 31");
    expect(dayLabel("2026-12-31", true)).toBe("Dec 31, 2026");
    expect(dayLabel(null)).toBe("");
  });
});

describe("PlanLens prefiltered shown reuse & BarTip rendering", () => {
  it("renders identical Roadmap markup whether PlanLens receives prefiltered shown or computes focusPlan itself", () => {
    const p = planOf({
      horizons: [horizon("now", { name: "Now" })],
      ideas: [
        idea("a", { title: "Checkout flow", horizonId: "now", carriedBy: "now" }),
        idea("b", { title: "Billing export", horizonId: "now", carriedBy: "now" }),
      ],
    });
    const shown = focusPlan(p, "all", "checkout");
    const kit = kitOf(p, { shown, filtering: true, text: "checkout" });
    const withPre = renderToStaticMarkup(
      <PlanLens lens="horizons" plan={p} shown={shown} focus="all" text="checkout" onClear={() => {}} write={async () => true} onOpen={() => {}} selected={null} roadmap kit={kit} />,
    );
    const withoutPre = renderToStaticMarkup(
      <PlanLens lens="horizons" plan={p} focus="all" text="checkout" onClear={() => {}} write={async () => true} onOpen={() => {}} selected={null} roadmap kit={kit} />,
    );
    expect(withPre).toBe(withoutPre);
    expect(withPre).toContain("Checkout flow");
    expect(withPre).not.toContain("Billing export");
  });

  it("renders BarTip facts cleanly for the shared timeline tooltip", () => {
    const item = idea("x", {
      title: "Payments API",
      state: "started",
      percent: 45,
      planned: { start: "2026-10-01", target: "2026-11-15" },
      actual: { start: "2026-10-03", end: null, forecastEnd: "2026-11-20" },
    });
    const html = renderToStaticMarkup(<BarTip idea={item} waitsOn={["Auth service"]} />);
    expect(html).toContain("Payments API");
    expect(html).toContain("45%");
    expect(html).toContain("Auth service");
  });
});
