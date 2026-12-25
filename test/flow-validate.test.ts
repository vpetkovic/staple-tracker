import { describe, expect, it } from "vitest";
import type { ConditionBlock, Flow, Outcome, Stage } from "../src/core/flows/model.js";
import { validateFlow, type FlowContext, type FlowProblem } from "../src/core/flows/validate.js";
import { buildAndReview, label, path, stage, withStage } from "./flow-fixtures.js";

const CONTEXT: FlowContext = { hasReviewCategoryStatus: true, kinds: ["task", "bug"], labels: ["security"] };
const problems = (flow: Flow, context = CONTEXT) => validateFlow(flow, context);
const stageOf = (id: string) => buildAndReview.stages.find((each) => each.id === id) as Stage;
const future = { unknown: true, kind: "vote", label: "Vote", raw: "{}" } as const;
const hasNot = (name: string): ConditionBlock => ({ kind: "label", fields: { match: "has-not", label: name } });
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
      { stage: "build", outcome: 1, field: "when", message: "Pass from Build never takes this path: the earlier ones take every ticket it would." }],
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
    ["a round cap out of range", { ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 0 } },
      { field: "roundCap", message: "Round cap is a whole number from 1 to 20." }],
    ["a stage with no name", withStage("build", { name: " " }), { stage: "build", field: "name", message: "A stage needs a name." }],
    ["a stage id that is not a slug", { ...buildAndReview, stages: [...buildAndReview.stages.slice(0, -2), { ...stageOf("approval"), outcomes: [path("pass", "All Done"), path("send_back", "build")] }, { ...stageOf("finished"), id: "All Done" }] },
      { stage: "All Done", field: "id", message: "An id is lowercase letters, digits, - and _, starting with a letter." }],
    ["a reviewer id that is not a slug", withReviewer({}, "R 1"),
      { stage: "security", field: "reviewers.0.id", message: "An id is lowercase letters, digits, - and _, starting with a letter." }],
    ["a place that is not two numbers", withStage("build", { position: { x: Number.POSITIVE_INFINITY, y: 0 } }),
      { stage: "build", field: "position", message: "A stage's place on the diagram is two numbers." }],
    ["a blank outcome name", withStage("checks", { outcomes: [path("pass", "approval", { name: "  " })] }),
      { stage: "checks", outcome: 0, field: "name", message: "Outcome is lowercase letters, digits, - and _, starting with a letter." }],
    ["a value kept as written", withStage("build", { fields: { instructions: { $raw: "[1]" } } }),
      { stage: "build", field: "instructions", message: "What the agent is told holds a value this Staple does not know. It is kept as written." }],
    ["a path with conditions and no other", pathsFrom(path("pass", "security"), path("needs_info", "checks", { when: [label("a")] }), path("escalate", "checks", { name: "stuck" })),
      { stage: "build", outcome: 1, field: "when", message: "Needs_info from Build goes nowhere for a ticket that meets none of its conditions. Leave the last path without any." }],
    ["paths whose conditions cover everything today", pathsFrom(path("pass", "security", { when: [label("a")] }), path("pass", "checks", { when: [hasNot("a")] })),
      { stage: "build", outcome: 1, field: "when", message: "Pass from Build goes nowhere for a ticket that meets none of its conditions. Leave the last path without any." }],
    ["conditions no ticket meets", pathsFrom(path("pass", "security", { when: [label("a"), hasNot("a")] }), path("pass", "checks")),
      { stage: "build", outcome: 0, field: "when", message: "No ticket meets all of these conditions." }],
    ["reviewers who all have conditions", withStage("security", { fields: { reviewers: [{ id: "r", fields: { name: "R", when: [label("a")] } }] } }),
      { stage: "security", field: "reviewers", message: "Every reviewer has conditions, so a ticket can get here with nobody to review it. Leave one without." }],
    ["a round cap with nobody to wait on", { ...buildAndReview, fields: { escalationOwner: " " } },
      { field: "escalationOwner", message: "A ticket can reach the round cap at Checks, Approval with nobody to wait on. Name someone, or give the stage an escalate path." }],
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

  it("a start that leads straight to an end", () => {
    const outcomes = [path("pass", "finished", { when: [label("skip")] }), path("pass", "build")];
    expect(problems(withStage("start", { outcomes }))).toEqual([{
      stage: "start", outcome: 0, field: "to", message: "Pass from Claimed goes to Finished, so a ticket would be finished before anyone worked it. Send it to a stage with work.",
    }]);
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

  it("are refused when the earlier ones do so between them", () => {
    const priority = (...priorities: string[]): ConditionBlock => ({ kind: "priority", fields: { priorities } });
    const kind = (...kinds: string[]): ConditionBlock => ({ kind: "kind", fields: { kinds } });
    const last = (first: ConditionBlock, second: ConditionBlock, context = CONTEXT) =>
      problems(pathsFrom(path("pass", "security", { when: [first] }), path("pass", "checks", { when: [second] }), path("pass", "finished")), context)
        .map((problem) => [problem.outcome, problem.message]);
    const refused = [[2, "Pass from Build never takes this path: the earlier ones take every ticket it would."]];
    expect(last(label("a"), hasNot("a"))).toEqual(refused);
    expect(last(priority("critical", "low"), priority("high", "medium"))).toEqual(refused);
    expect(last(kind("bug"), kind("task"))).toEqual(refused);
    expect(last(kind("bug"), kind("task"), { hasReviewCategoryStatus: true })).toEqual([]);
    expect(last(priority("critical", "low"), priority("high"))).toEqual([]);
  });

  it("reads a blank name as none, so it cannot hide an overlap", () => {
    expect(problems(pathsFrom(path("pass", "security"), path("pass", "checks", { name: " " }))).map((problem) => problem.field)).toEqual(["name", "when"]);
  });

  it("are refused when they are one and the same", () => {
    const twice = path("pass", "checks");
    expect(problems(pathsFrom(path("pass", "security", { name: "done" }), twice, twice)).map((problem) => problem.outcome)).toEqual([2]);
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

describe("members beside the ones it knows", () => {
  const extra = { later: { $raw: "1" } };
  const outcomes = (each: Partial<Outcome>) => pathsFrom({ ...path("pass", "security", { name: "done", when: [label("a")] }), ...each }, path("pass", "checks", { name: "done" }));
  it.each<[string, Flow, Partial<FlowProblem>]>([
    ["the flow", { ...buildAndReview, extra }, { field: "later" }],
    ["a stage", withStage("build", { extra }), { stage: "build", field: "later" }],
    ["a gate", withStage("build", { gates: [{ ...stageOf("build").gates[0] as Stage["gates"][number] & { unknown?: undefined }, extra }] }), { stage: "build", field: "gates.0.later" }],
    ["an outcome", outcomes({ extra }), { stage: "build", outcome: 0, field: "later" }],
    ["a condition", outcomes({ fields: { name: "done", when: [{ kind: "label", fields: { label: "a" }, extra }] } }), { stage: "build", outcome: 0, field: "when.0.later" }],
    ["a reviewer", withStage("security", { fields: { reviewers: [{ id: "r", fields: { name: "R" }, extra }] } }), { stage: "security", field: "reviewers.0.later" }],
  ])("are refused on %s", (_what, flow, where) => {
    expect(problems(flow)).toEqual([{ ...where, message: "This Staple does not know the setting later. It is kept as written and cannot be edited here." }]);
  });
});

describe("a value of the wrong type", () => {
  const holds = (label: string) => `${label} holds a value this Staple does not know. It is kept as written.`;
  it.each<[string, Flow, FlowProblem]>([
    ["text", withStage("build", { fields: { instructions: 7 } }), { stage: "build", field: "instructions", message: holds("What the agent is told") }],
    ["integer", { ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: "3" } }, { field: "roundCap", message: holds("Round cap") }],
    ["select", { ...buildAndReview, fields: { ...buildAndReview.fields, merge: true } }, { field: "merge", message: holds("Merging") }],
    ["toggle", withStage("checks", { outcomes: [path("pass", "approval", { countsRound: "yes" })] }), { stage: "checks", outcome: 0, field: "countsRound", message: holds("Counts a round") }],
    ["list", withStage("security", { fields: { reviewers: "sam" } }), { stage: "security", field: "reviewers", message: holds("Reviewers") }],
    ["list of something else", withStage("security", { fields: { reviewers: ["sam"] } }), { stage: "security", field: "reviewers", message: holds("Reviewers") }],
    ["choices", pathsFrom(path("pass", "security", { when: [{ kind: "kind", fields: { kinds: "bug" } }] }), path("pass", "checks")),
      { stage: "build", outcome: 0, field: "when.0.kinds", message: holds("Task type") }],
    ["conditions", pathsFrom(path("pass", "security", { when: 3 }), path("pass", "checks")), { stage: "build", outcome: 0, field: "when", message: holds("Take this path when") }],
    ["list entry with no settings", withStage("security", { fields: { reviewers: [{ id: "r" }] as never } }), { stage: "security", field: "reviewers", message: holds("Reviewers") }],
    ["condition with no settings", pathsFrom(path("pass", "security", { when: [{ kind: "label" }] as never }), path("pass", "checks")), { stage: "build", outcome: 0, field: "when", message: holds("Take this path when") }],
    ["conditions of something else", pathsFrom(path("pass", "security", { when: ["a"] }), path("pass", "checks")), { stage: "build", outcome: 0, field: "when", message: holds("Take this path when") }],
  ])("is a problem and not a crash: %s", (_what, flow, problem) => {
    expect(problems(flow)).toEqual([problem]);
  });
});

it("judges only the kind of a stage nothing registered", () => {
  const flow = withStage("checks", { kind: "later", outcomes: [path("pass", "approval", { name: "show" })] });
  expect(problems(flow).map((problem) => [problem.stage, problem.field])).toEqual([["checks", "kind"]]);
});

it("does not guess where a stage it cannot read leads", () => {
  const vote = { ...future, id: "vote", name: "Vote", gates: [], outcomes: [] };
  const flow = withStage("checks", { outcomes: [path("pass", "approval"), path("needs_info", "vote")] });
  expect(problems({ ...flow, stages: [...flow.stages, vote] }).map((problem) => [problem.stage, problem.field])).toEqual([["vote", "kind"]]);
});

it("never lets an earlier path with a condition it cannot judge hide a later one", () => {
  expect(problems(pathsFrom(path("pass", "security", { when: [future] }), path("pass", "checks"))).map((problem) => problem.outcome)).toEqual([0]);
});
