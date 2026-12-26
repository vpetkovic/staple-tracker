/**
 * Reading what was recorded on a ticket: its reviews, its checks and the answers to its findings,
 * each with the session that wrote it, so a reader can tell a second opinion from the builder's
 * own. A `review:` or `finding:` comment, the way both were recorded before, still reads here, as
 * one no session vouches for. The writes are in `flow-evidence-store.ts`.
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "./db.js";
import { flowRecords, flowRecordsPage, type FINDING_DISPOSITIONS, type FlowPayload, type REVIEW_VERDICTS, type WithId } from "./flow-records.js";
import { visibleSql } from "./visibility.js";

export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
export type FlowFindingDisposition = (typeof FINDING_DISPOSITIONS)[number];

/** What every record says besides its own content. `session`, `sharedSession` and `process` are its stamp (`SessionStamp`). */
interface Written {
  id: string;
  /** `comment`: read from a `review:` or `finding:` comment, which states none of the fields it leaves null. */
  source: "record" | "comment";
  actor: string;
  at: string;
  session: string | null;
  sharedSession: boolean;
  process: string | null;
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
  /** The ticket it was filed as, by its identifier now; null when none was, or it was voided since. */
  ticket: string | null;
  note: string | null;
}
export type TicketRecord = ReviewRecord | EvidenceRecord | FindingRecord;
export interface TicketRecords {
  reviews: ReviewRecord[];
  evidence: EvidenceRecord[];
  findings: FindingRecord[];
}
/** One page of them. `page` is there when older ones exist, or a page was asked for: how many there are, and how many come before this one. */
export interface TicketRecordsPage extends TicketRecords {
  page?: { total: number; before: number };
}

export type StoredRecord = FlowPayload<"flowRecord">;

const PAGE = 20;

/**
 * The newest records on a ticket, oldest first, or null when it has none. `before` asks for the
 * page that ends there, as the previous one's `page.before` says. Comments are not read.
 */
export function ticketRecords(db: DatabaseSync, issueId: string, before?: number): TicketRecordsPage | null {
  const { records, total, before: older } = flowRecordsPage(db, issueId, PAGE, before);
  if (records.length === 0) return null;
  return { ...sorted(records, viewsOf(db, records)), ...(older > 0 || before !== undefined ? { page: { total, before: older } } : {}) };
}

/**
 * Every review, check and finding on a ticket from `since` on, oldest first: the records, and
 * the comments written for the same purpose. What a gate judges.
 */
export function flowReviewRecords(db: DatabaseSync, issueId: string, since = ""): TicketRecords {
  const stored = flowRecords(db, issueId).filter(({ at }) => at >= since);
  const { reviews, evidence, findings } = sorted(stored, viewsOf(db, stored));
  // `deleted_at` is what a retraction sets (`comments`, migration 039) and a restore clears.
  const comments = stmt(db, "SELECT id, author, body, created_at AS at FROM comments WHERE issue_id = ? AND deleted_at IS NULL AND created_at >= ?")
    .all(issueId, since) as unknown as Comment[];
  for (const comment of comments) {
    const [, kind, rest] = /^\s*(review|finding):\s*([\s\S]*)$/i.exec(comment.body ?? "") ?? [];
    if (kind === undefined) continue;
    const note = rest!.trim() || null;
    const written: Written = {
      id: comment.id, source: "comment", actor: comment.author, at: comment.at,
      session: null, sharedSession: false, process: null, provider: null, model: null, flowId: null, versionId: null, stage: null, round: null,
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

/** Oldest first, the ids settling a tie, as the records' own reads order them. */
export const inOrder = <R extends Written>(records: R[]): R[] =>
  records.sort((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1));

const ANSWERS: ReadonlyArray<readonly [FlowFindingDisposition, string]> = [
  ["fix-here", "fix(?:ed|ing)?(?: it| them)?[ -]here"],
  ["follow-up", "follow[ -]?ups?"],
  ["note-only", "note(?:d|[ -]only)?"],
  ["blocker", "blocker"],
  ["independent", "independent"],
];
const answerAfter = (lead: string, tail: string) => ANSWERS.map(([answer, words]) => [answer, new RegExp(`${lead}[\\s*_\`"'(\\[]*${words}(?![\\w-])${tail}`, "i")] as const);
/**
 * Where a comment states its answer, the likeliest place first: `<what> -> <answer>` as the agent
 * guide has it, `Disposition: <answer>`, `[<answer>]`, and `<answer> - <what>` at the start, where only
 * punctuation after it tells an answer from a sentence that opens with the word.
 */
const STATED = [answerAfter("(?:->|=>|→)", ""), answerAfter("\\bdisposition:", ""), answerAfter("\\[(?:[^\\]]*,\\s*)?", "\\s*\\]"), answerAfter("^", "[*_`\"')\\]]*\\s*(?:[-—–:;,.(]|$)")];

/** The answer a `finding:` comment states, or null when it states none. The first one, where several are. */
export function statedDisposition(text: string): FlowFindingDisposition | null {
  for (const place of STATED) {
    const found = place.map(([answer, words]) => [answer, text.search(words)] as const).filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1]);
    if (found.length > 0) return found[0]![0];
  }
  return null;
}

/** The stamp independence is judged by (`SessionStamp`): a record is one, and `stageStamp` reads a stage entry's. */
export type WriterStamp = Readonly<Pick<Written, "session" | "sharedSession" | "process">>;

/** A stage entry's stamp. An entry has a column for the session alone, so its writer puts the rest in `detail.process` and `detail.sharedSession`. */
export const stageStamp = ({ session, detail }: Pick<FlowPayload<"flowStage">, "session" | "detail">): WriterStamp =>
  ({ session, sharedSession: detail?.sharedSession === true, process: typeof detail?.process === "string" ? detail.process : null });

type Independence = "independent" | "same" | "unverified";

/**
 * Two writers. One session is one agent. Two sessions are two agents where the harness shares a
 * session among all of an agent's own (Codex), even when one program runs both. Anywhere else an
 * agent's session id can change under it (Claude Code's `/clear`), so one program is one agent too,
 * and telling two apart needs the program on both sides.
 */
function compared(one: WriterStamp, other: WriterStamp): Independence {
  if (one.session !== null && one.session === other.session) return "same";
  if (one.sharedSession && other.sharedSession) return "independent";
  if (one.process !== null && one.process === other.process) return "same";
  return [one, other].every(({ session, process }) => session !== null && process !== null) ? "independent" : "unverified";
}

/**
 * Whether a review was written apart from the work. `worked` holds the stamp of everyone who did
 * it: `same` when the review matches any of them, `independent` only when it is told apart from
 * all of them, and `unverified` otherwise. It rests on what each harness reported about itself, so
 * it catches an accident, not a lie.
 */
export function sessionIndependence(review: WriterStamp, worked: readonly WriterStamp[]): Independence {
  const found = worked.map((each) => compared(review, each));
  if (found.includes("same")) return "same";
  return found.length === 0 || found.includes("unverified") ? "unverified" : "independent";
}

function sorted(stored: readonly StoredRecord[], views: readonly TicketRecord[]): TicketRecords {
  const of = <R>(type: StoredRecord["type"]) => views.filter((_, index) => stored[index]!.type === type) as R[];
  return { reviews: of("review"), evidence: of("evidence"), findings: of("finding") };
}

/**
 * Stored records as they read: their content beside who wrote it, and each filed ticket by its
 * number now. One that was voided is named nowhere but by its own ref (`visibility.ts`).
 */
export function viewsOf(db: DatabaseSync, stored: ReadonlyArray<WithId<StoredRecord>>): TicketRecord[] {
  const filed = [...new Set(stored.flatMap((each) => (each.type === "finding" && each.data.ticket !== null ? [each.data.ticket] : [])))];
  const numbers = new Map(
    filed.length === 0 ? [] : (stmt(db, `SELECT id, CASE WHEN ${visibleSql(db)} THEN identifier END AS identifier FROM issues WHERE id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(filed)) as Array<{ id: string; identifier: string | null }>).map(({ id, identifier }) => [id, identifier]),
  );
  return stored.map(({ issueId: _, type, data, ...written }) => {
    const base = { source: "record" as const, sharedSession: false, process: null, ...written, ...data };
    // A ticket this device does not hold yet still says it was filed.
    return type === "finding" && "ticket" in base && base.ticket !== null ? { ...base, ticket: numbers.has(base.ticket) ? numbers.get(base.ticket) : base.ticket } : base;
  }) as TicketRecord[];
}
