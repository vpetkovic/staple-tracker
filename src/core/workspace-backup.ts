import { randomUUID } from "node:crypto";
import {
  constants, copyFileSync, existsSync, lstatSync, mkdirSync,
  mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { privateMode, publish } from "./backup-file.js";
import { writeAgentsGuide } from "./agents-template.js";
import { readConnection } from "./cloud/connection.js";
import { tx } from "./db.js";
import { hostFingerprint } from "./host-id.js";
import { firstFreePrefix, Hub } from "./hub.js";
import { bindJournal } from "./journal.js";
import { moveIdentifier, settleIdentifierMoves } from "./identifier-moves.js";
import { assertNotNewer } from "./migrations/runner.js";
import { snapshotPathFor } from "./open.js";
import { currentDbPathFor, describeLayout, normalizePath } from "./path-migration.js";
import {
  clearRepositoryLog, findRepositoryIdCollisions, isCheckoutBacked, isRepositoryId,
  readStoredRepositoryId, readWorkspaceManifest, renderRepositoryManifest, repositoryManifestPath,
  REPOSITORY_MANIFEST_FORMAT, workspaceIdentityDir, writeOriginHost, writeStoredRepositoryId,
} from "./repo-identity.js";
import { migrateWorkspace, WORKSPACE_SCHEMA_VERSION, WORKSPACE_TARGET, workspaceSchemaState } from "./schema.js";
import { openSqlite, openSqlitePeek } from "./sqlite.js";
import { WorkspaceStore } from "./store.js";
import { assertInTestSandbox } from "./test-sandbox.js";
import { StapleError } from "./types.js";
import { findWorkspaceDb, slugify } from "./workspace.js";
import { writeWorkspaceGitignore } from "./workspace-gitignore.js";
import { replaceWorkspaceContents } from "./workspace-replacement.js";
import { assertSafeWorkspaceTarget } from "./workspace-target.js";

interface Selection { db?: string; ws?: string }
interface Address { slug: string; prefix: string }
interface Contents extends Address {
  schema: number;
  repositoryId: string | null;
  highWater: number;
  tickets: number;
  attachments: number;
  missing: number;
}

const sidecars = ["-wal", "-shm", "-journal"];

// A normal workspace open can migrate, repair registration or create a manifest. Even a
// normal read-only WAL open can leave sidecars. None belongs in a restore preview.
function peek<T>(path: string, read: (db: DatabaseSync) => T): T {
  assertInTestSandbox(path);
  if (!existsSync(path)) throw new StapleError("not_found", `No file at ${path}.`);
  // Even a read-only WAL reader can create or rewrite shared memory after a crash.
  // Let SQLite rebuild it privately. Never publish these raw copies: the real safety
  // snapshot is taken through SQLite under the exclusive lock.
  const wal = path + "-wal";
  if (existsSync(wal)) {
    return staged(tmpdir(), temp => {
      const before = [path, wal].map(file => statSync(file, { bigint: true }));
      copyFileSync(path, temp, constants.COPYFILE_FICLONE);
      copyFileSync(wal, temp + "-wal", constants.COPYFILE_FICLONE);
      for (const [i, file] of [path, wal].entries()) {
        const after = statSync(file, { bigint: true });
        if (before[i]!.ino !== after.ino || before[i]!.mtimeNs !== after.mtimeNs) {
          throw new StapleError("conflict", `${path} changed while reading it. Retry after other writers finish.`);
        }
      }
      return readPeek(temp, read);
    });
  }
  return readPeek(path, read);
}

function readPeek<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = openSqlitePeek(path);
  try { return read(db); }
  finally { db.close(); }
}

function selected({ db, ws }: Selection): string {
  let path = db ?? (ws ? undefined : process.env.STAPLE_DB);
  if (!path && ws) {
    path = peek(Hub.hubPath(), hub => hub.prepare("SELECT path FROM workspaces WHERE slug=? OR prefix=?")
      .get(ws, ws.toUpperCase())?.path as string | undefined);
  } else if (!path) path = findWorkspaceDb(process.cwd()) ?? undefined;
  if (!path || !existsSync(path)) throw new StapleError("not_found", "No local workspace found. Use --ws or --db to select one.");
  assertInTestSandbox(path);
  return normalizePath(path);
}

function inspect(db: DatabaseSync, path: string): Contents {
  const check = db.prepare("PRAGMA quick_check").all();
  if (check.length !== 1 || check[0]?.quick_check !== "ok") {
    throw new StapleError("validation", `SQLite quick_check failed for ${path}. Choose an intact backup.`);
  }
  const schema = workspaceSchemaState(db);
  assertNotNewer(schema, WORKSPACE_TARGET, path);
  const table = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  if (schema.detection === "empty" || table("workspaces") ||
      !["meta", "document_revisions", "comments", "events", "relations"].every(table)) {
    throw new StapleError("validation", `${path} is not a Staple workspace database. Choose a workspace backup.`);
  }
  const meta = db.prepare("SELECT value FROM meta WHERE key=?");
  const slug = meta.get("slug")?.value, prefix = meta.get("prefix")?.value;
  if (typeof slug !== "string" || !slug || typeof prefix !== "string" || !prefix) {
    throw new StapleError("validation", `Workspace database ${path} is missing its slug or prefix.`);
  }
  const hasState = table("sync_state");
  const repositoryId = hasState ? readStoredRepositoryId(db) : null;
  const highWater = hasState
    ? Number(db.prepare("SELECT client_seq_high_water FROM sync_state WHERE id=1").get()?.client_seq_high_water ?? 0)
    : 0;
  if (repositoryId !== null && !isRepositoryId(repositoryId)) {
    throw new StapleError("validation", `Invalid workspace repository identity in ${path}.`);
  }
  const count = (sql: string) => Number(db.prepare(sql).get()?.n);
  // Ideas and the planning horizons also have rows in issues.
  const tickets = count(schema.current >= 20
    ? "SELECT count(*) n FROM issues WHERE kind <> 'idea' AND (kind <> 'milestone' OR plan_rank IS NULL)"
    : "SELECT count(*) n FROM issues");
  const attachments = schema.current >= 18 ? count("SELECT count(*) n FROM attachments") : 0;
  const missing = attachments ? count(`SELECT count(*) n FROM attachments a
    WHERE NOT EXISTS (SELECT 1 FROM attachment_bytes b WHERE b.sha256=a.sha256)`) : 0;
  return { slug, prefix, schema: schema.current, repositoryId, highWater, tickets, attachments, missing };
}

function protectWorkspace(path: string, file: string): void {
  const target = normalizePath(file);
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new StapleError("conflict", "Choose a backup file directly instead of a symbolic link.");
  }
  const stat = statSync(file, { throwIfNoEntry: false });
  for (const suffix of ["", ...sidecars]) {
    const candidate = path + suffix;
    const other = statSync(candidate, { throwIfNoEntry: false });
    if (target === normalizePath(candidate) || (stat && other && stat.dev === other.dev && stat.ino === other.ino)) {
      throw new StapleError("conflict", "Choose a backup file separate from the workspace database and its SQLite sidecars.");
    }
  }
}

function protectExport(path: string, file: string): void {
  protectWorkspace(path, file);
  const fold = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  const homes = [resolve(stapleHome()), normalizePath(stapleHome())].map(fold);
  for (const name of [resolve(file), normalizePath(file)].map(fold)) {
    if (name.split(sep).some(part => part === ".staple" || part === ".tasks") ||
        homes.some(home => name === home || name.startsWith(home + sep))) {
      throw new StapleError("conflict", "Choose a backup file outside .staple, .tasks and the Staple home.");
    }
  }
  protectWorkspace(Hub.hubPath(), file);
  for (const row of registry()) if (row.path) protectWorkspace(row.path, file);
}

function singleFile(file: string): void {
  if (sidecars.some(suffix => lstatSync(file + suffix, { throwIfNoEntry: false }))) {
    throw new StapleError("conflict", `${file} has SQLite sidecars. Choose a standalone file made by staple backup export.`);
  }
}

// A kill can leave a full private copy behind. Only reap our own marked
// directories, never a live owner, an unknown process or an unrelated file.
function reapCopies(parent: string) {
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    const match = /^\.backup-([1-9]\d*)-[a-zA-Z0-9]{6}$/.exec(entry.name);
    if (!match || !entry.isDirectory()) continue;
    try { process.kill(Number(match[1]), 0); continue; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue; }
    const dir = join(parent, entry.name);
    try {
      const allowed = [".owner", "workspace.db", ...sidecars.map(ext => "workspace.db" + ext)];
      if (readdirSync(dir, { withFileTypes: true }).some(child => !child.isFile() || !allowed.includes(child.name))) continue;
      if (readFileSync(join(dir, ".owner"), "utf8") === "staple workspace backup") rmSync(dir, { recursive: true });
    } catch { /* Another process may already have removed it. */ }
  }
}

function staged<T>(parent: string, action: (temp: string) => T): T {
  // SQLite derives permissions from the source. Keep even the unverified copy private.
  reapCopies(parent);
  const dir = mkdtempSync(join(parent, ".backup-" + process.pid + "-"));
  try {
    writeFileSync(join(dir, ".owner"), "staple workspace backup", { flag: "wx" });
    return action(join(dir, "workspace.db"));
  }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

// SQLite skips CHECK constraints on a file opened read-only. Verify our own
// private copies with a normal handle in query-only mode to include those too.
function verifyPrivateCopy(temp: string, label: string): Contents {
  const db = openSqlite(temp);
  try {
    db.exec("PRAGMA query_only=ON");
    return inspect(db, label);
  } finally { db.close(); }
}

function snapshot(db: DatabaseSync, file: string, version: number, force = false, exportPath?: string) {
  singleFile(file);
  return staged(dirname(file), temp => {
    db.prepare("VACUUM INTO ?").run(temp);
    const contents = verifyPrivateCopy(temp, file);
    if (contents.schema !== version) throw new StapleError("conflict", "The schema changed during backup. Retry the export.");
    const size = statSync(temp).size;
    if (exportPath) protectExport(exportPath, file);
    singleFile(file);
    const restricted = publish(temp, file, force);
    return { file, size, contents, restricted };
  });
}

export function exportWorkspace(file: string, options: Selection & { force?: boolean }) {
  const path = selected(options);
  protectExport(path, file);
  if (!options.force && existsSync(file)) {
    throw new StapleError("conflict", `${file} already exists. Choose another file or use --force to replace it.`);
  }
  const db = openSqlite(path, { readOnly: true });
  try { return snapshot(db, file, inspect(db, path).schema, options.force, path); }
  finally { db.close(); }
}

function requireOffline(...ids: Array<string | null | undefined>): void {
  for (const id of new Set(ids)) {
    if (id && readConnection(stapleHome(), id)) {
      throw new StapleError("conflict", `Repository ${id} is connected on this computer. Use staple cloud restore for shared history, or run staple cloud disconnect there first to restore on this computer only.`);
    }
  }
}

interface Registration extends Address { path: string; repository_id?: string | null }

function registry(): Registration[] {
  if (!existsSync(Hub.hubPath())) return [];
  return peek(Hub.hubPath(), hub => hub.prepare("SELECT * FROM workspaces").all() as unknown as Registration[]);
}

function newAddress(dir: string, source: Contents, rows: Registration[], manifestId?: string): Address {
  assertSafeWorkspaceTarget(dir);
  const layout = describeLayout(dir);
  if (layout.currentPresent || layout.legacyPresent || lstatSync(dirname(layout.currentPath), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new StapleError("conflict", `${dir} already has a workspace or a linked workspace folder. Choose another directory.`);
  }
  singleFile(layout.currentPath);
  const placeholder = manifestId && rows.find(row => !row.path && row.repository_id === manifestId);
  if (placeholder) return { slug: placeholder.slug, prefix: placeholder.prefix };
  const slug = slugify(basename(dir));
  if (rows.some(row => row.slug === slug)) {
    throw new StapleError("conflict", `The hub already has a workspace called ${slug}. Choose a folder with a different name.`);
  }
  const taken = rows.map(row => row.prefix);
  return { slug, prefix: taken.includes(source.prefix) ? firstFreePrefix(slug, taken) : source.prefix };
}

// Reserve all free suffixes before assigning collisions, including numbers kept
// by a promoted idea. One mapping per spelling keeps both copies in step.
function addressCopy(db: DatabaseSync, source: Contents, dest: Address): void {
  if (source.prefix !== dest.prefix) {
    const rows = db.prepare("SELECT id, identifier, plan_idea_number, plan_ticket_number FROM issues ORDER BY created_at,id").all();
    const numbers = new Set(rows.flatMap(row => [row.identifier, row.plan_idea_number, row.plan_ticket_number])
      .filter((value): value is string => typeof value === "string"));
    const moves = new Map<string, string>();
    for (const [kind, counter] of [["", "next_issue_number"], ["I-", "next_idea_number"]] as const) {
      const from = kind + source.prefix + "-", to = kind + dest.prefix + "-";
      let highest = 0;
      const collisions: string[] = [];
      for (const value of numbers) {
        const prefix = value.startsWith(from) ? from : to;
        if (!value.startsWith(prefix)) continue;
        const suffix = value.slice(prefix.length);
        highest = Math.max(highest, Number(/^\d+/.exec(suffix)?.[0] ?? 0));
        if (prefix === from) {
          if (numbers.has(to + suffix)) collisions.push(value);
          else moves.set(value, to + suffix);
        }
      }
      for (const value of collisions) moves.set(value, to + ++highest);
      db.prepare(`INSERT INTO meta VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value
        WHERE CAST(meta.value AS INTEGER) < CAST(excluded.value AS INTEGER)`).run(counter, String(highest + 1));
    }
    // Keep aliases for documents, but the destination hub never knew the old numbers.
    const move = (value: string | null) => value === null ? null : moves.get(value) ?? value;
    const kept = db.prepare("UPDATE issues SET plan_idea_number=?, plan_ticket_number=? WHERE id=?");
    for (const row of rows) {
      const id = String(row.id);
      const target = moves.get(String(row.identifier));
      if (target && moveIdentifier(db, id, target)) settleIdentifierMoves(db, 1);
      if (row.plan_idea_number || row.plan_ticket_number) {
        kept.run(move(row.plan_idea_number as string | null), move(row.plan_ticket_number as string | null), id);
      }
    }
  }
  const update = db.prepare("UPDATE meta SET value=? WHERE key=?");
  update.run(dest.slug, "slug");
  update.run(dest.prefix, "prefix");
}

function prepareReplacement(
  temp: string, path: string, address: Address, repositoryId: string, source: Contents, current: Contents | null, adopting: boolean,
): void {
  const db = openSqlite(temp);
  try {
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON");
    migrateWorkspace(db);
    tx(db, () => {
      // As in fork-id, discard cursors and sequence allocation (state), unsent/acknowledged
      // operations (outbox), deduplication (applied), server leases, devices and incoming
      // feed permissions. A restore can rewind even the SAME id, so drop the seed marker,
      // pending releases, surveys and other sync_* metadata too. The next seed is a join.
      clearRepositoryLog(db, repositoryId);
      // Machine-local meta also includes conflict details, withheld changes, blob
      // retry counts, attempt ownership and service capabilities, pending hub moves
      // and the service's prefix. Keep schema, workspace settings and revisions,
      // counters, identifier aliases and holders, plan, queue, inbox and run history.
      db.exec(`DELETE FROM meta WHERE key GLOB 'sync_*' OR key GLOB 'conflict_*'
        OR key GLOB 'withheld_*' OR key GLOB 'blob_miss:*'
        OR key IN ('setting:repository.prefix','service_orphan_end_reasons','attempts_seeded_here','identifier_moves_pending')`);
      // Join rebuilds versions and field provenance from content. Unlike a fork, a restore
      // can predate a deletion or resolution. Neither stale tombstones nor old conflicts
      // should suppress restored rows or let someone replay a choice against a new log.
      db.exec(`DELETE FROM sync_entity_versions; DELETE FROM sync_field_writes;
        DELETE FROM sync_conflicts; DELETE FROM sync_tombstones;`);
      addressCopy(db, source, address);
      writeStoredRepositoryId(db, repositoryId);
      // The device id lives in the home and survives disconnect. For a reused repository
      // id, rewinding even past compacted operations would reissue their deterministic
      // op ids and the service would silently discard new work as duplicates.
      // With only a manifest left, even the newest known position can be stale.
      // Reserve a microsecond timestamp for that identity only. SQLite INTEGER,
      // JS safe integers and the push validator all carry it exactly. The journal
      // orders numerically and compaction never lowers this singleton counter.
      const floor = Math.max(adopting ? Date.now() * 1000 : 0, source.repositoryId === repositoryId ? source.highWater : 0,
        current?.repositoryId === repositoryId ? current.highWater : 0);
      db.prepare("UPDATE sync_state SET client_seq_high_water=? WHERE id=1").run(floor);
      if (!isCheckoutBacked(path)) writeOriginHost(db, hostFingerprint());
    });
    // Same record upgrade as openWorkspace. Claims and attempts follow normal reopen rules.
    // Upgrading a legacy plan must not journal operations under a device from this home.
    bindJournal(db, null);
    new WorkspaceStore(db, address.slug, address.prefix).plan().upgradeRecords({ onOpen: true });
  } finally { db.close(); }
  const check = verifyPrivateCopy(temp, path);
  if (check.schema !== WORKSPACE_SCHEMA_VERSION || check.repositoryId !== repositoryId ||
      check.slug !== address.slug || check.prefix !== address.prefix) {
    throw new StapleError("conflict", "The prepared workspace failed verification. Nothing was replaced.");
  }
}

function saveCurrent(db: DatabaseSync, path: string, current: Contents, safety: string): void {
  const locked = inspect(db, path);
  requireOffline(locked.repositoryId);
  if (locked.repositoryId !== current.repositoryId || locked.highWater !== current.highWater ||
      locked.slug !== current.slug || locked.prefix !== current.prefix || locked.schema !== current.schema) {
    throw new StapleError("conflict", "The workspace changed during restore. Preview it again.");
  }
  mkdirSync(dirname(safety), { recursive: true, mode: 0o700 });
  // VACUUM cannot run inside a transaction. This second connection sees
  // exactly the last commit because main already holds the writer lock.
  const reader = openSqlite(path, { readOnly: true });
  try { snapshot(reader, safety, current.schema); }
  finally { reader.close(); }
}

export function restoreWorkspace(file: string, options: Selection & { into?: string; yes?: boolean }) {
  const dir = options.into ? resolve(options.into) : null;
  const path = dir ? currentDbPathFor(dir) : selected(options);
  assertInTestSandbox(path);
  protectWorkspace(path, file);
  singleFile(file);
  const original = statSync(file, { bigint: true });
  const source = peek(file, db => inspect(db, file));
  const readTarget = options.yes ? readPeek : peek;
  const current = dir ? null : readTarget(path, db => inspect(db, path));
  const manifestId = readWorkspaceManifest(path)?.repositoryId;
  requireOffline(manifestId, current?.repositoryId, source.repositoryId);
  const rows = registry();
  const address = current ? { slug: current.slug, prefix: current.prefix } : newAddress(dir!, source, rows, manifestId);
  // A checkout owns its tracked manifest. Never inherit the backup's identity in a
  // second workspace, even on a machine where that repository is disconnected.
  const repositoryId = manifestId ?? current?.repositoryId ?? randomUUID();
  const entries = rows.filter(row => row.path && existsSync(row.path)).map(row => ({
    path: normalizePath(row.path), repositoryId: readWorkspaceManifest(row.path)?.repositoryId ?? row.repository_id ?? null,
  }));
  const collision = findRepositoryIdCollisions([...entries, { path, repositoryId }]).find(c => c.repositoryId === repositoryId);
  if (collision) {
    throw new StapleError("conflict", `Two workspaces would share a repository identity: ${collision.paths.join(", ")}. Choose another destination.`);
  }
  const safety = current ? snapshotPathFor(path, current.schema, new Date()) : null;
  const adopting = !current && !!manifestId;
  const report = { adopting, file, modified: original.mtime.toISOString(), source, path, current, address, safety, preview: !options.yes };
  if (options.yes) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  staged(options.yes ? dirname(path) : tmpdir(), temp => {
    copyFileSync(file, temp, constants.COPYFILE_FICLONE);
    privateMode(temp);
    const copied = verifyPrivateCopy(temp, file);
    const after = statSync(file, { bigint: true });
    if (original.ino !== after.ino || original.mtimeNs !== after.mtimeNs) {
      throw new StapleError("conflict", "The backup changed during restore. Preview it again.");
    }
    requireOffline(copied.repositoryId);
    if (!options.yes) return;
    prepareReplacement(temp, path, address, repositoryId, copied, current, adopting);
    function install() {
      requireOffline(repositoryId, copied.repositoryId);
      const identityDir = workspaceIdentityDir(path);
      if (!manifestId) {
        mkdirSync(identityDir, { recursive: true, mode: 0o700 });
        writeFileSync(repositoryManifestPath(identityDir), renderRepositoryManifest({
          repositoryId, format: REPOSITORY_MANIFEST_FORMAT,
        }), { flag: "wx" });
      } else if (readWorkspaceManifest(path)?.repositoryId !== repositoryId) {
        throw new StapleError("conflict", "The repository identity changed. Preview the restore again.");
      }
      if (!current) publish(temp, path, false);
    }
    if (current && safety) {
      replaceWorkspaceContents(path, temp, db => {
        saveCurrent(db, path, current, safety);
        install();
      });
    } else {
      const hub = Hub.open();
      try {
        tx(hub.db, () => {
          const other = hub.findByRepositoryId(repositoryId);
          if (other?.path && existsSync(other.path)) {
            throw new StapleError("conflict", `Repository ${repositoryId} already has a workspace at ${other.path}.`);
          }
          const existing = hub.findBySlug(address.slug);
          if (existing?.path) throw new StapleError("conflict", `The hub already has a workspace called ${address.slug}.`);
          hub.register({ ...address, path, kind: "repo" });
          hub.recordRepositoryId(address.slug, repositoryId);
          writeAgentsGuide(dirname(path), address);
          writeWorkspaceGitignore(dirname(path));
          install();
        });
      } finally { hub.close(); }
    }
  });
  return report;
}
