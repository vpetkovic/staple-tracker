/**
 * THE PAGE CONTROLS WITH THE UNIFIED WORKFLOW OFF, byte for byte. The shell's header and
 * toolbar, the quick-filter strip, Mine | All, Features' (Plan's) bar and Milestones' toolbar are
 * rendered at a phone's width and a desk's with the experiment off, and the markup is pinned in
 * the snapshot file beside this test. The snapshot was written from the code before the
 * one-line page controls existed, so a change here is a flag-off regression, not a refresh.
 *
 * ONE DELIBERATE CHANGE, under both flag states: Mine | All left its own row under the toolbar.
 * It is now the compact switch that leads the filter line (the desk Toolbar's lead slot, the
 * phone strip's lead), drawn only when Mine would hide something, so the shell's chrome carries
 * an empty lead slot and the old `MineToggle` row's snapshot is gone. The switch itself is
 * pinned below as the same markup with the experiment on and off.
 * Invented workspaces only.
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/AppShell";
import { FilterChipStrip } from "@/components/filters/FilterChips";
import { MineHiddenLine, MineSwitch } from "@/components/members/MineToggle";
import { Tabs } from "@/components/ui/tabs";
import { AttentionContext } from "@/lib/attention";
import type { HorizonData, IdeaData, PlanData } from "@/lib/plan-types";
import { SessionContext, type StapleSession, type ViewName } from "@/lib/session";
import { fakeSession } from "@/views/fake-session";
import { listRow } from "@/views/milestones/fixtures";
import { MilestonesOutline } from "@/views/milestones/MilestonesOutline";
import { AddHorizon, FoldAll, HorizonsBoard } from "@/views/plan/HorizonsLens";
import { PlanBar } from "@/views/plan/PlanView";
import type { Lens } from "@/views/plan/plan-model";

const noop = () => {};
const NO_ATTENTION = { data: { rows: [], workspaces: [], failed: [], now: "2026-12-10T12:00:00.000Z" }, error: undefined, loading: false, reload: noop };
/** The experiment off, said both ways a page can hear it: a map without it, and a map with it false. */
const OFF = [undefined, { computer: { unifiedWorkflow: false }, workspaces: {} }] as const;

const globals = globalThis as { window?: unknown };
const previousWindow = globals.window;
afterEach(() => {
  globals.window = previousWindow;
});

function at(width: number, node: ReactElement, over: Partial<StapleSession> = {}): string {
  globals.window = {
    matchMedia: (query: string) => {
      const min = /min-width:\s*(\d+)px/.exec(query);
      const max = /max-width:\s*(\d+)px/.exec(query);
      return { matches: min ? width >= Number(min[1]) : max ? width <= Number(max[1]) : false, addEventListener: noop, removeEventListener: noop };
    },
    location: { search: "", href: "http://localhost/" },
  };
  return renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession({ ws: "acme", workspaces: [{ slug: "acme", prefix: "APP" }], ...over })}>
      <AttentionContext value={NO_ATTENTION}>{node}</AttentionContext>
    </SessionContext.Provider>,
  );
}

function idea(id: string, extra: Partial<IdeaData> = {}): IdeaData {
  return {
    underway: false, activeWork: null, moving: false, lastActivityAt: "2026-01-01T00:00:00.000Z",
    id, identifier: null, number: null, promoted: false, kind: "idea", title: `Idea ${id}`, description: null, briefLine: null,
    maturity: "shaped", stage: "scheduled", parentId: null, horizonId: "now", planned: { start: "2026-11-01", target: "2026-12-15" },
    baseline: null, rank: 0, links: [], explorations: [], missingLinks: [], linkCount: 0, resolvedLinks: 0,
    units: { done: 0, open: 0, planned: 0, total: 0 }, unsized: false, own: { done: 0, open: 0, planned: 0, total: 0 }, umbrella: false,
    carriedBy: "now", nextStep: null, shapeProposal: null, progress: null, percent: null, actual: { start: null, end: null, forecastEnd: null },
    late: false, notStarted: false, delivered: null, childIds: [], openQuestions: 0, planIncomplete: [],
    completeness: { starred: 0, starredTotal: 3, filled: 0, total: 10 }, dependsOn: [], blockedBy: [], heldBy: null, state: "shaped", actions: [],
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", ...extra,
  };
}
const NOW_HORIZON: HorizonData = {
  openWork: 0, held: 0, queued: false, archived: false, effectivelyArchived: false, reopened: false, shippedAt: null,
  id: "now", identifier: "APP-1", name: "Now", date: "2027-03-05", rank: 1, status: "todo", shipped: false, memberCount: 2, ideaCount: 2,
  lateCount: 1, notStartedCount: 0, shippedCount: 0, units: { done: 1, open: 1, planned: 1, total: 3 }, unsizedCount: 0,
  records: { leaves: 2, shipped: 0, started: 1, shaped: 1, exploring: 0, raw: 0, parentCount: 0 }, progress: 0.33, percent: 33, complete: false,
  runMode: null, goal: [], awaitingApproval: false, late: true, state: "active", actions: [], planSteps: [], needsYou: 0,
};
const PLAN: PlanData = {
  enabled: true,
  today: "2026-11-25",
  horizons: [NOW_HORIZON],
  ideas: [idea("cards", { title: "Gift cards", state: "started", stage: "started", late: true, percent: 40 }), idea("raw", { title: "Dark charts", maturity: "raw", stage: "raw", state: "raw", carriedBy: null, horizonId: null, planned: { start: null, target: null } })],
};

const bar = (lens: Lens) => (
  <Tabs value={lens}>
    <PlanBar
      lens={lens}
      plan={PLAN}
      focus="all"
      onFocus={noop}
      text=""
      onText={noop}
      onCapture={async () => true}
      onImport={async () => true}
      onPlanFiles={noop}
      onViewIdeas={noop}
      tools={
        lens === "horizons" ? (
          <>
            <FoldAll plan={PLAN} folded={{}} onFold={noop} filtering={false} />
            <AddHorizon write={async () => true} />
          </>
        ) : null
      }
    />
  </Tabs>
);
const MILESTONES = [
  listRow({ milestone: { id: "m1", identifier: "APP-30", title: "Beta launch", state: "active" } }),
  listRow({ milestone: { id: "m2", identifier: "APP-31", title: "Spring cut", state: "done", status: "done", closedAt: "2026-08-01T00:00:00Z" } }),
];

const VIEWS: ViewName[] = ["tree", "graph", "plan", "milestones"];

/** What the shell draws above the view: from the content frame (after the rail) to the view's `<main>`. */
const chrome = (markup: string) => markup.slice(markup.indexOf("data-content-frame"), markup.indexOf("<main"));

/** Each surface, with no labs map (a server from before the experiment) and with the map saying off: the same markup. */
function offBothWays(draw: (over: Partial<StapleSession>) => string): string {
  const [none, off] = OFF.map((labs) => draw(labs ? { labs } : {}));
  expect(off).toBe(none);
  return none!;
}

describe("with the unified workflow off", () => {
  // The snapshots were written on this day; the Milestones index words its due line from today ("46 days ago").
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T12:00:00.000Z"));
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  for (const width of [390, 1440]) {
    it(`draws the shell's header and toolbar as before on every page, ${width}px`, () => {
      for (const view of VIEWS) {
        expect(offBothWays((over) => chrome(at(width, <AppShell><div data-the-view /></AppShell>, { ...over, view })))).toMatchSnapshot(`shell ${view} ${width}`);
      }
    });

    it(`draws Plan's bar, its Horizons board, the quick filters and Mine | All as before, ${width}px`, () => {
      for (const lens of ["ideas", "horizons", "timeline"] as const) expect(offBothWays((over) => at(width, bar(lens), { ...over, view: "plan" }))).toMatchSnapshot(`plan bar ${lens} ${width}`);
      expect(offBothWays((over) => at(width, <HorizonsBoard plan={PLAN} write={async () => true} onOpen={noop} selected={null} />, { ...over, view: "plan" }))).toMatchSnapshot(`horizons board ${width}`);
      expect(offBothWays((over) => at(width, <FilterChipStrip rows={[]} state={fakeSession().filters} onChange={noop} />, over))).toMatchSnapshot(`quick filters ${width}`);
      // Mine | All is one control under either flag state: the experiment changes nothing about it.
      const hidden = [{ memberId: "m-jo", name: "jo", count: 2 }];
      const mineSwitch = (over: Partial<StapleSession>) => at(width, <MineSwitch mine onChange={noop} hidden={hidden} />, over);
      expect(offBothWays(mineSwitch)).toBe(mineSwitch({ labs: { computer: { unifiedWorkflow: true }, workspaces: {} } }));
      const hiddenLine = (over: Partial<StapleSession>) => at(width, <MineHiddenLine hidden={hidden} onShowAll={noop} />, over);
      expect(offBothWays(hiddenLine)).toBe(hiddenLine({ labs: { computer: { unifiedWorkflow: true }, workspaces: {} } }));
    });

    it(`draws the Milestones index's toolbar as before, ${width}px`, () => {
      expect(offBothWays((over) => at(width, <MilestonesOutline workspace="acme" rows={MILESTONES} effective={[]} queueRevision={1} onAuthError={noop} />, { ...over, view: "milestones" }))).toMatchSnapshot(`milestones ${width}`);
    });
  }
});
