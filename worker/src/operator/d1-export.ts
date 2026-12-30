import { createReadStream } from "node:fs";
import { verifyRows } from "./verify-export.js";
import type { DatabaseSync } from "node:sqlite";
import { NodeSqlite } from "../adapters/node-sqlite.js";
import { StartupError } from "../config.js";
import { migrate } from "../migrations.js";
import { history } from "./archive.js";

const invalid = "Unexpected statement in the D1 export. Use a complete wrangler d1 export file.";
const drift = "The exported schema or migration history is missing, different or newer. Use a matching server version.";

// Split on LF bytes only. In particular, a raw CR and Unicode line separators
// inside SQL strings are data. Decode only complete lines, even across chunks.
async function* lines(file: string) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of createReadStream(file)) {
    let start = 0;
    for (;;) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      length += part.length;
      if (length > 32 * 1024 * 1024) throw new StartupError(invalid);
      parts.push(part);
      if (end < 0) break;
      yield decoder.decode(parts.length === 1 ? part : Buffer.concat(parts));
      parts.length = length = 0;
      start = end + 1;
    }
  }
  if (length) yield decoder.decode(Buffer.concat(parts));
}

// D1 emits a single INSERT per row. A string can contain semicolons, doubled
// quotes and newlines. Keep at most one statement, including multi-line DDL.
async function* statements(file: string) {
  let pending = "";
  let quoted = false;
  for await (const line of lines(file)) {
    if (line.includes("\0")) throw new StartupError("The export contains a raw NUL byte. Remove it at the source and export again.");
    let start = 0;
    for (const match of line.matchAll(/'|;|--/g)) {
      if (match[0] === "'") quoted = !quoted;
      else if (!quoted) {
        if (match[0] === "--") {
          pending += line.slice(start, match.index);
          start = line.length;
          break;
        }
        const sql = (pending + line.slice(start, match.index)).trim();
        if (sql) yield sql;
        pending = "";
        start = match.index + 1;
      }
    }
    pending += line.slice(start) + "\n";
    if (pending.length > 32 * 1024 * 1024) throw new StartupError(invalid);
  }
  if (pending.trim()) throw new StartupError("Incomplete statement at the end of the D1 export. Export it again.");
}

// SQLite retains source comments. Wrangler drops them and quotes some table names.
// Compare only against locally generated definitions, and execute the local SQL.
function shape(sql: string) {
  return sql.replace(/--[^\n]*/g, "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
    .replace(/["\s]/g, "");
}

function schema(db: DatabaseSync) {
  return db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY name")
    .all().map(row => String(row.sql));
}

function catalogue(directory: string) {
  const reference = new NodeSqlite(":memory:");
  const definitions = new Map<string, string>();
  const versions: string[][] = [];
  try {
    migrate(reference.raw, directory, () => {
      const ddl = schema(reference.raw);
      for (const sql of ddl) definitions.set(shape(sql), sql);
      versions.push(ddl.map(shape));
    });
    return { definitions, versions, files: history(reference.raw) };
  } finally {
    reference.close();
  }
}

// Values are literals. Wrangler additionally uses nested replace(...,char(10))
// and char(13) for line endings. Scan strings without backtracking on long rows.
function validateValues(sql: string, offset: number) {
  const scalar = /\s*(?:NULL|[-+]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|X'[a-f0-9]*')/iy;
  const string = /\s*(replace\()?(replace\()?'/iy;
  const newline = /,'\\(?:r',char\(13\)|n',char\(10\))\)/iy;
  const separator = /\s*([,)])/y;
  while (offset < sql.length) {
    scalar.lastIndex = offset;
    if (scalar.test(sql)) {
      offset = scalar.lastIndex;
    } else {
      string.lastIndex = offset;
      const prefix = string.exec(sql);
      if (!prefix) throw new StartupError(invalid);
      offset = string.lastIndex;
      for (;;) {
        const end = sql.indexOf("'", offset);
        if (end < 0) throw new StartupError(invalid);
        offset = end + 1;
        if (sql[offset] !== "'") break;
        offset++;
      }
      for (const wrapper of prefix.slice(1)) {
        if (!wrapper) continue;
        newline.lastIndex = offset;
        if (!newline.test(sql)) throw new StartupError(invalid);
        offset = newline.lastIndex;
      }
    }
    separator.lastIndex = offset;
    const end = separator.exec(sql);
    if (!end) throw new StartupError(invalid);
    offset = separator.lastIndex;
    if (end[1] === ")" && offset === sql.length) return;
    if (end[1] !== ",") throw new StartupError(invalid);
  }
  throw new StartupError(invalid);
}

function load(db: DatabaseSync, sql: string, definitions: Map<string, string>) {
  if (/^PRAGMA\s+defer_foreign_keys\s*=\s*(?:TRUE|ON|1)$/i.test(sql)) return;
  if (/^DELETE FROM "?sqlite_sequence"?$/i.test(sql)) return db.exec("DELETE FROM sqlite_sequence");
  if (/^ANALYZE sqlite_schema$/i.test(sql)) return;
  if (/^CREATE (?:TABLE|(?:UNIQUE )?INDEX) (?:IF NOT EXISTS )?["']?_cf_/i.test(sql)) return;
  if (/^CREATE (?:TABLE|(?:UNIQUE )?INDEX) /i.test(sql)) {
    const local = definitions.get(shape(sql));
    if (!local) throw new StartupError(drift);
    db.exec(local);
    return;
  }
  const insert = /^INSERT INTO "?(\w+)"?\s*(?:\(\s*"?\w+"?(?:\s*,\s*"?\w+"?)*\s*\)\s*)?VALUES\s*\(/i.exec(sql);
  if (!insert) throw new StartupError(invalid);
  if (/^(?:_cf_|sqlite_stat\d+$)/i.test(insert[1]!)) return;
  validateValues(sql, insert[0].length);
  db.prepare(sql).run();
}

export async function loadExport(db: DatabaseSync, file: string, directory: string) {
  const { definitions, versions, files } = catalogue(directory);
  db.exec("BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON");
  try {
    for await (const sql of statements(file)) load(db, sql, definitions);
    const applied = history(db);
    const expected = versions[applied.length - 1];
    if (!expected || applied.some((name, i) => name !== files[i]) ||
        JSON.stringify(schema(db).map(shape)) !== JSON.stringify(expected)) throw new StartupError(drift);
    await verifyRows(db, file, validateValues);
    db.exec("DELETE FROM sqlite_sequence WHERE lower(name) GLOB '_cf_*'; COMMIT");
    migrate(db, directory);
    if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
        db.prepare("PRAGMA foreign_key_check").get()) {
      throw new StartupError("The imported database failed its integrity check. Export it again.");
    }
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    if (error instanceof StartupError) throw error;
    throw new StartupError("Cannot load the D1 export. Check the file, schema and migration history.");
  }
}
