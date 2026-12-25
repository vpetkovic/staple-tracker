/**
 * An issue's criterion marks in the database: the one writer and the one reader of
 * `milestone_criterion_marks` (workspace migration 016, which named it for the milestones that had
 * marks first; `milestone_id` is any marked issue's id). Its own module, importing nothing
 * but the pure rules, because the store (`milestone-store.ts`) and the sync appliers
 * (`cloud/apply.ts`, `cloud/conflicts.ts`, `cloud/seed.ts`) both need it, and the store
 * sits above the journal those appliers sit under.
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "./db.js";
import {
  type CriterionMarkMoves,
  type CriterionMarkValue,
  type CriterionVerdict,
  criterionMarkField,
  criterionMarkPosition,
  criterionMarkValue,
  followCriterionMarks,
  parseRevisionSnapshots,
  placeCriterionMarks,
  type RevisionSnapshot,
} from "./milestone-goal.js";

/**
 * Write one criterion's mark, or clear it (null): the one writer the local mark and an applied
 * remote one share (`cloud/apply.ts`), so both hold a mark in exactly one shape.
 */
export function writeCriterionMark(db: DatabaseSync, milestoneId: string, position: number, mark: CriterionMarkValue | null): void {
  if (mark === null) {
    stmt(db, "DELETE FROM milestone_criterion_marks WHERE milestone_id = ? AND position = ?").run(milestoneId, position);
    return;
  }
  const evidence = mark.tickets?.length ? { evidence: mark.evidence, tickets: mark.tickets } : mark.evidence;
  const revisions = mark.revisions?.length ? JSON.stringify(mark.revisions) : null;
  stmt(db, `INSERT INTO milestone_criterion_marks (milestone_id, position, criterion, verdict, evidence, note, marked_by, run_id, marked_at, revisions)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (milestone_id, position) DO UPDATE SET
       criterion = excluded.criterion, verdict = excluded.verdict, evidence = excluded.evidence,
       note = excluded.note, marked_by = excluded.marked_by, run_id = excluded.run_id, marked_at = excluded.marked_at,
       revisions = excluded.revisions`).run(milestoneId, position, mark.criterion, mark.verdict, JSON.stringify(evidence), mark.note, mark.markedBy, mark.runId, mark.markedAt, revisions);
}

// Older rows contain the strings alone. Keep that shape until a ticket
// needs a portable identity, and move the identity with the judged mark.
function storedEvidence(value: string): Pick<CriterionMarkValue, "evidence" | "tickets"> {
  const parsed = JSON.parse(value);
  return Array.isArray(parsed) ? { evidence: parsed } : parsed;
}

interface MarkRow { milestone_id: string; position: number; criterion: string; verdict: string; evidence: string; note: string | null; marked_by: string; run_id: string | null; marked_at: string; revisions: string | null }

const markOf = (row: MarkRow): CriterionMarkValue => criterionMarkValue({
  criterion: row.criterion,
  verdict: row.verdict as CriterionVerdict,
  ...storedEvidence(row.evidence),
  // Written only through `parseRevisionSnapshots`; a row from before 036 has none.
  ...(row.revisions === null ? {} : { revisions: JSON.parse(row.revisions) as RevisionSnapshot[] }),
  note: row.note,
  markedBy: row.marked_by,
  runId: row.run_id,
  markedAt: row.marked_at,
});

/** Every mark a milestone holds, as wire values keyed by field (`criterion<n>`). */
export function criterionMarkFields(db: DatabaseSync, milestoneId: string): Record<string, CriterionMarkValue> {
  const rows = stmt(db, "SELECT * FROM milestone_criterion_marks WHERE milestone_id = ? ORDER BY position").all(milestoneId) as unknown as MarkRow[];
  return Object.fromEntries(rows.map((row) => [criterionMarkField(row.position), markOf(row)]));
}


/** Every mark a milestone holds, by stored position. */
export function heldMarks(db: DatabaseSync, issueId: string): Map<number, CriterionMarkValue> {
  return new Map(
    Object.entries(criterionMarkFields(db, issueId)).map(([field, value]) => [criterionMarkPosition(field)!, value] as const),
  );
}

/** {@link heldMarks} of many issues, in one statement. An issue with none is not named. */
export function heldMarksOf(db: DatabaseSync, issueIds: readonly string[]): Map<string, Map<number, CriterionMarkValue>> {
  const rows = stmt(db, "SELECT * FROM milestone_criterion_marks WHERE milestone_id IN (SELECT value FROM json_each(?)) ORDER BY milestone_id, position").all(JSON.stringify(issueIds)) as unknown as MarkRow[];
  const held = new Map<string, Map<number, CriterionMarkValue>>();
  for (const row of rows) held.set(row.milestone_id, (held.get(row.milestone_id) ?? new Map<number, CriterionMarkValue>()).set(row.position, markOf(row)));
  return held;
}

/** Revisions to compare before a synchronous goal check, including sources no longer linked. */
export function metCheckpointRevisions(db: DatabaseSync): RevisionSnapshot[] {
  const rows = stmt(db, "SELECT revisions FROM milestone_criterion_marks WHERE verdict = 'met' AND revisions IS NOT NULL")
    .all() as Array<{ revisions: string }>;
  return rows.flatMap(row => {
    try {
      return parseRevisionSnapshots(JSON.parse(row.revisions)) ?? [];
    } catch {
      return [];
    }
  });
}

/** Rewrite the stored marks as `next`, returning the fields that changed (null where a position lost its mark). */
function rewriteMarks(
  db: DatabaseSync,
  issueId: string,
  held: ReadonlyMap<number, CriterionMarkValue>,
  next: ReadonlyMap<number, CriterionMarkValue>,
): Record<string, CriterionMarkValue | null> {
  const fields: Record<string, CriterionMarkValue | null> = {};
  for (const position of new Set([...held.keys(), ...next.keys()])) {
    const value = next.get(position) ?? null;
    const was = held.get(position) ?? null;
    if (value === was) continue;
    writeCriterionMark(db, issueId, position, value);
    fields[criterionMarkField(position)] = value;
  }
  return fields;
}

/** The held marks in the shape `placeCriterionMarks` reads, each carrying its stored value. */
function readable(held: ReadonlyMap<number, CriterionMarkValue>) {
  return [...held].map(([position, value]) => ({ position, criterion: value.criterion, markedAt: value.markedAt, markedBy: value.markedBy, value }));
}

/**
 * Before a mark is written at `position`, move the mark stored there to where it reads
 * (`placeCriterionMarks`) when that is elsewhere, so the write cannot land on it: a mark judged on
 * another device by an old position stays on its criterion. Only then are the marks rewritten
 * where they read, so a write that lands on its own criterion's mark (or on an empty position)
 * touches no other field and cannot conflict on a criterion nobody touched. A mark that reads on
 * no criterion, or was superseded, stays stored (and reported) unless a moved mark now goes where
 * it sits; a criteria edit clears it. Returns the fields that changed, for the journal.
 */
export function placeMarksBeforeMark(
  db: DatabaseSync,
  issueId: string,
  criteria: readonly string[],
  position: number,
): Record<string, CriterionMarkValue | null> {
  const held = heldMarks(db, issueId);
  const there = held.get(position);
  if (there === undefined) return {};
  const { placed, superseded, cleared } = placeCriterionMarks(criteria, readable(held));
  if (placed.get(position)?.value === there) return {};
  const next = new Map([...placed].map(([at, mark]) => [at, mark.value] as const));
  for (const mark of [...superseded, ...cleared]) if (!next.has(mark.position)) next.set(mark.position, mark.value);
  return rewriteMarks(db, issueId, held, next);
}

/**
 * Carry an issue's marks across an edit of its criteria (`followCriterionMarks` decides where each
 * goes), from where each reads now (`placeCriterionMarks`): the rows are rewritten here, and what
 * changed comes back as the fields a milestone update journals (`criterion<n>`, null where a
 * position lost its mark), so every device moves them alike. A mark that read on no criterion, or
 * was superseded, before the edit is cleared by it, and named in `moves.cleared`.
 */
export function followMarksAcrossEdit(
  db: DatabaseSync,
  issueId: string,
  before: readonly string[],
  after: readonly string[],
  positions?: ReadonlyMap<number, number | null>,
): { moves: CriterionMarkMoves; fields: Record<string, CriterionMarkValue | null> } {
  const held = heldMarks(db, issueId);
  const reading = placeCriterionMarks(before, readable(held));
  const placedMarks = [...reading.placed].map(([position, mark]) => ({ position, criterion: mark.criterion, verdict: mark.value.verdict, value: mark.value }));
  const { moves, placement } = followCriterionMarks(before, after, placedMarks, positions);
  const byPosition = new Map(placedMarks.map((mark) => [mark.position, mark.value] as const));
  const next = new Map<number, CriterionMarkValue>();
  for (const [from, to] of placement) if (to !== null) next.set(to, byPosition.get(from)!);
  for (const mark of [...reading.superseded, ...reading.cleared]) moves.cleared.push({ criterion: mark.criterion, verdict: mark.value.verdict, position: mark.position });
  moves.cleared.sort((a, b) => a.position - b.position);
  return { moves, fields: rewriteMarks(db, issueId, held, next) };
}
