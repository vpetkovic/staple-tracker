import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/core/hub.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";

/**
 * The hub's lookups read one indexed row instead of listing every registration, and its
 * cross-workspace reads take a caller's open stores instead of reopening their files.
 */

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-hub-read-"));
  process.env.STAPLE_HOME = home;
});
afterEach(() => {
  delete process.env.STAPLE_HOME;
  rmSync(home, { recursive: true, force: true });
});

function linked(): { blocker: WorkspaceStore; dependent: WorkspaceStore; gate: string; waiting: string; close: () => void } {
  const a = initWorkspace({ global: true, slug: "alpha" }).store;
  const b = initWorkspace({ global: true, slug: "beta" }).store;
  const gate = a.createIssue({ title: "API contract" }).identifier;
  const waiting = b.createIssue({ title: "Use the API" }).identifier;
  const hub = Hub.open();
  try {
    hub.addCrossLink(gate, waiting);
  } finally {
    hub.close();
  }
  return { blocker: a, dependent: b, gate, waiting, close: () => (a.db.close(), b.db.close()) };
}

describe("hub lookups", () => {
  it("answer exactly what a scan of the registry would, by slug, prefix and identity", () => {
    const { close } = linked();
    const hub = Hub.open();
    try {
      hub.recordRepositoryId("beta", "repo-beta");
      const all = hub.list();
      for (const entry of all) {
        expect(hub.get(entry.slug)).toEqual(entry);
        expect(hub.get(entry.prefix.toLowerCase())).toEqual(all.find((w) => w.slug === entry.prefix.toLowerCase() || w.prefix === entry.prefix));
        expect(hub.resolveIdentifier(`${entry.prefix}-7`).entry).toEqual(entry);
      }
      expect(hub.findByRepositoryId("repo-beta")?.slug).toBe("beta");
      expect(hub.findByRepositoryId("repo-none")).toBeUndefined();
      expect(hub.get("nothing")).toBeUndefined();
      expect(() => hub.resolveIdentifier("ZZZ-1")).toThrowError(/No workspace with prefix ZZZ/);
      expect(hub.countCrossLinks()).toBe(hub.listCrossLinks().length);
    } finally {
      hub.close();
      close();
    }
  });
});

describe("hub reads over open stores", () => {
  it("read a held store and leave it open, with the same answer as opening the file", () => {
    const { blocker, dependent, gate, waiting, close } = linked();
    const hub = Hub.open();
    try {
      const stores = new Map([["alpha", blocker], ["beta", dependent]]);
      expect(hub.crossBlockersWithTitles(waiting, stores)).toEqual(hub.crossBlockersWithTitles(waiting));
      expect(hub.crossBlockersOf(waiting, stores)).toEqual([
        { identifier: gate, workspace: "alpha", status: "backlog", resolved: false, unresolvable: false },
      ]);
      expect(hub.graph(stores)).toEqual(hub.graph());
      expect(blocker.db.isOpen && dependent.db.isOpen).toBe(true);
    } finally {
      hub.close();
      close();
    }
  });

  it("record a resolved blocker on the waiting ticket through the held store", () => {
    const { blocker, dependent, gate, waiting, close } = linked();
    const hub = Hub.open();
    try {
      blocker.updateIssue(gate, { status: "done" }, "vp");
      hub.notifyResolved("alpha", gate, new Map([["alpha", blocker], ["beta", dependent]]));
      const recorded = dependent.db
        .prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'cross_blockers_resolved' AND issue_id = (SELECT id FROM issues WHERE identifier = ?)")
        .get(waiting) as { n: number };
      expect(recorded.n).toBe(1);
      expect(blocker.db.isOpen && dependent.db.isOpen).toBe(true);
    } finally {
      hub.close();
      close();
    }
  });
});
