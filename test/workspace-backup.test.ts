import { createHash } from "node:crypto";
import { serialize } from "node:v8";
import { toWireEnvelope } from "../src/core/cloud/wire.js";
import { pairKeyOf } from "../src/core/coordination/overlap.js";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forkRepositoryId, assertOwnHost, readOriginHost, readStoredRepositoryId, readWorkspaceManifest } from "../src/core/repo-identity.js";
import { seedModeOf, seedOwed, seedRepository } from "../src/core/cloud/seed.js";
import { bindJournal, deriveOpId } from "../src/core/journal.js";
import { Hub } from "../src/core/hub.js";
import { WORKSPACE_SCHEMA_VERSION, workspaceSchemaState } from "../src/core/schema.js";
import { exportWorkspace, restoreWorkspace } from "../src/core/workspace-backup.js";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { FIXTURES, fixturePath } from "./fixtures/schema/support.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { directCliNodeArgs } from "./fixtures/test-bundles.js";

const OFFLINE_PRELOAD = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "backup-offline-preload.mjs");

let root: string, home: string, path: string, backup: string, id: string, ticket: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "workspace-backup-"));
  home = join(root, "home");
  vi.stubEnv("STAPLE_HOME", home);
  backup = join(root, "A person's backup.db");
  const ws = initWorkspace({ dir: join(root, "garden") });
  path = ws.dbPath;
  id = readStoredRepositoryId(ws.store.db)!;
  ticket = ws.store.createIssue({ title: "Plant herbs" }).identifier;
  ws.store.db.close();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function cli(...args: string[]) {
  return run("", "backup", ...args);
}

function run(hook: string, ...args: string[]) {
  const nodeArgs = ["--import", OFFLINE_PRELOAD];
  if (hook) nodeArgs.push("--import", "data:text/javascript," + encodeURIComponent(hook));
  const argv = directCliNodeArgs([...args, "--db", path], nodeArgs);
  const result = spawnSync(process.execPath, argv, { cwd: root, encoding: "utf8", env: { ...process.env, STAPLE_HOME: home } });
  if (result.error) throw result.error;
  expect(result.status).not.toBe(97);
  return result;
}

async function cliAsync(...args: string[]) {
  const argv = directCliNodeArgs(["backup", ...args, "--db", path], ["--import", OFFLINE_PRELOAD]);
  const result = await spawnAsync(process.execPath, argv, { cwd: root, encoding: "utf8", env: { ...process.env, STAPLE_HOME: home } });
  expect(result.status).not.toBe(97);
  return result;
}

function save() {
  const result = cli("export", backup);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

/** Fast in-process export when creating a backup fixture for restore/crash/refusal tests. */
function saveSetup() {
  exportWorkspace(backup, { db: path });
}

function restore(...args: string[]) {
  const result = cli("restore", backup, "--yes", ...args);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

it("exports live WAL commits, documents, an idea plan and both sizes of attachment offline", () => {
  const { store } = openWorkspace(path);
  store.db.exec("PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)");
  const issue = store.createIssue({ title: "Pick basil" });
  store.putDocument(issue.id, "recipe", "Fresh leaves\n");
  const page = store.pages().putPage("herbs", "Coriander");
  store.pages().linkPage(page.id, issue.id, { mode: "pinned" });
  const idea = store.plan().capture({ title: "More herbs", plan: READY_PLAN }, "gardener");
  const plan = store.plan().detail(idea.id).plan;
  const files = [Buffer.from([0, 255, 37]), Buffer.alloc(300_000, 42)].map((bytes) => ({
    bytes, id: store.attachFile(issue.id, { filename: "sample.bin", bytes, author: "gardener" }).id,
  }));
  expect(statSync(path + "-wal").size).toBeGreaterThan(0);
  try {
    const report = save();
    expect(report).toContain(backup);
    expect(report).toMatch(/2 attachments/);
    expect(report).toMatch(/private/);
    if (process.platform !== "win32") expect(statSync(backup).mode & 0o777).toBe(0o600);
    for (const ext of ["-wal", "-shm"]) expect(existsSync(backup + ext)).toBe(false);
    store.putDocument(issue.id, "recipe", "Changed");
  } finally { store.db.close(); }
  const saved = readFileSync(backup);
  restore();
  expect(readFileSync(backup).equals(saved)).toBe(true);
  const restored = openWorkspace(path).store;
  try {
    expect(restored.getIssue(issue.id).title).toBe(issue.title);
    expect(restored.getDocument(issue.id, "recipe").body).toBe("Fresh leaves\n");
    expect(restored.pages().searchPages("coriander").pages).toMatchObject([{ id: page.id }]);
    expect(restored.pages().listIssuePages(issue.id)).toMatchObject([{ pinnedRevisionId: page.revisionId }]);
    expect(restored.plan().detail(idea.id).plan).toEqual(plan);
    for (const file of files) expect(restored.readFile(file.id).bytes.equals(file.bytes)).toBe(true);
  } finally { restored.db.close(); }
});

it("requires a person and explicit replacement, and protects the workspace and its sidecars through symlinks", () => {
  expect(cli("export", backup, "--agent", "bot").stderr).toMatch(/person/);
  expect(existsSync(backup)).toBe(false);
  writeFileSync(backup, "keep");
  expect(cli("export", backup).stderr).toContain("--force");
  expect(readFileSync(backup, "utf8")).toBe("keep");
  expect(cli("export", backup, "--force").status).toBe(0);
  if (process.platform !== "win32") expect(statSync(backup).mode & 0o777).toBe(0o600);
  expect(cli("restore", backup, "--yes", "--agent", "bot").stderr).toMatch(/person/);
  const alias = join(root, "alias");
  if (process.platform !== "win32") symlinkSync(path, alias);
  for (const file of [path, ...(existsSync(alias) ? [alias] : []), path + "-wal", path + "-shm", path + "-journal"]) {
    expect(cli("export", file, "--force").status).not.toBe(0);
  }
  if (existsSync(alias)) expect(cli("restore", alias, "--yes").status).not.toBe(0);
});

it("previews without writes and produces a usable pre-restore snapshot including committed WAL data", () => {
  saveSetup();
  const { store } = openWorkspace(path);
  const later = store.createIssue({ title: "Water plants" });
  // Simulate a crash by keeping the uncheckpointed main file and WAL together.
  const main = readFileSync(path), wal = readFileSync(path + "-wal"), shm = readFileSync(path + "-shm");
  store.db.close();
  writeFileSync(path, main);
  writeFileSync(path + "-wal", wal);
  writeFileSync(path + "-shm", shm);
  const files = readdirSync(root, { recursive: true });
  const preview = cli("restore", backup);
  expect(preview.status).toBe(2);
  for (const word of [backup, "schema", "1 ticket", "2 tickets", "snapshots", "sync", "--yes"]) expect(preview.stdout).toContain(word);
  expect(readdirSync(root, { recursive: true })).toEqual(files);
  expect(readFileSync(path).equals(main)).toBe(true);
  expect(readFileSync(path + "-wal").equals(wal)).toBe(true);
  expect(readFileSync(path + "-shm").equals(shm)).toBe(true);
  const report = restore();
  for (const ext of ["-wal", "-shm"]) expect(existsSync(path + ext)).toBe(false);
  const dir = join(dirname(path), "snapshots");
  expect(readdirSync(dir)).toHaveLength(1);
  backup = join(dir, readdirSync(dir)[0]!);
  expect(report).toContain(backup);
  const first = openWorkspace(path).store;
  expect(() => first.getIssue(later.id)).toThrow();
  first.db.close();
  restore();
  const second = openWorkspace(path).store;
  expect(second.getIssue(later.id).title).toBe(later.title);
  second.db.close();
});

it("admits a long-lived WAL reader but refuses an active writer before taking a snapshot", () => {
  saveSetup();
  const { store } = openWorkspace(path);
  try {
    store.db.exec("BEGIN IMMEDIATE");
    expect(cli("restore", backup, "--yes").stderr).toMatch(/busy/i);
    expect(existsSync(join(dirname(path), "snapshots"))).toBe(false);
    store.db.exec("ROLLBACK");
    store.createIssue({ title: "Later" });
    const query = store.db.prepare("SELECT count(*) n FROM issues");
    const old = Number(query.get()!.n);
    restore();
    expect(Number(query.get()!.n)).toBe(old - 1);
    store.createIssue({ title: "After restore" });
    expect(Number(query.get()!.n)).toBe(old);
  } finally { store.db.close(); }
});

it.each(["corrupt", "hub", "future"])("refuses %s input without touching the destination", (kind) => {
  if (kind === "corrupt") writeFileSync(backup, "broken");
  if (kind === "hub") copyFileSync(Hub.hubPath(), backup);
  if (kind === "future") {
    saveSetup();
    const db = new DatabaseSync(backup);
    db.exec("UPDATE meta SET value='99999' WHERE key='schema_version'");
    db.close();
  }
  const current = readFileSync(path), original = readFileSync(backup);
  const result = cli("restore", backup, "--yes");
  expect(result.status).toBe(4);
  expect(result.stderr).toMatch(kind === "future" ? /newer version of staple/ : /SQLite|workspace database/);
  expect(readFileSync(path).equals(current)).toBe(true);
  expect(readFileSync(backup).equals(original)).toBe(true);
  expect(existsSync(join(dirname(path), "snapshots"))).toBe(false);
});

it("refuses a local connection for either repository even when the other one is disconnected", () => {
  const other = initWorkspace({ dir: join(root, "other") });
  const otherId = readStoredRepositoryId(other.store.db)!;
  other.store.db.close();
  mkdirSync(join(home, "cloud"));
  for (const repositoryId of [id, otherId]) {
    const connection = join(home, "cloud", repositoryId + ".json");
    writeFileSync(connection, JSON.stringify({
      schemaVersion: 1, repositoryId, endpoint: "https://example.org", deviceId: "test",
      credentialMechanism: "file", label: "test", connectedAt: new Date().toISOString(), auto: true, protocol: 5,
    }));
    const old = path;
    expect(cli("export", backup, "--force").status).toBe(0);
    path = other.dbPath;
    expect(cli("restore", backup, "--yes").stderr).toMatch(/cloud restore.*cloud disconnect/s);
    path = old;
    rmSync(connection);
  }
});

// A known position above the clock floor must still win. Keep it in the
// exact integer range, with headroom for the next seed.
const aboveClock = 4_000_000_000_000_000;

it("clears the previous device's log and seed marker, and binds only a non-checkout to this host", () => {
  const db = new DatabaseSync(path);
  db.exec(`
    UPDATE sync_state SET cursor='10', epoch=2, client_seq_high_water=17, origin_host='another machine';
    INSERT INTO sync_applied VALUES ('op',1,'yesterday');
    INSERT INTO sync_outbox (op_id,client_seq,entity,entity_id,verb,payload,created_at) VALUES ('op',17,'issue','t','create','{}','yesterday');
    INSERT INTO sync_devices (device_id) VALUES ('old');
    INSERT INTO sync_leases (entity_id,fencing_token,holder,server_expires_at,acquired_at) VALUES ('t',5,'bot','tomorrow','yesterday');
    INSERT INTO sync_field_writes (entity,entity_id,field,base_version,written_at) VALUES ('issue','t','title',3,'yesterday');
    INSERT INTO sync_entity_versions VALUES ('issue','t',3);
    INSERT INTO sync_conflicts (id,entity,entity_id,field,detected_at) VALUES ('c','issue','t','title','yesterday');
    INSERT INTO sync_tombstones (entity,entity_id,deleted_at) VALUES ('issue','t','yesterday');
    INSERT INTO meta VALUES ('sync_seed','{"repositoryId":"${id}"}'), ('sync_lease_releases_owed','[]');
  `);
  expect(() => assertOwnHost(db)).toThrow();
  db.close();
  saveSetup();
  // The device id survives disconnect. Sequences consumed AFTER export cannot be reused.
  const newer = new DatabaseSync(path);
  newer.prepare("UPDATE sync_state SET client_seq_high_water=?").run(aboveClock + 35);
  newer.close();
  restoreWorkspace(backup, { db: path, yes: true });
  const restored = openWorkspace(path).store;
  try {
    expect(readStoredRepositoryId(restored.db)).toBe(id);
    expect(readOriginHost(restored.db)).toBeTruthy();
    assertOwnHost(restored.db);
    expect(seedModeOf(restored.db)).toBe("join");
    expect(seedOwed(restored.db, id)).toBe(true);
    expect(restored.db.prepare("SELECT client_seq_high_water FROM sync_state").get()).toEqual({ client_seq_high_water: aboveClock + 35 });
    for (const name of ["applied", "outbox", "devices", "leases", "field_writes", "entity_versions", "conflicts", "tombstones"]) {
      expect(restored.db.prepare(`SELECT * FROM sync_${name}`).all(), name).toEqual([]);
    }
    expect(restored.db.prepare("SELECT * FROM meta WHERE key GLOB 'sync_*'").all()).toEqual([]);
    const issue = restored.getIssue(ticket);
    expect(issue.title).toBe("Plant herbs");
    const seed = seedRepository(restored.db, bindJournal(restored.db, "local-device"), {
      repositoryId: id, maxOpBytes: 512 * 1024,
      survey: { epoch: 2, cutoffSeq: 0, tailCursor: "0", entities: [], pages: 1 },
    });
    expect(seed?.mode).toBe("join");
    expect(restored.db.prepare("SELECT min(client_seq) n FROM sync_outbox").get()).toEqual({ n: aboveClock + 36 });
    expect(restored.db.prepare("SELECT verb FROM sync_outbox WHERE entity='issue' AND entity_id=?").get(issue.id)).toMatchObject({ verb: "create" });
  } finally { restored.db.close(); }
  mkdirSync(join(root, "garden", ".git"));
  restore();
  const checkout = openWorkspace(path).store;
  expect(readOriginHost(checkout.db)).toBeNull();
  checkout.db.close();
});

it("keeps the destination manifest and hub address when restoring over a different workspace", () => {
  saveSetup();
  const other = initWorkspace({ dir: join(root, "other") });
  path = other.dbPath;
  const original = readWorkspaceManifest(path)!;
  other.store.db.close();
  restoreWorkspace(backup, { db: path, yes: true });
  expect(readWorkspaceManifest(path)).toEqual(original);
  const restored = openWorkspace(path).store;
  expect(readStoredRepositoryId(restored.db)).toBe(original.repositoryId);
  expect(restored.getIssue(ticket.replace("GAR-", "OTH-")).title).toBe("Plant herbs");
  expect(restored.slug).toBe("other");
  restored.db.close();
});

it("restores into a new directory with a fresh identity, guide, ignore file and independent hub registration", () => {
  saveSetup();
  const dir = join(root, "copy");
  const dest = join(dir, ".staple", "staple.db");
  expect(cli("restore", backup, "--into", dir).status).toBe(2);
  expect(existsSync(dir)).toBe(false);
  restore("--into", dir);
  for (const file of ["AGENTS.md", ".gitignore", "repository.json"]) expect(existsSync(join(dirname(dest), file))).toBe(true);
  const copy = openWorkspace(dest).store;
  const newId = readWorkspaceManifest(dest)!.repositoryId;
  expect(newId).not.toBe(id);
  expect(readStoredRepositoryId(copy.db)).toBe(newId);
  expect(copy.getIssue(ticket.replace("GAR-", "COP-")).title).toBe("Plant herbs");
  copy.db.close();
  const hub = Hub.openReadOnly();
  expect(hub.get("garden")?.path).toBe(path);
  expect(hub.get("copy")).toMatchObject({ path: dest, repositoryId: newId, prefix: "COP" });
  hub.close();
  expect(cli("restore", backup, "--into", dir, "--yes").stderr).toMatch(/already/);
});

it("migrates an old workspace on the replacement only", () => {
  vi.stubEnv("STAPLE_DEVICE_ID", "local-device");
  copyFileSync(fixturePath(FIXTURES.workspaceV1), backup);
  const original = readFileSync(backup);
  restoreWorkspace(backup, { db: path, yes: true });
  expect(readFileSync(backup).equals(original)).toBe(true);
  const db = new DatabaseSync(path, { readOnly: true });
  expect(workspaceSchemaState(db).current).toBe(WORKSPACE_SCHEMA_VERSION);
  expect(db.prepare("SELECT * FROM sync_outbox").all()).toEqual([]);
  expect(db.prepare("SELECT title FROM issues WHERE id='iss-legacy-1'").get()).toEqual({ title: "Existing work" });
  db.close();
});

it("reports attachment metadata whose bytes are absent from this computer and excludes driver logs", () => {
  const { store } = openWorkspace(path);
  store.attachFile(ticket, { filename: "notes.txt", bytes: Buffer.from("notes"), author: "gardener" });
  store.db.exec("DELETE FROM attachment_bytes");
  store.db.close();
  const report = save();
  expect(report).toMatch(/1 .*missing|1 .*without bytes/);
  expect(report).toMatch(/run logs/);
});

function peer(script: string) {
  return spawn(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    ${script}
  `, path], { cwd: root, stdio: ["ignore", "ignore", "inherit", "ipc"] });
}

it("a process paused before its first read writes into the restored database alongside a new writer", async () => {
  saveSetup();
  const inode = statSync(path, { bigint: true }).ino;
  const p = peer(`
    process.send("opened");
    process.on("message", () => {
      db.exec("PRAGMA journal_mode=WAL");
      const put = db.prepare("INSERT INTO meta VALUES (?, 'yes')");
      for (let i=0; i<150; i++) put.run("late-" + i);
      db.close();
      process.disconnect();
    });
  `);
  try {
    await once(p, "message");
    restore();
    const other = new DatabaseSync(path);
    try {
      other.exec("PRAGMA journal_mode=WAL; INSERT INTO meta VALUES ('early', 'yes')");
      p.send("continue");
      expect((await once(p, "exit"))[0]).toBe(0);
      expect(statSync(path, { bigint: true }).ino).toBe(inode);
      expect(other.prepare("SELECT count(*) n FROM meta WHERE key='early' OR key LIKE 'late-%'").get()?.n).toBe(151);
      expect(other.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
    } finally { other.close(); }
  } finally { p.kill(); }
});

it("every acknowledged concurrent write survives repeated restores in the workspace or a safety snapshot", async () => {
  saveSetup();
  const ack = join(root, "ack");
  const p = peer(`
    const fs = require("node:fs");
    db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL");
    let n = 0;
    const put = db.prepare("INSERT INTO meta VALUES (?, 'yes')");
    function write() {
      put.run("writer-" + ++n);
      fs.appendFileSync(${JSON.stringify(ack)}, n + "\\n");
    }
    write();
    process.send("writing");
    const timer = setInterval(write, 8);
    process.on("message", () => { clearInterval(timer); db.close(); process.disconnect(); });
  `);
  try {
    await once(p, "message");
    for (let i=0;i<6;i++) restore();
    p.send("stop");
    expect((await once(p, "exit"))[0]).toBe(0);
    const snapshots = join(dirname(path), "snapshots");
    const names = readdirSync(snapshots);
    expect(names).toHaveLength(6);
    const seen: number[] = [];
    for (const file of [path, ...names.map(n => join(snapshots, n))]) {
      const db = new DatabaseSync(file);
      expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      for (const { key } of db.prepare("SELECT key FROM meta WHERE key LIKE 'writer-%'").all()) seen.push(Number(String(key).slice(7)));
      db.close();
    }
    expect(seen.length).toBeGreaterThan(6);
    expect(seen.sort((a,b) => a-b)).toEqual(readFileSync(ack, "utf8").trim().split("\n").map(Number));
  } finally { p.kill(); }
}, 45_000);

it("preview of a crashed workspace with a lone WAL leaves the folder untouched", () => {
  saveSetup();
  const { store } = openWorkspace(path);
  store.createIssue({ title: "Only in the log" });
  const main = readFileSync(path), wal = readFileSync(path + "-wal");
  store.db.close();
  writeFileSync(path, main);
  writeFileSync(path + "-wal", wal);
  const preview = cli("restore", backup);
  expect(preview.stdout).toContain("2 tickets");
  expect(existsSync(path + "-shm")).toBe(false);
  restore();
  expect(existsSync(path + "-wal")).toBe(false);
});

it("refuses a clone whose manifest belongs to a live workspace on this computer", () => {
  saveSetup();
  const clone = join(root, "clone");
  mkdirSync(join(clone, ".staple"), { recursive: true });
  copyFileSync(join(dirname(path), "repository.json"), join(clone, ".staple", "repository.json"));
  expect(cli("restore", backup, "--into", clone, "--yes").stderr).toMatch(/share a repository identity/);
  expect(existsSync(join(clone, ".staple", "staple.db"))).toBe(false);
});

it("refuses a readable SQLite file that fails quick_check before touching the target", () => {
  saveSetup();
  const db = new DatabaseSync(backup);
  db.exec("CREATE TABLE damaged (n INTEGER CHECK(n>0)); PRAGMA ignore_check_constraints=ON; INSERT INTO damaged VALUES(0)");
  db.close();
  const original = readFileSync(path);
  expect(cli("restore", backup).stderr).toMatch(/quick_check/);
  expect(cli("restore", backup, "--yes").stderr).toMatch(/quick_check/);
  expect(readFileSync(path).equals(original)).toBe(true);
  expect(existsSync(join(dirname(path), "snapshots"))).toBe(false);
});

it("does not swap if the safety snapshot cannot be saved", () => {
  saveSetup();
  const { store } = openWorkspace(path);
  const after = store.createIssue({ title: "Keep this change" });
  store.db.close();
  const folder = join(dirname(path), "snapshots");
  writeFileSync(folder, "occupied");
  expect(cli("restore", backup, "--yes").status).not.toBe(0);
  expect(readFileSync(folder, "utf8")).toBe("occupied");
  const kept = openWorkspace(path).store;
  expect(kept.getIssue(after.id).title).toBe(after.title);
  kept.db.close();
  expect(readdirSync(dirname(path)).some(file => file.startsWith(".backup-"))).toBe(false);
});

it("on a fresh computer keeps the free prefix and creates no home until confirmation", () => {
  saveSetup();
  home = join(root, "new-home");
  vi.stubEnv("STAPLE_HOME", home);
  const dir = join(root, "new-folder");
  const preview = cli("restore", backup, "--into", dir, "--json");
  expect(preview.status).toBe(2);
  expect(JSON.parse(preview.stdout)).toMatchObject({
    preview: true, current: null, safety: null, address: { slug: "new-folder", prefix: "GAR" },
  });
  expect(existsSync(home)).toBe(false);
  restore("--into", dir);
  const hub = Hub.openReadOnly();
  const dest = hub.get("GAR")!;
  hub.close();
  expect(dest.slug).toBe("new-folder");
  expect(dest.repositoryId).not.toBe(id);
  const copy = openWorkspace(dest.path).store;
  expect(copy.getIssue(ticket).title).toBe("Plant herbs");
  expect(readStoredRepositoryId(copy.db)).toBe(dest.repositoryId);
  assertOwnHost(copy.db);
  copy.db.close();
});

// Intercept SQLite at the public driver boundary in a real CLI child. Leave the
// production path alone, including all of its filesystem and transaction handling.
function onSql(pattern: RegExp, action: string, before = false, capture?: string) {
  return `
    import { DatabaseSync, StatementSync } from 'node:sqlite';
    import fs from 'node:fs';
    const paths = new WeakMap();
    const prepare = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function(sql) {
      const statement = prepare.call(this, sql);
      paths.set(statement, this);
      return statement;
    };
    let attached = false;
    for (const [proto, name] of [[DatabaseSync.prototype,'exec'], [StatementSync.prototype,'run'],
        [StatementSync.prototype,'all'], [StatementSync.prototype,'get']]) {
      const original = proto[name];
      proto[name] = function(...args) {
        const sql = (name === "exec" ? args[0] : this.sourceSQL).trim();
        const db = paths.get(this) ?? this;
        if (/^ATTACH/i.test(sql)) {
          attached = true;
          if (${!!capture}) fs.copyFileSync(args[0], ${JSON.stringify(capture ?? "")});
        }
        const hit = attached && ${pattern}.test(sql);
        if (hit && ${before}) { ${action} }
        const result = original.apply(this, args);
        if (hit && !${before}) { ${action} }
        return result;
      };
    }
  `;
}

it("keeps the writer lock through the safety snapshot and the last row until commit", () => {
  saveSetup();
  const probe = join(root, "probes");
  const result = run(onSql(/^(VACUUM INTO|DROP TABLE|PRAGMA main\.quick_check)/i, `
    const other = new DatabaseSync(${JSON.stringify(path)});
    try {
      other.exec("BEGIN IMMEDIATE");
      process.exit(98);
    } catch (err) {
      if (err.errcode !== 5) throw err;
      fs.appendFileSync(${JSON.stringify(probe)}, sql.split(" ")[0] + "\\n");
    } finally { other.close(); }
  `), "backup", "restore", backup, "--yes");
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(probe, "utf8")).toMatch(/VACUUM[\s\S]*DROP[\s\S]*PRAGMA/);
});

it("copies generated columns, rowids, without-rowid keys, autoincrement, views, triggers and version stamps", () => {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE extra(a INTEGER, b GENERATED ALWAYS AS (a*2) STORED);
    CREATE INDEX extra_a ON extra(a);
    INSERT INTO extra(rowid,a) VALUES(71,4);
    CREATE TABLE strict_key(k TEXT PRIMARY KEY) WITHOUT ROWID;
    INSERT INTO strict_key VALUES('test');
    CREATE VIEW twice AS SELECT b FROM extra;
    CREATE TRIGGER extra_insert AFTER INSERT ON extra BEGIN INSERT INTO strict_key VALUES(new.a); END;
    CREATE TABLE counter(id INTEGER PRIMARY KEY AUTOINCREMENT);
    INSERT INTO counter VALUES(100);
    DELETE FROM counter;
    PRAGMA application_id=473; PRAGMA user_version=72;`);
  db.close();
  saveSetup();
  const original = new DatabaseSync(backup);
  original.exec("UPDATE extra SET rowid=129");
  original.close();
  const current = new DatabaseSync(path);
  current.exec("DROP VIEW twice; DROP TABLE extra; PRAGMA application_id=0; PRAGMA user_version=0");
  current.close();
  restoreWorkspace(backup, { db: path, yes: true });
  const check = new DatabaseSync(path);
  try {
    expect(check.prepare("SELECT rowid,b FROM extra").get()).toEqual({ rowid: 129, b: 8 });
    expect(check.prepare("SELECT * FROM twice").get()?.b).toBe(8);
    check.exec("INSERT INTO extra(a) VALUES(10)");
    expect(check.prepare("SELECT count(*) n FROM strict_key").get()?.n).toBe(2);
    expect(check.prepare("INSERT INTO counter DEFAULT VALUES").run().lastInsertRowid).toBe(101);
    expect(check.prepare("PRAGMA application_id").get()?.application_id).toBe(473);
    expect(check.prepare("PRAGMA user_version").get()?.user_version).toBe(72);
  } finally { check.close(); }
});

const references = [
  "foreign_relations.other_repository_id", "milestone_checkpoint_links.repository_id", "milestone_refs.repository_id",
  "milestone_streams.repository_id", "overlap_decisions.other_repository_id", "source_verdicts.source_repository_id",
];

it.each(["fork", "restore"])("%s rewrites every local repository reference and keeps foreign references", mode => {
  const db = new DatabaseSync(path);
  const columns = db.prepare(`SELECT t.name || '.' || c.name AS col FROM pragma_table_list t, pragma_table_info(t.name) c
    WHERE t.schema='main' AND c.name GLOB '*repository_id' ORDER BY col`).all();
  expect(columns.map(c => c.col)).toEqual([...references, "sync_state.repository_id"]);
  const issue = String(db.prepare("SELECT id FROM issues WHERE identifier=?").get(ticket)!.id);
  for (const repo of [id, "elsewhere"]) {
    db.exec(`
      INSERT INTO milestone_refs VALUES('${issue}','${repo}','peer','REF',NULL,1,'a','now',NULL);
      INSERT INTO milestone_streams VALUES('${issue}','${repo}','s','workspace','${repo}',NULL,NULL,1,NULL);
      INSERT INTO milestone_checkpoint_links VALUES('${issue}','c',1,'check','${repo}','peer','REF','a','now');
      INSERT INTO foreign_relations VALUES('${repo}','${issue}','${repo}','peer','REF','blocks',NULL,'a','now');
      INSERT INTO source_verdicts(id,consumer_issue_id,source_repository_id,source_issue_id,source_identifier,kind,actor,at)
        VALUES('${repo}','${issue}','${repo}','peer','REF','verify','a','now');
    `);
    db.prepare("INSERT INTO overlap_decisions VALUES (?,?,?,'peer','REF','[\"x\"]','defer','a','now',NULL)")
      .run(pairKeyOf(id, issue, repo, "peer", ["x"]), issue, repo);
  }
  if (mode === "fork") forkRepositoryId(db, dirname(path));
  db.close();
  if (mode === "restore") {
    saveSetup();
    restoreWorkspace(backup, { into: join(root, "copy"), yes: true });
    path = join(root, "copy", ".staple", "staple.db");
  }
  const check = new DatabaseSync(path);
  try {
    const next = readStoredRepositoryId(check)!;
    expect(next).not.toBe(id);
    for (const ref of references) {
      const [table, column] = ref.split(".");
      expect(check.prepare(`SELECT ${column} repo FROM ${table}`).all().map(r => r.repo).sort(), table)
        .toEqual([next, "elsewhere"].sort());
    }
    for (const row of check.prepare("SELECT pair_key, other_repository_id FROM overlap_decisions").all()) {
      expect(row.pair_key).toBe(pairKeyOf(next, issue, String(row.other_repository_id), "peer", ["x"]));
    }
  } finally { check.close(); }
});

it("keeps a higher backup sequence only for its own repository", () => {
  const db = new DatabaseSync(path);
  db.prepare("UPDATE sync_state SET client_seq_high_water=?").run(aboveClock + 900);
  db.close();
  saveSetup();
  const current = new DatabaseSync(path);
  current.exec("UPDATE sync_state SET client_seq_high_water=12");
  current.close();
  restoreWorkspace(backup, { db: path, yes: true });
  restoreWorkspace(backup, { into: join(root, "copy"), yes: true });
  for (const [file, expected] of [[path, aboveClock + 900], [join(root, "copy", ".staple", "staple.db"), 0]] as const) {
    const restored = new DatabaseSync(file);
    expect(restored.prepare("SELECT client_seq_high_water n FROM sync_state").get()?.n).toBe(expected);
    restored.close();
  }
});

it("seeds above lost operation numbers with a surviving manifest and passes the push validator", async () => {
  // The service has its own TS project and platform types.
  const modulePath = "../worker/src/envelope.ts";
  const {validateEnvelope}: {validateEnvelope: (op: unknown, i: number, session: {repoId: string; deviceId: string}, protocol: number) => {clientSeq: number}} = await import(modulePath);
  saveSetup();
  const dir = join(root, "checkout");
  mkdirSync(join(dir, ".staple"), { recursive: true });
  copyFileSync(join(dirname(path), "repository.json"), join(dir, ".staple", "repository.json"));
  rmSync(path);
  const before = Date.now();
  const output = restore("--into", dir);
  const db = new DatabaseSync(join(dir, ".staple", "staple.db"));
  try {
    const journal = bindJournal(db, "survivor");
    seedRepository(db, journal, { repositoryId: id, maxOpBytes: 512 * 1024,
      survey: { epoch: 2, cutoffSeq: 0, tailCursor: "0", entities: [], pages: 1 } });
    const pending = journal.pending();
    expect(pending.length).toBeGreaterThan(0);
    let last = before * 1000;
    for (const op of pending) {
      expect(op.clientSeq).toBeGreaterThan(last);
      expect(Number.isSafeInteger(op.clientSeq)).toBe(true);
      expect(op.opId).toBe(deriveOpId(id, 2, "survivor", op.clientSeq));
      const wire = JSON.parse(JSON.stringify(toWireEnvelope(op)));
      expect(validateEnvelope(wire, 0, { repoId: id, deviceId: "survivor" }, op.protocol).clientSeq).toBe(op.clientSeq);
      last = op.clientSeq;
    }
    expect(output).toMatch(/existing repository identity/);
  } finally { db.close(); }
});

it("discards machine-local metadata and repository.prefix even for the same prefix", () => {
  const db = new DatabaseSync(path);
  const keys = ["setting:repository.prefix", "identifier_moves_pending", "attempts_seeded_here", "service_orphan_end_reasons",
    "withheld_event:a:1", "withheld_status:a", "blob_miss:a", "conflict_entries:a", "conflict_status_owner:a", "conflict_companions:a"];
  for (const key of keys) db.prepare("INSERT OR REPLACE INTO meta VALUES(?, '[]')").run(key);
  db.close();
  saveSetup();
  restoreWorkspace(backup, { db: path, yes: true });
  const restored = new DatabaseSync(path);
  try {
    for (const key of keys) expect(restored.prepare("SELECT 1 FROM meta WHERE key=?").get(key), key).toBeUndefined();
  } finally { restored.close(); }
});

it("moves ideas and kept ticket numbers around occupied numbers and settles aliases locally", () => {
  const { store } = openWorkspace(path);
  const idea = store.plan().capture({ title: "More herbs", plan: READY_PLAN }, "gardener");
  const taken = store.createIssue({ title: "Earlier prefix" });
  store.db.prepare("UPDATE issues SET identifier='" + ticket.replace("GAR-", "OTH-") + "', plan_idea_number='I-OTH-1' WHERE id=?").run(taken.id);
  store.db.prepare("UPDATE issues SET plan_ticket_number='GAR-7', plan_idea_number=identifier WHERE id=?").run(idea.id);
  store.db.close();
  saveSetup();
  const other = initWorkspace({dir: join(root, "other")});
  path = other.dbPath;
  other.store.db.close();
  restoreWorkspace(backup, { db: path, yes: true });
  const check = new DatabaseSync(path);
  try {
    expect(check.prepare("SELECT identifier, plan_ticket_number, plan_idea_number FROM issues WHERE id=?").get(idea.id))
      .toEqual({ identifier: "I-OTH-2", plan_ticket_number: "OTH-7", plan_idea_number: "I-OTH-2" });
    expect(check.prepare("SELECT identifier FROM issues WHERE title='Plant herbs'").get()?.identifier).toBe("OTH-8");
    expect(check.prepare("SELECT value FROM meta WHERE key='next_issue_number'").get()?.value).toBe("9");
    expect(check.prepare("SELECT value FROM meta WHERE key='next_idea_number'").get()?.value).toBe("3");
    expect(check.prepare("SELECT value FROM meta WHERE key='identifier_moves_pending'").get()).toBeUndefined();
    expect(check.prepare("SELECT value FROM meta WHERE key='identifier_alias:" + ticket + "'").get()?.value).toContain("OTH-8");
  } finally { check.close(); }
});

function fsHook(body: string) {
  return `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    ${body}
    syncBuiltinESMExports();`;
}

it("refuses even an empty agent identity for both commands", () => {
  saveSetup();
  vi.stubEnv("STAPLE_AGENT", "");
  expect(cli("export", backup, "--force").stderr).toMatch(/person/);
  expect(cli("restore", backup, "--yes").stderr).toMatch(/person/);
});

it("protects the hub, home, workspace folders and registered databases even with force", async () => {
  const other = initWorkspace({dir: join(root, "other")});
  other.store.db.close();
  const loose = join(root, "standalone.db");
  copyFileSync(other.dbPath, loose);
  const hub = Hub.open();
  hub.register({ slug: "loose", prefix: "LOO", path: loose, kind: "repo" });
  hub.close();
  const files = [Hub.hubPath(), other.dbPath, loose, loose + "-wal", join(home, "settings"), join(dirname(path), "secret")];
  mkdirSync(join(root, ".tasks"));
  files.push(join(root, ".tasks", "other"));
  if (process.platform !== "win32") {
    linkSync(loose, join(root, "hard"));
    symlinkSync(dirname(other.dbPath), join(root, "link"));
    symlinkSync(home, join(root, "linked-home"));
    files.push(join(root, "hard"), join(root, "link", "new"), join(root, "linked-home", "new"));
  }
  const ordered = files.reverse();
  let next = 0;
  const lane = async () => {
    while (next < ordered.length) {
      const file = ordered[next++]!;
      const original = existsSync(file) ? readFileSync(file) : null;
      expect((await cliAsync("export", file, "--force")).status, file).toBe(4);
      expect(existsSync(file) ? readFileSync(file).equals(original!) : null).toBe(original ? true : null);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, ordered.length) }, lane));
});

it.skipIf(process.platform === "win32")("refuses a symlink to an ordinary file on both export and restore", () => {
  saveSetup();
  const alias = join(root, "alias");
  symlinkSync(backup, alias);
  expect(cli("export", alias, "--force").stderr).toMatch(/symbolic link/);
  expect(cli("restore", alias, "--yes").stderr).toMatch(/symbolic link/);
});

it.each(["-wal","-shm","-journal"])("refuses a standalone file with a %s sidecar", suffix => {
  saveSetup();
  writeFileSync(backup + suffix, "existing");
  expect(cli("export", backup, "--force").stderr).toMatch(/sidecar/);
  expect(cli("restore", backup, "--yes").stderr).toMatch(/sidecar/);
});

const noLinks = `fs.linkSync = () => { throw Object.assign(new Error("unsupported"), { code: "EPERM" }); };`;

it.each(["EPERM","ENOTSUP","EOPNOTSUPP","ENOSYS","EINVAL","EXDEV"])("publishes without links on %s", code => {
  const result = run(fsHook(noLinks.replace("EPERM", code) + `
    fs.chmodSync = fs.linkSync;
    const sync = fs.fsyncSync;
    fs.fsyncSync = fd => {
      if (fs.fstatSync(fd).isDirectory()) throw new Error("unsupported");
      fs.writeSync(fd, Buffer.alloc(0));
      sync(fd);
    };`), "backup", "export", backup);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/readable by others/);
  restoreWorkspace(backup, { db: path, yes: true });
});

it("frees the reserved name when publishing without links fails", () => {
  const result = run(fsHook(noLinks + `
    const rename = fs.renameSync;
    fs.renameSync = (src, dest) => {
      if (dest === ${JSON.stringify(backup)}) throw new Error("rename failed");
      rename(src, dest);
    };`), "backup", "export", backup);
  expect(result.stderr).toContain("rename failed");
  expect(existsSync(backup)).toBe(false);
});

// Killed at the last call that touches the chosen name, whichever way the bytes get there.
it("never leaves half a backup under its name when killed without links", () => {
  const result = run(fsHook(noLinks + `
    const name = ${JSON.stringify(backup)};
    const copy = fs.copyFileSync, rename = fs.renameSync;
    fs.copyFileSync = (src, dest, ...rest) => {
      if (dest !== name) return copy(src, dest, ...rest);
      fs.writeFileSync(dest, fs.readFileSync(src).subarray(0, 100_000));
      process.kill(process.pid, "SIGKILL");
    };
    fs.renameSync = (src, dest) => {
      if (dest === name) process.kill(process.pid, "SIGKILL");
      rename(src, dest);
    };`), "backup", "export", backup);
  expect(result.signal).toBe("SIGKILL");
  expect(statSync(backup).size).toBe(0);
  expect(cli("restore", backup).stderr).toMatch(/not a Staple workspace/);
  expect(cli("export", backup).stderr).toMatch(/already exists/);
});

it.each([false, true])("never clobbers a concurrent winner without force, fallback=%s", unsupported => {
  const result = run(fsHook(`
    const link = fs.linkSync;
    fs.linkSync = (src, dest) => {
      fs.writeFileSync(dest, "won");
      if (${unsupported}) throw Object.assign(new Error("unsupported"), {code:"ENOTSUP"});
      link(src, dest);
    };`), "backup", "export", backup);
  expect(result.status).toBe(4);
  expect(readFileSync(backup, "utf8")).toBe("won");
});

it("names the damaged workspace and recovers its address after moving the database aside", () => {
  saveSetup();
  writeFileSync(path, "damaged");
  const dir = dirname(dirname(path));
  const result = cli("restore", backup, "--yes");
  expect(result.status).toBe(4);
  expect(result.stderr).toContain(`workspace at ${path} is damaged`);
  expect(result.stderr).toMatch(/move.*aside.*staple backup restore.*--ws.*--yes/is);
  expect(readFileSync(path, "utf8")).toBe("damaged");
  rmSync(path);
  for (const suffix of ["-wal", "-shm", "-journal"]) writeFileSync(path + suffix, "left over");
  restore("--into", dir);
  for (const suffix of ["-wal", "-shm", "-journal"]) expect(existsSync(path + suffix)).toBe(false);
  const restored = openWorkspace(path).store;
  expect(restored.getIssue(ticket).title).toBe("Plant herbs");
  expect(readStoredRepositoryId(restored.db)).toBe(id);
  restored.db.close();
  const hub = Hub.openReadOnly();
  expect(hub.get("garden")).toMatchObject({path, prefix: "GAR", repositoryId: id});
  hub.close();
});

it("ignores a broken unrelated manifest but checks its registered id and the target manifest", () => {
  saveSetup();
  const other = initWorkspace({dir: join(root, "other")});
  const manifest = join(dirname(other.dbPath), "repository.json");
  other.store.db.close();
  const copy = join(root, "copy");
  mkdirSync(join(copy, ".staple"), {recursive:true});
  copyFileSync(manifest, join(copy, ".staple", "repository.json"));
  writeFileSync(manifest, "{");
  restore();
  expect(cli("restore", backup, "--into", copy, "--yes").stderr).toMatch(/share a repository identity/);
  path = other.dbPath;
  const failed = cli("restore", backup, "--yes");
  expect(failed.status).toBe(4);
  expect(failed.stderr).toContain(manifest);
});

it("leaves no shared memory on refusal with a lone WAL", () => {
  saveSetup();
  const { store } = openWorkspace(path);
  store.createIssue({title:"In the log"});
  const main = readFileSync(path), wal = readFileSync(path + "-wal");
  store.db.close();
  writeFileSync(path, main);
  writeFileSync(path + "-wal", wal);
  writeFileSync(join(dirname(path), "repository.json"), "{");
  const result = cli("restore", backup, "--yes");
  expect(result.status).not.toBe(0);
  expect(existsSync(path + "-shm")).toBe(false);
  expect(readFileSync(path + "-wal").equals(wal)).toBe(true);
});

it.each(["identity", "connection", "position", "backup"] as const)("rechecks %s under the writer lock before taking a snapshot", kind => {
  saveSetup();
  const db = new DatabaseSync(path);
  db.exec("UPDATE issues SET title='keep' WHERE title='Plant herbs'");
  db.close();
  const manifest = join(dirname(path), "repository.json");
  const connection = join(home, "cloud", id + ".json");
  mkdirSync(dirname(connection), { recursive: true });
  const changes = {
    identity: `fs.writeFileSync(${JSON.stringify(manifest)}, ${JSON.stringify(readFileSync(manifest, "utf8").replace(id, "3b758bf3-d7a4-436a-956a-6d33e47f3a88"))});`,
    connection: `fs.writeFileSync(${JSON.stringify(connection)}, JSON.stringify({
      schemaVersion: 1, repositoryId: "${id}", endpoint: "https://example.org", deviceId: "test", credentialMechanism: "file",
      label: "test", connectedAt: new Date().toISOString(), auto: true, protocol: 5 }));`,
    position: 'db.exec("UPDATE main.sync_state SET client_seq_high_water=300");',
    backup: `fs.appendFileSync(${JSON.stringify(backup)}, "changed");`,
  };
  const result = run(onSql(/^BEGIN IMMEDIATE/i,changes[kind]), "backup", "restore", backup, "--yes");
  expect(result.status, result.stderr).toBe(4);
  expect(result.stderr).toMatch(/changed|connected/);
  expect(existsSync(join(dirname(path), "snapshots"))).toBe(false);
  const check = new DatabaseSync(path);
  expect(check.prepare("SELECT identifier FROM issues WHERE title='keep'").get()?.identifier).toBe(ticket);
  check.close();
});

it.each([true, false])("rolls back files, directories and registration after failed publication, existing folder=%s", existing => {
  saveSetup();
  const dir = join(root, "parent", "copy");
  const folder = join(dir, ".staple");
  if (existing) {
    mkdirSync(folder, {recursive:true});
    writeFileSync(join(folder, "staple.db-wal"), "precious");
    writeFileSync(join(folder, ".gitignore"), "custom");
  }
  const result = run(fsHook('fs.linkSync = () => {throw new Error("no space");};'), "backup", "restore", backup, "--into", dir, "--yes");
  expect(result.stderr).toContain("no space");
  expect(result.status).toBe(4);
  if (existing) {
    expect(readdirSync(folder).sort()).toEqual([".gitignore","staple.db-wal"]);
    expect(readFileSync(join(folder, ".gitignore"), "utf8")).toBe("custom");
    expect(readFileSync(join(folder, "staple.db-wal"), "utf8")).toBe("precious");
  } else expect(existsSync(dirname(dir))).toBe(false);
  const hub = Hub.openReadOnly();
  expect(hub.findBySlug("copy")).toBeUndefined();
  hub.close();
});

// Compare every column of every row, including blobs and sqlite_sequence.
// An integrity check alone would accept a consistent but partially copied database.
function allTables(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    expect(db.prepare("PRAGMA integrity_check").all()).toEqual([{integrity_check:"ok"}]);
    const tables: Record<string, string[]> = {};
    for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()) {
      const table = String(name);
      const rows = db.prepare('SELECT * FROM "' + table.replaceAll('"','""') + '"');
      rows.setReadBigInts(true);
      tables[table] = rows.all().map(row => table === "meta" ? JSON.stringify(row) : createHash("sha256").update(serialize(row)).digest("hex")).sort();
    }
    return {tables, version: db.prepare("PRAGMA user_version").get()};
  } finally { db.close(); }
}

function ordinaryCommands(identifier: string, title: string) {
  const { store } = openWorkspace(path);
  try {
    expect(store.listIssues({ includeResolved: true }).map((i) => i.title)).toContain(title);
    expect(store.getIssue(identifier).title).toBe(title);
    store.createIssue({ title: "After interruption" });
    expect(store.listIssues({ includeResolved: true }).map((i) => i.title)).toContain("After interruption");
  } finally {
    store.db.close();
  }
}

const kill = 'process.kill(process.pid, "SIGKILL");';
it.skipIf(process.platform === "win32").each([
  ["snapshot", null], ["snapshot", ""], ["restore", "staple "], ["export", null], ["--into", "staple workspace"],
] as const)("reaps %s staging after SIGKILL with owner %j", (target, partial) => {
  const into = join(root, "copy");
  const parent = target === "snapshot" ? join(dirname(path), "snapshots")
    : target === "export" ? root : target === "--into" ? join(into, ".staple") : dirname(path);
  if (target !== "export") saveSetup();
  const hook = fsHook(`
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, ...args) => {
      if (typeof file === "string" && file.startsWith(${JSON.stringify(join(parent, ".backup-"))}) && file.endsWith("/.owner")) {
        const partial = ${JSON.stringify(partial)};
        if (partial !== null) write(file, partial, { flag: "wx" });
        ${kill}
      }
      return write(file, ...args);
    };`);
  const selection = target === "--into" ? ["--into", into] : [];
  const args = target === "export" ? ["export", backup] : ["restore", backup, ...selection, "--yes"];
  const killed = run(hook, "backup", ...args);
  expect(killed.signal, killed.stderr).toBe("SIGKILL");
  const leftovers = () => readdirSync(parent).filter(name => name.startsWith(".backup-"));
  expect(leftovers()).toHaveLength(1);
  const dir = join(parent, leftovers()[0]!);
  expect(readdirSync(dir)).toEqual(partial === null ? [] : [".owner"]);
  if (partial !== null) expect(readFileSync(join(dir, ".owner"), "utf8")).toBe(partial);
  const retry = cli(...args);
  expect(retry.status, retry.stderr).toBe(0);
  expect(leftovers()).toEqual([]);
});

it.skipIf(process.platform === "win32")("keeps live, unrelated and linked staging entries while removing only a dead owner's prefix", () => {
  const dead = spawnSync(process.execPath, ["-e", ""]);
  expect(dead.status).toBe(0);
  const prefix = join(root, ".backup-" + dead.pid + "-");
  const live = join(root, ".backup-" + process.pid + "-abcdef");
  for (const dir of [live, prefix + "abcde", prefix + "abcdefg", prefix + "abc-de", prefix + "ABC123",
    prefix + "extra1", prefix + "extra2", prefix + "wrong1", prefix + "linked"]) mkdirSync(dir);
  writeFileSync(join(prefix + "ABC123", ".owner"), "staple");
  writeFileSync(join(prefix + "extra1", "other"), "keep");
  writeFileSync(join(prefix + "extra2", ".owner"), "staple");
  writeFileSync(join(prefix + "extra2", "workspace.db"), "keep");
  writeFileSync(join(prefix + "wrong1", ".owner"), "other");
  const marker = join(root, "marker");
  writeFileSync(marker, "staple workspace backup");
  symlinkSync(marker, join(prefix + "linked", ".owner"));
  symlinkSync(prefix + "extra1", prefix + "symdir");
  const entries = () => readdirSync(root, { recursive: true }).filter(name => String(name).startsWith(".backup-")).sort();
  const kept = entries().filter(name => !String(name).startsWith(".backup-" + dead.pid + "-ABC123"));
  save();
  expect(entries()).toEqual(kept);
  expect(readFileSync(marker, "utf8")).toBe("staple workspace backup");
});

// SQLite's VACUUM is synchronous. Observe actual bytes from a second thread
// so the signal interrupts the write itself, before the statement returns.
const interruptSnapshot = `
  const { Worker } = process.getBuiltinModule("node:worker_threads");
  const ready = new Int32Array(new SharedArrayBuffer(4));
  new Worker(\`
    const {workerData: {file, ready}} = require("node:worker_threads");
    const {statSync} = require("node:fs");
    Atomics.store(ready, 0, 1);
    Atomics.notify(ready, 0);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const size = statSync(file, {throwIfNoEntry:false})?.size;
      if (size > 8 * 1024 * 1024) { process.kill(process.pid, "SIGKILL"); break; }
    }
  \`, {eval:true,workerData:{file:args[0],ready}});
  Atomics.wait(ready, 0, 0, 5000);
`;

const timedKill = `
  const {Worker} = process.getBuiltinModule("node:worker_threads");
  const ready = new Int32Array(new SharedArrayBuffer(4));
  new Worker(\`
    const {workerData: ready} = require("node:worker_threads");
    Atomics.store(ready, 0, 1);
    Atomics.notify(ready, 0);
    setTimeout(() => process.kill(process.pid, "SIGKILL"), Math.random()*25);
  \`, {eval:true,workerData:ready});
  Atomics.wait(ready, 0, 0, 5000);
`;

const phases = [
  ["before lock", /^ATTACH/i, kill, false],
  ["locked before snapshot", /^BEGIN IMMEDIATE/i, kill, false],
  ["mid snapshot", /^VACUUM INTO/i, interruptSnapshot, true],
  ["snapshot written", /^VACUUM INTO/i, kill, false],
  ["after snapshot publication", /^DROP /i, kill, true],
  ["after drops", /^CREATE TABLE/i, kill, true],
  ["mid row copy", /^INSERT INTO main\./i, `
    const total = db.prepare("SELECT count(*) n FROM replacement.sqlite_schema WHERE type='table'").get().n;
    if ((globalThis.copied = (globalThis.copied || 0) + 1) === Math.floor(total/2)) ${kill}
  `, false],
  ["before commit", /^COMMIT$/i, kill, true],
  ["after commit", /^COMMIT$/i, kill, false],
  ["cleanup", /^COMMIT$/i, "", false],
  ...[1,2,3].map(n => [`random ${n}`, /^BEGIN IMMEDIATE/i, timedKill, false] as const),
] as const;

it.skipIf(process.platform === "win32").each(phases)("SIGKILL at %s leaves exactly one full workspace", (phase, pattern, action, before) => {
  const {store} = openWorkspace(path);
  store.putDocument(ticket, "garden", "Basil");
  store.attachFile(ticket, {filename:"seeds",bytes:Buffer.from([0,1,255]),author:"gardener"});
  store.db.close();
  saveSetup();
  const old = openWorkspace(path).store;
  old.putDocument(ticket, "garden", "Changed");
  old.createIssue({title:"Later"});
  old.db.exec("UPDATE issues SET title='Old' WHERE title='Plant herbs'; PRAGMA user_version=77");
  if (phase === "mid snapshot") old.db.exec("CREATE TABLE large(data BLOB); INSERT INTO large VALUES(zeroblob(16777216))");
  old.db.close();
  // Settle the normal on-open plan upgrade stamp before recording the old workspace.
  openWorkspace(path).store.db.close();
  const previous = allTables(path);
  const prepared = join(root, "prepared");
  let hook = onSql(pattern, action, before, prepared);
  if (phase === "cleanup") hook += `
    import {syncBuiltinESMExports} from 'node:module';
    const remove = fs.rmSync;
    fs.rmSync = (dir, ...args) => {
      if (dir.startsWith(${JSON.stringify(join(dirname(path), ".backup-"))})) ${kill}
      return remove(dir,...args);
    };
    syncBuiltinESMExports();`;
  const killed = run(hook, "backup", "restore", backup, "--yes");
  expect(killed.signal, killed.stderr).toBe("SIGKILL");
  // Ordinary read first. In particular, no writable recovery open or checkpoint.
  const listing = run("", "ls");
  expect(listing.status, listing.stderr).toBe(0);
  const fresh = phase.startsWith("random") ? listing.stdout.includes("Plant herbs") : ["after commit","cleanup"].includes(phase);
  expect(allTables(path)).toEqual(fresh ? allTables(prepared) : previous);
  ordinaryCommands(ticket, fresh ? "Plant herbs" : "Old");
  if (phase === "after snapshot publication" || fresh) {
    const folder = join(dirname(path), "snapshots");
    const published = readdirSync(folder).filter(name => name.endsWith(".db"));
    expect(published).toHaveLength(1);
    expect(allTables(join(folder, published[0]!))).toEqual(previous);
  }
  if (phase === "mid snapshot") {
    const folder = join(dirname(path), "snapshots");
    const partial = join(folder, readdirSync(folder)[0]!, "workspace.db");
    expect(statSync(partial).size).toBeGreaterThan(8 * 1024 * 1024);
    expect(statSync(partial).size).toBeLessThan(16 * 1024 * 1024);
  }
  restoreWorkspace(backup, { db: path, yes: true });
  expect(readdirSync(dirname(path), {recursive:true}).filter(name => /\.backup-/.test(String(name)))).toEqual([]);
}, 30_000);

const publicationPhases = ["before registration", "before publication", "after publication"];
it.skipIf(process.platform === "win32").each(["--into", "missing global"].flatMap(target =>
  publicationPhases.map(phase => [target, phase] as const)))(
  "SIGKILL %s %s leaves a retryable folder or a full workspace", (target, phase) => {
    const global = target === "missing global";
    if (global) useGlobal();
    saveSetup();
    if (global) rmSync(path);
    const dir = join(root, "copy");
    const dest = global ? path : join(dir, ".staple", "staple.db");
    const selection = global ? [] : ["--into", dir];
    const prepared = join(root, "prepared");
    const hook = phase === "before registration"
      ? onSql(/^INSERT INTO workspaces/i, kill, true).replace("let attached = false", "let attached = true")
      : fsHook(`
          const link = fs.linkSync;
          fs.linkSync = (src, target) => {
            fs.copyFileSync(src, ${JSON.stringify(prepared)});
            if (${phase === "before publication"}) ${kill}
            link(src,target);
            ${kill}
          };`);
    const killed = run(hook, "backup", "restore", backup, ...selection, "--yes");
    expect(killed.signal, killed.stderr).toBe("SIGKILL");
    if (phase !== "after publication") {
      expect(existsSync(dest)).toBe(false);
      restore(...selection);
    }
    path = dest;
    const list = run("", "ls");
    expect(list.status, list.stderr).toBe(0);
    if (phase === "after publication") expect(allTables(path)).toEqual(allTables(prepared));
    ordinaryCommands(global ? ticket : ticket.replace("GAR-", "COP-"), "Plant herbs");
    const hub = Hub.openReadOnly();
    try {
      expect(hub.findBySlug(global ? "orchard" : "copy")).toMatchObject({
        path: dest, kind: global ? "global" : "repo", repositoryId: readWorkspaceManifest(dest)!.repositoryId,
      });
    } finally { hub.close(); }
  }, 30_000);

it("does not delete a published workspace if removing the staging directory fails", () => {
  saveSetup();
  const dir = join(root, "copy");
  const dest = join(dir, ".staple", "staple.db");
  const result = run(fsHook(`
    const rm = fs.rmSync;
    fs.rmSync = (name, ...args) => {
      if (name.includes(".backup-") && fs.existsSync(${JSON.stringify(dest)})) throw new Error("busy");
      return rm(name,...args);
    };`), "backup", "restore", backup, "--into", dir, "--yes");
  expect(result.status, result.stderr).toBe(0);
  expect(existsSync(dest)).toBe(true);
});

it("reports the locked counts including a ticket committed during preparation", () => {
  saveSetup();
  const db = new DatabaseSync(path);
  db.exec("UPDATE issues SET kind='idea' WHERE title='Plant herbs'");
  db.close();
  const result = run(onSql(/^ATTACH/i, `
    const writer = new DatabaseSync(${JSON.stringify(path)});
    writer.exec("UPDATE issues SET kind='task' WHERE title='Plant herbs'");
    writer.close();`), "backup", "restore", backup, "--yes");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Replaced 1 ticket,");
});

it("leaves a directory at a missing workspace's sidecar path untouched", () => {
  saveSetup();
  const dir = join(root, "copy");
  const sidecar = join(dir, ".staple", "staple.db-wal");
  mkdirSync(sidecar, {recursive:true});
  writeFileSync(join(sidecar, "keep"), "important");
  expect(cli("restore", backup, "--into", dir, "--yes").status).toBe(4);
  expect(readFileSync(join(sidecar, "keep"), "utf8")).toBe("important");
});

it("identifies the live database when exporting a damaged workspace", () => {
  writeFileSync(path, "broken");
  const result = cli("export", backup);
  expect(result.status).toBe(4);
  expect(result.stderr).toContain(path);
  expect(existsSync(backup)).toBe(false);
});

it("does not reuse operation numbers after losing the database and running init before restore", () => {
  const original = new DatabaseSync(path);
  original.exec("UPDATE sync_state SET client_seq_high_water=17");
  original.close();
  saveSetup();
  const later = new DatabaseSync(path);
  later.exec("UPDATE sync_state SET client_seq_high_water=800");
  later.close();
  rmSync(path);
  // A new local registration can adopt the surviving checkout manifest.
  const hub = Hub.open();
  hub.unregister("garden");
  hub.close();
  const reinitialized = initWorkspace({ dir: join(root, "garden") });
  expect(readStoredRepositoryId(reinitialized.store.db)).toBe(id);
  expect(reinitialized.store.db.prepare("SELECT client_seq_high_water n FROM sync_state").get()?.n).toBe(0);
  reinitialized.store.db.close();
  const before = Date.now();
  restore();
  const db = new DatabaseSync(path);
  try {
    const journal = bindJournal(db, "survivor");
    seedRepository(db, journal, { repositoryId: id, maxOpBytes: 512 * 1024,
      survey: { epoch: 2, cutoffSeq: 0, tailCursor: "0", entities: [], pages: 1 } });
    const next = journal.pending()[0]!;
    expect(next.clientSeq).toBeGreaterThan(800);
    expect(next.clientSeq).toBeGreaterThan(before * 1000);
  } finally { db.close(); }
});

function useGlobal() {
  const orchard = initWorkspace({ global: true, slug: "orchard" });
  path = orchard.dbPath;
  id = readStoredRepositoryId(orchard.store.db)!;
  ticket = orchard.store.createIssue({ title: "Plant herbs" }).identifier;
  orchard.store.db.close();
}

it.skipIf(process.platform === "win32").each(["checkout", "global", "shadowed global"])(
  "runs the printed recovery command verbatim for a damaged %s", kind => {
    const global = kind !== "checkout";
    if (global) useGlobal();
    const slug = global ? "orchard" : "garden";
    const shadowed = kind === "shadowed global";
    if (shadowed) {
      const hub = Hub.open();
      hub.register({ slug: "apple", prefix: "ORCHARD", path: join(root, "elsewhere.db"), kind: "repo" });
      expect(hub.get(slug)?.slug).toBe("apple");
      hub.close();
    }
    saveSetup();
    writeFileSync(path, "damaged");
    const error = cli("restore", backup, "--yes");
    const command = error.stderr.trim().split("Then run ")[1];
    expect(command, error.stderr).toContain(shadowed ? `--db '${path}' --yes` : `--ws '${slug}' --yes`);
    rmSync(path);
    for (const suffix of ["-wal", "-shm", "-journal"]) writeFileSync(path + suffix, "left over");
    const preview = cli("restore", backup);
    expect(preview.status, preview.stderr).toBe(2);
    expect(preview.stdout).toContain("No database to replace");
    expect(existsSync(path)).toBe(false);
    const planned = restoreWorkspace(backup, shadowed ? { db: path } : { ws: slug });
    expect(planned).toMatchObject({ path, current: null, safety: null, adopting: true, preview: true });
    // Supply the same scratch pin as run(), leaving the shell to parse the
    // printed command including the space and single quote in the file name.
    const pin = shadowed ? "" : '--db "$pin"';
    const result = spawnSync("sh", ["-c", `staple() { "$node" "$entry" "$@" ${pin}; }\n${command}`], {
      cwd: root, encoding: "utf8", env: { ...process.env, STAPLE_HOME: home,
        node: process.execPath, entry: process.env.STAPLE_TEST_CLI_BUNDLE, pin: path },
    });
    expect(result.status, result.stderr).toBe(0);
    for (const suffix of ["-wal", "-shm", "-journal"]) expect(existsSync(path + suffix)).toBe(false);
    const restored = openWorkspace(path).store;
    expect(restored.getIssue(ticket).title).toBe("Plant herbs");
    expect(readStoredRepositoryId(restored.db)).toBe(id);
    restored.db.close();
    const hub = Hub.openReadOnly();
    expect(hub.findBySlug(slug)).toMatchObject({ path, kind: global ? "global" : "repo", repositoryId: id });
    hub.close();
    if (global) {
      for (const name of ["AGENTS.md", ".gitignore"]) expect(existsSync(join(dirname(path), name))).toBe(false);
    }
  });

it("restores a missing global by slug with its registered prefix and identity even without a manifest", () => {
  saveSetup();
  useGlobal();
  rmSync(path);
  rmSync(join(dirname(path), "orchard"), { recursive: true });
  const hub = Hub.open();
  hub.db.prepare("UPDATE workspaces SET prefix='FRU' WHERE slug='orchard'").run();
  hub.close();
  const result = restoreWorkspace(backup, { ws: "orchard", yes: true });
  expect(result.path).toBe(path);
  const restored = openWorkspace(path).store;
  expect(restored.prefix).toBe("FRU");
  expect(restored.slug).toBe("orchard");
  expect(restored.getIssue(ticket.replace("ORC-", "FRU-")).title).toBe("Plant herbs");
  expect(readStoredRepositoryId(restored.db)).toBe(id);
  restored.db.close();
  expect(readWorkspaceManifest(path)?.repositoryId).toBe(id);
  expect(readdirSync(join(dirname(path), "orchard"))).toEqual(["repository.json"]);
  expect(readdirSync(dirname(path)).sort()).toEqual(["orchard", "orchard.db"]);
});

it("does not recreate an unregistered path or export a missing registered workspace", () => {
  saveSetup();
  rmSync(path);
  expect(cli("export", join(root, "empty")).status).toBe(3);
  path = join(root, "unregistered.db");
  expect(cli("restore", backup, "--yes").status).toBe(3);
  expect(existsSync(path)).toBe(false);
});

it("removes only newly created global identity files and folders after failed publication", () => {
  useGlobal();
  saveSetup();
  rmSync(path);
  const identity = join(dirname(path), "orchard");
  rmSync(identity, { recursive: true });
  const result = run(fsHook('fs.linkSync = () => {throw new Error("no space");};'), "backup", "restore", backup, "--yes");
  expect(result.stderr).toContain("no space");
  expect(existsSync(path)).toBe(false);
  expect(existsSync(identity)).toBe(false);
  const hub = Hub.openReadOnly();
  expect(hub.findBySlug("orchard")).toMatchObject({ path, repositoryId: id, kind: "global" });
  hub.close();
});

it.skipIf(process.platform === "win32")("keeps a linked global home and its per-workspace manifest separate", () => {
  const alias = join(root, "linked-home");
  symlinkSync(home, alias, "dir");
  home = alias;
  vi.stubEnv("STAPLE_HOME", home);
  useGlobal();
  saveSetup();
  rmSync(path);
  restoreWorkspace(backup, { ws: "orchard", yes: true });
  expect(readdirSync(dirname(path)).sort()).toEqual(["orchard", "orchard.db"]);
  const hub = Hub.openReadOnly();
  expect(hub.findBySlug("orchard")).toMatchObject({ path, repositoryId: id });
  hub.close();
  expect(readWorkspaceManifest(path)?.repositoryId).toBe(id);
});

it("keeps a file that arrives during staging cleanup", () => {
  const result = run(fsHook(`
    const link = fs.linkSync;
    fs.linkSync = (src, dest) => {
      link(src, dest);
      fs.writeFileSync(src + ".unexpected", "keep");
    };`), "backup", "export", backup);
  expect(result.status, result.stderr).toBe(0);
  const staging = readdirSync(root).find(name => name.startsWith(".backup-"));
  expect(staging).toBeDefined();
  expect(readFileSync(join(root, staging!, "workspace.db.unexpected"), "utf8")).toBe("keep");
});
