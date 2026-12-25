/**
 * Reading what was recorded on a ticket: its reviews, its checks and the answers to its findings,
 * each with the session that wrote it, so a reader can tell a second opinion from the builder's
 * own. A `review:` or `finding:` comment, the way both were recorded before, still reads here, as
 * one no session vouches for. The writes are in `flow-evidence-store.ts`.
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "./db.js";
import { flowRecords, type FINDING_DISPOSITIONS, type FlowPayload, type REVIEW_VERDICTS, type WithId } from "./flow-records.js";

export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
export type FlowFindingDisposition = (typeof FINDING_DISPOSITIONS)[number];

/** What every record says besides its own content. `session` null: nobody knows which session wrote it. */
interface Written {
  id: string;
  /** `comment`: read from a `review:` or `finding:` comment, which states none of the fields it leaves null. */
  source: "record" | "comment";
  actor: string;
  at: string;
  session: string | null;
  provider: string | null;
  model: string | null;
  /** Where the ticket was in its flow; all null on a ticket that was on none. */
  flowId: string | null;
  versionId: string | null;
  stage: string | null;
  round: number | null;
}
export interface ReviewRecord extends Written {
  reviewer: string;
  verdict: ReviewVerdict | null;
  findings: number | null;
  note: string | null;
}
export interface EvidenceRecord extends Written {
  command: string;
  exitCode: number;
  summary: string | null;
}
export interface FindingRecord extends Written {
  /** The review that raised it, and its number there. */
  reviewId: string | null;
  number: number | null;
  disposition: FlowFindingDisposition | null;
  /** The ticket it was filed as, by its identifier now. */
  ticket: string | null;
  note: string | null;
}
export type TicketRecord = ReviewRecord | EvidenceRecord | FindingRecord;
export interface TicketRecords {
  reviews: ReviewRecord[];
  evidence: EvidenceRecord[];
  findings: FindingRecord[];
}

export type StoredRecord = FlowPayload<"flowRecord">;

/** The records on a ticket, oldest first, or null when it has none. Comments are not read. */
export function ticketRecords(db: DatabaseSync, issueId: string): TicketRecords | null {
  const stored = flowRecords(db, issueId);
  return stored.length === 0 ? null : sorted(stored, viewsOf(db, stored));
}

/**
 * Every review, check and finding on a ticket from `since` on, oldest first: the records, and
 * the comments written for the same purpose. What a gate judges.
 */
export function flowReviewRecords(db: DatabaseSync, issueId: string, since = ""): TicketRecords {
  const stored = flowRecords(db, issueId).filter(({ at }) => at >= since);
  const { reviews, evidence, findings } = sorted(stored, viewsOf(db, stored));
  // A retracted comment is a deleted one.
  const comments = stmt(db, "SELECT id, author, body, created_at AS at FROM comments WHERE issue_id = ? AND deleted_at IS NULL AND created_at >= ?")
    .all(issueId, since) as unknown as Comment[];
  for (const comment of comments) {
    const [, kind, rest] = /^\s*(review|finding):\s*([\s\S]*)$/i.exec(comment.body ?? "") ?? [];
    if (kind === undefined) continue;
    const note = rest!.trim() || null;
    const written: Written = {
      id: comment.id, source: "comment", actor: comment.author, at: comment.at,
      session: null, provider: null, model: null, flowId: null, versionId: null, stage: null, round: null,
    };
    if (kind.toLowerCase() === "review") reviews.push({ ...written, reviewer: comment.author, verdict: null, findings: null, note });
    else findings.push({ ...written, reviewId: null, number: null, disposition: statedDisposition(rest!), ticket: null, note });
  }
  return { reviews: inOrder(reviews), evidence, findings: inOrder(findings) };
}

/**
 * Whether anyone reviewed the ticket since `since`: what `run drive` asks of a finished session, and
 * the stop hook of an interactive one (design/runs.md).
 */
export const reviewedSince = (db: DatabaseSync, issueId: string, since: string): boolean => flowReviewRecords(db, issueId, since).reviews.length > 0;

interface Comment { id: string; author: string; body: string | null; at: string }

const inOrder = <R extends Written>(records: R[]): R[] =>
  records.sort((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1));

/** The answer in `finding: <what> -> <disposition> (<where>)`, as the agent guide has it written; null for any other wording. */
function statedDisposition(text: string): FlowFindingDisposition | null {
  const answer = text.slice(text.lastIndexOf("->") + 2).trim().toLowerCase();
  if (!text.includes("->")) return null;
  if (/^fix(ed)? (it )?here\b/.test(answer)) return "fix-here";
  if (/^follow[- ]?up\b/.test(answer)) return "follow-up";
  if (/^note(d| only)?\b/.test(answer)) return "note-only";
  return (["blocker", "independent"] as const).find((each) => answer.startsWith(each)) ?? null;
}

/**
 * Whether a review came from a session that did not do the work. `worked` holds the sessions
 * that did, null for one nobody knows. A sub-agent writes under its parent's session, so it
 * reads `same`: it is not a second opinion. `unverified` when either side is unknown.
 */
export function sessionIndependence(session: string | null, worked: readonly (string | null)[]): "independent" | "same" | "unverified" {
  if (session === null) return "unverified";
  if (worked.includes(session)) return "same";
  return worked.length === 0 || worked.includes(null) ? "unverified" : "independent";
}

function sorted(stored: readonly StoredRecord[], views: readonly TicketRecord[]): TicketRecords {
  const of = <R>(type: StoredRecord["type"]) => views.filter((_, index) => stored[index]!.type === type) as R[];
  return { reviews: of<ReviewRecord>("review"), evidence: of<EvidenceRecord>("evidence"), findings: of<FindingRecord>("finding") };
}

/** Stored records as they read: their content beside who wrote it, and each filed ticket by its number now. */
export function viewsOf(db: DatabaseSync, stored: ReadonlyArray<WithId<StoredRecord>>): TicketRecord[] {
  const filed = [...new Set(stored.flatMap((each) => (each.type === "finding" && each.data.ticket !== null ? [each.data.ticket] : [])))];
  const numbers = new Map(
    filed.length === 0 ? [] : (stmt(db, "SELECT id, identifier FROM issues WHERE id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(filed)) as Array<{ id: string; identifier: string }>).map(({ id, identifier }) => [id, identifier]),
  );
  return stored.map(({ issueId: _, type, data, ...written }) => {
    const base = { ...written, source: "record" as const, ...data };
    // A ticket this device does not hold yet still says it was filed.
    return type === "finding" && "ticket" in base && base.ticket !== null ? { ...base, ticket: numbers.get(base.ticket) ?? base.ticket } : base;
  }) as TicketRecord[];
}
