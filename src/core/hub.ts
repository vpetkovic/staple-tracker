import { existsSync } from "node:fs";
import { databaseFile } from "./run-attachment.js";
import { dirname, join } from "node:path";
import { legacyBlockers, resolveGates } from "./coordination/resolver.js";
import { openReadOnly } from "./hub-read.js";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { openSqlitePeek } from "./sqlite.js";
import { StatementCache, openDb, openReadOnlyDb, tx } from "./db.js";
import { migrateHub } from "./schema.js";
import { derivePrefixBase, parseIdentifier, prefixSuffixForAttempt, ticketPrefix } from "./ids.js";
import { formatIdeaNumber, parseIdeaNumber } from "./idea-numbers.js";
import { openWorkspace } from "./open.js";
import type { WorkspaceStore } from "./store.js";
import { readWorkspaceManifest } from "./repo-identity.js";
import { assertInTestSandbox } from "./test-sandbox.js";
import { StapleError, nowIso } from "./types.js";
import { visibleSql, voidedSql } from "./visibility.js";
import { readRegistered } from "./workspace-tickets.js";
import { formerHolderOf } from "./identifier-moves.js";
import { crossLinkEntityId, type CrossLinkIdentity } from "./cloud/cross-link-key.js";
import { assertNoHubCycle } from "./hub-cross-blockers.js";
import { forgetWorkspaceSelections } from "./thread-selections.js";

/** Best-effort cross-workspace fan-out after a resolution; never throws. */
export function notifyHubResolvedSafe(workspaceSlug: string, identifier: string, producer?: DatabaseSync): void {
  try {
    if (producer && !existsSync(Hub.hubPath())) return;
    const hub = Hub.open();
    try {
      // A scratch copy can have the same slug and issue numbers as the registered producer.
      if (producer && hub.findBySlug(workspaceSlug)?.path !== databaseFile(producer)) return;
      hub.notifyResolved(workspaceSlug, identifier);
    } finally {
      hub.close();
    }
  } catch {
    // The hub is optional at runtime; local state never depends on it.
  }
}

/**
 * The path stored for a row this machine knows OF but does not have.
 *
 * Empty rather than null because `workspaces.path` is `NOT NULL` and has been
 * since version 1, and widening it would mean every existing reader learning
 * about a second spelling of "no path".
 *
 * **It is not a path, and it must never reach a path function.** `existsSync("")`
 * is false, but `resolve("")`, `normalizePath("")` and everything built on them —
 * `workspaceIdentityDir`, `readWorkspaceManifest`, `isCheckoutBacked` — read `""`
 * as the process's current directory. A consumer that handed this row's path to
 * any of them used to work on wherever the command was standing: identity came
 * from `<parent of cwd>/repository.json`, and `doctor --fix` repointed absent
 * rows at the current directory. Ask {@link isAbsentRow} first, every time.
 *
 * The alternative was to invent a plausible path for an absent workspace. That
 * is precisely the failure mode the absent row exists to avoid: a registry that
 * points somewhere is trusted, and a registry that points somewhere WRONG sends
 * repair, prune and `--ws` at a directory that has nothing to do with it.
 */
export const ABSENT_PATH = "";

/**
 * Is this a row this machine knows OF but does not have?
 *
 * Such a row has no path, so there is no directory to read an identity from, to
 * normalise, or to compare with another path. Its identity is the
 * `repository_id` the hub recorded, and that column is the only fact about it.
 */
export function isAbsentRow(entry: { readonly path: string }): boolean {
  return entry.path === ABSENT_PATH;
}

/**
 * What an absent row is, and the two ways to get it onto this machine, for any
 * surface that has to explain one.
 *
 * It names no directory, because the row has none. The two verbs are the ones
 * that attach an absent row: `locate` checks the identity against the recorded
 * one, and `init` in a clone takes the row over (see `initWorkspace`).
 */
/**
 * Why the workspace at `openedDbPath` may not take over this absent row, or null
 * when it may.
 *
 * It may only when it presents the identity the row recorded, which is
 * `locateAbsent`'s rule (`src/core/cloud/hub-registry.ts`). An absent row keyed on
 * slug alone is a registry entry for a repository this machine hasn't got, and
 * a row attached to the wrong repository is silent and durable: the next
 * `initWorkspace` or `reconcileRepositoryIds` overwrites the recorded id with the
 * newcomer's, and the next publish sends the registry's name under the wrong
 * identity. So {@link Hub.register} (`init`, `add`, a path migration), walk-up
 * repair, `discover` and `doctor`'s hub-link check all ask this one function.
 *
 * A row with no recorded identity has nothing to check a candidate against, so it
 * is refused too, as `locateAbsent` refuses it. The sentence names only the
 * opened path; the row has none.
 */
export function absentRowRefusal(
  row: { readonly slug: string; readonly repositoryId: string | null },
  openedDbPath: string,
): string | null {
  let presented: string | null;
  try {
    presented = readWorkspaceManifest(openedDbPath)?.repositoryId ?? null;
  } catch {
    // An unreadable manifest presents no identity. It is refused, never matched.
    presented = null;
  }
  if (row.repositoryId !== null && presented === row.repositoryId) return null;
  const listed = `"${row.slug}" is in this machine's hub from an adopted registry, with no database here`;
  if (row.repositoryId === null) {
    return (
      `${listed} and no recorded sync identity, so nothing confirms that ${openedDbPath} is it. ` +
      "The hub row was left as it was. Run `staple hub unregister " +
      `${row.slug}\` first if this workspace should take the name.`
    );
  }
  return (
    `${listed}, as sync identity ${row.repositoryId}, and ${openedDbPath} presents ` +
    `${presented === null ? "no sync identity" : presented}. It was not attached, because a ` +
    "registry row attached to the wrong repository does not report itself later. The hub row " +
    `was left as it was. If this is a different workspace, \`staple hub unregister ${row.slug}\` ` +
    "frees the name for it."
  );
}

export function describeAbsentRow(slug: string): string {
  return (
    `"${slug}" is in this machine's hub from an adopted registry, but its database is not on ` +
    `this machine. If you already have it somewhere, attach it with \`staple hub registry ` +
    `locate ${slug} --path <directory>\`, which checks its identity first. If you don't, clone ` +
    "or copy it and run `staple init` in it, which takes this row over under the same name, " +
    "prefix and identity."
  );
}

export interface WorkspaceEntry {
  slug: string;
  prefix: string;
  path: string;
  kind: string;
  addedAt: string;
  lastSeenAt: string | null;
  /** Whether the workspace file exists on this machine right now. */
  available: boolean;
  /**
   * The workspace's sync identity, as the REGISTRY recorded it.
   *
   * Null for a workspace that has never recorded one, and for every row written
   * before hub schema 3. Not authoritative: the manifest on disk is, and
   * `hub-scope.ts` prefers it whenever the workspace is present. This copy earns
   * its place by being readable when the workspace is NOT present, which is the
   * only situation in which adoption has to make a decision.
   */
  repositoryId: string | null;
}

/** One identity this machine has been told it does not want back. */
export interface RegistryOptOut {
  repositoryId: string;
  /** The slug it had when it was dropped. For the sentence, not for matching. */
  slug: string;
  reason: string;
  createdAt: string;
}

export interface CrossLink {
  blockerWs: string;
  blockerIdentifier: string;
  blockedWs: string;
  blockedIdentifier: string;
  type: "blocks";
}

type Dependent = { blocked_ws: string; blocked_identifier: string };

function databasesByPath(stores?: ReadonlyMap<string, WorkspaceStore>) {
  const openByPath = new Map<string, DatabaseSync>();
  for (const store of stores?.values() ?? []) {
    const file = databaseFile(store.db);
    if (file) openByPath.set(file, store.db);
  }
  return openByPath;
}

/**
 * This machine's latest act on one cross-link, keyed on its portable identity.
 *
 * Hub migration 004 explains why publishing needs it. `present: false` is a removal
 * made here, and it is kept after it is published as this machine's refusal to take the
 * link back. `present: true` is a (re)link made here that no publish has shared yet.
 */
export interface CrossLinkChange extends CrossLinkIdentity {
  readonly key: string;
  readonly present: boolean;
  readonly published: boolean;
  /**
   * The service epoch and entity version this act was last pushed against, or null if
   * no publish has pushed it. See hub migration 004 for how they keep a send exactly-once.
   */
  readonly sentEpoch: number | null;
  readonly sentVersion: number | null;
  /** Also the row's version: settling checks it, so a newer act is never settled by an older publish. */
  readonly changedAt: string;
}

export interface CrossBlockerState {
  identifier: string;
  workspace: string;
  status: string | null; // null => unresolvable (workspace file not on this machine)
  resolved: boolean;
  unresolvable: boolean;
}

/**
 * A cross-workspace blocker with its title, for the web UI's detail, which names every
 * related task by title. A separate type on purpose: `CrossBlockerState` is the MCP
 * `get_task` shape (pinned by a type assertion in mcp.ts and byte for byte by the
 * agent-context test), and that payload stays exactly as it was.
 */
export interface CrossBlockerDetail extends CrossBlockerState {
  /** Portable blocker identity for the Connections menu, even when the producer is offline. */
  relationId?: string;
  /** Null when the blocker's workspace file is not on this machine. */
  title: string | null;
  /**
   * Why an unresolvable blocker cannot be read, so a person is told the truth about it:
   * `"workspace"` — its workspace is not on this computer (unregistered, or its file is gone);
   * `"task"` — the workspace is here but has no such task (deleted, renamed, mistyped).
   * Null when the blocker was read.
   */
  missing: "workspace" | "task" | null;
}

/** What {@link Hub.unregister} would do, without doing it. */
export interface UnregisterPreview {
  entry: WorkspaceEntry;
  /** Every cross-link naming this workspace on either side. */
  crossLinks: CrossLink[];
}

export interface UnregisterResult {
  workspace: WorkspaceEntry;
  /** Empty unless the caller asked for the cascade. */
  removedCrossLinks: CrossLink[];
  /** The prefix this row was holding, now available to {@link Hub.allocatePrefix}. */
  prefixReleased: string;
}

/** A dead row prune found, and whether anything stands in the way of removing it. */
export interface PruneCandidate extends UnregisterPreview {
  /** `"cross_links"` when the row can only be removed with the cascade enabled. */
  blockedBy: "cross_links" | null;
}

export interface PruneResult {
  /** Rows removed — or, when `dryRun`, the rows that WOULD be removed. */
  removed: UnregisterResult[];
  /** Dead rows left in place, with the reason. */
  skipped: PruneCandidate[];
  dryRun: boolean;
}

/** A `workspaces` row as SQLite returns it. */
interface WorkspaceRow {
  slug: string;
  prefix: string;
  path: string;
  kind: string;
  added_at: string;
  last_seen_at: string | null;
  repository_id: string | null;
}

/** A registration as callers see it; `available` is whether its file is on this machine now. */
function entryOf(row: WorkspaceRow): WorkspaceEntry {
  return {
    slug: row.slug,
    prefix: row.prefix,
    path: row.path,
    kind: row.kind,
    addedAt: row.added_at,
    lastSeenAt: row.last_seen_at,
    available: !isAbsentRow(row) && existsSync(row.path),
    repositoryId: row.repository_id ?? null,
  };
}

function crossLinkRowsFor(db: DatabaseSync, slug: string): CrossLink[] {
  const rows = db
    .prepare(
      "SELECT * FROM cross_links WHERE blocker_ws = ? OR blocked_ws = ? ORDER BY id",
    )
    .all(slug, slug) as Array<{
    blocker_ws: string;
    blocker_identifier: string;
    blocked_ws: string;
    blocked_identifier: string;
  }>;
  return rows.map((r) => ({
    blockerWs: r.blocker_ws,
    blockerIdentifier: r.blocker_identifier,
    blockedWs: r.blocked_ws,
    blockedIdentifier: r.blocked_identifier,
    type: "blocks" as const,
  }));
}

/**
 * The entire write side of unregistration — deliberately a free function, and
 * deliberately this narrow.
 *
 * STA-249's hard requirement is that removing a registration "must never delete,
 * move, or open-for-write the workspace database or any file in the workspace
 * directory", and that this be structurally true rather than merely intended.
 * The structure is the signature: this function is handed a database connection
 * and a NAME. It receives no path, no `fs` module and no workspace opener, so it
 * has nothing to reach a workspace file WITH. Making it capable of damage would
 * require widening these parameters first, which is a visible diff in review.
 *
 * (`Hub` itself cannot make that promise: it imports `openWorkspace` for
 * `addCrossLink`, `unifiedIssues` and `graph`. Hoisting the
 * removal out of the class is what buys the guarantee.)
 *
 * One transaction, so a refused cascade cannot leave the row gone and its links
 * behind — which is precisely the dangling state the refusal exists to prevent.
 */
export function deleteHubRegistration(
  db: DatabaseSync,
  slug: string,
  options: { withLinks: boolean } = { withLinks: false },
): CrossLink[] {
  return tx(db, () => {
    const links = crossLinkRowsFor(db, slug);
    if (links.length > 0 && !options.withLinks) {
      throw new StapleError("conflict", crossLinkRefusal(slug, links));
    }
    if (links.length > 0) {
      db.prepare("DELETE FROM cross_links WHERE blocker_ws = ? OR blocked_ws = ?").run(slug, slug);
    }
    const outcome = db.prepare("DELETE FROM workspaces WHERE slug = ?").run(slug);
    if (outcome.changes === 0) {
      throw new StapleError("not_found", unknownWorkspaceMessage(slug));
    }
    // What conversations followed here belonged to this registration, not to its name.
    forgetWorkspaceSelections(db, slug);
    return links;
  });
}

function unknownWorkspaceMessage(slugOrPrefix: string): string {
  return (
    `No workspace "${slugOrPrefix}" is registered in the hub. ` +
    "Run `staple hub ls` to see the registered slugs and prefixes."
  );
}

/**
 * Why a link is a refusal rather than a silent cascade.
 *
 * A workspace database survives unregistration untouched and `init` re-registers
 * it, so removing a row is recoverable. A cross-link is not: `cross_links` lives
 * only in the hub, so a cascaded delete is the end of that edge. The operator
 * asked to remove a registry row; taking edges with it is a larger action than
 * the one requested, and it is taken only when asked for by name.
 *
 * Leaving them behind is not the alternative. `crossBlockersOf` reports a
 * blocker whose workspace is gone as unresolvable, and the readiness rule reads
 * unresolvable as BLOCKED — so a dangling edge wedges a live issue in a
 * still-registered workspace, permanently, with no surface that says why.
 */
function crossLinkRefusal(slug: string, links: CrossLink[]): string {
  const listed = links
    .map((l) => `${l.blockerIdentifier} blocks ${l.blockedIdentifier}`)
    .join("; ");
  const count = links.length === 1 ? "1 cross-workspace link" : `${links.length} cross-workspace links`;
  return (
    `Workspace "${slug}" is named by ${count} (${listed}). ` +
    "Removing the registration without them would leave every listed edge pointing at an " +
    "unregistered workspace, which reads as an unresolvable blocker and silently blocks the " +
    "issue on the other side. Remove them one at a time with `staple hub unlink <blocker> " +
    "<blocked>`, or pass --with-links to remove them along with the registration."
  );
}

/**
 * The prefix {@link Hub.allocatePrefix} gives `slug` when `taken` are the prefixes already on
 * the list: BASE, BASEA, BASEAA, ... Pure, so a preview can name the prefix an add will use.
 */
export function firstFreePrefix(slug: string, taken: Iterable<string>): string {
  const base = derivePrefixBase(slug);
  const held = new Set(taken);
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const candidate = `${base}${prefixSuffixForAttempt(attempt)}`;
    if (!held.has(candidate)) return candidate;
  }
  throw new StapleError("conflict", `Could not allocate a unique prefix for "${slug}"`);
}

/**
 * The hub: registry of workspaces, unique identifier prefixes, and the edges
 * that span workspace files. Derived + linking state only — issues always live
 * in their workspace file, and every hub read degrades gracefully when a
 * registered file is not present on this machine.
 */
export class Hub {
  private constructor(readonly db: DatabaseSync, readonly path: string) {
    this.statementCache = new StatementCache(db);
  }

  private readonly statementCache: StatementCache;

  /** This connection's compiled statement for a fixed SQL text (`StatementCache`). */
  private stmt(sql: string): StatementSync {
    return this.statementCache.get(sql);
  }

  static hubPath(): string {
    // One resolver for the whole process (src/config/home.ts). This used to be
    // `process.env.HOME ?? "~"`, which put the hub in a literal `~` directory
    // beside the cwd whenever HOME was unset, while global workspaces went to
    // the real home — two homes, one machine.
    return join(stapleHome(), "hub.db");
  }

  static open(): Hub {
    const path = Hub.hubPath();
    const db = openDb(path);
    migrateHub(db);
    return new Hub(db, path);
  }

  /** The hub of a staple home named explicitly — for code handed a home, like sync. */
  static openAt(home: string): Hub {
    const path = join(home, "hub.db");
    const db = openDb(path);
    migrateHub(db);
    return new Hub(db, path);
  }

  /**
   * A hub opened for reading only, with no migration and no WAL conversion.
   *
   * `Hub.open()` is not usable by `staple doctor`, and the reason is subtle
   * enough to be worth stating: it calls `migrateHub()`, which STAMPS an
   * unstamped hub — so a doctor that used it would silently repair the very
   * thing A4 asked doctor to WARN about. `openDb()` is not innocent either; it
   * issues `PRAGMA journal_mode=WAL`, which writes to the file header.
   *
   * SQLite's own read-only mode is the honest way to promise "this command
   * changed nothing": a write attempted through this handle fails rather than
   * succeeding quietly. Every query method below works unchanged.
   *
   * Callers must be ready for a schema older than this build's — the reads here
   * are all `SELECT *`, and `doctor` wraps each check so an old hub degrades to
   * one failed check instead of a failed run.
   */
  static openReadOnly(home = stapleHome(), options: { peek?: boolean } = {}): Hub {
    const path = join(home, "hub.db");
    assertInTestSandbox(path, "hub database");
    if (!existsSync(path)) {
      throw new StapleError("not_found", `No hub database at ${path}.`);
    }
    return new Hub(options.peek ? openSqlitePeek(path) : openReadOnlyDb(path), path);
  }

  close(): void {
    this.db.close();
  }

  // ---------- registry ----------

  /** Mint a hub-unique prefix from a slug: BASE, BASEA, BASEAA, ... */
  allocatePrefix(slug: string): string {
    const taken = (this.stmt("SELECT prefix FROM workspaces").all() as Array<{ prefix: string }>).map((r) => r.prefix);
    return firstFreePrefix(slug, taken);
  }

  /**
   * Throw the refusal {@link register} would throw for this entry, and write nothing.
   *
   * `initWorkspace` asks this before it creates a database, so a refused init leaves no
   * file behind for the retry to mistake for an existing workspace. `register` asks it
   * again inside its transaction, so the checks live in one place.
   */
  assertRegistrable(entry: { slug: string; prefix: string; path: string }): void {
    const existing = this.stmt("SELECT slug, prefix, path, repository_id FROM workspaces WHERE slug = ?")
      .get(entry.slug) as
      | { slug: string; prefix: string; path: string; repository_id: string | null }
      | undefined;
    if (existing && existing.prefix !== entry.prefix) {
      throw new StapleError(
        "conflict",
        `Workspace "${entry.slug}" is registered with prefix ${existing.prefix}, not ${entry.prefix}`,
      );
    }
    /**
     * The upsert in {@link register} keys on the slug and never looks at identity, which
     * is right for a row that already has a path: that is the same workspace moving. It
     * is wrong for an absent row. That row is a registry entry for a repository this
     * machine has not got, and `staple init` or `staple add` in a different repository
     * that happens to share the slug and prefix used to take it over. The caller then
     * recorded the newcomer's id over the one the registry holds. Every register goes
     * through here, so the refusal can't be skipped by a door that forgot to ask.
     */
    if (existing && existing.path === ABSENT_PATH) {
      const refusal = absentRowRefusal(
        { slug: existing.slug, repositoryId: existing.repository_id },
        entry.path,
      );
      if (refusal !== null) throw new StapleError("conflict", refusal, { absentRow: existing.slug });
    }
  }

  register(entry: { slug: string; prefix: string; path: string; kind: string }): void {
    tx(this.db, () => {
      this.assertRegistrable(entry);
      // A slug nobody holds starts with no conversation selections, whatever an earlier holder left.
      if (this.findBySlug(entry.slug) === undefined) forgetWorkspaceSelections(this.db, entry.slug);
      this.stmt(`INSERT INTO workspaces (slug, prefix, path, kind, added_at, last_seen_at)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(slug) DO UPDATE SET path = excluded.path, last_seen_at = excluded.last_seen_at`)
        .run(entry.slug, entry.prefix, entry.path, entry.kind, nowIso(), nowIso());
    });
  }

  /**
   * One row by slug, without the `existsSync` probe {@link list} does per row.
   *
   * Repair runs on every repository resolution, so it has to be cheap: this is a
   * single indexed lookup on the primary key and no filesystem work at all.
   */
  findBySlug(slug: string): WorkspaceEntry | undefined {
    const row = this.stmt("SELECT * FROM workspaces WHERE slug = ?").get(slug) as WorkspaceRow | undefined;
    return row === undefined ? undefined : entryOf(row);
  }

  /**
   * The first registration, in `list()` order, that a lookup names: one indexed read, and
   * the one `existsSync` its `available` needs, where `list().find` stat'ed every
   * registered path on the way.
   */
  private firstWhere(where: string, ...params: string[]): WorkspaceEntry | undefined {
    const row = this.stmt(`SELECT * FROM workspaces WHERE ${where} ORDER BY slug LIMIT 1`).get(...params) as WorkspaceRow | undefined;
    return row === undefined ? undefined : entryOf(row);
  }

  /** The slug that already holds a prefix, if any — the guard against stealing one. */
  slugHoldingPrefix(prefix: string): string | undefined {
    const row = this.stmt("SELECT slug FROM workspaces WHERE prefix = ?").get(prefix) as
      | { slug: string }
      | undefined;
    return row?.slug;
  }

  /**
   * Point an existing registration at a path it has moved to.
   *
   * Deliberately narrower than {@link register}: it takes the prefix as a FACT
   * read out of the workspace database rather than as a value to assign, and it
   * refuses rather than reassigns when the registry disagrees. Plan §4: "Repair
   * may update a stale path and `last_seen_at`. It may not allocate a new prefix
   * or overwrite a slug registered with another prefix."
   */
  repointPath(entry: { slug: string; prefix: string; path: string; kind: string }): void {
    tx(this.db, () => {
      const existing = this.stmt("SELECT prefix FROM workspaces WHERE slug = ?")
        .get(entry.slug) as { prefix: string } | undefined;
      if (existing && existing.prefix !== entry.prefix) {
        throw new StapleError(
          "conflict",
          `Workspace "${entry.slug}" is registered with prefix ${existing.prefix}, not ${entry.prefix}`,
        );
      }
      if (!existing) {
        // A registration that vanished (a deleted hub, a restored backup). The
        // prefix is not allocated here — it is the one already stamped into the
        // workspace database, so re-registering cannot renumber anything.
        const holder = this.stmt("SELECT slug FROM workspaces WHERE prefix = ?").get(entry.prefix) as
          | { slug: string }
          | undefined;
        if (holder) {
          throw new StapleError(
            "conflict",
            `Prefix ${entry.prefix} is registered to workspace "${holder.slug}", so "${entry.slug}" cannot claim it`,
          );
        }
      }
      this.stmt(`INSERT INTO workspaces (slug, prefix, path, kind, added_at, last_seen_at)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(slug) DO UPDATE SET path = excluded.path, last_seen_at = excluded.last_seen_at`)
        .run(entry.slug, entry.prefix, entry.path, entry.kind, nowIso(), nowIso());
    });
  }

  list(): WorkspaceEntry[] {
    return (this.stmt("SELECT * FROM workspaces ORDER BY slug").all() as unknown as WorkspaceRow[]).map(entryOf);
  }

  // ---------- identity, absent rows and the opt-out list ----------

  /**
   * This hub's own id, minted once and kept in `meta`.
   *
   * The hub needs an identity for the same reason a repository does: it is the
   * thing a backup is OF, and a backup that cannot say what it is a backup of
   * cannot be safely restored onto a machine that already has a hub. Minted
   * lazily so that no existing hub grows one until something actually asks.
   */
  hubId(): string {
    const stored = this.storedHubId();
    if (stored !== null) return stored;
    const minted = randomUUID();
    this.stmt("INSERT OR REPLACE INTO meta (key, value) VALUES ('hub_id', ?)").run(minted);
    return minted;
  }

  /**
   * The stored hub id, or null when this hub has never needed one.
   *
   * Separate from {@link hubId} because reading and MINTING are different acts, and
   * several callers need the first without the second. Adoption is the one that
   * matters: a machine about to take on an existing registry identity has to be able
   * to ask whether it already has one, and asking through `hubId()` would mint the
   * very value it was checking for the absence of.
   */
  storedHubId(): string | null {
    const row = this.stmt("SELECT value FROM meta WHERE key = 'hub_id'").get() as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  /**
   * Take on an existing hub identity, rather than minting a fresh one.
   *
   * ## Why this has to exist, and what it means about what a hub id is
   *
   * `hubId()` mints, which is right for the first machine and wrong for every later
   * one. A replacement machine that minted its own id would be scoped to an empty
   * repository on the service and could never read what the lost machine published —
   * so "restorable after a machine is lost" would be false no matter how good the
   * rest of the mechanism was.
   *
   * Which forces the question of what the id actually identifies, and the honest
   * answer is **the registry, not the machine**. It names one person's set of
   * workspaces; the machine is named by `deviceId`, which already exists, is already
   * hub-wide, and is already separate. Two machines belonging to one person share a
   * hub id on purpose — that sharing is the entire mechanism by which the second
   * learns what the first has.
   *
   * That makes this exactly `repo-identity.ts`'s story one level up: the identity is
   * adopted from outside, never re-minted, because *"an unknown id is far more likely
   * to be a copied manifest than a new repository"* and a second id for one thing is
   * a fork nothing later reports.
   *
   * ## The refusal
   *
   * Refuses when a DIFFERENT id is already stored, because replacing one silently is
   * how a machine ends up orphaning a registry it was already publishing to — the old
   * log keeps existing, nothing points at it, and the workspaces recorded there are
   * simply gone from every surface. Idempotent for the same id, so a repeated adopt is
   * not an error.
   *
   * `force` exists because the refusal is sometimes wrong: an id that was minted
   * lazily and never used names nothing, and refusing to replace it would be refusing
   * on the strength of a value that has never left the machine. The caller decides,
   * because the caller is the one that can see whether a connection record exists for
   * the old id — see `hub-registry-service.ts`, `adoptRegistryIdentity`.
   */
  adoptHubId(hubId: string, options: { force?: boolean } = {}): void {
    const trimmed = hubId.trim();
    if (trimmed.length === 0) {
      throw new StapleError("validation", "A hub id is required. Nothing was changed.");
    }
    const stored = this.storedHubId();
    if (stored === trimmed) return;
    if (stored !== null && options.force !== true) {
      throw new StapleError(
        "conflict",
        `This machine's hub already has the identity ${stored}, and adopting ${trimmed} would ` +
          "point it at a different registry. Whatever was published under the old identity would " +
          "still exist on the service with nothing pointing at it. Nothing was changed.",
      );
    }
    this.stmt("INSERT OR REPLACE INTO meta (key, value) VALUES ('hub_id', ?)")
      .run(trimmed);
  }

  /** The row holding this sync identity, if this machine has one. */
  findByRepositoryId(repositoryId: string): WorkspaceEntry | undefined {
    // A read-only hub can predate the column (`openReadOnly`): no row there names an identity.
    if (!this.hasRepositoryIds()) return undefined;
    return this.firstWhere("repository_id = ?", repositoryId);
  }

  private hasRepositoryIds(): boolean {
    return this.stmt("SELECT 1 AS hit FROM pragma_table_info('workspaces') WHERE name = 'repository_id'").get() !== undefined;
  }

  /**
   * Record the identity a workspace turned out to have.
   *
   * Separate from {@link register} because it is a different KIND of statement:
   * register says "this workspace is here, at this path", and this says "the
   * thing at that path calls itself X". They are learned at different moments —
   * the manifest is often absent when a workspace is first registered and
   * appears only when it is connected — and conflating them would mean either
   * refusing to register a workspace with no manifest or re-registering it every
   * time one showed up.
   */
  recordRepositoryId(slug: string, repositoryId: string | null): void {
    this.stmt("UPDATE workspaces SET repository_id = ? WHERE slug = ?")
      .run(repositoryId, slug);
    /**
     * Binding an identity to a live row retires any opt-out about it (STA-283).
     *
     * The invariant this keeps is "an opt-out never coexists with a registered row for
     * the same identity", and it is worth stating because the two are contradictory
     * records of the same fact: the opt-out says this machine does not want that
     * workspace, and the row says it has it.
     *
     * Nothing cleared one before, and `adoptRegistry`'s `declined` branch asked the
     * opt-out set BEFORE it asked the hub — so a workspace that came back was declined
     * for ever, and could never learn a slug or kind change from the registry either.
     * Pruning a row therefore bought a publish fix with a permanent, invisible adoption
     * failure.
     *
     * This is the right seam because it is where an identity becomes bound to a row that
     * is actually here: `initWorkspace` on the next command inside the repository, and
     * `reconcileRepositoryIds`. It also matches what `unregister` already documents about
     * a workspace whose directory still exists — the row "lasts until someone runs a
     * command in it", and after this so does the opt-out, which is the same decision
     * reached the same way.
     *
     * Only for a real identity. `recordRepositoryId(slug, null)` is how a row FORGETS
     * its identity, and forgetting is not wanting it back.
     */
    if (repositoryId !== null) this.clearOptOut(repositoryId);
  }

  /**
   * Add a row for a workspace this machine knows of but does not have.
   *
   * The prefix is taken as a FACT, exactly as {@link repointPath} takes it: it
   * was allocated by whichever machine first registered this workspace, it is
   * stamped into that workspace's database, and it is not this machine's to
   * reassign. Allocation is therefore deliberately absent from this path — an
   * absent row that minted its own prefix would be a different workspace wearing
   * the same name.
   */
  registerAbsent(entry: {
    slug: string;
    prefix: string;
    kind: string;
    repositoryId: string | null;
    addedAt?: string;
  }): void {
    this.stmt(`INSERT INTO workspaces (slug, prefix, path, kind, added_at, last_seen_at, repository_id)
         VALUES (?,?,?,?,?,NULL,?)`)
            /**
       * `||`, not `??`. An empty string is not a timestamp, and `??` passes it through — from
       * the hub column into `exportRegistry`, onto the wire, into a backup, through a restore
       * and into a second machine's adopt. `||` treats it as absent, which it is.
       */
      .run(entry.slug, entry.prefix, ABSENT_PATH, entry.kind, entry.addedAt || nowIso(), entry.repositoryId);
  }

  /**
   * Remember that this machine does not want an identity back.
   *
   * Written by unregister, read by adoption, and never published. See hub
   * migration 003 for why it is a table beside the registry rather than a flag
   * inside it.
   */
  addOptOut(repositoryId: string, slug: string, reason = "unregistered"): void {
    this.stmt(`INSERT INTO registry_optouts (repository_id, slug, reason, created_at)
         VALUES (?,?,?,?)
         ON CONFLICT(repository_id) DO UPDATE SET slug = excluded.slug, reason = excluded.reason`)
      .run(repositoryId, slug, reason, nowIso());
  }

  listOptOuts(): RegistryOptOut[] {
    const rows = this.stmt("SELECT * FROM registry_optouts ORDER BY created_at, repository_id")
      .all() as Array<{ repository_id: string; slug: string; reason: string; created_at: string }>;
    return rows.map((r) => ({
      repositoryId: r.repository_id,
      slug: r.slug,
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }

  /** Undo an opt-out, so the next adoption may bring the workspace back. */
  clearOptOut(repositoryId: string): boolean {
    return (
      this.stmt("DELETE FROM registry_optouts WHERE repository_id = ?").run(repositoryId)
        .changes > 0
    );
  }

  get(slugOrPrefix: string): WorkspaceEntry | undefined {
    return this.firstWhere("slug = ? OR prefix = ?", slugOrPrefix, slugOrPrefix.toUpperCase());
  }

  /** Every cross-link naming this workspace, on either side of the edge. */
  crossLinksFor(slug: string): CrossLink[] {
    return crossLinkRowsFor(this.db, slug);
  }

  /**
   * What {@link unregister} would do to `slugOrPrefix`, as a pure read.
   *
   * Resolution goes through {@link get}, so a slug and either case of a prefix
   * are the same address — an agent that copied a prefix out of a `hub ls` line
   * does not have to know which column it was looking at.
   */
  previewUnregister(slugOrPrefix: string): UnregisterPreview {
    const entry = this.get(slugOrPrefix);
    if (!entry) {
      throw new StapleError("not_found", unknownWorkspaceMessage(slugOrPrefix));
    }
    return { entry, crossLinks: this.crossLinksFor(entry.slug) };
  }

  /**
   * Remove ONE registration named by slug or prefix.
   *
   * This deletes a hub row and nothing else. The workspace database is left
   * exactly as it was — see {@link deleteHubRegistration} for why that is a
   * property of the code's shape rather than a promise.
   *
   * It is not a blacklist, and should not be: the hub is derived state, the
   * authoritative slug and prefix live in the workspace file, and
   * `repairHubRegistration` re-registers a missing row on the next walk-up
   * resolution inside that repository. Unregistering a workspace whose directory
   * still exists therefore lasts until someone runs a command in it, which is
   * the correct behaviour for a registry. For the rows this exists to clean —
   * ones whose path is gone — there is nothing left to re-register.
   */
  unregister(slugOrPrefix: string, options: { withLinks?: boolean } = {}): UnregisterResult {
    const { entry } = this.previewUnregister(slugOrPrefix);
    const removedCrossLinks = deleteHubRegistration(this.db, entry.slug, {
      withLinks: options.withLinks === true,
    });
    // Removing the row is the whole of the REMOTE effect, because there is none:
    // a registry entry this machine drops stays on every other machine, and
    // nothing here reaches the service. What the opt-out adds is the LOCAL
    // durability the operator plainly meant — without it, the next adoption
    // would put the row straight back and the removal would read as broken.
    //
    // Only recorded when there is an identity to key it on. A workspace with no
    // manifest cannot be matched by adoption either, so there is nothing for an
    // opt-out to suppress.
    if (entry.repositoryId !== null) {
      this.addOptOut(entry.repositoryId, entry.slug);
    }
    return { workspace: entry, removedCrossLinks, prefixReleased: entry.prefix };
  }

  /**
   * Rows whose recorded path is not on this machine.
   *
   * `available` is `existsSync(path)` and nothing more, which is the whole test
   * — and the reason prune must NOT normalise the path first. This hub holds
   * rows spelled `/var/...` for files whose realpath is `/private/var/...`
   * (`findRepointableRows` exists because of it), so comparing path STRINGS says
   * "stale" about a perfectly live workspace. `existsSync` follows symlinks, so
   * both spellings answer yes to the only question prune asks. Spelling is
   * repair's problem, because repair compares paths; prune just asks the
   * filesystem whether the file is there.
   */
  pruneCandidates(options: { withLinks?: boolean } = {}): PruneCandidate[] {
    return this.list()
      .filter((entry) => !entry.available)
      .map((entry) => {
        const crossLinks = this.crossLinksFor(entry.slug);
        const encumbered = crossLinks.length > 0 && options.withLinks !== true;
        return { entry, crossLinks, blockedBy: encumbered ? ("cross_links" as const) : null };
      });
  }

  /**
   * Sweep every dead row. Previews by default; `apply` performs it.
   *
   * A separate verb from {@link unregister} because the two are different
   * operations: unregister names a row the operator has already looked at, while
   * prune acts on a set they have NOT seen — which is why it shows the set first
   * and needs an explicit yes. It is also partial-tolerant where unregister is
   * all-or-nothing: one encumbered row must not block the cleanup of every other
   * row, so each removal is its own transaction and the refusals come back as
   * `skipped` rather than as a thrown error.
   */
  prune(options: { apply?: boolean; withLinks?: boolean } = {}): PruneResult {
    const dryRun = options.apply !== true;
    const removed: UnregisterResult[] = [];
    const skipped: PruneCandidate[] = [];
    for (const candidate of this.pruneCandidates({ withLinks: options.withLinks })) {
      if (candidate.blockedBy !== null) {
        skipped.push(candidate);
        continue;
      }
      const result: UnregisterResult = {
        workspace: candidate.entry,
        removedCrossLinks: candidate.crossLinks,
        prefixReleased: candidate.entry.prefix,
      };
      if (!dryRun) {
        deleteHubRegistration(this.db, candidate.entry.slug, {
          withLinks: options.withLinks === true,
        });
        /**
         * Record the opt-out, exactly as {@link unregister} does (STA-283).
         *
         * These two are the only row deleters in the tree. Prune IS an unregister, the
         * same decision reached by noticing the path is gone rather than by naming the
         * row, so it records the same thing. The opt-out is what makes the removal survive
         * the next adopt, and what stops publish from listing the pruned workspace as one
         * this machine doesn't have.
         */
        if (candidate.entry.repositoryId !== null) {
          this.addOptOut(candidate.entry.repositoryId, candidate.entry.slug, "pruned");
        }
      }
      removed.push(result);
    }
    return { removed, skipped, dryRun };
  }

  /** Resolve an identifier like GAR-42 to its owning workspace entry. */
  resolveIdentifier(identifier: string): { entry: WorkspaceEntry; identifier: string } {
    /**
     * A provisional identifier — `STA-5+1`, which sync gives an issue whose number
     * another device also minted — is `PREFIX-N` plus a suffix. The prefix is still what
     * names the workspace, so the suffix is carried through rather than refused.
     */
    const upper = identifier.trim().toUpperCase();
    const plus = upper.indexOf("+");
    const suffix = plus < 0 ? "" : upper.slice(plus);
    /**
     * An idea number, `I-STA-12` (`idea-numbers.ts`), names its workspace by the same prefix, and
     * the workspace resolves it like any reference: the idea, or the epic it became.
     */
    const idea = parseIdeaNumber(plus < 0 ? upper : upper.slice(0, plus));
    const parsed = idea ?? parseIdentifier(plus < 0 ? upper : upper.slice(0, plus));
    if (!parsed || (suffix !== "" && !/^\+\d+$/.test(suffix))) {
      throw new StapleError("validation", `"${identifier}" is not an identifier (expected PREFIX-N or I-PREFIX-N)`);
    }
    const entry = this.firstWhere("prefix = ?", parsed.prefix);
    if (!entry) {
      throw new StapleError("not_found", `No workspace with prefix ${parsed.prefix} in the hub`);
    }
    return { entry, identifier: `${idea ? formatIdeaNumber(parsed.prefix, parsed.number) : `${parsed.prefix}-${parsed.number}`}${suffix}` };
  }

  // ---------- cross-workspace links ----------

  /**
   * blocker blocks blocked, across workspace files. Both identifiers must
   * resolve to registered workspaces; existence inside each file is validated
   * when the file is present (best-effort by design).
   *
   * This is a person's act, so it is recorded as this machine's latest change to
   * the link (hub migration 004). It clears a removal made here, and it is what
   * lets the next registry publish put back a link the service holds as retracted.
   * Adoption uses {@link adoptCrossLink} instead, because a link arriving from the
   * service is not a decision made on this machine.
   */
  addCrossLink(blockerIdentifier: string, blockedIdentifier: string): CrossLink {
    return this.insertCrossLink(blockerIdentifier, blockedIdentifier, true);
  }

  /**
   * Take on a link the published registry holds. Same checks as {@link addCrossLink},
   * but nothing is recorded: publishing it back would only restate what the service
   * already says.
   */
  adoptCrossLink(blockerIdentifier: string, blockedIdentifier: string): CrossLink {
    return this.insertCrossLink(blockerIdentifier, blockedIdentifier, false);
  }

  /**
   * Whether {@link addCrossLink} would accept this link, without writing anything.
   *
   * Runs the same resolution, identifier check and cycle check, so an adopt preview
   * refuses exactly what the apply would refuse.
   */
  checkCrossLink(blockerIdentifier: string, blockedIdentifier: string): void {
    this.validateCrossLink(blockerIdentifier, blockedIdentifier, false);
  }

  /**
   * One end of a link as a caller names it: an identifier (`GAR-42`), whose prefix names the
   * workspace, or `<slug>:<issue id>` — the form the UI sends, which names the issue by the
   * id its pane is pinned to and so never goes through a number at all.
   */
  private resolveLinkEnd(ref: string): { entry: WorkspaceEntry; identifier: string } {
    const byId = /^([^:\s]+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(ref.trim());
    if (byId) {
      const entry = this.findBySlug(byId[1]!);
      if (!entry) throw new StapleError("not_found", `No workspace "${byId[1]}" in the hub`);
      if (!entry.available) {
        throw new StapleError("validation", `Workspace "${entry.slug}" is not on this machine, so issue ${byId[2]} cannot be looked up; name it by identifier`);
      }
      return { entry, identifier: byId[2]!.toLowerCase() };
    }
    return this.resolveIdentifier(ref);
  }

  private validateCrossLink(
    blockerIdentifier: string,
    blockedIdentifier: string,
    /**
     * True for a link a person makes (`link`, MCP `cross_link`, the UI): each end is
     * resolved as a write is (`WorkspaceStore.writeTarget`), so a number an issue has left
     * on that workspace's device, while that issue may be the one meant, is refused rather
     * than linked to whatever holds it now. False for a link adopted from the service's
     * registry, which is a record, not a write through a number.
     */
    asWrite = true,
  ): { blocker: { entry: WorkspaceEntry; identifier: string }; blocked: { entry: WorkspaceEntry; identifier: string } } {
    const typed = [this.resolveLinkEnd(blockerIdentifier), this.resolveLinkEnd(blockedIdentifier)];
    if (typed[0]!.entry.slug === typed[1]!.entry.slug) {
      throw new StapleError(
        "validation",
        `Both issues are in workspace "${typed[0]!.entry.slug}" — use the workspace-local blocked-by instead`,
      );
    }
    /**
     * Each end under the identifier its issue holds NOW, not the one that was typed. A
     * stand-in (`TRA-2+1`) or an identifier the issue has since moved off still finds it
     * (`identifier-moves.ts`), but stored as typed it named no issue anybody keys on — a
     * cross blocker nobody saw — and the next issue handed that string took the link.
     */
    const [blocker, blocked] = typed.map((side) => {
      if (!side.entry.available) return side;
      const ws = openWorkspace(side.entry.path);
      try {
        const issue = asWrite ? ws.store.writeTarget(side.identifier) : ws.store.getIssue(side.identifier);
        return { entry: side.entry, identifier: issue.identifier };
      } finally {
        ws.store.db.close();
      }
    }) as [typeof typed[0], typeof typed[1]];
    // Cross-file cycle guard over the hub edges and the local edges they join.
    assertNoHubCycle([[blocker.identifier, blocked.identifier]], {
      hub: this.db, blockerWs: blocker.entry.slug, blockedWs: blocked.entry.slug,
    });
    return { blocker, blocked };
  }

  /**
   * Re-stamp one workspace row with the prefix its database now carries.
   *
   * Only for a workspace that has just taken its repository's prefix on joining
   * (`cloud/repository-prefix.ts`), after `assertHubCanTakePrefix` found no other row
   * holding it. The database is authoritative and was re-stamped first; this keeps the
   * derived row in step. There is no user-facing verb for it, on purpose.
   *
   * Through the gate {@link Hub.register} goes through: a row with a path is the
   * workspace under that slug, and an absent row is another repository's unless
   * `openedDbPath` presents the identity it recorded ({@link absentRowRefusal}). That
   * is refused, and nothing is written.
   */
  restampPrefix(slug: string, prefix: string, openedDbPath: string): void {
    tx(this.db, () => {
      const row = this.stmt("SELECT slug, path, repository_id FROM workspaces WHERE slug = ?").get(slug) as
        | { slug: string; path: string; repository_id: string | null }
        | undefined;
      if (!row) return;
      if (isAbsentRow(row)) {
        const refusal = absentRowRefusal({ slug: row.slug, repositoryId: row.repository_id }, openedDbPath);
        if (refusal !== null) throw new StapleError("conflict", refusal, { absentRow: row.slug });
      }
      this.stmt("UPDATE workspaces SET prefix = ? WHERE slug = ?").run(prefix, slug);
    });
  }

  /**
   * Carry one workspace's identifier moves onto the cross-links that name its issues.
   *
   * A cross-link names each end by identifier (`cross_links`, and the registry's link
   * key), and an identifier can move after a link was made: sync renumbers an issue two
   * devices numbered alike, a joining workspace yields numbers its repository already
   * uses, a conflict resolution moves an incumbent aside. Left alone, the link then names
   * whatever issue holds the old number next — a different issue — or nothing.
   *
   * Each move rewrites the links made BEFORE it on that workspace's side (a link made
   * after the move, naming the old number, means the issue that holds it now). And it is
   * recorded as this machine's acts on the registry: the link under its old key removed,
   * the link under its new key added — so a publish retracts the stale key rather than
   * leaving it for another machine to adopt, and the new one reaches everyone.
   */
  followIdentifierMoves(
    slug: string,
    moves: readonly { from: string; to: string; at: string }[],
  ): number {
    let followed = 0;
    tx(this.db, () => {
      for (const move of moves) {
        for (const side of ["blocker", "blocked"] as const) {
          const rows = this.db
            .prepare(
              `SELECT * FROM cross_links
                WHERE ${side}_ws = ? AND ${side}_identifier = ? AND created_at <= ?`,
            )
            .all(slug, move.from, move.at) as Array<{
            id: number;
            blocker_ws: string;
            blocker_identifier: string;
            blocked_ws: string;
            blocked_identifier: string;
            created_at: string;
          }>;
          for (const row of rows) {
            const before: CrossLink = {
              blockerWs: row.blocker_ws,
              blockerIdentifier: row.blocker_identifier,
              blockedWs: row.blocked_ws,
              blockedIdentifier: row.blocked_identifier,
              type: "blocks",
            };
            const after: CrossLink =
              side === "blocker" ? { ...before, blockerIdentifier: move.to } : { ...before, blockedIdentifier: move.to };
            this.stmt("DELETE FROM cross_links WHERE id = ?").run(row.id);
            this.stmt(`INSERT OR IGNORE INTO cross_links
                   (blocker_ws, blocker_identifier, blocked_ws, blocked_identifier, type, created_at)
                 VALUES (?,?,?,?, 'blocks', ?)`)
              .run(after.blockerWs, after.blockerIdentifier, after.blockedWs, after.blockedIdentifier, row.created_at);
            this.recordCrossLinkChange(before, false);
            this.recordCrossLinkChange(after, true);
            followed += 1;
          }
        }
      }
    });
    return followed;
  }

  private insertCrossLink(
    blockerIdentifier: string,
    blockedIdentifier: string,
    record: boolean,
  ): CrossLink {
    // A person's link is a write through each end; an adopted one is the service's record.
    const { blocker, blocked } = this.validateCrossLink(blockerIdentifier, blockedIdentifier, record);
    const link: CrossLink = {
      blockerWs: blocker.entry.slug,
      blockerIdentifier: blocker.identifier,
      blockedWs: blocked.entry.slug,
      blockedIdentifier: blocked.identifier,
      type: "blocks",
    };
    tx(this.db, () => {
      this.stmt(`INSERT OR IGNORE INTO cross_links
             (blocker_ws, blocker_identifier, blocked_ws, blocked_identifier, type, created_at)
           VALUES (?,?,?,?, 'blocks', ?)`)
        .run(link.blockerWs, link.blockerIdentifier, link.blockedWs, link.blockedIdentifier, nowIso());
      if (record) this.recordCrossLinkChange(link, true);
    });
    return link;
  }

  /**
   * The portable identity of a local link, or null when either workspace has no
   * recorded `repositoryId`. A link like that was never publishable, so it has
   * nothing to record.
   */
  crossLinkIdentityOf(link: {
    blockerWs: string;
    blockerIdentifier: string;
    blockedWs: string;
    blockedIdentifier: string;
  }): CrossLinkIdentity | null {
    const blockerRepositoryId = this.findBySlug(link.blockerWs)?.repositoryId ?? null;
    const blockedRepositoryId = this.findBySlug(link.blockedWs)?.repositoryId ?? null;
    if (blockerRepositoryId === null || blockedRepositoryId === null) return null;
    return {
      blockerRepositoryId,
      blockerIdentifier: link.blockerIdentifier,
      blockedRepositoryId,
      blockedIdentifier: link.blockedIdentifier,
    };
  }

  private recordCrossLinkChange(link: CrossLink, present: boolean): void {
    const identity = this.crossLinkIdentityOf(link);
    if (identity === null) return;
    this.stmt(`INSERT INTO cross_link_changes
           (link_key, blocker_repository_id, blocker_identifier, blocked_repository_id,
            blocked_identifier, present, published, changed_at)
         VALUES (?,?,?,?,?,?,0,?)
         ON CONFLICT(link_key) DO UPDATE SET
           present = excluded.present, published = 0, sent_epoch = NULL, sent_version = NULL,
           changed_at = excluded.changed_at`)
      .run(
        crossLinkEntityId(identity),
        identity.blockerRepositoryId,
        identity.blockerIdentifier,
        identity.blockedRepositoryId,
        identity.blockedIdentifier,
        present ? 1 : 0,
        nowIso(),
      );
  }

  /** Every cross-link change this machine has recorded. See {@link CrossLinkChange}. */
  listCrossLinkChanges(): CrossLinkChange[] {
    const rows = this.stmt("SELECT * FROM cross_link_changes ORDER BY changed_at, link_key")
      .all() as Array<{
      link_key: string;
      blocker_repository_id: string;
      blocker_identifier: string;
      blocked_repository_id: string;
      blocked_identifier: string;
      present: number;
      published: number;
      sent_epoch: number | null;
      sent_version: number | null;
      changed_at: string;
    }>;
    return rows.map((r) => ({
      key: r.link_key,
      blockerRepositoryId: r.blocker_repository_id,
      blockerIdentifier: r.blocker_identifier,
      blockedRepositoryId: r.blocked_repository_id,
      blockedIdentifier: r.blocked_identifier,
      present: r.present === 1,
      published: r.published === 1,
      sentEpoch: r.sent_epoch ?? null,
      sentVersion: r.sent_version ?? null,
      changedAt: r.changed_at,
    }));
  }

  /**
   * Record, just BEFORE pushing, the epoch and entity version each act is about to be
   * sent against. If the publish then fails, the next one can tell from the service's
   * entity whether this act landed. See hub migration 004.
   *
   * The same guard as {@link settleCrossLinkChanges}: a newer act made since the diff
   * read the row is not stamped with an older act's send.
   */
  markCrossLinkChangesSent(
    sends: readonly { change: CrossLinkChange; epoch: number; version: number }[],
  ): void {
    tx(this.db, () => {
      for (const { change, epoch, version } of sends) {
        this.stmt(`UPDATE cross_link_changes SET sent_epoch = ?, sent_version = ?
              WHERE link_key = ? AND present = ? AND changed_at = ?`)
          .run(epoch, version, change.key, change.present ? 1 : 0, change.changedAt);
      }
    });
  }

  /**
   * Take the sent stamp back off acts whose push is known not to have landed.
   *
   * A stamp that survives a push the service refused would describe an act that never
   * landed. After a restore, "stamped in another epoch" reads as "superseded", and the
   * act would be settled without ever being sent. Clearing it returns the act to what it
   * is, a change no publish has delivered. The same guard as the other two writers: a
   * newer act is never touched.
   */
  clearCrossLinkChangesSent(changes: readonly CrossLinkChange[]): void {
    tx(this.db, () => {
      for (const change of changes) {
        this.stmt(`UPDATE cross_link_changes SET sent_epoch = NULL, sent_version = NULL
              WHERE link_key = ? AND present = ? AND changed_at = ?`)
          .run(change.key, change.present ? 1 : 0, change.changedAt);
      }
    });
  }

  /**
   * Record that a publish has dealt with these changes: a removal is marked published,
   * and a (re)link is forgotten.
   *
   * Each row is settled only if it still holds the act the publish saw (`present` and
   * `changedAt`). A link or unlink made while the publish was in flight is newer than
   * what was sent, so it is left for the next publish.
   */
  settleCrossLinkChanges(changes: readonly CrossLinkChange[]): void {
    tx(this.db, () => {
      for (const change of changes) {
        if (change.present) {
          this.stmt("DELETE FROM cross_link_changes WHERE link_key = ? AND present = 1 AND changed_at = ?")
            .run(change.key, change.changedAt);
        } else {
          this.stmt(`UPDATE cross_link_changes SET published = 1
                WHERE link_key = ? AND present = 0 AND changed_at = ?`)
            .run(change.key, change.changedAt);
        }
      }
    });
  }

  /**
   * Drop one hub edge. Returns the link it removed, or undefined if there was
   * none — a distinction STA-249 needs rather than merely likes.
   *
   * This is the non-destructive way out of the refusal `unregister` raises while
   * a workspace is still linked, so it is the command an operator reaches for
   * with two identifiers they typed by hand. A version that returned void would
   * report success for a typo, leaving them to wonder why the unregister they
   * were unblocking still refuses. The caller turns undefined into not_found.
   *
   * (Until this ticket the method had no caller on any surface at all.)
   *
   * The removal is recorded (hub migration 004), so every caller records it:
   * `staple hub unlink`, MCP and the UI. That record is what lets the next registry
   * publish retract the link, and what stops an adopt from bringing it back here.
   */
  removeCrossLink(blockerIdentifier: string, blockedIdentifier: string): CrossLink | undefined {
    const exact = this.deleteCrossLink(blockerIdentifier, blockedIdentifier, true);
    if (exact) return exact;
    /**
     * Typed through an identifier the issue has moved off (a stand-in, a renumbered
     * number) — as `link` accepts one. The link is stored under the issue's identifier
     * now (`validateCrossLink`), so that is the one to remove.
     */
    const blocker = this.currentIdentifier(blockerIdentifier);
    const blocked = this.currentIdentifier(blockedIdentifier);
    if (blocker === null || blocked === null) return undefined;
    return this.deleteCrossLink(blocker, blocked, true);
  }

  /**
   * Whether `identifier` finds an issue in this machine's copy of workspace `slug` — a
   * stand-in or an old number included (`identifier-moves.ts`). True when the workspace
   * is not on this machine: there is nothing here to say it does not.
   */
  namesIssueHere(slug: string, identifier: string): boolean {
    const entry = this.findBySlug(slug);
    if (!entry?.available) return true;
    const ws = openWorkspace(entry.path);
    try {
      ws.store.getIssue(identifier);
      return true;
    } catch {
      return false;
    } finally {
      ws.store.db.close();
    }
  }

  /** The identifier the issue `identifier` finds holds now, or null when it finds none here. */
  private currentIdentifier(identifier: string): string | null {
    let side: { entry: WorkspaceEntry; identifier: string };
    try {
      side = this.resolveIdentifier(identifier);
    } catch {
      return null;
    }
    if (!side.entry.available) return side.identifier;
    const ws = openWorkspace(side.entry.path);
    try {
      return ws.store.getIssue(side.identifier).identifier;
    } catch {
      return null;
    } finally {
      ws.store.db.close();
    }
  }

  /**
   * Remove a link because the published registry retracted it. Unlike
   * {@link removeCrossLink}, nothing is recorded: this machine did not decide to remove
   * it, so it must not refuse the link if another machine links it again.
   */
  dropRetractedCrossLink(blockerIdentifier: string, blockedIdentifier: string): CrossLink | undefined {
    return this.deleteCrossLink(blockerIdentifier, blockedIdentifier, false);
  }

  private deleteCrossLink(
    blockerIdentifier: string,
    blockedIdentifier: string,
    record: boolean,
  ): CrossLink | undefined {
    const blocker = blockerIdentifier.toUpperCase();
    const blocked = blockedIdentifier.toUpperCase();
    return tx(this.db, () => {
      const row = this.stmt("SELECT * FROM cross_links WHERE blocker_identifier = ? AND blocked_identifier = ?")
        .get(blocker, blocked) as
        | { blocker_ws: string; blocker_identifier: string; blocked_ws: string; blocked_identifier: string }
        | undefined;
      if (!row) return undefined;
      this.stmt("DELETE FROM cross_links WHERE blocker_identifier = ? AND blocked_identifier = ?")
        .run(blocker, blocked);
      const link: CrossLink = {
        blockerWs: row.blocker_ws,
        blockerIdentifier: row.blocker_identifier,
        blockedWs: row.blocked_ws,
        blockedIdentifier: row.blocked_identifier,
        type: "blocks",
      };
      if (record) this.recordCrossLinkChange(link, false);
      return link;
    });
  }

  /** How many cross links the hub holds, without reading them. */
  countCrossLinks(): number {
    return (this.stmt("SELECT COUNT(*) AS n FROM cross_links").get() as { n: number }).n;
  }

  listCrossLinks(): CrossLink[] {
    const rows = this.stmt("SELECT * FROM cross_links ORDER BY id")
      .all() as Array<{
      blocker_ws: string;
      blocker_identifier: string;
      blocked_ws: string;
      blocked_identifier: string;
    }>;
    return rows.map((r) => ({
      blockerWs: r.blocker_ws,
      blockerIdentifier: r.blocker_identifier,
      blockedWs: r.blocked_ws,
      blockedIdentifier: r.blocked_identifier,
      type: "blocks" as const,
    }));
  }

  /**
   * The cross links a person or an agent reads: all but those with a voided end. A void takes its
   * links out of the hub of the machine it is made on, and another machine's hub keeps its own.
   * {@link listCrossLinks} is what is stored, which is what the published registry compares.
   */
  shownCrossLinks(): CrossLink[] {
    const links = this.listCrossLinks();
    const voided = this.voidedAmong(links.flatMap((link) => [link.blockerIdentifier, link.blockedIdentifier]));
    return voided.size === 0 ? links : links.filter((link) => !voided.has(link.blockerIdentifier) && !voided.has(link.blockedIdentifier));
  }

  /**
   * Which of these numbers name a voided ticket in the workspace that holds it: one read-only open
   * per workspace, however many it holds. One that cannot be read here hides nothing.
   */
  private voidedAmong(identifiers: readonly string[]): Set<string> {
    const byPrefix = new Map<string, Set<string>>();
    for (const identifier of identifiers) {
      const prefix = ticketPrefix(identifier);
      if (prefix) byPrefix.set(prefix, (byPrefix.get(prefix) ?? new Set()).add(identifier));
    }
    const voided = new Set<string>();
    for (const [prefix, named] of byPrefix) {
      const entry = this.get(prefix);
      const db = entry?.available ? openReadOnly(entry.path) : null;
      if (db === null) continue;
      try {
        const rows = db.prepare(`SELECT identifier FROM issues WHERE identifier IN (SELECT value FROM json_each(?)) AND ${voidedSql(db)}`).all(JSON.stringify([...named])) as Array<{ identifier: string }>;
        for (const row of rows) voided.add(row.identifier);
      } catch {
        // Not a database this build reads: nothing in it is known to be voided.
      } finally {
        db.close();
      }
    }
    return voided;
  }

  /**
   * Cross-workspace readiness for one issue. A blocker whose workspace file is
   * missing on this machine reports unresolvable => treat as blocked (the
   * graceful-degradation rule from the evaluation).
   */
  crossBlockersOf(identifier: string, stores?: ReadonlyMap<string, WorkspaceStore>): CrossBlockerState[] {
    return this.crossBlockerRows(identifier, databasesByPath(stores)).rows.map(({ title: _title, missing: _missing, producerId: _producer, resolvedAt: _at, ...state }) => state);
  }

  /** {@link crossBlockersOf}, plus each blocker's title. Read by the web UI's detail only. */
  crossBlockersWithTitles(identifier: string, stores?: ReadonlyMap<string, WorkspaceStore>): CrossBlockerDetail[] {
    return this.crossBlockerRows(identifier, databasesByPath(stores)).rows.map(({ producerId: _producer, resolvedAt: _at, ...detail }) => detail);
  }

  /**
   * Run `fn` with a store per workspace slug, for one hub read that visits several.
   *
   * A store the caller already holds open (`stores`, keyed by slug: a UI or MCP server's
   * long-lived handles) is used as it is and left open. Any other workspace is opened at
   * most once, however many links name it, and closed when `fn` returns. A slug with no
   * registration, or whose file is not on this machine, answers null. An open that fails
   * throws, as opening it directly would.
   */
  private withStores<T>(stores: ReadonlyMap<string, WorkspaceStore> | undefined, fn: (storeOf: (slug: string) => WorkspaceStore | null) => T): T {
    const opened = new Map<string, WorkspaceStore | null>();
    const storeOf = (slug: string): WorkspaceStore | null => {
      if (opened.has(slug)) return opened.get(slug)!;
      const entry = this.findBySlug(slug);
      const held = stores?.get(slug);
      if (held && databaseFile(held.db) === entry?.path) return held;
      const store = entry?.available ? openWorkspace(entry.path).store : null;
      opened.set(slug, store);
      return store;
    };
    try {
      return fn(storeOf);
    } finally {
      for (const store of opened.values()) store?.db.close();
    }
  }

  /** Each row also carries when its blocker finished, which tells one close from the next. */
  private crossBlockerRows(identifier: string, openByPath: ReadonlyMap<string, DatabaseSync>) {
    const target = this.resolveIdentifier(identifier);
    const { slug, path } = target.entry;
    const held = openByPath.get(path);
    const db = held ?? openReadOnly(path);
    const options = { hub: this.db, home: dirname(this.path), openByPath, target: target.identifier };
    const legacy = (consumerId = target.identifier) => ({
      consumerId, rows: legacyBlockers(this.db, slug, options).get(target.identifier) ?? [],
    });
    if (!db) return legacy();
    try {
      const issue = db.prepare("SELECT id FROM issues WHERE identifier=?").get(target.identifier) as { id: string } | undefined;
      if (!issue) return legacy();
      // Older consumer databases have only the hub links, but still have stable issue IDs.
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='foreign_relations'").get()) return legacy(issue.id);
      const gates = resolveGates({ slug, db }, { ...options, ids: [issue.id] });
      return { consumerId: issue.id, rows: gates.crossBlockers.get(target.identifier) ?? [] };
    } catch {
      // Opening read-only can succeed before SQLite reads a damaged consumer header.
      return legacy();
    } finally {
      if (!held) db.close();
    }
  }

  /** Portable links live only on their consumers. Probe verified peers read-only by the
   * producer's stable identity, since the number saved with the link may have moved. */
  private portableDependents(slug: string, identifier: string, openByPath: ReadonlyMap<string, DatabaseSync>): Dependent[] {
    const repository = this.findBySlug(slug)?.repositoryId;
    if (!repository) return [];
    const options = { home: dirname(this.path), openByPath };
    const producerId = readRegistered(this.db, "repository_id", repository, (db, ws) => {
      if (ws.slug !== slug) return null;
      return db.prepare(`SELECT id FROM issues WHERE identifier = ? AND ${visibleSql(db)}`).get(identifier)?.id;
    }, options);
    if (typeof producerId !== "string") return [];

    const dependents: Dependent[] = [];
    const peers = this.stmt("SELECT DISTINCT repository_id AS id FROM workspaces WHERE repository_id <> ? ORDER BY id").all(repository);
    for (const peer of peers) {
      const matches = readRegistered(this.db, "repository_id", String(peer.id), (db, ws) =>
        db.prepare(`SELECT ? AS blocked_ws, i.identifier AS blocked_identifier
          FROM foreign_relations r JOIN issues i ON i.id = r.local_issue_id
          WHERE r.other_repository_id = ? AND r.other_issue_id = ? AND r.type = 'blocks'
            AND ${visibleSql(db, "i")}`).all(ws.slug, repository, producerId) as Dependent[], options);
      if (matches) dependents.push(...matches);
    }
    return dependents;
  }

  /**
   * Called after an issue resolves: emits a level-triggered hub event for each
   * cross-workspace dependent whose cross blockers are now all resolved.
   */
  notifyResolved(workspaceSlug: string, identifier: string, stores?: ReadonlyMap<string, WorkspaceStore>): void {
    const ref = identifier.toUpperCase();
    const openByPath = databasesByPath(stores);
    const legacy = this.stmt("SELECT blocked_ws, blocked_identifier FROM cross_links WHERE blocker_ws = ? AND blocker_identifier = ?")
      .all(workspaceSlug, ref) as Dependent[];
    // Prefixes are unique in the hub. A synced link can overlap a legacy link.
    const dependents = new Map(legacy.map(row => [row.blocked_identifier, row]));
    for (const row of this.portableDependents(workspaceSlug, ref, openByPath)) dependents.set(row.blocked_identifier, row);
    if (!dependents.size) return;
    // Share the consumer stores across notifications for this closure.
    this.withStores(stores, (storeOf) => {
      for (const dependent of dependents.values()) this.notifyDependent(dependent, storeOf, openByPath);
    });
  }

  /** Earlier clients hashed the displayed numbers. Rebuild that digest from the recorded
   * names and today's closure times so a replay after upgrade preserves the original event. */
  private alreadyReported(
    db: DatabaseSync,
    consumerId: string,
    rows: readonly { workspace: string; identifier: string; producerId: string | null; resolvedAt: string | null }[],
    openByPath: ReadonlyMap<string, DatabaseSync>,
  ): boolean {
    const previous = db.prepare(`SELECT dedup_key, payload FROM events
      WHERE issue_id = ? AND kind = 'cross_blockers_resolved' ORDER BY seq DESC LIMIT 1`).get(consumerId);
    if (!previous || !/^cross_blockers_resolved:[^:]+:/.test(String(previous.dedup_key))) return false;
    const saved = JSON.parse(String(previous.payload)) as { identifier: string; crossBlockers: Array<{ workspace: string; identifier: string }> };
    if (saved.crossBlockers?.length !== rows.length) return false;
    const remaining = new Set(rows);
    const names: string[] = [];
    for (const { workspace, identifier } of saved.crossBlockers) {
      const matches = [...remaining].filter(row => row.workspace === workspace);
      let match = matches.find(row => row.identifier === identifier);
      if (!match && matches.length) {
        const repository = this.findBySlug(workspace)?.repositoryId;
        const former = repository && readRegistered(this.db, "repository_id", repository,
          producer => formerHolderOf(producer, identifier), { home: dirname(this.path), openByPath });
        if (former) match = matches.find(row => row.producerId === former);
      }
      if (!match) return false;
      remaining.delete(match);
      names.push(`${identifier}@${match.resolvedAt ?? ""}`);
    }
    const digest = createHash("sha256").update(names.sort().join(",")).digest("hex").slice(0, 32);
    return previous.dedup_key === `cross_blockers_resolved:${saved.identifier}:${digest}`;
  }

  private notifyDependent(
    dependent: Dependent,
    storeOf: (slug: string) => WorkspaceStore | null,
    openByPath: ReadonlyMap<string, DatabaseSync>,
  ): void {
    const { consumerId, rows } = this.crossBlockerRows(dependent.blocked_identifier, openByPath);
    if (!rows.length || rows.some(row => !row.resolved)) return;
    let consumer: WorkspaceStore | null = null;
    try {
      consumer = storeOf(dependent.blocked_ws);
      if (consumer && this.alreadyReported(consumer.db, consumerId, rows, openByPath)) return;
    } catch {
      // A missing or unreadable waiting workspace still leaves the hub event below.
    }
    // Display numbers can change at either end. A second close after a reopen is a new fact.
    const repository = (slug: string) => this.findBySlug(slug)?.repositoryId ?? slug;
    const closures = rows.map(row => JSON.stringify([repository(row.workspace), row.producerId, row.resolvedAt])).sort();
    const digest = createHash("sha256")
      .update(JSON.stringify([repository(dependent.blocked_ws), consumerId, closures]))
      .digest("hex")
      .slice(0, 32);
    const key = `cross_blockers_resolved:${digest}`;
    this.stmt(`INSERT OR IGNORE INTO hub_events (kind, payload, dedup_key, created_at)
         VALUES ('cross_blockers_resolved', ?, ?, ?)`)
      .run(
        JSON.stringify({
          workspace: dependent.blocked_ws,
          identifier: dependent.blocked_identifier,
          blockers: rows.map(row => row.identifier),
        }),
        key,
        nowIso(),
      );
    try {
      consumer?.recordCrossBlockersResolved(consumerId, rows, key);
    } catch {
      // The workspace could not be opened or no longer has the ticket.
    }
  }

  /**
   * The hub's feed. An event about a voided ticket is out of it, and so is a voided ticket among
   * the blockers another event names. A page is filled past what was left out, so a full one still
   * says there may be more.
   */
  listHubEvents(since = 0, limit = 200): Array<{
    seq: number;
    kind: string;
    payload: Record<string, unknown>;
    createdAt: string;
  }> {
    const read = this.stmt("SELECT * FROM hub_events WHERE seq > ? ORDER BY seq LIMIT ?");
    const out: ReturnType<Hub["listHubEvents"]> = [];
    for (let after = since, more = true; more && out.length < limit; ) {
      const rows = read.all(after, limit) as Array<{ seq: number; kind: string; payload: string; created_at: string }>;
      const events = rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) as { identifier?: string; blockers?: string[] } }));
      const voided = this.voidedAmong(events.flatMap(({ payload }) => [payload.identifier ?? "", ...(payload.blockers ?? [])]));
      for (const { seq, kind, payload, created_at: createdAt } of events) {
        const blockers = payload.blockers?.filter((ref) => !voided.has(ref));
        if (voided.has(payload.identifier ?? "") || (blockers?.length === 0 && payload.blockers!.length > 0)) continue;
        out.push({ seq, kind, payload: blockers ? { ...payload, blockers } : payload, createdAt });
      }
      after = rows.at(-1)?.seq ?? after;
      more = rows.length === limit;
    }
    return out.slice(0, limit);
  }

  // ---------- holistic views ----------

  /**
   * Unified open-issue view across every available workspace. Prototype note:
   * reads each file through its own connection (simple + safe); the ATTACH
   * union in one connection is the optimization documented in the evaluation.
   */
  unifiedIssues(filter: { assignee?: string } = {}): Array<{
    workspace: string;
    prefix: string;
    issue: ReturnType<Hub["readWorkspaceIssues"]>[number];
  }> {
    const out: Array<{ workspace: string; prefix: string; issue: never }> = [];
    for (const entry of this.list()) {
      if (!entry.available) continue;
      for (const issue of this.readWorkspaceIssues(entry, filter)) {
        out.push({ workspace: entry.slug, prefix: entry.prefix, issue: issue as never });
      }
    }
    return out;
  }

  private readWorkspaceIssues(entry: WorkspaceEntry, filter: { assignee?: string }) {
    const ws = openWorkspace(entry.path);
    try {
      return ws.store.listIssues(filter.assignee ? { assignee: filter.assignee } : {});
    } finally {
      ws.store.db.close();
    }
  }

  /** Cross-workspace dependency graph: nodes + both local and hub edges. */
  graph(stores?: ReadonlyMap<string, WorkspaceStore>): {
    nodes: Array<{
      id: string;
      workspace: string;
      title: string;
      status: string;
      kind: string;
      parent: string | null;
    }>;
    edges: Array<{ from: string; to: string; cross: boolean }>;
  } {
    const nodes: Array<{
      id: string;
      workspace: string;
      title: string;
      status: string;
      kind: string;
      parent: string | null;
    }> = [];
    const edges: Array<{ from: string; to: string; cross: boolean }> = [];
    const read = new Set<string>();
    for (const entry of this.list()) {
      if (!entry.available) continue;
      // A store the caller already holds is read and left open; any other is opened for this read.
      const held = stores?.get(entry.slug);
      const store = held ?? openWorkspace(entry.path).store;
      try {
        const issues = store.listGraphNodes({ includeResolved: true });
        read.add(entry.slug);
        // parent is the parent's IDENTIFIER (like every other id in this payload),
        // mapped from the rows already in hand — same contract as the single-
        // workspace graph route, so epic clusters work in hub mode too. Parents
        // never span workspaces, so the map is per-workspace by construction.
        const identifierOf = new Map(issues.map((issue) => [issue.id, issue.identifier]));
        for (const issue of issues) {
          nodes.push({
            id: issue.identifier,
            workspace: entry.slug,
            title: issue.title,
            status: issue.status,
            // Unconditional, deliberately unlike `parent` below: `kind` is a
            // scalar already on the row, so both graph producers can always
            // send it and the client never has to ask which graph it is
            // looking at before it can draw a kind glyph.
            kind: issue.kind,
            parent: issue.parentId ? (identifierOf.get(issue.parentId) ?? null) : null,
          });
        }
        for (const edge of store.edges()) {
          edges.push({ from: edge.blocker, to: edge.blocked, cross: false });
        }
      } finally {
        if (held === undefined) store.db.close();
      }
    }
    // A workspace read here holds every ticket its nodes name: an end that is not one of them is voided or gone.
    const drawn = new Set(nodes.map((node) => node.id));
    for (const link of this.listCrossLinks()) {
      if (read.has(link.blockerWs) && !drawn.has(link.blockerIdentifier)) continue;
      if (read.has(link.blockedWs) && !drawn.has(link.blockedIdentifier)) continue;
      edges.push({ from: link.blockerIdentifier, to: link.blockedIdentifier, cross: true });
    }
    return { nodes, edges };
  }
}
