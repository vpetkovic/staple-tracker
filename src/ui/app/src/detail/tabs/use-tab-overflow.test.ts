import { describe, expect, it } from "vitest";
import { partitionOverflowTabs } from "./use-tab-overflow";

describe("tab overflow", () => {
  const items = [{ id: "a", width: 40 }, { id: "b", width: 50 }, { id: "c", width: 60 }, { id: "d", width: 70 }];
  const fit = (width: number, active = "a") => partitionOverflowTabs(items, width, 30, active);

  it("uses the entire row when More is unnecessary", () => {
    expect(fit(220)).toEqual({ visibleIds: ["a", "b", "c", "d"], overflowIds: [] });
    expect(partitionOverflowTabs([], 0, 30, "")).toEqual({ visibleIds: [], overflowIds: [] });
  });

  it("reserves More and respects fractional widths", () => {
    expect(fit(180)).toEqual({ visibleIds: ["a", "b", "c"], overflowIds: ["d"] });
    expect(fit(179.9)).toEqual({ visibleIds: ["a", "b"], overflowIds: ["c", "d"] });
    expect(fit(120, "missing").visibleIds).toEqual(["a", "b"]);
  });

  it("promotes the active tab, removing additional trailing tabs if it is wider", () => {
    expect(fit(190, "d")).toEqual({ visibleIds: ["a", "b", "d"], overflowIds: ["c"] });
    expect(fit(180, "d")).toEqual({ visibleIds: ["a", "d"], overflowIds: ["b", "c"] });
    expect(fit(120, "d")).toEqual({ visibleIds: ["d"], overflowIds: ["a", "b", "c"] });
  });

  it("keeps the active trigger even when only More would fit", () => {
    expect(fit(0, "b")).toEqual({ visibleIds: ["b"], overflowIds: ["a", "c", "d"] });
    expect(partitionOverflowTabs([items[0]!], 1, 30, "a")).toEqual({ visibleIds: ["a"], overflowIds: [] });
  });

  it("never loses or duplicates a tab as the container grows", () => {
    for (const active of items) {
      for (let width = 0; width <= 230; width += 5) {
        const { visibleIds, overflowIds } = fit(width, active.id);
        expect(visibleIds).toContain(active.id);
        expect([...visibleIds, ...overflowIds].sort()).toEqual(["a", "b", "c", "d"]);
        const used = items.reduce((sum, item) => sum + (visibleIds.includes(item.id) ? item.width : 0), 0);
        if (visibleIds.length > 1) expect(used + (overflowIds.length ? 30 : 0)).toBeLessThanOrEqual(width);
      }
    }
  });
});
