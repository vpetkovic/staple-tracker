import { beforeEach, expect, it } from "vitest";
import { errorKind } from "../src/log.js";
import { db } from "./harness.js";

beforeEach(async () => {
  await db.prepare("DROP TABLE IF EXISTS sample").run();
  await db.prepare("CREATE TABLE sample (k TEXT PRIMARY KEY, v INTEGER) WITHOUT ROWID").run();
});

it("round trips D1 values in plain rows, with BLOBs as arrays", async () => {
  const bytes = new Uint8Array([0, 128, 255]);
  const row = await db.prepare("SELECT ? a, ? b, ? c, ? d, ? e, ? f, ? g, ? h")
    .bind([...bytes], bytes.buffer, bytes, null, true, false, 2 ** 35, 1.25).first();
  expect(row).toEqual({ a: [...bytes], b: [...bytes], c: [...bytes], d: null, e: 1, f: 0, g: 2 ** 35, h: 1.25 });
  expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
  expect(Array.isArray(row?.a)).toBe(true);
});

it("refuses undefined and incomplete binds", async () => {
  expect(() => db.prepare("SELECT ?").bind(undefined)).toThrow(/undefined/);
  for (const sql of ["SELECT ?, ?", "SELECT ?1, ?2"]) {
    await expect(db.prepare(sql).bind(1).all()).rejects.toThrow(/number of parameter bindings/i);
  }
});

it("keeps independent bindings and respects parameter order, reuse and literals", async () => {
  const statement = db.prepare("SELECT ?2 b, ?1 a, ?2 c, '?' d /* ?3 */");
  const one = statement.bind(1, "first");
  const two = statement.bind(2, "second");
  expect(await one.first()).toEqual({ a: 1, b: "first", c: "first", d: "?" });
  expect(await two.first()).toEqual({ a: 2, b: "second", c: "second", d: "?" });
});

it("answers null on an empty first", async () => {
  expect(await db.prepare("SELECT * FROM sample").first()).toBeNull();
});

it("returns rows from run, all and first on writes", async () => {
  const insert = db.prepare("INSERT INTO sample VALUES (?, 1) RETURNING k");
  expect(await insert.bind("a").run()).toMatchObject({ results: [{ k: "a" }], meta: { changes: 1 } });
  expect(await insert.bind("b").all()).toMatchObject({ results: [{ k: "b" }], meta: { changes: 1 } });
  expect(await insert.bind("c").first()).toEqual({ k: "c" });
});

it("reports changes per statement and preserves RETURNING in a batch", async () => {
  const cases: [string, number, unknown[]][] = [
    ["INSERT INTO sample VALUES ('a',1),('b',2)", 2, []],
    ["SELECT v FROM sample ORDER BY k", 0, [{ v: 1 }, { v: 2 }]],
    ["INSERT OR IGNORE INTO sample VALUES ('a',3)", 0, []],
    ["UPDATE sample SET v=5 WHERE k='z'", 0, []],
    ["UPDATE sample SET v=4 WHERE k='a' RETURNING v", 1, [{ v: 4 }]],
    ["INSERT INTO sample VALUES ('a',5) ON CONFLICT(k) DO UPDATE SET v=excluded.v", 1, []],
    ["INSERT INTO sample VALUES ('a',6) ON CONFLICT DO NOTHING", 0, []],
    ["DELETE FROM sample", 2, []],
    ["SELECT 1 WHERE 0", 0, []],
  ];
  const batch = await db.batch(cases.map(([sql]) => db.prepare(sql)));
  expect(batch).toHaveLength(cases.length);
  cases.forEach(([sql, changes, results], i) => {
    expect(batch[i], sql).toMatchObject({ meta: { changes }, results });
  });
});

it("rolls back the entire batch and preserves the constraint error", async () => {
  const insert = db.prepare("INSERT INTO sample VALUES (?, 1)");
  const failure = db.batch([insert.bind("a"), insert.bind("a"), insert.bind("b")]);
  await expect(failure).rejects.toThrow(/UNIQUE constraint failed: sample.k/);
  await expect(failure.catch(errorKind)).resolves.toBe("Error");
  expect((await db.prepare("SELECT * FROM sample").all()).results).toEqual([]);
});
