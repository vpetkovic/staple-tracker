import { randomUUID } from "node:crypto";
import {
  closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync,
  mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { privateMode, publish } from "./backup-file.js";
import { createGuideFile, writeAgentsGuide } from "./agents-template.js";
import { readConnection } from "./cloud/connection.js";
import { openReadOnlyDb, tx } from "./db.js";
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
import { WORKSPACE_GITIGNORE_BODY, WORKSPACE_GITIGNORE_FILENAME } from "./workspace-gitignore.js";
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
  try {
    if (existsSync(path + "-wal")) db.exec("PRAGMA busy_timeout=5000");
    return read(db);
  }
  finally { db.close(); }
}

// Match Hub.get, including its slug ordering when a slug is also a prefix.
function byName(rows: Registration[], name: string) {
  return rows.find(row => row.slug === name || row.prefix === name.toUpperCase());
}

function selected({ db, ws }: Selection, rows?: Registration[]): string {
  let path = db ?? (ws ? undefined : process.env.STAPLE_DB);
  if (!path && ws) {
    path = byName(rows ?? registry(), ws)?.path;
  } else if (!path) path = findWorkspaceDb(process.cwd()) ?? undefined;
  if (!path) throw new StapleError("not_found", "No local workspace found. Use --ws or --db to select one.");
  assertInTestSandbox(path);
  return normalizePath(path);
}

function inspect(db: DatabaseSync, path: string): Contents {
  const check = db.prepare("PRAGMA quick_check").all();
  if (check.length !== 1 || check[0]?.quick_check !== "ok") {
    throw new StapleError("validation", `SQLite quick_check failed for ${path}.`);
  }
  const schema = workspaceSchemaState(db);
  assertNotNewer(schema, WORKSPACE_TARGET, path);
  const table = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  if (schema.detection === "empty" || table("workspaces") ||
      !["meta", "document_revisions", "comments", "events", "relations"].every(table)) {
    throw new StapleError("validation", `${path} is not a Staple workspace database.`);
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

const ownerMarker = "staple workspace backup";
const copyFiles = new Set(["workspace.db", ...sidecars.map(ext => "workspace.db" + ext)]);

// A kill between mkdtemp and the first copy can leave an empty directory or
// just a prefix of the marker. Only a complete marker vouches for data files.
function removeCopy(dir: string) {
  if (!lstatSync(dir).isDirectory()) return;
  const children = readdirSync(dir, { withFileTypes: true });
  if (children.length) {
    if (children.some(child => !child.isFile() || (child.name !== ".owner" && !copyFiles.has(child.name)))) return;
    const marker = join(dir, ".owner");
    const stat = lstatSync(marker, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > ownerMarker.length) return;
    const fd = openSync(marker, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const contents = readFileSync(fd, "utf8");
      if (!ownerMarker.startsWith(contents) || (children.length > 1 && contents !== ownerMarker)) return;
    } finally { closeSync(fd); }

    // Keep the marker until the last data file is gone, even if cleanup itself
    // is interrupted. Never recursively remove a file that arrived after the scan.
    for (const child of children) if (child.name !== ".owner") rmSync(join(dir, child.name));
    rmSync(marker);
  }
  rmdirSync(dir);
}

function reapCopies(parent: string) {
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    const match = /^\.backup-([1-9]\d*)-[a-zA-Z0-9]{6}$/.exec(entry.name);
    if (!match || !entry.isDirectory()) continue;
    try { process.kill(Number(match[1]), 0); continue; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue; }
    try { removeCopy(join(parent, entry.name)); }
    catch { /* Another process may already have removed it. */ }
  }
}

function staged<T>(parent: string, action: (temp: string) => T): T {
  // SQLite derives permissions from the source. Keep even the unverified copy private.
  reapCopies(parent);
  const dir = mkdtempSync(join(parent, ".backup-" + process.pid + "-"));
  try {
    writeFileSync(join(dir, ".owner"), ownerMarker, { flag: "wx" });
    return action(join(dir, "workspace.db"));
  }
  finally {
    // Publication or COMMIT may already have succeeded. A locked temp file
    // must never turn cleanup into a rollback of that completed workspace.
    try { removeCopy(dir); }
    catch { /* A later run can reap the marked directory. */ }
  }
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
  if (!existsSync(path)) throw new StapleError("not_found", `No workspace database at ${path}.`);
  protectExport(path, file);
  if (!options.force && existsSync(file)) {
    throw new StapleError("conflict", `${file} already exists. Choose another file or use --force to replace it.`);
  }
  const db = openReadOnlyDb(path);
  try {
    let schema: number;
    try { schema = inspect(db, path).schema; }
    catch (error) {
      if (error instanceof StapleError) throw error;
      throw new StapleError("conflict", `Cannot read the SQLite workspace at ${path}. ${String(error)}`);
    }
    return snapshot(db, file, schema, options.force, path);
  } finally { db.close(); }
}

function requireOffline(...ids: Array<string | null | undefined>): void {
  for (const id of new Set(ids)) {
    if (id && readConnection(stapleHome(), id)) {
      throw new StapleError("conflict", `Repository ${id} is connected on this computer. Use staple cloud restore for shared history, or run staple cloud disconnect there first to restore on this computer only.`);
    }
  }
}

interface Registration extends Address { path: string; kind: string; repository_id?: string | null }

function registry(): Registration[] {
  if (!existsSync(Hub.hubPath())) return [];
  return peek(Hub.hubPath(), hub => hub.prepare("SELECT * FROM workspaces ORDER BY slug").all() as unknown as Registration[]);
}

function newAddress(dir: string, source: Contents, rows: Registration[], manifestId?: string): Address {
  assertSafeWorkspaceTarget(dir);
  const layout = describeLayout(dir);
  if (lstatSync(layout.currentPath, { throwIfNoEntry: false }) || layout.legacyPresent || lstatSync(dirname(layout.currentPath), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new StapleError("conflict", `${dir} already has a workspace or a linked workspace folder. Choose another directory.`);
  }
  const missing = rows.find(row => row.path && normalizePath(row.path) === normalizePath(layout.currentPath));
  if (missing) return { slug: missing.slug, prefix: missing.prefix };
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
  temp: string, { path, address, repositoryId, source, current, adopting }: RestorePlan,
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
      // Even a present database may have just been reinitialized from a
      // surviving manifest, losing its position. Protect every reused identity.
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

function checkIdentity(rows: Registration[], path: string, repositoryId: string): void {
  const entries = rows.filter(row => row.path && existsSync(row.path)).map(row => {
    // An unrelated checkout can have a broken manifest. Its registration
    // still counts. The destination manifest itself is read strictly.
    let id = row.repository_id ?? null;
    try { id = readWorkspaceManifest(row.path)?.repositoryId ?? id; }
    catch { /* Keep the registered id. */ }
    return { path: normalizePath(row.path), repositoryId: id };
  });
  const collision = findRepositoryIdCollisions([...entries, { path: normalizePath(path), repositoryId }]).find(c => c.repositoryId === repositoryId);
  if (collision) {
    throw new StapleError("conflict", `Two workspaces would share a repository identity: ${collision.paths.join(", ")}. Choose another destination.`);
  }
}

const shellQuote = (name: string) => "'" + name.replaceAll("'", "'\\''") + "'";

function recoverySelector(path: string, rows: Registration[], registered?: Registration): string {
  if (!registered) return `--into ${shellQuote(dirname(dirname(path)))}`;
  // A slug can be shadowed by another workspace's prefix. Only the path
  // unambiguously identifies that workspace after moving the file aside.
  return byName(rows, registered.slug) === registered
    ? `--ws ${shellQuote(registered.slug)}` : `--db ${shellQuote(path)}`;
}

function readCurrent(path: string, file: string, confirmed: boolean, selector: string): Contents {
  // A live WAL and shared-memory pair can be read consistently through SQLite
  // during writes. For a lone WAL, rebuild the missing index on a private copy.
  const read = confirmed && existsSync(path + "-shm") ? readPeek : peek;
  try { return read(path, db => inspect(db, path)); }
  catch (error) {
    if (error instanceof StapleError && error.code !== "validation") throw error;
    const code = (error as {errcode?: number}).errcode;
    if (!(error instanceof StapleError) && code !== 11 && code !== 26 && code !== 1) throw error;
    throw new StapleError("conflict", `The workspace at ${path} is damaged. Stop writers and move the database and any -wal, -shm and -journal files aside together. ` +
      `Keep them for recovery. Then run staple backup restore ${shellQuote(file)} ${selector} --yes`);
  }
}

interface RestoreOptions extends Selection { into?: string; yes?: boolean }

function planRestore(file: string, options: RestoreOptions) {
  const dir = options.into ? resolve(options.into) : null;
  const rows = registry();
  const resolved = dir ? normalizePath(currentDbPathFor(dir)) : selected(options, rows);
  assertInTestSandbox(resolved);
  const registered = rows.find(row => row.path && normalizePath(row.path) === resolved);
  // Global identity directories are relative to the configured home. Keep
  // init's spelling of that path when the home itself is a symbolic link.
  const path = registered?.kind === "global" ? registered.path : resolved;
  const missing = !dir && !existsSync(path);
  protectWorkspace(path, file);
  singleFile(file);
  const original = statSync(file, { bigint: true, throwIfNoEntry: false });
  if (!original) throw new StapleError("not_found", `No backup file at ${file}.`);
  const source = peek(file, db => inspect(db, file));
  const current = dir || missing ? null : readCurrent(path, file, !!options.yes, recoverySelector(path, rows, registered));
  const manifestId = readWorkspaceManifest(path)?.repositoryId;
  const stored = current?.repositoryId ?? registered?.repository_id;
  if (manifestId && stored && manifestId !== stored) {
    throw new StapleError("conflict", `The repository manifest and the registered workspace at ${path} disagree. Check the destination first.`);
  }
  requireOffline(manifestId, stored, source.repositoryId);
  const destination = dir ? newAddress(dir, source, rows, manifestId) : current ?? registered;
  if (!destination) throw new StapleError("not_found", `No registered workspace at ${path}.`);
  const address = { slug: destination.slug, prefix: destination.prefix };
  const repositoryId = manifestId ?? stored ?? randomUUID();
  checkIdentity(rows, path, repositoryId);
  const safety = current ? snapshotPathFor(path, current.schema, new Date()) : null;
  const adopting = !!(manifestId ?? stored);
  const kind = registered?.kind ?? "repo";
  return { file, original, source, current, path, address, manifestId, repositoryId, safety, adopting, kind, missing };
}

type RestorePlan = ReturnType<typeof planRestore>;

function recheck(plan: RestorePlan): void {
  const {file, original, path, manifestId, repositoryId, source} = plan;
  singleFile(file);
  const after = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!after || original.dev !== after.dev || original.ino !== after.ino || original.size !== after.size ||
      original.ctimeNs !== after.ctimeNs || original.mtimeNs !== after.mtimeNs) {
    throw new StapleError("conflict", "The backup changed during restore. Preview it again.");
  }
  if (readWorkspaceManifest(path)?.repositoryId !== manifestId) {
    throw new StapleError("conflict", "The repository identity changed. Preview the restore again.");
  }
  requireOffline(repositoryId, source.repositoryId);
}

function saveCurrent(db: DatabaseSync, plan: RestorePlan): boolean {
  const {path, current, safety} = plan;
  recheck(plan);
  const locked = inspect(db, path);
  if (!current || !safety || locked.repositoryId !== current.repositoryId || locked.highWater !== current.highWater ||
      locked.slug !== current.slug || locked.prefix !== current.prefix || locked.schema !== current.schema) {
    throw new StapleError("conflict", "The workspace changed during restore. Preview it again.");
  }
  // A writer could have committed content since planning. Report exactly
  // what the second connection will snapshot while we hold the write lock.
  Object.assign(current, locked);
  checkIdentity(registry(), path, plan.repositoryId);
  mkdirSync(dirname(safety), { recursive: true, mode: 0o700 });
  // VACUUM cannot run inside a transaction. This second connection sees
  // exactly the last commit because main already holds the writer lock.
  const reader = openReadOnlyDb(path);
  try { return snapshot(reader, safety, current.schema).restricted; }
  finally { reader.close(); }
}

interface CreatedPaths { files: string[]; identityDir?: string }

function installManifest(plan: RestorePlan, created: CreatedPaths) {
  if (plan.manifestId) return;
  const dir = workspaceIdentityDir(plan.path);
  created.identityDir = mkdirSync(dir, { recursive: true, mode: 0o700 });
  const manifest = repositoryManifestPath(dir);
  writeFileSync(manifest, renderRepositoryManifest({
    repositoryId: plan.repositoryId, format: REPOSITORY_MANIFEST_FORMAT,
  }), { flag: "wx" });
  created.files.push(manifest);
}

function installExisting(plan: RestorePlan, temp: string, created: CreatedPaths): boolean {
  let restricted = true;
  replaceWorkspaceContents(plan.path, temp, db => {
    restricted = saveCurrent(db, plan);
  }, () => {
    recheck(plan);
    installManifest(plan, created);
  });
  return restricted;
}

// Called under the hub lock. Remember the previous row for a publication
// error, without undoing a concurrent registration or touching its file.
function registerDestination(hub: Hub, plan: RestorePlan) {
  const { path, address, repositoryId } = plan;
  const existing = hub.findBySlug(address.slug);
  if (plan.missing && (!existing?.path || existing.kind !== plan.kind)) {
    throw new StapleError("conflict", "The workspace registration changed. Preview the restore again.");
  }
  if (existing?.path && (normalizePath(existing.path) !== normalizePath(path) ||
      (existing.repositoryId && existing.repositoryId !== repositoryId))) {
    throw new StapleError("conflict", `The hub already has a workspace called ${address.slug}.`);
  }
  const other = hub.findByRepositoryId(repositoryId);
  if (other?.path && existsSync(other.path)) {
    throw new StapleError("conflict", `Repository ${repositoryId} already has a workspace at ${other.path}.`);
  }
  const optOut = hub.db.prepare("SELECT * FROM registry_optouts WHERE repository_id=?").get(repositoryId);
  hub.register({ ...address, path, kind: plan.kind });
  hub.recordRepositoryId(address.slug, repositoryId);
  return () => tx(hub.db, () => {
    const row = hub.findBySlug(address.slug);
    if (existsSync(path) || row?.path !== path || row.repositoryId !== repositoryId) return;
    if (existing) {
      hub.db.prepare("UPDATE workspaces SET path=?, last_seen_at=?, repository_id=? WHERE slug=?")
        .run(existing.path, existing.lastSeenAt, existing.repositoryId, address.slug);
    } else hub.db.prepare("DELETE FROM workspaces WHERE slug=?").run(address.slug);
    if (optOut) hub.db.prepare("INSERT OR IGNORE INTO registry_optouts(repository_id,slug,reason,created_at) VALUES(?,?,?,?)")
      .run(repositoryId, String(optOut.slug), String(optOut.reason), String(optOut.created_at));
  });
}

function prepareFolder(plan: RestorePlan, temp: string, created: CreatedPaths, moved: Map<string, string>) {
  const { path, address } = plan;
  const dir = dirname(path);
  // Global databases share their parent folder with every other global.
  if (plan.kind !== "global") {
    const guide = writeAgentsGuide(dir, address);
    if (guide.written) created.files.push(guide.path);
    const ignore = join(dir, WORKSPACE_GITIGNORE_FILENAME);
    if (createGuideFile(ignore, WORKSPACE_GITIGNORE_BODY)) created.files.push(ignore);
  }
  recheck(plan);
  installManifest(plan, created);
  // A lost database can leave a journal that belongs to its former file.
  // Move these aside only after registration is locked and before publishing.
  if (lstatSync(path, { throwIfNoEntry: false })) throw new StapleError("conflict", `${path} already exists.`);
  for (const suffix of sidecars) {
    const old = path + suffix;
    const stat = lstatSync(old, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile()) throw new StapleError("conflict", `Move ${old} aside before restoring. It is not a regular file.`);
    const saved = temp + suffix;
    renameSync(old, saved);
    moved.set(old, saved);
  }
}

function installNew(plan: RestorePlan, temp: string, created: CreatedPaths): boolean {
  const {path, repositoryId} = plan;
  const hub = Hub.open();
  const moved = new Map<string, string>();
  try {
    // Make the hub row durable before the file becomes visible. A kill between
    // the two leaves a missing-file registration, which --into can take over.
    // After publication even a caller using --ws can open the complete result.
    const undoRegistration = tx(hub.db, () => {
      recheck(plan);
      const undo = registerDestination(hub, plan);
      prepareFolder(plan, temp, created, moved);
      return undo;
    });
    try {
      recheck({ ...plan, manifestId: repositoryId });
      singleFile(path);
      return publish(temp, path, false);
    } catch (error) {
      undoRegistration();
      throw error;
    }
  } catch (error) {
    if (!existsSync(path)) for (const [old, saved] of moved) renameSync(saved, old);
    throw error;
  } finally { hub.close(); }
}

function removeEmptyParents(dir: string, first: string) {
  for (;;) {
    try { rmdirSync(dir); }
    catch { return; } // Never remove a file or directory a concurrent creator owns.
    if (dir === first || dirname(dir) === dir) return;
    dir = dirname(dir);
  }
}

export function restoreWorkspace(file: string, options: RestoreOptions) {
  const plan = planRestore(file, options);
  const { original, repositoryId, manifestId, missing, kind, ...details } = plan;
  const parent = options.yes ? dirname(plan.path) : tmpdir();
  const first = options.yes ? mkdirSync(parent, { recursive: true, mode: 0o700 }) : undefined;
  const created: CreatedPaths = { files: [] };
  try {
    const restricted = staged(parent, temp => {
      copyFileSync(file, temp, constants.COPYFILE_FICLONE);
      privateMode(temp);
      verifyPrivateCopy(temp, file);
      recheck(plan);
      if (!options.yes) return true;
      prepareReplacement(temp, plan);
      return plan.current ? installExisting(plan, temp, created) : installNew(plan, temp, created);
    });
    return { ...details, restricted, preview: !options.yes, modified: original.mtime.toISOString() };
  } catch (error) {
    for (const name of created.files.reverse()) rmSync(name, { force: true });
    if (created.identityDir) removeEmptyParents(workspaceIdentityDir(plan.path), created.identityDir);
    if (first) removeEmptyParents(parent, first);
    throw error;
  }
}
