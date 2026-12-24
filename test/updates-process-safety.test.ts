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
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCurrent } from "../src/install/current.js";
import { openDb, tx } from "../src/core/db.js";
import { recordSyncedAt } from "../src/core/cloud/sync-state.js";
import { Hub } from "../src/core/hub.js";
import { HUB_SCHEMA_VERSION, WORKSPACE_SCHEMA_VERSION } from "../src/core/schema.js";
import { assertSchemaCurrent } from "../src/core/schema-guard.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { StapleError } from "../src/core/types.js";
import { DEFAULT_UPDATES } from "../src/core/updates/config.js";
import { readUpdateState, writeUpdateState } from "../src/core/updates/state.js";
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
