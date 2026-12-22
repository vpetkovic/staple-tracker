/**
 * Retractable actions: the seam future retraction workflows register with. An action names
 * what it retracts, whether only a person may retract it, and how. Each action keeps its own
 * record of the retraction; this module only routes and enforces who may ask.
 *
 * The one action today is a source verdict (a verification, a not-affected or a follow-up),
 * withdrawn by a person through `answerSource` with `kind: "withdraw"`.
 */
import type { WorkspaceStore } from "../store.js";
import { StapleError, type PersonDecision } from "../types.js";
import { answerSource } from "./verify.js";

export interface RetractableAction<Input = unknown, Result = unknown> {
  /** The registry key, e.g. `source_verdict`. */
  kind: string;
  /** What is retracted, in a person's words. */
  label: string;
  /** Only a person, never an agent, may retract it. */
  personOnly: boolean;
  /** The refusal an agent gets for a person-only action. */
  refusal: string;
  retract(store: WorkspaceStore, input: Input, actor: string, person?: PersonDecision): Promise<Result>;
}

export type RetractableActionInfo = Pick<RetractableAction, "kind" | "label" | "personOnly">;

const registry = new Map<string, RetractableAction<never, unknown>>();

export function registerRetractableAction<Input, Result>(action: RetractableAction<Input, Result>): void {
  if (registry.has(action.kind)) throw new StapleError("conflict", `A retractable action ${action.kind} is already registered.`);
  registry.set(action.kind, action as unknown as RetractableAction<never, unknown>);
}

export function listRetractableActions(): RetractableActionInfo[] {
  return [...registry.values()].map(({ kind, label, personOnly }) => ({ kind, label, personOnly }));
}

export async function retractAction(store: WorkspaceStore, kind: string, input: unknown, actor: string, person?: PersonDecision): Promise<unknown> {
  const action = registry.get(kind);
  if (!action) throw new StapleError("not_found", `Nothing named ${kind} can be retracted.`);
  if (action.personOnly && !person) throw new StapleError("forbidden", action.refusal);
  return action.retract(store, input as never, actor, person);
}

/** Which verdict to withdraw: the consumer, the source and the verdict's id. */
export interface SourceVerdictRetraction {
  source: string;
  consumer: string;
  workspace?: string;
  supersedes: string;
  reason?: string;
}

registerRetractableAction<SourceVerdictRetraction, Awaited<ReturnType<typeof answerSource>>>({
  kind: "source_verdict",
  label: "Withdraw a verdict",
  personOnly: true,
  refusal: "Only a person can withdraw a verdict.",
  retract: (store, input, actor, person) => {
    if (!input || typeof input !== "object" || !input.supersedes) throw new StapleError("validation", "Name the verdict to withdraw.");
    const { source, consumer, workspace, supersedes, reason } = input;
    return answerSource(store, { source, consumer, workspace, supersedes, reason, kind: "withdraw" }, actor, person);
  },
});
