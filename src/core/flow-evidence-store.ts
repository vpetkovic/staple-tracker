/**
 * Recording a review, a check or the answer to a finding on a ticket. Anyone may, on any ticket, on
 * a flow or not. A record is never changed, so a finding answered again is another record. Each is
 * stamped with what the environment of the process writing it says about its session
 * (`SessionStamp`), a guard against accidental self-review and not proof. The reads are in
 * `flow-evidence.ts`.
 */
import type { DatabaseSync } from "node:sqlite";
import { viewsOf, type EvidenceRecord, type FindingRecord, type FlowFindingDisposition, type ReviewRecord, type StoredRecord, type TicketRecord } from "./flow-evidence.js";
import { FINDING_DISPOSITIONS, REVIEW_VERDICTS, flowRecords, ticketFlowState, type WithId } from "./flow-records.js";
import { addFlowRecord } from "./flow-store.js";
import { sessionStamp, type StampSource } from "./session-identity.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError } from "./types.js";

/** What may name the ticket it was filed as: the other two are answered where the finding was made. */
const FILED: readonly FlowFindingDisposition[] = ["blocker", "follow-up", "independent"];
/** Well under what the wire carries: a ticket's records are read together. */
const TEXT_LIMIT = 4_000;

export interface ReviewInput {
  verdict: string;
  reviewer: string;
  findings: number;
  note?: string | null;
}
export interface EvidenceInput {
  command: string;
  exitCode: number;
  summary: string;
}
export interface FindingInput {
  /** The review, by its id or at least the first 8 characters of it. */
  review: string;
  number: number;
  disposition: string;
  ticket?: string | null;
  note?: string | null;
}

/** What a write answers: the ticket and the record, as every read of it shows them. */
export type Recorded<R> = { ref: string } & R;

export function recordReview(store: WorkspaceStore, ref: string, input: ReviewInput, actor: string, source?: StampSource): Recorded<ReviewRecord> {
  const data = {
    reviewer: required(input.reviewer, "The reviewer", 512),
    verdict: oneOf(REVIEW_VERDICTS, input.verdict, "A verdict"),
    findings: whole(input.findings, 0, "The number of findings"),
    note: optional(input.note, "The note"),
  };
  return record(store, ref, actor, source, () => ({ type: "review", data })) as Recorded<ReviewRecord>;
}

export function recordEvidence(store: WorkspaceStore, ref: string, input: EvidenceInput, actor: string, source?: StampSource): Recorded<EvidenceRecord> {
  const data = {
    command: required(input.command, "The command"),
    exitCode: whole(input.exitCode, -Infinity, "The exit code"),
    summary: required(input.summary, "The summary"),
  };
  return record(store, ref, actor, source, () => ({ type: "evidence", data })) as Recorded<EvidenceRecord>;
}

export function recordFinding(store: WorkspaceStore, ref: string, input: FindingInput, actor: string, source?: StampSource): Recorded<FindingRecord> {
  const number = whole(input.number, 1, "A finding's number");
  const disposition = oneOf(FINDING_DISPOSITIONS, input.disposition, "A disposition");
  const note = optional(input.note, "The note");
  if (input.ticket != null && !FILED.includes(disposition)) {
    throw new StapleError("validation", `A finding answered ${disposition} is not filed as a ticket. Only ${listOf(FILED)} name one.`);
  }
  return record(store, ref, actor, source, (issueId) => {
    const review = reviewOf(store.db, issueId, input.review);
    if (number > review.data.findings) {
      throw new StapleError("validation", `Review ${short(review.id)} counted ${review.data.findings} finding${review.data.findings === 1 ? "" : "s"}, so it has no finding ${number}.`);
    }
    return { type: "finding", data: { reviewId: review.id, number, disposition, ticket: input.ticket == null ? null : filedTicket(store, issueId, input.ticket), note } };
  }) as Recorded<FindingRecord>;
}

/** The ticket a finding was filed as, by id, which no renumber changes. */
function filedTicket(store: WorkspaceStore, issueId: string, ref: string): string {
  const { id, identifier, kind } = store.writeTarget(ref);
  if (id === issueId) throw new StapleError("validation", `A finding in ${identifier} is not filed as ${identifier} itself. Name the ticket made for it, or answer fix-here.`);
  if (kind === "idea") throw new StapleError("validation", `${identifier} is an idea. A finding is filed as a ticket.`);
  return id;
}

type ContentOf<R> = R extends StoredRecord ? Pick<R, "type" | "data"> : never;

function record(store: WorkspaceStore, ref: string, actor: string, source: StampSource | undefined, content: (issueId: string) => ContentOf<StoredRecord>): Recorded<TicketRecord> {
  const who = required(actor, "Who records it", 512);
  return store.journaled(() => {
    const issue = store.writeTarget(ref);
    if (issue.kind === "idea") throw new StapleError("validation", "Reviews, checks and findings are recorded on a ticket, and an idea is not one yet.");
    const at = ticketFlowState(store.db, issue.id);
    const { process, sharedSession, ...session } = sessionStamp(source);
    const { type, data } = content(issue.id);
    const written = addFlowRecord(store, {
      ...({ type, data: { process, sharedSession, ...data } } as ContentOf<StoredRecord>), issueId: issue.id, ...session,
      flowId: at?.flowId ?? null, versionId: at?.flowVersionId ?? null, stage: at?.flowStage ?? null, round: at?.flowRound ?? null,
    }, who);
    return { ref: issue.identifier, ...viewsOf(store.db, [written])[0]! };
  });
}

function reviewOf(db: DatabaseSync, issueId: string, id: string): WithId<Extract<StoredRecord, { type: "review" }>> {
  const wanted = required(id, "The review", 512).toLowerCase();
  const reviews = flowRecords(db, issueId).filter((each) => each.type === "review");
  const found = reviews.filter((each) => each.id === wanted || (wanted.length >= 8 && each.id.startsWith(wanted)));
  if (found.length !== 1) {
    throw new StapleError("not_found", `${found.length === 0 ? "No review" : "More than one review"} "${id}" is recorded on this ticket. Record one first, or use the id it was recorded under.`, {
      reviews: reviews.map((each) => each.id),
    });
  }
  return found[0]!;
}

const listOf = (values: readonly string[]): string => `${values.slice(0, -1).join(", ")} and ${values.at(-1)}`;
const short = (id: string): string => id.slice(0, 8);

function required(value: string, what: string, limit = TEXT_LIMIT): string {
  const text = optional(value, what, limit);
  if (text === null) throw new StapleError("validation", `${what} cannot be blank.`);
  return text;
}
function optional(value: string | null | undefined, what: string, limit = TEXT_LIMIT): string | null {
  const text = value?.trim() ?? "";
  if (text.length > limit) throw new StapleError("validation", `${what} can hold ${limit} characters; got ${text.length}. Attach the full output as a file.`);
  return text === "" ? null : text;
}
function whole(value: number, least: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < least) throw new StapleError("validation", `${what} is a whole number${least === -Infinity ? "" : ` from ${least}`}.`);
  return value;
}
function oneOf<T extends string>(values: readonly T[], value: string, what: string): T {
  const found = values.find((each) => each === value);
  if (found === undefined) throw new StapleError("validation", `${what} is one of ${values.join(", ")}; got "${value}".`);
  return found;
}
