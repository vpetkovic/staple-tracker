/**
 * A7 (STA-37) — `staple doctor`.
 *
 * Plan §7 is the specification. Its four load-bearing claims, and where each is
 * proven below:
 *
 *   | "doctor is READ-ONLY"                        | `read-only by default`     |
 *   | "a stable array of checks"                   | `the JSON contract`        |
 *   | "nonzero status when any required check fails" | `the JSON contract`      |
 *   | "--fix … applies only approved … fixes"      | `the consent gate`         |
 *
 * Plus the plan's test-table requirement for doctor: "each fix demonstrated
 * failing before and passing after repair" — which is the shape of both cases in
 * `the repairs`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { diskTree, removeDir, runCliAt, tempDir } from "./fixtures/characterize-support.js";
import { writeFakePayload } from "./fixtures/install-support.js";
import { writeCurrentWorkspace } from "./fixtures/schema/generate.js";
import { FIXTURES, fixturePath } from "./fixtures/schema/support.js";
import { FIXABLE_CHECKS, type CheckResult, type DoctorReport } from "../src/commands/doctor.js";
import { clearHomeOverride } from "../src/config/index.js";
import { WORKSPACE_LATEST_VERSION } from "../src/core/migrations/workspace/index.js";
import { SNAPSHOT_DIRNAME } from "../src/core/open.js";
import { INSTALL_FROM_PLACEHOLDER, ROLLBACK_COMMAND, runInstallCommand } from "../src/install/index.js";

let home: string;
let root: string;
let repo: string;

beforeAll(() => {
  home = tempDir("a7-doctor-home");
  root = tempDir("a7-doctor-root");
  repo = join(root, "doctorrepo");
  mkdirSync(repo, { recursive: true });
  expect(runCliAt(repo, ["init"], { STAPLE_HOME: home }).status).toBe(0);
}, 60_000);

afterAll(() => {
  removeDir(home);
  removeDir(root);
});

function doctor(args: string[], dir = repo, hubHome = home) {
  return runCliAt(dir, ["doctor", ...args], { STAPLE_HOME: hubHome }, 30_000);
}

function report(dir = repo, hubHome = home): DoctorReport {
  const result = doctor(["--json"], dir, hubHome);
  return JSON.parse(result.stdout.trim()) as DoctorReport;
}

/**
 * A disk tree with SQLite's `-wal`/`-shm` sidecars filtered out.
 *
 * Read-only means "changed no staple state", and a sidecar is not staple state:
 * it is SQLite's own scratch, created and removed whenever a connection opens a
 * WAL database. A read-only connection in particular cannot tidy them up on
 * close, so they outlive the process that made them. Everything a user or a
 * later staple could observe — every database, config, journal, guide, and
 * permission bit — is still compared exactly.
 */
function stateTree(dir: string): string[] {
  return diskTree(dir).filter((entry) => !/\.db-(wal|shm) \d+$/.test(entry));
}

function check(id: string, dir = repo, hubHome = home): CheckResult {
  const found = report(dir, hubHome).checks.find((c) => c.id === id);
  if (!found) throw new Error(`no check "${id}"`);
  return found;
}

// ------------------------------------------------------------ the JSON shape

describe("the JSON contract", () => {
  /**
   * "Doctor JSON uses a stable check result shape" — STA-37's acceptance
   * criterion. Pinned as the exact key set of EVERY result, so a field cannot
   * appear on some checks and not others, and cannot be added silently.
   */
  it("every check result has exactly the same keys", () => {
    const parsed = report();
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.checks.length).toBeGreaterThan(10);
    for (const result of parsed.checks) {
      expect(Object.keys(result).sort(), result.id).toEqual(["data", "detail", "fix", "id", "status", "title"]);
      expect(typeof result.id).toBe("string");
      expect(typeof result.title).toBe("string");
      expect(["pass", "warn", "fail", "skip"]).toContain(result.status);
      expect(typeof result.detail).toBe("string");
      expect(typeof result.data).toBe("object");
      if (result.fix !== null) {
        expect(Object.keys(result.fix).sort()).toEqual(["command", "description", "id"]);
        // A fix handle's id IS the --only token, always.
        expect(result.fix.id).toBe(result.id);
      }
    }
  }, 40_000);

  it("pins the check id list, in order", () => {
    expect(report().checks.map((c) => c.id)).toEqual([
      "node-runtime",
      "home",
      "home-space",
      "config",
      "locator",
      "hub-database",
      "hub-registrations",
      "workspace",
      "schema",
      "workspace-hub-link",
      "migration-journal",
      "orphan-workspaces",
      "queue",
      "repository-prefix",
      "sync-quarantine",
      "void-conflicts",
      "labs",
      "ui-port",
      "runtime",
      "update-lock",
      "runtime-swap",
      "skills",
      "retained-versions",
      "ui-assets",
      "harnesses",
      "plugins",
    ]);
  }, 40_000);

  it("the summary counts every check exactly once, and ok mirrors the failure count", () => {
    const parsed = report();
    const total = parsed.summary.pass + parsed.summary.warn + parsed.summary.fail + parsed.summary.skip;
    expect(total).toBe(parsed.checks.length);
    expect(parsed.ok).toBe(parsed.summary.fail === 0);
  }, 40_000);

  it("exits 0 on a healthy machine and 1 when a check fails", () => {
    expect(doctor(["--json"]).status).toBe(0);

    // Manufacture a failure: two slugs registered against one database path.
    const broken = tempDir("a7-doctor-broken");
    const brokenRepo = join(root, "brokenrepo");
    mkdirSync(brokenRepo, { recursive: true });
    expect(runCliAt(brokenRepo, ["init"], { STAPLE_HOME: broken }).status).toBe(0);
    const db = new DatabaseSync(join(broken, "hub.db"));
    try {
      const path = join(brokenRepo, ".staple", "staple.db");
      db.prepare(
        "INSERT INTO workspaces (slug, prefix, path, kind, added_at) VALUES ('twin','TWN',?,'repo','2026-01-01T00:00:00.000Z')",
      ).run(path);
    } finally {
      db.close();
    }

    const result = doctor(["--json"], brokenRepo, broken);
    expect(result.status).toBe(1);
    const parsed = JSON.parse(result.stdout.trim()) as DoctorReport;
    expect(parsed.ok).toBe(false);
    expect(parsed.checks.find((c) => c.id === "hub-registrations")!.status).toBe("fail");
    removeDir(broken);
  }, 60_000);
});

// -------------------------------------------------------------- read-only

describe("read-only by default", () => {
  /**
   * Plan §7's first sentence, checked the only way that means anything: run it
   * and diff the world. Both the machine home and the repository, whole trees,
   * permission bits included.
   */
  it("changes nothing in the home or the repository", () => {
    const homeBefore = stateTree(home);
    const repoBefore = stateTree(repo);

    expect(doctor([]).status).toBe(0);
    expect(doctor(["--json"]).status).toBe(0);
    // …including with --fix, which without --only is a refusal.
    expect(doctor(["--fix"]).status).toBe(2);
    expect(doctor(["--fix", "--yes"]).status).toBe(2);
    // …and with --only but no consent. (On this healthy machine the named check
    // already passes, so the answer is "nothing to do"; the preview-without-
    // consent path is proven on a genuinely broken fixture below.)
    expect(doctor(["--fix", "--only", "hub-registrations"]).status).toBe(0);

    expect(stateTree(home)).toEqual(homeBefore);
    expect(stateTree(repo)).toEqual(repoBefore);
  }, 60_000);

  /**
   * A4's handoff: "surface `detection: 'unstamped'` as a doctor warning."
   *
   * The trap this avoids is subtle: `Hub.open()` runs `migrateHub()`, which
   * STAMPS an unstamped database — so a doctor built on the ordinary opener
   * would silently repair the thing it was asked to report, and the warning
   * would be unobservable. Doctor opens read-only for exactly this reason, and
   * this test proves it by checking that the hub is STILL unstamped afterwards.
   */
  it("warns about an unstamped hub without stamping it", () => {
    const unstamped = tempDir("a7-unstamped-home");
    const dir = join(root, "unstampedrepo");
    mkdirSync(dir, { recursive: true });
    expect(runCliAt(dir, ["init"], { STAPLE_HOME: unstamped }).status).toBe(0);

    const hubDb = join(unstamped, "hub.db");
    const db = new DatabaseSync(hubDb);
    try {
      db.prepare("DELETE FROM meta WHERE key = 'schema_version'").run();
    } finally {
      db.close();
    }

    const result = check("hub-database", dir, unstamped);
    expect(result.status).toBe("warn");
    expect(result.detail).toContain("no recorded schema version");
    expect(result.data.detection).toBe("unstamped");

    // Still unstamped: doctor reported, it did not repair.
    const after = new DatabaseSync(hubDb, { readOnly: true });
    try {
      const row = after.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
      expect(row).toBeUndefined();
    } finally {
      after.close();
    }
    removeDir(unstamped);
  }, 60_000);

  /**
   * A5's ambiguity refusal throws out of `findWorkspace`. Doctor exists to
   * EXPLAIN that state, so it must report it rather than be stopped by it — and
   * every other check must still run.
   */
  it("explains an ambiguous workspace instead of dying on it", () => {
    const dir = join(root, "ambiguousrepo");
    mkdirSync(dir, { recursive: true });
    expect(runCliAt(dir, ["init"], { STAPLE_HOME: home }).status).toBe(0);
    mkdirSync(join(dir, ".tasks"), { recursive: true });
    copyFileSync(join(dir, ".staple", "staple.db"), join(dir, ".tasks", "tasks.db"));

    const parsed = report(dir);
    const workspace = parsed.checks.find((c) => c.id === "workspace")!;
    expect(workspace.status).toBe("fail");
    expect(workspace.detail).toContain("Ambiguous workspace");
    expect(workspace.data.ambiguous).toBe(true);
    // Every other check still ran — a guard per check, not one try around the run.
    expect(parsed.checks).toHaveLength(26);
    expect(parsed.checks.find((c) => c.id === "node-runtime")!.status).toBe("pass");
  }, 60_000);
});

// ------------------------------------------------------------- consent gate

describe("the consent gate for --fix", () => {
  /**
   * Plan's TTY matrix: "Requires `--only <check-id>` and `--yes`; bare
   * `--fix --yes` is rejected."
   */
  it("refuses bare --fix, with and without --yes, and names the repairable checks", () => {
    for (const args of [["--fix"], ["--fix", "--yes"]]) {
      const result = doctor(args);
      expect(result.status, args.join(" ")).toBe(2);
      expect(result.stderr).toContain("repairs one named check at a time");
      for (const id of FIXABLE_CHECKS) expect(result.stderr).toContain(id);
    }
  }, 40_000);

  it("refuses an --only that names no repair", () => {
    const result = doctor(["--fix", "--only", "node-runtime", "--yes"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("is not a repairable check");
  }, 30_000);

  /**
   * `--only` without `--yes` PREVIEWS rather than erroring out blindly: showing
   * someone what a repair would do is the step that makes their `--yes` mean
   * something. It still exits 2 and still mutates nothing.
   */
  it("--only without --yes previews the repair and applies nothing", () => {
    const stale = tempDir("a7-preview-home");
    const dir = staleSpellingRepo(stale);
    const before = stateTree(stale);

    const result = runCliAt(dir, ["doctor", "--fix", "--only", "hub-registrations"], { STAPLE_HOME: stale }, 30_000);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Refusing to repair without --yes");
    expect(result.stderr).toContain("hub-registrations");
    expect(stateTree(stale)).toEqual(before);
    removeDir(stale);
  }, 60_000);

  it("says so, and changes nothing, when the named check already passes", () => {
    const result = doctor(["--fix", "--only", "hub-registrations", "--yes"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("already passes");
  }, 30_000);
});

/**
 * A hub row whose stored path is a non-canonical spelling of a real file — A1's
 * quirk #6 ("hub paths are stored in two spellings on macOS"), reproduced
 * portably by inserting an un-normalised path with a `/./` segment in it.
 */
function staleSpellingRepo(hubHome: string): string {
  const dir = join(root, `stale-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  expect(runCliAt(dir, ["init"], { STAPLE_HOME: hubHome }).status).toBe(0);
  const canonical = join(dir, ".staple", "staple.db");
  // Built by concatenation, not `join`: `path.join` normalises `/./` away, which
  // is exactly the difference this fixture needs to preserve.
  const wonky = `${join(dir, ".staple")}/./staple.db`;
  const db = new DatabaseSync(join(hubHome, "hub.db"));
  try {
    db.prepare("UPDATE workspaces SET path = ? WHERE path = ?").run(wonky, canonical);
  } finally {
    db.close();
  }
  return dir;
}

// ----------------------------------------------------------------- repairs

describe("the repairs", () => {
  /**
   * Fix 1, demonstrated failing before and passing after, per the plan's test
   * table.
   *
   * A5's handoff: "A5 repaired exactly ONE hub row — the migrated workspace's
   * own … the general repair is yours." This is the general one.
   */
  it("hub-registrations: warns, repoints, then passes — and is idempotent", () => {
    const stale = tempDir("a7-stale-home");
    const dir = staleSpellingRepo(stale);

    // BEFORE
    const before = check("hub-registrations", dir, stale);
    expect(before.status).toBe("warn");
    expect(before.fix).not.toBeNull();
    expect(before.fix!.command).toBe("staple doctor --fix --only hub-registrations --yes");

    // FIX
    const applied = runCliAt(
      dir,
      ["doctor", "--fix", "--only", "hub-registrations", "--yes", "--json"],
      { STAPLE_HOME: stale },
      30_000,
    );
    expect(applied.status).toBe(0);
    const outcome = JSON.parse(applied.stdout.trim()) as { changed: boolean; data: { repointed: unknown[] } };
    expect(outcome.changed).toBe(true);
    expect(outcome.data.repointed).toHaveLength(1);

    // AFTER
    expect(check("hub-registrations", dir, stale).status).toBe("pass");

    // Idempotent: running it again is a no-op that says so.
    const again = runCliAt(dir, ["doctor", "--fix", "--only", "hub-registrations", "--yes"], { STAPLE_HOME: stale }, 30_000);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("already passes");
    removeDir(stale);
  }, 90_000);

  /**
   * Fix 2: `rollback_required`.
   *
   * A5's handoff: "`rollback_required` is YOURS to clear via `doctor --fix` —
   * only an operator chooses between divergent histories."
   *
   * The state is manufactured the way A5's runner records it: a journal at
   * `rollback_required` with both databases on disk. `--keep legacy` is the
   * conservative side, and the one exercised here in full.
   */
  it("migration-journal: fails, refuses without --keep, then resolves and passes", () => {
    const fixHome = tempDir("a7-journal-home");
    const dir = join(root, "journalrepo");
    mkdirSync(join(dir, ".tasks"), { recursive: true });
    mkdirSync(join(dir, ".staple"), { recursive: true });

    // A real legacy workspace…
    const seed = join(root, "journalseed");
    mkdirSync(seed, { recursive: true });
    expect(runCliAt(seed, ["init", "--slug", "journalrepo"], { STAPLE_HOME: fixHome }).status).toBe(0);
    copyFileSync(join(seed, ".staple", "staple.db"), join(dir, ".tasks", "tasks.db"));
    // …and a "migrated" target beside it.
    copyFileSync(join(seed, ".staple", "staple.db"), join(dir, ".staple", "staple.db"));

    writeFileSync(
      join(dir, ".staple", "migration.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          migrationId: "deadbeef1234",
          state: "rollback_required",
          sourcePath: join(dir, ".tasks", "tasks.db"),
          targetPath: join(dir, ".staple", "staple.db"),
          snapshotPath: join(dir, ".staple", "staple.db.migrate-deadbeef1234.tmp"),
          backupPath: join(dir, ".staple", "rollback-deadbeef1234"),
          source: {
            slug: "journalrepo",
            prefix: "JOU",
            schemaVersion: 2,
            identity: { dev: 1, ino: 1 },
            rowCounts: {},
          },
          snapshotSha256: "0".repeat(64),
          hub: { pathBefore: null, pathAfter: null, error: null },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          history: [{ state: "rollback_required", at: "2026-01-01T00:00:00.000Z" }],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    // BEFORE: a failure, with a fix that spells out both sides.
    const before = check("migration-journal", dir, fixHome);
    expect(before.status).toBe("fail");
    expect(before.data.state).toBe("rollback_required");
    expect(before.fix!.command).toContain("--keep legacy|new");
    expect(before.detail).toContain("Staple will not choose between them");

    // CONSENT: --yes alone is not enough. The operator has to name a side.
    const noKeep = runCliAt(
      dir,
      ["doctor", "--fix", "--only", "migration-journal", "--yes"],
      { STAPLE_HOME: fixHome },
      30_000,
    );
    expect(noKeep.status).toBe(2);
    expect(noKeep.stderr).toContain("staple will not choose for you");
    // Nothing moved.
    expect(existsSync(join(dir, ".staple", "staple.db"))).toBe(true);
    expect(existsSync(join(dir, ".tasks", "tasks.db"))).toBe(true);

    // …and a nonsense side is refused too.
    const badKeep = runCliAt(
      dir,
      ["doctor", "--fix", "--only", "migration-journal", "--yes", "--keep", "whichever"],
      { STAPLE_HOME: fixHome },
      30_000,
    );
    expect(badKeep.status).toBe(2);
    expect(badKeep.stderr).toContain('--keep must be "new" or "legacy"');

    // FIX
    const applied = runCliAt(
      dir,
      ["doctor", "--fix", "--only", "migration-journal", "--yes", "--keep", "legacy", "--json"],
      { STAPLE_HOME: fixHome },
      30_000,
    );
    expect(applied.status).toBe(0);
    const outcome = JSON.parse(applied.stdout.trim()) as {
      changed: boolean;
      data: { keep: string; movedAside: string; canonicalPath: string };
    };
    expect(outcome.changed).toBe(true);
    expect(outcome.data.keep).toBe("legacy");

    // NEITHER DATABASE WAS DELETED — the declined one was moved aside.
    expect(existsSync(join(dir, ".tasks", "tasks.db"))).toBe(true);
    expect(existsSync(join(dir, ".staple", "staple.db"))).toBe(false);
    expect(existsSync(join(outcome.data.movedAside, "staple.db"))).toBe(true);

    // AFTER: the journal is complete, and the workspace resolves again.
    const after = check("migration-journal", dir, fixHome);
    expect(after.status).toBe("pass");
    expect(runCliAt(dir, ["ls"], { STAPLE_HOME: fixHome }, 30_000).status).toBe(0);

    // Running the fix again refuses, because there is no longer a decision to make.
    const again = runCliAt(
      dir,
      ["doctor", "--fix", "--only", "migration-journal", "--yes", "--keep", "legacy"],
      { STAPLE_HOME: fixHome },
      30_000,
    );
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("already passes");

    removeDir(fixHome);
  }, 90_000);

  it("exposes exactly two repairable checks, and no more", () => {
    // A deliberately small set. Plan §7 constrains what doctor may repair much
    // more than what it may report, and every addition here is a new way for a
    // diagnostic command to change somebody's data.
    expect(FIXABLE_CHECKS).toEqual(["hub-registrations", "migration-journal"]);
  });
});

// -------------------------------------------------------------- the queue

/**
 * STA-170 — the read-only `queue` check.
 *
 * Two of the three facts it reports are unobservable anywhere else: every
 * ordinary queue listing JOINs `queue_entries` to `issues`, so an entry whose
 * issue is gone is in no list, and a rank gap is invisible until the write that
 * renumbers. The third — revision and entry count — is what a caller compares a
 * stale `--base N` against. All three are asserted here on one real workspace.
 */
describe("the queue check", () => {
  it("reports the revision, the entry count and an open plan", () => {
    const dir = join(root, "queuerepo");
    mkdirSync(dir, { recursive: true });
    expect(runCliAt(dir, ["init"], { STAPLE_HOME: home }).status).toBe(0);

    // An empty plan is the healthy default, and it says so rather than passing
    // silently — an empty queue is a fact about the workspace, not an absence.
    const empty = check("queue", dir);
    expect(empty.status).toBe("pass");
    expect(empty.data.entries).toBe(0);
    expect(empty.data.revision).toBe(0);
    expect(empty.detail).toContain("unqueued band");

    expect(runCliAt(dir, ["new", "first"], { STAPLE_HOME: home }).status).toBe(0);
    expect(runCliAt(dir, ["new", "second"], { STAPLE_HOME: home }).status).toBe(0);
    const prefix = (check("workspace", dir).data.prefix as string);
    // The horizons Now and Next every workspace starts with are -1 and -2, so
    // the two tasks are -3 and -4.
    expect(runCliAt(dir, ["queue", "add", `${prefix}-3`], { STAPLE_HOME: home }).status).toBe(0);
    expect(runCliAt(dir, ["queue", "add", `${prefix}-4`], { STAPLE_HOME: home }).status).toBe(0);

    const filled = check("queue", dir);
    expect(filled.status).toBe("pass");
    expect(filled.data.entries).toBe(2);
    expect(filled.data.revision).toBe(2);
    expect(filled.data.orphans).toEqual([]);
    expect(filled.data.exhaustedGaps).toEqual([]);
  }, 60_000);

  it("warns about an orphaned entry and an exhausted rank gap, and repairs neither", () => {
    const dir = join(root, "queuebrokenrepo");
    mkdirSync(dir, { recursive: true });
    expect(runCliAt(dir, ["init"], { STAPLE_HOME: home }).status).toBe(0);
    for (const title of ["one", "two"]) {
      expect(runCliAt(dir, ["new", title], { STAPLE_HOME: home }).status).toBe(0);
    }
    const prefix = (check("workspace", dir).data.prefix as string);
    expect(runCliAt(dir, ["queue", "add", `${prefix}-3`], { STAPLE_HOME: home }).status).toBe(0);
    expect(runCliAt(dir, ["queue", "add", `${prefix}-4`], { STAPLE_HOME: home }).status).toBe(0);

    // Adjacent ranks one apart: the next insert between them renumbers the whole
    // plan in its own transaction. Correct, and worth saying out loud.
    const dbPath = join(dir, ".staple", "staple.db");
    let db = new DatabaseSync(dbPath);
    try {
      db.prepare("UPDATE queue_entries SET rank = 1025 WHERE rank = 2048").run();
    } finally {
      db.close();
    }
    const gapped = check("queue", dir);
    expect(gapped.status).toBe("warn");
    expect(gapped.detail).toContain("rank gap");
    expect(gapped.data.exhaustedGaps).toEqual([`${prefix}-3 → ${prefix}-4`]);

    // An orphan outranks the gap in the report, because it is the one of the two
    // that should not be possible: the table cascades on delete, so this needs
    // foreign keys off — a hand-edited file.
    db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA foreign_keys = OFF");
      db.prepare("DELETE FROM issues WHERE identifier = ?").run(`${prefix}-4`);
    } finally {
      db.close();
    }
    const orphaned = check("queue", dir);
    expect(orphaned.status).toBe("warn");
    expect(orphaned.detail).toContain("no longer exist");
    expect((orphaned.data.orphans as string[])).toHaveLength(1);
    // Read-only: a warning is never a repair, and `queue` is not in --fix's set.
    expect(orphaned.fix).toBeNull();
    expect(FIXABLE_CHECKS).not.toContain("queue");
    expect(check("queue", dir).data.orphans).toEqual(orphaned.data.orphans);
  }, 60_000);
});

// ------------------------------------------------------------ human output

// -------------------------------------------------------------- experiments

/**
 * The read-only `labs` check, through the CLI and the shipped registry, which declares no
 * experiment: every `labs.*` row and every `config.json` labs id is one this build does not know,
 * as a row synced from a newer staple is. Reported, and never repaired: a graduated or retired
 * row deleted here would sync, and switch the feature off on an older device.
 * `doctor-labs.test.ts` covers every kind of entry with fixture experiments.
 */
describe("the labs check", () => {
  let labsHome: string;
  let labsRoot: string;
  let labsRepo: string;
  const rows = {
    "setting:labs.fromNewer": '{"v":1,"value":true}',
    "setting:labs.alsoNewer": '{"v":1,"value":false}',
  };
  const config = `${JSON.stringify({ schemaVersion: 1, labs: { newerOnThisComputer: true } }, null, 2)}\n`;

  beforeAll(() => {
    labsHome = tempDir("a7-doctor-labs-home");
    labsRoot = tempDir("a7-doctor-labs-root");
    labsRepo = join(labsRoot, "labsrepo");
    mkdirSync(labsRepo, { recursive: true });
    expect(runCliAt(labsRepo, ["init"], { STAPLE_HOME: labsHome }).status).toBe(0);
    const db = new DatabaseSync(join(labsRepo, ".staple", "staple.db"));
    for (const [key, value] of Object.entries(rows)) db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(key, value);
    db.close();
    writeFileSync(join(labsHome, "config.json"), config);
  }, 60_000);

  afterAll(() => {
    removeDir(labsHome);
    removeDir(labsRoot);
  });

  const storedRows = () => {
    const db = new DatabaseSync(join(labsRepo, ".staple", "staple.db"), { readOnly: true });
    try {
      return db.prepare("SELECT key, value FROM meta WHERE key LIKE 'setting:labs.%' ORDER BY key").all();
    } finally {
      db.close();
    }
  };

  it("passes on a workspace and a computer with no experiment stored", () => {
    expect(check("labs")).toMatchObject({ status: "pass", fix: null, data: { env: { raw: null, overrides: [], ignored: [] } } });
  }, 40_000);

  it("warns about rows and config ids from a newer staple and an unknown STAPLE_LABS entry, changing nothing", () => {
    const homeBefore = stateTree(labsHome);
    const repoBefore = stateTree(labsRepo);
    const result = runCliAt(labsRepo, ["doctor", "--json"], { STAPLE_HOME: labsHome, STAPLE_LABS: "fromNewer" }, 30_000);
    expect(result.status).toBe(0);
    const found = (JSON.parse(result.stdout.trim()) as DoctorReport).checks.find((c) => c.id === "labs")!;
    expect(found.status).toBe("warn");
    expect(found.fix).toBeNull();
    expect(found.data.env).toMatchObject({ raw: "fromNewer", overrides: [], ignored: [{ id: "fromNewer", reason: "unknown" }] });
    expect((found.data.workspace as { entries: unknown[] }).entries).toEqual([
      expect.objectContaining({ key: "labs.alsoNewer", kind: "unknown", stored: '{"v":1,"value":false}' }),
      expect.objectContaining({ key: "labs.fromNewer", kind: "unknown", stored: '{"v":1,"value":true}' }),
    ]);
    expect((found.data.computer as { entries: unknown[] }).entries).toEqual([
      expect.objectContaining({ key: "newerOnThisComputer", kind: "unknown", stored: "true" }),
    ]);
    expect(found.detail).toContain("labs.fromNewer");
    expect(found.detail).toContain("newerOnThisComputer");
    expect(stateTree(labsHome)).toEqual(homeBefore);
    expect(stateTree(labsRepo)).toEqual(repoBefore);
  }, 40_000);

  it("has no repair: --fix --only labs --yes is refused, and every row is still there", () => {
    const before = storedRows();
    const result = runCliAt(labsRepo, ["doctor", "--fix", "--only", "labs", "--yes"], { STAPLE_HOME: labsHome }, 30_000);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("is not a repairable check");
    expect(FIXABLE_CHECKS).not.toContain("labs");
    expect(storedRows()).toEqual(before);
    expect(storedRows()).toHaveLength(2);
    expect(readFileSync(join(labsHome, "config.json"), "utf8")).toBe(config);
  }, 40_000);

  it("names experiments in the human report", () => {
    const result = runCliAt(labsRepo, ["doctor"], { STAPLE_HOME: labsHome }, 30_000);
    expect(result.stdout).toMatch(/! labs\s+.*labs\.fromNewer = \{"v":1,"value":true\}/);
  }, 40_000);
});

describe("human output", () => {
  it("groups results and ends with the exact repair commands", () => {
    const stale = tempDir("a7-human-home");
    const dir = staleSpellingRepo(stale);
    const result = runCliAt(dir, ["doctor"], { STAPLE_HOME: stale }, 30_000);

    expect(result.stdout).toContain("\nWARN\n");
    expect(result.stdout).toContain("\nPASS\n");
    expect(result.stdout).toContain("\nREPAIRS\n");
    expect(result.stdout).toContain("staple doctor --fix --only hub-registrations --yes");
    expect(result.stdout).toMatch(/\d+ passed, \d+ warning\(s\), \d+ failure\(s\), \d+ skipped\./);
    removeDir(stale);
  }, 60_000);

  it("reads the workspace from --dir rather than the cwd", () => {
    const elsewhere = tempDir("a7-elsewhere");
    const parsed = JSON.parse(
      runCliAt(elsewhere, ["doctor", "--json", "--dir", repo], { STAPLE_HOME: home }, 30_000).stdout.trim(),
    ) as DoctorReport;
    expect(parsed.checks.find((c) => c.id === "workspace")!.data.dbPath).toBe(join(repo, ".staple", "staple.db"));
    removeDir(elsewhere);
  }, 40_000);
});

describe("the guide file is what a fresh clone gets", () => {
  /**
   * Not a doctor check, but the property STA-59's resolution turns on and the
   * only place the whole chain is visible at once: the ignore file exists, it
   * covers the database, and it deliberately does not cover the guide.
   */
  it("ignores the database and spares AGENTS.md", () => {
    const body = readFileSync(join(repo, ".staple", ".gitignore"), "utf8");
    expect(body).toContain("*.db");
    expect(body).toContain("!AGENTS.md");
    expect(existsSync(join(repo, ".staple", "AGENTS.md"))).toBe(true);
  });
});

// ------------------------------------------------------ schema compatibility

/**
 * STA-164 — the `schema` check.
 *
 * Three numbers can disagree — the database's stamp, what the RUNNING build
 * understands, what the launcher's SELECTED runtime understands — and the
 * `workspace` check above only says "upgrade staple". This check says which
 * of the three is behind and names the one command that reconciles them,
 * derived from what `staple install` actually accepts. Every scenario here is
 * a real fixture file (v5, v6, v99) or a current workspace generated at test
 * time, in a scratch home with fake installed runtimes, and doctor runs as a
 * subprocess from the checkout, so "running" is always the checkout that
 * understands `WORKSPACE_LATEST_VERSION`.
 */
describe("schema compatibility", () => {
  let schemaHomes: string[];

  beforeAll(() => {
    schemaHomes = [];
  });

  afterAll(() => {
    for (const dir of schemaHomes) removeDir(dir);
  });

  function sha256(path: string): string {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  }

  /** A registered repo whose database `populate` writes in place of the one `init` made. */
  function repoWith(populate: (dbPath: string) => void): { hubHome: string; dir: string; dbPath: string } {
    const hubHome = tempDir("r1b-schema-home");
    schemaHomes.push(hubHome);
    const dir = join(root, `schema-${Math.random().toString(36).slice(2, 8)}`);
    mkdirSync(dir, { recursive: true });
    expect(runCliAt(dir, ["init"], { STAPLE_HOME: hubHome }).status).toBe(0);
    const dbPath = join(dir, ".staple", "staple.db");
    populate(dbPath);
    for (const suffix of ["-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
    return { hubHome, dir, dbPath };
  }

  /** A registered repo whose database is the named (older) fixture. */
  function fixtureRepo(fixture: string): { hubHome: string; dir: string; dbPath: string } {
    return repoWith((dbPath) => copyFileSync(fixturePath(fixture), dbPath));
  }

  /** A registered repo whose database is at this build's latest schema. */
  function currentRepo(): { hubHome: string; dir: string; dbPath: string } {
    return repoWith(writeCurrentWorkspace);
  }

  /** `staple install --from <fake payload> --yes` into the scratch home, in-process and silently. */
  function installRuntime(hubHome: string, version: string, workspaceSchema: number | null): void {
    const payload = writeFakePayload(join(hubHome, "payloads", version), version, { workspaceSchema });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      runInstallCommand(["--home", hubHome, "--bin-dir", join(hubHome, "bin"), "--from", payload, "--no-hooks", "--no-telemetry", "--yes"]);
    } finally {
      log.mockRestore();
      clearHomeOverride();
    }
  }

  function rollbackRuntime(hubHome: string): void {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      runInstallCommand(["--home", hubHome, "--bin-dir", join(hubHome, "bin"), "--rollback", "--yes"]);
    } finally {
      log.mockRestore();
      clearHomeOverride();
    }
  }

  function schemaCheck(dir: string, hubHome: string): CheckResult {
    return check("schema", dir, hubHome);
  }

  /** "JSON output exposes stable fields" — the exact key set, on every outcome. */
  function expectStableShape(found: CheckResult): void {
    expect(Object.keys(found.data).sort()).toEqual([
      "code",
      "config",
      "database",
      "dbPath",
      "repair",
      "running",
      "selected",
    ]);
    expect(Object.keys(found.data.repair as object).sort()).toEqual([
      "changesDatabase",
      "command",
      "migration",
      "rollback",
      "snapshotPath",
    ]);
    expect(Object.keys(found.data.running as object).sort()).toEqual(["path", "source", "version", "workspaceSchema"]);
    expect(Object.keys(found.data.config as object).sort()).toEqual(["path", "present", "schema", "understands"]);
    expect(Object.keys(found.data.database as object).sort()).toEqual(["detection", "schema"]);
  }

  it("passes when the database, the running build and the config agree, and names all three", () => {
    const { hubHome, dir, dbPath } = currentRepo();
    const found = schemaCheck(dir, hubHome);

    expect(found.status).toBe("pass");
    expectStableShape(found);
    expect(found.data.code).toBeNull();
    expect(found.fix).toBeNull();
    expect(found.data.dbPath).toBe(dbPath);
    expect(found.data.database).toEqual({ schema: WORKSPACE_LATEST_VERSION, detection: "stamped" });
    // Doctor ran from this checkout under tsx: the running build IS the repository.
    const running = found.data.running as { source: string; path: string; workspaceSchema: number };
    expect(running.source).toBe("checkout");
    expect(running.workspaceSchema).toBe(WORKSPACE_LATEST_VERSION);
    expect(existsSync(join(running.path, "package.json"))).toBe(true);
    expect(found.data.selected).toBeNull();
    expect((found.data.config as { understands: number }).understands).toBe(1);
    expect(found.data.repair).toEqual({
      command: null,
      changesDatabase: false,
      migration: null,
      snapshotPath: null,
      rollback: null,
    });
    // The human detail carries the three schemas by name.
    expect(found.detail).toContain("Every schema agrees.");
    expect(found.detail).toContain(`database  ${dbPath} is at schema ${WORKSPACE_LATEST_VERSION}`);
    expect(found.detail).toContain(`running   checkout at ${running.path}`);
    expect(found.detail).toContain("selected  no installed runtime");
    expect(found.detail).toContain("config    ");
    expect(found.detail).toContain("changes nothing in the database");
  }, 60_000);

  it("previews a pending migration: from -> to, and the snapshot beside the database", () => {
    const { hubHome, dir, dbPath } = fixtureRepo(FIXTURES.workspaceV5);
    const before = sha256(dbPath);
    const found = schemaCheck(dir, hubHome);

    expect(found.status).toBe("warn");
    expectStableShape(found);
    expect(found.data.code).toBe("migration_pending");
    // Nothing to run: the next open by this build does the upgrade itself.
    expect(found.fix).toBeNull();
    const repair = found.data.repair as { changesDatabase: boolean; migration: unknown; snapshotPath: string };
    expect(repair.changesDatabase).toBe(true);
    expect(repair.migration).toEqual({ from: 5, to: WORKSPACE_LATEST_VERSION });
    // The same function `openWorkspace` names its snapshot with (R1a).
    expect(repair.snapshotPath).toMatch(
      new RegExp(`^${join(dir, ".staple", SNAPSHOT_DIRNAME)}/staple\\.db\\.schema-5\\.\\d{8}T\\d{6}Z-\\d+\\.db$`),
    );
    expect(found.detail).toContain(`migrates 5 -> ${WORKSPACE_LATEST_VERSION} after a verified snapshot to `);
    // A preview, not the upgrade: the file is untouched and no snapshot exists.
    expect(sha256(dbPath)).toBe(before);
    expect(existsSync(join(dir, ".staple", SNAPSHOT_DIRNAME))).toBe(false);
  }, 60_000);

  it("fails on a newer database with the install placeholder when no runtime on the machine can open it", () => {
    const { hubHome, dir, dbPath } = fixtureRepo(FIXTURES.workspaceV99);
    const before = sha256(dbPath);

    const found = schemaCheck(dir, hubHome);
    expect(found.status).toBe("fail");
    expectStableShape(found);
    expect(found.data.code).toBe("database_newer_than_runtime");
    expect(found.data.database).toEqual({ schema: 99, detection: "stamped" });
    expect(found.fix).toEqual({
      id: "schema",
      description: expect.stringContaining("No runtime on this machine understands schema 99"),
      command: INSTALL_FROM_PLACEHOLDER,
    });
    expect((found.data.repair as { changesDatabase: boolean }).changesDatabase).toBe(false);
    expect(found.detail).toContain("This build cannot open the database.");

    // Human output: the exact command under REPAIRS, exit 1, and no write.
    const human = doctor([], dir, hubHome);
    expect(human.status).toBe(1);
    expect(human.stdout).toContain("\nREPAIRS\n");
    expect(human.stdout).toContain(INSTALL_FROM_PLACEHOLDER);
    expect(sha256(dbPath)).toBe(before);
  }, 60_000);

  it("points at the launcher when the SELECTED runtime understands the database and the running build does not", () => {
    const { hubHome, dir } = fixtureRepo(FIXTURES.workspaceV99);
    installRuntime(hubHome, "99.0.0", 99);

    const found = schemaCheck(dir, hubHome);
    expect(found.status).toBe("fail");
    expect(found.data.code).toBe("database_newer_than_runtime");
    const selected = found.data.selected as { version: string; workspaceSchema: number; launcher: string };
    expect(selected.version).toBe("99.0.0");
    expect(selected.workspaceSchema).toBe(99);
    expect(found.fix!.command).toBe(`${selected.launcher} doctor`);
    expect(found.fix!.description).toContain("Use the launcher instead of this checkout");
    expect(found.detail).toContain(`selected  staple 99.0.0 at ${join(hubHome, "runtime", "versions", "99.0.0")} understands 99`);
  }, 90_000);

  /**
   * AC5: "Rollback command restores runtime selection without discarding the
   * newer database." Manufactured the way it happens: a runtime that opened
   * the workspace at 99 is still retained after a newer install that does not.
   * Doctor names the rollback; running it changes the pointer, not the file.
   */
  it("names `install --rollback` when the RETAINED runtime understands the database, and proves it leaves the database alone", () => {
    const { hubHome, dir, dbPath } = fixtureRepo(FIXTURES.workspaceV99);
    installRuntime(hubHome, "99.0.0", 99);
    installRuntime(hubHome, "100.0.0", WORKSPACE_LATEST_VERSION);
    const before = sha256(dbPath);

    const found = schemaCheck(dir, hubHome);
    expect(found.status).toBe("fail");
    expect(found.data.code).toBe("database_newer_than_runtime");
    expect(found.fix!.command).toBe(ROLLBACK_COMMAND);
    expect(found.fix!.description).toContain("retained previous runtime staple 99.0.0");
    expect(found.fix!.description).toContain("changes no database");
    expect((found.data.repair as { rollback: string }).rollback).toBe(ROLLBACK_COMMAND);
    expect(found.detail).toContain(`${ROLLBACK_COMMAND} restores staple 99.0.0 at ${join(hubHome, "runtime", "versions", "99.0.0")} without touching any database`);

    rollbackRuntime(hubHome);

    // Byte-identical, still at 99, and doctor now sends the user to the launcher.
    expect(sha256(dbPath)).toBe(before);
    const after = schemaCheck(dir, hubHome);
    expect((after.data.selected as { version: string }).version).toBe("99.0.0");
    expect(after.data.database).toEqual({ schema: 99, detection: "stamped" });
    expect(after.fix!.command).toBe(`${(after.data.selected as { launcher: string }).launcher} doctor`);
  }, 120_000);

  it("warns when the selected runtime is older than the database this build can open, and names the checkout's payload", () => {
    const { hubHome, dir } = currentRepo();
    installRuntime(hubHome, "5.0.0", 5);

    const found = schemaCheck(dir, hubHome);
    expect(found.status).toBe("warn");
    expect(found.data.code).toBe("selected_runtime_older_than_database");
    const running = found.data.running as { path: string };
    expect(found.fix!.command).toBe(`staple install --from ${join(running.path, "dist-package")} --yes`);
    expect(found.fix!.description).toContain(`understands schema ${WORKSPACE_LATEST_VERSION}`);
    expect(found.data.repair).toMatchObject({ changesDatabase: false, migration: null, rollback: null });
    expect(found.detail).toContain("The launcher's runtime cannot open the database this build can.");
  }, 90_000);

  it("says the install will be followed by a migration when the database is behind BOTH runtimes", () => {
    const { hubHome, dir } = fixtureRepo(FIXTURES.workspaceV5);
    installRuntime(hubHome, "5.0.0", 5);

    const found = schemaCheck(dir, hubHome);
    expect(found.status).toBe("warn");
    expect(found.data.code).toBe("selected_runtime_older_than_database");
    expect(found.fix!.command).toMatch(/^staple install --from .*dist-package --yes$/);
    const repair = found.data.repair as { changesDatabase: boolean; migration: unknown; snapshotPath: string };
    expect(repair.changesDatabase).toBe(true);
    expect(repair.migration).toEqual({ from: 5, to: WORKSPACE_LATEST_VERSION });
    expect(repair.snapshotPath).toContain(`/${SNAPSHOT_DIRNAME}/staple.db.schema-5.`);
  }, 90_000);

  it("fails on a config file stamped newer than this build, and does not rewrite it", () => {
    const { hubHome, dir } = fixtureRepo(FIXTURES.workspaceV6);
    const configFile = join(hubHome, "config.json");
    const newer = `${JSON.stringify({ schemaVersion: 999, fromTheFuture: true }, null, 2)}\n`;
    writeFileSync(configFile, newer);

    const found = schemaCheck(dir, hubHome);
    expect(found.status).toBe("fail");
    expect(found.data.code).toBe("config_newer_than_runtime");
    expect(found.data.config).toEqual({ path: configFile, present: true, schema: 999, understands: 1 });
    expect(found.fix!.command).toBe(INSTALL_FROM_PLACEHOLDER);
    expect(found.fix!.description).toContain("config schema 999");
    expect(readFileSync(configFile, "utf8")).toBe(newer);
  }, 60_000);

  it("is a report, not a repair: --fix --only schema is refused", () => {
    const { hubHome, dir } = fixtureRepo(FIXTURES.workspaceV99);
    const result = doctor(["--fix", "--only", "schema", "--yes"], dir, hubHome);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("is not a repairable check");
  }, 60_000);
});
