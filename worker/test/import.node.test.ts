import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { NodeSqlite } from "../src/adapters/node-sqlite.js";
import { acquireLock } from "../src/lock.js";
import { migrate } from "../src/migrations.js";

const root = mkdtempSync(join(tmpdir(), "d1-import-"));
const entry = join(root, "dist/server.mjs");
const dump = join(root, "export.sql");
const repo = randomUUID();
const content = "a file";
const sha = createHash("sha256").update(content).digest("hex");
const key = "repos/" + repo + "/blobs/" + sha;
const r2 = join(root, "r2");
let data: string;
let sql: string;

beforeAll(() => {
  execFileSync(process.execPath, ["scripts/build-server.mjs", join(root, "dist")]);
  const source = new NodeSqlite(":memory:");
  try {
    migrate(source.raw, "migrations");
    const definitions = source.raw.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name != 'sqlite_sequence' ORDER BY type DESC").all();
    const files = readdirSync("migrations").filter(f => f.endsWith(".sql")).sort();
    sql = [
      "PRAGMA defer_foreign_keys=TRUE;",
      "CREATE TABLE _cf_KV (k TEXT, v BLOB);",
      "INSERT INTO _cf_KV VALUES('k',X'ff');",
      'CREATE TABLE "_cf_METADATA" (id INTEGER);',
      ...definitions.map(row => row.sql + ";"),
      ...files.map((name, i) => 'INSERT INTO "d1_migrations" ("id","name","applied_at") VALUES(' + (i + 1) + ",'" + name + "','2026-01-01');"),
      "DELETE FROM sqlite_sequence;",
      "INSERT INTO sqlite_sequence VALUES('d1_migrations',47);",
      "INSERT INTO repos VALUES('" + repo + "',7,91,14,X'00ff',1,1,'workspace');",
      "INSERT INTO devices VALUES('" + repo + "','d',X'12ab',replace(replace('it''s; a\\nline\\r','\\r',char(13)),'\\n',char(10)),1,2,NULL,NULL);",
    ].join("\n");
  } finally {
    source.close();
  }
  mkdirSync(join(r2, "repos", repo, "blobs"), { recursive: true });
});
beforeEach(() => { data = join(root, randomUUID()); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

function command(source: string, extra: string[] = [], env: Record<string, string> = {}) {
  writeFileSync(dump, source);
  return spawnSync(process.execPath, [entry, "import", "--d1", dump, ...extra], {
    env: { DATA_DIR: data, ...env }, encoding: "utf8", timeout: 10_000,
  });
}

function attachment(metadata: object) {
  return sql + "\nINSERT INTO ops VALUES('" + repo + "',91,7,'op','d','attachment','file','create',NULL,'" +
    JSON.stringify(metadata) + "','a',1,10,'date',1);";
}

it("preserves counters, credentials, history and very long text without importing platform tables", () => {
  const label = "x".repeat(900_000) + ";\nline 'two'";
  const result = command(sql + "\nINSERT INTO devices VALUES('" + repo + "','long',X'0123','" +
    label.replaceAll("'", "''") + "',1,2,NULL,NULL);");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain(repo);
  expect(result.stdout).toMatch(/last_seq.*91/);
  const db = new NodeSqlite(join(data, "sync.db"));
  try {
    expect(db.raw.prepare("SELECT epoch,last_seq,last_fencing_token,hex(enroll_sha256) secret FROM repos").get())
      .toEqual({ epoch: 7, last_seq: 91, last_fencing_token: 14, secret: "00FF" });
    expect(db.raw.prepare("SELECT label,hex(token_sha256) token FROM devices WHERE device_id='d'").get())
      .toEqual({ label: "it's; a\nline\r", token: "12AB" });
    expect(db.raw.prepare("SELECT label FROM devices WHERE device_id='long'").get()?.label === label).toBe(true);
    expect(db.raw.prepare("SELECT name FROM sqlite_schema WHERE name GLOB '_cf_*'").all()).toEqual([]);
    expect(db.raw.prepare("SELECT seq FROM sqlite_sequence WHERE name='d1_migrations'").get()?.seq).toBe(47);
    expect(db.raw.prepare("SELECT applied_at FROM d1_migrations WHERE id=1").get()?.applied_at).toBe("2026-01-01");
  } finally {
    db.close();
  }
  expect(command(sql).stderr).toMatch(/new|empty/i);
});

it("refuses active or incomplete destinations", () => {
  const release = acquireLock(data);
  try { expect(command(sql).stderr).toContain("already"); } finally { release(); }
  mkdirSync(join(data, ".importing"));
  expect(() => acquireLock(data)).toThrow(/import/i);
});

it("rejects unexpected SQL without executing it or printing its contents", () => {
  const file = join(root, "private.db");
  for (const statement of [
    "ATTACH DATABASE '" + file + "' AS private;", "PRAGMA writable_schema=ON;",
    "CREATE TRIGGER private AFTER INSERT ON repos BEGIN DELETE FROM devices; END;",
    "INSERT INTO sqlite_sequence VALUES('private',(SELECT 1));", "DELETE FROM devices;",
    "INSERT INTO sqlite_sequence VALUES('unclosed",
  ]) {
    const result = command(sql + "\n" + statement);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/statement|incomplete/i);
    expect(result.stderr).not.toContain("private");
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(data, "sync.db"))).toBe(false);
  }
});

it("refuses newer or different history and schema drift, even with a valid integrity check", () => {
  for (const invalid of [sql.replace("0001_repos_and_ops.sql", "different.sql"),
    sql + "INSERT INTO d1_migrations(name) VALUES('future.sql');",
    sql.replace(/CREATE TABLE fleet_policy[\s\S]*?\) STRICT;/, ""), sql.replace("repo_id            TEXT", "repo_id            BLOB")]) {
    expect(invalid).not.toBe(sql);
    expect(command(invalid).stderr).toMatch(/migration|schema/i);
    expect(existsSync(join(data, "sync.db"))).toBe(false);
  }
});

it("detects inline bytes, reports missing keys and requires explicit consent to leave them missing", () => {
  expect(command(attachment({ bytes: "eA==", sha256: sha })).stderr).toContain("migrate:blobs");
  const source = attachment({ sha256: sha });
  const absent = command(source);
  expect(absent.status).toBe(1);
  expect(absent.stderr).toContain(key);
  expect(absent.stderr).toContain("--allow-missing-blobs");
  expect(existsSync(join(data, "sync.db"))).toBe(false);
  const allowed = command(source, ["--allow-missing-blobs"]);
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(allowed.stdout).toMatch(/missing.*1/i);
});

it("verifies every downloaded object before publishing and refuses corrupt bytes even with consent", () => {
  const source = attachment({ sha256: sha });
  writeFileSync(join(r2, key), "corrupt");
  expect(command(source, ["--r2", r2, "--allow-missing-blobs"]).stderr).toMatch(/SHA-256/);
  expect(existsSync(join(data, "sync.db"))).toBe(false);
  writeFileSync(join(r2, key), content);
  const result = command(source, ["--r2", r2]);
  expect(result.status, result.stderr).toBe(0);
  expect(existsSync(join(data, "blobs", key))).toBe(true);
});
