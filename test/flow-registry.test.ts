import { describe, expect, it } from "vitest";
import { COORDINATION_FLOW_GATE_BLOCKS } from "../src/core/coordination/flow-gates.js";
import { conditionTest, testHolds, testImplies } from "../src/core/flows/conditions.js";
import { allowedOn, flowBlock, flowBlocks, registerFlowBlock, type BlockCategory } from "../src/core/flows/registry.js";

const ids = (category: BlockCategory) => flowBlocks(category).map((block) => block.id);
const holds = (kind: string, fields: Record<string, string | string[]>, ticket: { kind?: string; priority?: string; labels?: string[] }) =>
  testHolds(conditionTest({ kind, fields })!, { kind: "task", priority: "medium", labels: [], ...ticket });

describe("the shipped blocks", () => {
  it("registers every stage, gate, outcome and condition kind", () => {
    expect(ids("stage")).toEqual(["start", "agent", "check", "review", "person", "end"]);
    expect(ids("gate")).toEqual([
      "worklog-current", "branch-set", "plan-present", "check-evidence", "review-recorded", "independent-review", "findings-classified",
      "pr-linked", "checks-passing", "criteria-marked", "person-decision", ...COORDINATION_FLOW_GATE_BLOCKS,
    ]);
    expect(ids("condition")).toEqual(["kind", "label", "label-value", "priority"]);
  });

  it("counts a round for changes, fail and send back only", () => {
    expect(Object.fromEntries(flowBlocks("outcome").map((outcome) => [outcome.id, outcome.countsRound]))).toEqual({
      pass: false, changes: true, fail: true, needs_info: false, escalate: false, merged: false, send_back: true,
    });
  });

  it("asks for a review-category status on the person stage alone", () => {
    expect(flowBlocks("stage").filter((stage) => stage.statusCategory).map((stage) => [stage.id, stage.statusCategory])).toEqual([["person", "review"]]);
  });

  it("keeps person decisions to person stages and gates off the start and the end", () => {
    expect(allowedOn("gate", "person-decision", "person")).toBe(true);
    expect(allowedOn("gate", "person-decision", "agent")).toBe(false);
    for (const gate of ids("gate")) for (const kind of ["start", "end"]) expect(allowedOn("gate", gate, kind)).toBe(false);
  });
});

describe("registration", () => {
  const block = { label: "X", description: "", fields: [], stageKinds: [], countsRound: false, line: "forward" as const };

  it.each([
    ["a repeated id", { ...block, id: "pass" }, "already registered"],
    ["an id that is not a slug", { ...block, id: "Not Ok" }, "an id is"],
    ["a word the command line uses", { ...block, id: "show" }, "reserved"],
    ["a field all outcomes already have", { ...block, id: "twice", fields: [{ key: "when", type: "toggle" as const, default: false, label: "When" }] }, "describes a field twice"],
  ])("refuses %s and leaves the registry as it was", (_what, definition, message) => {
    const before = flowBlocks("outcome");
    expect(() => registerFlowBlock("outcome", definition)).toThrow(message);
    expect(flowBlocks("outcome")).toEqual(before);
    expect(flowBlock("outcome", "twice")).toBeUndefined();
  });
});

describe("conditions", () => {
  it("judges task type, priority and label", () => {
    expect(holds("kind", { kinds: ["bug", "chore"] }, { kind: "bug" })).toBe(true);
    expect(holds("kind", { kinds: ["bug"] }, { kind: "task" })).toBe(false);
    expect(holds("priority", { priorities: ["critical", "high"] }, { priority: "high" })).toBe(true);
    expect(holds("label", { label: "security" }, { labels: ["ui", "security"] })).toBe(true);
    expect(holds("label", { match: "has-not", label: "security" }, { labels: ["ui"] })).toBe(true);
    expect(holds("label", { match: "has-not", label: "security" }, { labels: ["ui", "security"] })).toBe(false);
  });

  it("orders risk values and takes any other prefix as it is", () => {
    const risk = (match: string, value: string, on: string) => holds("label-value", { prefix: "risk", match, value }, { labels: [on] });
    expect(["low", "medium", "high", "critical"].map((value) => risk("at-least", "high", `risk:${value}`))).toEqual([false, false, true, true]);
    expect(["low", "medium", "high", "critical"].map((value) => risk("at-most", "medium", `risk:${value}`))).toEqual([true, true, false, false]);
    expect(risk("at-least", "low", "surface:web")).toBe(false);
    expect(holds("label-value", { prefix: "surface", value: "web" }, { labels: ["surface:web"] })).toBe(true);
    expect(holds("label-value", { prefix: "constructor", match: "at-least", value: "web" }, { labels: ["constructor:web"] })).toBe(false);
  });

  it("does not judge a condition or a setting it cannot read", () => {
    expect(conditionTest({ unknown: true, kind: "team", label: "team", raw: "{}" })).toBeNull();
    expect(conditionTest({ kind: "label", fields: { label: { $raw: "[1]" } } })).toBeNull();
  });

  it("knows when one condition is inside another", () => {
    const implies = (a: [string, Record<string, string | string[]>], b: [string, Record<string, string | string[]>]) =>
      testImplies(conditionTest({ kind: a[0], fields: a[1] })!, conditionTest({ kind: b[0], fields: b[1] })!);
    const risk = (value: string): [string, Record<string, string>] => ["label-value", { prefix: "risk", match: "at-least", value }];
    expect(implies(risk("high"), risk("medium"))).toBe(true);
    expect(implies(risk("medium"), risk("high"))).toBe(false);
    expect(implies(["kind", { kinds: ["bug"] }], ["priority", { priorities: ["low"] }])).toBe(false);
    expect(implies(["label", { label: "a" }], ["label", { match: "has-not", label: "a" }])).toBe(false);
    expect(implies(["label", { match: "has-not", label: "a" }], ["label", { match: "has-not", label: "a" }])).toBe(true);
  });
});
