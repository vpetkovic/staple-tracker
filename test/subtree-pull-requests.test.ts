/**
 * A parent's subtree set of pull requests (core/subtree-pull-requests.ts): its own and every
 * descendant's, each listed once with the tickets it is recorded on, own first, read in two
 * queries however deep and wide the subtree is.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import { checksPhrase, subtreePullRequests, subtreePullRequestsFor } from "../src/core/subtree-pull-requests.js";
import { initWorkspace } from "../src/core/workspace.js";

const dirs: string[] = [];
const previous = process.env.STAPLE_HOME;
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
  if (previous === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previous;
});

function pr(id: number, state = "open"): ExternalItem {
  return {
    ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: String(id), kind: "pull_request" },
    key: `team/repo#${id}`, url: `https://github.com/team/repo/pull/${id}`, title: `PR ${id}`, body: null,
    status: { id: state, name: state }, fetchedAt: "2026-11-25T12:00:00.000Z",
  };
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), "staple-subtree-prs-"));
  dirs.push(home);
  process.env.STAPLE_HOME = home;
  const { store } = initWorkspace({ global: true, slug: "subtree-prs" });
  // Each ticket is made a second after the last, so "children by creation" is a real order and
  // not the tie two tickets made in one millisecond leave to their numbers.
  vi.useFakeTimers({ toFake: ["Date"] });
  let clock = Date.parse("2026-11-27T00:00:00.000Z");
  const createIssue = store.createIssue.bind(store);
  store.createIssue = (input, internal) => {
    vi.setSystemTime((clock += 1000));
    return createIssue(input, internal);
  };
  const links = store.externalLinks();
  const link = (ref: string, id: number, state?: string) => links.link(ref, pr(id, state), "ada");
  return { store, link };
}

const keysOf = (set: ReturnType<typeof subtreePullRequests>) => (set ?? []).map((p) => [p.key, p.own, p.tickets.map((t) => t.identifier)]);

describe("a parent's subtree pull requests", () => {
  it("lists the parent's own first, then every descendant's in tree order, each naming its ticket", () => {
    const { store, link } = setup();
    const epic = store.createIssue({ title: "Epic" });
    const a = store.createIssue({ title: "A", parent: epic.id });
    const b = store.createIssue({ title: "B", parent: epic.id });
    const a1 = store.createIssue({ title: "A1", parent: a.id });
    link(b.identifier, 30);
    link(a1.identifier, 20, "merged");
    link(epic.identifier, 10);
    link(a.identifier, 11, "draft");

    expect(keysOf(subtreePullRequests(store, epic.id))).toEqual([
      ["team/repo#10", true, [epic.identifier]],
      ["team/repo#11", false, [a.identifier]],
      ["team/repo#20", false, [a1.identifier]],
      ["team/repo#30", false, [b.identifier]],
    ]);
    // Each entry keeps the link's own facts, and names the ticket by id and title too.
    const nested = subtreePullRequests(store, epic.id)!.find((p) => p.key === "team/repo#20")!;
    expect(nested).toMatchObject({ number: 20, state: "merged", url: "https://github.com/team/repo/pull/20", tickets: [{ id: a1.id, identifier: a1.identifier, title: "A1", childId: a.id }] });
    // Each ticket names the parent's direct child it sits under: its own id for a child, null for the parent.
    const under = (key: string) => subtreePullRequests(store, epic.id)!.find((p) => p.key === key)!.tickets.map((t) => t.childId);
    expect([under("team/repo#10"), under("team/repo#11"), under("team/repo#30")]).toEqual([[null], [a.id], [b.id]]);
    // Asked from the middle parent, the same grandchild sits under that parent's own child.
    expect(subtreePullRequests(store, a.id)!.find((p) => p.key === "team/repo#20")!.tickets[0]!.childId).toBe(a1.id);
    // A middle parent has its own subtree set; a leaf has none.
    expect(keysOf(subtreePullRequests(store, a.id))).toEqual([["team/repo#11", true, [a.identifier]], ["team/repo#20", false, [a1.identifier]]]);
    expect(subtreePullRequests(store, b.id)).toBeNull();
    store.db.close();
  });

  it("lists a pull request linked on two tickets once, naming both, own first", () => {
    const { store, link } = setup();
    const epic = store.createIssue({ title: "Epic" });
    const a = store.createIssue({ title: "A", parent: epic.id });
    const b = store.createIssue({ title: "B", parent: epic.id });
    link(a.identifier, 40);
    link(b.identifier, 40);
    link(b.identifier, 41);
    link(epic.identifier, 41);

    expect(keysOf(subtreePullRequests(store, epic.id))).toEqual([
      ["team/repo#41", true, [epic.identifier, b.identifier]],
      ["team/repo#40", false, [a.identifier, b.identifier]],
    ]);
    store.db.close();
  });

  it("keeps finished children's pull requests, and a parent with none has an empty set", () => {
    const { store, link } = setup();
    const epic = store.createIssue({ title: "Epic" });
    const done = store.createIssue({ title: "Done", parent: epic.id });
    const cancelled = store.createIssue({ title: "Cancelled", parent: epic.id });
    link(done.identifier, 50, "merged");
    link(cancelled.identifier, 51, "closed");
    store.updateIssue(done.identifier, { status: "done" }, "ada");
    store.updateIssue(cancelled.identifier, { status: "cancelled" }, "ada");
    expect(keysOf(subtreePullRequests(store, epic.id))).toEqual([
      ["team/repo#50", false, [done.identifier]],
      ["team/repo#51", false, [cancelled.identifier]],
    ]);

    const quiet = store.createIssue({ title: "Quiet" });
    store.createIssue({ title: "Child", parent: quiet.id });
    expect(subtreePullRequests(store, quiet.id)).toEqual([]);
    store.db.close();
  });

  it("orders children made in the same millisecond by their number, not their random id or insertion order", () => {
    const { store, link } = setup();
    const epic = store.createIssue({ title: "Epic" });
    // Burn numbers so the children are SUB-9 and SUB-10: a text sort of identifiers would swap them.
    // The workspace's two default horizons take SUB-1 and SUB-2, so the epic is SUB-3.
    for (let n = 0; n < 5; n++) store.createIssue({ title: `Filler ${n}` });
    // Inserted first, with the larger id and, after the swap below, the larger number: a tie-break
    // on id or on local insertion order (rowid, which differs between devices) would put it first.
    const ten = store.createIssue({ title: "Ten", parent: epic.id }, { id: "ffffffff-0000-4000-8000-000000000000" });
    const nine = store.createIssue({ title: "Nine", parent: epic.id }, { id: "00000000-0000-4000-8000-000000000000" });
    expect([ten.identifier, nine.identifier]).toEqual(["SUB-9", "SUB-10"]);
    const renumber = store.db.prepare("UPDATE issues SET identifier = ? WHERE id = ?");
    renumber.run("SUB-swap", ten.id);
    renumber.run("SUB-9", nine.id);
    renumber.run("SUB-10", ten.id);
    // Two grandchildren under SUB-9 tie too, the later-made one with the smaller id.
    const g1 = store.createIssue({ title: "G1", parent: nine.id }, { id: "eeeeeeee-0000-4000-8000-000000000000" });
    const g2 = store.createIssue({ title: "G2", parent: nine.id }, { id: "11111111-0000-4000-8000-000000000000" });
    store.db.prepare("UPDATE issues SET created_at = ? WHERE parent_id IN (?, ?)").run("2026-11-27T12:00:00.000Z", epic.id, nine.id);
    link(ten.id, 60);
    link(g2.id, 63);
    link(g1.id, 62);
    link(nine.id, 61);
    expect(keysOf(subtreePullRequests(store, epic.id))).toEqual([
      ["team/repo#61", false, ["SUB-9"]],
      ["team/repo#62", false, [g1.identifier]],
      ["team/repo#63", false, [g2.identifier]],
      ["team/repo#60", false, ["SUB-10"]],
    ]);
    store.db.close();
  });

  it("orders a sync stand-in among same-millisecond siblings by its number, not its suffix", () => {
    const { store, link } = setup();
    const epic = store.createIssue({ title: "Epic" });
    const seven = store.createIssue({ title: "Seven", parent: epic.id }, { id: "ffffffff-0000-4000-8000-000000000000" });
    const standIn = store.createIssue({ title: "Stand-in", parent: epic.id }, { id: "00000000-0000-4000-8000-000000000000" });
    store.db.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run("SUB-8+1", standIn.id);
    store.db.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run("SUB-7", seven.id);
    store.db.prepare("UPDATE issues SET created_at = ? WHERE parent_id = ?").run("2026-11-27T12:00:00.000Z", epic.id);
    link(standIn.id, 71);
    link(seven.id, 70);
    expect(keysOf(subtreePullRequests(store, epic.id))).toEqual([
      ["team/repo#70", false, ["SUB-7"]],
      ["team/repo#71", false, ["SUB-8+1"]],
    ]);
    store.db.close();
  });

  it("reads any number of parents in the same few queries as one, never one per child", () => {
    const { store, link } = setup();
    const small = store.createIssue({ title: "Small" });
    link(store.createIssue({ title: "Only child", parent: small.id }).identifier, 99);
    // Watch statement executions rather than `db.prepare`: cached statements are compiled once
    // and reused across calls, so counting `get`/`all` verifies the actual query count.
    const proto = Object.getPrototypeOf(store.db.prepare("SELECT 1")) as Record<"get" | "all", (...args: unknown[]) => unknown>;
    const originals = { get: proto.get, all: proto.all };
    let executed: string[] = [];
    for (const verb of ["get", "all"] as const) {
      proto[verb] = function (this: { sourceSQL?: string }, ...args: unknown[]) {
        if (typeof this.sourceSQL === "string") executed.push(this.sourceSQL);
        return originals[verb].apply(this, args);
      };
    }
    try {
      subtreePullRequestsFor(store, [small.id]);
      const one = executed.length;
      const roots = [store.createIssue({ title: "Epic 1" }), store.createIssue({ title: "Epic 2" })];
      for (const root of roots) {
        let parent = root;
        for (let depth = 0; depth < 4; depth++) {
          for (let n = 0; n < 5; n++) link(store.createIssue({ title: `Child ${root.title} ${depth}.${n}`, parent: parent.id }).identifier, 100 + depth * 10 + n);
          parent = store.createIssue({ title: `Level ${root.title} ${depth}`, parent: parent.id });
        }
      }
      executed = [];
      const sets = subtreePullRequestsFor(store, roots.map((r) => r.id));
      // The subtree walk and the pull request read: one each, plus the planning check, which
      // looks for a horizon in the issues table.
      expect(executed.filter((sql) => /\b(?:issues|external_links)\b/.test(sql))).toHaveLength(3);
      expect(executed).toHaveLength(one);
      expect(sets.get(roots[0]!.id)).toHaveLength(20);
      expect(sets.get(roots[1]!.id)!.map((p) => p.key)).toEqual(sets.get(roots[0]!.id)!.map((p) => p.key));
    } finally {
      Object.assign(proto, originals);
      store.db.close();
    }
  });

  it("says a pull request's checks only when they need attention", () => {
    const failing = (names: string[]) => ({ state: "failing" as const, failing: names, completedAt: null });
    expect(checksPhrase(failing(["test", "lint"]))).toBe("checks failing: test, lint");
    expect(checksPhrase(failing(["a", "b", "c", "d", "e"]))).toBe("checks failing: a, b, c and 2 more");
    expect(checksPhrase(failing([]))).toBe("checks failing");
    expect(checksPhrase({ state: "pending", failing: [], completedAt: null })).toBe("checks pending");
    expect(checksPhrase({ state: "passing", failing: [], completedAt: null })).toBeNull();
    expect(checksPhrase(null)).toBeNull();
  });
});
