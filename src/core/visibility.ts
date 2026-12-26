/**
 * What a reader needs before it can ask whether a record is voided or a document retracted.
 *
 * Every workspace this process opens for itself is migrated first, so its reads name the columns
 * directly. The cross-workspace readers (`hub-cross-blockers.ts`, `analytics/rows.ts`) open
 * SIBLING databases read-only, which never migrates them: one last opened by an older build has
 * no `issues.voided_at`, and SQL naming it throws `no such column`. A predicate those readers
 * share asks {@link hasColumn} first, and reads a database without the column as one where
 * nothing is voided or retracted, which is what it is.
 */
import type { DatabaseSync } from "node:sqlite";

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
