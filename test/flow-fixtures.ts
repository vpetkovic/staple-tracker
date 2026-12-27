/** A flow with one of everything: a condition, a check, an independent review and a person. */
import { flowVersions, ticketFlowState } from "../src/core/flow-records.js";
import { addStageEntry, setTicketFlow } from "../src/core/flow-store.js";
import { newStage, paletteEntries } from "../src/core/flows/editor-model.js";
import type { ConditionBlock, Flow, ListItem, Outcome, Stage, StageBlock } from "../src/core/flows/model.js";
import { sessionStamp, type StampSource } from "../src/core/session-identity.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { askedAtEntry, factsOf, flowRow, readableFlow } from "../src/core/ticket-flow.js";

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

const ruled = (made: Stage, ...gates: string[]): Stage => ({ ...made, gates: gates.map((kind) => ({ kind, fields: {} })) });
/** Build, Checks, Review and Approval one after the other, with a way back from each and one out at the round cap. Nobody placed its stages. */
export const oneLine: Flow = {
  ...buildAndReview,
  stages: [
    buildAndReview.stages[0]!,
    ruled(stage("agent", "build", { instructions: "Work on the branch." }, [path("pass", "checks", { name: "done" })]), "worklog-current"),
    ruled(stage("check", "checks", { command: "npm test" }, [path("pass", "review"), path("fail", "build")]), "worklog-current"),
    ruled(stage("review", "review", {}, [path("pass", "approval"), path("changes", "build"), path("escalate", "approval", { label: "round cap" })]), "worklog-current", "review-recorded"),
    ruled(stage("person", "approval", { owner: "sam" }, [path("pass", "finished", { name: "approve" }), path("send_back", "build")]), "person-decision"),
    stage("end", "finished", {}, []),
  ].map(({ position: _, ...each }) => each as StageBlock),
};

/** The flow with one stage replaced. */
export function withStage(id: string, change: Partial<Stage>, flow: Flow = buildAndReview): Flow {
  return { ...flow, stages: flow.stages.map((each) => (each.id === id ? { ...(each as Stage), ...change } : each)) };
}

export const reviewer = (id: string, fields: Record<string, unknown> = {}): ListItem =>
  ({ id, fields: { name: id[0]!.toUpperCase() + id.slice(1), when: [] as ConditionBlock[], suggestedAgent: "", independence: "session", ...fields } });

const GATES: Readonly<Record<string, readonly string[]>> = {
  build: ["worklog-current", "branch-set", "plan-present", "check-evidence", "findings-classified", "pr-linked", "checks-passing", "criteria-marked", "sources-current", "verified-current", "checkpoints-met"],
  checks: ["worklog-current", "check-evidence"],
  security: ["worklog-current", "review-recorded", "independent-review", "findings-classified"],
  approval: ["person-decision"],
};
/** The flow with every gate there is, on a stage that takes it. */
export const gated = (reviewers: readonly ListItem[] = [reviewer("security")]): Flow => ({
  ...buildAndReview, stages: buildAndReview.stages.map((each) => ({
    ...(each as Stage), gates: (GATES[each.id] ?? []).map((kind) => ({ kind, fields: {} })), ...(each.id === "security" ? { fields: { ...(each as Stage).fields, reviewers } } : {}),
  })),
});

/**
 * What recording an outcome does to a ticket's place: it is at the next stage, and one line of its
 * history says who took it there. `again` begins another round; a `refused` one leaves it where it is.
 */
export function walkTo(store: WorkspaceStore, issueId: string, to: string, { source, actor = "bot", kind = "outcome", again = false }: { source: StampSource; actor?: string; kind?: "outcome" | "refused"; again?: boolean }): void {
  store.journaled(() => {
    const at = ticketFlowState(store.db, issueId)!;
    const { stored } = flowVersions(store.db, at.flowId!).find(({ versionId }) => versionId === at.flowVersionId)!;
    const next = kind === "refused" ? at : setTicketFlow(store, issueId, { ...at, flowStage: to, flowRound: at.flowRound! + (again ? 1 : 0) }, at.flowStateVersion, actor);
    const { session, sharedSession, process, provider } = sessionStamp(source);
    addStageEntry(store, {
      issueId, flowId: at.flowId!, versionId: at.flowVersionId!, stage: at.flowStage!, round: at.flowRound!, kind, outcome: "pass", toStage: to, stateVersion: next.flowStateVersion!, session,
      gates: null, conditions: null, evidenceIds: null, reviewIds: null, note: null,
      detail: { process, sharedSession, provider, ...askedAtEntry(readableFlow(stored)!.stages.find(({ id }) => id === to), factsOf(flowRow(store.db, issueId))) },
    }, actor);
  });
}
