/** What a version changes of another, in words: every kind of change says itself, and none is taken for the diagram's layout. */
import { afterEach, describe, expect, it } from "vitest";
import { flowChanges } from "../src/core/flow-changes.js";
import { planPresent } from "../src/core/flows/gates.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { registerFlowBlock } from "../src/core/flows/registry.js";
import { parseFlow, serializeFlow } from "../src/core/flows/stored-form.js";
import { label, oneLine, path, withStage } from "./flow-fixtures.js";

const changes = (to: Flow, from: Flow | null | "unread" = oneLine) => flowChanges(from, to).changes;
const gate = (kind: string, fields = {}) => ({ kind, fields });
const undo: (() => void)[] = [];
afterEach(() => undo.splice(0).forEach((take) => take()));

describe("what cannot be read", () => {
  it("is said to be that, whichever side it is on", () => {
    expect(flowChanges("unread", oneLine).changes[0]).toContain("has not synced to this computer");
    expect(flowChanges(oneLine, null).changes[0]).toContain("A newer Staple wrote this");
    const newer = parseFlow(serializeFlow(oneLine).replace('"schema":1', '"schema":9'));
    expect(flowChanges(oneLine, newer).summary).toBe("changes this Staple cannot read");
  });
  it("is told from a move on the diagram", () => {
    const vote = (quorum: number) => parseFlow(serializeFlow(oneLine).replace('"stages":[', `"stages":[{"kind":"vote","id":"vote","name":"Vote","fields":{"quorum":${quorum}}},`));
    expect(changes(vote(2), vote(1))).toEqual(["Vote: changed in a way this Staple cannot read"]);
    const alarm = (level: number) => parseFlow(serializeFlow(oneLine).replace('"name":"Build and review"', `"alarm":${level},"name":"Build and review"`));
    expect(changes(alarm(2), alarm(1))[0]).toContain("Something changed that this Staple cannot read");
    const placed = { ...oneLine, stages: oneLine.stages.map((each) => (each.id === "build" ? { ...each, position: { x: 1, y: 1 } } : each)) };
    expect(changes(placed)).toEqual(["The stages were moved on the diagram."]);
  });
});

describe("the stages", () => {
  it("come, go, are renamed and counted in another order", () => {
    expect(changes(oneLine, null)).toContain("Stage added: Build · Agent work · 1 gate");
    const without = { ...oneLine, stages: oneLine.stages.filter(({ id }) => id !== "checks") };
    expect(changes(without)).toEqual(["Stage removed: Checks"]);
    expect(changes(withStage("build", { name: "Make it" }, oneLine))).toEqual(["Make it: renamed from Build"]);
    const [start, build, checks, ...rest] = oneLine.stages as [Stage, Stage, Stage, ...Stage[]];
    expect(changes({ ...oneLine, stages: [start, checks, build, ...rest] })).toEqual(["The stages are counted in another order."]);
  });
  it("say what their own settings and the flow's became", () => {
    expect(changes(withStage("checks", { fields: { ...(oneLine.stages[2] as Stage).fields, command: "npm run all" } }, oneLine))).toEqual(["Checks: command: npm test to npm run all"]);
    expect(changes(withStage("build", { fields: { instructions: "Two\nlines", suggestedAgent: "" } }, oneLine))).toEqual(["Build: what the agent is told changed"]);
    expect(changes({ ...oneLine, name: "Other", fields: { ...oneLine.fields, roundCap: 5, merge: "agent-when-gates-pass" } })).toEqual(["Name: Build and review to Other", "Round cap: 3 to 5", "Merging: A person merges to The agent may merge once every gate passes"]);
  });
});

describe("the gates", () => {
  it("come and go", () => {
    expect(changes(withStage("build", { gates: [gate("branch-set")] }, oneLine))).toEqual(["Build: gates added: Branch recorded; gates removed: Worklog current"]);
  });
  it("say what one that stayed asks now", () => {
    undo.push(registerFlowBlock("gate", { id: "quiet", label: "No alarms", description: "Nothing went off.", stageKinds: ["agent"], evaluator: planPresent, fields: [{ key: "level", type: "integer", default: 1, min: 1, max: 9, label: "Louder than" }] }));
    const asking = (level: number) => withStage("build", { gates: [gate("worklog-current"), gate("quiet", { level })] }, oneLine);
    expect(changes(asking(3), asking(2))).toEqual(["Build: the gate No alarms: louder than: 2 to 3"]);
    const signed = (by: number) => parseFlow(serializeFlow(oneLine).replace('"gates":[{', `"gates":[{"kind":"signed","fields":{"by":${by}}},{`));
    expect(changes(signed(2), signed(1))).toEqual(["Build: the gate signed: its settings changed"]);
  });
});

describe("the outcomes", () => {
  const build = (...outcomes: Stage["outcomes"]) => withStage("build", { outcomes }, oneLine);
  it("say where they go, and that one is new or gone", () => {
    expect(changes(build(path("pass", "review", { name: "done" }), path("fail", "build")))).toEqual(["Build: done goes to Review, not Checks; fail goes to Build"]);
    expect(changes(build())).toEqual(["Build: done is gone"]);
    expect(changes(build(path("pass", null, { name: "done" })))).toEqual(["Build: done goes to nowhere, not Checks"]);
  });
  it("say every place several paths of one go to, and that only their order or condition changed", () => {
    const [secure, rest] = [path("pass", "review", { name: "done", when: [label("security")] }), path("pass", "checks", { name: "done" })];
    expect(changes(build(secure, rest))).toEqual(["Build: done goes to Checks or Review, not Checks"]);
    expect(changes(build(rest, secure), build(secure, rest))).toEqual(["Build: the settings of done changed"]);
    expect(changes(build({ ...secure, fields: { ...secure.fields, when: [label("risk")] } }, rest), build(secure, rest))).toEqual(["Build: the settings of done changed"]);
  });
  it("name a stage that has another name now by the one it has on each side", () => {
    const renamed = withStage("checks", { name: "Tests" }, oneLine);
    expect(changes(renamed)).toEqual(["Tests: renamed from Checks"]);
  });
});
