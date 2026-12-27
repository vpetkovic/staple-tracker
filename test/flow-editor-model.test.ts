/**
 * The editor draws from the registry: a block registered here, and nowhere else, is in the
 * palette, the inspector, validation and the stored form.
 */
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { planPresent } from "../src/core/flows/gates.js";
import { inspectBlock, inspectFields, newStage, paletteEntries } from "../src/core/flows/editor-model.js";
import type { Flow } from "../src/core/flows/model.js";
import { FLOW_FIELDS, registerFlowBlock } from "../src/core/flows/registry.js";
import { parseFlow, serializeFlow } from "../src/core/flows/stored-form.js";
import { validateFlow } from "../src/core/flows/validate.js";
import { buildAndReview, label, path, withStage } from "./flow-fixtures.js";

const CONTEXT = { hasReviewCategoryStatus: true, kinds: ["task", "bug"], labels: ["security"] };
const labels = (...of: Parameters<typeof paletteEntries>) => paletteEntries(...of).map((entry) => entry.label);

describe("the shipped palette", () => {
  it("offers what a person adds, never a second start", () => {
    expect(labels("stage")).toEqual(["Agent work", "Check", "Review", "Person", "End"]);
    expect(labels("condition")).toEqual(["Task type", "Label", "Surface", "Risk", "Label value", "Priority"]);
    expect(labels("outcome", "person")).toEqual(["Pass", "Merged", "Send back"]);
    expect(paletteEntries("gate", "review").filter((entry) => entry.mandatory).map((entry) => entry.id)).toEqual(["worklog-current"]);
    const ids = paletteEntries("condition").map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("adds blocks with every setting written out", () => {
    expect(paletteEntries("condition").find((entry) => entry.label === "Risk")!.block).toEqual({ kind: "label-value", fields: { prefix: "risk", match: "at-least", value: "high" } });
    expect(paletteEntries("outcome", "review").find((entry) => entry.id === "changes")!.block.fields).toEqual({ name: "", label: "", when: [], countsRound: true });
    const review = newStage(paletteEntries("stage").find((entry) => entry.id === "review:review")!, "review", { x: 1, y: 2 });
    expect(review).toMatchObject({ id: "review", name: "Review", position: { x: 1, y: 2 }, gates: [{ kind: "worklog-current" }] });
    expect(review.fields.reviewers).toHaveLength(1);
  });
});

describe("the inspector", () => {
  it("describes nested settings and takes options from the workspace", () => {
    const review = inspectBlock("stage", withStage("security", {
      fields: { reviewers: [{ id: "r", fields: { name: "Sec", when: [{ kind: "kind", fields: { kinds: ["bug"] } }, label("x")] } }] },
    }).stages[3]!, CONTEXT);
    const reviewer = review.fields.find((field) => field.field.key === "reviewers")!.items![0]!;
    expect(reviewer.id).toBe("r");
    expect(reviewer.fields.map((field) => [field.field.label, field.value])).toMatchObject([["Name", "Sec"], ["Asked for when", expect.any(Array)], ["Suggested agent", ""], ["Independent of the build", "session"]]);
    const [kind, has] = reviewer.fields[1]!.conditions!;
    expect(kind!.fields[0]).toMatchObject({ value: ["bug"], options: [{ value: "task", label: "task" }, { value: "bug", label: "bug" }] });
    expect(has!.fields[1]!.options).toEqual([{ value: "security", label: "security" }]);
  });

  it("offers a scale where the prefix has one", () => {
    const value = (prefix: string) => inspectBlock("condition", { kind: "label-value", fields: { prefix } }).fields[2]!.options!.map((option) => option.value);
    expect(value("risk")).toEqual(["low", "medium", "high", "critical"]);
    expect(value("surface")).toEqual([]);
  });

  it("describes the flow's own settings", () => {
    expect(inspectFields(FLOW_FIELDS, buildAndReview.fields).map((field) => [field.field.key, field.value])).toEqual([["roundCap", 3], ["escalationOwner", "sam"], ["merge", "person"]]);
  });

  it("shows an unknown block and an unknown value read-only", () => {
    expect(inspectBlock("gate", { unknown: true, kind: "vote", label: "Vote", raw: '{"kind":"vote"}' })).toMatchObject({ label: "Vote", fields: [], raw: '{"kind":"vote"}' });
    const [instructions, agent] = inspectBlock("stage", { kind: "agent", fields: { instructions: { $raw: "{}" } } }).fields;
    expect([instructions!.readOnly, agent!.readOnly]).toEqual([true, false]);
  });
});

describe("what a newer Staple added to a block this one knows", () => {
  const value = { $raw: "[1.0]" };
  const rows = (fields: readonly { field: { key: string }; value: unknown; readOnly: boolean }[]) => fields.filter((field) => field.readOnly).map((field) => [field.field.key, field.value]);

  it("has a read-only row for every setting validation names", () => {
    const flow = parseFlow('{"alarm":[1.0],"fields":{"later":[1.0]},"name":"F","schema":1,"stages":[{"alarm":[1.0],"fields":{"later":[1.0],"reviewers":[{"alarm":[1.0],"fields":{"later":[1.0],"name":"R"},"id":"r"}]},"gates":[],"id":"r","kind":"review","name":"R","outcomes":[]}]}');
    const stage = inspectBlock("stage", flow.stages[0]!);
    expect(rows(inspectFields(FLOW_FIELDS, flow.fields, undefined, flow.extra))).toEqual([["later", value], ["alarm", value]]);
    expect(rows(stage.fields)).toEqual([["later", value], ["alarm", value]]);
    expect(rows(stage.fields.find((field) => field.items)!.items![0]!.fields)).toEqual([["later", value], ["alarm", value]]);
    const named = validateFlow(flow, CONTEXT).map((problem) => problem.field).filter((field) => /later|alarm/.test(field ?? ""));
    expect(named.sort()).toEqual(["alarm", "alarm", "later", "later", "reviewers.0.alarm", "reviewers.0.later"]);
  });

  it("shows an option it does not list read-only", () => {
    expect(rows(inspectBlock("condition", { kind: "label", fields: { match: "starts-with", label: "a" } }).fields)).toEqual([["match", "starts-with"]]);
    expect(rows(inspectBlock("condition", { kind: "priority", fields: { priorities: ["urgent"] } }).fields)).toEqual([["priorities", ["urgent"]]]);
    expect(rows(inspectBlock("condition", { kind: "kind", fields: { kinds: ["anything"] } }).fields)).toEqual([]);
    expect(rows(inspectFields(FLOW_FIELDS, { roundCap: 1.5 }))).toEqual([["roundCap", 1.5]]);
  });
});

describe("a block registered from outside", () => {
  const registered: (() => void)[] = [];
  let before: string;
  let flow: Flow;

  beforeAll(() => {
    const demoed = path("demoed", "finished", { when: [{ kind: "team", fields: { team: "core" } }] });
    const written = {
      ...buildAndReview,
      stages: [
        ...buildAndReview.stages.map((stage) => (stage.id === "checks" && !stage.unknown ? { ...stage, outcomes: [path("pass", "demo"), path("fail", "build")] } : stage)),
        { id: "demo", kind: "demo", name: "Demo", fields: { audience: "team", minutes: 15 }, gates: [{ kind: "recording", fields: { url: "x" } }], outcomes: [demoed, path("demoed", "finished"), path("pass", "approval")] },
      ],
    } satisfies Flow;
    before = serializeFlow(written);
    // Read before anything knows these kinds: all of it is kept.
    expect(serializeFlow(parseFlow(before))).toBe(before);
    expect(validateFlow(parseFlow(before), CONTEXT).map((problem) => problem.stage)).toEqual(["demo"]);

    registered.push(registerFlowBlock("stage", {
      id: "demo", label: "Demo", description: "Show it.", icon: "presentation", gates: ["branch-set"], outcomes: ["pass"],
      fields: [
        { key: "audience", type: "select", default: "team", label: "Audience", options: [{ value: "team", label: "The team" }, { value: "all", label: "Everyone" }] },
        { key: "minutes", type: "integer", default: 10, min: 5, max: 60, label: "Minutes" },
      ],
    }));
    registered.push(registerFlowBlock("gate", { id: "recording", label: "Recording", description: "It was recorded.", stageKinds: ["demo"], evaluator: planPresent, fields: [{ key: "url", type: "text", default: "", required: true, label: "Link" }] }));
    registered.push(registerFlowBlock("outcome", { id: "demoed", label: "Demoed", description: "Shown.", stageKinds: ["demo"], countsRound: false, line: "forward", fields: [] }));
    registered.push(registerFlowBlock("condition", {
      id: "team", label: "Team", description: "Whose ticket it is.", fields: [{ key: "team", type: "text", default: "", required: true, label: "Team" }],
      test: (fields) => ({ of: "label", anyOf: [`team:${String(fields.team)}`] }),
    }));
    flow = parseFlow(before);
  });

  afterAll(() => {
    for (const remove of registered) remove();
    expect(labels("stage")).not.toContain("Demo");
  });

  it("is in the palette", () => {
    expect(paletteEntries("stage").at(-1)).toEqual({ id: "demo", label: "Demo", description: "Show it.", icon: "presentation", mandatory: false, block: { kind: "demo", fields: { audience: "team", minutes: 10 } } });
    expect(labels("gate", "demo")).toEqual(["Branch recorded", "Recording"]);
    expect(labels("gate", "agent")).not.toContain("Recording");
    expect(labels("outcome", "demo")).toEqual(["Pass", "Demoed"]);
    expect(labels("condition")).toContain("Team");
  });

  it("is in the inspector, with its settings", () => {
    const demo = flow.stages.at(-1)!;
    expect(inspectBlock("stage", demo).fields.map(({ field, value, options }) => [field.label, value, options?.length])).toEqual([["Audience", "team", 2], ["Minutes", 15, undefined]]);
    expect(inspectBlock("gate", demo.gates[0]!).fields.map(({ field, value }) => [field.label, value])).toEqual([["Link", "x"]]);
    const when = inspectBlock("outcome", demo.outcomes[0]!).fields.find((field) => field.field.key === "when")!;
    expect(when.conditions!.map((condition) => [condition.label, condition.fields[0]!.value])).toEqual([["Team", "core"]]);
  });

  it("is in the stored form and in validation", () => {
    expect(serializeFlow(flow)).toBe(before);
    expect(validateFlow(flow, CONTEXT)).toEqual([]);
    expect(validateFlow(withStage("demo", { fields: { minutes: 1 }, gates: [{ kind: "recording", fields: {} }] }, flow), CONTEXT)).toEqual([
      { stage: "demo", field: "minutes", message: "Minutes is a whole number from 5 to 60." },
      { stage: "demo", field: "gates.0.url", message: "Link is required." },
    ]);
  });
});

it("bundles for the browser with nothing from Node", async () => {
  const entry = ["editor-model", "validate", "stored-form", "staple-default", "conditions"].map((name) => `export * from "./src/core/flows/${name}.js";`).join("\n");
  const result = await build({ stdin: { contents: entry, resolveDir: process.cwd() }, bundle: true, write: false, platform: "browser", metafile: true, logLevel: "silent" });
  expect(Object.keys(result.metafile.inputs).filter((input) => input !== "<stdin>").every((input) => input.startsWith("src/core/flows/"))).toBe(true);
});
