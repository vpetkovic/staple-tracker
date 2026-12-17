import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { runCli } from "./fixtures/contract-support.js";

const home = mkdtempSync(join(tmpdir(), "comment-window-"));
process.env.STAPLE_HOME = home;
const { store, dbPath } = initWorkspace({ global: true, slug: "window" });
afterAll(() => {
  store.db.close();
  rmSync(home, { recursive: true, force: true });
});

it.each([0, 20, 21, 25, 45])("shows the most recent of %i visible notes and pages back without overlap", (count) => {
  const { id, identifier } = store.createIssue({ title: `Discussion with ${count} notes` });
  const notes = Array.from({ length: count }, (_, i) => `note-${i + 1}`);
  for (const note of notes) store.addComment(id, note);
  const removed = store.addComment(id, "removed");
  store.db.prepare("UPDATE comments SET created_at = ? WHERE issue_id = ?").run(removed.createdAt, id);
  store.db.prepare("UPDATE comments SET deleted_at = ? WHERE id = ?").run(removed.createdAt, removed.id);
  const show = (...args: string[]) => runCli(["show", identifier, "--db", dbPath, ...args], { STAPLE_HOME: home });
  const latest = JSON.parse(show("--json").stdout);
  expect(latest.comments.map((c: { body: string }) => c.body)).toEqual(notes.slice(-20));
  if (count <= 20) {
    expect(latest.commentPage).toBeUndefined();
    return;
  }
  expect(latest.commentPage).toEqual({ total: count, before: count - 20 });
  expect(show().stdout).toContain(`rerun with --comments-before ${count - 20}`);
  const history = [...latest.comments];
  let before = latest.commentPage.before;
  while (before > 0) {
    const page = JSON.parse(show("--json", "--comments-before", String(before)).stdout);
    expect(page.commentPage.before).toBeLessThan(before);
    before = page.commentPage.before;
    history.unshift(...page.comments);
  }
  expect(history.map(c => c.body)).toEqual(notes);
  expect(show("--comments-before", "-1").status).not.toBe(0);
});

it("keeps the counted window intact when another note arrives during the read", () => {
  const { id } = store.createIssue({ title: "Busy discussion" });
  for (let i = 1; i <= 25; i++) store.addComment(id, String(i));
  const count = store.commentCount.bind(store);
  const spy = vi.spyOn(store, "commentCount").mockImplementationOnce(ref => {
    const total = count(ref);
    store.addComment(id, "26");
    return total;
  });
  const page = store.context(id);
  spy.mockRestore();
  expect(page.comments[0]?.body).toBe("6");
  expect(page.comments.at(-1)?.body).toBe("25");
  expect(page.commentPage).toEqual({ total: 25, before: 5 });
});
