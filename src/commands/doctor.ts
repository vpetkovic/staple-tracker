/**
 * `staple doctor` — STA-24 plan §7.
 *
 * > "`staple doctor` is READ-ONLY. … Human output groups pass, warning, and
 * > failure results and ends with exact repair commands. `--json` returns a
 * > stable array of checks and a nonzero status when any required check fails.
 * > `doctor --fix` first runs diagnostics, previews each proposed repair, and
 * > applies only approved, idempotent fixes. It never merges databases, deletes
 * > rollback copies, edits harness configuration without naming the harness, or
 * > requests broader filesystem access."
 *
 * ## The read-only property, structurally
 *
 * Every check below is a function from the machine's state to a `CheckResult`.
 * None of them opens a database for writing, takes a lock, creates a probe file,
 * or repairs anything it finds. The repairs live in a separate map at the bottom
 * of this file and are reachable only through `--fix --only <id> --yes`, so
 * "doctor is read-only without --fix" is a property of the call graph rather
 * than a rule somebody has to remember.
 *
 * The one place that needed care is the UI bind check: there is no synchronous
 * way to ask "could I listen on this port", and this CLI is synchronous end to
 * end. It runs a throwaway `node -e` child that binds and immediately closes,
 * which touches no staple state and leaves nothing behind.
 *
 * ## The consent shape for --fix
 *
 * Plan's TTY matrix row: "Requires `--only <check-id>` and `--yes`; bare
 * `--fix --yes` is rejected." Both, and in that order — naming the check is how
 * the user says WHAT, and `--yes` is how they say YES. Neither implies the
 * other, and `--fix` alone previews.
 */
import { invalidBindings } from "../core/telemetry/config.js";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync, statfsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openSqlite } from "../core/sqlite.js";
import { effectiveConfig, readConfig, resolveHome, setHomeOverride, stapleHome } from "../config/index.js";
import { Hub, absentRowRefusal, describeAbsentRow, isAbsentRow } from "../core/hub.js";
import {
  classifyRegisteredPath,
  describeSecondClaimant,
  findRepointableRows,
  isSecondClaimant,
  releaseSlugCommand,
} from "../core/hub-repair.js";
import {
  describeLayout,
  findMigrationRoot,
  journalPathFor,
  normalizePath,
  readJournal,
  resolveRollbackRequired,
  legacyDbPathFor,
  currentDbPathFor,
  LEGACY_WORKSPACE_DBNAME,
  LEGACY_WORKSPACE_DIRNAME,
  WORKSPACE_DBNAME,
  WORKSPACE_DIRNAME,
} from "../core/path-migration.js";
import { hubSchemaState, workspaceSchemaState } from "../core/schema.js";
import { type FoundWorkspace, findWorkspace } from "../core/workspace.js";
import { assertInTestSandbox } from "../core/test-sandbox.js";
import { QUARANTINE_DIVERGENCE_MS, divergedQuarantine, readQuarantine } from "../core/cloud/quarantine.js";
import { recordedRepositoryPrefix } from "../core/cloud/repository-prefix.js";
import { readMeta, snapshotPathFor } from "../core/open.js";
import { WorkspaceStore } from "../core/store.js";
import { undoneScaffoldOf } from "../core/plan-provenance.js";
import { hasColumn, voidConflictSql, voidedSql } from "../core/visibility.js";
import { LAB_ID_PATTERN, LAB_KEY_PREFIX, isActiveLabFlag, labFlag, labsEnvironment, retiredFlag, type LabScope } from "../core/labs-registry.js";
import { settingKeyFromMetaKey, settingMetaKey } from "../core/settings-registry.js";
import { StapleError } from "../core/types.js";
import {
  defaultBinDir,
  inspectSchemaFacts,
  installStatus,
  planSchemaRepair,
  verifyRuntimeAfterHomeMove,
} from "../install/index.js";
import { readUpdateLock, staleLockReason } from "../core/updates/lock.js";
import { listInstalledVersions } from "../core/updates/retention.js";
import { discoverSkills } from "../core/updates/skills.js";
import { detectExternalRuntimeSwap } from "../core/updates/state.js";
import { pluginCheck } from "../core/plugins/diagnosis.js";
import { runningBuild } from "../package/version.js";
import { uiBundleExists, UI_DIST_DIR } from "../ui/server.js";

export type CheckStatus = "pass" | "warn" | "fail" | "skip";

export interface DoctorFixHandle {
  /** The `--only` token. Always equal to the check's own id. */
  id: string;
  description: string;
  /** The exact command, copy-pasteable, that applies it. */
  command: string;
}

/**
 * The stable shape. STA-37's acceptance criterion "Doctor JSON uses a stable
 * check result shape" is about this interface, and `doctor.test.ts` pins the key
 * set of every result so a field cannot quietly appear or vanish.
 */
export interface CheckResult {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  data: Record<string, unknown>;
  fix: DoctorFixHandle | null;
}

export interface DoctorReport {
  schemaVersion: 1;
  ok: boolean;
  summary: Record<CheckStatus, number>;
  checks: CheckResult[];
}

function result(
  id: string,
  title: string,
  status: CheckStatus,
  detail: string,
  data: Record<string, unknown> = {},
  fix: DoctorFixHandle | null = null,
): CheckResult {
  return { id, title, status, detail, data, fix };
}

/** Every check runs; one throwing must not hide the twelve after it. */
function guard(id: string, title: string, run: () => CheckResult): CheckResult {
  try {
    return run();
  } catch (error) {
    return result(id, title, "fail", `The check itself failed: ${message(error)}`, {
      unexpected: true,
    });
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Every database this file opens for a CHECK goes through one of these two.
 *
 * `openDb()` is the normal opener and it is not usable here: it issues
 * `PRAGMA journal_mode=WAL`, which writes to the file header, and `Hub.open()`
 * additionally runs `migrateHub()` — so a doctor built on either would stamp an
 * unstamped hub, silently repairing the very thing A4 asked it to WARN about.
 *
 * SQLite's read-only mode is what makes "doctor is read-only" a guarantee rather
 * than a claim: a write attempted through these handles fails.
 */
function readOnlyDb(path: string): DatabaseSync {
  return openSqlite(path, { readOnly: true });
}

function hubPresent(): string | null {
  const path = join(stapleHome(), "hub.db");
  return existsSync(path) ? path : null;
}

// ---------------------------------------------------------------- the checks

function checkNodeRuntime(): CheckResult {
  const major = Number(process.versions.node.split(".")[0]);
  // node:sqlite is the hard floor: it is where staple stores everything, and it
  // is only present from 22.5 onward. If this module loaded at all it is there,
  // which is why the check reports rather than probes.
  const status = major >= 22 ? "pass" : "fail";
  return result(
    "node-runtime",
    "Node runtime",
    status,
    `Node ${process.versions.node} on ${process.platform}/${process.arch}; node:sqlite available.`,
    { node: process.versions.node, major, platform: process.platform },
  );
}

function checkHome(): CheckResult {
  const home = resolveHome();
  const exists = existsSync(home.path);
  // Probe the deepest existing ancestor: a home that has not been created yet is
  // normal, and asking whether it is writable means asking about its parent.
  let probe = home.path;
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  let writable = true;
  let problem = "";
  try {
    accessSync(probe, constants.W_OK);
  } catch (error) {
    writable = false;
    problem = message(error);
  }
  return result(
    "home",
    "Machine home",
    writable ? "pass" : "fail",
    writable
      ? `${home.path} (${home.source})${exists ? "" : " — not created yet, which is fine"}`
      : `${home.path} (${home.source}) is not writable: ${problem}`,
    { path: home.path, source: home.source, exists, writable },
  );
}

/** Free space, without creating anything anywhere — `statfs` only reads. */
function checkHomeSpace(): CheckResult {
  const home = resolveHome().path;
  let probe = home;
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  const stats = statfsSync(probe);
  const availableBytes = Number(stats.bavail) * Number(stats.bsize);
  const mb = Math.floor(availableBytes / 1_000_000);
  // 64 MB is not a requirement, it is a smell: staple's own files are tiny, so a
  // machine this full is about to fail at something else.
  const status = mb < 64 ? "warn" : "pass";
  return result(
    "home-space",
    "Disk space",
    status,
    `${mb} MB available on the filesystem holding ${probe}.`,
    { availableBytes, availableMb: mb, probed: probe },
  );
}

function checkConfig(): CheckResult {
  const home = resolveHome().path;
  try {
    const loaded = readConfig(home);
    const unusable = invalidBindings(loaded.config.telemetry);
    if (unusable.length > 0) {
      return result(
        "config",
        "Machine configuration",
        "warn",
        `${loaded.path}: ${unusable.map((b) => `telemetry.bindings[${b.index}] ${b.problem}`).join("; ")}. ` +
          "Kept as written and never used, so readings from that harness home are refused until it is fixed " +
          "(`staple budget bind` replaces it).",
        { path: loaded.path, present: loaded.present, unknownKeys: loaded.unknownKeys, invalidBindings: unusable },
      );
    }
    if (loaded.unknownKeys.length > 0) {
      return result(
        "config",
        "Machine configuration",
        "warn",
        `${loaded.path} carries ${loaded.unknownKeys.join(", ")} — written by a newer staple and ` +
          "preserved unread. Upgrade staple before changing settings in this home.",
        { path: loaded.path, present: loaded.present, unknownKeys: loaded.unknownKeys },
      );
    }
    return result(
      "config",
      "Machine configuration",
      "pass",
      loaded.present ? `${loaded.path} parses and every key is known.` : `No ${loaded.path}; using defaults.`,
      { path: loaded.path, present: loaded.present, unknownKeys: [] },
    );
  } catch (error) {
    return result(
      "config",
      "Machine configuration",
      "fail",
      `The configuration in ${home} could not be read: ${message(error)}`,
      { path: home },
    );
  }
}

function checkLocator(): CheckResult {
  const config = effectiveConfig();
  const { locator, home } = config;
  if (!locator.present) {
    return result("locator", "Bootstrap locator", "pass", `No locator at ${locator.path}; home defaults apply.`, {
      path: locator.path,
      present: false,
    });
  }
  // The plan's edge case: "the locator is only consulted when STAPLE_HOME is
  // unset", so a locator that disagrees with an env-var home is a live trap —
  // the launcher and the shell will resolve two different homes.
  const disagrees = locator.home !== null && normalizePath(locator.home) !== normalizePath(home.value);
  return result(
    "locator",
    "Bootstrap locator",
    disagrees ? "warn" : "pass",
    disagrees
      ? `${locator.path} points at ${locator.home}, but the effective home is ${home.value} (${home.source}). ` +
        "An installed launcher resolves the locator, so it will use a different home than this shell."
      : `${locator.path} -> ${locator.home}`,
    { path: locator.path, present: true, locatorHome: locator.home, effectiveHome: home.value },
  );
}

function integrityOf(dbPath: string): string {
  const db = openSqlite(dbPath, { readOnly: true });
  try {
    const rows = db.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check: string }>;
    return rows.map((r) => r.integrity_check).join("; ");
  } finally {
    db.close();
  }
}

function checkHubDatabase(): CheckResult {
  const path = join(stapleHome(), "hub.db");
  if (!existsSync(path)) {
    return result("hub-database", "Hub database", "pass", `No hub yet at ${path}; it is created on first init.`, {
      path,
      present: false,
    });
  }
  const verdict = integrityOf(path);
  if (verdict !== "ok") {
    return result("hub-database", "Hub database", "fail", `${path} failed integrity_check: ${verdict}`, {
      path,
      present: true,
      integrity: verdict,
    });
  }
  const db = readOnlyDb(path);
  try {
    const state = hubSchemaState(db);
    const data = { path, present: true, integrity: verdict, ...state };
    if (state.current > state.latest) {
      return result(
        "hub-database",
        "Hub database",
        "fail",
        `${path} is at schema version ${state.current}; this build understands ${state.latest}. Upgrade staple.`,
        data,
      );
    }
    /**
     * A4's handoff: `workspaceSchemaState`/`hubSchemaState` "return {current,
     * latest, pending, detection} read-only; surface `detection: 'unstamped'` as
     * a doctor warning."
     *
     * Unstamped means tables exist with no version row, so the runner is
     * ASSUMING version 1. That assumption is right for every database staple
     * ever wrote, and wrong the moment somebody restores a hand-built one — the
     * warning is what makes the assumption visible before a migration acts on it.
     */
    if (state.detection === "unstamped") {
      return result(
        "hub-database",
        "Hub database",
        "warn",
        `${path} has tables but no recorded schema version, so it is being treated as version 1. ` +
          `The next open stamps it. Pending migrations: ${state.pending.join(", ") || "none"}.`,
        data,
      );
    }
    return result(
      "hub-database",
      "Hub database",
      state.pending.length > 0 ? "warn" : "pass",
      state.pending.length > 0
        ? `${path} is at version ${state.current}; ${state.pending.join(", ")} will apply on the next open.`
        : `${path} is at version ${state.current} (${state.detection}), integrity ok.`,
      data,
    );
  } finally {
    db.close();
  }
}

function checkHubRegistrations(): CheckResult {
  const hubPath = join(stapleHome(), "hub.db");
  if (!existsSync(hubPath)) {
    return result("hub-registrations", "Hub registrations", "skip", `No hub yet at ${hubPath}.`, { path: hubPath });
  }
  let hub: Hub | null = null;
  try {
    hub = Hub.openReadOnly();
    const entries = hub.list();
    const missing = entries.filter((e) => !e.available).map((e) => ({ slug: e.slug, path: e.path }));
    const repointable = findRepointableRows(hub);

    // Two slugs, one file. The hub can hold one path per logical workspace, so
    // this is either two clones (the plan allows it, last opened wins) or a
    // genuine duplicate registration.
    //
    // Absent rows are skipped: they hold no path, and normalising two of them
    // gave the current directory twice, which failed this check as one path
    // under two slugs.
    const byPath = new Map<string, string[]>();
    for (const entry of entries) {
      if (isAbsentRow(entry)) continue;
      const key = normalizePath(entry.path);
      byPath.set(key, [...(byPath.get(key) ?? []), entry.slug]);
    }
    const duplicates = [...byPath.entries()]
      .filter(([, slugs]) => slugs.length > 1)
      .map(([path, slugs]) => ({ path, slugs }));

    const data = {
      total: entries.length,
      missing,
      duplicates,
      repointable: repointable.map((r) => ({ slug: r.slug, stored: r.stored, normalized: r.normalized })),
    };

    if (duplicates.length > 0) {
      return result(
        "hub-registrations",
        "Hub registrations",
        "fail",
        `${duplicates.length} database path(s) are registered under more than one slug: ` +
          duplicates.map((d) => `${d.slugs.join(" + ")} -> ${d.path}`).join("; ") +
          ". Staple will not choose; unregister one with a fresh init in the directory you mean to keep.",
        data,
      );
    }
    if (repointable.length > 0) {
      return result(
        "hub-registrations",
        "Hub registrations",
        "warn",
        `${repointable.length} registration(s) store a non-canonical spelling of their path ` +
          `(${repointable.map((r) => r.slug).join(", ")}). Everything works, but path comparisons ` +
          "against them can fail — A1 recorded the /var vs /private/var double spelling this comes from.",
        data,
        {
          id: "hub-registrations",
          description: "Rewrite each stored path as its realpath. Nothing else changes.",
          command: "staple doctor --fix --only hub-registrations --yes",
        },
      );
    }
    if (missing.length > 0) {
      /**
       * Two kinds of row, two sentences. A row with a path names it, and the path
       * is the evidence. An absent row came from an adopted registry and has no
       * path, so printing one gave "alpha ()". What it needs is the verb that
       * attaches it.
       */
      const absent = missing.filter((m) => isAbsentRow(m));
      const gone = missing.filter((m) => !isAbsentRow(m));
      const sentences: string[] = [];
      if (gone.length > 0) {
        sentences.push(
          `${gone.length} registered workspace(s) are not on this machine right now: ` +
            gone.map((m) => `${m.slug} (${m.path})`).join(", ") +
            ". That is normal for another machine's clone; it is a problem if the repository moved — " +
            "run `staple ls` inside it once and resolution will repair the row.",
        );
      }
      if (absent.length > 0) {
        sentences.push(
          `${absent.length} workspace(s) came from an adopted registry and have no database on ` +
            `this machine: ${absent.map((m) => m.slug).join(", ")}. ` +
            "`staple hub registry locate <slug> --path <directory>` attaches one you already have, " +
            "and `staple init` in a clone takes its row over.",
        );
      }
      return result("hub-registrations", "Hub registrations", "warn", sentences.join(" "), data);
    }
    return result(
      "hub-registrations",
      "Hub registrations",
      "pass",
      `${entries.length} workspace(s) registered, all present and canonically spelled.`,
      data,
    );
  } finally {
    try {
      hub?.close();
    } catch {
      /* unwinding */
    }
  }
}

/** The current directory's workspace: layout, ambiguity, schema, identity. */
function checkWorkspace(dir: string, find: FindWorkspace): CheckResult {
  const found = (() => {
    try {
      return { workspace: find(dir), error: null as StapleError | null };
    } catch (error) {
      return { workspace: null, error: error as StapleError };
    }
  })();

  if (found.error) {
    // A5's ambiguity refusal, surfaced rather than thrown. `doctor` exists to
    // explain this state, so it must not be stopped by it.
    return result(
      "workspace",
      "Current workspace",
      "fail",
      found.error.message,
      // A workspace --db or --ws named and doctor could not find is not an ambiguity.
      found.error.detail?.named ? { dir, code: found.error.code, named: found.error.detail.named } : { dir, code: found.error.code, ambiguous: true },
    );
  }
  if (!found.workspace) {
    return result("workspace", "Current workspace", "skip", `No staple workspace at or above ${dir}.`, { dir });
  }

  const { dbPath, layout, root } = found.workspace;
  const db = readOnlyDb(dbPath);
  try {
    const state = workspaceSchemaState(db);
    const probe = new WorkspaceStore(db, "", "");
    const slug = readMeta(probe, "slug");
    const prefix = readMeta(probe, "prefix");
    const data = { dir, root, dbPath, layout, slug, prefix, ...state };

    if (!slug || !prefix) {
      return result(
        "workspace",
        "Current workspace",
        "fail",
        `${dbPath} has no slug/prefix metadata, so nothing can identify it. It is not a staple workspace ` +
          "this build wrote.",
        data,
      );
    }
    if (state.current > state.latest) {
      return result(
        "workspace",
        "Current workspace",
        "fail",
        `${dbPath} is at schema version ${state.current}; this build understands ${state.latest}. Upgrade staple.`,
        data,
      );
    }
    if (state.detection === "unstamped") {
      return result(
        "workspace",
        "Current workspace",
        "warn",
        `${dbPath} has tables but no recorded schema version, so it is being treated as version 1. ` +
          "The next open stamps it.",
        data,
      );
    }
    if (layout === "legacy") {
      return result(
        "workspace",
        "Current workspace",
        "warn",
        `"${slug}" (${prefix}) still stores its state in the legacy layout at ${dbPath}. ` +
          "It works; the compatibility window will not last forever.",
        data,
        {
          id: "workspace",
          description: "Not a doctor fix — path migration is its own journalled command.",
          command: "staple migrate --yes",
        },
      );
    }
    return result(
      "workspace",
      "Current workspace",
      "pass",
      `"${slug}" (${prefix}) at ${dbPath}, schema ${state.current}.`,
      data,
    );
  } finally {
    db.close();
  }
}

/**
 * Database schema vs runtime schema vs config schema, and the one command that
 * reconciles them (STA-164).
 *
 * The `workspace` check above says a newer file cannot be opened; this one says
 * BY WHICH runtime, names the other runtimes on the machine, and previews what
 * the next open would do to the file. The verdict and the command come from
 * `planSchemaRepair`, the same function the open refusal appends, so doctor
 * and the error a user just hit agree. `data.code` is the stable, machine-
 * readable reason; `data.repair` is the preview.
 */
function checkSchema(dir: string, find: FindWorkspace): CheckResult {
  let found;
  try {
    found = find(dir);
  } catch {
    return result("schema", "Schema compatibility", "skip", "The current workspace does not resolve.", { dir });
  }
  if (!found) {
    return result("schema", "Schema compatibility", "skip", `No staple workspace at or above ${dir}.`, { dir });
  }

  const { dbPath } = found;
  const home = resolveHome().path;
  const facts = inspectSchemaFacts({ dbPath, home, binDir: defaultBinDir() });
  const plan = planSchemaRepair(facts);
  const { database, running, selected, config } = facts;
  // The real path carries the open's own timestamp and pid; this one shows the
  // directory and the naming, from the same function, so nothing is duplicated.
  const snapshotPath = plan.migration ? snapshotPathFor(dbPath, plan.migration.from, new Date()) : null;

  const data = {
    dbPath,
    database: { schema: database.current, detection: database.detection },
    running,
    selected,
    config,
    code: plan.code,
    repair: {
      command: plan.command,
      changesDatabase: plan.changesDatabase,
      migration: plan.migration,
      snapshotPath,
      rollback: plan.rollback,
    },
  };

  const lines = [
    `database  ${dbPath} is at schema ${database.current}`,
    `running   ${running.source} at ${running.path}${running.version ? ` (staple ${running.version})` : ""} ` +
      `understands ${running.workspaceSchema}`,
    selected
      ? `selected  staple ${selected.version} at ${selected.path} understands ` +
        `${selected.workspaceSchema ?? "(undeclared)"}; launcher ${selected.launcher}`
      : "selected  no installed runtime; the launcher selects nothing",
    `config    ${config.present ? `${config.path} is at schema ${config.schema ?? "(unstamped)"}` : `no ${config.path}`}` +
      `; this build understands ${config.understands}`,
    plan.migration
      ? `next open by the running build migrates ${plan.migration.from} -> ${plan.migration.to} after a ` +
        `verified snapshot to ${snapshotPath}`
      : "next open by the running build changes nothing in the database",
    plan.rollback
      ? `${plan.rollback} restores staple ${selected!.previousVersion} at ${selected!.previousVersionPath} ` +
        "without touching any database"
      : "no previous runtime is retained, so there is nothing to roll back to",
  ];
  const verdict = {
    database_newer_than_runtime: "This build cannot open the database.",
    config_newer_than_runtime: "This build cannot read the configuration without rewriting it.",
    selected_runtime_older_than_database: "The launcher's runtime cannot open the database this build can.",
    migration_pending: "A migration is pending.",
  };
  const status = plan.code === null ? "pass" : plan.code.endsWith("_newer_than_runtime") ? "fail" : "warn";
  const detail = [plan.code ? verdict[plan.code] : "Every schema agrees.", ...lines.map((l) => `    ${l}`)].join(
    "\n",
  );

  return result(
    "schema",
    "Schema compatibility",
    status,
    detail,
    data,
    plan.command
      ? {
          id: "schema",
          description: `Not a doctor fix — ${plan.description}`,
          command: plan.command,
        }
      : null,
  );
}

/** Does the hub agree with the workspace the current directory actually resolves to? */
function checkWorkspaceHubLink(dir: string, find: FindWorkspace): CheckResult {
  let found;
  try {
    found = find(dir);
  } catch {
    return result("workspace-hub-link", "Hub link", "skip", "The current workspace does not resolve.", { dir });
  }
  if (!found) {
    return result("workspace-hub-link", "Hub link", "skip", `No staple workspace at or above ${dir}.`, { dir });
  }

  const db = readOnlyDb(found.dbPath);
  let slug: string | null;
  let prefix: string | null;
  try {
    const probe = new WorkspaceStore(db, "", "");
    slug = readMeta(probe, "slug");
    prefix = readMeta(probe, "prefix");
  } finally {
    db.close();
  }
  if (!slug || !prefix) {
    return result("workspace-hub-link", "Hub link", "skip", "The workspace has no identity to look up.", { dir });
  }

  if (!hubPresent()) {
    return result("workspace-hub-link", "Hub link", "skip", "No hub database yet.", { dir });
  }
  let hub: Hub | null = null;
  try {
    hub = Hub.openReadOnly();
    const entry = hub.findBySlug(slug);
    const here = normalizePath(found.dbPath);
    /**
     * `registeredPath` is the raw stored spelling, which is the fact about the
     * hub; `registeredPathNormalized` is what every comparison here uses, and the
     * two differ on a real macOS hub holding the `/var` spelling. Both are
     * present on every branch that reports `data` at all, and so are the two
     * STA-285 keys, so a consumer does not have to test the status to know the
     * shape.
     */
    // An absent row has no registered path, and normalising its `""` would report
    // the current directory as one.
    const registeredHere = entry !== undefined && !isAbsentRow(entry) ? entry : undefined;
    const data = {
      slug,
      prefix,
      dbPath: here,
      registeredPath: registeredHere?.path ?? null,
      registeredPathNormalized: registeredHere ? normalizePath(registeredHere.path) : null,
      secondClaimant: null as string | null,
      sharedRepositoryId: null as string | null,
      unreadableReason: null as string | null,
    };

    if (!entry) {
      return result(
        "workspace-hub-link",
        "Hub link",
        "warn",
        `"${slug}" is not registered in the hub. Local commands work; --ws and hub views cannot find it. ` +
          "Any command that resolves by walking up repairs this automatically.",
        data,
      );
    }
    if (entry.prefix !== prefix) {
      return result(
        "workspace-hub-link",
        "Hub link",
        "fail",
        `The hub registers "${slug}" with prefix ${entry.prefix}, but ${found.dbPath} is stamped ${prefix}. ` +
          "Staple will not renumber either one — two workspaces have collided on a slug. " +
          "Re-init one of them under a different --slug.",
        data,
      );
    }
    /**
     * An absent row: the hub knows this slug from an adopted registry and has no path
     * for it. Walk-up repair attaches it here when the identity matches, and refuses
     * otherwise. `absentRowRefusal` makes that decision for both, so this check says
     * what repair did. It used to normalise `""` to the current directory, and
     * `classifyRegisteredPath` then called that directory an unreadable second claimant.
     */
    if (isAbsentRow(entry)) {
      const refusal = absentRowRefusal(entry, here);
      if (refusal !== null) return result("workspace-hub-link", "Hub link", "fail", refusal, data);
      return result(
        "workspace-hub-link",
        "Hub link",
        "warn",
        `The hub lists "${slug}" from an adopted registry with no database on this machine, and ` +
          `it resolves here to ${found.dbPath} with the identity the hub recorded. Normal ` +
          "resolution attaches it here; if you are seeing this, the repair could not write to the hub.",
        data,
      );
    }
    const registered = normalizePath(entry.path);
    if (registered !== here) {
      /**
       * STA-285. This branch used to say one thing — "normal resolution repairs
       * this" — and there are two reasons to be standing in it. Resolution DID
       * decline to repair when the registered path still holds a live workspace
       * database, and that is a report, not a failed write.
       *
       * It is also the only surface that can see this state. The second copy is
       * not registered, so `hub-registrations` cannot enumerate it and no view
       * of the hub alone will ever mention it; the evidence exists only for a
       * command standing in one of the two directories. That is why the check
       * lives here rather than beside the repointable-row sweep.
       */
      const verdict = classifyRegisteredPath(registered, here, slug);
      if (isSecondClaimant(verdict)) {
        return result(
          "workspace-hub-link",
          "Hub link",
          "fail",
          describeSecondClaimant({ slug, registered, opened: here, verdict }),
          {
            ...data,
            secondClaimant: registered,
            sharedRepositoryId:
              verdict.kind === "same-workspace" ? verdict.sharedRepositoryId : null,
            unreadableReason: verdict.kind === "unreadable" ? verdict.reason : null,
          },
          /**
           * Not a `--fix`, and it must not become one: repointing the row would be
           * doctor picking which copy is real, which is the one thing this check
           * exists to refuse. But a failure with no executable way out is worse
           * than the state it reports, so the handle carries the command that
           * releases the slug and lets the operator choose. Same shape the
           * `workspace` check uses for `staple migrate`.
           */
          {
            id: "workspace-hub-link",
            description:
              "Not a doctor fix — Staple will not take a registration from a path it cannot rule " +
              "out. Move one aside, or release the slug and re-register the one you want (refused " +
              "while cross-workspace links name it; the re-created row carries no repository_id):",
            command: releaseSlugCommand(slug),
          },
        );
      }
      return result(
        "workspace-hub-link",
        "Hub link",
        "warn",
        `The hub points "${slug}" at ${entry.path}, but it resolves here to ${found.dbPath}. ` +
          "Nothing there claims to be this workspace, so normal resolution repairs it; if you are " +
          "seeing this, the repair could not write to the hub.",
        data,
      );
    }
    return result("workspace-hub-link", "Hub link", "pass", `"${slug}" (${prefix}) -> ${entry.path}`, data);
  } finally {
    try {
      hub?.close();
    } catch {
      /* unwinding */
    }
  }
}

/**
 * Migration journals. Plan §3: "On startup, `init`, bare `staple`, and `doctor`
 * inspect the journal before normal resolution."
 */
function checkMigrationJournal(dir: string): CheckResult {
  const root = findMigrationRoot(dir);
  if (!root) {
    return result("migration-journal", "Migration journal", "skip", `No staple workspace at or above ${dir}.`, {
      dir,
    });
  }
  let journal;
  try {
    journal = readJournal(root);
  } catch (error) {
    // parseJournal refuses an unreadable journal rather than treating it as
    // absent, which is exactly right and exactly what doctor should report.
    return result(
      "migration-journal",
      "Migration journal",
      "fail",
      `${journalPathFor(root)} could not be read: ${message(error)}`,
      { root, path: journalPathFor(root) },
    );
  }
  if (!journal) {
    return result("migration-journal", "Migration journal", "pass", `No migration in flight at ${root}.`, { root });
  }

  const data = {
    root,
    path: journalPathFor(root),
    migrationId: journal.migrationId,
    state: journal.state,
    sourcePath: journal.sourcePath,
    targetPath: journal.targetPath,
    backupPath: journal.backupPath,
    hub: journal.hub,
  };

  if (journal.state === "complete") {
    const hubProblem = journal.hub.error;
    return result(
      "migration-journal",
      "Migration journal",
      hubProblem ? "warn" : "pass",
      hubProblem
        ? `Migration ${journal.migrationId} completed, but its hub repair did not: ${hubProblem}`
        : `Migration ${journal.migrationId} completed. The rollback copy at ${journal.backupPath} is ` +
          "retained until you delete it.",
      data,
    );
  }

  if (journal.state === "rollback_required") {
    /**
     * A5's handoff: "`rollback_required` is YOURS to clear via `doctor --fix` —
     * only an operator chooses between divergent histories."
     *
     * So the fix names both sides and demands one. `--keep legacy` is listed
     * first in the description because it is the conservative side: in every
     * state that records `rollback_required`, the legacy database is still
     * untouched and still canonical.
     */
    return result(
      "migration-journal",
      "Migration journal",
      "fail",
      `Migration ${journal.migrationId} failed after installing ${journal.targetPath} and needs a decision.\n` +
        `    new     ${journal.targetPath}${existsSync(journal.targetPath) ? "" : "  (MISSING)"}\n` +
        `    legacy  ${journal.sourcePath}${existsSync(journal.sourcePath) ? "  (untouched)" : "  (MISSING)"}\n` +
        `    journal ${journalPathFor(root)}\n` +
        "    Staple will not choose between them. Inspect both, then name the one you keep.",
      data,
      {
        id: "migration-journal",
        description:
          "Keep one side and move the other aside. Neither database is ever deleted. " +
          "--keep legacy is the conservative choice: the legacy database is untouched in this state.",
        command: "staple doctor --fix --only migration-journal --yes --keep legacy|new",
      },
    );
  }

  return result(
    "migration-journal",
    "Migration journal",
    "fail",
    `Migration ${journal.migrationId} was interrupted at "${journal.state}" and has not finished. ` +
      "Nothing will open this workspace until it does.",
    data,
    {
      id: "migration-journal",
      description: "Not a doctor fix — resuming is the migration runner's own job, and it is idempotent.",
      command: "staple migrate --yes",
    },
  );
}

/**
 * Databases sitting in the resolved repository that the hub does not know about.
 *
 * Bounded to ONE directory on purpose. A1's quirk #7 describes how these appear:
 * "`staple init` in a second directory whose basename slugifies to an
 * already-registered slug FAILS with exit 4 conflict — but only AFTER it has
 * created and stamped the second database on disk", leaving a real unregistered
 * workspace behind. Finding those in general is a SCAN, which is `staple
 * discover`'s job and needs an explicit root; doctor looks only where it already
 * is, and never asks for broader filesystem access (plan §7).
 */
function checkOrphanWorkspaces(dir: string): CheckResult {
  const layout = describeLayout(dir);
  const candidates = [
    { path: currentDbPathFor(dir), layout: "current" as const, present: layout.currentPresent },
    { path: legacyDbPathFor(dir), layout: "legacy" as const, present: layout.legacyPresent },
  ].filter((c) => c.present);

  if (candidates.length === 0) {
    return result("orphan-workspaces", "Unregistered databases", "skip", `No database in ${dir} itself.`, { dir });
  }

  let hub: Hub | null = null;
  try {
    const registered = new Set<string>();
    if (hubPresent()) {
      hub = Hub.openReadOnly();
      for (const entry of hub.list()) registered.add(normalizePath(entry.path));
    }
    const orphans: Array<{ path: string; slug: string | null; prefix: string | null }> = [];
    for (const candidate of candidates) {
      if (registered.has(normalizePath(candidate.path))) continue;
      const db = readOnlyDb(candidate.path);
      try {
        const probe = new WorkspaceStore(db, "", "");
        orphans.push({
          path: candidate.path,
          slug: readMeta(probe, "slug"),
          prefix: readMeta(probe, "prefix"),
        });
      } finally {
        db.close();
      }
    }
    if (orphans.length === 0) {
      return result("orphan-workspaces", "Unregistered databases", "pass", `Every database in ${dir} is registered.`, {
        dir,
        checked: candidates.map((c) => c.path),
      });
    }
    return result(
      "orphan-workspaces",
      "Unregistered databases",
      "warn",
      `${orphans.length} database(s) here are not in the hub: ` +
        orphans.map((o) => `${o.path} (${o.slug ?? "no slug"}/${o.prefix ?? "no prefix"})`).join(", ") +
        ". A failed init leaves these behind. Run `staple init` here to register it, or delete it.",
      { dir, orphans },
    );
  } finally {
    try {
      hub?.close();
    } catch {
      /* unwinding */
    }
  }
}

/**
 * The pickup plan's own health (STA-170, design/queue.md "Storage").
 *
 * Three facts nothing else surfaces, because every ordinary listing JOINs
 * `queue_entries` to `issues` and so cannot show a row whose issue is gone, and
 * because rank exhaustion is invisible until the write that renumbers:
 *
 *   - the revision and the entry count, which is what a caller compares a stale
 *     `--base N` against;
 *   - ORPHANED entries. `queue_entries.issue_id` is `REFERENCES issues(id) ON
 *     DELETE CASCADE`, so this is only reachable by deleting rows with foreign
 *     keys disabled — a hand-edited file. Such an entry is in no listing, is
 *     never picked up, and still holds a rank;
 *   - EXHAUSTED rank gaps. Two neighbours less than 2 apart mean the next insert
 *     between them renumbers the whole plan inside its own transaction. That is
 *     correct and by design; it is worth saying out loud only because it is the
 *     one write that is O(n) rather than O(1).
 *
 * Read-only like every other check: one `SELECT` over a read-only handle, and
 * no repair — a rank is renumbered by the next ordinary `queue mv`, and an
 * orphan is not something doctor should silently delete.
 */
function checkQueue(dir: string, find: FindWorkspace): CheckResult {
  const id = "queue";
  const title = "Pickup queue";
  let found;
  try {
    found = find(dir);
  } catch {
    return result(id, title, "skip", "The current workspace does not resolve.", { dir });
  }
  if (!found) return result(id, title, "skip", `No staple workspace at or above ${dir}.`, { dir });

  const { dbPath } = found;
  const db = readOnlyDb(dbPath);
  try {
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'queue_entries'")
      .get() as { name: string } | undefined;
    if (!table) {
      // Older than workspace migration 008. The next open adds the table; there
      // is nothing wrong with a file that predates the feature.
      return result(id, title, "skip", `${dbPath} predates the queue table; there is no plan to check.`, { dbPath });
    }

    const revisionRow = db.prepare("SELECT value FROM meta WHERE key = 'queue_revision'").get() as
      | { value: string }
      | undefined;
    const revision = Number(revisionRow?.value ?? 0);
    const rows = db
      .prepare(
        `SELECT q.issue_id AS issueId, q.rank AS rank, i.identifier AS identifier
           FROM queue_entries q LEFT JOIN issues i ON i.id = q.issue_id
          ORDER BY q.rank`,
      )
      .all() as unknown as Array<{ issueId: string; rank: number; identifier: string | null }>;

    const orphans = rows.filter((row) => row.identifier === null).map((row) => row.issueId);
    const gaps: string[] = [];
    for (let index = 1; index < rows.length; index += 1) {
      if (rows[index]!.rank - rows[index - 1]!.rank < 2) {
        gaps.push(`${rows[index - 1]!.identifier ?? rows[index - 1]!.issueId} → ${rows[index]!.identifier ?? rows[index]!.issueId}`);
      }
    }
    const data = { dbPath, revision, entries: rows.length, orphans, exhaustedGaps: gaps };

    if (orphans.length > 0) {
      return result(
        id,
        title,
        "warn",
        `${orphans.length} queue entr${orphans.length === 1 ? "y references an issue" : "ies reference issues"} that no longer exist ` +
          `(${orphans.join(", ")}). Nothing lists them and nothing picks them up, but they hold a rank. The table cascades ` +
          "on delete, so this only happens when rows were deleted with foreign keys off.",
        data,
      );
    }
    if (gaps.length > 0) {
      return result(
        id,
        title,
        "warn",
        `${rows.length} entr${rows.length === 1 ? "y" : "ies"} at revision ${revision}; ${gaps.length} rank gap(s) are ` +
          `exhausted (${gaps.join(", ")}). The next insert there renumbers the whole plan in the same transaction — ` +
          "correct, just no longer a single-row write.",
        data,
      );
    }
    return result(
      id,
      title,
      "pass",
      rows.length === 0
        ? `The plan is empty at revision ${revision}; every open issue is in the unqueued band.`
        : `${rows.length} entr${rows.length === 1 ? "y" : "ies"} at revision ${revision}, every issue present and every rank gap open.`,
      data,
    );
  } finally {
    db.close();
  }
}

/**
 * Does this workspace number its issues the way its repository does?
 *
 * A workspace takes its repository's prefix once, when it joins (`cloud/repository-prefix.ts`),
 * and nothing re-stamps it afterwards: a prefix is in every identifier the workspace ever
 * printed. So a workspace that disagrees — joined on a build that did not take the prefix,
 * or raced another device to be first — is reported here rather than repointed, with both
 * prefixes, so a person can see which identifiers are this machine's alone.
 */
function checkRepositoryPrefix(dir: string, find: FindWorkspace): CheckResult {
  const id = "repository-prefix";
  const title = "Repository prefix";
  let found;
  try {
    found = find(dir);
  } catch {
    return result(id, title, "skip", "The current workspace does not resolve.", { dir });
  }
  if (!found) return result(id, title, "skip", `No staple workspace at or above ${dir}.`, { dir });
  const db = readOnlyDb(found.dbPath);
  try {
    const local = (db.prepare("SELECT value FROM meta WHERE key = 'prefix'").get() as { value: string } | undefined)?.value ?? null;
    const recorded = recordedRepositoryPrefix(db);
    const data = { dbPath: found.dbPath, workspacePrefix: local, repositoryPrefix: recorded };
    if (recorded === null) {
      return result(id, title, "skip", "This workspace has not synchronized with a repository that declares a prefix.", data);
    }
    if (local === recorded) {
      return result(id, title, "pass", `This workspace numbers its issues ${local}-N, as its repository does.`, data);
    }
    return result(
      id,
      title,
      "warn",
      `This workspace numbers its issues ${local}-N, and its repository numbers them ${recorded}-N. Issues created ` +
        `here get ${local} identifiers the other devices do not share. Staple does not re-stamp a workspace after ` +
        `it has joined — its prefix is in every identifier it has printed — so this is reported, not repaired.`,
      data,
    );
  } finally {
    db.close();
  }
}

/**
 * Is anything this workspace pulled waiting on something it does not hold?
 *
 * An entity naming what never arrived — a comment on an issue the repository lacks, an edit
 * of an issue whose create is nowhere — is set aside and the rest of a sync applies
 * (`cloud/quarantine.ts`); it lands once what it names arrives. Listed here, with what each
 * names, so a person can see what is waiting and on what.
 */
function checkSyncQuarantine(dir: string, find: FindWorkspace): CheckResult {
  const id = "sync-quarantine";
  const title = "Synchronized entities waiting";
  let found;
  try {
    found = find(dir);
  } catch {
    return result(id, title, "skip", "The current workspace does not resolve.", { dir });
  }
  if (!found) return result(id, title, "skip", `No staple workspace at or above ${dir}.`, { dir });
  const db = readOnlyDb(found.dbPath);
  try {
    const waiting = readQuarantine(db).map((item) => ({ entity: item.entity, entityId: item.entityId, names: item.what, since: item.since }));
    const diverged = divergedQuarantine(db).map((item) => ({ entity: item.entity, entityId: item.entityId, names: item.what, since: item.since }));
    const data = { dbPath: found.dbPath, waiting, diverged };
    /**
     * Waiting across a restore that has been read, or for more than a week: nothing is going to
     * bring what it names, and this device disagrees with every device that holds it. Never a
     * quiet wait (`divergedQuarantine`).
     */
    if (diverged.length > 0) {
      return result(
        id,
        title,
        "fail",
        `${diverged.length} set aside will not land on their own — waiting since before a restore this workspace has read, or for more than ${QUARANTINE_DIVERGENCE_MS / 86_400_000} days — and this workspace diverges from every device that holds them: ` +
          diverged.map((item) => `${item.entity} ${item.entityId} names ${item.names}, which is missing here (waiting since ${item.since})`).join("; ") +
          ". Nothing on the repository's timeline brings it: the device that wrote it has to send it, or the entity has to be removed.",
        data,
      );
    }
    if (waiting.length === 0) return result(id, title, "pass", "Nothing this workspace pulled is waiting on something it does not hold.", data);
    return result(
      id,
      title,
      "warn",
      `${waiting.length} set aside, each naming something this workspace does not hold yet: ` +
        waiting.map((item) => `${item.entity} ${item.entityId} (names ${item.names})`).join("; ") +
        ". Everything else applied; each lands once what it names arrives.",
      data,
    );
  } finally {
    db.close();
  }
}

/**
 * Did two devices disagree about a voided record?
 *
 * One voids a ticket offline while another claims it, moves it or files work under it; both writes
 * land, and nobody told either writer (`voidConflictSql`). Such a record is shown everywhere
 * rather than hidden, and refuses writes, until a person decides. A report and never a repair:
 * whether the work or the void was the mistake is the person's to say. Asked whatever the
 * `retraction` experiment says, as the void itself holds.
 */
function checkVoidConflicts(dir: string, find: FindWorkspace): CheckResult {
  const id = "void-conflicts";
  const title = "Voided records";
  let found;
  try {
    found = find(dir);
  } catch {
    return result(id, title, "skip", "The current workspace does not resolve.", { dir });
  }
  if (!found) return result(id, title, "skip", `No staple workspace at or above ${dir}.`, { dir });
  const db = readOnlyDb(found.dbPath);
  try {
    if (!hasColumn(db, "issues", "voided_at")) return result(id, title, "skip", `${found.dbPath} predates voids; nothing in it is voided.`, { dbPath: found.dbPath });
    const open = db
      .prepare(
        `SELECT identifier, title, status, checkout_agent AS checkedOutBy, voided_by AS voidedBy, void_reason AS reason,
                EXISTS (SELECT 1 FROM sync_conflicts c WHERE c.entity = 'issue' AND c.entity_id = issues.id AND c.field = 'status' AND c.resolved_at IS NULL) AS contested,
                status IN (SELECT id FROM workspace_statuses WHERE category = 'cancelled') AS settled,
                id, parent_id, origin_kind, origin_id, void_root
           FROM issues WHERE ${voidConflictSql(db)} ORDER BY created_at, rowid`,
      )
      .all() as Array<{ identifier: string; title: string; status: string; checkedOutBy: string | null; voidedBy: string | null; reason: string | null; contested: number; settled: number; id: string; parent_id: string | null; origin_kind: string; origin_id: string | null; void_root: string | null }>;
    const beneath = db
      .prepare(
        `SELECT i.identifier, i.title, i.status, p.identifier AS parent FROM issues i JOIN issues p ON p.id = i.parent_id
          WHERE i.voided_at IS NULL AND ${voidedSql(db, "p")} ORDER BY i.created_at, i.rowid`,
      )
      .all() as Array<{ identifier: string; title: string; status: string; parent: string }>;
    const data = { dbPath: found.dbPath, open: open.map(({ identifier, title, status, checkedOutBy, voidedBy, reason, contested }) => ({ identifier, title, status, checkedOutBy, voidedBy, reason, contested: contested === 1 })), beneath };
    if (open.length + beneath.length === 0) return result(id, title, "pass", "No voided record is open, claimed or above one that is not voided.", data);
    return result(
      id,
      title,
      "warn",
      [
        "Two devices disagreed about a void, so these stay in sight until a person decides:",
        ...open.map((row) => ({ ...row, undone: undoneScaffoldOf(db, row) })).map(
          (row) =>
            `    ${row.identifier} "${row.title}" was voided by ${row.voidedBy ?? "somebody"} (${row.reason ?? "no reason recorded"}) and is ${row.status}${row.checkedOutBy ? `, checked out by ${row.checkedOutBy}` : ""}. ` +
            // Its scaffold was undone: no restore brings it back under an idea.
            `Keep the work: ${row.undone === null ? `staple void restore ${row.identifier} --person` : `scaffold ${row.undone.identifier ?? row.undone.ideaNumber ?? row.undone.title} again and carry it over to the fresh task`}.${row.contested === 1 ? " Keep the void: settle its status with staple cloud conflicts." : row.settled === 1 ? ` Keep the void: staple release ${row.identifier} --if-stale 1m.` : ""}`,
        ),
        ...beneath.map(
          (row) =>
            `    ${row.identifier} "${row.title}" is ${row.status} under ${row.parent}, which is voided. ` +
            `Restore ${row.parent}, void ${row.identifier} too, or move it: staple move ${row.identifier} --none.`,
        ),
      ].join("\n"),
      data,
    );
  } finally {
    db.close();
  }
}

/**
 * What this process, this computer and this workspace hold for experiments (`labs-registry.ts`)
 * that the running build does not apply: `STAPLE_LABS` overrides and the entries it ignores,
 * `labs` ids in `config.json` and `labs.<id>` rows in the workspace that are from a newer staple,
 * belong to the other scope, cannot be read, or name a flag that graduated, retired or left Labs.
 *
 * A report and never a repair, and on purpose: a graduated or retired row is never read, and it is
 * never deleted either, because a synced delete would switch the feature off on an older device
 * that still gates on it. There is no `--fix` for this check, and none may be added.
 */
type LabEntryKind = "unknown" | "other-scope" | "unreadable" | "graduated" | "retired" | "left";

interface LabEntry {
  /** As stored: `labs.<id>` in a workspace, the id inside `config.json`'s `labs`. */
  key: string;
  id: string;
  kind: LabEntryKind;
  /** The stored value as JSON text, exactly as kept. */
  stored: string;
  /** One sentence for the human report. */
  note: string;
}

/** Why a stored entry for `id` in a `scope` store is not one this build reads, or null when it is. */
function classifyLabEntry(id: string, scope: LabScope): { kind: LabEntryKind; note: string } | null {
  // The id grammar is fixed forever, so no staple, newer or older, writes or reads such an id.
  if (!LAB_ID_PATTERN.test(id)) return { kind: "unknown", note: "not a valid experiment id, so no staple reads it: kept unread" };
  const flag = labFlag(id);
  if (flag) {
    if (flag.scope !== scope) {
      return { kind: "other-scope", note: `${flag.scope === "workspace" ? "a workspace" : "a computer"} experiment, which is never read from here` };
    }
    if (flag.stage === "graduated") return { kind: "graduated", note: `graduated in ${flag.graduatedIn}: on for everybody, the row kept unread` };
    if (flag.stage === "retired") return { kind: "retired", note: `retired in ${flag.removedIn}: off for everybody, the row kept unread` };
    return isActiveLabFlag(flag) ? null : { kind: "unknown", note: "not an experiment this staple reads" };
  }
  const gone = retiredFlag(id);
  if (gone) return { kind: "left", note: `left Labs in ${gone.in} (${gone.outcome}): nothing reads it, the row kept unread` };
  return { kind: "unknown", note: "not an experiment this staple knows, likely from a newer staple: kept unread" };
}

function describeLabEntries(where: string, entries: readonly LabEntry[]): string {
  return `${where}: ${entries.map((entry) => `${entry.key} = ${entry.stored} (${entry.note})`).join("; ")}`;
}

function checkLabs(dir: string, find: FindWorkspace): CheckResult {
  const id = "labs";
  const title = "Experiments";

  const env = labsEnvironment();
  const overrides = [...env.overrides].map(([flag, on]) => ({ id: flag, on }));
  const ignored = env.ignored.map((item) => ({ entry: item.entry, id: item.id, reason: item.reason, message: item.message }));

  // This computer: the ids in config.json's labs this build does not read.
  const home = resolveHome().path;
  let computer: { path: string; refusal: string | null; entries: LabEntry[] };
  try {
    const loaded = readConfig(home);
    const entries: LabEntry[] = [];
    for (const flagId of loaded.unknownLabIds) {
      const why = classifyLabEntry(flagId, "computer") ?? { kind: "unknown" as const, note: "not read by this staple" };
      entries.push({ key: flagId, id: flagId, ...why, stored: JSON.stringify(loaded.labsRaw[flagId]) ?? "null" });
    }
    computer = { path: loaded.path, refusal: null, entries };
  } catch (error) {
    computer = { path: join(home, "config.json"), refusal: message(error), entries: [] };
  }

  // This workspace: every labs.* row, through a read-only handle.
  let workspace: { dbPath: string | null; note: string | null; entries: LabEntry[] };
  let found: FoundWorkspace | null = null;
  let unresolved: string | null = null;
  try {
    found = find(dir);
  } catch (error) {
    unresolved = `The current workspace does not resolve: ${message(error)}`;
  }
  if (!found) {
    workspace = { dbPath: null, note: unresolved ?? `No staple workspace at or above ${dir}.`, entries: [] };
  } else {
    const db = readOnlyDb(found.dbPath);
    try {
      const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get() !== undefined;
      // A database with no settings table holds no experiment; the schema check reports what it is.
      const rows = !hasMeta ? [] : db
        .prepare("SELECT key, value FROM meta WHERE key >= ? AND key < ? ORDER BY key")
        .all(settingMetaKey(LAB_KEY_PREFIX), settingMetaKey(`${LAB_KEY_PREFIX.slice(0, -1)}/`)) as Array<{ key: string; value: string }>;
      // The store's own decoder judges an experiment's row, so doctor and a gate never disagree.
      const probe = new WorkspaceStore(db, "", "");
      const named = new WorkspaceStore(db, (hasMeta ? readMeta(probe, "slug") : null) ?? basename(found.root), "");
      const entries: LabEntry[] = [];
      for (const row of rows) {
        const key = settingKeyFromMetaKey(row.key) ?? row.key;
        const flagId = key.slice(LAB_KEY_PREFIX.length);
        const why = classifyLabEntry(flagId, "workspace");
        if (why) {
          entries.push({ key, id: flagId, ...why, stored: row.value });
          continue;
        }
        const unreadable = named.labFlagState(flagId).unreadable;
        if (unreadable) {
          const forced = env.overrides.get(flagId);
          const reads = forced === undefined ? "the experiment reads as off" : `the experiment reads as off in every process STAPLE_LABS does not force (this one forces it ${forced ? "on" : "off"})`;
          entries.push({ key, id: flagId, kind: "unreadable", stored: row.value, note: `${unreadable.replace(/\.$/, "")}; ${reads}` });
        }
      }
      workspace = { dbPath: found.dbPath, note: null, entries };
    } finally {
      db.close();
    }
  }

  const data = { env: { raw: env.raw, overrides, ignored }, computer, workspace };
  const attention = (entry: LabEntry) => entry.kind === "unknown" || entry.kind === "other-scope" || entry.kind === "unreadable";
  const kept = (entry: LabEntry) => !attention(entry);

  const warnings: string[] = [];
  if (overrides.length > 0) {
    warnings.push(
      `STAPLE_LABS forces ${overrides.map((item) => `${item.id} ${item.on ? "on" : "off"}`).join(", ")} in this process only; ` +
        "nothing stored changes, and every other process reads the stored values",
    );
  }
  if (ignored.length > 0) warnings.push(`STAPLE_LABS entries not applied: ${ignored.map((item) => item.message).join("; ")}`);
  if (computer.refusal !== null) warnings.push(`${computer.path} cannot be read, so every computer experiment reads as off: ${computer.refusal}`);
  const computerAttention = computer.entries.filter(attention);
  if (computerAttention.length > 0) warnings.push(describeLabEntries(`${computer.path} labs`, computerAttention));
  const workspaceAttention = workspace.entries.filter(attention);
  if (workspaceAttention.length > 0) warnings.push(describeLabEntries(`workspace ${workspace.dbPath}`, workspaceAttention));

  const keptEntries = [...computer.entries.filter(kept), ...workspace.entries.filter(kept)];
  const keptLine =
    keptEntries.length > 0
      ? `Kept, never read and never deleted (a delete would sync and switch the feature off on an older device): ` +
        keptEntries.map((entry) => `${entry.key} = ${entry.stored} (${entry.note})`).join("; ") + "."
      : "";

  if (warnings.length > 0) {
    const sentences = warnings.map((warning) => warning.replace(/\.+$/, "")).join(". ");
    return result(id, title, "warn", `${sentences}.${keptLine ? ` ${keptLine}` : ""} Reported only: doctor never rewrites or deletes an experiment's value.`, data);
  }
  const scopes = workspace.dbPath === null ? `${workspace.note} ` : "";
  return result(
    id,
    title,
    "pass",
    `${scopes}No STAPLE_LABS override, and every stored experiment value is one this staple reads.${keptLine ? ` ${keptLine}` : ""}`,
    data,
  );
}

/**
 * Can the UI bind its configured port?
 *
 * A child process, because there is no synchronous bind API and this CLI's
 * synchronous top-level error contract is load-bearing. The child creates a
 * server on loopback, closes it immediately, and touches no staple state — so
 * this stays inside plan §7's "without creating test files".
 */
function checkUiPort(): CheckResult {
  const port = effectiveConfig().settings.port.value;
  const probe = `const s=require("net").createServer();s.on("error",e=>{console.log(e.code);process.exit(0)});s.listen(${port},"127.0.0.1",()=>{s.close(()=>{console.log("ok");process.exit(0)})});`;
  const child = spawnSync(process.execPath, ["-e", probe], { encoding: "utf8", timeout: 5_000 });
  const verdict = (child.stdout ?? "").trim();
  if (verdict === "ok") {
    return result("ui-port", "UI port", "pass", `127.0.0.1:${port} is free.`, { port, code: null });
  }
  if (verdict === "EADDRINUSE") {
    return result(
      "ui-port",
      "UI port",
      "warn",
      `127.0.0.1:${port} is in use. An implicit \`staple open\` will take a free port instead; an ` +
        "explicit `--port` on this number will fail.",
      { port, code: verdict },
    );
  }
  return result(
    "ui-port",
    "UI port",
    verdict === "" ? "warn" : "fail",
    verdict === ""
      ? `Could not probe 127.0.0.1:${port}.`
      : `127.0.0.1:${port} cannot be bound: ${verdict}.`,
    { port, code: verdict || null },
  );
}

/**
 * The installed runtime and launcher.
 *
 * A8's handoff: "Pass `restoreOnFailure:false` + `throwOnFailure:false` for a
 * doctor-style read-only audit." Both, so this check cannot write the bootstrap
 * locator and cannot abort the run. `from` and `to` are the same home because
 * nothing is moving — this is an audit of where the runtime already is.
 */
function checkRuntime(): CheckResult {
  const home = resolveHome().path;
  const status = installStatus({ home, binDir: defaultBinDir() });
  if (!status.installed) {
    return result(
      "runtime",
      "Installed runtime",
      "skip",
      `No staple runtime installed under ${home}. Running from a source checkout or via npx is fine.`,
      { home, installed: false },
    );
  }
  const audit = verifyRuntimeAfterHomeMove({
    from: home,
    to: home,
    restoreOnFailure: false,
    throwOnFailure: false,
  });
  const data = {
    home,
    installed: true,
    version: status.version,
    // What the selected runtime can open, from its payload's declaration. This
    // build's own `WORKSPACE_SCHEMA_VERSION` is a different number whenever
    // doctor runs from a checkout, which is why it is reported and not assumed.
    workspaceSchema: status.workspaceSchema,
    previousVersion: status.previousVersion,
    previousVersionPath: status.previousVersionPath,
    entrypoint: status.entrypoint,
    launcher: status.launcher.path,
    verifiedVersions: audit.verifiedVersions,
    problems: audit.problems,
  };
  if (!audit.ok) {
    return result(
      "runtime",
      "Installed runtime",
      "fail",
      `staple ${status.version} at ${status.runtimeDir} does not verify: ${audit.problems.join("; ")}`,
      data,
    );
  }
  return result(
    "runtime",
    "Installed runtime",
    "pass",
    `staple ${status.version} verifies; launcher ${status.launcher.path} resolves this home. ` +
      `It understands workspace schema ${status.workspaceSchema ?? "(undeclared)"}. ` +
      `Rollback target: ${status.previousVersion ?? "(none)"}` +
      `${status.previousVersionPath ? ` at ${status.previousVersionPath}` : ""}.`,
    data,
  );
}

function checkUiAssets(): CheckResult {
  const built = uiBundleExists();
  return result(
    "ui-assets",
    "UI bundle",
    built ? "pass" : "warn",
    built
      ? `Built, at ${UI_DIST_DIR}.`
      : `Not built. \`staple open\` serves a placeholder page until \`npm run build:ui\` runs. Expected ${UI_DIST_DIR}.`,
    { path: UI_DIST_DIR, built },
  );
}

function checkHarnesses(): CheckResult {
  // Plan §7 lists "Harness entries against the connector's expected command",
  // and plan §5 gives connectors their own modules — which STA-25 / B1-B4 owns
  // and has not built. Reported as `skip` with the reason rather than omitted,
  // so the check list is stable across the epic and B1 has a slot to fill.
  const connectors = effectiveConfig().connectors;
  return result(
    "harnesses",
    "Harness connectors",
    "skip",
    "No connectors are implemented yet (STA-25 / B1-B4). Any receipts already in config are listed, unverified.",
    { receipts: Object.keys(connectors) },
  );
}

// ------------------------------------------------------------------ the run

/**
 * How a check finds the workspace it diagnoses: the walk up from `dir` (`findWorkspace`), or
 * the workspace `--db` or `--ws` named. A named one doctor cannot find throws, so each check
 * reports it the way it reports a walk up that does not resolve.
 */
type FindWorkspace = (dir: string) => FoundWorkspace | null;

/**
 * The workspace `--db <path>` or `--ws <slug|prefix>` names, found the way `resolveWorkspace`
 * finds it (`--db` wins) but never opened for writing: the hub is read read-only and the
 * database only has to exist. Its root (the directory holding `.staple/` or `.tasks/`, else
 * the database's own directory) is what the directory checks then look at.
 */
function namedWorkspace(named: { db?: string; ws?: string }): FoundWorkspace {
  const target = named.db ?? `--ws ${named.ws}`;
  const refuse = (message: string) => new StapleError("not_found", message, { named: target });
  let dbPath: string;
  if (named.db !== undefined) {
    dbPath = resolve(named.db);
  } else {
    if (!hubPresent()) throw refuse(`No workspace "${named.ws}" in the hub: there is no hub database yet.`);
    const hub = Hub.openReadOnly();
    try {
      const entry = hub.get(named.ws!);
      if (!entry) throw refuse(`No workspace "${named.ws}" in the hub. Run staple hub ls.`);
      if (isAbsentRow(entry)) throw refuse(describeAbsentRow(entry.slug));
      dbPath = resolve(entry.path);
    } finally {
      hub.close();
    }
  }
  assertInTestSandbox(dbPath, "workspace database");
  if (!existsSync(dbPath)) throw refuse(`No workspace at ${dbPath}.`);
  const parent = dirname(dbPath);
  const legacy = basename(parent) === LEGACY_WORKSPACE_DIRNAME && basename(dbPath) === LEGACY_WORKSPACE_DBNAME;
  const repo = legacy || (basename(parent) === WORKSPACE_DIRNAME && basename(dbPath) === WORKSPACE_DBNAME);
  const root = repo ? dirname(parent) : parent;
  return { dbPath, layout: legacy ? "legacy" : "current", root, report: describeLayout(root) };
}

export function runDiagnostics(options: { dir?: string; db?: string; ws?: string } = {}): DoctorReport {
  return diagnose(options).report;
}

/** The report, and the directory it diagnosed (what `--fix` then repairs). */
function diagnose(options: { dir?: string; db?: string; ws?: string }): { report: DoctorReport; dir: string } {
  let find: FindWorkspace = findWorkspace;
  let namedRoot: string | null = null;
  if (options.db !== undefined || options.ws !== undefined) {
    let named: FoundWorkspace | StapleError;
    try {
      named = namedWorkspace(options);
    } catch (error) {
      if (!(error instanceof StapleError)) throw error;
      named = error;
    }
    find = () => {
      if (named instanceof StapleError) throw named;
      return named;
    };
    if (!(named instanceof StapleError)) namedRoot = named.root;
  }
  const dir = options.dir ?? namedRoot ?? process.cwd();
  const checks: CheckResult[] = [
    guard("node-runtime", "Node runtime", checkNodeRuntime),
    guard("home", "Machine home", checkHome),
    guard("home-space", "Disk space", checkHomeSpace),
    guard("config", "Machine configuration", checkConfig),
    guard("locator", "Bootstrap locator", checkLocator),
    guard("hub-database", "Hub database", checkHubDatabase),
    guard("hub-registrations", "Hub registrations", checkHubRegistrations),
    guard("workspace", "Current workspace", () => checkWorkspace(dir, find)),
    guard("schema", "Schema compatibility", () => checkSchema(dir, find)),
    guard("workspace-hub-link", "Hub link", () => checkWorkspaceHubLink(dir, find)),
    guard("migration-journal", "Migration journal", () => checkMigrationJournal(dir)),
    guard("orphan-workspaces", "Unregistered databases", () => checkOrphanWorkspaces(dir)),
    guard("queue", "Pickup queue", () => checkQueue(dir, find)),
    guard("repository-prefix", "Repository prefix", () => checkRepositoryPrefix(dir, find)),
    guard("sync-quarantine", "Synchronized entities waiting", () => checkSyncQuarantine(dir, find)),
    guard("void-conflicts", "Voided records", () => checkVoidConflicts(dir, find)),
    guard("labs", "Experiments", () => checkLabs(dir, find)),
    guard("ui-port", "UI port", checkUiPort),
    guard("runtime", "Installed runtime", checkRuntime),
    guard("update-lock", "Update lock", () => {
      const lock = readUpdateLock(resolveHome().path);
      const stale = lock && staleLockReason(lock);
      return result("update-lock", "Update lock", stale ? "warn" : "pass",
        stale ? "Stale update lock (" + stale + "). The next update will recover it."
          : lock ? "Update in progress." : "No update in progress.", { lock, stale });
    }),
    guard("runtime-swap", "Selected runtime", () => {
      const swap = detectExternalRuntimeSwap(resolveHome().path, runningBuild());
      return result("runtime-swap", "Selected runtime", swap ? "warn" : "pass",
        swap ? "Running " + swap.running.version + ". Restart to load " + swap.selected.version + "." : "No pending runtime switch.",
        { swap });
    }),
    guard("skills", "Agent skills", () => {
      const { skills } = discoverSkills();
      const conflicts = skills.filter(skill => skill.classification === "conflict");
      return result("skills", "Agent skills", conflicts.length ? "warn" : "pass",
        skills.map(skill => skill.harness + " " + skill.classification).join(", ") || "No installed Staple skills.",
        { skills, conflicts });
    }),
    guard("retained-versions", "Runtime versions", () => {
      const versions = listInstalledVersions(resolveHome().path);
      const sizeBytes = versions.reduce((sum, item) => sum + item.sizeBytes, 0);
      return result("retained-versions", "Runtime versions", "pass",
        versions.length + " installed, " + sizeBytes + " bytes.", { count: versions.length, sizeBytes, versions });
    }),
    guard("ui-assets", "UI bundle", checkUiAssets),
    guard("harnesses", "Harness connectors", checkHarnesses),
    guard("plugins", "Plugins", pluginCheck),
  ];

  const summary: Record<CheckStatus, number> = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const check of checks) summary[check.status] += 1;

  return { report: { schemaVersion: 1, ok: summary.fail === 0, summary, checks }, dir };
}

// --------------------------------------------------------------- the repairs

export interface FixOutcome {
  id: string;
  changed: boolean;
  detail: string;
  data: Record<string, unknown>;
}

/**
 * The complete set of things `--fix` can do. Anything not in this map is not
 * repairable by doctor, by construction.
 *
 * Each one is idempotent: running it twice is running it once, and running it
 * when the check already passes is a no-op that says so. Plan §7: doctor "never
 * merges databases, deletes rollback copies, edits harness configuration
 * without naming the harness, or requests broader filesystem access" — none of
 * the two below does any of those, and there is no third.
 */
const FIXES: Record<
  string,
  (context: { dir: string; keep?: "new" | "legacy" }) => FixOutcome
> = {
  /**
   * Rewrite every stored hub path as its realpath.
   *
   * A5's handoff: "A5 repaired exactly one hub row … the general repair is
   * yours." This is it. Narrow by design — it repoints rows whose spelling is
   * non-canonical, and it does NOT go looking for a repository that moved.
   * Guessing where a workspace went is how a hub row ends up pointing at
   * somebody else's database.
   */
  "hub-registrations": () => {
    let hub: Hub | null = null;
    try {
      hub = Hub.open();
      const rows = findRepointableRows(hub);
      const repointed: Array<{ slug: string; from: string; to: string }> = [];
      const skipped: Array<{ slug: string; path: string; reason: string }> = [];
      for (const row of rows) {
        if (!row.resolvable) {
          skipped.push({
            slug: row.slug,
            path: row.stored,
            reason: "neither the stored path nor its realpath exists on this machine",
          });
          continue;
        }
        const entry = hub.findBySlug(row.slug);
        if (!entry) continue;
        hub.repointPath({
          slug: row.slug,
          prefix: row.prefix,
          path: row.normalized,
          kind: entry.kind,
        });
        repointed.push({ slug: row.slug, from: row.stored, to: row.normalized });
      }
      return {
        id: "hub-registrations",
        changed: repointed.length > 0,
        detail:
          repointed.length === 0
            ? "Every registration already stores a canonical path; nothing to do."
            : `Repointed ${repointed.length} registration(s): ` +
              repointed.map((r) => `${r.slug} ${r.from} -> ${r.to}`).join("; "),
        data: { repointed, skipped },
      };
    } finally {
      try {
        hub?.close();
      } catch {
        /* unwinding */
      }
    }
  },

  /** Clear `rollback_required` by carrying out the side the operator named. */
  "migration-journal": ({ dir, keep }) => {
    const root = findMigrationRoot(dir);
    if (!root) {
      throw new StapleError("not_found", `No staple workspace at or above ${dir}.`);
    }
    if (keep !== "new" && keep !== "legacy") {
      throw new StapleError(
        "validation",
        "Resolving a failed migration means choosing which database is the real one, and staple will " +
          "not choose for you. Re-run with --keep legacy (the untouched database, the conservative " +
          "choice) or --keep new (the migration's output). Neither is deleted; the other is moved aside.",
      );
    }
    const resolution = resolveRollbackRequired(root, keep);
    return {
      id: "migration-journal",
      changed: true,
      detail:
        `Kept the ${keep} database at ${resolution.canonicalPath}` +
        (resolution.movedAside ? `; the other was moved to ${resolution.movedAside}` : "") +
        `. Journal ${resolution.journalPath} is now complete.`,
      data: { ...resolution },
    };
  },
};

export const FIXABLE_CHECKS = Object.keys(FIXES);

// ---------------------------------------------------------------- rendering

const GLYPH: Record<CheckStatus, string> = { pass: "✓", warn: "!", fail: "✗", skip: "–" };

function printReport(report: DoctorReport): void {
  // Grouped, per plan §7: "Human output groups pass, warning, and failure
  // results and ends with exact repair commands."
  for (const status of ["fail", "warn", "pass", "skip"] as const) {
    const group = report.checks.filter((c) => c.status === status);
    if (group.length === 0) continue;
    console.log(`\n${status.toUpperCase()}`);
    for (const check of group) {
      console.log(`  ${GLYPH[status]} ${check.id.padEnd(20)} ${check.detail}`);
    }
  }

  const repairs = report.checks.filter((c) => c.fix !== null);
  if (repairs.length > 0) {
    console.log("\nREPAIRS");
    for (const check of repairs) {
      console.log(`  ${check.fix!.description}`);
      console.log(`    ${check.fix!.command}`);
    }
  }

  console.log(
    `\n${report.summary.pass} passed, ${report.summary.warn} warning(s), ` +
      `${report.summary.fail} failure(s), ${report.summary.skip} skipped.`,
  );
}

// ----------------------------------------------------------------- the command

export function runDoctorCommand(argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: {
      json: { type: "boolean" },
      fix: { type: "boolean" },
      only: { type: "string" },
      yes: { type: "boolean" },
      keep: { type: "string" },
      dir: { type: "string" },
      // The plan gives --home to the configuration and diagnostic commands, and
      // doctor is the diagnostic one.
      home: { type: "string" },
      // The global workspace flags: diagnose that workspace instead of the one found from here.
      db: { type: "string" },
      ws: { type: "string" },
    },
  });
  if (values.dir !== undefined && (values.db !== undefined || values.ws !== undefined)) {
    throw new StapleError(
      "validation",
      `--dir is where doctor walks up from, and --${values.db !== undefined ? "db" : "ws"} names the workspace itself. Give one of them.`,
    );
  }

  // Same seam `config` and `install` use.
  if (values.home !== undefined) setHomeOverride(values.home);

  const { report, dir } = diagnose({ dir: values.dir, db: values.db, ws: values.ws });

  // Diagnostics ALWAYS run first, including under --fix. Plan §7: "`doctor
  // --fix` FIRST RUNS DIAGNOSTICS, previews each proposed repair, and applies
  // only approved, idempotent fixes."
  if (!values.fix) {
    if (values.json) {
      console.log(JSON.stringify(report));
    } else {
      printReport(report);
    }
    // "a nonzero status when any required check fails"
    if (!report.ok) process.exitCode = 1;
    return;
  }

  /**
   * The consent gate, in the plan's exact shape: "Requires `--only <check-id>`
   * and `--yes`; bare `--fix --yes` is rejected."
   *
   * `--only` without `--yes` is a PREVIEW, not an error: showing someone what a
   * repair would do is the step that makes their `--yes` meaningful.
   */
  if (values.only === undefined) {
    throw new StapleError(
      "validation",
      "`--fix` repairs one named check at a time. Bare `--fix` is refused, with or without `--yes`.\n" +
        `  Repairable checks: ${FIXABLE_CHECKS.join(", ")}\n` +
        "  staple doctor --fix --only <check-id> --yes",
    );
  }
  const fix = FIXES[values.only];
  if (!fix) {
    throw new StapleError(
      "validation",
      `"${values.only}" is not a repairable check. Repairable: ${FIXABLE_CHECKS.join(", ")}.`,
    );
  }

  const check = report.checks.find((c) => c.id === values.only);
  if (check && check.status === "pass") {
    const detail = `${values.only} already passes; there is nothing to repair.`;
    if (values.json) console.log(JSON.stringify({ id: values.only, changed: false, detail, data: {} }));
    else console.log(detail);
    return;
  }

  if (!values.yes) {
    const preview = {
      id: values.only,
      wouldFix: check?.detail ?? "(check did not run for this directory)",
      repair: check?.fix?.description ?? "See `staple doctor` for what this repairs.",
      command: check?.fix?.command ?? `staple doctor --fix --only ${values.only} --yes`,
      changed: false,
    };
    // The preview IS the payload of the refusal, the same shape `install` uses,
    // so a --json caller reads the plan off the error path rather than needing a
    // second differently-shaped command.
    throw new StapleError(
      "validation",
      `Refusing to repair without --yes.\n` +
        `  check   ${values.only}\n` +
        `  found   ${preview.wouldFix.split("\n")[0]}\n` +
        `  repair  ${preview.repair}\n` +
        `Re-run with --yes.`,
      preview,
    );
  }

  const keep = values.keep;
  if (keep !== undefined && keep !== "new" && keep !== "legacy") {
    throw new StapleError("validation", `--keep must be "new" or "legacy", got "${keep}".`);
  }
  const outcome = fix({ dir, keep });

  if (values.json) {
    console.log(JSON.stringify(outcome));
    return;
  }
  console.log(outcome.detail);
}
