/**
 * Planning is part of every workspace. A new one is set up for it by `staple init`; one an
 * earlier build made without it, one a person had turned it off in, a clone and a join target
 * are set up the next time they open. Nobody turns it on or off: `features.planning` is gone.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { openWorkspace } from "../src/core/open.js";
import { resolveJoinTarget } from "../src/core/cloud/share.js";
import { settingDefinition, settingMetaKey, settingRegistryView } from "../src/core/settings-registry.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { defaultHorizonId } from "../src/core/plan.js";
import { runCliAt } from "./fixtures/characterize-support.js";
import { startMcpClient } from "./fixtures/contract-support.js";

const REPO_ID = "11111111-1111-4111-8111-111111111111";
const previousHome = process.env.STAPLE_HOME;
let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "staple-planning-default-"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
});

let n = 0;
beforeEach(() => {
  n += 1;
  process.env.STAPLE_HOME = join(root, `home-${n}`);
});

function dir(name: string): string {
  const path = join(root, `${name}-${n}`);
  mkdirSync(path, { recursive: true });
  return path;
}

/** What the workspace reads: whether planning works, its plan kinds and its horizons. */
function planning(store: WorkspaceStore) {
  return {
    on: store.planningOn(),
    kinds: store.getKinds().map((kind) => kind.id).filter((id) => id === "idea" || id === "milestone").sort(),
    horizons: store.planningOn() ? store.plan().view().horizons.map((horizon) => horizon.name) : [],
  };
}

const SET_UP = { on: true, kinds: ["idea", "milestone"], horizons: ["Now", "Next"] };

function withInit<T>(options: Parameters<typeof initWorkspace>[0], read: (store: WorkspaceStore) => T): T {
  const opened = initWorkspace(options);
  try {
    return read(opened.store);
  } finally {
    opened.store.db.close();
  }
}

function withOpen<T>(dbPath: string, read: (store: WorkspaceStore) => T): T {
  const opened = openWorkspace(dbPath);
  try {
    return read(opened.store);
  } finally {
    opened.store.db.close();
  }
}

/** A database as an earlier build left it: migrated, named, and never set up for planning. */
function olderBuildWorkspace(repo: string, prepare?: (db: ReturnType<typeof openDb>) => void): string {
  mkdirSync(join(repo, ".staple"), { recursive: true });
  const path = join(repo, ".staple", "staple.db");
  const db = openDb(path);
  migrateWorkspace(db);
  db.prepare("INSERT INTO meta (key, value) VALUES ('slug', 'older'), ('prefix', 'OLD')").run();
  prepare?.(db);
  db.close();
  return path;
}

describe("planning is no setting", () => {
  it("features.planning is not registered and Settings has no Features section", () => {
    expect(settingDefinition("features.planning")).toBeUndefined();
    const view = settingRegistryView();
    expect(view.categories.map((category) => category.id)).not.toContain("features");
    expect(view.definitions.map((definition) => definition.key)).not.toContain("features.planning");
  });

  it("the store refuses to read or write it as it refuses any unknown key", () => {
    withInit({ dir: dir("unknown") }, (store) => {
      expect(() => store.settingValue("features.planning")).toThrow(/features\.planning/);
      expect(() => store.setSetting("features.planning", false, "vp")).toThrow(/features\.planning/);
      expect(store.planningOn()).toBe(true);
    });
  });
});

describe("a new workspace is set up for planning", () => {
  it("a new repository workspace has the plan kinds and the default horizons, under stable ids", () => {
    withInit({ dir: dir("repo") }, (store) => {
      expect(planning(store)).toEqual(SET_UP);
      // Made after the identity, so they take the repository's stable ids: two devices that
      // each set up before hearing of each other make the same records.
      const repositoryId = readStoredRepositoryId(store.db)!;
      expect(store.plan().view().horizons.map((horizon) => horizon.id)).toEqual(["Now", "Next"].map((name) => defaultHorizonId(repositoryId, name)));
      // The setup travels as records, never as a setting.
      expect(store.journal.pending().filter((op) => op.entity === "setting")).toEqual([]);
    });
  });

  it("a new global workspace is set up too", () => {
    withInit({ global: true, slug: "notes" }, (store) => expect(planning(store)).toEqual(SET_UP));
  });

  it("the inbox leaves the horizons out", () => {
    withInit({ dir: dir("inbox") }, (store) => {
      const task = store.createIssue({ title: "First task" });
      expect(store.inbox().ready.map((row) => row.title)).toEqual(["First task"]);
      expect(store.inbox(undefined, { limit: 10, offset: 0 }).ready.map((row) => row.id)).toEqual([task.id]);
    });
  });

  it("opening it again sets nothing up twice", () => {
    const repo = dir("again");
    const first = withInit({ dir: repo }, (store) => store.plan().view().horizons.map((horizon) => horizon.id));
    withInit({ dir: repo }, (store) => expect(store.plan().view().horizons.map((horizon) => horizon.id)).toEqual(first));
    withOpen(join(repo, ".staple", "staple.db"), (store) => expect(store.plan().view().horizons.map((horizon) => horizon.id)).toEqual(first));
  });
});

describe("an existing workspace is set up when it opens", () => {
  it("a workspace an earlier build made without planning", () => {
    const path = olderBuildWorkspace(dir("older"));
    withOpen(path, (store) => expect(planning(store)).toEqual(SET_UP));
  });

  it("a workspace whose ticket counter is behind its issues opens, and its horizons take fresh numbers", () => {
    const path = olderBuildWorkspace(dir("counter"), (db) => {
      new WorkspaceStore(db, "older", "OLD").createIssue({ title: "Written by an older tool" });
      db.prepare("DELETE FROM meta WHERE key = 'next_issue_number'").run();
    });
    withOpen(path, (store) => {
      expect(planning(store)).toEqual(SET_UP);
      expect(store.plan().view().horizons.map((horizon) => horizon.identifier)).toEqual(["OLD-2", "OLD-3"]);
      expect(store.createIssue({ title: "Next task" }).identifier).toBe("OLD-4");
    });
  });

  it("a workspace a person had turned planning off in, whose stored value is no longer read", () => {
    const path = olderBuildWorkspace(dir("off"), (db) => {
      db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(settingMetaKey("features.planning"), JSON.stringify({ v: 1, value: false }));
    });
    withOpen(path, (store) => {
      expect(planning(store)).toEqual(SET_UP);
      // Kept, as every stored key this build has no definition for is, and reported as one.
      expect(store.unknownSettingKeys()).toContain("features.planning");
    });
  });

  it("a workspace that kept its horizons and lost a plan kind takes the kind back, not a second set", () => {
    const repo = dir("lost-kind");
    const horizons = withInit({ dir: repo }, (store) => {
      const ids = store.plan().view().horizons.map((horizon) => horizon.id);
      store.db.prepare("DELETE FROM workspace_kinds WHERE id = 'idea'").run();
      store.db.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'settings_revision'").run();
      return ids;
    });
    withOpen(join(repo, ".staple", "staple.db"), (store) => {
      expect(planning(store)).toEqual(SET_UP);
      expect(store.plan().view().horizons.map((horizon) => horizon.id)).toEqual(horizons);
    });
  });

  it("a workspace whose default horizons were removed and that lost a plan kind opens, takes the kind back and makes no second set", () => {
    const repo = dir("removed");
    withInit({ dir: repo }, (store) => {
      store.db.prepare("UPDATE issues SET status = 'cancelled' WHERE kind = 'milestone'").run();
      store.db.prepare("DELETE FROM workspace_kinds WHERE id = 'idea'").run();
      store.db.prepare("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'settings_revision'").run();
    });
    withOpen(join(repo, ".staple", "staple.db"), (store) => {
      expect(store.planningOn()).toBe(true);
      expect(store.db.prepare("SELECT COUNT(*) AS n FROM issues WHERE kind = 'milestone'").get()).toEqual({ n: 2 });
    });
  });

  it("a clone whose identity came out of git, with the repository's stable ids", () => {
    const clone = dir("clone");
    mkdirSync(join(clone, ".staple"), { recursive: true });
    writeFileSync(join(clone, ".staple", "repository.json"), `${JSON.stringify({ repositoryId: REPO_ID, format: 1 })}\n`);
    withInit({ dir: clone }, (store) => {
      expect(planning(store)).toEqual(SET_UP);
      expect(store.plan().view().horizons.map((horizon) => horizon.id)).toEqual(["Now", "Next"].map((name) => defaultHorizonId(REPO_ID, name)));
    });
  });

  it("a workspace made to join a shared one, with the repository's stable ids", () => {
    const home = process.env.STAPLE_HOME!;
    const link = { endpoint: "https://sync.example", repositoryId: REPO_ID, name: "shared", prefix: null, sharedBy: "vp", invitedAs: null };
    const target = resolveJoinTarget({ home, cwd: dir("elsewhere"), link, create: true });
    expect(target.created).toBe(true);
    const db = openDb(target.dbPath);
    try {
      const store = new WorkspaceStore(db, target.name, "");
      expect(planning(store)).toEqual(SET_UP);
      expect(store.plan().view().horizons.map((horizon) => horizon.id)).toEqual(["Now", "Next"].map((name) => defaultHorizonId(REPO_ID, name)));
    } finally {
      db.close();
    }
  });

  it("a connected workspace whose device is not bound yet waits, and writes nothing", () => {
    const path = olderBuildWorkspace(dir("unbound"), (db) => {
      db.prepare("INSERT INTO sync_state (id, epoch) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET epoch = 1").run();
    });
    withOpen(path, (store) => {
      expect(planning(store)).toEqual({ on: false, kinds: [], horizons: [] });
      expect(store.journal.pending()).toEqual([]);
    });
  });

  it("issues that use the idea kind for other work keep planning unavailable, and the workspace still opens", () => {
    const path = olderBuildWorkspace(dir("legacy"), (db) => {
      // An earlier build's own "idea" kind, used for a ticket.
      const store = new WorkspaceStore(db, "older", "OLD");
      store.addKind({ id: "idea", label: "Idea" }, "vp");
      const mine = store.createIssue({ title: "An old idea ticket" });
      db.prepare("UPDATE issues SET kind = 'idea' WHERE id = ?").run(mine.id);
    });
    withOpen(path, (store) => {
      expect(store.planningOn()).toBe(false);
      expect(store.db.prepare("SELECT title, kind FROM issues").all()).toEqual([{ title: "An old idea ticket", kind: "idea" }]);
      expect(() => store.plan().capture({ title: "Passkeys" }, "vp")).toThrow(/already use the kind idea for other work/);
    });
  });
});

describe("the doors a person creates a workspace through", () => {
  it("staple init and staple init --global set planning up, and the first task is the third number", () => {
    const home = process.env.STAPLE_HOME!;
    const repo = dir("cli-repo");
    const env = { STAPLE_HOME: home };
    const made = runCliAt(repo, ["init", "--slug", "lark"], env, 30_000);
    expect(made.status).toBe(0);
    expect(made.stdout).toContain("Planning is set up: ideas, and the horizons Now and Next");
    // Now and Next are milestones, so they hold the first two ticket numbers.
    const created = runCliAt(repo, ["new", "First task", "--json"], env, 30_000);
    expect(JSON.parse(created.stdout).identifier).toBe("LAR-3");
    const global = runCliAt(repo, ["init", "--global", "notes", "--json"], env, 30_000);
    expect(JSON.parse(global.stdout)).toMatchObject({ created: true, planning: true });
    // There is nothing to decline.
    expect(runCliAt(dir("cli-plain"), ["init", "--no-planning"], env, 30_000).status).toBe(2);
  }, 60_000);

  it("staple add previews setting planning up", () => {
    const env = { STAPLE_HOME: process.env.STAPLE_HOME! };
    const target = dir("add-target");
    const refused = runCliAt(dir("add-cwd"), ["add", target], env, 30_000);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("set up planning: the idea and milestone kinds and the horizons Now and Next");
    const added = runCliAt(dir("add-cwd2"), ["add", target, "--yes", "--json"], env, 30_000);
    expect(JSON.parse(added.stdout)).toMatchObject({ created: true, planning: true });
  }, 60_000);

  it("the MCP init tool sets a new workspace up, and its plan tools work at once", async () => {
    const home = process.env.STAPLE_HOME!;
    const mcp = await startMcpClient({ home, cwd: dir("mcp-cwd"), agent: "worker" });
    try {
      const made = await mcp.call("init", { global: true, slug: "wren" });
      expect(made.structuredContent).toMatchObject({ created: true, planning: true });
      expect((await mcp.call("list_horizons", { ws: "wren" })).isError).toBeFalsy();
      expect((await mcp.call("get_setting", { ws: "wren", key: "features.planning" })).isError).toBe(true);
    } finally {
      await mcp.close();
    }
  }, 60_000);
});
