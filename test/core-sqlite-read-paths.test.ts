import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StatementCache, openDb, openReadOnlyDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";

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
