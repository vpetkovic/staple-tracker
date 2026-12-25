/** What the rows of Settings → Flows write, and which row a refusal is shown on. */
import { describe, expect, it, vi } from "vitest";
import type { FlowSettingChoices } from "../../../../core/flow-settings";
import {
  flowLabel, flowsHref, hasOwnFlows, kindRow, newFlowProblem, publishersProblem, refusedRow, sameSetting, tidied, typedNames, withChosen, withFloorGate,
  withKindFlow, withNewFlowValue, type NewFlowField,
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
    expect(withNewFlowValue({ escalationOwner: "sam", roundCap: 5 }, CAP, 3)).toEqual({ escalationOwner: "sam" });
  });

  it("is unchanged when its rows are changed and put back, in any order", () => {
    const held = { bug: "f1", task: "f2" };
    expect(sameSetting(withKindFlow(withKindFlow(held, "bug", null), "bug", "f1"), held)).toBe(true);
    expect(sameSetting(withKindFlow(held, "bug", "f2"), held)).toBe(false);
    const floor = { review: ["independent-review", "review-recorded"] };
    expect(sameSetting(withFloorGate(withFloorGate(floor, "review", "independent-review", false), "review", "independent-review", true), floor)).toBe(true);
  });

  it("refuses a round cap outside its range, or that is not a whole number", () => {
    expect(newFlowProblem(CAP, 20)).toBeNull();
    for (const value of [0, 21, 2.5, "", "three"]) expect(newFlowProblem(CAP, value), String(value)).toBe("A whole number from 1 to 20.");
  });
});

describe("the people who may publish", () => {
  it("keeps what is typed and saves the names in it once each", () => {
    const typed = typedNames("sam, kim,,  sam ");
    expect(typed.join(",")).toBe("sam, kim,,  sam ");
    expect(tidied([{ op: "set", key: "flows.publishers", value: typed }])).toEqual([{ op: "set", key: "flows.publishers", value: ["sam", "kim"] }]);
  });

  it("does not let a cleared field open publishing to everyone", () => {
    expect(publishersProblem(typedNames(" , "))).toBe("Name at least one person, or choose Every person.");
    expect(publishersProblem([])).toBeNull();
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
