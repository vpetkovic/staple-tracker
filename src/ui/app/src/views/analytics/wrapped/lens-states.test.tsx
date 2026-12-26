/** The lens in each state it can be in, as markup. What moves it between them is in `wrapped-live.test.ts`. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext, type StapleSession } from "@/lib/session";
import { settlePlace, askedPlace, type Known } from "./address";
import { wrappedSample } from "./fixtures";
import type { WrappedReport } from "./types";
import { hasAllEdition, queryOf, type WrappedState } from "./use-wrapped";
import { hasStory, WrappedFilters, WrappedLens } from "./WrappedLens";

const known: Known = { years: [{ year: 2026, done: 5, complete: false }, { year: 2025, done: 9, complete: true }], workspaces: [{ slug: "staple", prefix: "STA" }, { slug: "flagship", prefix: "FLG" }], all: true };
const placeOf = (search: string) => settlePlace(askedPlace(search), known)!;
const state = (over: Partial<WrappedState>): WrappedState => ({ known, place: placeOf(""), change: () => {}, report: null, stale: false, busy: false, error: null, retry: () => {}, ...over });
const lens = (over: Partial<WrappedState>) => renderToStaticMarkup(<SessionContext value={{ mode: "hub", workspaces: [] } as unknown as StapleSession}><WrappedLens wrapped={state(over)} compact={false} /></SessionContext>);
const report = wrappedSample({ edition: "overall", year: 2026, workspace: "" });
const nothing = (over: Partial<WrappedReport["now"]> = {}): WrappedReport => ({ ...report, now: { done: 0, created: 0, epicsDone: 0, bugsFixed: 0, agentHours: 0, activeDays: 0, ...over } });

describe("the lens", () => {
  it("waits for the years, then for the report", () => {
    for (const over of [{ known: null, place: null }, {}]) {
      expect(lens(over)).toContain("Loading the year in review");
      expect(lens(over)).not.toContain("data-wrapped=");
    }
  });

  it("says what went wrong and offers another try", () => {
    const html = lens({ error: new Error("The database is locked.") });
    expect(html).toContain("The year in review could not be loaded");
    expect(html).toContain("The database is locked.");
    expect(html).toContain("Try again");
  });

  it("says there is nothing yet on a tracker with no year", () => {
    expect(lens({ known: { ...known, years: [] }, place: null })).toContain("Nothing to wrap up yet");
  });

  it("says so for a year with nothing finished, and points at one that has something", () => {
    const html = lens({ report: nothing() });
    expect(html).toContain("No ticket was finished in 2026 so far.");
    expect(html).toContain("See 2025");
    const own = lens({ report: { ...nothing(), edition: "workspace", workspace: { slug: "staple", prefix: "STA" }, period: { ...report.period, complete: true } } });
    expect(own).toContain("No ticket was finished in staple in 2026.");
    // The hub has another year; this workspace does not.
    expect(lens({ report: { ...nothing(), activeYears: [2026] } })).not.toContain("See 2025");
    // Agents worked and finished nothing: that is a story of its own.
    expect(lens({ report: nothing({ agentHours: 12 }) })).toContain("See your year in AI");
    expect(hasStory({ ...nothing({ agentHours: 12 }), edition: "ai" })).toBe(true);
  });

  it("keeps the last report, dimmed, while another is read", () => {
    const html = lens({ report, stale: true });
    expect(html).toMatch(/opacity-60" data-stale=""/);
    expect(html).toContain('data-chapter="cover"');
    expect(lens({ report })).not.toContain("data-stale");
  });
});

describe("its filters", () => {
  const filters = (over: Partial<Parameters<typeof WrappedFilters>[0]>) => renderToStaticMarkup(<WrappedFilters known={known} place={placeOf("")} onChange={() => {}} compact={false} {...over} />);
  it("hold their place while the years are read, and are not there with no year to choose", () => {
    expect(filters({ known: null, place: null }).match(/data-wrapped-filter-loading/g)).toHaveLength(2);
    expect(filters({ place: null })).toBe("");
    expect(filters({ place: placeOf("?edition=workspace&workspace=flagship&year=2025") })).toMatch(/aria-label="Edition: flagship".*aria-label="Year: 2025"/);
  });
});

describe("what is asked", () => {
  it("is the hub, or the one workspace the edition is about", () => {
    expect(queryOf(placeOf("?edition=workspace&workspace=flagship"), "UTC")).toEqual({ year: 2026, edition: "workspace", scope: "flagship", tz: "UTC" });
    expect(queryOf(placeOf("?edition=ai&year=2025"), "UTC")).toEqual({ year: 2025, edition: "ai", scope: "hub", tz: "UTC" });
  });

  it("has an edition for everything only where there is more than one workspace", () => {
    const { workspaces } = known;
    expect(hasAllEdition({ mode: "hub", workspaces: [...workspaces] })).toBe(true);
    expect(hasAllEdition({ mode: "hub", workspaces: workspaces.slice(0, 1) })).toBe(false);
    expect(hasAllEdition({ mode: "workspace", workspaces: [...workspaces] })).toBe(false);
  });
});
