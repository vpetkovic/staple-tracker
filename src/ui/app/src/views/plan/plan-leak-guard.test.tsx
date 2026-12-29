/**
 * THE LEAK GUARD: the parts Features shares with the drawer, the feature page and Milestones
 * (`PlanTree`, `HorizonSummary`, `SegmentedBar`, `StateGlyph`, the drawer's `HorizonPlanTree`)
 * and Plan's Horizons lens with the Labs flag off, drawn without any opt-in prop. Their markup is
 * pinned by snapshots recorded from the code before the Features redesign: a new Features look
 * that leaked into any of them shows here as a diff.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HorizonPlanTree } from "@/detail/PlanActions";
import { horizon, idea, planOf } from "./fixtures";
import { HorizonsBoard } from "./HorizonsLens";
import { PlanTree } from "./PlanTree";
import { HorizonSummary, SegmentedBar, StateGlyph } from "./plan-parts";
import { planTree } from "./plan-tree";

const units = (done: number, open: number, planned: number) => ({ done, open, planned, total: done + open + planned });
const shipped = { start: "2026-11-01", end: "2026-12-01", forecastEnd: null };
const plan = planOf({
  horizons: [
    horizon("now", { name: "Now", identifier: "ACM-1", percent: 40, units: units(4, 5, 1), memberCount: 6, lateCount: 1, needsYou: 1, shippedCount: 2, records: { leaves: 5, shipped: 2, started: 1, shaped: 1, exploring: 1, raw: 0, parentCount: 1 } }),
    horizon("done", { name: "Done", identifier: "ACM-2", shipped: true, state: "shipped", percent: 100, complete: true, units: units(3, 0, 0) }),
  ],
  ideas: [
    idea("p", { title: "Checkout", state: "started", percent: 40, units: units(4, 5, 1), own: units(0, 0, 0), childIds: ["a", "b", "c", "d"] }),
    idea("a", { title: "Cards", parentId: "p", state: "shipped", actual: shipped }),
    idea("b", { title: "Refunds", parentId: "p", state: "shipped", actual: shipped }),
    idea("c", { title: "Receipts", parentId: "p", late: true, openQuestions: 2 }),
    idea("d", { title: "Wallets", parentId: "p", state: "exploring", maturity: "exploring" }),
    idea("e", { title: "Audit log", state: "started", percent: 100, own: units(2, 0, 0), notStarted: true }),
    idea("f", { title: "Elsewhere", horizonId: "done", carriedBy: "done", state: "shipped", actual: shipped }),
  ],
});
const rows = planTree({ horizonId: "now", ideas: plan.ideas, horizons: plan.horizons });

describe("shared parts, with no opt-in prop", () => {
  it("PlanTree as the lens draws it", () => {
    expect(renderToStaticMarkup(<PlanTree rows={rows} opener={{ onOpen: () => {} }} drag menu={() => <button type="button">menu</button>} />)).toMatchSnapshot();
  });
  it("PlanTree as the drawer and Milestones draw it", () => {
    expect(renderToStaticMarkup(<PlanTree rows={rows} opener={{ workspace: "acme" }} label="Ideas on Now" />)).toMatchSnapshot();
  });
  it("HorizonSummary", () => {
    expect(renderToStaticMarkup(<HorizonSummary horizon={plan.horizons[0]!} today={plan.today} />)).toMatchSnapshot();
    expect(renderToStaticMarkup(<HorizonSummary horizon={plan.horizons[1]!} heading={null} risk={false} />)).toMatchSnapshot();
  });
  it("SegmentedBar", () => {
    expect(renderToStaticMarkup(<SegmentedBar units={units(4, 5, 1)} percent={40} complete={false} />)).toMatchSnapshot();
    expect(renderToStaticMarkup(<SegmentedBar units={units(3, 0, 0)} percent={100} complete={false} size="lg" />)).toMatchSnapshot();
  });
  it("StateGlyph, every state, with and without its word", () => {
    const states = ["raw", "exploring", "shaped", "started", "shipped", "dropped"] as const;
    expect(states.map((state) => renderToStaticMarkup(<StateGlyph state={state} percent={state === "started" ? 30 : null} />)).join("\n")).toMatchSnapshot();
    expect(states.map((state) => renderToStaticMarkup(<StateGlyph state={state} word />)).join("\n")).toMatchSnapshot();
  });
  it("the drawer's HorizonPlanTree", () => {
    expect(renderToStaticMarkup(<HorizonPlanTree workspace="acme" horizon={plan.horizons[0]!} ideas={plan.ideas} horizons={plan.horizons} risk />)).toMatchSnapshot();
  });
  it("Plan's Horizons lens with the flag off", () => {
    expect(renderToStaticMarkup(<HorizonsBoard plan={plan} write={async () => true} onOpen={() => {}} selected="c" />)).toMatchSnapshot();
  });
});
