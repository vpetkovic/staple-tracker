/**
 * THE PAGE CONTROLS ON ONE LINE (unified workflow), the parts a string render can pin: Features'
 * bar leads with its lens and carries More for a phone, the quick-filter strip draws what leads it
 * before the chips, Milestones' toolbar puts Open | Shipped where its counts were, and Collapse all
 * on Features' line keeps its name when it is only an icon. The lines themselves are measured in a
 * real browser (test/ui-page-controls.test.ts); with the experiment off the markup is pinned by
 * page-controls-flag-off.test.tsx. Invented workspaces only.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FilterChipStrip } from "@/components/filters/FilterChips";
import { MineHiddenLine, MineSwitch } from "@/components/members/MineToggle";
import { Tabs } from "@/components/ui/tabs";
import type { HorizonData, PlanData } from "@/lib/plan-types";
import { SessionContext, type StapleSession } from "@/lib/session";
import { fakeSession } from "@/views/fake-session";
import { MilestonesToolbar } from "@/views/milestones/MilestonesToolbar";
import { FoldAll } from "@/views/plan/HorizonsLens";
import { PlanBar } from "@/views/plan/PlanView";
import type { Lens } from "@/views/plan/plan-model";
import { emptyFilters } from "@/lib/filters";

const noop = () => {};
const ON = { labs: { computer: { unifiedWorkflow: true }, workspaces: {} } } as Partial<StapleSession>;
const draw = (node: React.ReactNode) => renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ ws: "acme", ...ON })}>{node}</SessionContext.Provider>);

const HORIZON = {

  openWork: 0, held: 0, queued: false, archived: false, effectivelyArchived: false, reopened: false, shippedAt: null,
  id: "now", identifier: "APP-1", name: "Now", date: "2027-03-05", rank: 1, status: "todo", shipped: false, memberCount: 0, ideaCount: 0,
  lateCount: 0, notStartedCount: 0, shippedCount: 0, units: { done: 0, open: 0, planned: 0, total: 0 }, unsizedCount: 0,
  records: { leaves: 0, shipped: 0, started: 0, shaped: 0, exploring: 0, raw: 0, parentCount: 0 }, progress: 0, percent: 0, complete: false,
  runMode: null, goal: [], awaitingApproval: false, late: false, state: "active", actions: [], planSteps: [], needsYou: 0,
} as HorizonData;
const PLAN: PlanData = { enabled: true, today: "2026-11-25", horizons: [HORIZON], ideas: [] };

const bar = (lens: Lens, extra: Partial<Parameters<typeof PlanBar>[0]> = {}) =>
  draw(
    <Tabs value={lens}>
      <PlanBar lens={lens} plan={PLAN} focus="all" onFocus={noop} text="" onText={noop} onCapture={async () => true} onImport={async () => true} onViewIdeas={noop} onLens={noop} tools={null} {...extra} />
    </Tabs>,
  );

describe("Features' one line", () => {
  it("leads with the lens, has no tabs of its own and no portal, and offers More for a phone", () => {
    for (const lens of ["ideas", "horizons", "timeline"] as const) {
      const html = bar(lens);
      expect(html.indexOf('aria-label="Features views"'), lens).toBeGreaterThan(html.indexOf("data-plan-bar"));
      expect(html.indexOf('aria-label="Features views"'), lens).toBeLessThan(html.indexOf("data-plan-search-toggle"));
      expect(html, lens).not.toContain("data-plan-lens=");
      // More is drawn only under 620px of the page, and is the line's last control.
      expect(html, lens).toMatch(/<span class="contents @min-\[620px\]\/plan:hidden"><button[^>]*aria-label="More"[^>]*data-plan-more=""/);
      expect(html.slice(html.lastIndexOf("<button")), lens).toContain("data-plan-more");
      // Import waits in More under 620px of the page.
      expect(html, lens).toMatch(/<span class="contents @max-\[620px\]\/plan:hidden"><button[^>]*data-plan-import-open/);
    }
  });

  it("keeps + Horizon on the line from 900px only, and Collapse all at every width", () => {
    const fold = (icon: boolean) => <FoldAll plan={PLAN} folded={{}} onFold={noop} filtering={false} roadmap shrink={icon ? "icon" : true} />;
    const html = bar("horizons", { fold, horizonWrite: async () => true });
    expect(html).toMatch(/<span class="contents @max-\[900px\]\/plan:hidden"><button[^>]*data-plan-add-horizon/);
    expect(html).toMatch(/<button[^>]*aria-label="(Collapse|Expand) all"[^>]*data-plan-fold-all/);
    expect(html).toMatch(/<span class="@max-\[900px\]\/plan:hidden">(Collapse|Expand) all<\/span>/);
  });

  it("draws Collapse all as an icon alone beside a phone's page name, still named", () => {
    const html = draw(<FoldAll plan={PLAN} folded={{}} onFold={noop} filtering={false} roadmap shrink="icon" />);
    expect(html).toMatch(/<button[^>]*class="[^"]*size-8 px-0"[^>]*aria-label="(Collapse|Expand) all" data-plan-fold-all="true"><svg[^>]*>(<path[^>]*><\/path>)+<\/svg><\/button>/);
  });

  it("keeps the Show only pills on the line, out of More, with a 44px reach under a finger", () => {
    // A pill that is on stays drawn so it can be turned off, even with nothing to count.
    const html = bar("horizons", { focus: "late" });
    expect(html).toMatch(/role="group" aria-label="Show only"[^>]*><button[^>]*aria-pressed="true" data-plan-focus="late"/);
    expect(html).not.toContain("@max-[620px]/plan:hidden\"><button type=\"button\" aria-pressed");
    expect(html).toContain("pointer-coarse:before:-inset-y-[10px]");
    expect(html).not.toContain("data-plan-more-menu");
  });

  it("opens the filter over the line on a phone, not on a row of its own", () => {
    const html = bar("horizons", { text: "gift" });
    expect(html).toMatch(/data-plan-search-field=""/);
    expect(html).toContain("@max-[620px]/plan:absolute @max-[620px]/plan:inset-0");
    expect(html).not.toContain("@max-[620px]/plan:order-last");
  });
});

describe("the quick-filter strip's lead", () => {
  it("draws the lead before every chip, and nothing extra without one", () => {
    const strip = (lead?: React.ReactNode) => draw(<FilterChipStrip rows={[]} state={emptyFilters()} onChange={noop} lead={lead} />);
    const html = strip(<span data-the-lead="" />);
    expect(html.indexOf("data-the-lead")).toBeGreaterThan(html.indexOf("data-filter-chips"));
    expect(html.indexOf("data-the-lead")).toBeLessThan(html.indexOf("data-filter-preset"));
    expect(strip()).toBe(draw(<FilterChipStrip rows={[]} state={emptyFilters()} onChange={noop} />));
  });

  it("draws Mine | All as a 28px segmented control with 44px reach, All saying what Mine hides", () => {
    const hidden = [{ memberId: "m", name: "jo", count: 2 }];
    const html = draw(<MineSwitch mine onChange={noop} hidden={hidden} />);
    expect(html).toMatch(/role="group" aria-label="Whose work" data-mine-toggle="mine" data-mine-switch=""/);
    expect(html).toContain("h-7");
    expect(html).toContain("before:-inset-y-[11px]");
    expect(html).toMatch(/aria-pressed="true" title="[^"]*" data-mine-option="mine"/);
    expect(html).toMatch(/aria-pressed="false" aria-label="All, 2 assigned to jo hidden" title="2 assigned to jo hidden · show all" data-mine-option="all" data-mine-hidden="2"/);
    expect(html).toContain('All<span class="text-caption tabular-nums text-text-tertiary">+2</span>');
    expect(html).toContain('title="Yours to take: assigned to you, unassigned, or held by an agent" data-mine-option="mine"');
    // Two teammates: one total on All, and the name says both.
    const two = draw(<MineSwitch mine onChange={noop} hidden={[...hidden, { memberId: "k", name: "kim", count: 1 }]} />);
    expect(two).toContain('aria-label="All, 2 assigned to jo, 1 assigned to kim hidden"');
    expect(two).toContain(">+3</span>");
    // Under All nothing is hidden, so nothing is said.
    const all = draw(<MineSwitch mine={false} onChange={noop} hidden={hidden} />);
    expect(all).not.toContain("data-mine-hidden");
    expect(all).not.toContain("+2");
  });

  it("says under the list what Mine hid, in whole words, with a 44px Show all", () => {
    const line = (hidden: Array<{ memberId: string; name: string; count: number }>) => draw(<MineHiddenLine hidden={hidden} onShowAll={noop} />);
    const text = (html: string) => html.replace(/<[^>]+>/g, "");
    expect(text(line([{ memberId: "m", name: "jo", count: 2 }]))).toBe("2 tasks assigned to jo are hidden·Show all");
    expect(text(line([{ memberId: "m", name: "jo", count: 1 }]))).toBe("1 task assigned to jo is hidden·Show all");
    expect(text(line([{ memberId: "m", name: "jo", count: 2 }, { memberId: "k", name: "kim", count: 1 }]))).toBe("3 tasks assigned to jo (2) and kim (1) are hidden·Show all");
    expect(text(line([{ memberId: "a", name: "a", count: 1 }, { memberId: "b", name: "b", count: 1 }, { memberId: "c", name: "c", count: 2 }]))).toContain("4 tasks assigned to a (1), b (1), and c (2) are hidden");
    const html = line([{ memberId: "m", name: "jo", count: 2 }]);
    expect(html).toContain("data-mine-hidden-line");
    expect(html).toContain("text-label text-text-tertiary max-md:px-4 max-md:text-body");
    // 16px of line and 14px each way on a desk; 20px and 12px each way on a phone: 44px both.
    expect(html).toContain("before:-inset-y-[14px]");
    expect(html).toContain("max-md:before:-inset-y-3");
    expect(html).toContain("focus-ring");
    // Nothing hidden, no line.
    expect(line([])).toBe("");
  });
});

describe("the My tasks chip beside Mine | All", () => {
  const strip = (context: { me: string | null; meIsMember?: boolean }) =>
    draw(<FilterChipStrip rows={[]} state={{ ...emptyFilters(), dims: { assignee: context.me ? [context.me] : [] } }} onChange={noop} presetContext={{ statuses: [], kinds: [], ...context }} />);

  it("reads Assigned to me, with no Not me, when me is this machine's member", () => {
    const html = strip({ me: "vp", meIsMember: true });
    expect(html).toMatch(/data-filter-preset="mine" aria-pressed="true"[^>]*>.*Assigned to me</);
    expect(html).not.toContain("My tasks");
    expect(html).not.toContain("data-filter-not-me");
  });

  it("stays My tasks, with Not me, when the browser chose the name", () => {
    const html = strip({ me: "vp" });
    expect(html).toContain("My tasks");
    expect(html).not.toContain("Assigned to me");
    expect(html).toContain("Not vp?");
  });
});

describe("Milestones' toolbar line", () => {
  it("puts the lens where the counts were, and keeps the counts without one", () => {
    const foldAll = { action: "collapse" as const, disabled: false, onClick: noop };
    const withLens = draw(<MilestonesToolbar open={2} finished={1} foldAll={foldAll} slot={null} reach lead={<span data-the-lens="" />} />);
    expect(withLens).toContain("data-the-lens");
    expect(withLens).not.toContain("data-milestones-counts");
    expect(withLens.indexOf("data-the-lens")).toBeLessThan(withLens.indexOf("data-milestones-fold-all"));
    expect(draw(<MilestonesToolbar open={2} finished={1} foldAll={foldAll} slot={null} />)).toContain("2 open · 1 finished");
  });
});
