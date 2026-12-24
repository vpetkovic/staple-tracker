import { describe, expect, it } from "vitest";
import type { ConditionBlock, Flow, Stage } from "../src/core/flows/model.js";
import { validateFlow, type FlowContext, type FlowProblem } from "../src/core/flows/validate.js";
import { buildAndReview, label, path, stage, withStage } from "./flow-fixtures.js";

const CONTEXT: FlowContext = { hasReviewCategoryStatus: true, kinds: ["task", "bug"], labels: ["security"] };
const problems = (flow: Flow, context = CONTEXT) => validateFlow(flow, context);
const stageOf = (id: string) => buildAndReview.stages.find((each) => each.id === id) as Stage;
const future = { unknown: true, kind: "vote", label: "Vote", raw: "{}" } as const;
const pathsFrom = (...outcomes: Stage["outcomes"]) => withStage("build", { outcomes });
const withReviewer = (fields: Stage["fields"], id = "r") =>
  withStage("security", { fields: { reviewers: [{ id, fields: { name: "R", ...fields } }] } });

it("accepts a flow with nothing wrong", () => {
  expect(problems(buildAndReview)).toEqual([]);
});

describe("refuses", () => {
  const cases: [string, Flow, FlowProblem][] = [
    ["an unknown stage kind", { ...buildAndReview, stages: [...buildAndReview.stages.slice(0, -1), { ...future, id: "finished", name: "Vote", gates: [], outcomes: [path("pass", "over")] }, stage("end", "over", {}, [])] },
      { stage: "finished", field: "kind", message: "Vote uses a block this Staple does not know. It is kept as written and cannot be edited here." }],
    ["an unknown gate", withStage("build", { gates: [...stageOf("build").gates, future] }),
      { stage: "build", field: "gates.1", message: "The gate Vote uses a block this Staple does not know. It is kept as written and cannot be edited here." }],
    ["an unknown outcome", pathsFrom(...stageOf("build").outcomes, { ...future, to: "checks" }),
      { stage: "build", outcome: 2, field: "kind", message: "The outcome Vote uses a block this Staple does not know. It is kept as written and cannot be edited here." }],
    ["an unknown condition", pathsFrom(path("pass", "security", { when: [future] }), path("pass", "checks")),
      { stage: "build", outcome: 0, field: "when.0", message: "The condition Vote uses a block this Staple does not know. It is kept as written and cannot be edited here." }],
    ["a setting it does not know", withStage("build", { fields: { later: { $raw: "1" } } }),
      { stage: "build", field: "later", message: "This Staple does not know the setting later. It is kept as written and cannot be edited here." }],
    ["a value it does not know", withReviewer({ independence: "model" }),
      { stage: "security", field: "reviewers.0.independence", message: "Independent of the build is not one this Staple knows: model." }],
    ["an outcome with no target", withStage("security", { outcomes: [path("pass", "approval"), path("changes", null)] }),
      { stage: "security", outcome: 1, field: "to", message: "Changes from Security has no target. Drag it to a stage, or choose one." }],
    ["an outcome to a stage that is gone", withStage("security", { outcomes: [path("pass", "gone")] }),
      { stage: "security", outcome: 0, field: "to", message: "Pass from Security goes to gone, which is not a stage of this flow." }],
    ["an outcome back to the start", withStage("security", { outcomes: [path("pass", "approval"), path("changes", "start")] }),
      { stage: "security", outcome: 1, field: "to", message: "Changes from Security goes to Claimed, which only a claim enters." }],
    ["a stage nothing leads to", pathsFrom(path("pass", "checks", { name: "done" })),
      { stage: "security", message: "Nothing leads to Security." }],
    ["a stage with no way out", withStage("security", { outcomes: [] }),
      { stage: "security", message: "Nothing leads from Security to an end." }],
    ["two outcomes nothing separates", pathsFrom(path("pass", "security", { name: "done" }), path("pass", "checks", { name: "done" })),
      { stage: "build", outcome: 1, field: "when", message: "Two done outcomes leave Build and no condition separates them." }],
    ["a path behind one that takes everything", pathsFrom(path("pass", "checks"), path("pass", "security", { when: [label("security")] })),
      { stage: "build", outcome: 1, field: "when", message: "Pass from Build never takes this path: an earlier one takes every ticket it would." }],
    ["a review stage with no reviewer", withStage("security", { fields: {} }),
      { stage: "security", field: "reviewers", message: "Add at least one reviewer." }],
    ["two reviewers with one id", withStage("security", { fields: { reviewers: [1, 2].map(() => ({ id: "r", fields: { name: "R" } })) } }),
      { stage: "security", field: "reviewers.1.id", message: "Two entries have the id r." }],
    ["a gate its stage cannot have", withStage("build", { gates: [...stageOf("build").gates, { kind: "person-decision", fields: {} }] }),
      { stage: "build", field: "gates.1", message: "A person approved is not a gate a stage of the kind Agent work can have." }],
    ["a gate twice", withStage("build", { gates: [...stageOf("build").gates, ...stageOf("build").gates] }),
      { stage: "build", field: "gates.1", message: "Build has the gate Worklog current twice." }],
    ["a stage without the worklog gate", withStage("checks", { gates: [] }),
      { stage: "checks", field: "gates", message: "Worklog current cannot be removed from Checks." }],
    ["an outcome its stage cannot have", withStage("checks", { outcomes: [path("pass", "approval"), path("send_back", "build")] }),
      { stage: "checks", outcome: 1, field: "kind", message: "Send back is not an outcome Checks can have." }],
    ["an outcome named after a command", withStage("checks", { outcomes: [path("pass", "approval", { name: "publish" })] }),
      { stage: "checks", outcome: 0, field: "name", message: "publish is a word the command line uses. Give the outcome another name." }],
    ["an outcome named after another kind", withStage("checks", { outcomes: [path("pass", "approval", { name: "fail" })] }),
      { stage: "checks", outcome: 0, field: "name", message: "fail is another kind of outcome. Choose that kind, or another name." }],
    ["an outcome name that reads as a flag", withStage("checks", { outcomes: [path("pass", "approval", { name: "--force" })] }),
      { stage: "checks", outcome: 0, field: "name", message: "Outcome is lowercase letters, digits, - and _, starting with a letter." }],
    ["a person stage with no one to decide", withStage("approval", { fields: { owner: " " } }),
      { stage: "approval", field: "owner", message: "Who decides is required." }],
    ["a task type the workspace does not have", pathsFrom(path("pass", "security", { when: [{ kind: "kind", fields: { kinds: ["bug", "epic"] } }] }), path("pass", "checks")),
      { stage: "build", outcome: 0, field: "when.0.kinds", message: "Task type has no epic in this workspace." }],
    ["a round cap out of range", { ...buildAndReview, fields: { roundCap: 0 } },
      { field: "roundCap", message: "Round cap is a whole number from 1 to 20." }],
    ["a flow with no name", { ...buildAndReview, name: " " }, { field: "name", message: "A flow needs a name." }],
  ];
  it.each(cases)("%s", (_what, flow, problem) => {
    expect(problems(flow)).toEqual([problem]);
  });

  it("a person stage where no status is in the review category", () => {
    expect(problems(buildAndReview, { hasReviewCategoryStatus: false })).toEqual([
      { stage: "approval", field: "kind", message: "Approval needs a status in the Review category, and this workspace has none." },
    ]);
  });

  it("a flow with no end, and one with no start", () => {
    const without = (id: string) => ({ ...buildAndReview, stages: buildAndReview.stages.filter((each) => each.id !== id) });
    expect(problems(withStage("approval", { outcomes: [path("send_back", "build")] }, without("finished")))).toEqual([{ message: "This flow has no end." }]);
    expect(problems(without("start"))).toEqual([{ message: "This flow has no start." }]);
  });

  it("a second start and a second stage with the same id", () => {
    const again: Stage = { ...stageOf("start"), id: "again", outcomes: [path("pass", "build")] };
    expect(problems({ ...buildAndReview, stages: [...buildAndReview.stages, again] })).toContainEqual({ stage: "again", field: "kind", message: "A flow starts in one place." });
    expect(problems({ ...buildAndReview, stages: [...buildAndReview.stages, stageOf("build")] })).toContainEqual({ stage: "build", field: "id", message: "Two stages have the id build." });
  });
});

describe("overlapping paths", () => {
  const risk = (value: string): ConditionBlock => ({ kind: "label-value", fields: { prefix: "risk", match: "at-least", value } });
  const shadowed = (first: ConditionBlock[], second: ConditionBlock[]) =>
    problems(pathsFrom(path("pass", "security", { when: first }), path("pass", "checks", { when: second }), path("pass", "finished")))
      .some((problem) => problem.outcome === 1);

  it("are refused when the earlier one takes every ticket of the later", () => {
    expect(shadowed([label("a")], [label("a")])).toBe(true);
    expect(shadowed([label("a")], [label("b"), label("a")])).toBe(true);
    expect(shadowed([risk("medium")], [risk("high")])).toBe(true);
  });

  it("are fine when order decides between them", () => {
    expect(shadowed([label("a")], [label("b")])).toBe(false);
    expect(shadowed([label("a"), label("b")], [label("a")])).toBe(false);
    expect(shadowed([risk("high")], [risk("medium")])).toBe(false);
  });

  it("are fine under different names", () => {
    expect(problems(pathsFrom(path("pass", "security", { name: "done" }), path("pass", "checks")))).toEqual([]);
  });
});

it("compares label values in order only where they have one", () => {
  const when = (fields: Record<string, string>) =>
    problems(pathsFrom(path("pass", "security", { when: [{ kind: "label-value", fields }] }), path("pass", "checks")));
  expect(when({ prefix: "surface", match: "at-least", value: "web" })).toEqual([
    { stage: "build", outcome: 0, field: "when.0.match", message: 'Labels under surface: have no order, so only "is" can compare them.' }]);
  expect(when({ prefix: "risk", match: "at-most", value: "huge" })).toEqual([
    { stage: "build", outcome: 0, field: "when.0.value", message: "Choose one of low, medium, high, critical." }]);
  expect(when({ prefix: "surface", value: "web" })).toEqual([]);
});
