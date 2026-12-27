import { describe, expect, it } from "vitest";
import { STAPLE_DEFAULT_FLOW } from "../../../../../core/flows/staple-default";
import type { Flow, Position, StageBlock } from "../../../../../core/flows/model";
import { buildAndReview, label, oneLine, path, stage } from "../../../../../../test/flow-fixtures";
import { layoutFlow, outcomeLabel, placeStages, stageHeight, type FlowLayout } from "./flow-layout";

/** A flow whose stages nobody has placed, unless `at` says where. */
const placed = (flow: Flow, at: Readonly<Record<string, Position>> = {}): Flow => ({
  ...flow, stages: flow.stages.map(({ position: _, ...each }) => ({ ...each, ...(at[each.id] ? { position: at[each.id] } : {}) }) as StageBlock),
});
const where = (flow: Flow) => Object.fromEntries([...placeStages(flow)].map(([id, { x, y }]) => [id, [x, y]]));
const edge = ({ edges }: FlowLayout, from: string, to: string, line = "forward") => edges.find((each) => each.from === from && each.to === to && each.line === line)!;
const box = ({ stages }: FlowLayout, id: string) => stages.find((each) => each.id === id)!;
/** The numbers of a path, two to a point. */
const points = (drawn: string) => [...drawn.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => [Number(x), Number(y)] as const);

describe("where the stages go", () => {
  it("is one row in the flow's order, one column each", () => {
    expect(where(oneLine)).toEqual({ start: [0, 0], build: [192, 0], checks: [384, 0], review: [576, 0], approval: [768, 0], finished: [960, 0] });
  });

  it("raises a stage that is only reached on a condition above the gap it branches from", () => {
    const flow = placed(buildAndReview);
    expect(where(flow)).toMatchObject({ build: [192, 0], checks: [384, 0], security: [288, -152], approval: [576, 0], finished: [768, 0] });
    const laid = layoutFlow(flow);
    const [build, checks, security] = ["build", "checks", "security"].map((id) => box(laid, id));
    // Its own way back drops through the gap and over neither stage.
    expect(security!.x + security!.width / 2).toBe((build!.x + build!.width + checks!.x) / 2);
    expect(security!.y + security!.height).toBeLessThan(build!.y);
  });

  it("raises a second one from the same stage above the first", () => {
    const flow = placed({
      ...buildAndReview, stages: buildAndReview.stages.map((each) => (each.id === "build"
        ? stage("agent", "build", {}, [path("pass", "security", { when: [label("security")] }), path("pass", "design", { when: [label("design")] }), path("pass", "checks")]) : each))
        .concat(stage("review", "design", {}, [path("pass", "approval")])),
    });
    expect(where(flow)).toMatchObject({ security: [288, -152], design: [288, -304] });
  });

  it("is where a person put it, and only a stage nobody placed is given a place, off the others", () => {
    const at = { start: { x: 0, y: 40 }, build: { x: 200, y: 40 }, checks: { x: 700, y: 40 }, finished: { x: 1000, y: 90 } };
    expect(where(placed(oneLine, at))).toEqual({ start: [0, 40], build: [200, 40], checks: [700, 40], finished: [1000, 90], review: [1276, 40], approval: [1468, 40] });
  });

  it("puts a second end under the first", () => {
    const flow = placed(STAPLE_DEFAULT_FLOW);
    expect(where(flow)).toEqual({ start: [0, 0], work: [192, 0], "in-review": [384, 0], done: [576, 0], cancelled: [576, 120] });
    expect(where(flow)).toEqual(where(STAPLE_DEFAULT_FLOW));
  });

  it("does not move for a ticket: a stage grows down, and a raised one up, from where it was", () => {
    const [none, many] = [layoutFlow(placed(buildAndReview)), layoutFlow(placed(buildAndReview), { build: 2, security: 9 })];
    for (const id of ["start", "build", "checks", "approval", "finished"]) expect(box(many, id)).toMatchObject({ x: box(none, id).x, y: box(none, id).y });
    expect(box(many, "build").height).toBe(stageHeight(2));
    expect(box(many, "security").x).toBe(box(none, "security").x);
    expect(box(many, "security").y + box(many, "security").height).toBeLessThan(0);
    // Nine tickets take the room of four rows: three, and how many more.
    expect(stageHeight(9)).toBe(stageHeight(4));
  });
});

describe("the lines between them", () => {
  const laid = layoutFlow(oneLine);

  it("joins the row at one line through the headers", () => {
    expect(points(edge(laid, "start", "build").path)).toEqual([[148, 22], [192, 22]]);
    expect(points(edge(laid, "build", "checks").path)).toEqual([[340, 22], [384, 22]]);
    expect(points(edge(laid, "approval", "finished").path)).toEqual([[916, 22], [960, 22]]);
    expect(edge(laid, "start", "build").label).toBe("");
    expect(edge(laid, "approval", "finished").label).toBe("approve");
  });

  it("brings every way back to a stage down one lane under the row, drawn once", () => {
    const back = laid.edges.filter(({ line }) => line === "back");
    expect(back.map(({ from, to, label: words }) => [from, to, words])).toEqual([["checks", "build", "fail"], ["review", "build", "changes"], ["approval", "build", "send back"]]);
    const lanes = back.map((each) => Math.max(...points(each.path).map(([, y]) => y)));
    expect(new Set(lanes).size).toBe(1);
    expect(lanes[0]).toBeGreaterThan(box(laid, "build").height);
    expect(new Set(back.map((each) => points(each.path).at(-1)!.join())).size).toBe(1);
    // The farthest draws the lane and its arrow. The others come down to it.
    expect(back.map(({ arrow, drawn, path: whole }) => [arrow, drawn === whole])).toEqual([[false, false], [false, false], [true, true]]);
    for (const { drawn } of back.slice(0, 2)) expect(points(drawn).map(([x]) => x)).toEqual([expect.any(Number), points(drawn)[0]![0]]);
  });

  it("gives ways back to two stages a lane each", () => {
    const both = layoutFlow({ ...oneLine, stages: oneLine.stages.map((each) => (each.id === "approval" ? { ...stage("person", "approval", {}, [path("send_back", "checks")]), position: undefined } as StageBlock : each)) });
    const lane = (from: string, to: string) => Math.max(...points(edge(both, from, to, "back").path).map(([, y]) => y));
    expect(lane("approval", "checks")).not.toBe(lane("review", "build"));
  });

  it("takes an exit over the row, although the stage is next", () => {
    const exit = edge(laid, "review", "approval", "exit");
    expect(exit.label).toBe("round cap");
    expect(Math.min(...points(exit.path).map(([, y]) => y))).toBeLessThan(0);
    expect(points(edge(laid, "review", "approval").path).every(([, y]) => y === 22)).toBe(true);
    const alone = layoutFlow({ ...oneLine, stages: oneLine.stages.map((each) => (each.id === "review" ? { ...each, outcomes: [path("escalate", "approval")] } as StageBlock : each)) });
    expect(Math.min(...points(edge(alone, "review", "approval", "exit").path).map(([, y]) => y))).toBeLessThan(0);
  });

  it("takes a way past a stage over it, and one to an end below under the lane back", () => {
    const flow = layoutFlow(STAPLE_DEFAULT_FLOW, { work: 3 });
    expect(Math.min(...points(edge(flow, "work", "done").path).map(([, y]) => y))).toBeLessThan(0);
    const [cancel, changes] = [edge(flow, "work", "cancelled", "exit"), edge(flow, "in-review", "work", "back")];
    const lowest = (each: typeof cancel) => Math.max(...points(each.path).map(([, y]) => y));
    expect(lowest(changes)).toBeGreaterThan(box(flow, "work").height);
    expect(lowest(cancel)).toBeGreaterThan(lowest(changes));
    expect(box(flow, "cancelled").y + 14).toBe(lowest(cancel));
  });

  it("goes up into a raised stage and down out of it", () => {
    const raised = layoutFlow(placed(buildAndReview));
    const [up, down] = [edge(raised, "build", "security"), edge(raised, "security", "approval")];
    expect(up).toMatchObject({ label: "done", conditional: true, labelAt: { anchor: "end" } });
    expect(points(up.path).at(-1)).toEqual([288, -130]);
    expect(points(down.path)[0]).toEqual([436, -130]);
    expect(points(down.path).at(-1)![1]).toBe(0);
  });

  it("keeps the words of every way apart, a raised stage's too, and off the stages", () => {
    const back = { ...buildAndReview, stages: buildAndReview.stages.map((each) => (each.id === "security" ? stage("review", "security", {}, [path("pass", "approval"), path("needs_info", "checks"), path("changes", "build")]) : each)) };
    for (const [name, flow] of Object.entries({ raised: placed(buildAndReview), two: placed(back), line: oneLine, staples: STAPLE_DEFAULT_FLOW })) {
      const drawn = layoutFlow(flow);
      const words = drawn.edges.filter(({ label: said }) => said).map(({ id, labelAt: { x, y, anchor, width } }) => ({ id, left: anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2, width, y }));
      const met = words.flatMap((a, index) => words.slice(index + 1).filter((b) => Math.abs(a.y - b.y) < 16 && a.left < b.left + b.width && b.left < a.left + a.width).map((b) => `${a.id} on ${b.id}`));
      expect(met, name).toEqual([]);
      if (name !== "two") continue;
      expect(edge(drawn, "security", "checks", "exit").labelAt.x).toBeLessThan(edge(drawn, "security", "approval").labelAt.x);
    }
  });

  it("takes the way back out of a stage that stands over another up and round, clear of it and of the words going up", () => {
    const at = (each: StageBlock) => ({ ...each, position: { x: { start: 0, build: 192, checks: 384, review: 576, approval: 768, finished: 960 }[each.id] ?? 340, y: 0 } }) as StageBlock;
    const second = { ...stage("review", "second", {}, [path("pass", "review"), path("changes", "build")]), position: { x: 360, y: -160 } } as StageBlock;
    const build = stage("agent", "build", {}, [path("pass", "second", { name: "done", when: [label("security")] }), path("pass", "checks", { name: "done" })]);
    const flow = { ...oneLine, stages: [...oneLine.stages.map((each) => at(each.id === "build" ? build : each)), second] };
    const drawn = layoutFlow(flow, {}, (from, index) => (from.id === "build" && index === 0 ? "label is security" : ""));
    const back = edge(drawn, "second", "build", "back");
    expect(Math.max(...points(back.path).map(([, y]) => y))).toBe(0);
    expect(Math.min(...points(back.path).map(([, y]) => y))).toBeLessThan(-160);
    const down = points(back.path).at(-1)![0]!;
    const { labelAt: { x, width, anchor }, chip } = edge(drawn, "build", "second");
    expect(chip).toBe("label is security");
    const left = anchor === "end" ? x - width : x;
    expect(down < left || down > left + width).toBe(true);
    // With nothing under it, it comes down to the lane the others share.
    const clear = layoutFlow({ ...flow, stages: flow.stages.map((each) => (each.id === "second" ? { ...each, position: { x: 1200, y: -160 } } : each)) });
    expect(Math.max(...points(edge(clear, "second", "build", "back").path).map(([, y]) => y))).toBeGreaterThan(66);
  });

  it("takes the round cap's way out of a raised stage over it, and the way forward down", () => {
    const raised = layoutFlow(placed(buildAndReview));
    const [pass, cap] = [edge(raised, "security", "approval"), edge(raised, "security", "approval", "exit")];
    expect([pass.label, cap.label]).toEqual(["pass", "round cap"]);
    expect(Math.min(...points(pass.path).map(([, y]) => y))).toBe(box(raised, "security").y + 22);
    expect(Math.min(...points(cap.path).map(([, y]) => y))).toBeLessThan(box(raised, "security").y);
    expect(points(cap.path).at(-1)![0]).not.toBe(points(pass.path).at(-1)![0]);
  });

  it("draws one line for the outcomes that lead the same way, and none for one that leads nowhere", () => {
    const flow = placed({ ...oneLine, stages: oneLine.stages.map((each) => (each.id === "checks" ? stage("check", "checks", {}, [path("pass", "review"), path("merged", "review"), path("fail", null)]) : each)) });
    const from = layoutFlow(flow).edges.filter((each) => each.from === "checks");
    expect(from).toMatchObject([{ label: "pass, merged", outcomes: [0, 1] }]);
  });

  it("holds everything it draws, and draws the same flow the same way every time", () => {
    const { bounds, stages, edges } = laid;
    for (const { x, y, width, height } of stages) {
      expect(x).toBeGreaterThanOrEqual(bounds.x);
      expect(y).toBeGreaterThanOrEqual(bounds.y);
      expect(x + width).toBeLessThanOrEqual(bounds.x + bounds.width);
      expect(y + height).toBeLessThanOrEqual(bounds.y + bounds.height);
    }
    expect(layoutFlow(oneLine)).toEqual(laid);
    expect(new Set(edges.map(({ id }) => id)).size).toBe(edges.length);
    // The page's width at 1440 beside a full rail: the flow is drawn at its own size.
    expect(bounds.width).toBeLessThan(900);
  });

  it("reads an outcome as its label, its name, or its kind in words", () => {
    expect([path("send_back", "a"), path("pass", "a", { name: "done" }), path("pass", "a", { name: "done", label: "ship it" })].map(outcomeLabel)).toEqual(["send back", "done", "ship it"]);
  });
});
