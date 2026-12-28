import { expect, it } from "vitest";
import { armRowCapture, CAPTURED_TABLES, ensureRowCapture, takeRowChanges } from "../src/core/cloud/row-diff.js";
import { bindJournal } from "../src/core/journal.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { openSqlite } from "../src/core/sqlite.js";
import { WorkspaceStore } from "../src/core/store.js";

it("captures every issue column, including nulls, on update and delete with a 127-argument SQLite limit", () => {
  // Newer Node can lower this limit per connection. Node 22 uses its SQLite build's limit.
  const options = { open: true, limits: { functionArg: 127 } };
  const db = openSqlite(":memory:", options);
  try {
    migrateWorkspace(db);
    writeStoredRepositoryId(db, "0e77fa01-1111-4222-8333-444455556666");
    bindJournal(db, "device-a");
    const store = new WorkspaceStore(db, "test", "TST");
    const { id } = store.createIssue({ title: "Original", labels: ["one", "two"] });
    const spec = CAPTURED_TABLES.find((table) => table.entity === "issue")!;
    const columns = Object.values(spec.fields).map((field) => field.column);
    const row = db.prepare(`SELECT ${columns.join(", ")} FROM issues WHERE id = ?`);
    const image = db.prepare("SELECT image FROM temp.staple_row_before WHERE tbl = 'issues' AND row_key = ?");
    const before = () => JSON.parse(image.get(id)!.image as string);

    armRowCapture(db, true, true);
    const original = row.get(id);
    db.prepare("UPDATE issues SET title = 'Changed', flow_round = 1 WHERE id = ?").run(id);
    expect(before()).toEqual(original);
    expect(takeRowChanges(db)).toMatchObject([{ entityId: id, fields: { title: "Changed", flowRound: 1 } }]);

    const changed = row.get(id);
    db.prepare("DELETE FROM issues WHERE id = ?").run(id);
    expect(before()).toEqual(changed);
    expect(takeRowChanges(db)).toEqual([]);
  } finally {
    db.close();
  }
});

it("keeps each JSON call within 127 arguments even on SQLite builds with a higher limit", () => {
  // Node 22 ignores limits.functionArg. Count the arguments SQLite actually passes
  // to each function, independently of the before-image test using real JSON above.
  const db = openSqlite(":memory:");
  try {
    migrateWorkspace(db);
    const store = new WorkspaceStore(db, "test", "TST");
    const { id } = store.createIssue({ title: "Original" });
    const arities: number[] = [];
    for (const name of ["json_object", "json_set"]) {
      db.function(name, { varargs: true }, (...args) => {
        arities.push(args.length);
        return "{}";
      });
    }
    ensureRowCapture(db);
    armRowCapture(db, true, true);
    for (const statement of ["UPDATE issues SET title = 'Changed'", "DELETE FROM issues"]) {
      db.prepare(`${statement} WHERE id = ?`).run(id);
      expect(arities.length).toBeGreaterThan(0);
      expect(Math.max(...arities)).toBeLessThanOrEqual(127);
      arities.length = 0;
    }
  } finally {
    db.close();
  }
});
