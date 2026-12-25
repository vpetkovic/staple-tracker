/**
 * Where a ticket is in its flow, on its row: drawn only for a row the server gave a place, last of the
 * signals, one width at every stage of a flow, and never more than an addition to the row there was.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RowFlow } from "../../../../../core/flow-rows";
import { resolveTaskListConfig, type TaskListPreset } from "./config";
import { row } from "./fixtures";
import { flatRow, type TaskRow } from "./model";
import { rowPlan } from "./row-layout";
import { TaskRowLine, sameRowLineProps } from "./TaskRowLine";

const stages = ["Build", "Checks", "Review", "Approval"];
const at = (index: number, over: Partial<RowFlow> = {}): RowFlow => ({
  id: "f1", name: "Build and review", stages, state: "working", stage: { id: stages[index - 1]!.toLowerCase(), name: stages[index - 1]!, kind: "agent" },
  place: { index, count: 4 }, round: 1, cap: 3, version: { id: "v2", number: 2 }, newer: null, heldBy: "claude", waitsOn: null, ...over,
});
const pullRequest = { providerId: "github", number: 318, state: "open", url: "https://example.com/318" };
const line = (flow?: RowFlow): TaskRow => flatRow({ ...row({ identifier: "APP-12", title: "Export the report", labels: ["core"], assignee: "sam" }), pullRequests: [pullRequest] as never, ...(flow ? { flow } : {}) });
const props = (source: TaskRow, width: number, preset: TaskListPreset = "tree") => ({
  row: source, config: resolveTaskListConfig(preset, { plan: rowPlan(width), desk: width >= 768 }), semantics: "grid" as const, now: new Date("2026-12-11T14:00:00.000Z"), onOpen: () => {},
});
const draw = (source: TaskRow, width: number, preset?: TaskListPreset): string => renderToStaticMarkup(<TaskRowLine {...props(source, width, preset)} />);
const CUE = /<button[^>]*data-testid="flow-cue".*?<\/button>/s;
const words = (markup: string) => (CUE.exec(markup)?.[0] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const WIDTHS = [1600, 1440, 1024, 768, 480, 390, 360];

describe("the row's flow cue", () => {
  it("is an element more on a row with a place, and the row is otherwise as it was", () => {
    for (const width of WIDTHS) {
      const plain = draw(line(), width);
      expect(plain, `${width}`).not.toContain("flow");
      expect(draw(line(at(1)), width).replace(CUE, ""), `${width}`).toBe(plain);
    }
  });

  it("comes last of the signals, after the pull request, and has its slot where that has gone", () => {
    const desk = draw(line(at(1)), 1440);
    expect(desk.indexOf('data-testid="pr-badge"')).toBeGreaterThan(0);
    expect(desk.indexOf('data-testid="pr-badge"')).toBeLessThan(desk.indexOf('data-testid="flow-cue"'));
    expect(desk).toMatch(/data-testid="flow-cue"(?:(?!<\/button>).)*<\/button><\/span>/s);
    expect(draw(line(at(1)), 390)).not.toContain('data-testid="pr-badge"');
    expect(draw(line(at(1)), 390)).toContain('data-testid="flow-cue"');
  });

  it("drops the stage's name and the version below 1024, and keeps the track and the round to 360", () => {
    const older = at(3, { round: 2, newer: { id: "v3", number: 3 } });
    expect(Object.fromEntries(WIDTHS.map((width) => [width, words(draw(line(older), width))]))).toEqual({
      1600: "Review r2 v2", 1440: "Review r2 v2", 1024: "Review r2 v2", 768: "r2", 480: "r2", 390: "r2", 360: "r2",
    });
    expect(draw(line(older), 360).match(/data-pip="\w+"/g)).toEqual(['data-pip="passed"', 'data-pip="passed"', 'data-pip="at"', 'data-pip="ahead"']);
  });

  it("holds room for the widest stage and the round, so it is one width at every stage", () => {
    const shape = (flow: RowFlow) => {
      const markup = CUE.exec(draw(line(flow), 1440))![0];
      return [/data-among="([^"]*)"/.exec(markup)?.[1], markup.includes("staple-flow-round-room"), markup.match(/data-pip=/g)!.length];
    };
    expect(shape(at(1))).toEqual([stages.join("\n"), true, 4]);
    for (const flow of [at(2), at(4, { state: "needs_you", waitsOn: "sam" }), at(1, { round: 2 })]) expect(shape(flow)).toEqual(shape(at(1)));
    // One that never goes back has no round to show.
    expect(shape(at(1, { cap: 1 }))[1]).toBe(false);
  });

  it("says itself in full to a reader who does not see it, and marks the round at the cap", () => {
    const markup = draw(line(at(1, { round: 3 })), 360);
    expect(markup).toContain('aria-label="Flow: Build and review, Build, stage 1 of 4, round 3 of 3, claude is working"');
    expect(markup).toContain('data-at-cap=""');
    expect(draw(line(at(1, { round: 2 })), 360)).not.toContain("data-at-cap");
  });

  it("is not in a list of options, which has no room for a control in a row", () => {
    expect(draw(line(at(1)), 1440, "popup")).not.toContain("flow-cue");
  });

  it("draws the row again when its place changes, and not when a poll brings the same", () => {
    const same = props(line(at(1)), 1440);
    expect(sameRowLineProps(same, { ...same, row: line(at(1)) })).toBe(true);
    expect(sameRowLineProps(same, { ...same, row: line(at(2)) })).toBe(false);
    expect(sameRowLineProps(same, { ...same, row: line() })).toBe(false);
  });
});
