/**
 * A long-lived process whose database or installed runtime is replaced under it: writes from
 * the old build are refused before a row changes, and an MCP server says it needs a restart.
 *
 * Every database here is a real file with a second real connection playing the newer build.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCurrent } from "../src/install/current.js";
import { openDb, tx } from "../src/core/db.js";
import { ensureRowCapture } from "../src/core/cloud/row-diff.js";
import { recordSyncedAt } from "../src/core/cloud/sync-state.js";
import { Hub } from "../src/core/hub.js";
import { forkRepositoryId } from "../src/core/repo-identity.js";
import { HUB_SCHEMA_VERSION, WORKSPACE_SCHEMA_VERSION } from "../src/core/schema.js";
import { assertSchemaCurrent } from "../src/core/schema-guard.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { StapleError } from "../src/core/types.js";
import { DEFAULT_UPDATES } from "../src/core/updates/config.js";
import { readUpdateState, writeUpdateState } from "../src/core/updates/state.js";
import { openWorkspace } from "../src/core/open.js";
import { initWorkspace } from "../src/core/workspace.js";
import { REPO_ROOT, startMcpClient, type McpHarness } from "./fixtures/contract-support.js";

const AHEAD = WORKSPACE_SCHEMA_VERSION + 1;

let root: string;
let home: string;
let dbPath: string;
let store: WorkspaceStore;
let previousHome: string | undefined;

beforeEach(() => {
  previousHome = process.env.STAPLE_HOME;
  root = mkdtempSync(join(tmpdir(), "staple-process-safety-"));
  home = join(root, "home");
  const repo = join(root, "repo");
  mkdirSync(home);
  mkdirSync(repo);
  process.env.STAPLE_HOME = home;
  ({ store, dbPath } = initWorkspace({ dir: repo, slug: "longlived" }));
});

afterEach(() => {
  if (store.db.isOpen) store.db.close();
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
  rmSync(root, { recursive: true, force: true });
});

/** What a newer build's migration leaves behind, committed by a second connection. */
function migrateAhead(path: string, version: number): void {
  const other = openDb(path);
  try {
    other.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(version));
  } finally {
    other.close();
  }
}

/** Every row of every table, read through a connection of its own. */
function contents(path: string): Record<string, unknown[]> {
  const reader = openDb(path);
  try {
    const tables = reader.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>;
    return Object.fromEntries(tables.map(({ name }) => [name, reader.prepare(`SELECT * FROM "${name}"`).all()]));
  } finally {
    reader.close();
  }
}

/** The runtime `current.json` selects, as an install leaves it. */
function install(version: string, staple?: Record<string, unknown>): void {
  const dir = join(home, "runtime/versions", version);
  mkdirSync(dir, { recursive: true });
  if (staple) writeFileSync(join(dir, "package.json"), JSON.stringify({ version, staple }));
  writeCurrent(home, {
    schemaVersion: 1, version, entrypoint: `versions/${version}/staple.mjs`, manifestHash: "abc", previousVersion: null, installedAt: "",
  });
}

function refusal(write: () => unknown): StapleError {
  try {
    write();
  } catch (error) {
    expect(error).toBeInstanceOf(StapleError);
    expect((error as StapleError).code).toBe("conflict");
    return error as StapleError;
  }
  throw new Error("the write was not refused");
}

describe("a workspace migrated under an open handle", () => {
  it("refuses every kind of write and changes no row", () => {
    const held = store.createIssue({ title: "before the update" });
    store.addComment(held.id, "still current", "agent", "agent");
    migrateAhead(dbPath, AHEAD);
    const before = contents(dbPath);

    const writes: Record<string, () => unknown> = {
      create: () => store.createIssue({ title: "after the update" }),
      update: () => store.updateIssue(held.id, { priority: "high" }),
      status: () => store.updateIssue(held.id, { status: "todo" }),
      comment: () => store.addComment(held.id, "too late", "agent", "agent"),
      checkout: () => store.checkoutIssue(held.id, "agent"),
      // The sync engine's own bookkeeping: one bare statement, in no transaction.
      "bare statement": () => recordSyncedAt(store.db),
      "bare statement with RETURNING": () =>
        store.db.prepare("UPDATE issues SET title = 'x' WHERE id = ? RETURNING id").get(held.id),
    };
    for (const [name, write] of Object.entries(writes)) {
      const { message } = refusal(write);
      expect(message, name).toContain(dbPath);
      expect(message, name).toContain(`schema version ${AHEAD}`);
      expect(message, name).toContain(`understands ${WORKSPACE_SCHEMA_VERSION}`);
      expect(message, name).toContain("Restart Staple to load the newer runtime.");
      expect(store.db.isTransaction, name).toBe(false);
    }
    expect(contents(dbPath)).toEqual(before);
    // Reading still works: the session can say what it was doing before it restarts.
    expect(store.getIssue(held.id).title).toBe("before the update");
  });

  it("refuses a write that was already waiting for the lock when the migration committed", async () => {
    store.createIssue({ title: "primes the cached version" });
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import { DatabaseSync } from "node:sqlite";
      const db = new DatabaseSync(process.argv[1]);
      db.exec("BEGIN IMMEDIATE");
      db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(process.argv[2]);
      process.stdout.write("locked");
      setTimeout(() => { db.exec("COMMIT"); db.close(); }, 400);
    `, dbPath, String(AHEAD)], { env: { ...process.env, NODE_NO_WARNINGS: "1" } });
    const exited = once(child, "exit");
    await once(child.stdout, "data");
    // The migration is not committed yet, so nothing before the lock could have seen it.
    const reader = openDb(dbPath);
    expect(reader.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({ value: String(WORKSPACE_SCHEMA_VERSION) });
    reader.close();
    expect(refusal(() => store.createIssue({ title: "queued behind it" })).message).toContain(`schema version ${AHEAD}`);
    expect((await exited)[0]).toBe(0);
    expect(contents(dbPath).issues).not.toContainEqual(expect.objectContaining({ title: "queued behind it" }));
  });

  it("keeps journaling after a sync-connected handle's first write fails", () => {
    store.db.close();
    vi.stubEnv("STAPLE_DEVICE_ID", "device-under-test");
    store = openWorkspace(dbPath).store;
    const pending = () => (store.db.prepare("SELECT COUNT(*) AS n FROM sync_outbox").get() as { n: number }).n;
    const alter = (sql: string) => {
      const other = openDb(dbPath);
      other.exec(sql);
      other.close();
    };
    try {
      const start = pending();
      // Refused by the guard, then failing before it: the newer schema moved a table the capture reads.
      migrateAhead(dbPath, AHEAD);
      refusal(() => store.createIssue({ title: "refused" }));
      expect(store.journal.inScope).toBe(false);

      store.db.close();
      migrateAhead(dbPath, WORKSPACE_SCHEMA_VERSION);
      store = openWorkspace(dbPath).store;
      alter("ALTER TABLE projects RENAME TO projects_moved");
      expect(() => store.createIssue({ title: "no capture" })).toThrow(/no such table/);
      expect(store.journal.inScope).toBe(false);
      expect(pending()).toBe(start);

      alter("ALTER TABLE projects_moved RENAME TO projects");
      store.createIssue({ title: "journaled" });
      expect(store.journal.inScope).toBe(false);
      expect(pending()).toBeGreaterThan(start);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("prepares its private capture tables while another process holds the write lock", () => {
    const other = openDb(dbPath);
    try {
      other.exec("BEGIN IMMEDIATE");
      store.db.exec("PRAGMA busy_timeout=0");
      ensureRowCapture(store.db);
      expect(store.db.prepare("SELECT armed FROM temp.staple_capture").all()).toEqual([{ armed: 0 }]);
      // The lock is real: an ordinary write is kept out by it.
      expect(() => recordSyncedAt(store.db)).toThrow(/locked/);
    } finally {
      other.close();
    }
  });

  it("refuses a fork before a sync row or the manifest changes", () => {
    const seed = openDb(dbPath);
    seed.exec(`
      INSERT INTO meta (key, value) VALUES ('setting:incoming.feed.reader', 'private');
      INSERT INTO sync_outbox (op_id, client_seq, entity, entity_id, verb, payload, created_at) VALUES ('op', 1, 'issue', 'e', 'update', '{}', 'x');
      INSERT INTO sync_applied (op_id, seq, applied_at) VALUES ('seen', 1, 'x');
      INSERT INTO sync_leases (entity_id, fencing_token, holder, server_expires_at, acquired_at) VALUES ('e', 3, 'agent', 'x', 'y');
      INSERT INTO sync_devices (device_id, label) VALUES ('d', 'laptop');
    `);
    seed.close();
    migrateAhead(dbPath, AHEAD);
    const before = contents(dbPath);
    for (const table of ["sync_state", "sync_outbox", "sync_applied", "sync_leases", "sync_devices"]) {
      expect(before[table], table).not.toHaveLength(0);
    }
    const dir = dirname(dbPath);
    const manifest = readFileSync(join(dir, "repository.json"), "utf8");

    expect(refusal(() => forkRepositoryId(store.db, dir)).message).toContain(`schema version ${AHEAD}`);
    expect(contents(dbPath)).toEqual(before);
    expect(readFileSync(join(dir, "repository.json"), "utf8")).toBe(manifest);
  });

  it("names the installed version only when restarting into it would help", () => {
    store.createIssue({ title: "first" });
    migrateAhead(dbPath, AHEAD);
    const write = () => refusal(() => store.createIssue({ title: "second" })).message;

    install("9.1.0");
    expect(write()).toContain("Restart this session to load v9.1.0.");
    install("9.2.0", { channel: "stable", workspaceSchema: AHEAD });
    expect(write()).toContain("Restart this session to load v9.2.0.");
    install("9.3.0", { channel: "stable", workspaceSchema: WORKSPACE_SCHEMA_VERSION });
    expect(write()).toContain("Restart Staple to load the newer runtime.");
    writeFileSync(join(home, "runtime/current.json"), "{ damaged");
    expect(write()).toContain("Restart Staple to load the newer runtime.");
  });

  it("reads the stamp again only after another connection commits", () => {
    const db: DatabaseSync = openDb(dbPath);
    const prepare = vi.spyOn(db, "prepare");
    const stampReads = () => prepare.mock.calls.filter(([sql]) => sql.includes("schema_version")).length;
    const check = () => assertSchemaCurrent(db, { kind: "workspace", expectedMaxVersion: WORKSPACE_SCHEMA_VERSION });
    try {
      check();
      expect(stampReads()).toBe(1);
      for (let i = 0; i < 20; i++) {
        tx(db, () => db.prepare("UPDATE issues SET title = title").run());
        check();
      }
      expect(stampReads()).toBe(1);
      store.createIssue({ title: "another connection's ordinary commit" });
      check();
      check();
      expect(stampReads()).toBe(2);
      migrateAhead(dbPath, AHEAD);
      expect(refusal(check).message).toContain(`schema version ${AHEAD}`);
    } finally {
      db.close();
    }
  });
});

describe("a hub migrated under an open handle", () => {
  it("refuses transactions and bare statements and changes no row", () => {
    const hub = Hub.open();
    try {
      const entry = { slug: "other", prefix: "OTH", path: join(home, "other.db"), kind: "repo" };
      hub.register(entry);
      hub.addOptOut("before", "gone");
      migrateAhead(hub.path, HUB_SCHEMA_VERSION + 1);
      install("9.2.0", { channel: "stable", hubSchema: HUB_SCHEMA_VERSION + 1 });
      const before = contents(hub.path);
      for (const write of [
        () => hub.register({ ...entry, slug: "late", prefix: "LATE" }),
        () => hub.recordRepositoryId("other", "id"),
        () => hub.addOptOut("after", "gone"),
        () => hub.unregister("other"),
      ]) {
        const { message } = refusal(write);
        expect(message).toContain(`hub database (${hub.path})`);
        expect(message).toContain(`schema version ${HUB_SCHEMA_VERSION + 1}`);
        expect(message).toContain(`understands ${HUB_SCHEMA_VERSION}`);
        expect(message).toContain("Restart this session to load v9.2.0.");
      }
      expect(contents(hub.path)).toEqual(before);
      expect(hub.findBySlug("other")).toBeDefined();
    } finally {
      hub.close();
    }
  });
});

describe("an MCP server whose runtime is replaced", () => {
  let mcp: McpHarness;
  let spyLog: string;

  beforeEach(async () => {
    spyLog = join(home, "network.ndjson");
    mcp = await startMcpClient({
      home,
      cwd: root,
      agent: "agent",
      env: {
        STAPLE_DB: dbPath,
        NODE_OPTIONS: `--import ${JSON.stringify(join(REPO_ROOT, "test/fixtures/network-spy-preload.mjs"))}`,
        STAPLE_NETWORK_SPY_LOG: spyLog,
      },
    });
  });

  afterEach(async () => {
    await mcp.close();
    expect(existsSync(spyLog) ? readFileSync(spyLog, "utf8") : "").toBe("");
  });

  const texts = (result: { content: Array<{ text?: string }> }) => result.content.map((block) => block.text ?? "");

  it("reports the running and installed builds, and adds one notice only once they differ", async () => {
    const running = { version: "0.0.0-dev", commit: null, channel: "dev" };
    const about = await mcp.call("show_about", {});
    expect(about.structuredContent?.update).toEqual({ running, selected: null, restartRequired: false });
    expect(texts(about)).toHaveLength(1);
    const listed = await mcp.call("list_statuses", {});
    expect(texts(listed)).toHaveLength(1);

    const commit = "c".repeat(40);
    install("9.2.0", { channel: "stable", commit });
    const pointer = readFileSync(join(home, "runtime/current.json"), "utf8");
    const notice = "note: Staple v9.2.0 is installed, and this session is still running v0.0.0-dev. Restart this session to load v9.2.0.";

    const later = await mcp.call("list_statuses", {});
    expect(texts(later)).toEqual([...texts(listed), notice]);
    expect(later.structuredContent).toEqual(listed.structuredContent);
    expect(texts(await mcp.call("create_task", { title: "a write" })).filter((text) => text === notice)).toHaveLength(1);
    const failed = await mcp.call("get_task", { ref: `${store.prefix}-999` });
    expect(failed.isError).toBe(true);
    expect(texts(failed)[0]).toMatch(/^ERROR\(not_found\)/);
    expect(texts(failed).at(-1)).toBe(notice);

    const release = { version: "9.3.0", channel: "stable" as const, dist: { tarball: "", integrity: "" } };
    writeUpdateState(home, { ...readUpdateState(home), latestByChannel: { [DEFAULT_UPDATES.channel]: release } } as never);
    expect((await mcp.call("show_about", {})).structuredContent?.update).toEqual({
      running, selected: { version: "9.2.0", commit, channel: "stable" }, restartRequired: true,
      available: { version: "9.3.0", channel: "stable" },
    });
    expect(readFileSync(join(home, "runtime/current.json"), "utf8")).toBe(pointer);

    // Installing the running version again, or a pointer nobody can read, is not a reason to restart.
    install(running.version);
    expect(texts(await mcp.call("list_statuses", {}))).toHaveLength(1);
    writeFileSync(join(home, "runtime/current.json"), "{ damaged");
    expect(texts(await mcp.call("list_statuses", {}))).toHaveLength(1);
    expect((await mcp.call("show_about", {})).structuredContent?.update).toMatchObject({ selected: null, restartRequired: false });
  });

  it("answers a refused write with the conflict envelope and leaves the workspace unwritten", async () => {
    await mcp.call("create_task", { title: "before the update" });
    migrateAhead(dbPath, AHEAD);
    install("9.2.0", { channel: "stable", workspaceSchema: AHEAD });
    const before = contents(dbPath);
    const result = await mcp.call("create_task", { title: "after the update" });
    expect(result.isError).toBe(true);
    expect(texts(result)[0]).toMatch(/^ERROR\(conflict\): .*Restart this session to load v9\.2\.0\./);
    expect(contents(dbPath)).toEqual(before);
  });
});
