import { expect, it } from "vitest";
import { eventCatalog, projectEvents, type EventLookup, type PluginEventRow } from "../src/core/plugins/events.js";

const lookup: EventLookup = {
  issue: id => id === "one" ? { kind: "task", identifier: "DEMO-7", title: "A task", status: "later" } : null,
  category: status => ({ shipped: "done", closed: "done", later: "ready", abandoned: "cancelled" } as const)[status],
};
function row(kind: string, payload = {}): PluginEventRow {
  return { kind, issue_id: "one", actor: "pat", created_at: "2026-01-01T12:00:00Z",
    payload: JSON.stringify(payload), dedup_key: "abc", origin_device: null };
}

it("projects status before completion using row categories, even for conflict decisions", () => {
  const input = row("status_changed", { from: "later", to: "shipped", resolvesConflict: "private-id" });
  const events = projectEvents({ ...input, origin_device: "desk" }, lookup);
  expect(events.map(e => e.name)).toEqual(["task.statusChanged", "task.completed"]);
  expect(events[1]).toEqual({ version: 1, name: "task.completed", key: "desk:abc:task.completed",
    issueId: "one", identifier: "DEMO-7", title: "A task", status: "shipped", category: "done",
    from: "later", fromCategory: "ready", actor: "pat", createdAt: input.created_at, resolvesConflict: true });
});
it.each([["closed", "shipped"], ["later", "abandoned"], ["shipped", "later"], [null, "closed"], ["deleted", "closed"]])(
  "does not infer completion from %s to %s", (from, to) => {
    expect(projectEvents(row("status_changed", { from, to }), lookup).map(e => e.name)).toEqual(["task.statusChanged"]);
  });
it("only publishes catalog fields, never previews, bodies or unrecognized rows", () => {
  const cases = [
    ["issue_created", { status: "closed", title: "Original" }, "task.created"],
    ["checkout", {}, "task.claimed"], ["release", {}, "task.released"],
    ["claim_released_stale", {}, "task.released"], ["blockers_resolved", {}, "task.blockersResolved"],
    ["comment_added", { commentId: "c" }, "comment.added"],
    ["doc_updated", { key: "guide", revision: 2 }, "document.updated"],
  ] as const;
  for (const [kind, data, name] of cases) {
    const input = row(kind, { ...data, body: "hidden", preview: "hidden", changeSummary: "hidden" });
    const events = projectEvents(input, lookup);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ name, key: "local:abc:" + name, resolvesConflict: false });
    expect(JSON.stringify(events)).not.toContain("hidden");
    expect(eventCatalog[name].schema.parse(events[0])).toEqual(events[0]);
    expect(eventCatalog[name].project(input, lookup)).toEqual(events[0]);
    if (kind === "issue_created") expect(events[0]).toMatchObject({ title: "Original", status: "closed" });
  }
  for (const input of [row("new_kind"), row("constructor"), row("comment_added"), row("doc_updated"),
    { ...row("checkout"), dedup_key: null }, { ...row("checkout"), issue_id: "missing" },
    { ...row("checkout"), payload: "{" }]) expect(projectEvents(input, lookup)).toEqual([]);
  expect(projectEvents(row("checkout"), { ...lookup, issue: () => ({ ...lookup.issue("one")!, kind: "idea" }) })).toEqual([]);
});

it("keeps creation and completion events when a title exceeds the text limit", () => {
  const prefix = "a".repeat(4095);
  const created = row("issue_created", { status: "later", title: prefix + "🚀!" });
  expect(projectEvents(created, lookup)).toMatchObject([{ name: "task.created", title: prefix }]);
  const finished = row("status_changed", { from: "later", to: "closed" });
  expect(projectEvents(finished, { ...lookup, issue: () => ({ ...lookup.issue("one")!, title: prefix + "bc" }) }))
    .toMatchObject([{ name: "task.statusChanged", title: prefix + "b" }, { name: "task.completed", title: prefix + "b" }]);
});
