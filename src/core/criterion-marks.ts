/**
 * Marks on the acceptance criteria of any issue: what a mark may cite, what it is still worth at
 * a read, and the mark itself.
 *
 * Milestone goal mode came first (`milestone-goal.ts` holds the pure rules, `milestone-store.ts`
 * the goal around them), and a ticket's criteria carry the same mark, in the same row and on the
 * same wire: `milestone_criterion_marks` keyed by the ISSUE's id whatever its kind, replicated as
 * the field `criterion<n>` of the `milestone` entity under that id. An idea's links and breakdown
 * rows already travel there; a device or service from before ticket marks stores, folds and
 * hands on the field as it does a milestone's, so there is no entity to add and no protocol to raise.
 *
 * What stays the milestone's alone: its checkpoints and their lapses, a follow-up filed by a goal
 * run, and `milestone_meta`, which a ticket's mark never writes.
 */
import { stapleHome } from "../config/home.js";
import { insertEvent } from "./event-log.js";
import { withHub, type PeerReaders } from "./hub-read.js";
import { parseIdentifier, ticketPrefix } from "./ids.js";
import { checkpointFacts, checkpointTicket } from "./milestone-checkpoints.js";
import {
  CRITERION_VERDICTS,
  type CriterionMark,
  type CriterionMarkValue,
  type CriterionVerdict,
  criterionMarkField,
  criterionMarkValue,
  type EvidenceItem,
  type GoalCounts,
  type GoalCriterion,
  goalCounts,
  isGoalMet,
  judgeCriterion,
  parseEvidence,
  placeCriterionMarks,
  type TicketCitation,
} from "./milestone-goal.js";
import { heldMarks, heldMarksOf, placeMarksBeforeMark, writeCriterionMark } from "./milestone-marks.js";
import type { MarkCriterionInput } from "./milestone-store.js";
import { MILESTONE_KIND } from "./milestones.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError, type Issue } from "./types.js";
import { standingSql, visibleSql } from "./visibility.js";

/** An issue's criteria as a check reads them now: each one's verdict with its evidence. */
export interface CriteriaCheck {
  criteria: GoalCriterion[];
  counts: GoalCounts;
  /** Every criterion met; true when there are none. */
  met: boolean;
  /**
   * Present only while a stored mark counts for nothing (`placeCriterionMarks`): judged on one
   * device while another removed its criterion (`removed`), or a second judgement of a criterion
   * made concurrently on another device, where the later one reads (`superseded`). It stays
   * reported until the next criteria edit clears it.
   */
  cleared?: ClearedCriterionMark[];
}

/** A mark that counts for nothing: what was judged, how, by whom, when, and why it does not count. */
export interface ClearedCriterionMark {
  criterion: string;
  verdict: CriterionVerdict;
  markedBy: string;
  markedAt: string;
  reason: "removed" | "superseded";
}

/** One criterion judged. */
export interface CriterionJudgement {
  verdict: CriterionVerdict;
  /**
   * An issue reference, `<ref>:<document key>`, an `https://` URL, `attachment:<id>`,
   * `revision:<ref>@<revision>`, or free text; a `met` mark needs at least one.
   */
  evidence?: readonly string[];
  note?: string | null;
}

// ---------- evidence ----------

/** A foreign identifier is refused by name, before any lookup could say `not_found`. */
export function assertLocalRef(store: WorkspaceStore, ref: string): void {
  const prefix = ticketPrefix(ref);
  if (prefix && prefix !== store.prefix) {
    throw new StapleError(
      "validation",
      `${ref.trim().toUpperCase()} belongs to workspace prefix ${prefix}, not ${store.slug} (${store.prefix}); use a local reference for this operation.`,
      { identifier: ref.trim().toUpperCase(), prefix, workspace: store.slug },
    );
  }
}

interface EvidenceIssue { id: string; identifier: string; status: string }

/** What judging evidence looks up here: a piece at a time, or loaded for all of it (`lookFor`). */
interface EvidenceLook {
  issue(ref: string): EvidenceIssue | null;
  attachment(id: string): boolean;
  document(issueId: string, key: string): boolean;
  /** Whether a ticket that is not done was, after `since`. */
  leftDone(issueId: string, since: string): boolean;
}

const lookOneByOne = (store: WorkspaceStore): EvidenceLook => ({
  issue: (ref) => evidenceIssue(store, ref),
  attachment: (id) => store.stmt(`SELECT 1 AS hit FROM attachments a JOIN issues i ON i.id = a.issue_id WHERE a.id = ? AND ${visibleSql(store.db, "i")}`).get(id) !== undefined,
  document: (issueId, key) => hasDocument(store, issueId, key),
  leftDone: (issueId, since) => leftDoneSince(store, issueId, since),
});

/** All that `values` cite, in a statement for each kind of it. For whether a mark holds and not for why it does not: `leftDone` is not read. */
function lookFor(store: WorkspaceStore, values: readonly string[]): EvidenceLook {
  const cited = values.map((value) => parseEvidence(value, true));
  const read = <R>(sql: string, wanted: ReadonlyArray<string | null | undefined>): R[] => {
    const ids = [...new Set(wanted.filter((each) => each != null))];
    return ids.length === 0 ? [] : (store.stmt(sql).all(JSON.stringify(ids)) as R[]);
  };
  const local = (ref: string | null) => (ref !== null && parseIdentifier(ref)?.prefix === store.prefix ? ref : null);
  const issues = new Map(read<EvidenceIssue>(`SELECT id, identifier, status FROM issues WHERE identifier IN (SELECT value FROM json_each(?)) AND ${visibleSql(store.db)}`, cited.map(({ ref }) => local(ref))).map((issue) => [issue.identifier, issue]));
  const attachments = new Set(read<{ id: string }>(`SELECT a.id FROM attachments a JOIN issues i ON i.id = a.issue_id WHERE a.id IN (SELECT value FROM json_each(?)) AND ${visibleSql(store.db, "i")}`, cited.map(({ target, kind }) => (kind === "attachment" ? target : null))).map(({ id }) => id));
  const documents = new Set(read<{ issue_id: string; key: string }>(`SELECT d.issue_id, d.key FROM documents d
      JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
     WHERE d.issue_id IN (SELECT value FROM json_each(?)) AND ${standingSql(store.db)}`,
    cited.map(({ kind, ref }) => (kind === "document" ? issues.get(ref!)?.id : null))).map(({ issue_id, key }) => `${issue_id}/${key}`));
  return { issue: (ref) => issues.get(ref) ?? null, attachment: (id) => attachments.has(id), document: (issueId, key) => documents.has(`${issueId}/${key}`), leftDone: () => false };
}

/** Whether an issue has this document standing: one that is retracted is evidence of nothing. */
function hasDocument(store: WorkspaceStore, issueId: string, key: string): boolean {
  return store.stmt(`SELECT 1 AS hit FROM documents d
       JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
      WHERE d.issue_id = ? AND d.key = ? AND ${standingSql(store.db)}`).get(issueId, key.toLowerCase()) !== undefined;
}

/**
 * The issue a ticket or document evidence names, in this workspace; null when there is none. A
 * voided one is none, except to the restore that puts it back and to a mark being made, which says
 * why it is refused: both ask for it with `voided`.
 */
export function evidenceIssue(store: WorkspaceStore, ref: string, options: { voided?: boolean } = {}): { id: string; identifier: string; status: string } | null {
  const parsed = parseIdentifier(ref);
  if (parsed === null || parsed.prefix !== store.prefix) return null;
  return (
    (store.stmt(`SELECT id, identifier, status FROM issues WHERE identifier = ?${options.voided ? "" : ` AND ${visibleSql(store.db)}`}`).get(ref) as
      | { id: string; identifier: string; status: string }
      | undefined) ?? null
  );
}

/**
 * Whether one piece of evidence holds: a ticket while it is done, a document while it
 * exists. `markedAt` is when it was cited, for `lapsed`.
 */
function evidenceItem(
  store: WorkspaceStore,
  value: string,
  markedAt: string,
  factOf: ReturnType<typeof checkpointFacts>,
  tickets: TicketCitation[] | undefined,
  local: string | null,
  look: EvidenceLook,
): EvidenceItem {
  const parsed = parseEvidence(value, !!tickets);
  // A note, a CI run's URL and a revision snapshot are what they say, and always hold.
  if (parsed.kind === "text" || parsed.kind === "url" || parsed.kind === "revision") {
    return { ...parsed, status: null, holds: true, problem: null, lapsed: false };
  }
  if (parsed.kind === "attachment") {
    // A mark cites only a file that exists, so a cited file that is gone was there and has lapsed.
    return look.attachment(parsed.target!)
      ? { ...parsed, status: null, holds: true, problem: null, lapsed: false }
      : { ...parsed, status: null, holds: false, problem: `attachment ${parsed.target} is gone`, lapsed: true };
  }
  const ticket = parsed.kind === "ticket" && tickets?.find(item => item.identifier === parsed.ref);
  if (ticket) {
    const fact = factOf(ticket);
    // Another workspace's ticket: open, the checkpoint waits on it; not here, it is unknown here.
    const foreign = ticket.repositoryId !== local;
    const problem = fact.unavailable === "Not on this computer" ? `${fact.identifier} · ${fact.unavailable}, unknown here`
      : fact.unavailable ? `${fact.identifier} · ${fact.unavailable}`
      : fact.done ? null : foreign ? `waits on ${fact.identifier} (${fact.status})` : `${fact.identifier} is ${fact.status}, not done`;
    return { ...parsed, ref: fact.identifier, status: fact.status, holds: fact.done, problem, lapsed: fact.lapsed };
  }
  if (parsed.kind === "ticket" && tickets) {
    // Do not let an incomplete identity from a previous writer resolve by a reused number.
    return { ...parsed, status: null, holds: false, problem: `${parsed.ref} · Missing ticket identity`, lapsed: true };
  }
  const issue = look.issue(parsed.ref!);
  // A mark cites only what exists, so a cited issue that is gone was there and has lapsed.
  if (issue === null) return { ...parsed, status: null, holds: false, problem: `${parsed.ref} is not an issue in this workspace`, lapsed: true };
  if (parsed.kind === "document") {
    return look.document(issue.id, parsed.document!.toLowerCase())
      ? { ...parsed, ref: issue.identifier, status: issue.status, holds: true, problem: null, lapsed: false }
      : { ...parsed, ref: issue.identifier, status: issue.status, holds: false, problem: `${issue.identifier} has no document "${parsed.document}"`, lapsed: true };
  }
  const done = store.categoryOf(issue.status) === "done";
  return {
    ...parsed,
    ref: issue.identifier,
    status: issue.status,
    holds: done,
    problem: done ? null : `${issue.identifier} is ${issue.status}, not done`,
    lapsed: !done && look.leftDone(issue.id, markedAt),
  };
}

/**
 * Whether a ticket that is not done now was done at some point since `since`: it then left
 * done after that instant, and every status change writes a `status_changed` event naming
 * the status it left. A change in the very millisecond of the mark, and a device without
 * the event (history it never received), read false: the cautious "does not hold yet".
 */
function leftDoneSince(store: WorkspaceStore, issueId: string, since: string): boolean {
  const rows = store.stmt("SELECT payload FROM events WHERE issue_id = ? AND kind = 'status_changed' AND created_at > ?")
    .all(issueId, since) as Array<{ payload: string }>;
  return rows.some((row) => {
    const from = (JSON.parse(row.payload) as { from?: unknown }).from;
    return typeof from === "string" && store.categoryOf(from) === "done";
  });
}

/** `<workspace>:<ticket>` names a ticket in a workspace; null when the text is not that form. */
function qualifiedTicket(store: WorkspaceStore, value: string): { identifier: string } | null {
  const match = /^([A-Za-z0-9][A-Za-z0-9_-]*):([A-Za-z][A-Za-z0-9]*-\d+)$/.exec(value);
  if (!match) return null;
  const workspace = match[1]!.toLowerCase();
  const ticket = checkpointTicket(store, match[2]!.toUpperCase());
  const names = ticket.repositoryId === readStoredRepositoryId(store.db) ? [store.slug, store.prefix]
    : withHub(stapleHome(), [] as string[], hub => (hub.prepare("SELECT slug, prefix FROM workspaces WHERE repository_id = ?")
      .all(ticket.repositoryId) as Array<{ slug: string; prefix: string }>).flatMap(row => [row.slug, row.prefix]));
  if (!names.some(name => name.toLowerCase() === workspace)) {
    throw new StapleError("validation", `Evidence ${value}: ${ticket.identifier} is not in ${match[1]}.`, { evidence: value });
  }
  return { identifier: ticket.identifier };
}

/**
 * The evidence of a mark about to be written, as it is stored: trimmed, each ticket, document and
 * file checked to exist, and each ticket's portable identity where the workspace can give one.
 */
export function citeEvidence(store: WorkspaceStore, given: readonly string[]): { evidence: string[]; tickets: TicketCitation[] } {
  const tickets: TicketCitation[] = [];
  const portable = store.labFlagState("coordination").effective && readStoredRepositoryId(store.db);
  const evidence = given.map((value) => value.trim()).filter(Boolean);
  for (const [index, text] of evidence.entries()) {
    // A ticket named with its workspace (`fds:FDS-43`) is stored by its number, like any other.
    const qualified = portable ? qualifiedTicket(store, text) : null;
    if (qualified) evidence[index] = qualified.identifier;
    const value = evidence[index]!;
    // Check foreign numbers before the legacy parser can accept SDK-3+1 as a note.
    // Saved notes and local provisional numbers keep their original interpretation.
    const prefix = ticketPrefix(value);
    if (!portable && prefix !== undefined && prefix !== store.prefix) {
      store.assertLabFlag("coordination");
      throw new StapleError("validation", "Run staple init to give this workspace a repository identity.");
    }
    const parsed = parseEvidence(value, !!portable);
    if (parsed.kind === "text" || parsed.kind === "url" || parsed.kind === "revision") continue;
    if (parsed.kind === "attachment") {
      const file = store.stmt("SELECT issue_id FROM attachments WHERE id = ?").get(parsed.target!) as { issue_id: string } | undefined;
      if (!file) throw new StapleError("not_found", `Evidence ${value}: no file ${parsed.target} in this workspace.`, { evidence: value });
      store.liveTarget(file.issue_id);
      continue;
    }
    if (parsed.kind === "ticket" && portable) {
      const { repositoryId, issueId, identifier } = checkpointTicket(store, parsed.ref!);
      if (identifier !== parsed.ref) {
        throw new StapleError("not_found", `Evidence ${value} does not match the current ticket number. Use ${identifier} instead.`);
      }
      tickets.push({ repositoryId, issueId, identifier });
      continue;
    }
    assertLocalRef(store, parsed.ref!);
    const issue = evidenceIssue(store, parsed.ref!, { voided: true });
    if (issue === null) throw new StapleError("not_found", `Evidence ${value}: ${parsed.ref} is not an issue in this workspace.`, { evidence: value });
    // A voided ticket, and what is on it, shows nothing.
    store.liveTarget(issue.id);
    if (parsed.kind === "document" && !hasDocument(store, issue.id, parsed.document!)) {
      throw new StapleError("not_found", `Evidence ${value}: ${issue.identifier} has no document "${parsed.document}".`, { evidence: value });
    }
  }
  return { evidence, tickets };
}

// ---------- what the marks are worth now ----------

/** Each criterion judged by the mark that reads on it, that mark, and the marks that count for nothing. */
export function judgeMarks(
  store: WorkspaceStore,
  texts: readonly string[],
  held: ReadonlyMap<number, CriterionMarkValue>,
  readers?: PeerReaders,
): { judged: GoalCriterion[]; placed: Map<number, CriterionMark>; cleared: ClearedCriterionMark[] } {
  const marks = Array.from(held, ([position, mark]) => ({ position, ...mark }));
  const { placed, superseded, cleared } = placeCriterionMarks(texts, marks);
  const factOf = checkpointFacts(store, [...placed.values()].flatMap(mark =>
    (mark.tickets ?? []).map(ticket => ({ ticket, since: mark.markedAt }))), readers);
  const local = placed.size > 0 ? readStoredRepositoryId(store.db) : null;
  const look = lookOneByOne(store);
  return {
    judged: texts.map((text, index) => {
      const mark = placed.get(index + 1) ?? null;
      return judgeCriterion(index + 1, text, mark, (mark?.evidence ?? []).map(value => evidenceItem(store, value, mark!.markedAt, factOf, mark!.tickets, local, look)));
    }),
    placed,
    cleared: [
      ...cleared.map((mark) => ({ mark, reason: "removed" as const })),
      ...superseded.map((mark) => ({ mark, reason: "superseded" as const })),
    ]
      .sort((a, b) => a.mark.position - b.mark.position)
      .map(({ mark: { criterion, verdict, markedBy, markedAt }, reason }) => ({ criterion, verdict, markedBy, markedAt, reason })),
  };
}

export function criteriaCheck(criteria: GoalCriterion[], cleared: ClearedCriterionMark[]): CriteriaCheck {
  const counts = goalCounts(criteria);
  return { criteria, counts, met: isGoalMet(counts), ...(cleared.length > 0 ? { cleared } : {}) };
}

/**
 * An issue's criteria with their marks, or null when nothing was ever marked on it (or it has no
 * criteria): what `show` and `get_task` add to a ticket, so one nobody marks reads as it always
 * did. A milestone's are its own check, checkpoints included. `readers` are the connections a server
 * already holds, for evidence in other workspaces.
 */
export function criteriaMarks(store: WorkspaceStore, issue: Pick<Issue, "id" | "kind" | "acceptanceCriteria">, readers?: PeerReaders): CriteriaCheck | null {
  const texts = issue.acceptanceCriteria ?? [];
  if (texts.length === 0) return null;
  const held = heldMarks(store.db, issue.id);
  if (held.size === 0) return null;
  if (issue.kind === MILESTONE_KIND) return store.milestones().criteriaCheck(issue.id, readers);
  const { judged, cleared } = judgeMarks(store, texts, held, readers);
  return criteriaCheck(judged, cleared);
}

/**
 * How far an issue's criteria are, for a gate that asks for all of them: how many read met, of how
 * many, and the 1-based position of each that does not, whether it was marked unmet, its mark no
 * longer stands, or nobody marked it.
 */
export type CriteriaMet = { met: number; total: number; unmet: number[] };

/** Of many tickets at once: what their marks cite is read together, in the same few statements however many there are. */
export function ticketsCriteriaMarks(store: WorkspaceStore, tickets: ReadonlyArray<{ readonly id: string; readonly criteria: readonly string[] }>): Map<string, CriteriaMet> {
  const held = heldMarksOf(store.db, tickets.filter(({ criteria }) => criteria.length > 0).map(({ id }) => id));
  const placed = new Map(tickets.map(({ id, criteria }) => [id, placeCriterionMarks(criteria, Array.from(held.get(id) ?? [], ([position, mark]) => ({ position, ...mark }))).placed]));
  const marks = [...placed.values()].flatMap((each) => [...each.values()]);
  const look = lookFor(store, marks.flatMap(({ evidence }) => evidence));
  const factOf = checkpointFacts(store, marks.flatMap((mark) => (mark.tickets ?? []).map((ticket) => ({ ticket }))));
  const local = marks.length > 0 ? readStoredRepositoryId(store.db) : null;
  return new Map(tickets.map(({ id, criteria }) => {
    const unmet = criteria.flatMap((text, index) => {
      const mark = placed.get(id)!.get(index + 1) ?? null;
      const evidence = (mark?.evidence ?? []).map((value) => evidenceItem(store, value, mark!.markedAt, factOf, mark!.tickets, local, look));
      return judgeCriterion(index + 1, text, mark, evidence).verdict === "met" ? [] : [index + 1];
    });
    return [id, { met: criteria.length - unmet.length, total: criteria.length, unmet }];
  }));
}

/** Of one: {@link ticketsCriteriaMarks}. */
export function ticketCriteriaMarks(store: WorkspaceStore, issueId: string): CriteriaMet {
  const { id, acceptanceCriteria } = store.getIssue(issueId);
  return ticketsCriteriaMarks(store, [{ id, criteria: acceptanceCriteria ?? [] }]).get(id)!;
}

/** One criterion as the CLI prints it: `  1. met     Tests pass  [APP-4]`, and why a mark no longer stands. */
export function criterionLine(criterion: GoalCriterion): string {
  const evidence = criterion.evidence.length === 0 ? "" : `  [${criterion.evidence.map((item) => item.kind === "ticket" ? item.ref : item.value).join(", ")}]`;
  const why = criterion.why && criterion.marked !== null ? `  (${criterion.why})` : "";
  return `  ${String(criterion.position).padStart(2)}. ${criterion.verdict.padEnd(7)} ${criterion.text}${evidence}${why}`;
}

// ---------- the mark ----------

export function assertVerdict(verdict: unknown): void {
  if (!(CRITERION_VERDICTS as readonly unknown[]).includes(verdict)) {
    throw new StapleError("validation", `A criterion's verdict is met, unmet or unknown; got "${String(verdict)}".`);
  }
}

/** The issue's criteria, with `position` one of them. `give` is the command that gives it some. */
export function criteriaAt(issue: Issue, position: number, give: string): string[] {
  const criteria = issue.acceptanceCriteria ?? [];
  if (criteria.length === 0) {
    throw new StapleError("validation", `${issue.identifier} has no acceptance criteria to judge; give it some with \`${give}\`.`, {
      identifier: issue.identifier,
    });
  }
  if (!Number.isInteger(position) || position < 1 || position > criteria.length) {
    throw new StapleError("validation", `${issue.identifier} has criteria 1 to ${criteria.length}; got ${position}.`, {
      identifier: issue.identifier,
      criteria: criteria.length,
    });
  }
  return criteria;
}

export function assertJudgement(input: CriterionJudgement): void {
  if (input.evidence !== undefined && (!Array.isArray(input.evidence) || !input.evidence.every(value => typeof value === "string"))) {
    throw new StapleError("validation", "Evidence must be a list of tickets, documents or notes.");
  }
  if (input.note != null && typeof input.note !== "string") throw new StapleError("validation", "Supply a text note.");
}

export function assertMetEvidence(issue: Issue, position: number, verdict: CriterionVerdict, evidence: readonly string[]): void {
  if (verdict !== "met" || evidence.length > 0) return;
  throw new StapleError(
    "validation",
    `A met criterion needs evidence: --evidence <ticket, ticket:document, URL, attachment:<id>, revision:<ticket>@<revision>, or text> (${issue.identifier} criterion ${position}).`,
  );
}

/**
 * Store one mark and journal it, inside the caller's mutation. Each mark is stored where it reads
 * first, so this one cannot land on a mark judged elsewhere by an old position
 * (`placeMarksBeforeMark`); the moves journal with it. It replicates as one field of the
 * `milestone` entity (`criterion<n>`, see `criterionMarkField`): a field of an entity the protocol
 * already carries. The run it names is this machine's; the id travels as a label and is never
 * looked up elsewhere.
 */
export function storeMark(store: WorkspaceStore, issueId: string, criteria: readonly string[], position: number, mark: CriterionMarkValue, actor: string | null): void {
  const moved = placeMarksBeforeMark(store.db, issueId, criteria, position);
  writeCriterionMark(store.db, issueId, position, mark);
  store.journal.record({
    entity: "milestone",
    entityId: issueId,
    verb: "update",
    payload: { ...moved, [criterionMarkField(position)]: mark },
    actor,
  });
}

/**
 * Judge one criterion of any issue (`staple criteria <ref> --mark`): a verdict, the evidence it
 * rests on and a note. The tracker records the judgement and decides what it is still worth at
 * each read (`judgeCriterion`); it never judges the criterion itself. On a milestone this is its
 * own mark (`MilestoneStore.markCriterion`), the marker's live goal run included.
 */
export function markCriterion(
  store: WorkspaceStore,
  ref: string,
  position: number,
  // The checkpoint and source revisions are a milestone's (`checkpointRevisions`); a ticket has none.
  input: Pick<MarkCriterionInput, "verdict" | "evidence" | "note" | "criterionId" | "revisions">,
  actor: string | null,
): CriteriaCheck {
  assertVerdict(input.verdict);
  const issue = store.writeTarget(ref);
  if (issue.kind === MILESTONE_KIND) {
    const { pace: _, ...check } = store.milestones().markCriterion(issue.id, position, input, actor).goal;
    return check;
  }
  const criteria = criteriaAt(issue, position, `staple criteria ${issue.identifier} --add "a;b"`);
  assertJudgement(input);
  const { evidence, tickets } = citeEvidence(store, input.evidence ?? []);
  assertMetEvidence(issue, position, input.verdict, evidence);
  const criterion = criteria[position - 1]!;
  return store.journaled(() => {
    storeMark(store, issue.id, criteria, position, criterionMarkValue({
      criterion,
      verdict: input.verdict,
      evidence,
      tickets,
      note: input.note?.trim() || null,
      markedBy: actor ?? "user",
      runId: null,
      markedAt: store.journal.mutationAt(),
    }), actor);
    insertEvent(store.db, {
      kind: "criterion_marked",
      issueId: issue.id,
      actor,
      payload: { identifier: issue.identifier, position, criterion, verdict: input.verdict, evidence },
    });
    return criteriaMarks(store, issue)!;
  });
}
