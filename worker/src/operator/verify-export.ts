import { createReadStream } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { StartupError } from "../config.js";

// Independent of the loader's text decoder, line splitting and statement builder.
// Keep the original bytes up to each unquoted semicolon. A doubled quote toggles
// twice, even across buffers. Only decode once we have a complete statement.
async function* records(file: string) {
  let quoted = false;
  let comment = false;
  let dash = false;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i];
      if (comment) {
        if (byte === 10) comment = false;
        continue;
      }
      if (byte === 39) quoted = !quoted;
      if (quoted) continue;
      comment = dash && byte === 45;
      dash = byte === 45 && !comment;
      if (byte !== 59) continue;
      const end = chunk.subarray(start, i);
      parts.push(end);
      yield (parts.length === 1 ? end : Buffer.concat(parts)).toString("utf8");
      parts.length = size = 0;
      start = i + 1;
    }
    size += chunk.length - start;
    if (size > 32 * 1024 * 1024) throw new StartupError("An export statement is too large to verify.");
    parts.push(chunk.subarray(start));
  }
}

function mismatch(table: string, row: number): never {
  throw new StartupError("Import verification failed for " + table + " row " + row + ". Check the export and retry.");
}

// Each application table has a primary key. Match all fields in a single
// indexed lookup, including NULL and BLOB values. Then check for extra rows.
// Only the safety check on expressions is shared. SQLite evaluates the raw
// literals again without passing them through the loader.
export async function verifyRows(db: DatabaseSync, file: string, validate: (sql: string, offset: number) => void) {
  const tables = new Map<string, { columns: string[]; count: number }>();
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()) {
    const columns = db.prepare("SELECT name FROM pragma_table_info(?)").all(String(name)).map(c => String(c.name));
    tables.set(String(name), { columns, count: 0 });
  }
  for await (const record of records(file)) {
    const sql = record.replace(/^(?:\s|--[^\n]*\n)+/, "").trimEnd();
    if (!/^INSERT /i.test(sql)) continue;
    const insert = /^INSERT INTO "?(\w+)"?\s*(?:\(([\w",\s]+)\)\s*)?VALUES\s*\(/i.exec(sql);
    if (!insert) throw new StartupError("Cannot verify an INSERT in the export.");
    const table = insert[1]!;
    if (/^(?:_cf_|sqlite_stat\d+$)/i.test(table)) continue;
    const info = tables.get(table);
    if (!info) throw new StartupError("Cannot verify an unknown table in the export.");
    const row = ++info.count;
    const columns = insert[2] ? insert[2].replace(/["\s]/g, "").split(",") : info.columns;
    if (columns.length !== info.columns.length || !info.columns.every(c => columns.includes(c))) mismatch(table, row);
    validate(sql, insert[0].length);
    const values = sql.slice(insert[0].length - 1);
    const names = columns.map(c => '"' + c + '"').join(",");
    if (!db.prepare('SELECT 1 FROM "' + table + '" WHERE (' + names + ') IS ' + values).get()) mismatch(table, row);
  }
  for (const [name, { count }] of tables) {
    // SQLite also creates its own sequence row when inserting migration IDs.
    if (!count && name === "sqlite_sequence") continue;
    if (db.prepare('SELECT count(*) AS n FROM "' + name + '"').get()?.n !== count) mismatch(name, count + 1);
  }
}
