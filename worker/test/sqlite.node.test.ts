import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";
import { NodeSqlite } from "../src/adapters/node-sqlite.js";
import { errorKind } from "../src/log.js";
import { migrate } from "../src/migrations.js";

let dir: string;
let db: NodeSqlite;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sqlite-"));
  db = new NodeSqlite(join(dir, "sync.db"));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

it("uses a private WAL database with full durability and waits for another process", async () => {
  const file = join(dir, "sync.db");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(await db.prepare("PRAGMA journal_mode").first()).toEqual({ journal_mode: "wal" });
  expect(await db.prepare("PRAGMA synchronous").first()).toEqual({ synchronous: 2 });
  expect(await db.prepare("PRAGMA busy_timeout").first()).toEqual({ timeout: 5000 });
  const child = spawn(process.execPath, ["-e", `
    const db = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(process.argv[1]);
    db.exec("BEGIN IMMEDIATE");
    process.stdout.write("ready");
    setTimeout(() => db.close(), 250);
  `, file]);
  const exit = once(child, "exit");
  await once(child.stdout, "data");
  const start = Date.now();
  // Even a read in a batch must take the write lock up front.
  await db.batch([db.prepare("SELECT 1")]);
  expect(Date.now() - start).toBeGreaterThan(100);
  expect((await exit)[0]).toBe(0);
});

it("preserves SQLITE_FULL even when SQLite has already rolled back", async () => {
  db.raw.exec("CREATE TABLE t (v BLOB); PRAGMA max_page_count = 2");
  const failure = db.batch([db.prepare("INSERT INTO t VALUES (zeroblob(100000))")]);
  await expect(failure.catch(errorKind)).resolves.toBe("storage_full");
  expect(await db.prepare("SELECT * FROM t").first()).toBeNull();
});

it("continues a Wrangler export, rolls back a bad file, and refuses newer history", () => {
  db.raw.exec(`CREATE TABLE d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  ); INSERT INTO d1_migrations(name) VALUES ('0001.sql')`);
  writeFileSync(join(dir, "0001.sql"), "must not run");
  writeFileSync(join(dir, "0002.sql"), "CREATE TABLE data(v INTEGER)");
  writeFileSync(join(dir, "0003.sql"), "INSERT INTO data VALUES(1); bad sql");
  expect(() => migrate(db.raw, dir)).toThrow(/syntax/);
  expect(db.raw.prepare("SELECT * FROM data").all()).toEqual([]);
  expect(db.raw.prepare("SELECT id,name FROM d1_migrations ORDER BY id").all())
    .toEqual([{ id: 1, name: "0001.sql" }, { id: 2, name: "0002.sql" }]);
  writeFileSync(join(dir, "0003.sql"), "INSERT INTO data VALUES(1)");
  migrate(db.raw, dir);
  migrate(db.raw, dir);
  expect(db.raw.prepare("SELECT * FROM data").all()).toEqual([{ v: 1 }]);
  db.raw.exec("INSERT INTO d1_migrations(name) VALUES ('0004.sql')");
  expect(() => migrate(db.raw, dir)).toThrow(/newer/i);
});

it("serializes two starters applying the shipped migrations to a new file", async () => {
  const file = join(dir, "race.db");
  const start = () => promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { NodeSqlite } from "./src/adapters/node-sqlite.ts";
    import { migrate } from "./src/migrations.ts";
    const db = new NodeSqlite(process.argv[1]);
    migrate(db.raw, "migrations");
    db.close();
  `, file]);
  await Promise.all([start(), start()]);
  const other = new NodeSqlite(file);
  try {
    const history = other.raw.prepare("SELECT * FROM d1_migrations ORDER BY id").all();
    expect(history[0]).toMatchObject({ id: 1, name: "0001_repos_and_ops.sql", applied_at: expect.any(String) });
    expect(history.map(row => row.name)).toEqual(readdirSync("migrations").filter(f => f.endsWith(".sql")).sort());
    expect(other.raw.prepare("SELECT * FROM fleet_policy").all()).toEqual([]);
  } finally {
    other.close();
  }
});
