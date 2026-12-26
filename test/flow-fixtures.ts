/** A flow with one of everything: a condition, a check, an independent review and a person. */
import { newStage, paletteEntries } from "../src/core/flows/editor-model.js";
import type { ConditionBlock, Flow, Outcome, Stage } from "../src/core/flows/model.js";

export const path = (kind: string, to: string | null, fields: Outcome["fields"] = {}): Outcome => ({ kind, to, fields });
export const label = (name: string): ConditionBlock => ({ kind: "label", fields: { match: "has", label: name } });

export function stage(kind: string, id: string, fields: Stage["fields"], outcomes: Stage["outcomes"]): Stage {
  const entry = paletteEntries("stage").find((candidate) => candidate.block.kind === kind)!;
  const made = newStage(entry, id, { x: 0, y: 0 });
  return { ...made, name: id[0]!.toUpperCase() + id.slice(1), fields: { ...made.fields, ...fields }, outcomes };
}

export const buildAndReview: Flow = {
  schema: 1,
  name: "Build and review",
  fields: { roundCap: 3, escalationOwner: "sam", merge: "person" },
  stages: [
    { id: "start", kind: "start", name: "Claimed", position: { x: 0, y: 0 }, fields: {}, gates: [], outcomes: [path("pass", "build")] },
    stage("agent", "build", { instructions: "Work on the branch." }, [
      path("pass", "security", { name: "done", when: [label("security")] }),
      path("pass", "checks", { name: "done" }),
    ]),
    stage("check", "checks", { command: "npm test" }, [path("pass", "approval"), path("fail", "build")]),
    stage("review", "security", {}, [path("pass", "approval"), path("changes", "build"), path("escalate", "approval", { label: "round cap" })]),
    stage("person", "approval", { owner: "sam" }, [path("pass", "finished"), path("send_back", "build")]),
    stage("end", "finished", {}, []),
  ],
};

/** The flow with one stage replaced. */
export function withStage(id: string, change: Partial<Stage>, flow: Flow = buildAndReview): Flow {
  return { ...flow, stages: flow.stages.map((each) => (each.id === id ? { ...(each as Stage), ...change } : each)) };
}
