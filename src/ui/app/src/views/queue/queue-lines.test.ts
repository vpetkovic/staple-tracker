import { describe, expect, it } from "vitest";
import type { EffectiveQueueRow } from "@/lib/types";
import { effective, entry, followUpExample, queue } from "./fixtures";
import { nextEligible, planRows } from "./queue-model";
import { NO_FOLDS, revealKey, revealOf, rowKey, sectionLayout, takesPlace, withReveal, type SectionFolds, type SectionInput } from "./queue-lines";
import { afterThePlan } from "./use-workspace-queue";

/** A plan: STA-1 an epic expanding to eight tasks (the next pick is the seventh), STA-2 a leaf; twelve open tasks after it. */
function input(over: { entries?: boolean } = {}): SectionInput {
  const expansion = Array.from({ length: 8 }, (_, i) =>
    effective({ identifier: `STA-1${i}`, position: i + 1, via: "STA-1", epicPath: ["STA-1"], eligibility: i === 6 ? "eligible" : "blocked" }),
  );
  const leaf = effective({ identifier: "STA-2", position: 9, eligibility: "blocked" });
  const after = Array.from({ length: 12 }, (_, i) => effective({ identifier: `STA-9${i}`, position: 10 + i, unqueued: true }));
  const withPlan = over.entries ?? true;
  const view = queue({
    entries: withPlan ? [entry({ identifier: "STA-1", kind: "epic", planPosition: 1 }), entry({ identifier: "STA-2", planPosition: 2 })] : [],
    effective: withPlan ? [...expansion, leaf, ...after] : after,
  });
  const next: EffectiveQueueRow | null = withPlan ? expansion[6]! : after[0]!;
  return { workspace: "staple", view, rows: planRows(view, [], "staple"), unqueued: after, next, known: new Map() };
}

const page: SectionFolds = NO_FOLDS;
const all: SectionFolds = { ...NO_FOLDS, containersOpen: false };

describe("which rows a section draws", () => {
  it("opens containers on a workspace page, five tasks first, with the rest counted", () => {
    const layout = sectionLayout(input(), page);
    const [epic, leaf] = layout.entries;
    expect(epic!.container).toBe(true);
    expect(epic!.open).toBe(true);
    expect(epic!.children.map((line) => (line.kind === "task" ? line.row.identifier : "caption"))).toEqual(["STA-10", "STA-11", "STA-12", "STA-13", "STA-14"]);
    expect(epic!.more).toEqual({ total: 8, page: 5, whole: false, holdsNext: true });
    expect(leaf!.container).toBe(false);
  });

  it("marks an open container's more line when the next pick is among the tasks it hides", () => {
    expect(sectionLayout(input(), page).entries[0]!.holdsNext).toBe(false);
    expect(sectionLayout(input(), page).entries[0]!.more!.holdsNext).toBe(true);
    expect(sectionLayout(input(), { ...page, whole: new Set(["STA-1"]) }).entries[0]!.more!.holdsNext).toBe(false);
    const early = input();
    const shown = { ...early, next: early.rows[0]!.expansion[0]! };
    expect(sectionLayout(shown, page).entries[0]!.more!.holdsNext).toBe(false);
  });

  it("folds containers on All workspaces and marks the folded one holding the next pick", () => {
    const layout = sectionLayout(input(), all);
    expect(layout.entries[0]!.open).toBe(false);
    expect(layout.entries[0]!.children).toEqual([]);
    expect(layout.entries[0]!.holdsNext).toBe(true);
    expect(layout.keys).toEqual([rowKey("staple", "entry", "STA-1"), rowKey("staple", "entry", "STA-2")]);
  });

  it("shows every task once a container is shown whole, and marks the next pick's own row", () => {
    const layout = sectionLayout(input(), { ...page, whole: new Set(["STA-1"]) });
    const tasks = layout.entries[0]!.children.filter((line) => line.kind === "task");
    expect(tasks).toHaveLength(8);
    expect(tasks.filter((line) => line.isNext).map((line) => line.row.identifier)).toEqual(["STA-16"]);
    expect(layout.entries[0]!.holdsNext).toBe(false);
  });

  it("keeps the band after the plan folded while there is a plan, and pages it by ten when open", () => {
    expect(sectionLayout(input(), page).band).toMatchObject({ open: false, total: 12, rows: [] });
    const open = sectionLayout(input(), { ...page, bandOpen: true }).band!;
    expect(open.rows).toHaveLength(10);
    expect(open.more).toEqual({ total: 12, page: 10, whole: false, holdsNext: false });
    const late = input({ entries: false });
    expect(sectionLayout({ ...late, next: late.unqueued[11]! }, { ...page, bandOpen: true }).band!.more!.holdsNext).toBe(true);
    expect(sectionLayout({ ...late, next: late.unqueued[11]! }, { ...page, bandOpen: true, bandWhole: true }).band!.more!.holdsNext).toBe(false);
  });

  it("opens the band with no plan on a workspace page, and not on All workspaces", () => {
    expect(sectionLayout(input({ entries: false }), page).band!.open).toBe(true);
    expect(sectionLayout(input({ entries: false }), all).band!.open).toBe(false);
  });

  it("lists every drawn row's key in page order: entries, their tasks, then the band", () => {
    const keys = sectionLayout(input(), { ...page, bandOpen: true }).keys;
    expect(keys[0]).toBe(rowKey("staple", "entry", "STA-1"));
    expect(keys[1]).toBe(rowKey("staple", "nested", "STA-10"));
    expect(keys[6]).toBe(rowKey("staple", "entry", "STA-2"));
    expect(keys.at(-1)).toBe(rowKey("staple", "band", "STA-99"));
    expect(keys).toHaveLength(2 + 5 + 10);
  });
});

describe("showing a task", () => {
  it("keys rows with printable text, so a selector built with CSS.escape finds the row", () => {
    // CSS.escape turns a NUL into U+FFFD, so a key carrying one never matched its own row.
    const key = rowKey("exercises-api", "nested", "EXE-275");
    expect(key).toMatch(/^[\x20-\x7e]+$/);
    expect(new Set([rowKey("a", "entry", "X-1"), rowKey("a", "nested", "X-1"), rowKey("b", "entry", "X-1")]).size).toBe(3);
  });

  it("opens and pages the container that holds it", () => {
    const reveal = revealOf(input(), "STA-16")!;
    expect(reveal).toEqual({ place: "nested", entry: "STA-1", identifier: "STA-16", whole: true });
    const folds = withReveal(all, reveal);
    const layout = sectionLayout(input(), folds);
    expect(layout.keys).toContain(rowKey("staple", "nested", "STA-16"));
  });

  it("opens the band for a task after the plan, and finds a leaf entry as itself", () => {
    expect(revealOf(input(), "STA-91")).toEqual({ place: "band", identifier: "STA-91", whole: false });
    expect(revealOf(input(), "STA-2")).toEqual({ place: "entry", identifier: "STA-2" });
    expect(revealOf(input(), "NOPE-1")).toBeNull();
    expect(sectionLayout(input(), withReveal(page, revealOf(input(), "STA-91")!)).band!.open).toBe(true);
  });
});

describe("the row that takes a departed row's place", () => {
  it("is the next row still drawn, else the one before it", () => {
    expect(takesPlace(["a", "b", "c"], ["a", "c"], "b")).toBe("c");
    expect(takesPlace(["a", "b", "c"], ["a", "b"], "c")).toBe("b");
  });

  it("looks past the rows that left with it, such as an entry's tasks", () => {
    expect(takesPlace(["a", "b", "b1", "b2", "c"], ["a", "c"], "b")).toBe("c");
    expect(takesPlace(["a", "b", "b1", "c"], ["c"], "b1")).toBe("c");
    expect(takesPlace(["a", "b", "b1"], ["a"], "b1")).toBe("a");
  });

  it("is the row itself while it is still drawn, and nothing once every row is gone", () => {
    expect(takesPlace(["a", "b"], ["b", "a"], "b")).toBe("b");
    expect(takesPlace(["a"], [], "a")).toBeNull();
    expect(takesPlace(["a"], ["x"], "z")).toBeNull();
  });

  it("follows a ticket promoted across bands before falling back to neighbours", () => {
    const before = [rowKey("test", "follow_up", "TST-2")];
    const after = [rowKey("test", "entry", "TST-2")];
    expect(takesPlace(before, after, rowKey("test", "follow_up", "TST-2"))).toBe(rowKey("test", "entry", "TST-2"));
    const withPlan = [rowKey("test", "entry", "TST-1"), rowKey("test", "follow_up", "TST-2")];
    const afterAdd = [rowKey("test", "entry", "TST-1"), rowKey("test", "entry", "TST-2")];
    expect(takesPlace(withPlan, afterAdd, rowKey("test", "follow_up", "TST-2"))).toBe(rowKey("test", "entry", "TST-2"));
  });
});

describe("follow-ups and riders in a section's layout", () => {
  const view = followUpExample();
  const base: SectionInput = {
    workspace: "staple",
    view,
    rows: planRows(view, [], "staple"),
    ...afterThePlan(view),
    next: nextEligible(view.effective),
    known: new Map(),
  };

  it("partitions once by band: follow-ups in their band, never in the band after the plan", () => {
    expect(base.followUps!.map((row) => row.identifier)).toEqual(["STA-91", "STA-93", "STA-88"]);
    expect(base.unqueued.map((row) => row.identifier)).toEqual(["STA-12"]);
  });

  it("merges container riders inside the expansion in monotonic effective order, while keeping direct-leaf riders above their entry", () => {
    const layout = sectionLayout(base, { ...NO_FOLDS, bandOpen: true });
    expect(layout.keys).toEqual([
      rowKey("staple", "entry", "STA-50"),
      rowKey("staple", "nested", "STA-52"),
      rowKey("staple", "nested", "STA-81"),
      rowKey("staple", "nested", "STA-55"),
      rowKey("staple", "rider", "STA-80"),
      rowKey("staple", "entry", "STA-70"),
      rowKey("staple", "follow_up", "STA-91"),
      rowKey("staple", "follow_up", "STA-93"),
      rowKey("staple", "follow_up", "STA-88"),
      rowKey("staple", "band", "STA-12"),
    ]);
    // Container expansion tasks are monotonically ordered by effective position (#1, #2, #3).
    const epic = layout.entries[0]!;
    expect(epic.riders).toEqual([]);
    const positions = epic.children.filter((line) => line.kind === "task").map((line) => line.row.position);
    expect(positions).toEqual([1, 2, 3]);
    // STA-70 stays a leaf: its rider sits above it, not as an expansion.
    const leaf = layout.entries[1]!;
    expect([leaf.container, leaf.children.length, leaf.riders.map((line) => line.row.identifier)]).toEqual([false, 0, ["STA-80"]]);
  });

  it("opens the follow-up band by default and folds and pages it on its own", () => {
    expect(sectionLayout(base, NO_FOLDS).followUps!.open).toBe(true);
    const folded = sectionLayout(base, { ...NO_FOLDS, followUpsOpen: false });
    expect(folded.followUps).toMatchObject({ open: false, total: 3, rows: [] });
    expect(folded.keys.some((key) => key.includes("|follow_up|"))).toBe(false);
    const many = Array.from({ length: 12 }, (_, i) => effective({ identifier: `STA-3${i}`, unqueued: true, band: "follow_up", position: 20 + i }));
    const paged = sectionLayout({ ...base, followUps: many, next: many[11]! }, NO_FOLDS).followUps!;
    expect(paged.rows).toHaveLength(10);
    expect(paged.more).toEqual({ total: 12, page: 10, whole: false, holdsNext: true });
    expect(sectionLayout({ ...base, followUps: many }, { ...NO_FOLDS, followUpsWhole: true }).followUps!.rows).toHaveLength(12);
  });

  it("has no follow-up band when there are none", () => {
    expect(sectionLayout({ ...base, followUps: [] }, NO_FOLDS).followUps).toBeNull();
    expect(sectionLayout({ ...base, followUps: undefined }, NO_FOLDS).followUps).toBeNull();
  });

  it("reveals a direct-leaf rider directly, a container rider by opening its container, and a follow-up by opening its band", () => {
    expect(revealOf(base, "STA-80")).toEqual({ place: "rider", identifier: "STA-80" });
    expect(withReveal(NO_FOLDS, { place: "rider", identifier: "STA-80" })).toBe(NO_FOLDS);
    expect(revealOf(base, "STA-81")).toEqual({ place: "nested", entry: "STA-50", identifier: "STA-81", whole: false });
    const reveal = revealOf(base, "STA-88")!;
    expect(reveal).toEqual({ place: "follow_up", identifier: "STA-88", whole: false });
    expect(withReveal({ ...NO_FOLDS, followUpsOpen: false }, reveal)).toMatchObject({ followUpsOpen: true, followUpsWhole: false, bandOpen: null });
    expect(revealKey("staple", reveal)).toBe(rowKey("staple", "follow_up", "STA-88"));
    expect(withReveal(NO_FOLDS, { place: "follow_up", identifier: "STA-3", whole: true }).followUpsWhole).toBe(true);
    expect(revealOf(base, "STA-12")).toEqual({ place: "band", identifier: "STA-12", whole: false });
  });
});
