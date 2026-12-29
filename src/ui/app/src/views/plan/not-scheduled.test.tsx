/**
 * Not scheduled (Features, unified workflow): open work only, never anything shipped. On the
 * Roadmap In progress and Shaped, five rows each, and View all with the one count both pages
 * print; the full view its buckets as `PlanSection`s, Not started, Quiet and In a milestone
 * folded until opened, and checkboxes for the bulk move.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { feature, horizon, idea, kitOf, planOf, shippedFeature } from "./fixtures";
import { NotScheduledPreview, NotScheduledView, notScheduledWords } from "./NotScheduledView";
import { notScheduledBuckets } from "./roadmap-model";

const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const plan = planOf({
  horizons: [horizon("now")],
  ideas: Array.from({ length: 7 }, (_, n) => idea(`s${n}`, { title: `Shaped ${n}`, horizonId: null })),
  features: [
    ...Array.from({ length: 6 }, (_, n) => feature(`p${n}`, { title: `Started ${n}`, horizonId: null })),
    feature("ns", { title: "Untouched", horizonId: null, state: "not_started", doneLeaves: 0, percent: 0 }),
    feature("ms", { title: "Promised", horizonId: null, milestone: { id: "m", identifier: "ACM-M", title: "Beta" } }),
    feature("rs", { title: "Spike", horizonId: null, researchOnly: true }),
    shippedFeature("done", "2026-12-01T00:00:00.000Z", { title: "Already shipped", horizonId: null }),
  ],
});

describe("Not scheduled on the Roadmap", () => {
  it("shows In progress and Shaped, five rows each, and View all with every open top-level feature", () => {
    const html = renderToStaticMarkup(<NotScheduledPreview kit={kitOf(plan)} />);
    const total = notScheduledBuckets(plan).totalOpen;
    expect(total).toBe(15);
    expect(text(html)).toContain(`View all ${total}`);
    expect(html.match(/data-plan-feature-row=/g)).toHaveLength(10);
    // The headings count all of each group; the capped ones end with a link to the rest.
    expect(html).toMatch(/data-plan-phase="inProgress"[\s\S]*?<span class="tabular-nums">6<\/span>/);
    expect(html).toMatch(/data-plan-phase="shaped"[\s\S]*?<span class="tabular-nums">7<\/span>/);
    expect(text(html)).toContain("1 more in progress →");
    expect(text(html)).toContain("2 more shaped →");
    expect(html).not.toContain("Already shipped");
    expect(html).not.toContain("Spike");
    expect(notScheduledWords(notScheduledBuckets(plan))).toBe("6 in progress · 7 shaped · 1 not started · 1 in a milestone");
  });
});

describe("all of Not scheduled", () => {
  it("draws its buckets as sections, the last three folded, with a checkbox on every row", () => {
    const html = renderToStaticMarkup(<NotScheduledView kit={kitOf(plan)} onBack={() => {}} />);
    expect([...html.matchAll(/data-plan-section="(ns:[a-zA-Z]+)"/g)].map((m) => m[1])).toEqual(["ns:inProgress", "ns:shaped", "ns:notStarted", "ns:inMilestone"]);
    expect(html).not.toContain("Untouched");
    expect(html).not.toContain("Promised");
    expect(html.match(/data-plan-pick=/g)).toHaveLength(13);
    expect(text(html)).toContain("Include research (1)");
    expect(html).not.toContain("Already shipped");
  });

  it("finds rows by its own search and unfolds what it finds", () => {
    const html = renderToStaticMarkup(<NotScheduledView kit={kitOf(plan)} onBack={() => {}} embedded={{ query: "untouched" }} />);
    expect(html).toContain("Untouched");
    expect(html).not.toContain("Started 1");
  });
});

describe("Not scheduled on the Roadmap while filtering", () => {
  it("shows every match, in every bucket and uncapped, with no View all of the rest", () => {
    const html = renderToStaticMarkup(<NotScheduledPreview kit={kitOf(plan, { filtering: true, text: "un" })} />);
    // "Untouched" is Not started, a bucket the Roadmap otherwise leaves to the full view.
    expect(html).toContain("Untouched");
    expect(html).not.toContain("data-plan-ready-more");
    const all = renderToStaticMarkup(<NotScheduledPreview kit={kitOf(plan, { filtering: true, text: "" })} />);
    expect(all.match(/data-plan-feature-row=/g)).toHaveLength(15);
  });
});
