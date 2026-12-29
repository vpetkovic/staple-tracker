/**
 * Moving features (plan-board.tsx): what a row may move to, one bulk-schedule write for ideas and
 * plain epics alike, the notice it leaves with each refusal named, and Undo, which puts each
 * record back on the horizon it was on (`horizonId`, never `carriedBy`).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OfferedAction } from "@/lib/plan-types";
import { feature, horizon, idea, kitOf, planOf } from "./fixtures";
import { canMove, horizonIdOf, moveRows, readPlanSub, withPlanSub, type SendResult } from "./plan-board";
import type { Notice } from "./PlanNotice";
import { unifiedSection } from "./roadmap-model";
import { RoadmapBoard } from "./HorizonsLens";

const schedule: OfferedAction = { id: "schedule", label: "Schedule", who: "person" };
const plan = planOf({
  horizons: [horizon("now", { name: "Now" }), horizon("next", { name: "Next" })],
  ideas: [
    idea("a", { title: "Inherits Now", horizonId: null, carriedBy: "now", actions: [schedule] }),
    idea("b", { title: "Set on Now", horizonId: "now", actions: [schedule] }),
  ],
  features: [feature("e", { title: "Epic on Now" }), feature("held", { title: "Finished epic", actions: [{ ...schedule, disabledReason: "It finished on Now." }] })],
});
const rows = Object.fromEntries(unifiedSection(plan, "now").map((row) => [row.title, row]));

describe("what a row may move to", () => {
  it("lets an idea and a plain epic move where their offered schedule allows, never where they are, never held back", () => {
    expect(canMove(rows["Set on Now"]!, "next")).toBe(true);
    expect(canMove(rows["Set on Now"]!, "now")).toBe(false);
    expect(canMove(rows["Epic on Now"]!, "next")).toBe(true);
    expect(canMove(rows["Epic on Now"]!, null)).toBe(true);
    expect(canMove(rows["Finished epic"]!, "next")).toBe(false);
  });

  it("reads the stored horizon, not the one it inherits", () => {
    expect(horizonIdOf(rows["Inherits Now"]!)).toBeNull();
    expect(horizonIdOf(rows["Epic on Now"]!)).toBe("now");
  });
});

describe("a move and its undo", () => {
  it("sends one bulk-schedule for ideas and plain epics, names each refusal, and undoes onto each one's own horizonId", async () => {
    const sent: Array<[string, Record<string, unknown>]> = [];
    const notices: Array<Notice | null> = [];
    const send = async (verb: string, body: Record<string, unknown>): Promise<SendResult | null> => {
      sent.push([verb, body]);
      return { plan, idea: null, moved: ["a", "e"], refused: verb === "bulk-schedule" && body.horizonId === "next" ? [{ ref: "b", message: "It is shipped." }] : [] };
    };
    await moveRows(send, plan, [rows["Inherits Now"]!, rows["Set on Now"]!, rows["Epic on Now"]!], "next", (notice) => notices.push(notice));
    expect(sent[0]).toEqual(["bulk-schedule", { refs: ["a", "b", "e"], horizonId: "next" }]);
    const notice = notices[0]!;
    expect(notice.text).toBe("Moved 2 features to Next. 1 could not move.");
    expect(notice.detail).toEqual(["Set on Now: It is shipped."]);
    notice.actions!.find((action) => action.id === "undo")!.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The idea inherited Now, so it goes back to no horizon of its own; the epic back onto Now.
    expect(sent.slice(1)).toEqual([
      ["bulk-schedule", { refs: ["a"], horizonId: null }],
      ["bulk-schedule", { refs: ["e"], horizonId: "now" }],
    ]);
  });
});

describe("dragging a row", () => {
  it("marks only the sections the dragged row may move to", () => {
    const html = renderToStaticMarkup(<RoadmapBoard kit={kitOf(plan, { dragging: rows["Epic on Now"]! })} />);
    expect(html).toContain("data-plan-drop-rail");
    expect(html).toMatch(/data-plan-drop-target="next" data-plan-drop="allowed"/);
    expect(html).toMatch(/data-plan-drop-target="now" data-plan-drop="refused"/);
    expect(html).toMatch(/data-plan-section="ACM-next" data-plan-drop="allowed"/);
  });
});

describe("the sub-view's address", () => {
  it("names History or Not scheduled in plan-sub, and the Roadmap by its absence", () => {
    expect(readPlanSub("?view=plan&plan-sub=history")).toBe("history");
    expect(readPlanSub("?plan-sub=not-scheduled")).toBe("not-scheduled");
    expect(readPlanSub("?plan-sub=elsewhere")).toBeNull();
    const there = withPlanSub("http://x/?view=plan&plan-lens=horizons", "history");
    expect(there).toBe("http://x/?view=plan&plan-lens=horizons&plan-sub=history");
    expect(withPlanSub(there, null)).toBe("http://x/?view=plan&plan-lens=horizons");
  });
});
