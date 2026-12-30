import { dirname, join, resolve, sep } from "node:path";
import { Hub, describeAbsentRow, isAbsentRow } from "./hub.js";
import { type OpenedWorkspace, openWorkspace } from "./open.js";
import { repairHubRegistration } from "./hub-repair.js";
import {
  assertResolvable,
  describeLayout,
  normalizePath,
  LEGACY_WORKSPACE_DIRNAME,
  WORKSPACE_DIRNAME,
  type LayoutReport,
  type WorkspaceLayout,
} from "./path-migration.js";
import { linkedWorktreeMainCheckout } from "./git-worktree.js";
import { unsafeWorkspaceTarget } from "./workspace-target.js";
import { assertInTestSandbox } from "./test-sandbox.js";
import { StapleError } from "./types.js";

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "workspace"
  );
}

/** A workspace found by walking up from a directory. */
export interface FoundWorkspace {
  /** The database to open. */
  dbPath: string;
  /** Which layout it came from. */
  layout: WorkspaceLayout;
  /** The directory that contains `.staple/` or `.tasks/`. */
  root: string;
  /** Linked checkout where tracked files may differ from those beside the database. */
  worktreeRoot?: string;
  /** Full layout detail for the directory that answered, for callers that need it. */
  report: LayoutReport;
}

/**
 * Walk up from startDir for a workspace, preferring the current layout.
 */
export function findWorkspace(startDir: string): FoundWorkspace | null {
  let dir = resolve(startDir);
  let worktreeRoot: string | undefined;
  for (let hops = 0; hops < 64; hops += 1) {
    const report = describeLayout(dir);
    if (report.currentPresent || report.legacyPresent) {
      assertInTestSandbox(report.currentPath, "workspace database");
      assertResolvable(report);
      const layout = report.layout ?? "current";
      return {
        dbPath: layout === "current" ? report.currentPath : report.legacyPath,
        layout,
        root: dir,
        ...(worktreeRoot && { worktreeRoot }),
        report,
      };
    }
    const main = linkedWorktreeMainCheckout(dir);
    if (main !== null) {
      worktreeRoot = dir;
      dir = main;
      continue;
    }
    worktreeRoot = undefined;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** Path-only form of {@link findWorkspace}, kept for existing callers. */
export function findWorkspaceDb(startDir: string): string | null {
  return findWorkspace(startDir)?.dbPath ?? null;
}

/**
 * Resolve the workspace for a command, first match wins: `db`, then `ws` (a
 * hub-registered slug or prefix), then STAPLE_DB, then walk-up from cwd. An
 * explicit `ws` skips STAPLE_DB so it is never redirected into the pinned file.
 */
export function resolveWorkspace(options: { db?: string; ws?: string } = {}): OpenedWorkspace {
  const explicit = options.db ?? (options.ws ? undefined : process.env.STAPLE_DB);
  if (explicit) return openWorkspace(resolve(explicit));
  if (options.ws) {
    const hub = Hub.open();
    try {
      const entry = hub.get(options.ws);
      if (!entry) {
        throw new StapleError("not_found", `No workspace "${options.ws}" in the hub. Run staple hub ls.`);
      }
      if (isAbsentRow(entry)) {
        throw new StapleError("not_found", describeAbsentRow(entry.slug), { absentRow: entry.slug });
      }
      return openWorkspace(entry.path);
    } finally {
      hub.close();
    }
  }
  const found = findWorkspace(process.cwd());
  if (!found) {
    throw new StapleError(
      "not_found",
      "No .staple/staple.db (or legacy .tasks/tasks.db) found here or above. " +
        "Run `staple init` to create one, or pass --ws <slug> / --db <path>.",
    );
  }
  return openFoundWorkspace(found);
}

/**
 * The workspace a launch from `dir` belongs to (bare `staple`, and where `staple open` lands).
 */
export function findLaunchWorkspace(dir: string): FoundWorkspace | null {
  const found = findWorkspace(dir);
  if (found === null || unsafeWorkspaceTarget(found.root) === null) return found;
  const at = normalizePath(resolve(dir));
  const root = normalizePath(found.root);
  if (at === root) return found;
  for (const name of [WORKSPACE_DIRNAME, LEGACY_WORKSPACE_DIRNAME]) {
    const data = join(root, name);
    if (at === data || at.startsWith(data + sep)) return found;
  }
  return null;
}

/**
 * The walk-up door of {@link resolveWorkspace} for a workspace already found: opened, and its
 * registration repaired.
 */
export function openFoundWorkspace(found: FoundWorkspace): OpenedWorkspace {
  const opened = openWorkspace(found.dbPath);

  repairHubRegistration({
    slug: opened.store.slug,
    prefix: opened.store.prefix,
    dbPath: opened.dbPath,
    kind: "repo",
  });

  return opened;
}
