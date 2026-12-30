/**
 * The one place a status meets a flow. A ticket on a flow leaves its stage by an outcome, so a status
 * that would finish it or hand it on is that outcome, or it is refused. The CLI, MCP and HTTP pass
 * every status write through `throughFlow`; the stop hook and the run driver ask `flowSettles` what a
 * run's ticket has to show.
 *
 * - **Whose.** Anyone's who is not a person deciding: `person` says so, and only the surface knows. A
 *   person's stands, as a decision past the flow that the ticket's history names (`noteStatusWrite`).
 * - **Which.** One in the review, done or cancelled category, which becomes the one outcome that leads
 *   there and says the work is done, gates and all. With none or several it is refused, naming what
 *   can be recorded. Any other puts the ticket back or sets it aside, ends the claim, and leaves the
 *   stage as it is.
 * - **What nobody else moves.** A ticket blocked at its round cap, one that waits on a person, and a
 *   finished one, which is only reopened.
 * - **Before the flow.** One that a flow will take at its first claim starts by that claim. It can be
 *   cancelled without.
 *
 * A ticket that neither is on a flow nor will be, Staple's own included, is none of its business.
 */
import { choiceLines, categoryAt, outcomeChoices, outcomePlace, settleOutcome, type OutcomeRecorder, type OutcomeWrite, type RecordedOutcome } from "./flow-outcomes.js";
import type { FlowActor } from "./flow-actions.js";
import { stageHistory } from "./flow-records.js";
import { BUILT_IN_FLOW, resolveFlow } from "./flow-resolution.js";
import { nextSessionStage } from "./flow-stage-block.js";
import { flowBlock } from "./flows/registry.js";
import type { WorkspaceStore } from "./store.js";
import { capBlock, capWords, everStarted, flowRow, onFlow, placeWords, versionWords, type FlowRow } from "./ticket-flow.js";
import { StapleError } from "./types.js";

export interface StatusWrite {
  readonly ref: string;
  /** Absent for a write that leaves the status alone. */
  readonly status: string | undefined;
  /** It says who has to unblock the ticket, or what they have to do. */
  readonly unblocks?: boolean;
  readonly note?: string;
  readonly behindReason?: string;
}

const HANDED_ON: ReadonlySet<string | null> = new Set(["review", "done", "cancelled"]);

function rowOf(store: WorkspaceStore, ref: string): FlowRow | null {
  try {
    return flowRow(store.db, store.getIssue(ref).id);
  } catch (error) {
    // The write itself says what is wrong with the reference.
    if (error instanceof StapleError) return null;
    throw error;
  }
}

/** What a flow makes of a write: why it is refused, or the ticket whose outcome it is. Null when it has no say. */
type Answer = { readonly row: FlowRow; readonly refusal?: string } | null;

function answerTo(store: WorkspaceStore, { ref, status, unblocks }: StatusWrite, { actor, person }: FlowActor): Answer {
  if (person || (status === undefined && !unblocks)) return null;
  const row = rowOf(store, ref);
  if (!row) return null;
  const to = status === undefined ? null : store.categoryOf(status);
  if (status !== undefined && to === null) return null;
  // Every write to one that was voided is refused, by the write itself.
  if (row.voided_at) return null;
  if (!onFlow(store, row)) return beforeItsFlow(store, row, to);

  const capped = capBlock(store, row);
  if (capped) return { row, refusal: capWords(row.identifier, capped) };
  const from = store.categoryOf(row.status);
  if (to === null || to === from) return null;
  if (store.isResolvedStatus(row.status)) {
    return HANDED_ON.has(to) ? { row, refusal: `${row.identifier} is ${row.status}. Reopen it and work it again: staple status ${row.identifier} ${store.primaryStatusFor("ready")}` } : null;
  }
  if (HANDED_ON.has(to)) return { row };
  // Whoever holds it there may give it back. Anyone else would take it from the person it waits on.
  if (row.checkout_agent === actor) return null;
  const waits = outcomePlace(store, row.id)!;
  return waits.stage.kind === "person" ? { row, refusal: outcomeChoices(waits, { actor })[0]?.refusal ?? `${row.identifier} waits on a person.` } : null;
}

/** A ticket nobody has started, which its first claim will put on a flow: it is not handed on before that. */
function beforeItsFlow(store: WorkspaceStore, row: FlowRow, to: string | null): Answer {
  if (row.flow_id || (to !== "review" && to !== "done") || everStarted(store, row)) return null;
  const { flow } = resolveFlow(store, row.id);
  if (!flow || flow.flowId === BUILT_IN_FLOW.flowId) return null;
  return { row, refusal: `${row.identifier} follows ${versionWords(flow)}, which begins with a claim. Claim it first: staple checkout ${row.identifier}` };
}

/** Whether the ticket's flow, and not the write, says what comes of it. */
export const flowDecides = (store: WorkspaceStore, write: StatusWrite, by: FlowActor): boolean => answerTo(store, write, by) !== null;

/**
 * Make a write that may carry a status. `write` adds `patch` to its own and passes `internal` on to
 * the store. Where no flow has a say, `patch` is what closing behind a source takes and nothing else,
 * and the write is what it always was. The outcome it was, if it was one, comes back beside its result.
 */
export async function throughFlow<T>(store: WorkspaceStore, status: StatusWrite, by: OutcomeRecorder, write: (flow: OutcomeWrite) => T): Promise<{ written: T; outcome?: RecordedOutcome }> {
  const answer = answerTo(store, status, by);
  if (answer === null) {
    const patch = status.status && store.categoryOf(status.status) === "done"
      ? await (await import("./coordination/verify.js")).checkCompletion(store, status.ref, status.status, status.behindReason)
      : {};
    return { written: write({ patch, internal: { writer: { person: by.person ?? undefined, stamp: by.stamp } } }) };
  }
  const { row, refusal } = answer;
  // Taking it on by a status is a claim, and refused as one.
  const code = status.status !== undefined && store.categoryOf(status.status) === "active" ? "gated" : "validation";
  if (refusal !== undefined) throw new StapleError(code, refusal, { ref: row.identifier, status: row.status });
  return settleOutcome(store, row.id, { outcome: outcomeFor(store, row.id, status.status!, by), note: status.note, behindReason: status.behindReason }, by, write, status.status);
}

/** The name of the one outcome that takes the work there, or a refusal that names them all. */
function outcomeFor(store: WorkspaceStore, issueId: string, status: string, by: OutcomeRecorder): string {
  const place = outcomePlace(store, issueId)!;
  const wanted = store.categoryOf(status);
  const choices = outcomeChoices(place, by);
  // Asking for an answer or for somebody to decide is not handing the work on, wherever it leads.
  const handsOn = (kind: string) => (wanted === "review" ? flowBlock("outcome", kind)?.line === "forward" : flowBlock("outcome", kind)?.line !== "exit");
  const leading = choices.filter(({ kind, to, refusal }) => refusal === null && to !== null && categoryAt(to) === wanted && handsOn(kind));
  if (leading.length === 1) return leading[0]!.name;
  const { row, at, stage } = place;
  const mine = choices.filter(({ refusal }) => refusal === null);
  const why = leading.length ? `${leading.length} outcomes lead to ${status}` : `no outcome there leads to ${status}`;
  const lead = mine.length || !choices.length ? `${row.identifier} is at ${placeWords(at)}, which says how it goes on: ${why}. Record what came of ${stage.name}:` : choices[0]!.refusal!;
  throw new StapleError("validation", `${lead}\n${choiceLines(row.identifier, leading.length ? leading : choices)}`, {
    ref: row.identifier, stage: stage.id, status, outcomes: choices.map(({ name, to, person }) => ({ name, to: to?.id ?? null, person })),
  });
}

/** `throughFlow` for a surface that writes many rows at once: refused, for each to be recorded by itself. */
export function assertFlowSilent(store: WorkspaceStore, ref: string, status: string, by: FlowActor): void {
  const answer = answerTo(store, { ref, status }, by);
  if (!answer) return;
  const { identifier } = answer.row;
  throw new StapleError("validation", answer.refusal ?? `${identifier} is on a flow. Record its outcome by itself: staple flow record ${identifier} <outcome>`, { ref: identifier });
}

/** What a run's ticket has to show when it is on a flow. */
export interface FlowSettlement {
  /** What its holder can record, a command to a line. */
  readonly record: string;
  /** Set when a status written past the flow is what took it out of the holder's hands: `reason` says whose. */
  readonly past: string | null;
  /** The stage its outcome took it to, where the review has to come from another session: this one is done with it. */
  readonly nextSession: string | null;
}

/**
 * How a run judges its ticket, taken at `since`, or null on no flow, where the run's own rules hold: a
 * review and a worklog since then. An outcome was held to the gates for those, or its flow asks for
 * neither. A person's status is their decision, and the run's work ends with it. Any other written past
 * the flow was held to nothing, so a run does not count it as done.
 */
export function flowSettles(store: WorkspaceStore, issueId: string, actor: string, since: string): FlowSettlement | null {
  const row = flowRow(store.db, issueId);
  if (!onFlow(store, row)) return null;
  const left = stageHistory(store.db, row.id).filter(({ kind, at }) => at >= since && ["enter", "outcome", "cap", "override"].includes(kind)).at(-1);
  const past = left?.kind === "override" && left.detail?.person === undefined && row.checkout_agent === null ? `${row.identifier} is ${row.status} by a status ${left.actor} wrote past its flow, which held it to no gate` : null;
  const nextSession = nextSessionStage(store, issueId, since);
  try {
    return { record: choiceLines(row.identifier, outcomeChoices(outcomePlace(store, issueId)!, { actor })), past, nextSession };
  } catch (error) {
    // A version not here yet cannot say what to record, and is still a flow.
    if (error instanceof StapleError) return { record: `  ${error.message}`, past, nextSession };
    throw error;
  }
}
