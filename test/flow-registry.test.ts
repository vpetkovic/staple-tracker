import { describe, expect, it } from "vitest";
import { COORDINATION_FLOW_GATE_BLOCKS } from "../src/core/coordination/flow-gates.js";
import { planPresent } from "../src/core/flows/gates.js";
import { conditionTest, someTicketTakes, testHolds } from "../src/core/flows/conditions.js";
import type { ConditionBlock } from "../src/core/flows/model.js";
import { allowedOn, flowBlock, flowBlocks, registerFlowBlock, type BlockCategory, type ConditionTest } from "../src/core/flows/registry.js";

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
    ["a field called $raw", { ...block, id: "twice", fields: [{ key: "list", type: "list" as const, default: [] as const, label: "L", itemLabel: "l", fields: [{ key: "$raw", type: "toggle" as const, default: false, label: "R" }] }] }, "called $raw"],
  ])("refuses %s and leaves the registry as it was", (_what, definition, message) => {
    const before = flowBlocks("outcome");
    expect(() => registerFlowBlock("outcome", definition)).toThrow(message);
    expect(flowBlocks("outcome")).toEqual(before);
    expect(flowBlock("outcome", "twice")).toBeUndefined();
  });
});

it("takes a registered block out again", () => {
  const remove = registerFlowBlock("gate", { id: "gone", label: "Gone", description: "", fields: [], stageKinds: [], evaluator: planPresent });
  expect(flowBlock("gate", "gone")).toBeDefined();
  remove();
  expect(flowBlock("gate", "gone")).toBeUndefined();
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
  });

  it.each<[string, ConditionBlock]>([
    ["an unknown block", { unknown: true, kind: "team", label: "team", raw: "{}" }],
    ["a value kept as written", { kind: "label", fields: { label: { $raw: "[1]" } } }],
    ["a label match it does not know", { kind: "label", fields: { match: "starts-with", label: "a" } }],
    ["a value match it does not know", { kind: "label-value", fields: { prefix: "risk", match: "above", value: "high" } }],
    ["a priority it does not know", { kind: "priority", fields: { priorities: ["high", "urgent"] } }],
    ["a member beside the ones it knows", { kind: "label", fields: { label: "a" }, extra: { negate: { $raw: "true" } } }],
    ["a setting beside the ones it knows", { kind: "label", fields: { label: "a", negate: { $raw: "true" } } }],
    ["a setting not filled in", { kind: "label", fields: { match: "has-not", label: "" } }],
    ["an order on a prefix without one", { kind: "label-value", fields: { prefix: "constructor", match: "at-least", value: "web" } }],
  ])("does not judge %s", (_what, condition) => {
    expect(conditionTest(condition)).toBeNull();
  });

  it("asks nothing in a block's own test for a match it does not know", () => {
    for (const [kind, fields] of [["label", { label: "a" }], ["label-value", { prefix: "risk", value: "high" }]] as const) {
      expect(flowBlock("condition", kind)!.test({ ...fields, match: "later" })).toBeNull();
    }
  });

  describe("someTicketTakes", () => {
    const test = (of: ConditionTest["of"], ...anyOf: string[]): ConditionTest => ({ of, anyOf });
    const not = (each: ConditionTest): ConditionTest => ({ ...each, not: true });
    const a = test("label", "a");
    const b = test("label", "b");

    it("finds conditions that contradict each other", () => {
      expect(someTicketTakes([a, not(a)])).toBe(false);
      expect(someTicketTakes([a, not(b)])).toBe(true);
      expect(someTicketTakes([test("label", "a", "b"), not(a)])).toBe(true);
      expect(someTicketTakes([test("label", "a", "b"), not(a), not(b)])).toBe(false);
      expect(someTicketTakes([test("kind", "bug"), test("kind", "task")])).toBe(false);
      expect(someTicketTakes([test("priority", "low", "high"), test("priority", "high")])).toBe(true);
    });

    it("adds up the earlier paths", () => {
      expect(someTicketTakes([], [[a], [not(a)]])).toBe(false);
      expect(someTicketTakes([], [[a], [not(b)]])).toBe(true);
      expect(someTicketTakes([b], [[a, b], [not(a)]])).toBe(false);
      expect(someTicketTakes([], [[test("priority", "critical", "high")], [test("priority", "medium", "low")]])).toBe(false);
      expect(someTicketTakes([], [[test("priority", "critical", "high")], [test("priority", "medium")]])).toBe(true);
    });

    it("closes the task types only when it is told all of them", () => {
      const both = [[test("kind", "bug")], [test("kind", "task")]];
      expect(someTicketTakes([], both, ["bug", "task"])).toBe(false);
      expect(someTicketTakes([], both, ["bug", "task", "spike"])).toBe(true);
      expect(someTicketTakes([], both)).toBe(true);
    });

    it("never calls a path covered by one it cannot judge", () => {
      expect(someTicketTakes([a], [[null]])).toBe(true);
      expect(someTicketTakes([a], [[a, null]])).toBe(true);
      expect(someTicketTakes([a, null], [[a]])).toBe(false);
    });

    it("gives up, saying perhaps, rather than run on", () => {
      const free = (count: number) => Array.from({ length: count }, (_, i) => [test("label", `x${i}`), test("label", `y${i}`)]);
      expect(someTicketTakes([b], [...free(3), [b]])).toBe(false);
      expect(someTicketTakes([b], [...free(20), [b]])).toBe(true);
    });
  });
});
