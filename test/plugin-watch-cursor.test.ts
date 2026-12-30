import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindJournal } from "../src/core/journal.js";
import { cursorAt, cursorFile, mismatch, nextDelivery } from "../src/core/plugins/cursor.js";
import { workspaceKey } from "../src/core/plugins/workspace-key.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";

let store: WorkspaceStore;
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "watch-"));
  vi.stubEnv("STAPLE_HOME", home);
  store = initWorkspace({ global: true, slug: "orchard" }).store;
  bindJournal(store.db, null);
  store.createIssue({ title: "Pre-existing" });
});
afterEach(() => {
  store.db.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});
const file = () => cursorFile(workspaceKey(store), "demo.events", "notify");

it("starts at head, persists only the acknowledged projection and resumes inside a status row", () => {
  const cursor = cursorAt(store);
  file().save(cursor);
  const issue = store.createIssue({ title: "Finish" });
  store.updateIssue(issue.id, { status: "done" });
  const sub = ["task.statusChanged", "task.completed"] as const;
  const first = nextDelivery(store, cursor, sub);
  expect(first.event?.name).toBe("task.statusChanged");
  expect(file().read()).toEqual(cursor);
  file().save(first.next);
  const second = nextDelivery(store, file().read()!, sub);
  expect(second.event?.name).toBe("task.completed");
  expect(second.next.seq).toBe(first.next.seq);
  expect(nextDelivery(store, second.next, sub).event).toBeUndefined();
});

it("accepts a pruned row but stops on changed keys, a restored sequence or a newly connected device", () => {
  const cursor = cursorAt(store);
  expect(cursor.dedupKey).toBeTruthy();
  expect(mismatch(store, { ...cursor, dedupKey: "different" })).toMatch(/key/);
  store.db.prepare("DELETE FROM events WHERE seq = ?").run(cursor.seq);
  expect(mismatch(store, cursor)).toBeUndefined();
  store.db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'events'").run(cursor.seq - 1);
  expect(mismatch(store, cursor)).toMatch(/sequence/);
  bindJournal(store.db, "new-device");
  expect(mismatch(store, cursor)).toMatch(/device/);
});

it("bounds a scan, retains backoff across restarts and refuses unreadable state", () => {
  const cursor = cursorAt(store);
  for (let i = 0; i < 80; ++i) store.createIssue({ title: "Row " + i });
  const page = nextDelivery(store, cursor, ["comment.added"]);
  expect(page.more).toBe(true);
  expect(page.next.seq).toBeLessThan(cursorAt(store).seq);
  const failed = { ...cursor, failures: 5, paused: true, nextAttempt: 0 };
  file().save(failed);
  expect(file().read()).toEqual(failed);
  writeFileSync(file().path, "{broken");
  expect(() => file().read()).toThrow(/cursor/i);
  expect(() => cursorFile(workspaceKey(store), "demo.events", "../bad")).toThrow();
});
