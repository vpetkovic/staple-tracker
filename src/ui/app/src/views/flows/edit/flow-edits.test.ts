/** Editing a flow without a screen: what each act does to it, and what it leaves alone. */
import { describe, expect, it } from "vitest";
import { paletteEntries } from "../../../../../../core/flows/editor-model";
import type { Flow, Stage } from "../../../../../../core/flows/model";
import { STAPLE_DEFAULT_FLOW } from "../../../../../../core/flows/staple-default";
import { parseFlow, serializeFlow } from "../../../../../../core/flows/stored-form";
import { validateFlow } from "../../../../../../core/flows/validate";
import { buildAndReview, label, oneLine, path, withStage } from "../../../../../../../test/flow-fixtures";
import { layoutFlow, placeStage } from "@/components/flows/flow-layout";
import {
  addOutcome, addStage, flagWords, moveStage, movePath, pathsOf, problemsAt, removeStage, renameFlow, setGate, setOutcomeField, setOutcomeKind, setTarget,
} from "./flow-edits";

const CONTEXT = { hasReviewCategoryStatus: true };
const block = (kind: string) => paletteEntries("stage").find((entry) => entry.block.kind === kind)!;
const way = (kind: string, on = "agent") => paletteEntries("outcome", on).find((entry) => entry.block.kind === kind)!;
const at = (flow: Flow, id: string) => flow.stages.find((stage) => stage.id === id) as Stage;
const ids = (flow: Flow) => flow.stages.map(({ id }) => id);
const { executes: _, ...copy } = STAPLE_DEFAULT_FLOW;

describe("adding a stage", () => {
  it("lands after the one selected, and those that follow make room", () => {
    const { flow, id } = addStage(copy, block("check"), { after: "work" });
    expect(ids(flow)).toEqual(["start", "work", "check", "in-review", "done", "cancelled"]);
    expect([at(flow, id).position, at(flow, "work").position, at(flow, "in-review").position, at(flow, "cancelled").position]).toEqual([{ x: 384, y: 0 }, { x: 192, y: 0 }, { x: 576, y: 0 }, { x: 768, y: 120 }]);
  });
  it("lands before the ends with nothing selected, or an end selected", () => {
    for (const after of [null, "done"]) expect(ids(addStage(copy, block("agent"), { after }).flow)).toEqual(["start", "work", "in-review", "agent-work", "done", "cancelled"]);
  });
  it("lands where it was let go, and moves nothing", () => {
    const { flow, id } = addStage(copy, block("person"), { at: { x: 300.4, y: -160 } });
    expect(at(flow, id).position).toEqual({ x: 300, y: -160 });
    expect(ids(flow).indexOf(id)).toBe(2);
    for (const { id: other, position } of copy.stages) expect(at(flow, other).position).toEqual(position);
  });
  it("leaves a flow nobody arranged to the layout", () => {
    const { flow, id } = addStage(oneLine, block("check"), { after: "build" });
    expect(flow.stages.every((stage) => stage.position === undefined)).toBe(true);
    const laid = layoutFlow(flow).stages.filter(({ role }) => !role).map((stage) => stage.id);
    expect(laid).toEqual(["build", id, "checks", "review", "approval"]);
  });
  it("takes the gates its kind and the workspace ask for, and the one that judges its reviewers", () => {
    const gates = (kind: string, floor = {}) => { const { flow, id } = addStage(copy, block(kind), { floor }); return at(flow, id).gates.map((gate) => gate.kind); };
    expect(gates("agent")).toEqual(["worklog-current"]);
    expect(gates("agent", { agent: ["branch-set", "worklog-current", "from-the-future"] })).toEqual(["worklog-current", "branch-set"]);
    expect(gates("review")).toEqual(["worklog-current", "independent-review"]);
    expect(gates("end")).toEqual([]);
  });
  it("is never called what another is, nor what a stage of the published version was", () => {
    const once = addStage(copy, block("check"), {}).flow;
    const { flow, id } = addStage(once, block("check"), {});
    expect([id, at(flow, id).name]).toEqual(["check-2", "Check 2"]);
    expect(addStage(copy, block("check"), { taken: new Set(["check"]) }).id).toBe("check-2");
  });
});

describe("moving and removing a stage", () => {
  it("keeps every other stage where it was drawn", () => {
    const before = new Map(layoutFlow(oneLine).stages.map((stage) => [stage.id, [stage.x, stage.y]]));
    const flow = placeStage(oneLine, "review", { x: 640, y: -180 });
    const after = layoutFlow(flow).stages;
    for (const { id, x, y } of after) if (id !== "review") expect([id, x, y]).toEqual([id, ...before.get(id)!]);
    expect(at(flow, "review").position).toEqual({ x: 640, y: -180 });
    // Close to the line the others are on, it is on it.
    expect(at(placeStage(flow, "review", { x: 640, y: 7 }), "review").position).toEqual({ x: 640, y: 0 });
  });
  it("leaves the outcomes that went there without a target, which is a problem of each", () => {
    const flow = removeStage(oneLine, "review");
    expect(at(flow, "checks").outcomes).toMatchObject([{ kind: "pass", to: null }, { kind: "fail", to: "build" }]);
    const problem = validateFlow(flow, CONTEXT).find(({ field }) => field === "to")!;
    expect(problem).toMatchObject({ stage: "checks", outcome: 0 });
    expect(flagWords(flow, problem)).toBe("Pass goes nowhere");
    const found = problemsAt(validateFlow(flow, CONTEXT), "checks", 0);
    expect(found("to")).toBe("Pass from Checks has no target. Drag it to a stage, or choose one.");
    expect([found("when"), problemsAt(validateFlow(flow, CONTEXT), "checks", 1)("to")]).toEqual([undefined, undefined]);
  });
  it("counts a stage earlier or later, never past the start or an end", () => {
    expect(ids(moveStage(oneLine, "checks", -1))).toEqual(["start", "checks", "build", "review", "approval", "finished"]);
    expect(moveStage(oneLine, "build", -1)).toBe(oneLine);
    expect(moveStage(oneLine, "approval", 1)).toBe(oneLine);
  });
});

describe("the ways out of a stage", () => {
  it("makes another of a kind a path of the same outcome, tried before the one that takes every ticket", () => {
    const { flow, index } = addOutcome(oneLine, "build", way("pass"), "review");
    expect(index).toBe(0);
    expect(at(flow, "build").outcomes).toMatchObject([{ to: "review", fields: { name: "done" } }, { to: "checks" }]);
    const ready = setOutcomeField(flow, "build", index, "when", [label("security")]);
    expect(validateFlow(ready, CONTEXT)).toEqual([]);
    expect(pathsOf(at(ready, "build"), 1)).toEqual([0, 1]);
    // The other way round the second is never taken.
    const { flow: turned, index: now } = movePath(ready, "build", 0, 1);
    expect([now, at(turned, "build").outcomes.map(({ to }) => to)]).toEqual([1, ["checks", "review"]]);
    expect(validateFlow(turned, CONTEXT)[0]!.message).toContain("never takes this path");
    expect(movePath(ready, "build", 1, 1).index).toBe(1);
  });
  it("puts a kind the stage does not have last", () => {
    const { flow, index } = addOutcome(oneLine, "build", way("escalate"), null);
    expect([index, at(flow, "build").outcomes[1]]).toMatchObject([1, { kind: "escalate", to: null, fields: { name: "", countsRound: false } }]);
  });
  it("becomes another kind with what both have, counting a round as the new one does", () => {
    const named = setOutcomeField(setTarget(oneLine, "checks", 1, "review"), "checks", 1, "label", "broken");
    const flow = setOutcomeKind(named, "checks", 1, "needs_info");
    expect(at(flow, "checks").outcomes[1]).toMatchObject({ kind: "needs_info", to: "review", fields: { label: "broken", countsRound: false } });
    // What a person chose stays theirs.
    const chosen = setOutcomeKind(setOutcomeField(named, "checks", 1, "countsRound", false), "checks", 1, "changes");
    expect(at(chosen, "checks").outcomes[1]).toMatchObject({ fields: { countsRound: false } });
  });
});

it("gives a stage a gate and takes it back", () => {
  const flow = setGate(oneLine, "build", "branch-set", true);
  expect(at(flow, "build").gates.map(({ kind }) => kind)).toEqual(["worklog-current", "branch-set"]);
  expect(at(setGate(flow, "build", "branch-set", false), "build").gates).toEqual(at(oneLine, "build").gates);
});

it("writes a block it does not know back byte for byte, whatever is edited round it", () => {
  const vote = '{ "kind":"vote",  "id":"vote","name":"Vote", "fields":{"quorum":[1.0]},"outcomes":[] }';
  const gate = '{"kind":"signed", "fields":{"by":1.50}}';
  const later = '{"kind":"moon","fields":{"phase":"full"} }';
  const stored = serializeFlow(withStage("build", { outcomes: [path("pass", "security", { name: "done", when: [label("security")] }), path("pass", "checks", { name: "done" })] }))
    .replace('"stages":[', `"stages":[${vote},`).replace('"gates":[{"fields":{},"kind":"worklog-current"}],"id":"build"', `"gates":[{"fields":{},"kind":"worklog-current"},${gate}],"id":"build"`)
    .replace('"when":[{', `"when":[${later},{`);
  for (const source of [vote, gate, later]) expect(stored).toContain(source);
  let flow = parseFlow(stored);
  flow = renameFlow(removeStage(addStage(placeStage(flow, "checks", { x: 900, y: 0 }), block("agent"), { after: "build" }).flow, "finished"), "Other");
  flow = setGate(setOutcomeField(flow, "build", 0, "label", "secure"), "build", "branch-set", true);
  const written = serializeFlow(flow);
  for (const source of [vote, gate, later]) expect(written).toContain(source);
  expect(written).not.toContain("$raw");
  expect(buildAndReview.name).toBe("Build and review");
});
