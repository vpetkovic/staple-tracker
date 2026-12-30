/**
 * Several machines on one repository, each as real as a test can make it.
 *
 * A machine here is what a person has: a staple home of its own (its own hub, its own
 * credential, its own device id), and a clone of the repository — the tracked
 * `.staple/repository.json` and nothing else — on which `staple init` has run. Every
 * machine talks to the same in-process {@link FakeSyncServer}, which re-implements the
 * deployed Worker's semantics, so what one machine pushes another pulls through the real
 * client code: `syncRepository`, the applier, the journal and the hub.
 *
 * Two devices sharing a home would be one device, and a device whose workspace was built
 * by hand would skip `initWorkspace` — the path every real workspace takes.
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../../src/core/db.js";
import { hostFingerprint } from "../../src/core/host-id.js";
import { Hub } from "../../src/core/hub.js";
import { bindJournal } from "../../src/core/journal.js";
import { openWorkspace } from "../../src/core/open.js";
import { migrateHub, migrateWorkspace } from "../../src/core/schema.js";
import { nowIso } from "../../src/core/types.js";
import { initWorkspace } from "../../src/core/workspace.js";
import type { WorkspaceStore } from "../../src/core/store.js";
import { writeConnection } from "../../src/core/cloud/connection.js";
import { credentialStoreFor } from "../../src/core/cloud/credential-store.js";
import { syncRepository, type SyncOptions, type SyncReport } from "../../src/core/cloud/sync.js";
import type { FakeSyncServer } from "./fake-sync-server.js";

export const ENDPOINT = "https://sync.test.example";

const realDateNow = Date.now;

interface EmptyTemplate {
  readonly root: string;
  readonly stapleDb: string;
  readonly hubDb: string;
}

interface WorkspaceTemplate {
  readonly dir: string;
  readonly stapleDb: string;
  readonly hubDb: string;
  readonly repositoryJson: string;
  readonly agentsGuide: string;
  readonly gitignore: string;
  readonly slug: string;
}

let emptyTemplate: EmptyTemplate | null = null;
const workspaceTemplates = new Map<string, WorkspaceTemplate>();
const MAX_WORKSPACE_TEMPLATES = 4;
let templateSeq = 0;

function isLiveWallClock(): boolean {
  if (Date.now !== realDateNow) return false;
  return Math.abs(Date.parse(nowIso()) - realDateNow()) <= 1_000;
}

function finalizeTemplateDb(db: DatabaseSync): void {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE");
  db.close();
}

/**
 * Lazily builds one pre-migrated empty `{ staple.db, hub.db }` pair per worker process so
 * `Fleet.prepare()` never re-runs `CONSOLIDATED_DDL`, `seedWorkspaceSettings` or `HUB_DDL`.
 */
function ensureEmptyTemplate(): EmptyTemplate {
  if (emptyTemplate) return emptyTemplate;
  const root = mkdtempSync(join(tmpdir(), "staple-fleet-tpl-"));
  process.once("exit", () => {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Best-effort worker-exit cleanup.
    }
  });
  const stapleDb = join(root, "empty-staple.db");
  const hubDb = join(root, "empty-hub.db");
  const sdb = openDb(stapleDb);
  migrateWorkspace(sdb);
  finalizeTemplateDb(sdb);
  const hdb = openDb(hubDb);
  migrateHub(hdb);
  finalizeTemplateDb(hdb);
  emptyTemplate = { root, stapleDb, hubDb };
  return emptyTemplate;
}

/**
 * Lazily builds and caches an initialized workspace template for `(repositoryId, slug, host)`
 * by running the real `initWorkspace()` once over the pre-migrated empty DBs, then cloning
 * the resulting files for every subsequent machine in the same repository/worker.
 */
function ensureWorkspaceTemplate(repositoryId: string, slug: string): WorkspaceTemplate {
  const key = `${repositoryId}\0${slug}\0${hostFingerprint()}`;
  const existing = workspaceTemplates.get(key);
  if (existing) {
    // Refresh LRU order.
    workspaceTemplates.delete(key);
    workspaceTemplates.set(key, existing);
    return existing;
  }

  const base = ensureEmptyTemplate();
  if (workspaceTemplates.size >= MAX_WORKSPACE_TEMPLATES) {
    const oldestKey = workspaceTemplates.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = workspaceTemplates.get(oldestKey);
      workspaceTemplates.delete(oldestKey);
      if (oldest) rmSync(oldest.dir, { recursive: true, force: true });
    }
  }

  const dir = join(base.root, `ws-${++templateSeq}`);
  const tplHome = join(dir, "home");
  const tplClone = join(dir, "tracker");
  const tplStapleDir = join(tplClone, ".staple");
  mkdirSync(tplHome, { recursive: true });
  mkdirSync(tplStapleDir, { recursive: true });

  const stapleDb = join(tplStapleDir, "staple.db");
  const hubDb = join(tplHome, "hub.db");
  const repositoryJson = join(tplStapleDir, "repository.json");
  copyFileSync(base.stapleDb, stapleDb);
  copyFileSync(base.hubDb, hubDb);
  writeFileSync(repositoryJson, `${JSON.stringify({ repositoryId, format: 1 }, null, 2)}\n`);

  const previousHome = process.env.STAPLE_HOME;
  process.env.STAPLE_HOME = tplHome;
  try {
    const ws = initWorkspace({ dir: tplClone, slug });
    ws.store.db.close();
    // Run openWorkspace once so `plan_records_upgraded_stamp` is recorded in the template,
    // matching what `Fleet.connect()` produces and avoiding repeat plan-upgrade scans.
    const opened = openWorkspace(stapleDb);
    finalizeTemplateDb(opened.store.db);
    const hub = Hub.openAt(tplHome);
    finalizeTemplateDb(hub.db);
  } finally {
    if (previousHome === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = previousHome;
  }

  const entry: WorkspaceTemplate = {
    dir,
    stapleDb,
    hubDb,
    repositoryJson,
    agentsGuide: join(tplStapleDir, "AGENTS.md"),
    gitignore: join(tplStapleDir, ".gitignore"),
    slug,
  };
  workspaceTemplates.set(key, entry);
  return entry;
}

export interface Machine {
  readonly label: string;
  readonly deviceId: string;
  readonly home: string;
  readonly dir: string;
  readonly dbPath: string;
  readonly store: WorkspaceStore;
  readonly db: DatabaseSync;
  /** Point `STAPLE_HOME` at this machine, for code that reads it from the environment. */
  use(): void;
  sync(extra?: Partial<SyncOptions>): Promise<SyncReport>;
}

export class Fleet {
  private readonly dirs: string[] = [];
  private readonly opened: DatabaseSync[] = [];
  private readonly previousHome = process.env.STAPLE_HOME;

  constructor(
    readonly server: FakeSyncServer,
    readonly repositoryId: string,
  ) {}

  private tmp(label: string): string {
    const dir = mkdtempSync(join(tmpdir(), `staple-fleet-${label}-`));
    this.dirs.push(dir);
    return dir;
  }

  /** A home that has never connected, and a clone in a directory called `dirName`. */
  prepare(label: string, options: { dirName?: string; slug?: string } = {}): { home: string; dir: string } {
    const home = this.tmp(`home-${label}`);
    const root = this.tmp(`clone-${label}`);
    const slug = options.slug ?? "tracker";
    const dir = join(root, options.dirName ?? "tracker");
    const stapleDir = join(dir, ".staple");
    mkdirSync(stapleDir, { recursive: true });

    if (isLiveWallClock()) {
      const tpl = ensureWorkspaceTemplate(this.repositoryId, slug);
      const dbPath = join(stapleDir, "staple.db");
      const hubPath = join(home, "hub.db");
      copyFileSync(tpl.stapleDb, dbPath);
      copyFileSync(tpl.repositoryJson, join(stapleDir, "repository.json"));
      copyFileSync(tpl.agentsGuide, join(stapleDir, "AGENTS.md"));
      copyFileSync(tpl.gitignore, join(stapleDir, ".gitignore"));
      copyFileSync(tpl.hubDb, hubPath);
      const now = nowIso();
      const hubDb = new DatabaseSync(hubPath);
      try {
        hubDb.prepare("UPDATE workspaces SET path = ?, added_at = ?, last_seen_at = ? WHERE slug = ?").run(dbPath, now, now, slug);
      } finally {
        hubDb.close();
      }
      process.env.STAPLE_HOME = home;
      return { home, dir };
    }

    // Under fake timers / injected clocks, clone the pre-migrated empty DBs (no timestamps)
    // and run real `initWorkspace` so every horizon/event/hub timestamp reflects the test clock.
    const base = ensureEmptyTemplate();
    copyFileSync(base.stapleDb, join(stapleDir, "staple.db"));
    copyFileSync(base.hubDb, join(home, "hub.db"));
    writeFileSync(
      join(stapleDir, "repository.json"),
      `${JSON.stringify({ repositoryId: this.repositoryId, format: 1 }, null, 2)}\n`,
    );
    process.env.STAPLE_HOME = home;
    const ws = initWorkspace({ dir, slug });
    ws.store.db.close();
    return { home, dir };
  }

  /** Open a prepared clone and connect it as `deviceId`. */
  connect(label: string, prepared: { home: string; dir: string }, deviceId = `device-${label}`): Machine {
    const { home, dir } = prepared;
    process.env.STAPLE_HOME = home;
    const dbPath = join(dir, ".staple", "staple.db");
    const opened = openWorkspace(dbPath);
    this.opened.push(opened.store.db);
    bindJournal(opened.store.db, deviceId);
    const token = `token-${deviceId}`;
    credentialStoreFor(home, "file").write(this.repositoryId, token);
    writeConnection(home, {
      schemaVersion: 1,
      repositoryId: this.repositoryId,
      endpoint: ENDPOINT,
      deviceId,
      label,
      credentialMechanism: "file",
      connectedAt: "2026-09-10T00:00:00.000Z",
      auto: false,
      backup: false,
      protocol: 1,
    });
    this.server.enroll(deviceId, token);
    const server = this.server;
    const repositoryId = this.repositoryId;
    return {
      label,
      deviceId,
      home,
      dir,
      dbPath,
      store: opened.store,
      db: opened.store.db,
      use: () => {
        process.env.STAPLE_HOME = home;
      },
      sync: (extra = {}) => {
        process.env.STAPLE_HOME = home;
        return syncRepository(opened.store.db, repositoryId, {
          home,
          fetchImpl: server.fetch,
          sleep: async () => undefined,
          ...extra,
        });
      },
    };
  }

  /** `prepare` then `connect`: a machine whose clone had nothing in it before connecting. */
  machine(label: string, options: { dirName?: string; slug?: string } = {}): Machine {
    return this.connect(label, this.prepare(label, options));
  }

  close(): void {
    for (const db of this.opened) {
      try {
        db.close();
      } catch {
        // Already closed by the test.
      }
    }
    for (const dir of this.dirs) rmSync(dir, { recursive: true, force: true });
    if (this.previousHome === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = this.previousHome;
  }
}

/** One value per row, in a stable order: what two converged machines must agree on. */
export function rows(db: DatabaseSync, sql: string): unknown[] {
  return db.prepare(sql).all();
}
