/**
 * Where plan work came from (design/plan.md, "Provenance"): the idea and breakdown row a
 * scaffolded ticket was made from, and the ticket whose work sparked an idea.
 *
 * Both ride on the issue's origin columns, the way a finding names the ticket it was found in:
 * written once, in the record's own create, so the operation that makes the record carries its
 * provenance to every device, and a device that hydrates it later reads the same thing.
 *
 * - A scaffolded task: `origin_kind` {@link SCAFFOLD_ORIGIN_KIND}, `origin_id` `<idea id>/<row id>`,
 *   and `#g<n>` after it once the idea's scaffold was undone n times (`unscaffold.ts`).
 *   Its id follows from the same origin (`scaffoldTaskId`), so two devices scaffolding one idea
 *   offline write one identical create, and the origin never contends with another record's: nor
 *   does a task made again with the voided one an earlier scaffold made from the same row.
 * - A sparked idea: `origin_kind` {@link SPARKED_ORIGIN_KIND}, `origin_id` `<ticket id>/<idea id>`,
 *   unique by construction, so one ticket may spark any number of ideas.
 *
 * Read on a record's detail only (one record, a constant number of reads); no list reads it.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isIdeaNumber } from "./idea-numbers.js";
import { IDEA_KIND, MATURITY_READ } from "./plan.js";
import { MAX_TREE_DEPTH } from "./types.js";
import { visibleSql } from "./visibility.js";

export const SCAFFOLD_ORIGIN_KIND = "plan-row";
export const SPARKED_ORIGIN_KIND = "sparked";

/** Nothing for the first scaffold, whose ids and origins read as they did before an idea counted them. */
const generationMark = (generation: number | null): string => (generation !== null && generation > 0 ? `#g${generation}` : "");

/**
 * The task Scaffold makes from a breakdown row has an id that follows from the idea's, the row's
 * and how often the idea's scaffold was undone (`issues.scaffold_generation`), the same on every
 * device: two devices scaffolding one idea offline create the same records, and sync merges them
 * as one (design/plan.md, "Scaffold"). The generation is not optional: a caller that left it out
 * would look for the voided tasks of an earlier scaffold.
 */
export function scaffoldTaskId(ideaId: string, rowId: string, generation: number | null): string {
  const hex = createHash("sha256").update(`staple:plan-scaffold:${ideaId}:${rowId}${generationMark(generation)}`).digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The scaffolded task's origin id, `<idea id>/<row id>`, with `#g<n>` from the idea's second scaffold on. */
export function scaffoldOriginId(ideaId: string, rowId: string, generation: number | null): string {
  return `${ideaId}/${rowId}${generationMark(generation)}`;
}

/**
 * Which scaffold of the idea made a task: 0 for the first, and for every task made before an idea
 * counted them; `n` when its origin says `#g<n>`. The idea counts how often its scaffold was
 * undone (`issues.scaffold_generation`), so a task of an earlier one than the idea is at is stale.
 */
export function scaffoldGenerationOf(originId: string | null): number {
  const match = /#g(\d+)$/.exec(originId ?? "");
  return match ? Number(match[1]) : 0;
}

/** The sparked idea's origin id, `<ticket id>/<idea id>`. */
export function sparkedOriginId(ticketId: string, ideaId: string): string {
  return `${ticketId}/${ideaId}`;
}

/** The idea and breakdown row a scaffolded ticket came from. */
export interface ScaffoldedFrom {
  /** The idea's record: since scaffold, the ticket's epic. */
  ideaId: string;
  /** Its permanent idea number, I-<PREFIX>-<n>; null on a record an earlier build left unnumbered. */
  ideaNumber: string | null;
  /** Its ticket number once promoted; null while it is an unpromoted idea. */
  identifier: string | null;
  title: string;
  rowId: string;
  /** The row's key as the breakdown holds it now; null once the row was removed from the breakdown. */
  rowKey: string | null;
  /**
   * The flag that the nearest idea above the one it came from is not shaped any more: it went back
   * to exploring (or raw) or was dropped after this ticket was scaffolded. The ticket is flagged,
   * never cancelled; null while every idea above is shaped (or shipped), or once the ticket is resolved.
   */
  parentUnsettled: UnsettledParent | null;
}

/** An idea above a scaffolded ticket's own that is not shaped any more. */
export interface UnsettledParent {
  ideaId: string;
  ideaNumber: string | null;
  identifier: string | null;
  title: string;
  maturity: "raw" | "exploring" | "dropped";
}

/** The ticket whose work sparked an idea. */
export interface SparkedBy {
  identifier: string;
  title: string;
  status: string;
}

/** An idea a ticket's work sparked. */
export interface SparkedIdea {
  id: string;
  ideaNumber: string | null;
  /** Its ticket number once promoted; null while it is an idea. */
  identifier: string | null;
  title: string;
  /** Its maturity: raw, exploring, shaped or dropped. */
  maturity: string | null;
}

interface RecordRow {
  id: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  plan_maturity: string | null;
  plan_idea_number: string | null;
}

interface OriginRow {
  id: string;
  parent_id: string | null;
  origin_kind: string;
  origin_id: string | null;
  /** The record it was voided with, where a task an earlier build made is also looked for. */
  void_root?: string | null;
}

const RECORD_COLUMNS = `id, identifier, title, kind, status, ${MATURITY_READ} AS plan_maturity, plan_idea_number`;

function ideaNumberOf(row: RecordRow): string | null {
  return row.plan_idea_number ?? (isIdeaNumber(row.identifier) ? row.identifier : null);
}

/** An unpromoted idea has no ticket number to show: its identifier is its idea number. */
function ticketNumberOf(row: RecordRow): string | null {
  return isIdeaNumber(row.identifier) || row.identifier === row.id ? null : row.identifier;
}

/** Split `<a>/<b>`, a scaffold's `#g<n>` left out of `<b>`; null when it is not one. */
function pair(originId: string | null): [string, string] | null {
  if (originId === null) return null;
  const named = originId.replace(/#g\d+$/, "");
  const at = named.indexOf("/");
  return at > 0 && at < named.length - 1 ? [named.slice(0, at), named.slice(at + 1)] : null;
}

function rowKeyOf(db: DatabaseSync, ideaId: string, rowId: string): string | null {
  const row = db.prepare("SELECT body FROM plan_rows WHERE idea_id = ? AND row_id = ?").get(ideaId, rowId) as { body: string } | undefined;
  if (!row) return null;
  try {
    const value = JSON.parse(row.body) as { key?: unknown };
    return typeof value.key === "string" ? value.key : null;
  } catch {
    return null;
  }
}

/**
 * The idea and row a ticket was scaffolded from, or null. Read from its origin; a ticket an
 * earlier build scaffolded carries none, so its parent record's rows are matched to its id
 * instead (the id follows from the idea and the row), while that row is still in the breakdown.
 * Null when that idea is voided, except to a restore, which asks for it with `voided`.
 */
export function scaffoldedFromOf(db: DatabaseSync, issue: OriginRow, options: { voided?: boolean } = {}): ScaffoldedFrom | null {
  let ideaId: string | null = null;
  let rowId: string | null = null;
  if (issue.origin_kind === SCAFFOLD_ORIGIN_KIND) {
    const both = pair(issue.origin_id);
    if (both) [ideaId, rowId] = both;
  } else if (issue.origin_kind === "manual") {
    for (const candidate of new Set([issue.parent_id, issue.void_root ?? null])) {
      if (candidate === null || candidate === issue.id || ideaId !== null) continue;
      const rows = db.prepare("SELECT row_id FROM plan_rows WHERE idea_id = ?").all(candidate) as Array<{ row_id: string }>;
      // Such a build knew one scaffold only, the first.
      const match = rows.find((row) => scaffoldTaskId(candidate, row.row_id, 0) === issue.id);
      if (match) [ideaId, rowId] = [candidate, match.row_id];
    }
  }
  if (ideaId === null || rowId === null) return null;
  const idea = db.prepare(`SELECT ${RECORD_COLUMNS} FROM issues WHERE id = ?${options.voided ? "" : ` AND ${visibleSql(db)}`}`).get(ideaId) as RecordRow | undefined;
  if (!idea) return null;
  return {
    ideaId: idea.id,
    ideaNumber: ideaNumberOf(idea),
    identifier: ticketNumberOf(idea),
    title: idea.title,
    rowId,
    rowKey: rowKeyOf(db, idea.id, rowId),
    parentUnsettled: null,
  };
}

/**
 * The idea whose scaffold made this ticket and was undone since (`unscaffold.ts`), or null: the
 * ticket is of an earlier generation than the idea is at. No restore brings such a ticket back.
 * Decided by the generations alone, never by what is voided now: the idea may be voided itself,
 * and the ticket may have been voided on its own before the undo.
 */
export function undoneScaffoldOf(db: DatabaseSync, issue: OriginRow): ScaffoldedFrom | null {
  const from = scaffoldedFromOf(db, issue, { voided: true });
  if (from === null) return null;
  const { generation } = db.prepare("SELECT COALESCE(scaffold_generation, 0) AS generation FROM issues WHERE id = ?").get(from.ideaId) as { generation: number };
  return scaffoldGenerationOf(issue.origin_id) < generation ? from : null;
}

/** What the scope of an undo is decided from: one plan record. */
export interface ScopeRecord {
  id: string;
  kind: string;
  /** Non-null on a plan record. */
  plan_maturity: string | null;
  plan_idea_number: string | null;
  scaffold_promoted: number | null;
}

/** Whether undoing its scaffold returns this record to being an idea: Scaffold made it an epic. */
export function returnsToIdea(row: ScopeRecord): boolean {
  return row.kind !== IDEA_KIND && row.scaffold_promoted === 1 && row.plan_idea_number !== null;
}

/**
 * What undoing a record's scaffold reaches: the one decision behind the offer (`IdeaView.scaffolded`)
 * and the undo's own preview (`unscaffold.ts`), so what is offered is what works.
 *
 * `records` are the record and, beneath an epic, each child epic a scaffold made: one it promoted,
 * one that has a scaffold's tasks, and, scaffolded before the promotion was recorded, one with no
 * rows of its own above such an epic. `strays` are the epics' other children, sub-ideas left out:
 * the caller sorts the scaffold's own tasks from somebody's work. `undoable` is false when there is
 * nothing to undo.
 */
export function scaffoldScope<R extends ScopeRecord>(
  root: R,
  facts: { childrenOf: (id: string) => readonly R[]; hasTasks: (id: string) => boolean; hasRows: (id: string) => boolean },
): { records: R[]; strays: R[]; undoable: boolean } {
  const seen = new Set<string>();
  const made = (row: R, depth = 0): boolean =>
    row.kind !== IDEA_KIND && row.plan_maturity !== null &&
    (row.scaffold_promoted === 1 || facts.hasTasks(row.id) || (depth < MAX_TREE_DEPTH && !facts.hasRows(row.id) && facts.childrenOf(row.id).some((child) => made(child, depth + 1))));
  const records: R[] = [];
  const strays: R[] = [];
  const level = [root];
  while (level.length > 0) {
    const row = level.shift()!;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    records.push(row);
    if (row.kind === IDEA_KIND) continue;
    for (const child of facts.childrenOf(row.id)) {
      if (child.kind === IDEA_KIND) continue;
      if (made(child)) level.push(child);
      else strays.push(child);
    }
  }
  return { records, strays, undoable: returnsToIdea(root) || records.some((row) => facts.hasTasks(row.id)) };
}

/**
 * Whether an idea above this one is not shaped: one read per level, bounded by the tree's depth.
 * Only a hint: the plan's derivation decides (one that shipped while exploring holds nothing).
 */
export function unsettledAbove(db: DatabaseSync, ideaId: string): boolean {
  const step = db.prepare("SELECT parent_id, plan_maturity FROM issues WHERE id = ?");
  const seen = new Set<string>([ideaId]);
  let at = (step.get(ideaId) as { parent_id: string | null } | undefined)?.parent_id ?? null;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const row = step.get(at) as { parent_id: string | null; plan_maturity: string | null } | undefined;
    if (!row || row.plan_maturity === null) return false;
    if (row.plan_maturity !== "shaped") return true;
    at = row.parent_id;
  }
  return false;
}

/** The unsettled parent as a ticket reads it, from the record's row. */
export function unsettledParentOf(db: DatabaseSync, parent: { id: string; maturity: string }): UnsettledParent | null {
  if (parent.maturity !== "raw" && parent.maturity !== "exploring" && parent.maturity !== "dropped") return null;
  const row = db.prepare(`SELECT ${RECORD_COLUMNS} FROM issues WHERE id = ?`).get(parent.id) as RecordRow | undefined;
  if (!row) return null;
  return { ideaId: row.id, ideaNumber: ideaNumberOf(row), identifier: ticketNumberOf(row), title: row.title, maturity: parent.maturity };
}

/** The ticket whose work sparked this idea, or null (none was named, or it is voided or gone from this device). */
export function sparkedByOf(db: DatabaseSync, record: OriginRow): SparkedBy | null {
  if (record.origin_kind !== SPARKED_ORIGIN_KIND) return null;
  const both = pair(record.origin_id);
  if (!both) return null;
  const ticket = db.prepare(`SELECT ${RECORD_COLUMNS} FROM issues WHERE id = ? AND ${visibleSql(db)}`).get(both[0]) as RecordRow | undefined;
  return ticket ? { identifier: ticket.identifier, title: ticket.title, status: ticket.status } : null;
}

/** The ideas this ticket's work sparked, oldest first. */
export function sparkedIdeasOf(db: DatabaseSync, ticketId: string): SparkedIdea[] {
  const prefix = `${ticketId}/`;
  const rows = db
    .prepare(`SELECT ${RECORD_COLUMNS} FROM issues WHERE origin_kind = ? AND substr(origin_id, 1, ?) = ? AND ${visibleSql(db)} ORDER BY created_at, id`)
    .all(SPARKED_ORIGIN_KIND, prefix.length, prefix) as unknown as RecordRow[];
  return rows.map((row) => ({
    id: row.id,
    ideaNumber: ideaNumberOf(row),
    identifier: ticketNumberOf(row),
    title: row.title,
    maturity: row.plan_maturity,
  }));
}

