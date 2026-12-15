/**
 * Where a workspace may be created, and what a folder already is.
 *
 * One answer for every way a workspace gets made (`staple init`, `staple add`, bare `staple`,
 * the MCP `init` tool, the web UI), because each of them goes through `planSetup` or
 * `initWorkspace`, and both ask here. A refusal that lived in one command would let the next
 * one write a database beside the hub.
 *
 * ## What is refused, and why each
 *
 *   - **a filesystem root** (`/`, `C:\`): the workspace would claim every folder on the disk,
 *     since resolution walks up to the nearest `.staple/`.
 *   - **the person's home folder**: the same, for every project under it, and on the default
 *     staple home its `.staple/staple.db` lands inside `~/.staple`, beside `hub.db`.
 *   - **the staple home and anything in it**, and any folder whose `.staple/` would be the
 *     staple home or sit inside it: that directory holds the hub, the UI token and
 *     `config.json`, and a workspace's files would mix with them.
 *   - **anything inside a `.staple/` or `.tasks/` directory**: those hold a workspace's own
 *     files, so a workspace there would be nested inside another one's data.
 *
 * ## Creating, never opening
 *
 * These refuse making a new workspace and nothing else. A database already at such a place
 * (an older `staple init` in `$HOME` made `~/.staple/staple.db`) keeps opening, serving and
 * syncing; nothing here deletes or moves it.
 *
 * Paths are compared after `normalizePath` (symlinks resolved on the part that exists), so a
 * link to the home folder is the home folder.
 */
import { statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { stapleHome, userHome } from "../config/home.js";
import { linkedWorktreeMainCheckout } from "./git-worktree.js";
import { LEGACY_WORKSPACE_DIRNAME, WORKSPACE_DBNAME, WORKSPACE_DIRNAME, normalizePath } from "./path-migration.js";
import { StapleError } from "./types.js";

export type UnsafeTargetKind = "root" | "home" | "staple_home" | "workspace_data";

export interface UnsafeTarget {
  kind: UnsafeTargetKind;
  /** The folder as asked for, resolved. */
  path: string;
  /** Why, in a sentence that names the folder. */
  reason: string;
}

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/** A path, resolved and with symlinks followed on the part of it that exists. */
function real(path: string): string {
  try {
    return normalizePath(path);
  } catch {
    return resolve(path);
  }
}

/**
 * Why a workspace must not be created in `dir`, or null when it may be. Reads only: a
 * `realpath` of the folder, the home folder and the staple home.
 */
export function unsafeWorkspaceTarget(dir: string): UnsafeTarget | null {
  const path = resolve(dir);
  const at = real(path);
  const home = real(userHome());
  const staple = real(stapleHome());

  if (dirname(at) === at) {
    return { kind: "root", path, reason: `${path} is the root of the file system; a workspace there would claim every folder on the disk.` };
  }
  if (within(at, staple) || within(join(at, WORKSPACE_DIRNAME), staple)) {
    return {
      kind: "staple_home",
      path,
      reason: `${path} would put the workspace inside Staple's own folder (${staple}), beside the list of workspaces and this computer's settings.`,
    };
  }
  if (at === home) {
    return { kind: "home", path, reason: `${path} is your home folder; a workspace there would claim every project under it.` };
  }
  const segments = at.split(sep);
  if (segments.includes(WORKSPACE_DIRNAME) || segments.includes(LEGACY_WORKSPACE_DIRNAME)) {
    return {
      kind: "workspace_data",
      path,
      reason: `${path} is inside a workspace's own ${WORKSPACE_DIRNAME}/ or ${LEGACY_WORKSPACE_DIRNAME}/ folder, which holds that workspace's files.`,
    };
  }
  return null;
}

/** The refusal for an unsafe target: `validation`, with the kind and path in `detail.unsafeTarget`. */
export function unsafeTargetError(target: UnsafeTarget): StapleError {
  return new StapleError(
    "validation",
    `Refusing to create a workspace at ${target.path}: ${target.reason} Choose a project folder instead.`,
    { unsafeTarget: { kind: target.kind, path: target.path } },
  );
}

/** Throws {@link unsafeTargetError} when `dir` is an unsafe place to create a workspace. */
export function assertSafeWorkspaceTarget(dir: string): void {
  const unsafe = unsafeWorkspaceTarget(dir);
  if (unsafe) throw unsafeTargetError(unsafe);
}

/** What a folder is, for deciding what adding it would mean. */
export interface WorkspaceTargetFacts {
  /** The folder, resolved with symlinks followed, like every other path here. */
  dir: string;
  /** Why a workspace must not be created here, or null. */
  unsafe: UnsafeTarget | null;
  /**
   * When the folder is in a linked git worktree: the worktree's root and the main checkout it
   * belongs to (where that repository's workspace lives). `main` is null when the main
   * checkout cannot be determined (a pruned or broken worktree).
   */
  worktree: { root: string; main: string | null } | null;
  /**
   * The nearest folder ABOVE this one that holds a workspace (`.staple/` or `.tasks/`), or
   * null. Following a linked worktree to its main checkout, as resolution does.
   */
  parentWorkspace: string | null;
}

/**
 * A directory, not a database file: an empty `.staple/` still marks a workspace someone started.
 * Except the staple home itself (`~/.staple`, holding the list of workspaces): that marks one
 * only when a workspace database is in it (an older `init` in the home folder made one).
 */
function holdsWorkspace(dir: string, staple: string): boolean {
  const current = join(dir, WORKSPACE_DIRNAME);
  if (statDir(current)) {
    if (real(current) !== staple) return true;
    if (isFile(join(current, WORKSPACE_DBNAME))) return true;
  }
  return statDir(join(dir, LEGACY_WORKSPACE_DIRNAME));
}

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

function statDir(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    return false; // unreadable: not a workspace this can see
  }
}

/** Whether `dir` has a `.git` entry (a checkout's root: a directory, or a worktree's file). */
function hasGit(dir: string): boolean {
  try {
    return statSync(join(dir, ".git"), { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/**
 * Whether `dir` is inside a Git checkout: a `.git` entry (directory, or a worktree's file) at
 * it or above. Reads only, and runs no `git` process.
 */
export function insideGitCheckout(dir: string): boolean {
  let current = real(dir);
  for (let hops = 0; hops < 64; hops += 1) {
    if (hasGit(current)) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
  return false;
}

/**
 * What `dir` is: whether it is unsafe, inside a linked worktree, or inside another workspace.
 * Reads only, and runs no `git` process (the files git writes, as `git-worktree.ts` reads them).
 */
export function describeWorkspaceTarget(dir: string): WorkspaceTargetFacts {
  const at = real(dir);
  const staple = real(stapleHome());
  let worktree: WorkspaceTargetFacts["worktree"] = null;
  let parentWorkspace: string | null = null;
  let checkoutSeen = false;

  let current = at;
  for (let hops = 0; hops < 64; hops += 1) {
    if (current !== at && parentWorkspace === null && holdsWorkspace(current, staple)) parentWorkspace = current;
    if (!checkoutSeen && hasGit(current)) {
      // The nearest checkout root decides: a worktree nested in a main checkout is still a worktree.
      checkoutSeen = true;
      let main: string | null = null;
      let linked = false;
      try {
        main = linkedWorktreeMainCheckout(current);
        linked = main !== null;
      } catch (error) {
        if (error instanceof StapleError && error.detail?.worktreeRefusal !== undefined) linked = true;
        else throw error;
      }
      if (linked) {
        worktree = { root: current, main };
        if (parentWorkspace === null && main !== null && holdsWorkspace(main, staple)) parentWorkspace = main;
      }
    }
    if (parentWorkspace !== null && checkoutSeen) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return { dir: at, unsafe: unsafeWorkspaceTarget(dir), worktree, parentWorkspace };
}
