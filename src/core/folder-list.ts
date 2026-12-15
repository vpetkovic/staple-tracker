/**
 * The folders of the computer that runs Staple, one directory at a time, for the Add workspace
 * dialog's folder browser (`POST /api/fs/list`).
 *
 * Whoever holds the UI token can read folder NAMES with this, including from a phone on the
 * tailnet; that is the feature. What it never gives out:
 *
 *   - **a file's name or contents.** Only directories are listed. A symbolic link is listed
 *     only when what it resolves to is a directory, and its own path is resolved again when
 *     it is opened, so a link is never a way to name a file.
 *   - **unbounded work.** At most {@link MAX_DIRENTS_READ} entries of one directory are read
 *     and at most {@link MAX_LISTED_FOLDERS} are returned; past either the answer says
 *     `truncated`.
 *
 * Every path is resolved with `realpath` before it is read, so the answer names the folder
 * that was actually listed, whatever links the typed path went through.
 */
import { accessSync, constants, opendirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { userHome } from "../config/home.js";
import { LEGACY_WORKSPACE_DBNAME, LEGACY_WORKSPACE_DIRNAME, WORKSPACE_DBNAME, WORKSPACE_DIRNAME } from "./path-migration.js";
import { StapleError } from "./types.js";

/** The most folders one listing returns. */
export const MAX_LISTED_FOLDERS = 500;
/** The most entries of one directory read, files included, before the listing stops. */
export const MAX_DIRENTS_READ = 10_000;

/**
 * A path as a person types it on this computer: `~` and `~/…` are the home folder, anything
 * else must be absolute. Refused as `validation` with `detail.reason` saying which rule.
 */
export function expandHostPath(input: unknown): string {
  if (typeof input !== "string" || input.trim() === "") {
    throw new StapleError("validation", "path is required: a folder on this computer, starting with ~ or /.", { field: "path", reason: "required" });
  }
  const typed = input.trim();
  if (typed.includes("\0")) throw new StapleError("validation", "That path holds a character no folder name can.", { field: "path", reason: "invalid" });
  if (typed === "~") return userHome();
  if (typed.startsWith("~/") || typed.startsWith(`~${sep}`)) return resolve(userHome(), typed.slice(2));
  if (!isAbsolute(typed)) throw new StapleError("validation", "Start the path with ~ or /.", { field: "path", reason: "relative" });
  return resolve(typed);
}

/** `path` with the home folder written as `~`, for display. */
export function displayHostPath(path: string): string {
  const home = userHome();
  if (path === home) return "~";
  return path.startsWith(home.endsWith(sep) ? home : home + sep) ? `~${sep}${path.slice(home.length + (home.endsWith(sep) ? 0 : 1))}` : path;
}

/** What resolving a typed folder found. */
export type FolderProbe =
  | { kind: "folder"; path: string }
  | { kind: "not_found"; path: string }
  | { kind: "not_directory"; path: string }
  | { kind: "denied"; path: string; code: string };

/** Resolve `path` (already expanded) to the directory it names, following links. Reads only. */
export function probeFolder(path: string): FolderProbe {
  let real: string;
  try {
    real = realpathSync.native(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "EIO";
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "not_found", path };
    return { kind: "denied", path, code };
  }
  try {
    if (!statSync(real).isDirectory()) return { kind: "not_directory", path: real };
    // A folder Staple may not read and enter is one it cannot list or look inside.
    accessSync(real, constants.R_OK | constants.X_OK);
  } catch (error) {
    return { kind: "denied", path: real, code: (error as NodeJS.ErrnoException).code ?? "EIO" };
  }
  return { kind: "folder", path: real };
}

/** One folder in a listing. */
export interface FolderEntry {
  name: string;
  /** The folder's path under the listed one (a link keeps its own name; opening it resolves it). */
  path: string;
  /** It has a `.git` (a checkout's root, or a worktree's `.git` file). */
  git: boolean;
  /** A Staple database in it: `.staple/staple.db` ("current"), `.tasks/tasks.db` ("legacy"), or none. */
  workspace: "current" | "legacy" | null;
  /** The slug this computer's list holds for the database in it, when it holds one. */
  registered: string | null;
  /** Staple can open it (read and enter). */
  readable: boolean;
}

export interface FolderListing {
  /** The listed folder, after realpath. */
  path: string;
  displayPath: string;
  /** The folder above it, or null at the root of the file system. */
  parent: string | null;
  entries: FolderEntry[];
  /** Folders shown, before the cap: how many `entries` would hold uncapped. */
  total: number;
  /** Folders whose name starts with a dot, left out unless asked for. */
  hidden: number;
  /** True when the listing stopped early: past {@link MAX_LISTED_FOLDERS}, or past {@link MAX_DIRENTS_READ}. */
  truncated: boolean;
  limit: number;
  /** Set when the folder exists but cannot be read; `entries` is then empty. */
  denied: { code: string; message: string } | null;
}

export interface ListFoldersOptions {
  showHidden?: boolean;
  /** Registered databases by realpath, to their slug. */
  registered?: ReadonlyMap<string, string>;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function canEnter(path: string): boolean {
  try {
    accessSync(path, constants.R_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function realOrNull(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** A sentence for an operating-system refusal to read a folder. */
export function deniedMessage(code: string): string {
  return code === "EACCES" || code === "EPERM"
    ? "Staple cannot read this folder: the operating system does not allow it."
    : `Staple cannot read this folder (${code}).`;
}

/**
 * The folders inside `path`: directories only, sorted by name, hidden ones counted and left
 * out unless `showHidden`. Throws `not_found` for no folder at `path` and `validation`
 * (`detail.reason: "not_directory"`) for a file; a folder it may not read answers `denied`.
 */
export function listFolders(path: string, options: ListFoldersOptions = {}): FolderListing {
  const probe = probeFolder(path);
  if (probe.kind === "not_found") throw new StapleError("not_found", "No folder at this path.", { field: "path", reason: "not_found", path });
  if (probe.kind === "not_directory") throw new StapleError("validation", "This is a file, not a folder.", { field: "path", reason: "not_directory" });
  const at = probe.path;
  const parentOf = dirname(at);
  const base = { path: at, displayPath: displayHostPath(at), parent: parentOf === at ? null : parentOf, limit: MAX_LISTED_FOLDERS };
  if (probe.kind === "denied") {
    return { ...base, entries: [], total: 0, hidden: 0, truncated: false, denied: { code: probe.code, message: deniedMessage(probe.code) } };
  }

  const names: string[] = [];
  let hidden = 0;
  let read = 0;
  let truncated = false;
  let dir;
  try {
    dir = opendirSync(at);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "EIO";
    return { ...base, entries: [], total: 0, hidden: 0, truncated: false, denied: { code, message: deniedMessage(code) } };
  }
  try {
    let entry: Dirent | null;
    while ((entry = dir.readSync()) !== null) {
      read += 1;
      if (read > MAX_DIRENTS_READ) {
        truncated = true;
        break;
      }
      // A link is a folder only if what it resolves to is one, checked on the resolved path.
      const folder = entry.isDirectory() || (entry.isSymbolicLink() && isDir(join(at, entry.name)));
      if (!folder) continue;
      if (entry.name.startsWith(".")) {
        hidden += 1;
        if (!options.showHidden) continue;
      }
      names.push(entry.name);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "EIO";
    return { ...base, entries: [], total: 0, hidden: 0, truncated: false, denied: { code, message: deniedMessage(code) } };
  } finally {
    try {
      dir.closeSync();
    } catch {
      /* already closed */
    }
  }

  names.sort((a, b) => a.localeCompare(b));
  const total = names.length;
  if (total > MAX_LISTED_FOLDERS) truncated = true;
  const entries = names.slice(0, MAX_LISTED_FOLDERS).map((name): FolderEntry => {
    const child = join(at, name);
    const readable = canEnter(child);
    const current = join(child, WORKSPACE_DIRNAME, WORKSPACE_DBNAME);
    const legacy = join(child, LEGACY_WORKSPACE_DIRNAME, LEGACY_WORKSPACE_DBNAME);
    const workspace = !readable ? null : isFile(current) ? "current" : isFile(legacy) ? "legacy" : null;
    let registered: string | null = null;
    if (workspace !== null && options.registered && options.registered.size > 0) {
      const real = realOrNull(workspace === "current" ? current : legacy);
      registered = real === null ? null : (options.registered.get(real) ?? null);
    }
    return { name, path: child, git: readable && exists(join(child, ".git")), workspace, registered, readable };
  });
  return { ...base, entries, total, hidden, truncated, denied: null };
}
