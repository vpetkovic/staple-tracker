/**
 * The unified workflow on Tasks: a row's horizon (`◇ Now`) and its milestone (the signpost chip)
 * are two cues, drawn from their own fields, so a row can wear both; a saved Milestone filter
 * naming a horizon is answered on the horizon axis; Group: Project and Settings → Projects exist;
 * List and Graph share one filter set. With the experiment off (no `milestones` on the row) every
 * one of these reads as it did before.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { rowPlan } from "@/components/task-list/row-layout";
import { TaskRowLine } from "@/components/task-list/TaskRowLine";
import { resolveTaskListConfig } from "@/components/task-list/config";
import { flatRow } from "@/components/task-list/model";
import { row } from "@/components/task-list/fixtures";
import { milestoneChipLabel, rowAxisCues, rowMilestoneCue } from "@/components/task-list/row-cues";
import { applyFilterDimensions, buildFilterContext, findFilterDimension, type MilestoneFacts } from "@/lib/filter-dimensions";
import { emptyFilters } from "@/lib/filters";
import type { IssueRow, RowHorizon, RowMilestone } from "@/lib/types";
import { effectiveGroupBy, groupByOptions } from "@/lib/view-prefs";
import { filterScopeView, isTasksLensSwitch } from "@/lib/unified-views";
import { forgetCheckedRows, keepCheckedRows, peekCheckedRows, takeCheckedRows } from "@/lib/tasks-lens-memory";
import { withShellCategories } from "@/settings/settings-shell";
import { settingsIcon } from "@/settings/settings-icons";
import type { SettingCategoryView } from "@/lib/settings";
import { buildList, buildProjectGroups, NO_PROJECT_GROUP_KEY } from "./tree-model";

const now: RowHorizon = { id: "h-now", identifier: "LAR-3", name: "Now · Beta", date: "2026-12-31", rank: 1 };
const launch: RowMilestone = { id: "m-1", identifier: "LAR-20", title: "Spring launch", via: null };
const demo: RowMilestone = { id: "m-2", identifier: "LAR-21", title: "Partner demo", via: "e" };

/** A row as `/api/issues` sends it with the experiment on: `milestones` is present, even empty. */
const unified = (base: IssueRow, horizon: RowHorizon | null, milestones: RowMilestone[]): IssueRow => ({ ...base, horizon, milestones });
/** The same row with the experiment off: no `milestones`, the queue's cue may name a horizon. */
const classic = (base: IssueRow, horizon: RowHorizon | null): IssueRow => ({ ...base, horizon });

function draw(source: IssueRow, width: number): string {
  const plan = rowPlan(width);
  return renderToStaticMarkup(
    <TaskRowLine
      row={flatRow(source)}
      config={resolveTaskListConfig("tree", { labelMax: plan.labelMax, plan, desk: width >= 768 })}
      semantics="grid"
      isExpanded
      isFocused={false}
      now={new Date("2026-11-08T12:00:00.000Z")}
      onOpen={() => {}}
      onOpenParent={() => {}}
      onOpenMilestone={() => {}}
      onToggleExpand={() => {}}
      onToggleSelect={() => {}}
      onFocus={() => {}}
      onKeyDown={() => {}}
      registerRef={() => {}}
    />,
  );
}

const both = unified(row({ id: "t", identifier: "LAR-41", title: "Card form" }), now, [launch, demo]);
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("the two axes on a row", () => {
  it("reads the horizon and the nearest milestone from their own fields, and nothing with the experiment off", () => {
    expect(rowAxisCues(both)).toEqual({
      horizon: { identifier: "LAR-3", title: "Now · Beta", horizon: true },
      milestone: { identifier: "LAR-20", title: "Spring launch" },
      others: [demo],
      flowStage: null,
    });
    // The queue's cue naming another milestone is not read: `milestones` says it.
    expect(rowAxisCues({ ...both, cues: { pickup: null, milestone: { identifier: "LAR-9", title: "Other" } } } as IssueRow)?.milestone?.identifier).toBe("LAR-20");
    expect(rowAxisCues(unified(row({}), null, []))).toEqual({ horizon: null, milestone: null, others: [], flowStage: null });
    expect(rowAxisCues(classic(row({}), now))).toBeNull();
    expect(milestoneChipLabel({ identifier: "LAR-20", title: "Spring launch" }, [demo])).toBe("Milestone Spring launch, and 1 more: Partner demo");
  });

  it("draws ◇ Now and the signpost chip side by side on a desk row", () => {
    const desk = draw(both, 1440);
    expect(desk).toContain('data-testid="row-horizon-cue"');
    expect(desk).toContain('data-horizon-chip="LAR-3"');
    expect(desk).toContain('aria-label="Horizon Now · Beta"');
    expect(desk).toContain('class="staple-row-signpost-chip"');
    expect(desk).toContain('data-milestone="LAR-20"');
    expect(desk).toContain('data-milestone-more="1"');
    expect(text(desk)).toContain("◇ Now · Beta");
    expect(text(desk)).toContain("Spring launch +1");
    // Not the single marker the page drew before.
    expect(desk).not.toContain("staple-row-milestone-chip");
  });

  it("draws the glyphs alone before the title from 480 to 767px", () => {
    const mid = draw(both, 600);
    expect(mid).toContain('data-horizon-chip="LAR-3"');
    expect(mid).toContain('data-milestone="LAR-20"');
    expect(mid).not.toContain("staple-row-signpost-chip");
    expect(text(mid)).not.toContain("Spring launch");
  });

  it("keeps both in the horizon's one phone slot, named in full for a screen reader", () => {
    const phone = draw(both, 390);
    expect(phone.match(/staple-row-axes-indicator/g)).toHaveLength(1);
    expect(phone).toContain('data-horizon-indicator="LAR-3"');
    expect(phone).toContain('data-milestone-indicator="LAR-20"');
    expect(phone).toContain('aria-label="Horizon Now · Beta; Milestone Spring launch, and 1 more: Partner demo — tap for the full name"');
    expect(phone).not.toContain('data-testid="row-milestone-cue"');
  });

  it("draws a milestone alone, a horizon alone, and nothing on a row with neither", () => {
    const onlyMilestone = draw(unified(row({ id: "u" }), null, [launch]), 1440);
    expect(onlyMilestone).toContain('data-milestone="LAR-20"');
    expect(onlyMilestone).not.toContain("row-horizon-cue");
    const onlyHorizon = draw(unified(row({ id: "v" }), now, []), 1440);
    expect(onlyHorizon).toContain('data-horizon-chip="LAR-3"');
    expect(onlyHorizon).not.toContain("row-milestone-cue");
    const neither = draw(unified(row({ id: "w" }), null, []), 390);
    expect(neither).not.toContain("staple-row-horizon-indicator");
  });

  it("draws a flow stage only when the row carries one", () => {
    expect(draw(both, 1440)).not.toContain("row-flow-stage");
    const staged = draw({ ...both, flowStage: { name: "Review", position: 3, count: 4, flow: "Build and review" } }, 1440);
    expect(staged).toContain('data-flow-stage="Review"');
    expect(text(staged)).toContain("Review 3/4");
    expect(staged).toContain("Stage Review, 3 of 4, in Build and review");
    const yours = draw({ ...both, flowStage: { name: "Approval", position: 4, count: 4, flow: "Build and review", yours: true } }, 1440);
    expect(yours).toContain("data-flow-yours");
  });

  it("with the experiment off draws the one marker it always drew, the horizon first", () => {
    const off = classic(row({ id: "t", identifier: "LAR-41" }), now);
    expect(rowMilestoneCue(off)).toEqual({ identifier: "LAR-3", title: "Now · Beta", horizon: true });
    const desk = draw(off, 1440);
    expect(desk).toContain("staple-row-milestone-chip");
    expect(desk).not.toContain("row-horizon-cue");
    expect(desk).not.toContain("staple-row-signpost-chip");
    expect(draw(off, 390)).not.toContain("staple-row-axes-indicator");
  });

  it("carries the fields through the list, and adds no key to a row without them", () => {
    expect(flatRow(both).milestones).toEqual([launch, demo]);
    expect("milestones" in flatRow(classic(row({}), now))).toBe(false);
    expect("flowStage" in flatRow(classic(row({}), now))).toBe(false);
    const shape = buildList([both], "none", { isExpanded: () => true, showResolved: true });
    expect(shape.kind === "flat" ? shape.rows[0]!.milestones : null).toEqual([launch, demo]);
  });
});

describe("a saved Milestone filter that names a horizon", () => {
  const plain: MilestoneFacts = { identifier: "LAR-20", title: "Spring launch", memberCount: 1, members: ["LAR-41"] };
  const later = unified(row({ id: "l", identifier: "LAR-50" }), { ...now, id: "h-next", identifier: "LAR-4", name: "Next" }, []);
  const rows = [both, later];
  const filters = { ...emptyFilters(), dims: { milestone: ["LAR-3"] } };

  it("keeps the rows on that horizon once horizons left the milestones list, and names it on the chip", () => {
    const context = buildFilterContext(rows, [plain]);
    expect(applyFilterDimensions(rows, filters, context).map((r) => r.issue.identifier)).toEqual(["LAR-41"]);
    expect(findFilterDimension("milestone")!.format("LAR-3", context)).toBe("◇ Now · Beta");
    // A plain milestone is still read from its members.
    expect(applyFilterDimensions(rows, { ...filters, dims: { milestone: ["LAR-20"] } }, context).map((r) => r.issue.identifier)).toEqual(["LAR-41"]);
  });

  it("keeps the rows a milestone's chip is drawn on, an ancestor's membership included, and counts them", () => {
    const viaEpic = unified(row({ id: "c", identifier: "LAR-60" }), null, [demo]);
    const outside = unified(row({ id: "d", identifier: "LAR-61" }), null, []);
    const page = [both, viaEpic, outside];
    const partner: MilestoneFacts = { identifier: "LAR-21", title: "Partner demo", memberCount: 1, members: ["LAR-99"] };
    const context = buildFilterContext(page, [plain, partner]);
    const pick = (value: string) => applyFilterDimensions(page, { ...emptyFilters(), dims: { milestone: [value] } }, context).map((r) => r.issue.identifier);
    expect(pick("LAR-21")).toEqual(["LAR-41", "LAR-60"]);
    expect(pick("LAR-20")).toEqual(["LAR-41"]);
    expect(findFilterDimension("milestone")!.options(page, context).map((o) => [o.value, o.count])).toEqual([["LAR-20", 1], ["LAR-21", 2]]);
  });

  it("is read as before with the experiment off: from the milestones list, and nothing without it", () => {
    const off = rows.map((r) => classic({ ...r, milestones: undefined } as IssueRow, r.horizon ?? null));
    const context = buildFilterContext(off, [plain]);
    expect(context.horizons).toBeUndefined();
    expect(applyFilterDimensions(off, filters, context)).toEqual([]);
    expect(findFilterDimension("milestone")!.format("LAR-3", context)).toBe("LAR-3");
    expect(findFilterDimension("milestone")!.options(off, buildFilterContext(off, [plain])).map((o) => o.count)).toEqual([1]);
    const horizon: MilestoneFacts = { identifier: "LAR-3", title: "Now · Beta", memberCount: 1, members: ["LAR-50"] };
    expect(applyFilterDimensions(off, filters, buildFilterContext(off, [plain, horizon])).map((r) => r.issue.identifier)).toEqual(["LAR-50"]);
  });
});

describe("Group: Project", () => {
  const web = (id: string, over = {}) => unified(row({ id, identifier: `LAR-${id}`, projectId: "p-web", ...over }), null, []);
  const rows = [web("1"), unified(row({ id: "2", identifier: "LAR-2", projectId: "p-api" }), null, []), unified(row({ id: "3", identifier: "LAR-3" }), null, []), web("4")];
  const names: Record<string, string> = { "p-web": "web-app", "p-api": "api" };

  it("sections the list by project name, then No project", () => {
    const groups = buildProjectGroups(rows, { isExpanded: () => true, showResolved: true, projectLabel: (id) => names[id] ?? id });
    expect(groups.map((g) => g.heading?.label)).toEqual(["api", "web-app", "No project"]);
    expect(groups.map((g) => g.count)).toEqual([1, 2, 1]);
    expect(groups.at(-1)!.status).toBe(NO_PROJECT_GROUP_KEY);
    expect(buildList(rows, "project", { isExpanded: () => true, showResolved: true }).kind).toBe("grouped");
  });

  it("is offered only with the experiment on, and a stored choice reads as no grouping without it", () => {
    expect(groupByOptions(true).map((o) => o.id)).not.toContain("project");
    expect(groupByOptions(true, true).map((o) => o.id)).toContain("project");
    expect(groupByOptions(true, false).map((o) => o.id)).toEqual(["none", "status", "pickup", "parent", "kind", "horizon"]);
    expect(effectiveGroupBy("project", true, false)).toBe("none");
    expect(effectiveGroupBy("project", true, true)).toBe("project");
    expect(effectiveGroupBy("horizon", false, true)).toBe("none");
    expect(effectiveGroupBy("kind", false, false)).toBe("kind");
  });
});

describe("Settings → Projects", () => {
  const registry: SettingCategoryView[] = [{ id: "statuses", label: "Statuses", description: "", scope: "workspace", editor: "statuses", order: 10 }];

  it("is a workspace section only while the experiment is on", () => {
    expect(withShellCategories(registry).map((c) => c.id)).not.toContain("projects");
    const on = withShellCategories(registry, { unifiedWorkflow: true });
    expect(on.find((c) => c.id === "projects")).toMatchObject({ scope: "workspace", label: "Projects" });
    expect(settingsIcon("projects")).not.toBe(settingsIcon("unknown-section"));
  });
});

describe("List and Graph are one page", () => {
  it("share Tasks' filters while the experiment is on, and keep their own without it", () => {
    expect(filterScopeView("graph", true)).toBe("tree");
    expect(filterScopeView("graph", false)).toBe("graph");
    expect(filterScopeView("tree", true)).toBe("tree");
    expect(filterScopeView("milestones", true)).toBe("milestones");
  });

  it("call a List ↔ Graph move a lens switch only with the experiment on", () => {
    expect(isTasksLensSwitch("tree", "graph", true)).toBe(true);
    expect(isTasksLensSwitch("graph", "tree", true)).toBe(true);
    expect(isTasksLensSwitch("tree", "graph", false)).toBe(false);
    expect(isTasksLensSwitch("tree", "tree", true)).toBe(false);
    expect(isTasksLensSwitch("tree", "attention", true)).toBe(false);
  });

  it("let the Graph lens read the checked rows without taking them", () => {
    keepCheckedRows("acme", new Set(["a"]));
    expect([...peekCheckedRows("acme")]).toEqual(["a"]);
    expect([...peekCheckedRows("beta")]).toEqual([]);
    expect([...takeCheckedRows("acme")]).toEqual(["a"]);
    expect([...peekCheckedRows("acme")]).toEqual([]);
  });

  it("keep the list's checked rows for its own workspace, once", () => {
    keepCheckedRows("acme", new Set(["a", "b"]));
    expect([...takeCheckedRows("beta")]).toEqual([]);
    keepCheckedRows("acme", new Set(["a", "b"]));
    expect([...takeCheckedRows("acme")]).toEqual(["a", "b"]);
    expect([...takeCheckedRows("acme")]).toEqual([]);
    keepCheckedRows("acme", new Set(["a"]));
    forgetCheckedRows();
    expect([...takeCheckedRows("acme")]).toEqual([]);
  });
});
