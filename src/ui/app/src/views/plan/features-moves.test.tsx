/**
 * Moving features (plan-board.tsx): what a row may move to, one bulk-schedule write for ideas and
 * plain epics alike, the notice it leaves with each refusal named, and Undo, which puts each
 * record back on the horizon it was on (`horizonId`, never `carriedBy`).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { recordPageState, resetRecordPageForTests } from "@/lib/record-page";
import type { OfferedAction } from "@/lib/plan-types";
import { feature, horizon, idea, kitOf, planOf, shippedFeature } from "./fixtures";
import { canMove, horizonIdOf, liveRowsDeep, moveRows, planOpener, readPlanSub, withPlanSub, type SendResult } from "./plan-board";
import type { Notice } from "./PlanNotice";
import { liftOpenFromShipped, unifiedSection } from "./roadmap-model";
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

describe("where a row may not go", () => {
  it("never onto a horizon it is already carried on, nor for a row carried elsewhere", () => {
    // Inherits Now from no parent here, but the server says it is carried there: moving it there changes nothing.
    expect(canMove(rows["Inherits Now"]!, "now")).toBe(false);
    expect(canMove({ ...rows["Set on Now"]!, where: "on Next" }, "next")).toBe(false);
  });

  it("refuses a drop onto an archived horizon that reopened, and leaves it out of the rail", () => {
    const reopened = planOf({
      horizons: [horizon("now", { name: "Now" }), horizon("old", { name: "Old", archived: true, effectivelyArchived: false, reopened: true })],
      ideas: [idea("x", { title: "Back on Old", horizonId: "old", carriedBy: "old" })],
      features: [feature("e", { title: "Epic on Now" })],
    });
    const dragging = unifiedSection(reopened, "now")[0]!;
    const html = renderToStaticMarkup(<RoadmapBoard kit={kitOf(reopened, { dragging })} />);
    expect(html).toMatch(/data-plan-section="ACM-old" data-plan-drop="refused"/);
    expect(html).not.toContain('data-plan-drop-target="old"');
  });
});

describe("finishing a horizon", () => {
  it("moves every unfinished row on it, the parts under its rows too", () => {
    const deep = planOf({
      horizons: [horizon("now", { name: "Now" })],
      features: [feature("p", { title: "Platform" }), feature("c", { title: "Child", parentId: "p" }), feature("g", { title: "Grandchild", parentId: "c" }), shippedFeature("s", "2026-12-01T00:00:00.000Z", { title: "Done", parentId: "p" })],
    });
    const { live } = liftOpenFromShipped(unifiedSection(deep, "now"));
    expect(liveRowsDeep(live).map((row) => row.id)).toEqual(["p", "c", "g"]);
  });
});

describe("Undo after a move", () => {
  const archivedPlan = planOf({
    horizons: [horizon("now", { name: "Now" }), horizon("old", { name: "Old", archived: true, effectivelyArchived: false, reopened: true })],
    features: [feature("e", { title: "Back on Old", horizonId: "old" })],
  });
  const row = unifiedSection(archivedPlan, "old")[0]!;

  it("is not offered off an archived horizon, which takes no work back", async () => {
    const notices: Array<Notice | null> = [];
    await moveRows(async () => ({ plan: archivedPlan, idea: null, moved: ["e"], refused: [] }), archivedPlan, [row], "now", (notice) => notices.push(notice));
    expect(notices[0]!.text).toBe("Moved Back on Old to Now.");
    expect(notices[0]!.actions).toEqual([]);
  });

  it("names what could not be moved back", async () => {
    const notices: Array<Notice | null> = [];
    const send = async (_verb: string, body: Record<string, unknown>): Promise<SendResult> =>
      body.horizonId === "next" ? { plan, idea: null, moved: ["e"], refused: [] } : { plan, idea: null, moved: [], refused: [{ ref: "e", message: "Now is shipped." }] };
    await moveRows(send, plan, [rows["Epic on Now"]!], "next", (notice) => notices.push(notice));
    notices[0]!.actions!.find((action) => action.id === "undo")!.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notices.at(-1)).toMatchObject({ text: "1 feature could not be moved back.", detail: ["Epic on Now: Now is shipped."] });
  });
});

it("names work that stayed on its original milestone alongside refusals and Undo", async () => {
  const notices: Array<Notice | null> = [];
  await moveRows(async () => ({
    plan, idea: null, moved: ["a"], refused: [{ ref: "b", message: "Already shipped." }],
    stayedOnMilestone: [{ identifier: "APP-7", title: "Documentation", milestoneIdentifier: "APP-2", milestoneTitle: "Now" }],
  }), plan, [rows["Inherits Now"]!, rows["Set on Now"]!], "next", notice => notices.push(notice));
  expect(notices[0]?.detail).toEqual(["Set on Now: Already shipped.", "APP-7 stayed on Now (added directly)."]);
  expect(notices[0]?.actions?.[0]?.id).toBe("undo");
});

it("links direct work even with no features and offers Finish milestone when most features shipped", () => {
  const mixed = planOf({
    horizons: [horizon("now", { memberCount: 3, otherWorkCount: 0 }), horizon("next", { memberCount: 1, ideaCount: 0, otherWorkCount: 1 })],
    features: [feature("a"), shippedFeature("b", "2026-10-11"), shippedFeature("c", "2026-10-12")],
  });
  const html = renderToStaticMarkup(<RoadmapBoard kit={kitOf(mixed)} />);
  expect(html).not.toContain('data-plan-milestone-work="ACM-now"');
  expect(html).toContain("Other work · 1 item");
  expect(html).toContain('data-plan-open-milestone="ACM-now"');
  expect(html).toContain('title="Open milestone"');
  expect(html).toContain("Finish milestone…");
});

it("opens a Roadmap milestone at Work or Overview and keeps classic Plan in the drawer", () => {
  const calls: string[] = [];
  const session = { open: (ws: string, ref: string) => calls.push(`${ws}/${ref}`) };
  try {
    planOpener(session, "acme", plan, false)("now");
    expect(recordPageState()).toBeNull();
    const open = planOpener(session, "other", plan, true);
    open("a");
    expect(recordPageState()).toBeNull();
    open("now", { tab: "work" });
    expect(recordPageState()).toMatchObject({ tab: "work", crumb: { noun: "Milestones", workspace: "other", refs: ["ACM-now"] } });
    open("next");
    expect(recordPageState()?.tab).toBe("overview");
    expect(calls).toEqual(["acme/ACM-now", "other/I-ACM-a", "other/ACM-now", "other/ACM-next"]);
  } finally {
    resetRecordPageForTests();
  }
});
