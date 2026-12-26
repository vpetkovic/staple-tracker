/** The year-end cue's rules and its words. When it shows and goes away in a page is in `views/analytics/wrapped/wrapped-live.test.ts`. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sparkline, teaserWords, WrappedTeaserCard } from "@/components/wrapped/WrappedCue";
import type { WrappedPromoSummary } from "./analytics-api";
import { promoYear, seasonYear, teaserOf, type WrappedTeaser } from "./wrapped-promo";

const promo: WrappedPromoSummary = { year: 2026, state: "live", complete: false, from: "2026-01-01", to: "2026-12-20", done: 90, activeDays: 60, agentHours: 200, promoEligible: true, months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 15], streak: 12, workspacesActive: 2 };
const teaser: WrappedTeaser = teaserOf({ promo })!;

describe("whether there is a cue", () => {
  it("is the server's to say: none outside its season, and none for a year below its floor", () => {
    expect(teaserOf({ promo })).toEqual({ year: 2026, complete: false, done: 90, streak: 12, agentHours: 200, months: promo.months });
    expect(teaserOf({ promo: null })).toBeNull();
    expect(teaserOf({ promo: { ...promo, promoEligible: false } })).toBeNull();
  });

  it("is asked for round the season and at no other time of year", () => {
    const year = (month: number, day: number) => seasonYear(new Date(2026, month - 1, day, 12));
    expect([year(12, 13), year(12, 14), year(12, 15), year(12, 31)]).toEqual([null, 2026, 2026, 2026]);
    expect([year(1, 1), year(1, 31), year(2, 1), year(2, 2), year(7, 1)]).toEqual([2025, 2025, 2025, null, null]);
  });

  it("previews any year the address names, and nothing that is not one", () => {
    expect(["?wrappedPromo=2026", "?view=attention&wrappedPromo=2019", "", "?wrappedPromo=", "?wrappedPromo=soon", "?wrappedPromo=26", "?wrappedPromo=2026.5"].map(promoYear)).toEqual([2026, 2019, null, null, null, null, null]);
  });
});

describe("the card", () => {
  it("says the year's figures as a sentence, one of anything included", () => {
    expect(teaserWords(teaser)).toEqual({ lead: "90 tickets finished in 2026", rest: " so far, 12 days in a row at the longest" });
    expect(teaserWords({ ...teaser, complete: true, done: 1, streak: 1 })).toEqual({ lead: "1 ticket finished in 2026", rest: "" });
    expect(teaserWords({ ...teaser, done: 0, streak: 0 }).lead).toBe("Agents worked 200 h in 2026");
  });

  it("draws a year with nothing in it as twelve empty places", () => {
    const none = new Array<number>(12).fill(0);
    expect(sparkline(none)).toEqual(none.map(() => ({ height: 0, top: false })));
    expect(sparkline([5, 10, 0])).toEqual([{ height: 50, top: false }, { height: 100, top: true }, { height: 0, top: false }]);
    expect(renderToStaticMarkup(<WrappedTeaserCard teaser={{ ...teaser, months: none }} onOpen={() => {}} />)).not.toMatch(/NaN|Infinity/);
  });

  it("is no row of the Inbox: no list item, no checkbox, no unread mark", () => {
    const html = renderToStaticMarkup(<WrappedTeaserCard teaser={teaser} onOpen={() => {}} />);
    expect(html).toMatch(/^<aside aria-label="2026 Wrapped"/);
    expect(html).not.toMatch(/data-attention-row|role="(row|option|listitem|checkbox)"|<li|tabindex/i);
  });
});
