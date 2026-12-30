/**
 * A resumable selection for each conversation (`src/core/thread-selections.ts`, hub migration 009).
 * Real workspaces in a scratch staple home; the selections live in that home's hub.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportRegistry } from "../src/core/cloud/hub-registry.js";
import { Hub } from "../src/core/hub.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import type { WorkspaceStore } from "../src/core/store.js";
import {
  THREAD_PAGE_MAX,
  ThreadSelections,
  resolveReferences,
  threadScope,
  type ThreadItemRef,
  type ThreadScope,
} from "../src/core/thread-selections.js";
import { initWorkspace } from "../src/core/workspace.js";
import { bundleEntryNodeArgs, hasPrebuiltBundle } from "./fixtures/test-bundles.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

let home: string;
let root: string;
const previousHome = process.env.STAPLE_HOME;
const opened: Array<{ close(): void }> = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-threads-home-"));
  root = mkdtempSync(join(tmpdir(), "staple-threads-root-"));
  process.env.STAPLE_HOME = home;
});
afterEach(() => {
  for (const handle of opened.splice(0)) {
    try {
      handle.close();
    } catch {
      // closed by the test
    }
  }
  rmSync(home, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
});

function workspace(slug: string): WorkspaceStore {
  const dir = join(root, slug);
  mkdirSync(dir, { recursive: true });
  const { store } = initWorkspace({ dir, slug });
  opened.push({ close: () => store.db.close() });
  return store;
}

const scope = (workspace: string, localUser = "ada", host = "host-1"): ThreadScope => threadScope(workspace, { localUser, host });

function selections(s: ThreadScope): ThreadSelections {
  const handle = ThreadSelections.openAt(home, s);
  opened.push(handle);
  return handle;
}

const issue = (id: string): ThreadItemRef => ({ kind: "issue", id });
const ids = (sel: ThreadSelections, key: string): string[] => sel.items(key, { limit: THREAD_PAGE_MAX }).items.map((item) => item.id);

/** Everything a selection must never touch in the workspace, read in one place. */
function workspaceFacts(store: WorkspaceStore): unknown {
  const all = (sql: string) => store.db.prepare(sql).all();
  return {
    issues: all("SELECT id, identifier, status, checkout_agent, gate_state, gate_owner, updated_at FROM issues ORDER BY id"),
    queue: all("SELECT * FROM queue_entries ORDER BY rank"),
    events: all("SELECT COUNT(*) AS n FROM events"),
    outbox: all("SELECT COUNT(*) AS n FROM sync_outbox"),
  };
}

describe("two conversations on one host", () => {
  it("track the same ticket independently", () => {
    const store = workspace("app");
    const ticket = store.createIssue({ title: "Shared ticket" });
    const other = store.createIssue({ title: "Only in the first thread" });
    const sel = selections(scope(store.slug));
    const first = sel.bind("conversation-one").collection;
    const second = sel.bind("conversation-two").collection;
    expect(first.key).not.toBe(second.key);

    expect(sel.add(first.key, issue(ticket.id), "claimed").added).toBe(true);
    expect(sel.add(second.key, issue(ticket.id), "followed").added).toBe(true);
    sel.add(first.key, issue(other.id), "created");
    sel.markRead(first.key, issue(ticket.id), "event:12");

    expect(ids(sel, first.key)).toEqual([ticket.id, other.id]);
    expect(ids(sel, second.key)).toEqual([ticket.id]);
    // Each holds its own source and read position on the shared ticket.
    expect(sel.items(first.key).items[0]).toMatchObject({ source: "claimed", readPosition: "event:12" });
    expect(sel.items(second.key).items[0]).toMatchObject({ source: "followed", readPosition: null, readAt: null });

    sel.remove(second.key, issue(ticket.id));
    expect(ids(sel, first.key)).toEqual([ticket.id, other.id]);
    expect(ids(sel, second.key)).toEqual([]);
  });

  it("resolve a binding to the same selection on every call, and keep the raw identity out of the hub", () => {
    const store = workspace("app");
    const sel = selections(scope(store.slug));
    const made = sel.bind("host-thread-7f3a");
    const again = sel.bind("  host-thread-7f3a ");
    expect(made.created).toBe(true);
    expect(again).toEqual({ collection: made.collection, created: false });
    expect(sel.findByBinding("host-thread-7f3a")?.key).toBe(made.collection.key);
    expect(sel.findByBinding("host-thread-other")).toBeNull();
    const dump = JSON.stringify(sel.db.prepare("SELECT * FROM thread_collections").all());
    expect(dump).not.toContain("host-thread-7f3a");
    expect(made.collection.key).toMatch(/^thr_[A-Za-z0-9_-]{32}$/);
  });
});

describe("restarting the server", () => {
  it("restores each selection from the hub, in order, with its read positions", () => {
    const store = workspace("app");
    const a = store.createIssue({ title: "A" });
    const b = store.createIssue({ title: "B" });
    const first = selections(scope(store.slug));
    const bound = first.bind("conversation-one").collection;
    const explicit = first.create([issue(b.id), issue(a.id)]);
    first.add(bound.key, issue(a.id), "created");
    first.markRead(bound.key, issue(a.id), "event:3");
    first.close();

    const restarted = selections(scope(store.slug));
    expect(restarted.bind("conversation-one")).toMatchObject({ collection: { key: bound.key }, created: false });
    expect(restarted.items(bound.key).items).toMatchObject([{ id: a.id, source: "created", readPosition: "event:3" }]);
    expect(ids(restarted, explicit.key)).toEqual([b.id, a.id]);
    expect(restarted.get(explicit.key)).toMatchObject({ key: explicit.key, bound: false });
  });

  it("restores them in a separate process, the way a restarted server reads them", async () => {
    const store = workspace("app");
    const a = store.createIssue({ title: "A" });
    const sel = selections(scope(store.slug));
    const { collection } = sel.bind("conversation-one");
    sel.add(collection.key, issue(a.id), "claimed");
    sel.close();
    const out = await child(["read", home, store.slug, "ada", "host-1", "conversation-one"]);
    expect(JSON.parse(out)).toEqual({ key: collection.key, items: [a.id] });
  }, 30_000);
});

describe("removing or clearing a selection", () => {
  it("leaves tickets, gates, queue order and other threads untouched", () => {
    const store = workspace("app");
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    const child1 = store.createIssue({ title: "Child", parent: epic.id });
    const ready = store.createIssue({ title: "Ready" });
    const later = store.createIssue({ title: "Later" });
    store.gateIssue(epic.identifier, { owner: "reviewer" }, "pat");
    store.queue().enqueue(later.identifier, {}, "pat");
    store.queue().enqueue(ready.identifier, {}, "pat");
    store.checkoutIssue(ready.id, "agent-a");
    const before = workspaceFacts(store);

    const sel = selections(scope(store.slug));
    const mine = sel.bind("conversation-one").collection;
    const theirs = sel.bind("conversation-two").collection;
    for (const record of [epic, child1, ready, later]) {
      sel.add(mine.key, issue(record.id), "followed");
      sel.add(theirs.key, issue(record.id), "followed");
    }
    expect(sel.remove(mine.key, issue(epic.id))).toEqual({ removed: true });
    expect(sel.remove(mine.key, issue(epic.id))).toEqual({ removed: false });
    expect(sel.clear(mine.key)).toEqual({ removed: 3 });
    expect(sel.clear(mine.key)).toEqual({ removed: 0 });
    // A cleared selection keeps its key and binding.
    expect(sel.bind("conversation-one").collection.key).toBe(mine.key);
    expect(sel.drop(mine.key)).toEqual({ removedItems: 0 });
    expect(sel.get(mine.key)).toBeNull();
    expect(() => sel.drop(mine.key)).toThrow(/No conversation selection matches/);

    expect(workspaceFacts(store)).toEqual(before);
    expect(store.gate(epic.identifier)).toMatchObject({ state: "pending", owner: "reviewer" });
    expect(ids(sel, theirs.key)).toEqual([epic.id, child1.id, ready.id, later.id]);
  });

  it("drops an item's rows with its selection, and nothing of another's", () => {
    const store = workspace("app");
    const a = store.createIssue({ title: "A" });
    const sel = selections(scope(store.slug));
    const one = sel.create([issue(a.id)]);
    const two = sel.create([issue(a.id)]);
    sel.drop(one.key);
    const rows = sel.db.prepare("SELECT collection_key FROM thread_items").all() as Array<{ collection_key: string }>;
    expect(rows.map((row) => row.collection_key)).toEqual([two.key]);
  });
});

describe("a key outside its scope", () => {
  function setup() {
    const store = workspace("app");
    const a = store.createIssue({ title: "A" });
    const owner = selections(scope("app"));
    const { collection } = owner.bind("conversation-one");
    owner.add(collection.key, issue(a.id), "claimed");
    return { store, a, owner, key: collection.key };
  }

  it.each([
    ["another workspace", scope("other")],
    ["another local user", scope("app", "bob")],
    ["another host", scope("app", "ada", "host-2")],
  ])("resolves nothing from %s, with the same answer as an unknown key", (_label, foreign) => {
    const { a, owner, key } = setup();
    const stranger = selections(foreign);
    expect(stranger.get(key)).toBeNull();
    const unknownKey = `thr_${"A".repeat(32)}`;
    const refusal = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return (error as { code: string; message: string });
      }
      throw new Error("expected a refusal");
    };
    const foreignRefusal = refusal(() => stranger.items(key));
    expect(foreignRefusal).toMatchObject({ code: "not_found" });
    expect(refusal(() => stranger.items(unknownKey))).toMatchObject({ code: foreignRefusal.code, message: foreignRefusal.message });
    for (const write of [
      () => stranger.add(key, issue("x"), "followed"),
      () => stranger.remove(key, issue(a.id)),
      () => stranger.clear(key),
      () => stranger.drop(key),
      () => stranger.markRead(key, issue(a.id), "event:9"),
    ]) {
      expect(refusal(write)).toMatchObject({ code: "not_found", message: foreignRefusal.message });
    }
    // The same binding in another scope is a different, empty selection.
    const theirs = stranger.bind("conversation-one");
    expect(theirs.created).toBe(true);
    expect(theirs.collection.key).not.toBe(key);
    expect(stranger.items(theirs.collection.key).total).toBe(0);
    // And the owner's is intact.
    expect(owner.items(key).items).toMatchObject([{ id: a.id, readPosition: null }]);
  });

  it("is not inherited by a new workspace that takes an unregistered workspace's slug", () => {
    const { owner, key } = setup();
    const hub = Hub.openAt(home);
    try {
      hub.unregister("app");
    } finally {
      hub.close();
    }
    expect(owner.get(key)).toBeNull();
    expect(owner.findByBinding("conversation-one")).toBeNull();
    expect(owner.db.prepare("SELECT COUNT(*) AS n FROM thread_items").get()).toEqual({ n: 0 });
    // A selection left by a holder the hub no longer lists goes when the slug is registered anew.
    const stale = owner.bind("conversation-two").collection.key;
    const dir = join(root, "elsewhere");
    mkdirSync(dir, { recursive: true });
    const reused = initWorkspace({ dir, slug: "app" }).store;
    opened.push({ close: () => reused.db.close() });
    expect(reused.slug).toBe("app");
    const fresh = selections(scope(reused.slug));
    expect(fresh.get(stale)).toBeNull();
    expect(fresh.findByBinding("conversation-two")).toBeNull();
  });

  it("resolves nothing for a guessed or malformed key", () => {
    const { owner, key } = setup();
    for (const guess of ["", "thr_", "app", key.slice(0, -1), `${key}x`, key.toUpperCase(), "'; DROP TABLE thread_items; --"]) {
      expect(owner.get(guess)).toBeNull();
    }
    expect(owner.get(key)).not.toBeNull();
  });

  it("mints keys that are random, not derived from the binding, workspace or user", () => {
    const store = workspace("app");
    const a = selections(scope(store.slug));
    const keys = new Set([a.create().key, a.create().key, a.bind("same").collection.key]);
    a.drop(a.bind("same").collection.key);
    keys.add(a.bind("same").collection.key);
    expect(keys.size).toBe(4);
  });
});

describe("items", () => {
  it("adds once: a retry or duplicate adds nothing and reports it", () => {
    const store = workspace("app");
    const a = store.createIssue({ title: "A" });
    const sel = selections(scope(store.slug));
    const key = sel.create().key;
    expect(sel.add(key, issue(a.id), "created")).toMatchObject({ added: true, item: { seq: 1, source: "created" } });
    expect(sel.add(key, issue(a.id), "followed")).toMatchObject({ added: false, item: { seq: 1, source: "created" } });
    expect(sel.items(key).total).toBe(1);
  });

  it("pages in insertion order with a continuation and a total", () => {
    const store = workspace("app");
    const sel = selections(scope(store.slug));
    const key = sel.create(Array.from({ length: 7 }, (_, n) => issue(`id-${n}`))).key;
    const first = sel.items(key, { limit: 3 });
    expect(first).toMatchObject({ total: 7, next: 3 });
    expect(first.items.map((item) => item.id)).toEqual(["id-0", "id-1", "id-2"]);
    const second = sel.items(key, { limit: 3, after: first.next });
    expect(second.items.map((item) => item.id)).toEqual(["id-3", "id-4", "id-5"]);
    const last = sel.items(key, { limit: 3, after: second.next });
    expect(last).toMatchObject({ next: null, items: [{ id: "id-6" }] });
    expect(sel.items(key, { limit: 10_000 }).items).toHaveLength(7);
  });

  it("never hands out an item's number again, so a continuation stays valid after a remove or clear", () => {
    const store = workspace("app");
    const sel = selections(scope(store.slug));
    const key = sel.create([issue("a"), issue("b"), issue("c")]).key;
    const cursor = sel.items(key, { limit: 3 }).items.at(-1)!.seq;
    sel.remove(key, issue("c"));
    sel.add(key, issue("d"), "followed");
    expect(sel.items(key, { after: cursor }).items.map((item) => item.id)).toEqual(["d"]);
    sel.clear(key);
    sel.add(key, issue("e"), "followed");
    expect(sel.items(key, { after: cursor }).items).toMatchObject([{ id: "e", seq: 5 }]);
  });

  it("refuses a page limit or continuation that is not one", () => {
    const store = workspace("app");
    const sel = selections(scope(store.slug));
    const key = sel.create([issue("a")]).key;
    expect(() => sel.items(key, { limit: Number.NaN })).toThrow(/page limit/);
    expect(() => sel.items(key, { after: Number.NaN })).toThrow(/continuation/);
    expect(() => sel.items(key, { after: "x" as never })).toThrow(/continuation/);
    expect(() => sel.items(key, { after: -1 })).toThrow(/continuation/);
  });

  it("stamps a selection's update time on a change and leaves it on a no-op", () => {
    const store = workspace("app");
    let clock = 0;
    const sel = ThreadSelections.openAt(home, scope(store.slug), () => `2026-12-01T00:00:0${clock}.000Z`);
    opened.push(sel);
    const key = sel.create().key;
    clock = 1;
    sel.add(key, issue("a"), "followed");
    expect(sel.require(key).updatedAt).toBe("2026-12-01T00:00:01.000Z");
    clock = 2;
    sel.add(key, issue("a"), "followed");
    sel.remove(key, issue("zzz"));
    expect(sel.require(key).updatedAt).toBe("2026-12-01T00:00:01.000Z");
    clock = 3;
    sel.remove(key, issue("a"));
    expect(sel.require(key)).toMatchObject({ createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:03.000Z" });
  });

  it("keeps a renumbered issue, and a missing record does not break the list", () => {
    const store = workspace("app");
    const kept = store.createIssue({ title: "Renumbered" });
    const gone = store.createIssue({ title: "Deleted" });
    const last = store.createIssue({ title: "Still here" });
    const sel = selections(scope(store.slug));
    const key = sel.create([issue(kept.id), issue(gone.id), issue(last.id)]).key;
    moveIdentifier(store.db, kept.id, "APP-90");
    store.db.prepare("DELETE FROM issues WHERE id = ?").run(gone.id);

    const items = sel.items(key).items;
    expect(items.map((item) => item.id)).toEqual([kept.id, gone.id, last.id]);
    const found = store.issuesById(items.map((item) => item.id));
    expect(found.get(kept.id)?.identifier).toBe("APP-90");
    expect(found.has(gone.id)).toBe(false);
    expect(found.get(last.id)?.title).toBe("Still here");
    // The old number still resolves to the same item, so explicit references agree.
    expect(resolveReferences(store, [kept.identifier]).items).toEqual([issue(kept.id)]);
    // The missing one can still be removed.
    expect(sel.remove(key, issue(gone.id))).toEqual({ removed: true });
  });

  it("records a read position only on a held item, and says when it did not change", () => {
    const store = workspace("app");
    const sel = selections(scope(store.slug));
    const key = sel.create([issue("a")]).key;
    expect(sel.markRead(key, issue("a"), "event:1").changed).toBe(true);
    expect(sel.markRead(key, issue("a"), "event:1").changed).toBe(false);
    expect(() => sel.markRead(key, issue("b"), "event:1")).toThrow(/not in this conversation's selection/);
    expect(() => sel.markRead(key, issue("a"), " ")).toThrow(/cannot be empty/);
  });

  it("refuses an unknown kind or source", () => {
    const store = workspace("app");
    const sel = selections(scope(store.slug));
    const key = sel.create().key;
    expect(() => sel.add(key, { kind: "comment" as never, id: "x" }, "followed")).toThrow(/Unknown item kind/);
    expect(() => sel.add(key, issue("x"), "mentioned" as never)).toThrow(/Unknown item source/);
    expect(() => sel.create([issue("x")], "mentioned" as never)).toThrow(/Unknown item source/);
    expect(() => sel.add(key, issue("x".repeat(257)), "followed")).toThrow(/at most 256/);
    expect(() => sel.markRead(key, issue("x"), "p".repeat(257))).toThrow(/at most 256/);
    expect(() => sel.bind("   ")).toThrow(/cannot be empty/);
    expect(sel.items(key).total).toBe(0);
    // The schema holds the same line for a writer that skips this module.
    expect(() =>
      sel.db.prepare("INSERT INTO thread_items (collection_key, item_kind, item_id, seq, source, added_at) VALUES (?, 'issue', 'x', 9, 'mentioned', 'now')").run(key),
    ).toThrow(/CHECK constraint/);
  });

  it("stores an id trimmed, so a padded duplicate adds nothing", () => {
    const store = workspace("app");
    const sel = selections(scope(store.slug));
    const key = sel.create().key;
    expect(sel.add(key, issue("abc"), "followed").added).toBe(true);
    expect(sel.add(key, issue("  abc "), "followed")).toMatchObject({ added: false, item: { id: "abc" } });
    expect(sel.remove(key, issue(" abc"))).toEqual({ removed: true });
  });
});

describe("concurrent servers", () => {
  it("agree on one selection per binding and add each item once", async () => {
    const store = workspace("app");
    const a = store.createIssue({ title: "A" });
    const b = store.createIssue({ title: "B" });
    // The hub exists and is migrated before the race, as it is under a running server.
    selections(scope(store.slug)).close();
    // Each process opens the hub first, then all of them bind and add at the same moment.
    const startAt = String(Date.now() + (hasPrebuiltBundle("STAPLE_TEST_THREAD_SELECTIONS_CHILD") ? 500 : 2_500));
    const runs = await Promise.all(
      Array.from({ length: 6 }, (_, n) => child(["add", home, store.slug, "ada", "host-1", "conversation-one", a.id, n % 2 === 0 ? b.id : a.id], { STAPLE_THREADS_START_AT: startAt })),
    );
    const keys = new Set(runs.map((out) => (JSON.parse(out) as { key: string }).key));
    expect(keys.size).toBe(1);
    const sel = selections(scope(store.slug));
    const [key] = [...keys];
    expect(new Set(ids(sel, key!))).toEqual(new Set([a.id, b.id]));
    expect(sel.items(key!).total).toBe(2);
    expect(sel.db.prepare("SELECT COUNT(*) AS n FROM thread_collections").get()).toEqual({ n: 1 });
  }, 60_000);
});

describe("explicit references", () => {
  it("resolve identifiers, ids, idea numbers and linked pull request URLs, listing what names nothing", () => {
    const store = workspace("app");
    const ticket = store.createIssue({ title: "Ticket" });
    const milestone = store.milestones().create({ title: "October" }, "vp");
    if (milestone.preview) throw new Error("unreachable");
    const url = "https://github.com/team/repo/pull/12";
    store.externalLinks().link(
      ticket.id,
      { ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: "12", kind: "pull_request" }, key: "team/repo#12", url },
      "ada",
    );
    const resource = store.db.prepare("SELECT id FROM external_resources WHERE url = ?").get(url) as { id: string };
    const result = resolveReferences(store, [ticket.identifier, ticket.id, milestone.milestone.identifier, url, "APP-999", "https://example.com/nope", " "]);
    expect(result.items).toEqual([issue(ticket.id), issue(milestone.milestone.id), { kind: "pull_request", id: resource.id }]);
    expect(result.missing).toEqual(["APP-999", "https://example.com/nope"]);
    // Once no record links it, the URL names nothing here.
    store.externalLinks().unlink(ticket.id, resource.id, "ada");
    expect(resolveReferences(store, [url])).toEqual({ items: [], missing: [url] });
  });

  it("are bounded", () => {
    const store = workspace("app");
    expect(() => resolveReferences(store, Array.from({ length: 201 }, (_, n) => `APP-${n}`))).toThrow(/At most 200/);
  });

  it("make a one-off list that has no read history until it is saved", () => {
    const store = workspace("app");
    const a = store.createIssue({ title: "A" });
    const sel = selections(scope(store.slug));
    const before = sel.db.prepare("SELECT COUNT(*) AS n FROM thread_collections").get();
    const { items } = resolveReferences(store, [a.identifier]);
    expect(sel.db.prepare("SELECT COUNT(*) AS n FROM thread_collections").get()).toEqual(before);
    const saved = sel.create(items);
    expect(sel.items(saved.key).items).toMatchObject([{ id: a.id, source: "listed", readPosition: null }]);
  });
});

describe("machine-local state", () => {
  it("never reaches the workspace database or the registry export", () => {
    const store = workspace("app");
    const a = store.createIssue({ title: "A" });
    const before = workspaceFacts(store);
    const sel = selections(scope(store.slug));
    const { collection } = sel.bind("conversation-one");
    sel.add(collection.key, issue(a.id), "claimed");
    sel.markRead(collection.key, issue(a.id), "event:1");
    expect(workspaceFacts(store)).toEqual(before);
    const workspaceTables = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
    expect(workspaceTables.filter((name) => name.startsWith("thread_"))).toEqual([]);

    const hub = Hub.openAt(home);
    try {
      const payload = JSON.stringify(exportRegistry(hub));
      expect(payload).not.toContain(collection.key);
      expect(payload).not.toContain(a.id);
      expect(payload).not.toMatch(/thread/i);
    } finally {
      hub.close();
    }
  });

  it("does not travel in a sync round trip", async () => {
    const REPO = "5eed0000-0000-4000-8000-0000000a7e14";
    const fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
    try {
      const a = fleet.machine("a");
      const b = fleet.machine("b");
      a.use();
      const ticket = a.store.createIssue({ title: "Followed here" });
      const sel = ThreadSelections.openAt(a.home, threadScope(a.store.slug, { localUser: "ada", host: "host-a" }));
      const { collection } = sel.bind("conversation-one");
      sel.add(collection.key, issue(ticket.id), "created");
      sel.close();
      await a.sync();
      b.use();
      await b.sync();
      expect(b.store.getIssue(ticket.id).title).toBe("Followed here");
      const pushed = JSON.stringify(fleet.server.ops);
      expect(pushed).toContain(ticket.id);
      expect(pushed).not.toContain(collection.key);
      expect(pushed).not.toMatch(/thread_|conversation-one/);
      expect(pushed).not.toContain(createHash("sha256").update("staple-thread-binding\0conversation-one").digest("hex"));
      const hubOf = (machineHome: string) => {
        const db = new DatabaseSync(join(machineHome, "hub.db"), { readOnly: true });
        try {
          return db.prepare("SELECT COUNT(*) AS n FROM thread_collections").get() as { n: number };
        } finally {
          db.close();
        }
      };
      expect(hubOf(a.home)).toEqual({ n: 1 });
      expect(hubOf(b.home)).toEqual({ n: 0 });
    } finally {
      fleet.close();
    }
  }, 60_000);
});

const CHILD = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "thread-selections-child.ts");

function child(args: string[], env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, bundleEntryNodeArgs("STAPLE_TEST_THREAD_SELECTIONS_CHILD", CHILD, args), { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env, STAPLE_HOME: home } });
    let out = "";
    let err = "";
    proc.stdout.on("data", (chunk) => (out += String(chunk)));
    proc.stderr.on("data", (chunk) => (err += String(chunk)));
    proc.on("error", reject);
    proc.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`child exited ${code}: ${err}`))));
  });
}
