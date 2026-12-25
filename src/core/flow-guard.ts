/**
 * The one place a status meets a flow. A ticket on a flow leaves its stage by an outcome, so a status
 * that would finish it or hand it on, written by whoever works it, is that outcome or it is refused.
 * The CLI, MCP and HTTP pass every status write through `throughFlow`; the stop hook and the run
 * driver ask `flowSettles` what a run's ticket has to show.
 *
 * - **Whose.** The holder's, and that of anyone who worked the ticket before while nobody holds it:
 *   giving the claim back first is no way around a gate. Anyone else's stands, as a decision past the
 *   flow that the ticket's history names (`noteStatusWrite`), and so does a person's on the web page,
 *   where moving a ticket to In progress is not working it.
 * - **Which.** One in the review, done or cancelled category. Any other puts the ticket back or sets
 *   it aside, which ends the claim and leaves the stage as it is.
 * - **What becomes of it.** With exactly one outcome that leads there, that outcome, gates and all.
 *   With none or several, a refusal that names what can be recorded.
 *
 * A ticket on no flow, Staple's own included, never gets past the first line of either.
 */
import { choiceLines, categoryAt, outcomeChoices, outcomePlace, settleOutcome, type OutcomeRecorder, type OutcomeWrite, type RecordedOutcome } from "./flow-outcomes.js";
import { stageHistory } from "./flow-records.js";
import type { WorkspaceStore } from "./store.js";
import { attemptsOfIssue, laneOf } from "./telemetry/attempt-records.js";
import { flowRow, onFlow, placeWords, type FlowRow } from "./ticket-flow.js";
import { StapleError } from "./types.js";

/** Who the web page writes as. */
const PAGE = "ui";
const SPOKEN_FOR: ReadonlySet<string | null> = new Set(["review", "done", "cancelled"]);

function rowOf(store: WorkspaceStore, ref: string): FlowRow | null {
  try {
    return flowRow(store.db, store.getIssue(ref).id);
  } catch (error) {
    // The write itself says what is wrong with the reference.
    if (error instanceof StapleError) return null;
    throw error;
  }
}

/** Whether the ticket's flow, and not the status, says what `actor` writing `status` does. */
export function flowDecides(store: WorkspaceStore, ref: string, status: string | undefined, actor: string | null): boolean {
  if (status === undefined || actor === null || !SPOKEN_FOR.has(store.categoryOf(status))) return false;
  const row = rowOf(store, ref);
  if (!row || !onFlow(row) || store.isResolvedStatus(row.status) || store.categoryOf(row.status) === store.categoryOf(status)) return false;
  if (row.checkout_agent !== null) return row.checkout_agent === actor;
  return actor !== PAGE && attemptsOfIssue(store.db, row.id).some((attempt) => attempt.agent === actor && laneOf(attempt) === "worker");
}

export interface StatusWrite {
  readonly ref: string;
  /** Absent for a write that leaves the status alone. */
  readonly status: string | undefined;
  readonly note?: string;
  readonly behindReason?: string;
}

/**
 * Make a write that may carry a status. `write` adds `patch` to its own and passes `internal` on to
 * the store; both are empty where no flow has a say, and the write is then what it always was. The
 * outcome it was, if it was one, comes back beside its result.
 */
export async function throughFlow<T>(store: WorkspaceStore, { ref, status, note, behindReason }: StatusWrite, by: OutcomeRecorder, write: (flow: OutcomeWrite) => T): Promise<{ written: T; outcome?: RecordedOutcome }> {
  if (!flowDecides(store, ref, status, by.actor)) return { written: write({ patch: {} }) };
  const { id } = store.getIssue(ref);
  return settleOutcome(store, id, { outcome: outcomeFor(store, id, status!, by), note, behindReason }, by, write, status);
}

/** The name of the one outcome that leads to a status of that category, or a refusal that names them all. */
function outcomeFor(store: WorkspaceStore, issueId: string, status: string, by: OutcomeRecorder): string {
  const place = outcomePlace(store, issueId)!;
  const choices = outcomeChoices(place, by);
  const leading = choices.filter(({ to, refusal }) => refusal === null && to !== null && categoryAt(to) === store.categoryOf(status));
  if (leading.length === 1) return leading[0]!.name;
  const { row, at, stage } = place;
  const mine = choices.filter(({ refusal }) => refusal === null);
  const why = leading.length ? `${leading.length} outcomes lead to ${status}` : mine.length ? `no outcome there leads to ${status}` : choices[0]?.refusal ?? "that stage has no outcome";
  throw new StapleError("validation", `${row.identifier} is at ${placeWords(at)}, which says how it goes on: ${why}.${choices.length ? ` Record what came of ${stage.name}:\n${choiceLines(row.identifier, leading.length ? leading : choices)}` : ""}`, {
    ref: row.identifier, stage: stage.id, status, outcomes: choices.map(({ name, to, person }) => ({ name, to: to?.id ?? null, person })),
  });
}

/** `flowDecides` for a surface that writes many rows at once: refused, for each to be recorded by itself. */
export function assertFlowSilent(store: WorkspaceStore, ref: string, status: string, actor: string): void {
  if (!flowDecides(store, ref, status, actor)) return;
  const { identifier } = store.getIssue(ref);
  throw new StapleError("validation", `${identifier} is on a flow and ${actor} works it. Record its outcome by itself: staple flow record ${identifier} <outcome>`, { ref: identifier });
}

/** What a run's ticket has to show when it is on a flow. */
export interface FlowSettlement {
  /** What its holder can record, a command to a line. */
  readonly record: string;
  /** Set when a status written past the flow is what took it out of the holder's hands: `reason` says whose. */
  readonly past: string | null;
}

/**
 * How a run judges its ticket, taken at `since`, or null on no flow, where the run's own rules hold: a
 * review and a worklog since then. An outcome was held to the gates for those, or its flow asks for
 * neither. A status written past the flow was held to nothing, so a run does not count it as done.
 */
export function flowSettles(store: WorkspaceStore, issueId: string, actor: string, since: string): FlowSettlement | null {
  const row = flowRow(store.db, issueId);
  if (!onFlow(row)) return null;
  const left = stageHistory(store.db, row.id).filter(({ kind, at }) => at >= since && ["enter", "outcome", "cap", "override"].includes(kind)).at(-1);
  const past = left?.kind === "override" && row.checkout_agent === null ? `${row.identifier} is ${row.status} by a status ${left.actor} wrote past its flow, which held it to no gate` : null;
  try {
    return { record: choiceLines(row.identifier, outcomeChoices(outcomePlace(store, issueId)!, { actor })), past };
  } catch (error) {
    // A version not here yet cannot say what to record, and is still a flow.
    if (error instanceof StapleError) return { record: `  ${error.message}`, past };
    throw error;
  }
}
