/** What the rows of Settings → Flows write, and which row a refusal is shown on. */
import { describe, expect, it, vi } from "vitest";
import type { FlowSettingChoices } from "../../../../core/flow-settings";
import {
  alwaysOn, floorGates, flowLabel, flowsHref, goneKinds, hasOwnFlows, isDrawn, kindRow, namesIn, newFlowProblem, publishersProblem, refusedRow, sameSetting,
  saysOfNewFlow, withChosen, withFloorGate, withKindFlow, type NewFlowField,
} from "./flows-settings";

/** The views this build has a page for. */
const pages = vi.hoisted(() => new Set<string>());
vi.mock("../lib/session-url", () => ({ viewFromSlug: (slug: string) => (pages.has(slug) ? slug : null) }));

const CAP: NewFlowField = { key: "roundCap", type: "integer", default: 3, min: 1, max: 20, label: "Round cap" };
const CHOICES: FlowSettingChoices = {
  flows: [{ flowId: "staple-default", name: "Staple default", reason: null }, { flowId: "f1", name: "Bug fix", reason: null }, { flowId: "f2", name: "Build and review", reason: null }],
  flowlessKinds: ["milestone"],
  stages: [{ id: "review", label: "Review", gates: [{ id: "review-recorded", label: "Review recorded", description: "", always: false }] }],
  newFlow: [CAP],
  changes: {},
};

describe("a setting that holds several rows", () => {
  it("drops a row that is back at what holds without it", () => {
    expect(withKindFlow({ bug: "f1" }, "task", "f2")).toEqual({ bug: "f1", task: "f2" });
    expect(withKindFlow({ bug: "f1", task: "f2" }, "bug", null)).toEqual({ task: "f2" });
    expect(withFloorGate({}, "review", "review-recorded", true)).toEqual({ review: ["review-recorded"] });
    expect(withFloorGate({ review: ["review-recorded"], check: ["check-evidence"] }, "review", "review-recorded", false)).toEqual({ check: ["check-evidence"] });
    expect(saysOfNewFlow([CAP], { escalationOwner: "sam", roundCap: 3 })).toEqual({ escalationOwner: "sam" });
    expect(saysOfNewFlow([CAP], { roundCap: 5 })).toEqual({ roundCap: 5 });
  });

  it("is unchanged when its rows are changed and put back, in any order", () => {
    const held = { bug: "f1", task: "f2" };
    expect(sameSetting(withKindFlow(withKindFlow(held, "bug", null), "bug", "f1"), held)).toBe(true);
    expect(sameSetting(withKindFlow(held, "bug", "f2"), held)).toBe(false);
    const floor = { review: ["independent-review", "review-recorded"] };
    expect(sameSetting(withFloorGate(withFloorGate(floor, "review", "independent-review", false), "review", "independent-review", true), floor)).toBe(true);
    // Written by hand, a row may list nothing, or a gate twice.
    expect(sameSetting({ review: [], check: ["a", "a"] }, { check: ["a"] })).toBe(true);
    expect(sameSetting({ check: ["a", "b"] }, { check: ["a"] })).toBe(false);
  });

  it("refuses a round cap outside its range, or that is not a whole number", () => {
    expect(newFlowProblem(CAP, 20)).toBeNull();
    for (const value of [0, 21, 2.5, "", "three"]) expect(newFlowProblem(CAP, value), String(value)).toBe("A whole number from 1 to 20.");
  });
});

describe("the people who may publish", () => {
  it("are the names in the field, once each", () => {
    expect(namesIn("sam, kim,,  sam ")).toEqual(["sam", "kim"]);
  });

  it("does not let a cleared field open publishing to everyone", () => {
    expect(publishersProblem(namesIn(" , "))).toBe("Name at least one person, or choose Every person.");
    expect(publishersProblem([])).toBeNull();
    expect(publishersProblem(["sam"])).toBeNull();
  });
});

describe("the gates every flow keeps", () => {
  const gate = (id: string, always = false) => ({ id, label: id.toUpperCase(), description: "", always });
  const stages = [
    { id: "agent", label: "Agent work", gates: [gate("worklog"), gate("signed", true)].map((each) => ({ ...each, always: true })) },
    { id: "review", label: "Review", gates: [gate("worklog", true), gate("recorded")] },
    { id: "person", label: "Person", gates: [gate("approved")] },
  ];

  it("lists each one no stage can be without, with the stages it holds", () => {
    expect(alwaysOn(stages).map(({ gate: { id }, stages: held }) => [id, held])).toEqual([["worklog", ["Agent work", "Review"]], ["signed", ["Agent work"]]]);
  });

  it("counts a gate once, and leaves out the one that is there anyway", () => {
    const { gates, kept } = floorGates(stages[1]!, ["worklog", "recorded", "recorded", "newer", "newer"]);
    expect(kept.map(({ id }) => id)).toEqual(["recorded", "newer"]);
    expect(gates.map(({ id }) => id)).toEqual(["recorded", "newer"]);
    expect(floorGates(stages[1]!, ["worklog"]).kept).toEqual([]);
  });
});

describe("a task type that went", () => {
  it("is one a draft gives a flow, and not one the store already holds", () => {
    const kinds = [{ id: "task" }, { id: "bug" }];
    expect(goneKinds({ bug: "f1", spike: "f1", chore: "f2" }, { chore: "f2" }, kinds)).toEqual(["spike"]);
  });
  it("has no row to say why it was refused", () => {
    expect(isDrawn(kindRow("spike"), [{ id: "bug" }])).toBe(false);
    expect(isDrawn(kindRow("bug"), [{ id: "bug" }])).toBe(true);
    expect(isDrawn("flows.default", [])).toBe(true);
    expect(isDrawn("flows.default", null)).toBe(false);
    expect(isDrawn("flows.floor", null)).toBe(true);
  });
});

describe("a flow", () => {
  it("says what became of one a setting still names", () => {
    expect(flowLabel({ flowId: "f1", name: "Bug fix", reason: "removed" })).toBe("Bug fix (removed)");
    expect(flowLabel({ flowId: "f1", name: null, reason: "missing" })).toBe("f1 (not on this device)");
  });
  it("is still named when it was chosen here and has gone since", () => {
    const [staples, bugFix, review] = CHOICES.flows;
    const seen = new Map(CHOICES.flows.map((flow) => [flow.flowId, flow]));
    expect(withChosen([staples!, review!], ["f1", "f2", "f1"], seen)).toEqual([staples, review, { ...bugFix, reason: "removed" }]);
    expect(withChosen([staples!, review!], ["f2"], seen)).toEqual([staples, review]);
  });
  it("is one to choose only when it is not Staple's own", () => {
    expect(hasOwnFlows(CHOICES.flows.slice(0, 1))).toBe(false);
    expect(hasOwnFlows(CHOICES.flows)).toBe(true);
  });
  it("has a page to open only in a build that has one", () => {
    expect(flowsHref("orchard")).toBeNull();
    pages.add("flows");
    expect(flowsHref("orchard")).toBe("?ws=orchard&view=flows");
    expect(flowsHref(undefined)).toBe("?view=flows");
  });
});

describe("the row a refusal is shown on", () => {
  const served = { byKind: { task: "f2" } };
  const byKind = { op: "set", key: "flows.byKind", value: { task: "f2", bug: "f1" } } as const;
  const floor = { op: "set", key: "flows.floor", value: { review: ["review-recorded"] } } as const;
  const workspace = { op: "set", key: "flows.default", value: "f2" } as const;

  it("is the one that names the flow, the type or the gate", () => {
    const ops = [workspace, byKind, floor];
    expect(refusedRow("Bug fix was removed, or the ticket it was set on is gone.", ops, CHOICES, served)).toBe(kindRow("bug"));
    expect(refusedRow("Build and review has no published version for a ticket to follow.", ops, CHOICES, served)).toBe("flows.default");
    expect(refusedRow("Review recorded is not a gate a stage of the kind Person can have.", ops, CHOICES, served)).toBe("flows.floor");
    expect(refusedRow("The workspace is read-only.", ops, CHOICES, served)).toBeNull();
  });

  it("is the only one that changed, whatever the refusal says", () => {
    expect(refusedRow("Something else.", [byKind], CHOICES, served)).toBe(kindRow("bug"));
  });
});
