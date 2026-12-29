/**
 * The repository's identity: a UUID that survives cloning, because the thing
 * being shared is the repository, not the directory or the database file.
 *
 * Contract: `design/sync.md`, "Repository identity".
 *
 * ## Why it is a checked-in file and not a row
 *
 * A fresh clone has no database. If identity lived only in `.staple/staple.db`
 * — which `.staple/.gitignore` deliberately makes uncommittable — then the first
 * `staple cloud sync` on a bare clone would have nothing to hydrate *from* and
 * would have to guess, or mint, or prompt. All three are wrong: minting forks
 * the repository silently, and the other two ask a human a question git already
 * answered.
 *
 * So `.staple/repository.json` is tracked, and it is the git-recoverable copy of
 * the identity. `sync_state.repository_id` is what the database itself believes.
 * Keeping both is the point rather than duplication — they disagree exactly when
 * a directory was copied or a manifest was hand-edited, and that disagreement is
 * the only local evidence either event happened.
 *
 * ## Why it is safe to publish
 *
 * Two keys. An id and a format number, and nothing else — no endpoint, no
 * account, no token, no membership list, no device. Publishing it discloses that
 * a repository *may* be connected, and nothing about what is in it or who can
 * read it. {@link REPOSITORY_MANIFEST_KEYS} is asserted against in the tests so
 * that a third key cannot arrive without somebody deciding it is publishable.
 *
 * One has been decided: `endpoint`, the sync service's address, so that a teammate's
 * `staple cloud join` knows where to ask. It is never written by default. Only an
 * explicit `staple cloud share-endpoint`, with a preview, writes it, and it is an address
 * and never a credential. See {@link REPOSITORY_MANIFEST_ENDPOINT_FORMAT}.
 *
 * Credentials, the user identity and the device id and secret are machine-local
 * and live in the staple home. They are not here, and they are not in the
 * workspace database either — that database synchronizes, so a credential in it
 * would replicate itself to every device.
 *
 * ## Fail closed, never fork silently
 *
 * Every read path here refuses a manifest it cannot understand instead of
 * treating it as absent. "Absent" means mint a new id, and minting a new id on a
 * clone whose manifest merely failed to parse is precisely the fork this file
 * exists to prevent — silent, unattributable, and discovered weeks later as two
 * repositories that will not converge. A malformed manifest is a five-second fix
 * for a human and an unrecoverable data split for a machine, so the machine
 * stops and says which file and what it expected.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { isInsideCheckout } from "./checkout.js";
import { pairKeyOf } from "./coordination/overlap-key.js";
import { tx } from "./db.js";
import { hostFingerprint } from "./host-id.js";
import { parseEndpoint } from "./cloud/endpoint.js";
import { StapleError } from "./types.js";

export const REPOSITORY_MANIFEST_FILENAME = "repository.json";

/**
 * The manifest format this build writes and understands.
 *
 * A manifest declaring a HIGHER number was written by a newer build and is
 * refused, for the same reason `meta.schema_version` is refused when it runs
 * ahead of the binary: a format number that travels with the file is only worth
 * having if something actually stops when it disagrees.
 */
export const REPOSITORY_MANIFEST_FORMAT = 1;

/**
 * The format a manifest carrying a shared `endpoint` is written in, and the highest this
 * build reads.
 *
 * The endpoint is a third key, and every build before it refuses an unknown key outright
 * (see {@link parseRepositoryManifest}). An extra key at format 1 would therefore make
 * those builds fail with "nothing else belongs in it". A manifest with an endpoint
 * declares format 2 instead, and older builds refuse it with the conflict that names the
 * remedy: "written by a newer version of staple. Upgrade". A manifest without an endpoint
 * is still written at format 1, so a repository that never runs `staple cloud
 * share-endpoint` stays readable by every build.
 */
export const REPOSITORY_MANIFEST_ENDPOINT_FORMAT = 2;
export const REPOSITORY_MANIFEST_FORMAT_MAX = REPOSITORY_MANIFEST_ENDPOINT_FORMAT;

/** Every key a minted manifest carries. Asserted in the tests. */
export const REPOSITORY_MANIFEST_KEYS = ["repositoryId", "format"] as const;

/**
 * The keys a manifest MAY add, and only from format 2. One so far: the sync service
 * endpoint, written by an explicit `staple cloud share-endpoint` and nothing else.
 */
export const REPOSITORY_MANIFEST_OPTIONAL_KEYS = ["endpoint"] as const;

export interface RepositoryManifest {
  /** The sync identity of this repository. Stable across clones. */
  readonly repositoryId: string;
  /** Manifest format version. */
  readonly format: number;
  /**
   * The sync service a teammate's `staple cloud join` uses when they pass no
   * `--endpoint`. An https origin and nothing more: no path, no credential. Present only
   * after someone decided to publish it with `staple cloud share-endpoint`.
   */
  readonly endpoint?: string;
}

/** Lower-case canonical UUID, the shape `randomUUID()` produces. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isRepositoryId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function repositoryManifestPath(workspaceDir: string): string {
  return join(workspaceDir, REPOSITORY_MANIFEST_FILENAME);
}

/** Where global workspaces live inside the staple home. */
const WORKSPACES_DIRNAME = "workspaces";

/**
 * True when this database is one of the staple home's own global workspaces —
 * `<home>/workspaces/<slug>.db`, the layout `initWorkspace` writes for
 * `--global`.
 *
 * Checked against the parent directory rather than by a prefix match on the
 * whole path, so a repository that happens to sit inside the home (which nothing
 * forbids) is not mistaken for one of staple's own.
 */
export function isHomeResidentWorkspace(dbPath: string, home: string = stapleHome()): boolean {
  const file = resolve(dbPath);
  if (!file.endsWith(".db")) return false;
  return dirname(file) === resolve(home, WORKSPACES_DIRNAME);
}

/**
 * The directory that holds this workspace's identity.
 *
 * For a repository-backed workspace this is the directory the database is in —
 * `.staple/`, beside the guide and the ignore file — which is what every caller
 * passed by hand before this function existed, so nothing about that case moves.
 *
 * For a global workspace it is `<home>/workspaces/<slug>/`, a directory named
 * for the workspace and created on demand. It is emphatically NOT
 * `dirname(dbPath)`: that is `<home>/workspaces`, which every global workspace on
 * the machine shares, and a manifest there would hand all of them ONE identity —
 * a collision minted by the very change that was supposed to give them each one.
 *
 * The database does not move to get here. An existing global workspace gains an
 * identity by gaining a sibling directory, so nothing re-registers in the hub,
 * no path a person has typed changes, and no data is rewritten. `<slug>` is
 * already the unique name of a global workspace — its database is `<slug>.db` in
 * the same directory — so two of them cannot collide on the directory without
 * having already collided on the file.
 *
 * One directory in `workspaces/` is not a workspace: `snapshots/`, where
 * `openWorkspace` retains pre-upgrade copies. A workspace slugged "snapshots"
 * would share it. Deliberately not special-cased — the two never collide on a
 * FILE name (`repository.json` against `<db>.schema-N.<stamp>.db`), nothing
 * removes that directory wholesale, and no other workspace would read the
 * manifest as its own. It is untidy, not wrong, and a reserved-name rule would
 * be a new way for `staple init` to fail.
 */
export function workspaceIdentityDir(dbPath: string, home: string = stapleHome()): string {
  const file = resolve(dbPath);
  if (!isHomeResidentWorkspace(file, home)) return dirname(file);
  return join(dirname(file), basename(file, ".db"));
}

/**
 * Can this workspace's identity reach another machine WITHOUT its database?
 *
 * The one question the rest of this module turns on, and the reason it is one
 * predicate rather than two is that both consequences follow from the same fact:
 *
 *   - **true** — the manifest is a committed file, so a checkout carries it to a
 *     machine that has no database and adopts. Identity is minted by `init`, the
 *     first command anybody runs in a fresh checkout, and never by a read; and no
 *     host is recorded, because one id at two machines is precisely what a clone
 *     IS.
 *   - **false** — the directory is the only copy there is. Nothing will ever run
 *     `init` in it again, so identity is minted at OPEN; and any copy of it
 *     arrives carrying the database, the cursor and the client-sequence
 *     allocator, so the machine that minted it is recorded and a second one is
 *     refused. This is `012-host-binding.ts`'s argument, which was written about
 *     the staple home and is true of every directory that is not a checkout.
 *
 * Home-resident is tested FIRST and short-circuits. A person who keeps `~/.staple`
 * in version control has committed a database, not published an identity — the
 * home still travels with everything in it, so it must stay host-bound, and a
 * `.git` above it must not be allowed to switch the binding off.
 *
 * Git is therefore not a gate on identity anywhere: both branches mint one. It
 * decides only which copy story applies. See `./checkout.ts`.
 */
export function isCheckoutBacked(dbPath: string, home?: string): boolean {
  const resolvedHome = home ?? stapleHome();
  if (isHomeResidentWorkspace(dbPath, resolvedHome)) return false;
  return isInsideCheckout(workspaceIdentityDir(dbPath, resolvedHome));
}

/**
 * Serialize deterministically: fixed key order, two-space indent, trailing
 * newline.
 *
 * This file is checked in, so its BYTES are a diff somebody reads. A serializer
 * that reordered keys or dropped the newline would produce spurious diffs on
 * every rewrite and make a real change to the id harder to spot in review, not
 * easier.
 */
export function renderRepositoryManifest(manifest: RepositoryManifest): string {
  const body: Record<string, unknown> = { repositoryId: manifest.repositoryId, format: manifest.format };
  if (manifest.endpoint !== undefined) body.endpoint = manifest.endpoint;
  return `${JSON.stringify(body, null, 2)}\n`;
}

/**
 * Parse and validate manifest text.
 *
 * Throws rather than returning null for anything present-but-wrong. See the
 * module header: "unreadable" must never be allowed to degrade into "absent".
 */
export function parseRepositoryManifest(text: string, path: string): RepositoryManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new StapleError(
      "validation",
      `${path} is not valid JSON. It holds this repository's sync identity and is refused rather ` +
        `than replaced, because replacing it would fork the repository. Restore it from git ` +
        `(git checkout -- ${REPOSITORY_MANIFEST_FILENAME}), or delete it to mint a new identity.`,
    );
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new StapleError("validation", `${path} must contain a JSON object.`);
  }

  const record = raw as Record<string, unknown>;
  const { repositoryId, format } = record;

  if (typeof format !== "number" || !Number.isInteger(format) || format < 1) {
    throw new StapleError(
      "validation",
      `${path} has no valid "format" number. Expected the integer ${REPOSITORY_MANIFEST_FORMAT}.`,
    );
  }
  if (format > REPOSITORY_MANIFEST_FORMAT_MAX) {
    /**
     * `conflict`, not `validation`: the file is not malformed, this build is
     * simply older than it. Same shape of refusal as the schema downgrade guard,
     * and for the same reason — an older binary that shrugged and carried on
     * would write a manifest the newer one had already moved past.
     */
    throw new StapleError(
      "conflict",
      `${path} is format ${format}, but this build understands up to ${REPOSITORY_MANIFEST_FORMAT_MAX}. ` +
        `It was written by a newer version of staple. Upgrade rather than downgrading the file.`,
    );
  }
  if (!isRepositoryId(repositoryId)) {
    throw new StapleError(
      "validation",
      `${path} has no valid "repositoryId". Expected a lower-case UUID.`,
    );
  }

  // `endpoint` is a known key only from format 2. At format 1 it is a key every older
  // build would refuse, so it is refused here too, rather than accepted by this build and
  // then breaking the next teammate's older one.
  const allowed: readonly string[] =
    format >= REPOSITORY_MANIFEST_ENDPOINT_FORMAT
      ? [...REPOSITORY_MANIFEST_KEYS, ...REPOSITORY_MANIFEST_OPTIONAL_KEYS]
      : REPOSITORY_MANIFEST_KEYS;
  const unknownKeys = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unknownKeys.length > 0) {
    /**
     * Deliberately strict, and the opposite of the envelope's "unknown fields are
     * preserved" rule. That rule exists so a mixed-version fleet does not lose
     * DATA. This file is not data, it is a published artefact whose entire
     * security property is that its contents are exhaustively known — a key
     * nobody recognises is either a newer format (caught above by `format`) or
     * something that should never have been committed.
     */
    throw new StapleError(
      "validation",
      `${path} carries unexpected keys (${unknownKeys.join(", ")}). The manifest holds only ` +
        `${allowed.join(", ")}; it is published, so nothing else belongs in it.` +
        (unknownKeys.includes("endpoint")
          ? ` A shared endpoint needs "format": ${REPOSITORY_MANIFEST_ENDPOINT_FORMAT}; ` +
            "`staple cloud share-endpoint` writes it that way."
          : ""),
    );
  }

  if (record.endpoint === undefined) return { repositoryId, format };
  if (typeof record.endpoint !== "string") {
    throw new StapleError("validation", `${path} has an "endpoint" that is not a string.`);
  }
  let origin: string;
  try {
    // Parsing only, never resolving: `parseEndpoint` is a string operation.
    origin = parseEndpoint(record.endpoint).origin;
  } catch (error) {
    throw new StapleError(
      "validation",
      `${path} has an "endpoint" that is not a usable sync service address: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { repositoryId, format, endpoint: origin };
}

/**
 * Publish (or, with null, withdraw) the sync service endpoint in the manifest — the
 * write behind `staple cloud share-endpoint`, and the ONLY one that adds a third key.
 *
 * The id is carried over unchanged from the manifest on disk; this never mints and never
 * forks. With an endpoint the file becomes format 2, and without one it goes back to
 * format 1, so withdrawing the endpoint restores compatibility with older builds.
 */
export function writeRepositoryEndpoint(workspaceDir: string, endpoint: string | null): RepositoryManifest {
  const existing = readRepositoryManifest(workspaceDir);
  if (!existing) {
    throw new StapleError(
      "not_found",
      `${repositoryManifestPath(workspaceDir)} does not exist, so there is no repository identity to ` +
        "attach an endpoint to.",
    );
  }
  const manifest: RepositoryManifest =
    endpoint === null
      ? { repositoryId: existing.repositoryId, format: REPOSITORY_MANIFEST_FORMAT }
      : {
          repositoryId: existing.repositoryId,
          format: REPOSITORY_MANIFEST_ENDPOINT_FORMAT,
          endpoint: parseEndpoint(endpoint).origin,
        };
  writeFileSync(repositoryManifestPath(workspaceDir), renderRepositoryManifest(manifest), "utf8");
  return manifest;
}

/** Read the manifest, or null when the file is genuinely absent. */
export function readRepositoryManifest(workspaceDir: string): RepositoryManifest | null {
  const path = repositoryManifestPath(workspaceDir);
  if (!existsSync(path)) return null;
  return parseRepositoryManifest(readFileSync(path, "utf8"), path);
}

export interface EnsureRepositoryManifestResult {
  readonly path: string;
  readonly manifest: RepositoryManifest;
  /** false when a manifest was already there and was adopted unchanged. */
  readonly written: boolean;
}

/**
 * Adopt the existing manifest, or mint one when there is none.
 *
 * **Never clobbers**, same discipline as `writeAgentsGuide` and
 * `writeWorkspaceGitignore` — and here it is not merely politeness about an
 * operator's edits. A fresh clone arrives carrying a manifest and no database,
 * and `staple init` is the first command that runs in it. An init that wrote its
 * own id over the tracked one would fork the repository at exactly the moment
 * the manifest was supposed to prevent that. Adoption is the whole feature.
 */
export function ensureRepositoryManifest(workspaceDir: string): EnsureRepositoryManifestResult {
  const path = repositoryManifestPath(workspaceDir);
  const existing = readRepositoryManifest(workspaceDir);
  if (existing) return { path, manifest: existing, written: false };

  const manifest: RepositoryManifest = {
    repositoryId: randomUUID(),
    format: REPOSITORY_MANIFEST_FORMAT,
  };
  writeFileSync(path, renderRepositoryManifest(manifest), "utf8");
  return { path, manifest, written: true };
}

// ---------------------------------------------------------------- sync_state

const repositoryIdStmt = new WeakMap<DatabaseSync, StatementSync>();

/** What `sync_state` records about identity. Null when the row does not exist. */
export function readStoredRepositoryId(db: DatabaseSync): string | null {
  let query = repositoryIdStmt.get(db);
  if (!query) {
    query = db.prepare("SELECT repository_id FROM sync_state WHERE id = 1");
    repositoryIdStmt.set(db, query);
  }
  const row = query.get() as
    | { repository_id: string | null }
    | undefined;
  return row?.repository_id ?? null;
}

/**
 * Record what this database believes it is.
 *
 * Writes the singleton row if it is not there. `epoch`, the cursors and
 * `client_seq_high_water` keep their defaults — recording an identity is not
 * connecting, and a workspace can carry an id it has never synchronized.
 */
export function writeStoredRepositoryId(db: DatabaseSync, repositoryId: string): void {
  db.prepare(
    `INSERT INTO sync_state (id, repository_id) VALUES (1, ?)
     ON CONFLICT (id) DO UPDATE SET repository_id = excluded.repository_id`,
  ).run(repositoryId);
}

export type RepositoryIdentityStatus =
  /** Manifest and database agree, or the database had not yet recorded one. */
  | "consistent"
  /** The database recorded an id and the manifest now names a different one. */
  | "manifest_mismatch";

export interface RepositoryIdentityReport {
  readonly repositoryId: string;
  readonly manifestPath: string;
  readonly status: RepositoryIdentityStatus;
  /** What `sync_state` held before this call, for a diagnostic to render. */
  readonly storedRepositoryId: string | null;
  /** true when the manifest file was created by this call. */
  readonly manifestWritten: boolean;
}

/**
 * Reconcile the manifest with the database, minting a manifest only when absent.
 *
 * The manifest wins. It is the git-recoverable copy, so on a clone it is the
 * only copy, and on a disagreement it is the one a human can see in a diff and
 * reason about. `sync_state` is adopted from it, never the reverse.
 *
 * A mismatch is REPORTED, not repaired. Rewriting either side would destroy the
 * evidence: a database whose recorded id is not the manifest's has either been
 * copied out of another repository or had its manifest hand-edited, and both are
 * things a person needs to decide about — `staple cloud fork-id` if the split is
 * intended, restoring the manifest from git if it is not. Note this call still
 * leaves the workspace fully usable, because an unconnected repository does not
 * care what its id is.
 */
export function reconcileRepositoryIdentity(
  db: DatabaseSync,
  workspaceDir: string,
): RepositoryIdentityReport {
  const ensured = ensureRepositoryManifest(workspaceDir);
  const stored = readStoredRepositoryId(db);

  if (stored === null) {
    writeStoredRepositoryId(db, ensured.manifest.repositoryId);
    return {
      repositoryId: ensured.manifest.repositoryId,
      manifestPath: ensured.path,
      status: "consistent",
      storedRepositoryId: null,
      manifestWritten: ensured.written,
    };
  }

  return {
    repositoryId: ensured.manifest.repositoryId,
    manifestPath: ensured.path,
    status: stored === ensured.manifest.repositoryId ? "consistent" : "manifest_mismatch",
    storedRepositoryId: stored,
    manifestWritten: ensured.written,
  };
}

// ---------------------------------------------------------------------- fork

export interface ForkResult {
  readonly previousRepositoryId: string | null;
  readonly repositoryId: string;
  readonly manifestPath: string;
}

/** Drop positions and permissions that only made sense in the old log. Called inside a transaction. */
export function clearRepositoryLog(db: DatabaseSync, nextId: string): void {
  const oldId = readStoredRepositoryId(db);
  if (oldId && oldId !== nextId) {
    // Rewrite live links to ourselves. Foreign peers and historical events keep their identities.
    for (const table of ["milestone_refs", "milestone_streams", "milestone_checkpoint_links"]) {
      db.prepare(`UPDATE ${table} SET repository_id=? WHERE repository_id=?`).run(nextId, oldId);
    }
    db.prepare("UPDATE source_verdicts SET source_repository_id=? WHERE source_repository_id=?").run(nextId, oldId);
    db.prepare("UPDATE foreign_relations SET other_repository_id=? WHERE other_repository_id=?").run(nextId, oldId);
    // The key contains both ends, so even a decision about a foreign peer changes key.
    const update = db.prepare("UPDATE overlap_decisions SET pair_key=?, other_repository_id=? WHERE pair_key=?");
    for (const row of db.prepare("SELECT * FROM overlap_decisions").all()) {
      const peer = row.other_repository_id === oldId ? nextId : String(row.other_repository_id);
      const key = pairKeyOf(nextId, String(row.issue_id), peer, String(row.other_issue_id), JSON.parse(String(row.files_json)));
      update.run(key, peer, String(row.pair_key));
    }
  }
  // A reader was authorized for the original membership only. Never seed its feed into the fork.
  db.exec("DELETE FROM meta WHERE key GLOB 'setting:incoming.*' OR key GLOB 'local:incoming.*'");
  for (const table of ["sync_state", "sync_outbox", "sync_applied", "sync_leases", "sync_devices"]) {
    db.exec(`DELETE FROM ${table}`);
  }
}

/**
 * Mint a new identity for this workspace — the operation behind
 * `staple cloud fork-id`.
 *
 * A copied directory is byte-indistinguishable from a clone: same manifest, same
 * entity ids, same everything. For a clone, converging back to one repository is
 * exactly right. For a fork it is a surprise, so forking is explicit and this is
 * the ONLY function here that rewrites the manifest.
 *
 * What is dropped, and why each:
 *
 *   - `sync_state` — cursors, epoch, head_seq and the client-sequence high-water
 *     mark are all positions in the OLD repository's log. Carrying a cursor into
 *     a repository that has never heard of it would ask for rows by a sequence
 *     number that means something else there.
 *   - `sync_outbox` — operations addressed to the old repository. Their ids are
 *     derived from the old `repoId`, so they cannot be re-aimed. Nothing replays
 *     them: the new repository has received nothing, so the first sync SEEDS it
 *     with the workspace's whole current state (`cloud/seed.ts`, which keys its
 *     once-only record by repository id for exactly this case).
 *   - `sync_applied` — a dedup ledger keyed on old-repository operation ids.
 *   - `sync_leases` — claims granted by the old repository's server. A fencing
 *     token from one repository has no authority in another, and keeping one
 *     would let a surface render a global claim this workspace does not hold.
 *   - `sync_devices` — a read cache of the old repository's device list.
 *
 * What is KEPT, deliberately:
 *
 *   - `sync_entity_versions` — monotonic local counters. A fork does not make
 *     this device's edit history untrue, and rewinding versions to zero would
 *     make the first post-fork operation claim a `baseVersion` it has already
 *     used.
 *   - `sync_tombstones` — a deletion that happened here still happened here.
 *     Dropping them is the resurrection bug wearing a different hat.
 *   - `sync_conflicts` — the audit record of what was contested and who chose.
 *
 * The original repository is untouched: nothing here makes a network call, and
 * the other clones keep their manifest and their id.
 */
export function forkRepositoryId(db: DatabaseSync, workspaceDir: string): ForkResult {
  const previous = readRepositoryManifest(workspaceDir)?.repositoryId ?? null;
  const repositoryId = randomUUID();
  const path = repositoryManifestPath(workspaceDir);

  // One transaction with the manifest written last: a refused or failed row changes neither, and
  // a manifest that cannot be written rolls the rows back.
  tx(db, () => {
    clearRepositoryLog(db, repositoryId);
    writeStoredRepositoryId(db, repositoryId);
    writeFileSync(
      path,
      renderRepositoryManifest({ repositoryId, format: REPOSITORY_MANIFEST_FORMAT }),
      "utf8",
    );
  });

  return { previousRepositoryId: previous, repositoryId, manifestPath: path };
}

// --------------------------------------------------------------- diagnostics

/** One workspace as the hub knows it, plus whatever manifest is on its disk. */
export interface WorkspaceIdentityEntry {
  /** Canonical workspace path, as registered. */
  readonly path: string;
  /** The manifest id found there, or null when there is no manifest. */
  readonly repositoryId: string | null;
}

export interface RepositoryIdCollision {
  readonly repositoryId: string;
  /** Every registered workspace path presenting this id, sorted. */
  readonly paths: readonly string[];
}

/**
 * Find repository ids claimed by more than one workspace on this machine.
 *
 * This is the copied-directory diagnostic, and it is deliberately LOCAL. The
 * server cannot detect a copied manifest — two directories presenting the same
 * id look exactly like two clones, which is a thing it must support — so the
 * evidence only exists on the machine where both copies sit.
 *
 * Pure, and takes the entries rather than reading the hub itself, for two
 * reasons: it is trivially testable without a hub, and it needs no hub schema
 * change. The caller enumerates registered workspaces and reads each one's
 * manifest off disk, which is information the hub already indirectly has.
 *
 * A collision is reported, never repaired. The right answer depends on which
 * copy is the real one, and only a human knows that.
 */
export function findRepositoryIdCollisions(
  entries: readonly WorkspaceIdentityEntry[],
): RepositoryIdCollision[] {
  const byId = new Map<string, string[]>();
  for (const entry of entries) {
    if (entry.repositoryId === null) continue;
    const paths = byId.get(entry.repositoryId);
    if (paths) paths.push(entry.path);
    else byId.set(entry.repositoryId, [entry.path]);
  }

  const collisions: RepositoryIdCollision[] = [];
  for (const [repositoryId, paths] of byId) {
    const unique = [...new Set(paths)].sort();
    if (unique.length > 1) collisions.push({ repositoryId, paths: unique });
  }
  return collisions.sort((a, b) => a.repositoryId.localeCompare(b.repositoryId));
}

// --------------------------------------------------------- the host binding

/**
 * The machine this workspace's identity was minted on.
 *
 * NULL for every checkout-backed workspace, and that is the semantic rather than
 * an omission — see `migrations/workspace/012-host-binding.ts`. One repository id
 * at two machines is what a clone IS; the same DIRECTORY at two machines is a
 * copy, because it carries the database, the cursors, the sequence allocator and
 * the device credential that a checkout deliberately does not.
 *
 * Recorded for a home-resident workspace since S15, and for every other workspace
 * that is not in a checkout since STA-281 — see {@link isCheckoutBacked}.
 */
export function readOriginHost(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT origin_host FROM sync_state WHERE id = 1").get() as
    | { origin_host: string | null }
    | undefined;
  return row?.origin_host ?? null;
}

/** Claim this workspace for this machine. Writes the singleton row if absent. */
export function writeOriginHost(db: DatabaseSync, host: string): void {
  db.prepare(
    `INSERT INTO sync_state (id, origin_host) VALUES (1, ?)
     ON CONFLICT (id) DO UPDATE SET origin_host = excluded.origin_host`,
  ).run(host);
}

export type HostBindingStatus =
  /** No binding recorded: a checkout-backed workspace, or one not yet minted. */
  | "unbound"
  /** Recorded on this machine. Moving or renaming the directory here keeps this. */
  | "consistent"
  /** Recorded on a DIFFERENT machine — this workspace is a copy. */
  | "moved";

export interface HostBindingReport {
  readonly status: HostBindingStatus;
  /** The digest stored in the database, or null when nothing is bound. */
  readonly recorded: string | null;
  /** This machine, as `hostFingerprint` computes it. */
  readonly current: string;
}

/** Compare what the database records against the machine actually running. */
export function describeHostBinding(db: DatabaseSync): HostBindingReport {
  const current = hostFingerprint();
  const recorded = readOriginHost(db);
  if (recorded === null) return { status: "unbound", recorded: null, current };
  return { status: recorded === current ? "consistent" : "moved", recorded, current };
}

/**
 * The one wording for "this workspace was copied here from another machine",
 * used by the refusal and by the status warning so the two can never drift apart.
 *
 * Says "copied here" rather than "restored home" because since STA-281 it is not
 * only a home: any workspace that is not in a checkout is host-bound, and it can
 * arrive on a second machine as a restored backup, an rsync, or a directory a
 * file-sync service put there. All of them are the same event and have the same
 * two ways out.
 *
 * Names both ways out, because both are legitimate and only a person knows
 * which. Forking is right when both machines are live and are about to become
 * two independent workspaces. Removing the copy is right when this machine was
 * only ever meant to be a restore of a machine that is now gone — and that case
 * is why the refusal is not phrased as an accusation.
 *
 * A MOVED workspace never reaches this: the binding is to the machine and never
 * to the path, so renaming a directory or dragging it across this disk keeps the
 * same fingerprint and says nothing at all.
 */
export const COPIED_HOME_DIAGNOSTIC =
  "This workspace's sync identity was minted on a different machine, and its database, cursors " +
  "and client-sequence allocator were copied here with it — a restore or a file copy, not a " +
  "second device. Two machines synchronizing under one identity and one client-sequence " +
  "allocator would mint operation ids for different work that the service cannot tell apart, " +
  "and the loser is discarded silently. Nothing was sent. Run `staple cloud fork-id` to make " +
  "this machine an independent workspace with its own identity, or remove this copy if the " +
  "machine it came from is the one that should keep syncing.";

/**
 * Refuse before anything moves.
 *
 * Silent on `unbound` and `consistent`, so a checkout-backed workspace — which
 * never records a binding — passes through untouched, and so does every machine
 * that actually is the one that minted the identity, wherever it has since moved
 * that directory to.
 */
export function assertOwnHost(db: DatabaseSync): void {
  if (describeHostBinding(db).status === "moved") {
    throw new StapleError("conflict", COPIED_HOME_DIAGNOSTIC);
  }
}

// -------------------------------------------------- the workspace-level door

/** A repository identity report plus the host binding, when there is one. */
export interface WorkspaceIdentityReport extends RepositoryIdentityReport {
  /** Null for a workspace that is not host-bound, i.e. every repository. */
  readonly host: HostBindingReport | null;
}

/**
 * Read the manifest for a database, wherever that database keeps it.
 *
 * The replacement for `readRepositoryManifest(dirname(dbPath))`, which was the
 * idiom at seven call sites and is correct only for a repository — for a global
 * workspace it reads the SHARED `workspaces/` directory and finds nothing, which
 * is exactly why a global workspace reported that it had no identity.
 *
 * Still throws on a manifest that is present but unreadable: "unreadable" must
 * never degrade into "absent" here either.
 */
export function readWorkspaceManifest(dbPath: string, home?: string): RepositoryManifest | null {
  return readRepositoryManifest(workspaceIdentityDir(dbPath, home));
}

/**
 * Reconcile identity for any workspace, checkout-backed or not.
 *
 * For a checkout-backed workspace this is `reconcileRepositoryIdentity` with the
 * directory it was always given, and nothing else happens: no directory is
 * created, no host is recorded, and the report's `host` is null.
 *
 * Every other workspace is host-bound — see {@link isCheckoutBacked} for why the
 * two cases differ, and note that this used to say "home-resident" where it now
 * says "not checkout-backed". A workspace in a plain directory is in exactly the
 * position a restored home is in: its copy carries the database, the cursor and
 * the client-sequence allocator, and there is no clone to tell the two machines
 * apart. Binding it is the S15 mechanism applied to the case S15 could not see.
 *
 * The machine is recorded ONLY when nothing is recorded yet. A binding that names
 * another machine is reported and never rewritten: re-binding on sight would
 * erase the single piece of evidence that the workspace was copied, which is the
 * entire mechanism.
 *
 * The identity DIRECTORY is created only for a home-resident workspace, which is
 * the one case where it does not already exist — `<home>/workspaces/<slug>/`,
 * inside staple's own home. A workspace in a plain directory already has its
 * `.staple/` directory, because that is where its database is.
 */
export function reconcileWorkspaceIdentity(
  db: DatabaseSync,
  dbPath: string,
  home?: string,
): WorkspaceIdentityReport {
  const resolvedHome = home ?? stapleHome();
  const bound = !isCheckoutBacked(dbPath, resolvedHome);
  const dir = workspaceIdentityDir(dbPath, resolvedHome);
  if (isHomeResidentWorkspace(dbPath, resolvedHome)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const report = reconcileRepositoryIdentity(db, dir);
  if (!bound) return { ...report, host: null };

  const binding = describeHostBinding(db);
  if (binding.status !== "unbound") return { ...report, host: binding };

  writeOriginHost(db, binding.current);
  return {
    ...report,
    host: { status: "consistent", recorded: binding.current, current: binding.current },
  };
}

/**
 * {@link reconcileWorkspaceIdentity} for the OPEN path, where it must never be
 * the reason a command fails.
 *
 * `openWorkspace` is the door every single command goes through, including the
 * ones that only read. Minting an identity there is worth doing — for a workspace
 * that is not checkout-backed it is the ONLY door, because nothing will run
 * `staple init` in it a second time — but it must not be able to take `staple ls`
 * down when the manifest is unwritable, the volume is read-only, or somebody has
 * hand-broken the JSON.
 *
 * That is the same judgement `resolveWorkspace` already makes about
 * `repairHubRegistration`: *"a hub that is missing, locked, or in disagreement
 * leaves this workspace fully usable and surfaces as a `doctor` check instead."*
 *
 * Nothing is weakened by swallowing here, because nothing here is a check. Every
 * path that MOVES data reads the manifest strictly through
 * {@link readWorkspaceManifest} — which still refuses a malformed one rather than
 * reading it as absent — and still calls {@link assertOwnHost}. A failure to mint
 * leaves the workspace exactly as it was: without an identity, which every cloud
 * surface already knows how to report.
 */
export function tryReconcileWorkspaceIdentity(
  db: DatabaseSync,
  dbPath: string,
  home?: string,
): WorkspaceIdentityReport | null {
  try {
    return reconcileWorkspaceIdentity(db, dbPath, home);
  } catch {
    return null;
  }
}

/**
 * Fork any workspace — the operation behind `staple cloud fork-id`.
 *
 * {@link forkRepositoryId} does the work and its reasoning is unchanged: a new
 * id, and every position in the old repository's log dropped. The only thing
 * added here is the host binding, and it is added for the same reason the
 * positions are dropped — a fork is the moment an operator says "this machine is
 * its own workspace now", so the machine that says it is the machine that owns
 * the result. Clearing `sync_state` has already removed the old binding, so this
 * writes rather than overwrites.
 */
export function forkWorkspaceIdentity(
  db: DatabaseSync,
  dbPath: string,
  home?: string,
): ForkResult {
  const resolvedHome = home ?? stapleHome();
  const bound = !isCheckoutBacked(dbPath, resolvedHome);
  const dir = workspaceIdentityDir(dbPath, resolvedHome);
  if (isHomeResidentWorkspace(dbPath, resolvedHome)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const result = forkRepositoryId(db, dir);
  if (bound) writeOriginHost(db, hostFingerprint());
  return result;
}
