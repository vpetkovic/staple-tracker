import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StatementCache, openDb, openReadOnlyDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { workspaceAttention } from "../src/core/attention.js";

/**
 * The connection-level read-path changes: compiled statements are reused, a read scope
 * pins the vocabulary and prefix for one computation without hiding another
 * connection's change from the call after it, and every open sets the pragmas the
 * hot reads rely on.
 */

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "staple-read-paths-"));
  path = join(dir, "tasks.db");
  const db = openDb(path);
  migrateWorkspace(db);
  db.close();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Two stores on one file, as a long-lived server and a CLI process would hold it. */
function twoConnections(): { server: WorkspaceStore; cli: WorkspaceStore; close: () => void } {
  const server = new WorkspaceStore(openDb(path), "ws", "WS");
  const cli = new WorkspaceStore(openDb(path), "ws", "WS");
  return { server, cli, close: () => (server.db.close(), cli.db.close()) };
}

describe("the statement cache", () => {
  it("compiles a fixed SQL text once per owner and hands back the same statement", () => {
    const db = openDb(":memory:");
    const cache = new StatementCache(db);
    const first = cache.get("SELECT 1 AS one");
    expect(cache.get("SELECT 1 AS one")).toBe(first);
    expect(cache.get("SELECT 2 AS two")).not.toBe(first);
    expect(first.get()).toEqual({ one: 1 });
    db.close();
  });

  it("shares one compiled statement between a store and the sub-stores on its connection", () => {
    const store = new WorkspaceStore(openDb(path), "ws", "WS");
    const sql = "SELECT COUNT(*) AS n FROM issues";
    expect(store.queue()).toBeDefined();
    expect(store.stmt(sql)).toBe(store.stmt(sql));
    store.db.close();
  });
});

describe("a read scope", () => {
  it("reads another connection's vocabulary change on the very next call outside a scope", () => {
    const { server, cli, close } = twoConnections();
    try {
      expect(server.categoryOf("shipped")).toBeNull();
      cli.addStatus({ id: "shipped", category: "done" }, "vp");
      expect(server.categoryOf("shipped")).toBe("done");
      expect(server.isResolvedStatus("shipped")).toBe(true);
    } finally {
      close();
    }
  });

  it("holds one vocabulary for the whole computation, then sees the change on the next call", () => {
    const { server, cli, close } = twoConnections();
    try {
      const inside = server.readScope(() => {
        const before = server.categoryOf("shipped");
        cli.addStatus({ id: "shipped", category: "done" }, "vp");
        return { before, after: server.categoryOf("shipped") };
      });
      // Checked once per scope: the second read inside it reuses the first.
      expect(inside).toEqual({ before: null, after: null });
      expect(server.categoryOf("shipped")).toBe("done");
    } finally {
      close();
    }
  });

  it("drops the pinned vocabulary at once when this store changes it inside the scope", () => {
    const { server, close } = twoConnections();
    try {
      const after = server.readScope(() => {
        expect(server.categoryOf("shipped")).toBeNull();
        server.addStatus({ id: "shipped", category: "done" }, "vp");
        return server.categoryOf("shipped");
      });
      expect(after).toBe("done");
    } finally {
      close();
    }
  });

  it("pins the prefix for the scope and re-reads it after", () => {
    const { server, cli, close } = twoConnections();
    try {
      cli.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('prefix', 'OLD')").run();
      const inside = server.readScope(() => {
        const before = server.prefix;
        cli.db.prepare("UPDATE meta SET value = 'NEW' WHERE key = 'prefix'").run();
        return [before, server.prefix];
      });
      expect(inside).toEqual(["OLD", "OLD"]);
      expect(server.prefix).toBe("NEW");
    } finally {
      close();
    }
  });

  it("nests: the inner scope returning does not end the outer one", () => {
    const { server, cli, close } = twoConnections();
    try {
      const seen = server.readScope(() => {
        server.readScope(() => server.categoryOf("todo"));
        cli.addStatus({ id: "shipped", category: "done" }, "vp");
        return server.categoryOf("shipped");
      });
      expect(seen).toBeNull();
      expect(server.categoryOf("shipped")).toBe("done");
    } finally {
      close();
    }
  });
});

describe("connection pragmas", () => {
  it("keeps temp b-trees in memory and a 16 MB page cache on every writable open", () => {
    const db = openDb(path);
    try {
      expect(db.prepare("PRAGMA temp_store").get()).toEqual({ temp_store: 2 });
      expect(db.prepare("PRAGMA cache_size").get()).toEqual({ cache_size: -16000 });
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
    } finally {
      db.close();
    }
  });

  it("waits on a busy database through a read-only handle instead of failing at once", () => {
    const db = openReadOnlyDb(path);
    try {
      expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
      expect(() => db.exec("CREATE TABLE nope (x)")).toThrow();
    } finally {
      db.close();
    }
  });
});

describe("a read scope's shared reads", () => {
  it("are computed once per scope and dropped by any write on the connection", () => {
    const store = new WorkspaceStore(openDb(path), "ws", "WS");
    try {
      let reads = 0;
      const read = (): number => store.inScope("probe", () => (reads += 1));
      store.readScope(() => {
        expect([read(), read()]).toEqual([1, 1]);
        store.createIssue({ title: "a write inside the scope" });
        expect(read()).toBe(2);
      });
      // Outside a scope nothing is kept.
      expect([read(), read()]).toEqual([3, 4]);
    } finally {
      store.db.close();
    }
  });
});

/**
 * The list and view reads cost a fixed number of statements, however many issues the
 * workspace holds: no read per row, per member or per hop. Counted at the statement, so a
 * per-row read that comes back fails here before it shows in a benchmark.
 */
describe("statements per view", () => {
  function workspaceOf(epics: number): WorkspaceStore {
    const store = new WorkspaceStore(openDb(path), "ws", "WS");
    store.addKind({ id: "milestone", label: "Milestone" }, "vp");
    const created = store.milestones().create({ title: "Cut" }, "vp");
    if (created.preview) throw new Error("unreachable");
    let previous: string | null = null;
    for (let e = 0; e < epics; e += 1) {
      const epic = store.createIssue({ title: `epic ${e}`, kind: "epic" });
      store.milestones().addMember(created.milestone.identifier, epic.identifier, {}, "vp");
      for (let c = 0; c < 3; c += 1) {
        const child = store.createIssue({ title: `task ${e}.${c}`, parent: epic.id, ...(previous ? { blockedBy: [previous] } : {}) });
        previous = child.id;
        if (c === 0) store.queue().enqueue(child.identifier, {}, "vp");
        if (c === 1) store.updateIssue(child.id, { status: "in_review" }, "vp");
      }
    }
    return store;
  }

  function executions(store: WorkspaceStore, read: () => unknown): number {
    const proto = Object.getPrototypeOf(store.db.prepare("SELECT 1")) as Record<"get" | "all" | "run", (...args: unknown[]) => unknown>;
    const originals = { get: proto.get, all: proto.all, run: proto.run };
    let count = 0;
    for (const name of ["get", "all", "run"] as const) {
      proto[name] = function (this: unknown, ...args: unknown[]) {
        count += 1;
        return originals[name].apply(this, args);
      };
    }
    try {
      read();
    } finally {
      Object.assign(proto, originals);
    }
    return count;
  }

  const views: Array<[string, (store: WorkspaceStore) => unknown]> = [
    ["tree", (store) => store.tree()],
    ["inbox", (store) => store.inbox()],
    ["queue view", (store) => store.queue().view({ all: true })],
    ["milestone list", (store) => store.milestones().list()],
    ["runs list", (store) => store.runs().list({ all: true })],
    ["attention", (store) => workspaceAttention(store, "ws", { home: dir })],
  ];

  it.each(views)("%s reads as many statements for 12 epics as for 3", (_name, read) => {
    const counts = [3, 12].map((epics) => {
      rmSync(path, { force: true });
      const db = openDb(path);
      migrateWorkspace(db);
      db.close();
      const store = workspaceOf(epics);
      try {
        read(store);
        return executions(store, () => read(store));
      } finally {
        store.db.close();
      }
    });
    expect(counts[1]).toBe(counts[0]);
  });
});
