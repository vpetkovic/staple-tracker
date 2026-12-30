/**
 * What a mutation changed, read off the rows rather than remembered by the mutation.
 *
 * Contract: `design/sync.md`, "The journal records what changed, by row".
 *
 * Each mutation declares its operation (`Journal.record`), and for a long time that
 * declaration was also the whole list of what travelled. So a column a path wrote and did
 * not name stayed on the device that wrote it: a release's `status_version`, a partial
 * approval's `gate_released`, an assignment's `updated_at` — found one path at a time, and
 * each fix was a call site remembering one more column. Here the journal stops depending on
 * that. While a local mutation runs, a trigger keeps each synchronized row's image from
 * before its first change; when the mutation ends, every synchronized column that differs
 * from that image joins the entity's operation — the one the mutation declared, or a new
 * `update` (a new `create` for a row it inserted). A path cannot forget a column, because
 * no path lists them.
 *
 * The declaration still decides the verb, and still carries what a row cannot say: a
 * `reopens`, a `blockedBy`, the `entries` beside an ordered list, a document's revision.
 * A column's value in the operation is the row's, as the mutation left it.
 *
 * Only the tables whose columns replicate one for one are read this way: `issues`,
 * `comments`, `projects` and `milestone_meta`. The vocabulary, settings, relations,
 * documents and the two ordered lists replicate as whole values the store states in full.
 * Derived columns (`DERIVED_ISSUE_FIELDS`) are left out: the applier computes them.
 *
 * The triggers are TEMP, on this connection only, created the first time a mutation runs
 * here with a device to journal for. They write nothing to the database file, change no
 * schema a migration or a backup sees, and do nothing while no mutation is being
 * journaled — an applied remote operation, above all, which journals nothing.
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "../db.js";
import {
  COMMENT_FIELDS,
  DERIVED_ISSUE_FIELDS,
  ISSUE_FIELDS,
  MILESTONE_FIELDS,
  SPARSE_COMMENT_FIELDS,
  SPARSE_ISSUE_FIELDS,
  PROJECT_FIELDS,
  decodeColumn,
  type Column,
} from "./apply.js";
import { TICKET_FLOW_FIELDS } from "./flow-fold.js";

export interface CapturedTable {
  readonly table: string;
  readonly entity: "issue" | "comment" | "project" | "milestone";
  /** The primary key column, which is the entity id. */
  readonly key: string;
  /** Payload field to column, for every synchronized column that is not derived. */
  readonly fields: Readonly<Record<string, Column>>;
  /**
   * A row inserted as a side effect, whose nulls are defaults nobody chose: its null columns
   * are left out of the change rather than sent as a clear. `milestone_meta` is created
   * lazily by any milestone write (a member, a mark), and its two nullable dates reported as
   * set to null contested a date another device set meanwhile, over a date nobody touched.
   * A write that does clear a date declares it in its own payload (`MilestoneStore.update`).
   */
  readonly insertNullsAreDefaults?: boolean;
  /** The same rule for named fields only: `SPARSE_ISSUE_FIELDS` and `SPARSE_COMMENT_FIELDS`. */
  readonly nullOmittedOnInsert?: ReadonlySet<string>;
  /** Fields that travel together: when one changed, all of them are part of the change. */
  readonly unit?: readonly string[];
}

const withoutDerived = (fields: Record<string, Column>): Record<string, Column> =>
  Object.fromEntries(Object.entries(fields).filter(([field]) => !DERIVED_ISSUE_FIELDS.has(field)));

export const CAPTURED_TABLES: readonly CapturedTable[] = [
  { table: "issues", entity: "issue", key: "id", fields: withoutDerived(ISSUE_FIELDS), nullOmittedOnInsert: SPARSE_ISSUE_FIELDS, unit: TICKET_FLOW_FIELDS },
  { table: "comments", entity: "comment", key: "id", fields: COMMENT_FIELDS, nullOmittedOnInsert: SPARSE_COMMENT_FIELDS },
  { table: "projects", entity: "project", key: "id", fields: PROJECT_FIELDS },
  { table: "milestone_meta", entity: "milestone", key: "issue_id", fields: MILESTONE_FIELDS, insertNullsAreDefaults: true },
];

const CAPTURED_BY_TABLE = new Map(CAPTURED_TABLES.map((spec) => [spec.table, spec]));
const FIELD_ENTRIES_BY_TABLE = new Map(
  CAPTURED_TABLES.map((spec) => [spec.table, Object.entries(spec.fields)]),
);
const ROW_FETCH_BATCH_SIZE = 500;

const prepared = new WeakSet<DatabaseSync>();

/** SQLite before 3.48 defaults to 127 arguments. Leave room for the object and 63 path/value pairs.
 * json_set keeps explicit nulls, which the diff needs to distinguish a change from a missing column. */
function beforeImage(columns: readonly string[]): string {
  const batchSize = 63;
  const first = columns.slice(0, batchSize).map((column) => `'${column}', OLD.${column}`);
  let image = `json_object(${first.join(", ")})`;
  for (let i = batchSize; i < columns.length; i += batchSize) {
    const pairs = columns.slice(i, i + batchSize).map((column) => `'$.${column}', OLD.${column}`);
    image = `json_set(${image}, ${pairs.join(", ")})`;
  }
  return image;
}

/** Create the capture tables and triggers on this connection, once. */
export function ensureRowCapture(db: DatabaseSync): void {
  if (prepared.has(db)) return;
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS staple_capture (armed INTEGER NOT NULL);
    CREATE TEMP TABLE IF NOT EXISTS staple_row_before (
      tbl TEXT NOT NULL, row_key TEXT NOT NULL, image TEXT, PRIMARY KEY (tbl, row_key)
    );
  `);
  if (!db.prepare("SELECT 1 AS hit FROM temp.staple_capture").get()) {
    db.prepare("INSERT INTO temp.staple_capture (armed) VALUES (0)").run();
  }
  for (const spec of CAPTURED_TABLES) {
    const present = new Set((db.prepare(`PRAGMA table_info(${spec.table})`).all() as Array<{ name: string }>).map((row) => row.name));
    const columns = Object.values(spec.fields)
      .map((field) => field.column)
      .filter((column) => present.has(column));
    const image = beforeImage(columns);
    const armed = "(SELECT armed FROM staple_capture) = 1";
    db.exec(`
      CREATE TEMP TRIGGER IF NOT EXISTS staple_capture_${spec.table}_update BEFORE UPDATE ON ${spec.table}
      WHEN ${armed}
      BEGIN
        INSERT OR IGNORE INTO staple_row_before (tbl, row_key, image) VALUES ('${spec.table}', OLD.${spec.key}, ${image});
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS staple_capture_${spec.table}_delete BEFORE DELETE ON ${spec.table}
      WHEN ${armed}
      BEGIN
        INSERT OR IGNORE INTO staple_row_before (tbl, row_key, image) VALUES ('${spec.table}', OLD.${spec.key}, ${image});
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS staple_capture_${spec.table}_insert AFTER INSERT ON ${spec.table}
      WHEN ${armed}
      BEGIN
        INSERT OR IGNORE INTO staple_row_before (tbl, row_key, image) VALUES ('${spec.table}', NEW.${spec.key}, NULL);
      END;
    `);
  }
  prepared.add(db);
}

/**
 * Start or stop keeping row images. Returns whether they were being kept. Starting a
 * mutation's capture (`fresh`) forgets any image left from before it.
 */
export function armRowCapture(db: DatabaseSync, armed: boolean, fresh = false): boolean {
  if (!prepared.has(db)) return false;
  const was = (stmt(db, "SELECT armed FROM temp.staple_capture").get() as { armed: number } | undefined)?.armed === 1;
  if (was !== armed) stmt(db, "UPDATE temp.staple_capture SET armed = ?").run(armed ? 1 : 0);
  if (fresh) stmt(db, "DELETE FROM temp.staple_row_before").run();
  return was;
}

/** One entity's changed synchronized columns, as payload fields. */
export interface RowChange {
  readonly entity: CapturedTable["entity"];
  readonly entityId: string;
  /** True when the mutation inserted the row. */
  readonly created: boolean;
  readonly fields: Record<string, unknown>;
}

function sameValue(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (before === null || before === undefined || after === null || after === undefined) return before == after;
  return String(before) === String(after) && typeof before === typeof after;
}

/**
 * Every synchronized column the mutation changed, per entity, and forget the images.
 * A row it inserted reports every column; a row it deleted, nothing — its operation is the
 * delete the mutation declared.
 */
export function takeRowChanges(db: DatabaseSync): RowChange[] {
  if (!prepared.has(db)) return [];
  const images = stmt(db, "SELECT tbl, row_key, image FROM temp.staple_row_before ORDER BY rowid").all() as Array<{
    tbl: string;
    row_key: string;
    image: string | null;
  }>;
  stmt(db, "DELETE FROM temp.staple_row_before").run();
  if (images.length === 0) return [];

  // Group captured keys by table and fetch current rows in batches instead of one prepare/query per row.
  const keysByTable = new Map<string, string[]>();
  for (const captured of images) {
    if (!CAPTURED_BY_TABLE.has(captured.tbl)) continue;
    let keys = keysByTable.get(captured.tbl);
    if (keys === undefined) {
      keys = [];
      keysByTable.set(captured.tbl, keys);
    }
    keys.push(captured.row_key);
  }

  const rowsByTable = new Map<string, Map<string, Record<string, unknown>>>();
  for (const [tbl, keys] of keysByTable) {
    const spec = CAPTURED_BY_TABLE.get(tbl)!;
    const byKey = new Map<string, Record<string, unknown>>();
    if (keys.length === 1) {
      const row = stmt(db, `SELECT * FROM ${spec.table} WHERE ${spec.key} = ?`).get(keys[0]!) as
        | Record<string, unknown>
        | undefined;
      if (row) byKey.set(keys[0]!, row);
    } else {
      for (let i = 0; i < keys.length; i += ROW_FETCH_BATCH_SIZE) {
        const chunk = keys.slice(i, i + ROW_FETCH_BATCH_SIZE);
        const placeholders = chunk.map(() => "?").join(", ");
        const fetched = db
          .prepare(`SELECT * FROM ${spec.table} WHERE ${spec.key} IN (${placeholders})`)
          .all(...chunk) as Array<Record<string, unknown>>;
        for (const row of fetched) {
          const id = row[spec.key];
          if (typeof id === "string") byKey.set(id, row);
        }
      }
    }
    rowsByTable.set(tbl, byKey);
  }

  const changes: RowChange[] = [];
  for (const captured of images) {
    const spec = CAPTURED_BY_TABLE.get(captured.tbl);
    if (!spec) continue;
    const row = rowsByTable.get(captured.tbl)?.get(captured.row_key);
    if (!row) continue;
    const before = captured.image === null ? null : (JSON.parse(captured.image) as Record<string, unknown>);
    const fields: Record<string, unknown> = {};
    for (const [field, column] of FIELD_ENTRIES_BY_TABLE.get(captured.tbl)!) {
      if (!(column.column in row)) continue;
      const after = row[column.column];
      if (before !== null && (!(column.column in before) || sameValue(before[column.column], after))) continue;
      if (before === null && spec.insertNullsAreDefaults === true && (after === null || after === undefined)) continue;
      if (before === null && spec.nullOmittedOnInsert?.has(field) === true && (after === null || after === undefined)) continue;
      fields[field] = decodeColumn(after, column.encoding);
    }
    if (spec.unit?.some((field) => field in fields)) {
      for (const field of spec.unit) fields[field] = decodeColumn(row[spec.fields[field]!.column], spec.fields[field]!.encoding);
    }
    if (Object.keys(fields).length === 0) continue;
    changes.push({ entity: spec.entity, entityId: captured.row_key, created: before === null, fields });
  }
  return changes;
}
