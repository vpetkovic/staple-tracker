/**
 * What adding or locating a folder would mean, decided before anything is written: the
 * verdict behind the Add workspace dialog's preview (`POST /api/hub/workspaces/inspect`).
 *
 * Read-only by construction. It reads the folder's layout (`describeLayout`), what the folder
 * is (`describeWorkspaceTarget`: unsafe, in a worktree, inside another workspace), the plan
 * `staple init` / `staple add` would follow (`planSetup`), a database's own stamp opened
 * read-only, and the list of workspaces as the caller read it. It opens nothing for writing,
 * creates no folder and runs no `git`.
 *
 * Every verdict is one `classification`:
 *
 *   create, register, registered, legacy, resume, absent_match, absent_mismatch, moved,
 *   worktree, inside_workspace, git_subdir, name_taken, conflict, blocked, unsafe,
 *   not_found, denied
 *
 * The prefix a create shows is the one the add will allocate ({@link firstFreePrefix} over the
 * same list), and {@link verdictDigest} covers every fact the add acts on, so a consent minted
 * over a verdict can be refused when the folder or the list changes before it is redeemed.
 */
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { stapleHome } from "../config/home.js";
import { readWorkspaceIdentity } from "../core/discovery.js";
import { displayHostPath, expandHostPath, probeFolder } from "../core/folder-list.js";
import { absentRowRefusal, firstFreePrefix, isAbsentRow, type WorkspaceEntry } from "../core/hub.js";
import { currentDbPathFor, normalizePath, type LayoutReport } from "../core/path-migration.js";
import { readWorkspaceManifest, REPOSITORY_MANIFEST_FILENAME } from "../core/repo-identity.js";
import { openSqlitePeek } from "../core/sqlite.js";
import { assertInTestSandbox } from "../core/test-sandbox.js";
import { StapleError } from "../core/types.js";
import { visibleSql } from "../core/visibility.js";
import { describeWorkspaceTarget } from "../core/workspace-target.js";
import { slugify } from "../core/workspace.js";
import { planSetup } from "./setup.js";

export const WORKSPACE_CLASSIFICATIONS = [
  "create",
  "register",
  "registered",
  "legacy",
  "resume",
  "absent_match",
  "absent_mismatch",
  "moved",
  "worktree",
  "inside_workspace",
  "git_subdir",
  "name_taken",
  "conflict",
  "blocked",
  "unsafe",
  "not_found",
  "denied",
] as const;
export type WorkspaceClassification = (typeof WORKSPACE_CLASSIFICATIONS)[number];

/** The verdicts an add or a locate carries out; every other one is answered and not acted on. */
const ACTIONABLE: ReadonlySet<WorkspaceClassification> = new Set([
  "create",
  "register",
  "legacy",
  "resume",
  "absent_match",
  "moved",
  "git_subdir",
]);

export type InspectRequest =
  /** A folder to add: create a workspace in it, or put the one in it on the list. */
  | { intent: "add"; path: string; slug?: string; nested?: boolean }
  /** A workspace without a folder, in the staple home (`staple init --global <slug>`). */
  | { intent: "add"; global: true; slug: string }
  /** Show the list where the listed workspace `target` (absent or missing here) is now. */
  | { intent: "locate"; path: string; target: string };

export interface ListedRow {
  slug: string;
  prefix: string;
  /** The registered database path; null for a row with no path on this computer. */
  path: string | null;
  state: "available" | "missing" | "absent";
}

export interface WorkspaceVerdict {
  intent: "add" | "locate";
  classification: WorkspaceClassification;
  /** The folder, after realpath; null for a workspace without a folder. */
  path: string | null;
  displayPath: string | null;
  /** Why, in one sentence. The page words its own copy from `classification`; this is the detail. */
  reason: string;
  /** For `not_found` and `denied`: which. */
  cause: "no_folder" | "not_directory" | "no_workspace" | "permission" | null;
  /** Whether the add (or locate) would act on this verdict. */
  actionable: boolean;
  /** The workspace that is here, or that adding would make, as add will name it. */
  workspace: { slug: string; prefix: string; layout: "current" | "legacy" | "global"; dbPath: string } | null;
  /** For a create: the prefix allocated, the natural one, and who holds the natural one. */
  prefix: { allocated: string; natural: string; heldBy: string | null } | null;
  /** Exactly the files the add writes; `optional` ones the page may switch off. */
  writes: Array<{ path: string; role: "database" | "guide" | "gitignore" | "manifest"; optional: boolean }>;
  /** The row on the list this verdict is about: already here, moved from, absent, holding the name. */
  listed: ListedRow | null;
  /** Where the page should send the person instead. */
  redirect: { kind: "worktree" | "inside_workspace" | "repository_root"; path: string | null; workspace: { slug: string; prefix: string } | null } | null;
  /** A legacy database's optional move, or the unfinished one a resume finishes. */
  migration: { from: string; to: string } | null;
  /** For `unsafe`: which rule. */
  unsafe: { kind: string } | null;
  /** For `blocked`: the command that explains and repairs it. */
  repair: { command: string } | null;
  /** What the database here holds, when one is here and readable. Not part of the digest. */
  stats: { tasks: number; lastChange: string | null } | null;
}

function rowOf(entry: WorkspaceEntry): ListedRow {
  return {
    slug: entry.slug,
    prefix: entry.prefix,
    path: isAbsentRow(entry) ? null : entry.path,
    state: isAbsentRow(entry) ? "absent" : entry.available ? "available" : "missing",
  };
}

/** A database's task count and last change, read-only. Null when it cannot be read. */
function statsOf(dbPath: string): WorkspaceVerdict["stats"] {
  try {
    assertInTestSandbox(dbPath, "workspace database");
    const db = openSqlitePeek(dbPath);
    try {
      const row = db.prepare(`SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM issues WHERE kind NOT IN ('idea', 'milestone') AND ${visibleSql(db)}`).get() as
        | { n: number; last: string | null }
        | undefined;
      return { tasks: Number(row?.n ?? 0), lastChange: row?.last ?? null };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

function hasGit(dir: string): boolean {
  try {
    return statSync(join(dir, ".git"), { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/** The nearest folder above `dir` that is a git checkout's root, or null. */
function enclosingRepository(dir: string): string | null {
  let current = dirname(dir);
  for (let hops = 0; hops < 64; hops += 1) {
    if (hasGit(current)) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

/** The listed workspace whose database sits in `dir`, if any. */
function listedIn(dir: string, entries: readonly WorkspaceEntry[]): WorkspaceEntry | undefined {
  const here = normalizePath(dir);
  return entries.find((e) => !isAbsentRow(e) && [join(here, ".staple"), join(here, ".tasks")].includes(normalizePath(dirname(e.path))));
}

const EMPTY = {
  reason: "",
  cause: null,
  workspace: null,
  prefix: null,
  writes: [],
  listed: null,
  redirect: null,
  migration: null,
  unsafe: null,
  repair: null,
  stats: null,
} satisfies Partial<WorkspaceVerdict>;

function verdict(
  intent: WorkspaceVerdict["intent"],
  path: string | null,
  classification: WorkspaceClassification,
  rest: Partial<Omit<WorkspaceVerdict, "intent" | "classification" | "path" | "displayPath" | "actionable">>,
): WorkspaceVerdict {
  return {
    intent,
    classification,
    path,
    displayPath: path === null ? null : displayHostPath(path),
    ...EMPTY,
    ...rest,
    actionable: ACTIONABLE.has(classification),
  };
}

/**
 * The files `initWorkspace` writes beside a database when they are missing: the guide, the
 * ignore file (optional) and the repository manifest. It keeps whatever it finds, so a folder
 * that has them all gets none, and one that lost some (or an older `.tasks` workspace that never
 * had them) gets exactly those.
 */
function companionWrites(dbDir: string): WorkspaceVerdict["writes"] {
  const writes: WorkspaceVerdict["writes"] = [];
  const guide = join(dbDir, "AGENTS.md");
  const ignore = join(dbDir, ".gitignore");
  const manifest = join(dbDir, REPOSITORY_MANIFEST_FILENAME);
  if (!existsSync(guide)) writes.push({ path: guide, role: "guide", optional: false });
  if (!existsSync(ignore)) writes.push({ path: ignore, role: "gitignore", optional: true });
  if (!existsSync(manifest)) writes.push({ path: manifest, role: "manifest", optional: false });
  return writes;
}

/** The files creating a workspace in `dir` writes: the database, and its companions that are not there yet (a clone carries some). */
function createWrites(dir: string): WorkspaceVerdict["writes"] {
  return [{ path: currentDbPathFor(dir), role: "database", optional: false }, ...companionWrites(join(dir, ".staple"))];
}

/**
 * The verdict for one request against the list `entries` (every row, absent ones too, as
 * `Hub.list()` returns them). Throws only for a malformed request (`validation`) and, for a
 * locate, a target that is not on the list (`not_found`) or not in need of locating.
 */
export function inspectWorkspaceTarget(request: InspectRequest, entries: readonly WorkspaceEntry[]): WorkspaceVerdict {
  if (request.intent === "locate") return inspectLocate(request, entries);
  if ("global" in request) return inspectGlobal(request.slug, entries);
  return inspectFolder(request, entries);
}

function inspectGlobal(slugInput: string, entries: readonly WorkspaceEntry[]): WorkspaceVerdict {
  if (typeof slugInput !== "string" || slugInput.trim() === "") {
    throw new StapleError("validation", "A workspace without a folder needs a name (slug).", { field: "slug" });
  }
  const slug = slugify(slugInput);
  const dbPath = join(stapleHome(), "workspaces", `${slug}.db`);
  const taken = entries.find((e) => e.slug === slug);
  if (taken) {
    return verdict("add", null, "name_taken", { reason: `${slug} is already on your list.`, listed: rowOf(taken) });
  }
  if (existsSync(dbPath)) {
    return verdict("add", null, "name_taken", { reason: `A workspace database named ${slug} is already in Staple's folder (${dbPath}).` });
  }
  const natural = firstFreePrefix(slug, []);
  const allocated = firstFreePrefix(slug, entries.map((e) => e.prefix));
  return verdict("add", null, "create", {
    reason: `Create ${slug}, a workspace without a folder, at ${dbPath}.`,
    workspace: { slug, prefix: allocated, layout: "global", dbPath },
    prefix: { allocated, natural, heldBy: allocated === natural ? null : (entries.find((e) => e.prefix === natural)?.slug ?? null) },
    writes: [{ path: dbPath, role: "database", optional: false }],
  });
}

/** `not_found` / `denied` for a path that is not a readable folder, or null for one that is. */
function unreadableFolder(intent: WorkspaceVerdict["intent"], typed: string): { verdict: WorkspaceVerdict } | { dir: string } {
  const probe = probeFolder(typed);
  if (probe.kind === "not_found") return { verdict: verdict(intent, typed, "not_found", { reason: "No folder at this path.", cause: "no_folder" }) };
  // The path as typed: a link to a file must not answer with the file's own name.
  if (probe.kind === "not_directory") return { verdict: verdict(intent, typed, "not_found", { reason: "This is a file, not a folder.", cause: "not_directory" }) };
  if (probe.kind === "denied") return { verdict: verdict(intent, probe.path, "denied", { reason: "Staple cannot read this folder.", cause: "permission" }) };
  return { dir: probe.path };
}

function inspectFolder(request: { path: string; slug?: string; nested?: boolean }, entries: readonly WorkspaceEntry[]): WorkspaceVerdict {
  const typed = expandHostPath(request.path);
  const probed = unreadableFolder("add", typed);
  if ("verdict" in probed) return probed.verdict;
  const dir = probed.dir;
  const v = (classification: WorkspaceClassification, rest: Parameters<typeof verdict>[3]) => verdict("add", dir, classification, rest);

  const plan = planSetup(dir);
  const layout = plan.layout;
  if (plan.action === "blocked") {
    const unsafe = plan.blocker?.detail?.unsafeTarget as { kind: string } | undefined;
    if (unsafe) return v("unsafe", { reason: plan.reason, unsafe: { kind: unsafe.kind } });
    return v("blocked", { reason: plan.blocker?.message ?? plan.reason, repair: { command: `staple doctor --dir ${dir}` } });
  }
  if (plan.action === "resume") {
    return v("resume", {
      reason: plan.reason,
      migration: { from: plan.migration?.sourcePath ?? layout.legacyPath, to: plan.migration?.targetPath ?? layout.currentPath },
      workspace: resumeIdentity(plan.migration, layout),
    });
  }
  if (plan.action === "open" || plan.action === "adopt") return inspectExisting(dir, plan.action === "open" ? layout.currentPath : layout.legacyPath, plan.action === "open" ? "current" : "legacy", layout, entries);

  // Nothing here yet: a create, unless the folder belongs to a workspace somewhere else.
  const facts = describeWorkspaceTarget(dir);
  if (facts.worktree) {
    const owner = facts.worktree.main === null ? undefined : listedIn(facts.worktree.main, entries);
    return v("worktree", {
      reason:
        facts.worktree.main === null
          ? `This folder is in a git worktree whose main checkout cannot be found.`
          : `This folder is in a git worktree of ${facts.worktree.main}; a workspace lives in the main checkout and every worktree uses it.`,
      redirect: { kind: "worktree", path: facts.worktree.main, workspace: owner ? { slug: owner.slug, prefix: owner.prefix } : null },
      listed: owner ? rowOf(owner) : null,
    });
  }
  if (facts.parentWorkspace !== null && request.nested !== true) {
    const owner = listedIn(facts.parentWorkspace, entries);
    return v("inside_workspace", {
      reason: `This folder is inside the workspace at ${facts.parentWorkspace}; its tasks already belong there.`,
      redirect: { kind: "inside_workspace", path: facts.parentWorkspace, workspace: owner ? { slug: owner.slug, prefix: owner.prefix } : null },
      listed: owner ? rowOf(owner) : null,
    });
  }

  // A clone carrying the identity of a row this computer lists with no folder: creating takes it over.
  let cloned: string | null = null;
  try {
    cloned = readWorkspaceManifest(currentDbPathFor(dir))?.repositoryId ?? null;
  } catch {
    cloned = null;
  }
  const adopted = cloned === null ? undefined : entries.find((e) => isAbsentRow(e) && e.repositoryId === cloned);
  if (adopted) {
    if (request.slug !== undefined && request.slug !== "" && slugify(request.slug) !== adopted.slug) {
      return v("conflict", {
        reason: `This folder is ${adopted.slug} (prefix ${adopted.prefix}) on your list, and you asked for the name ${slugify(request.slug)}. Its tasks are numbered ${adopted.prefix}-N, so it keeps its name.`,
        listed: rowOf(adopted),
      });
    }
    return v("absent_match", {
      reason: `This folder is ${adopted.slug}, listed with no folder on this computer; adding it attaches it here with the same name, prefix and sync identity.`,
      workspace: { slug: adopted.slug, prefix: adopted.prefix, layout: "current", dbPath: currentDbPathFor(dir) },
      writes: createWrites(dir),
      listed: rowOf(adopted),
    });
  }

  const slug = slugify(request.slug !== undefined && request.slug !== "" ? request.slug : basename(dir));
  const taken = entries.find((e) => e.slug === slug);
  const natural = firstFreePrefix(slug, []);
  const allocated = firstFreePrefix(slug, entries.map((e) => e.prefix));
  const identity = {
    workspace: { slug, prefix: allocated, layout: "current" as const, dbPath: currentDbPathFor(dir) },
    prefix: { allocated, natural, heldBy: allocated === natural ? null : (entries.find((e) => e.prefix === natural)?.slug ?? null) },
    writes: createWrites(dir),
  };
  if (taken) return v("name_taken", { ...identity, reason: `${slug} is already on your list; choose another name to continue.`, listed: rowOf(taken) });

  const repository = hasGit(dir) ? null : enclosingRepository(dir);
  if (repository !== null) {
    return v("git_subdir", {
      ...identity,
      reason: `This folder is inside the git repository at ${repository}; most people add the repository's root.`,
      redirect: { kind: "repository_root", path: repository, workspace: null },
    });
  }
  return v("create", { ...identity, reason: `Create a new workspace, ${slug}, in this folder.` });
}

function resumeIdentity(migration: { identity?: { slug: string; prefix: string } | null; targetPath?: string } | null, layout: LayoutReport): WorkspaceVerdict["workspace"] {
  const identity = migration?.identity ?? null;
  return identity === null ? null : { slug: identity.slug, prefix: identity.prefix, layout: "current", dbPath: migration?.targetPath ?? layout.currentPath };
}

/** A folder that already holds a database: on the list, to be put on it, or refused. */
function inspectExisting(
  dir: string,
  dbPath: string,
  layout: "current" | "legacy",
  report: LayoutReport,
  entries: readonly WorkspaceEntry[],
): WorkspaceVerdict {
  const v = (classification: WorkspaceClassification, rest: Parameters<typeof verdict>[3]) => verdict("add", dir, classification, rest);
  const identity = readWorkspaceIdentity(dbPath);
  if (identity.readError !== null || identity.slug === null || identity.prefix === null) {
    return v("blocked", {
      reason: identity.readError !== null ? `Its database could not be read: ${identity.readError}` : "Its database carries no name or prefix, so it is not a workspace this Staple wrote.",
      repair: { command: `staple doctor --dir ${dir}` },
    });
  }
  const workspace = { slug: identity.slug, prefix: identity.prefix, layout, dbPath };
  const stats = statsOf(dbPath);
  // Adding runs `initWorkspace` over the database, which writes the companions it lacks.
  const writes = companionWrites(dirname(dbPath));
  const here = normalizePath(dbPath);
  const atPath = entries.find((e) => !isAbsentRow(e) && normalizePath(e.path) === here);
  if (atPath) return v("registered", { reason: `It is already on your list as ${atPath.slug}.`, workspace: { ...workspace, slug: atPath.slug, prefix: atPath.prefix }, listed: rowOf(atPath), stats });

  const bySlug = entries.find((e) => e.slug === identity.slug);
  if (bySlug && bySlug.prefix !== identity.prefix) {
    return v("conflict", { reason: `${identity.slug} is on your list with prefix ${bySlug.prefix}, and this database is numbered ${identity.prefix}.`, workspace, listed: rowOf(bySlug), stats });
  }
  if (bySlug && isAbsentRow(bySlug)) {
    const refusal = absentRowRefusal(bySlug, dbPath);
    return refusal === null
      ? v("absent_match", { reason: `This folder is ${bySlug.slug}, listed with no folder on this computer; adding attaches it here.`, workspace, writes, listed: rowOf(bySlug), stats })
      : v("absent_mismatch", { reason: refusal, workspace, listed: rowOf(bySlug), stats });
  }
  if (bySlug && bySlug.available) {
    return v("conflict", {
      reason: `${identity.slug} is already on your list at ${bySlug.path}, and a workspace is still there; Staple will not choose between two copies.`,
      workspace,
      listed: rowOf(bySlug),
      stats,
    });
  }
  if (bySlug) return v("moved", { reason: `${identity.slug} was at ${bySlug.path}; adding updates its location on your list.`, workspace, writes, listed: rowOf(bySlug), stats });

  const holder = entries.find((e) => e.prefix === identity.prefix);
  if (holder) return v("conflict", { reason: `Its task prefix ${identity.prefix} already belongs to ${holder.slug}.`, workspace, listed: rowOf(holder), stats });

  if (layout === "legacy") {
    return v("legacy", {
      reason: `This workspace keeps its tasks in ${dbPath}, the earlier layout. Adding it ${writes.length === 0 ? "changes no file" : "writes only the files it lacks"}; moving it is optional.`,
      workspace,
      writes,
      migration: { from: report.legacyPath, to: report.currentPath },
      stats,
    });
  }
  return v("register", {
    reason: writes.length === 0 ? `An existing workspace, ${identity.slug}; adding it changes no file.` : `An existing workspace, ${identity.slug}; adding it writes only the files it lacks.`,
    workspace,
    writes,
    stats,
  });
}

function inspectLocate(request: { path: string; target: string }, entries: readonly WorkspaceEntry[]): WorkspaceVerdict {
  if (typeof request.target !== "string" || request.target === "") {
    throw new StapleError("validation", "Locate needs the slug of the listed workspace to find.", { field: "target" });
  }
  const row = entries.find((e) => e.slug === request.target);
  if (!row) throw new StapleError("not_found", `No workspace "${request.target}" is on this computer's list.`);
  if (!isAbsentRow(row) && row.available) {
    throw new StapleError("validation", `${row.slug} is already on this computer at ${row.path}; there is nothing to locate.`, { reason: "available" });
  }
  const typed = expandHostPath(request.path);
  const probed = unreadableFolder("locate", typed);
  if ("verdict" in probed) return probed.verdict;
  const dir = probed.dir;
  const v = (classification: WorkspaceClassification, rest: Parameters<typeof verdict>[3]) =>
    verdict("locate", dir, classification, { listed: rowOf(row), ...rest });

  const plan = planSetup(dir);
  if (plan.action === "blocked" && plan.blocker?.detail?.unsafeTarget === undefined) {
    return v("blocked", { reason: plan.blocker?.message ?? plan.reason, repair: { command: `staple doctor --dir ${dir}` } });
  }
  if (plan.action === "resume") return v("blocked", { reason: `${plan.reason} Finish it first.`, repair: { command: `staple migrate --dir ${dir} --yes` } });
  const layout: "current" | "legacy" | null = plan.layout.currentPresent ? "current" : plan.layout.legacyPresent ? "legacy" : null;
  if (layout === null) return v("not_found", { reason: `No workspace in this folder. Locate needs a folder that already holds ${row.slug}.`, cause: "no_workspace" });
  const dbPath = layout === "current" ? plan.layout.currentPath : plan.layout.legacyPath;
  const identity = readWorkspaceIdentity(dbPath);
  if (identity.readError !== null || identity.slug === null || identity.prefix === null) {
    return v("blocked", { reason: identity.readError !== null ? `Its database could not be read: ${identity.readError}` : "Its database carries no name or prefix.", repair: { command: `staple doctor --dir ${dir}` } });
  }
  const workspace = { slug: identity.slug, prefix: identity.prefix, layout, dbPath };
  const stats = statsOf(dbPath);
  const here = normalizePath(dbPath);
  const other = entries.find((e) => !isAbsentRow(e) && e.slug !== row.slug && normalizePath(e.path) === here);
  if (other) return v("conflict", { reason: `This folder is already on your list as ${other.slug}.`, workspace, stats });

  if (isAbsentRow(row)) {
    let presented: string | null = null;
    try {
      presented = readWorkspaceManifest(dbPath)?.repositoryId ?? null;
    } catch {
      presented = null;
    }
    const matches = row.repositoryId !== null && presented === row.repositoryId && identity.prefix === row.prefix;
    return matches
      ? v("absent_match", { reason: `This is ${row.slug}: the same sync identity and prefix. Locating attaches this folder to it.`, workspace, stats })
      : v("absent_mismatch", {
          reason:
            row.repositoryId === null
              ? `${row.slug} on your list has no recorded sync identity, so nothing confirms this folder is it.`
              : `This folder holds a different workspace: ${row.slug} on your list has another sync identity or prefix, so Staple will not attach it.`,
          workspace,
          stats,
        });
  }
  // A missing row: the same name and prefix is the same workspace, moved.
  if (identity.slug === row.slug && identity.prefix === row.prefix) {
    return v("moved", { reason: `${row.slug} was at ${row.path}; locating updates its location on your list.`, workspace, stats });
  }
  return v("conflict", { reason: `This folder holds ${identity.slug} (${identity.prefix}), not ${row.slug} (${row.prefix}).`, workspace, stats });
}

/**
 * A digest of every fact an add or a locate acts on: the classification, the folder, the
 * name and prefix, the files, the row it concerns and where it moves from. The task count and
 * last change are left out, so work going on in a folder does not void a consent to add it.
 */
export function verdictDigest(verdict: WorkspaceVerdict): string {
  const { stats: _stats, ...facts } = verdict;
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex");
}
