/**
 * What agents and people read: every record but the voided ones (`design/semantics.md`, "Voided
 * records").
 *
 * {@link visibleSql} is the one predicate behind that. Every list, count, tree, rollup, context
 * bundle, inherited channel, feed and duplicate check filters on it, in the query it already
 * makes; {@link isHidden} asks the same of a row already read. No reader writes its own
 * `voided_at IS NULL`: that would hide the conflicts this one shows. It never asks whether the
 * `retraction` experiment is on, so turning that off brings nothing back.
 *
 * A record named by its ref is still read (`WorkspaceStore.getIssue`), and says it is voided:
 * that is how a person restores it. What it is read with is filtered as anywhere else.
 *
 * Every workspace this process opens for itself is migrated first, so its reads name the columns
 * directly. The cross-workspace readers (`hub-cross-blockers.ts`, `analytics/rows.ts`) open
 * SIBLING databases read-only, which never migrates them: one last opened by an older build has
 * no `issues.voided_at`, and SQL naming it throws `no such column`. A predicate those readers
 * share asks {@link hasColumn} first, and reads a database without the column as one where
 * nothing is voided or retracted, which is what it is.
 */
import type { DatabaseSync } from "node:sqlite";
import type { Issue, StatusCategory } from "./types.js";

const present = new WeakMap<DatabaseSync, Set<string>>();

/**
 * Whether this database's `table` has `column`. Remembered per connection once true, so a hot
 * read pays for the probe once. Never remembered while false: the same connection can migrate.
 */
export function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const known = present.get(db);
  if (known?.has(`${table}.${column}`)) return true;
  if (db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) === undefined) return false;
  if (known) known.add(`${table}.${column}`);
  else present.set(db, new Set([`${table}.${column}`]));
  return true;
}

/**
 * A record that is voided and reads as it: hidden from what agents read, and no child of its
 * parent (`WorkspaceStore.derivationInputRows`). A void moves a ticket to a cancelled status and
 * leaves an idea's alone.
 *
 * `voided_at` on a row that is open or claimed is two devices disagreeing: one voided it offline
 * while the other took it or moved it. Somebody may be working on it, so it is shown, and
 * `staple doctor` names it ({@link voidConflictSql}). A claim shows it whatever its status is: a
 * void that won the status leaves the holder's claim standing until they give it up. Every write to it is refused all the same
 * (`requireTarget`) until a person restores it.
 *
 * False for every row of a database without the column: nothing there is voided.
 */
export function voidedSql(db: DatabaseSync, alias = "issues"): string {
  if (!hasColumn(db, "issues", "voided_at")) return "(0)";
  return `(${alias}.voided_at IS NOT NULL AND ${asVoided(alias)})`;
}

/** `voided_at` on a row that does not read as voided: a concurrent claim or move. See {@link voidedSql}. */
export function voidConflictSql(db: DatabaseSync, alias = "issues"): string {
  if (!hasColumn(db, "issues", "voided_at")) return "(0)";
  return `(${alias}.voided_at IS NOT NULL AND NOT ${asVoided(alias)})`;
}

/**
 * THE VISIBILITY PREDICATE: the rows a reader shows, which is all but the {@link voidedSql} ones.
 * A filter on columns of a row the query already reads, so it costs no statement of its own.
 */
export function visibleSql(db: DatabaseSync, alias = "issues"): string {
  return hasColumn(db, "issues", "voided_at") ? `NOT ${voidedSql(db, alias)}` : "(1)";
}

/** {@link voidedSql} of a record already read. `category` is its status's. */
export function isHidden(issue: Pick<Issue, "kind" | "voided" | "checkoutAgent">, category: StatusCategory | null): boolean {
  return issue.voided !== undefined && issue.checkoutAgent === null && (issue.kind === "idea" || category === "cancelled");
}

function asVoided(alias: string): string {
  return `(${alias}.checkout_agent IS NULL AND (${alias}.kind = 'idea' OR ${alias}.status IN (SELECT id FROM workspace_statuses WHERE category = 'cancelled')))`;
}

/**
 * Whether a document revision retracts its document, 1 or 0 (`document-retraction.ts`). Asked of
 * the head revision; a head that is missing retracts nothing. 0 in a database without the column.
 */
export function retractedSql(db: DatabaseSync, alias = "r"): string {
  return hasColumn(db, "document_revisions", "retracted") ? `COALESCE(${alias}.retracted, 0)` : "0";
}

/** What {@link visibleSql} is to records, for a document by its head revision: every reader of documents filters on it. */
export function standingSql(db: DatabaseSync, alias = "r"): string {
  return `${retractedSql(db, alias)} = 0`;
}
