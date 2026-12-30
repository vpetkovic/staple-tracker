import { chmodSync, closeSync, openSync } from "node:fs";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import type { SqlDatabase, SqlResult, SqlRow, SqlStatement } from "../ports.js";

function input(value: unknown): SQLInputValue {
  if (value === null || typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "boolean") return Number(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value) && value.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return Uint8Array.from(value);
  }
  throw new TypeError(`Unsupported SQL parameter of type ${typeof value}`);
}

// SQLite silently fills missing parameters with NULL. Count slots as SQLite does,
// skipping quoted text and comments. A repeated ?N still occupies only one slot.
const tokens = /'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|\?\d*/g;

function parameters(sql: string, values: SQLInputValue[]): [Record<string, SQLInputValue>, ...SQLInputValue[]] {
  let count = 0;
  const named = new Set<number>();
  for (const [token] of sql.matchAll(tokens)) {
    if (token === "?") count++;
    else if (token.startsWith("?")) {
      const index = Number(token.slice(1));
      named.add(index);
      count = Math.max(count, index);
    }
  }
  if (count !== values.length) throw new Error("Wrong number of parameter bindings for SQL query.");
  // Node 22.16 needs numbered parameters bound by name. Bare ? is positional.
  const bindings: Record<string, SQLInputValue> = {};
  const positional = values.filter((value, i) => {
    if (!named.has(i + 1)) return true;
    bindings[`?${i + 1}`] = value;
    return false;
  });
  return [bindings, ...positional];
}

class Statement implements SqlStatement {
  constructor(
    readonly db: NodeSqlite,
    private readonly sql: string,
    private readonly values: SQLInputValue[] = [],
  ) {}

  bind(...values: unknown[]): Statement {
    return new Statement(this.db, this.sql, values.map(input));
  }

  execute<T>(): SqlResult<T> {
    const stmt = this.db.raw.prepare(this.sql);
    const args = parameters(this.sql, this.values);
    // Like Miniflare, take the delta. changes() alone remembers the last
    // write across SELECTs and misses changes made by triggers.
    const before = this.db.totalChanges();
    const returnsRows = stmt.columns().length > 0;
    const rows = returnsRows ? stmt.all(...args) : [];
    if (!returnsRows) stmt.run(...args);
    const results = rows.map(row => Object.fromEntries(
      Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? [...v] : v]),
    ) as T);
    return { results, meta: { changes: this.db.totalChanges() - before } };
  }

  async first<T = SqlRow>(): Promise<T | null> {
    return this.execute<T>().results[0] ?? null;
  }

  async all<T = SqlRow>(): Promise<SqlResult<T>> {
    return this.execute<T>();
  }

  async run<T = SqlRow>(): Promise<SqlResult<T>> {
    return this.execute<T>();
  }
}

export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLITE_FULL can roll back the transaction itself.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export class NodeSqlite implements SqlDatabase {
  readonly raw: DatabaseSync;
  private readonly changes: StatementSync;

  constructor(file: string) {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    if (file !== ":memory:") {
      try {
        closeSync(openSync(file, "wx", 0o600));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        chmodSync(file, 0o600);
      }
    }
    this.raw = new DatabaseSync(file);
    try {
      this.raw.exec("PRAGMA busy_timeout=5000");
      // Two starters upgrading a fresh file to WAL can both have read locks.
      // SQLite bypasses the busy handler on a lock upgrade to avoid deadlock.
      const deadline = Date.now() + 5000;
      for (;;) {
        try {
          this.raw.exec("PRAGMA journal_mode=WAL");
          break;
        } catch (error) {
          if ((error as { errcode?: number }).errcode !== 5 || Date.now() >= deadline) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
      }
      this.raw.exec("PRAGMA synchronous=FULL");
      this.changes = this.raw.prepare("SELECT total_changes() AS n");
    } catch (error) {
      this.raw.close();
      throw error;
    }
  }

  totalChanges(): number {
    return Number(this.changes.get()!.n);
  }

  prepare(sql: string): SqlStatement {
    return new Statement(this, sql);
  }

  async batch<T = SqlRow>(statements: SqlStatement[]): Promise<SqlResult<T>[]> {
    // No await between BEGIN and COMMIT: another request shares this connection.
    return transaction(this.raw, () => statements.map(stmt => {
      if (!(stmt instanceof Statement) || stmt.db !== this) throw new Error("Statement belongs to another database.");
      return stmt.execute<T>();
    }));
  }

  close(): void {
    this.raw.close();
  }
}
