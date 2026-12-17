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
import { MineSwitch } from "@/components/members/MineToggle";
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
    expect(html).toMatch(/aria-pressed="true" data-mine-option="mine"/);
    expect(html).toMatch(/aria-pressed="false" aria-label="All, 2 assigned to jo hidden" title="2 assigned to jo hidden · show all" data-mine-option="all" data-mine-hidden="2"/);
    expect(html).toContain('<span class="text-caption tabular-nums text-text-tertiary">2</span>');
    // Under All nothing is hidden, so nothing is said.
    expect(draw(<MineSwitch mine={false} onChange={noop} hidden={hidden} />)).not.toContain("data-mine-hidden");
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
